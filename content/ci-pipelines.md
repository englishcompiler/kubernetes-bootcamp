---
summary: Design a pipeline that tests, builds, scans, ships and checks every change, and can undo it.
time: 70 min
skills: ci
---

Building an image and applying it by hand works once. The tenth time, someone skips the tests, builds from a folder with uncommitted changes or deploys to the wrong cluster. A **pipeline** is the same steps written down as code and run by a machine on every change.

After this chapter you can explain each stage and why it is where it is, read and write a GitHub Actions workflow and a Jenkinsfile, and recover when a release goes wrong.

The browser cluster cannot build images or run a CI server, so everything here is for your own machine or repository. Tool versions in the files are examples: check the current ones.

## The model

**Continuous integration** (CI) checks every change soon after it is pushed. **Continuous delivery** (CD) takes a checked change to an environment. One pipeline usually does both.

Read the stages from top to bottom. Each one protects the next, and the cheap, fast checks come first so that you hear about mistakes early.

```mermaid
flowchart TD
  a["1 checkout"] --> b["2 lint and unit tests"]
  b --> c["3 build image"]
  c --> d["4 scan"]
  d --> e["5 push, tagged with the commit id"]
  e --> f["6 deploy"]
  f --> g["7 smoke test"]
  g -->|pass| h["8 notify"]
  g -->|fail| r["roll back"]
  r --> h
```

| Stage | What it does | Why it exists | If it fails |
|---|---|---|---|
| Checkout | gets exactly one commit | the result must be traceable to source, never to someone's laptop | wrong branch or missing access |
| Lint and unit tests | static checks and tests without a cluster | finds most mistakes in seconds, before any image exists | fix the code. Nothing was built |
| Build | makes the image | the thing you test must be the thing you run | broken Dockerfile or dependency |
| Scan | looks for known vulnerabilities and leaked secrets | stop before the image is published | update the base or dependency |
| Push | uploads to the registry under the commit id | a permanent name for this exact build | missing registry permission |
| Deploy | changes what an environment runs | the only step that touches users | the old version keeps serving, if rollouts are set up well |
| Smoke test | a few real requests to the new version | "rolled out" does not mean "works" | roll back |
| Notify | tells people the result | a silent failure is found by customers | check the webhook |

### Tags: why the commit id

A tag like `latest` or `staging` moves. You cannot tell which code is running, two pipelines overwrite each other, and "roll back" has no target. Tag each image with the **git commit id** (SHA), never reuse a tag, and turn on immutable tags in the registry. Deploy by **digest** ([[secrets-supply-chain]]).

### Build once, promote

Build one image per commit. Move **that same image** from staging to production. A rebuild for production may pick up a newer base image or library, and then production runs something nobody tested.

```mermaid
flowchart LR
  c["commit 3f9c2ab"] --> i["image :3f9c2ab<br/>digest sha256:ab12"]
  i --> s["staging"]
  s -->|"approve"| p["production<br/>same digest"]
```

So everything that differs between environments (URLs, replica counts, passwords) is configuration outside the image, as in [[kustomize]]. Build arguments are for facts about the build, such as a version number.

### Which events run what

| Event | Runs | Never does |
|---|---|---|
| Pull request | lint, tests, build, scan | push release images, use deploy rights, read production secrets |
| Merge to `main` | all of the above, push, deploy to staging, smoke test | deploy to production without a decision |
| Tag `v1.4.2` | no rebuild: give the existing image the version tag, deploy to production after approval | build a new image |

> [!WARNING]
> A pull request can change the pipeline file and the tests, and both run code. Do not give pull request builds any secret, above all for pull requests from forks. In GitHub Actions, the trigger `pull_request_target` runs with secrets and must not build the contributor's code.

## Secrets in CI, and OIDC

A pipeline needs rights: push to a registry, change a cluster. The old way is to store a long-lived access key in the CI system. It works for years, so a leak works for years.

The better way is **OIDC** (OpenID Connect). The CI system signs a short-lived token that says "I am the workflow of repository X for environment Y". The cloud checks the signature and hands back credentials that expire within an hour. Nothing long-lived is stored.

```mermaid
sequenceDiagram
  participant J as CI job
  participant G as CI token issuer
  participant C as Cloud identity service
  participant R as Registry and cluster
  J->>G: give me a token for this job
  G-->>J: signed token with repo and environment
  J->>C: swap it for a role
  C->>C: does the trust rule allow this repo?
  C-->>J: credentials for one hour
  J->>R: push and deploy
```

The **trust rule** is the important part. On AWS it is the role's trust policy. This one accepts only the `staging` environment of one repository:

```json file=trust-staging.json local
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Principal": {"Federated": "arn:aws:iam::123456789012:oidc-provider/token.actions.githubusercontent.com"},
    "Action": "sts:AssumeRoleWithWebIdentity",
    "Condition": {
      "StringEquals": {
        "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
        "token.actions.githubusercontent.com:sub": "repo:example-org/shop-api:environment:staging"
      }
    }
  }]
}
```

A rule that accepts `repo:example-org/*` lets any repository in the organisation deploy. Give each environment its own role.

Where a tool cannot use OIDC, keep the secret in the CI system's secret store, pass it through environment variables, and never print it. Masking in logs is a safety net, not a guarantee.

## The service and its repository

The examples ship the `shop` sample service `api`, written in Go.

```
shop-api/
  cmd/api/main.go           the program, with tests beside it
  go.mod  go.sum
  Dockerfile
  Makefile                  every pipeline step, runnable by hand
  scripts/smoke.sh
  deploy/base/              Deployment and Service named api
  deploy/overlays/staging/  kustomization.yaml
  deploy/overlays/prod/     kustomization.yaml
  .github/workflows/release.yml
  Jenkinsfile
```

The image build uses two stages and orders the steps so the cache works: dependency files change rarely, so they are copied and downloaded **before** the source code.

```dockerfile file=Dockerfile local
FROM golang:1.24 AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
ARG VERSION=dev
RUN CGO_ENABLED=0 go build -ldflags "-X main.version=${VERSION}" -o /out/api ./cmd/api

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /out/api /api
USER 65532
ENTRYPOINT ["/api"]
```

The overlay refers to the image by a placeholder name that the pipeline replaces:

```yaml file=deploy/overlays/staging/kustomization.yaml local
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
namespace: shop-staging
resources:
  - ../../base          # the Deployment there says: image: shop-api
images:
  - name: shop-api
    newName: 123456789012.dkr.ecr.eu-west-1.amazonaws.com/shop/api
    newTag: initial
```

The base it builds on, and the production overlay:

```yaml file=deploy/base/deployment.yaml local
apiVersion: apps/v1
kind: Deployment
metadata:
  name: api
spec:
  replicas: 2
  selector:
    matchLabels: {app: api}
  strategy:
    rollingUpdate: {maxSurge: 1, maxUnavailable: 0}
  template:
    metadata:
      labels: {app: api}
    spec:
      securityContext:
        runAsNonRoot: true
        seccompProfile: {type: RuntimeDefault}
      containers:
        - name: api
          image: shop-api
          ports:
            - {name: http, containerPort: 8080}
          readinessProbe:
            httpGet: {path: /readyz, port: http}
          livenessProbe:
            httpGet: {path: /healthz, port: http}
          resources:
            requests: {cpu: 50m, memory: 64Mi}
            limits: {memory: 128Mi}
          securityContext:
            allowPrivilegeEscalation: false
            readOnlyRootFilesystem: true
            capabilities: {drop: ["ALL"]}
---
apiVersion: v1
kind: Service
metadata:
  name: api
spec:
  selector: {app: api}
  ports:
    - {port: 80, targetPort: http}
```

```yaml file=deploy/base/kustomization.yaml local
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
resources:
  - deployment.yaml
```

```yaml file=deploy/overlays/prod/kustomization.yaml local
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
namespace: shop-prod
resources:
  - ../../base
replicas:
  - name: api
    count: 3
images:
  - name: shop-api
    newName: 123456789012.dkr.ecr.eu-west-1.amazonaws.com/shop/api
    newTag: initial
```

The namespaces `shop-staging` and `shop-prod` are created once, with the cluster, not by the pipeline.

## The Makefile: one definition of every step

If the pipeline logic lives in the CI system's own language, you can only test it by pushing. Put the logic in a Makefile and let the CI file only say **when** to run **which** target. Then you can run the same steps on your machine, and moving to another CI system is easy.

```makefile file=Makefile local
SHELL := /bin/bash
.SHELLFLAGS := -euo pipefail -c

REGISTRY ?= 123456789012.dkr.ecr.eu-west-1.amazonaws.com
IMAGE    ?= $(REGISTRY)/shop/api
TAG      ?= $(shell git rev-parse --short=12 HEAD)
ENV      ?= staging
NS       := shop-$(ENV)
CACHE    ?=
TRIVY    ?= aquasec/trivy:0.70.0

.PHONY: lint test build scan push promote deploy smoke rollback ci

lint:
	test -z "$$(gofmt -l .)"
	go vet ./...
	kubectl kustomize deploy/overlays/staging >/dev/null
	kubectl kustomize deploy/overlays/prod >/dev/null

test:
	go test ./...

build:
	docker buildx build --load $(CACHE) \
	  --build-arg VERSION=$(TAG) \
	  --label org.opencontainers.image.revision=$(TAG) \
	  -t $(IMAGE):$(TAG) .

scan:
	docker run --rm -v /var/run/docker.sock:/var/run/docker.sock $(TRIVY) \
	  image --exit-code 1 --severity HIGH,CRITICAL --ignore-unfixed $(IMAGE):$(TAG)

push:
	docker push $(IMAGE):$(TAG)

# give an image that already exists a release name, without rebuilding it
promote:
	test -n "$(VERSION)"
	docker buildx imagetools create -t $(IMAGE):$(VERSION) $(IMAGE):$(TAG)

deploy:
	digest=$$(docker buildx imagetools inspect $(IMAGE):$(TAG) --format '{{.Manifest.Digest}}'); \
	cd deploy/overlays/$(ENV); \
	kustomize edit set image shop-api=$(IMAGE)@$$digest
	kubectl apply -k deploy/overlays/$(ENV)
	kubectl -n $(NS) rollout status deploy/api --timeout=180s

smoke:
	./scripts/smoke.sh $(NS)

rollback:
	kubectl -n $(NS) rollout undo deploy/api
	kubectl -n $(NS) rollout status deploy/api --timeout=180s

ci: lint test build scan
```

Recipe lines in a Makefile must start with a **tab**, not spaces.

| Target | Note |
|---|---|
| `lint` | renders both overlays, so a broken patch fails in the pull request |
| `build` | `--load` keeps the image locally so `scan` can look before anything is published. `CACHE` lets the pipeline add cache flags |
| `scan` | `--exit-code 1` turns a finding into a failed step |
| `deploy` | looks up the digest of the tag, so the cluster runs exactly those bytes. `rollout status` makes the step fail when the pods do not become ready |
| `rollback` | returns to the previous ReplicaSet |

Try it before any CI system is involved:

```sh local
make ci                        # lint, test, build, scan
make push ENV=staging
make deploy ENV=staging && make smoke ENV=staging
```

The smoke test is short. It proves the new pods answer real requests through the Service.

```sh file=scripts/smoke.sh local
#!/usr/bin/env bash
# usage: smoke.sh <namespace>. Exit 0 means the new version answers.
set -euo pipefail
ns=$1

kubectl -n "$ns" port-forward svc/api 18080:80 >/dev/null &
pf=$!
trap 'kill "$pf" 2>/dev/null || true' EXIT

for path in /healthz /readyz /api/orders; do
  curl --fail --silent --show-error --max-time 5 \
    --retry 10 --retry-delay 1 --retry-connrefused \
    "http://127.0.0.1:18080$path" >/dev/null
  echo "ok $path"
done
```

Test what matters to users: one read that reaches the database says far more than `/healthz`. Do not create data in production unless you can mark and remove it.

## Pipeline one: GitHub Actions

A **workflow** has **jobs**, each on a fresh machine, made of **steps**. Save this as `.github/workflows/release.yml`.

```yaml file=.github/workflows/release.yml local
name: release

on:
  pull_request:
  push:
    branches: [main]
    tags: ["v*"]

permissions:
  contents: read

env:
  AWS_REGION: eu-west-1
  CLUSTER: shop

jobs:
  check:                                   # pull requests: no cloud rights at all
    if: github.event_name == 'pull_request'
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-go@v5
        with: {go-version-file: go.mod}
      - uses: docker/setup-buildx-action@v3
      - run: make ci TAG=${{ github.sha }}

  build:                                   # main only
    if: github.ref == 'refs/heads/main'
    runs-on: ubuntu-latest
    environment: staging
    permissions:
      contents: read
      id-token: write                      # allows asking for an OIDC token
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-go@v5
        with: {go-version-file: go.mod}
      - uses: docker/setup-buildx-action@v3
      - uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: arn:aws:iam::123456789012:role/shop-ci-staging
          aws-region: ${{ env.AWS_REGION }}
      - uses: aws-actions/amazon-ecr-login@v2
      - name: Lint, test, build, scan
        run: |
          cache=123456789012.dkr.ecr.${AWS_REGION}.amazonaws.com/shop/api-cache:buildcache
          make ci TAG=${GITHUB_SHA} \
            CACHE="--cache-from type=registry,ref=$cache --cache-to type=registry,ref=$cache,mode=max,image-manifest=true,oci-mediatypes=true"
      - run: make push TAG=${GITHUB_SHA}

  staging:
    needs: build
    runs-on: ubuntu-latest
    environment: staging
    concurrency: deploy-staging            # one deploy at a time
    permissions:
      contents: read
      id-token: write
    steps:
      - uses: actions/checkout@v4
      - uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: arn:aws:iam::123456789012:role/shop-ci-staging
          aws-region: ${{ env.AWS_REGION }}
      - uses: aws-actions/amazon-ecr-login@v2
      - run: aws eks update-kubeconfig --name "$CLUSTER"
      - run: make deploy ENV=staging TAG=${GITHUB_SHA}
      - run: make smoke ENV=staging
      - name: Roll back
        if: failure()
        run: make rollback ENV=staging

  production:                              # tags only, and a person approves
    if: startsWith(github.ref, 'refs/tags/v')
    runs-on: ubuntu-latest
    environment: production
    concurrency: deploy-prod
    permissions:
      contents: read
      id-token: write
    steps:
      - uses: actions/checkout@v4
      - uses: docker/setup-buildx-action@v3
      - uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: arn:aws:iam::123456789012:role/shop-ci-prod
          aws-region: ${{ env.AWS_REGION }}
      - uses: aws-actions/amazon-ecr-login@v2
      - run: make promote TAG=${GITHUB_SHA} VERSION=${GITHUB_REF_NAME}
      - run: aws eks update-kubeconfig --name "$CLUSTER"
      - run: make deploy ENV=prod TAG=${GITHUB_SHA}
      - run: make smoke ENV=prod
      - name: Roll back
        if: failure()
        run: make rollback ENV=prod
      - name: Notify
        if: always()
        env:
          WEBHOOK: ${{ secrets.CHAT_WEBHOOK }}
        run: |
          curl -fsS -X POST -H 'Content-Type: application/json' \
            -d "{\"text\":\"shop-api ${GITHUB_REF_NAME} to prod: ${{ job.status }}\"}" "$WEBHOOK"
```

Step by step:

1. **`on`** picks the three events. Each job's `if` decides which of them it serves.
2. **`permissions`** starts with read-only. Only jobs that need the cloud get `id-token: write`.
3. **`check`** runs for pull requests and has no credentials, so a hostile change has nothing to steal.
4. **`build`** logs in with OIDC, runs the same `make ci` you run by hand, keeps the build cache in the registry (a fresh runner has no local cache), and pushes only after the scan passed. The cache lives in its own repository, because the image repository has immutable tags and the cache tag changes.
5. **`staging`** is a separate job so it can be run again without rebuilding. `concurrency` stops two deploys from overlapping.
6. **`production`** runs for a tag. In the repository settings, give the `production` environment **required reviewers**: the job then waits for a person. It builds nothing. `promote` and `deploy` use the image that commit already produced, so tag a commit that is already on `main`.

> [!TIP]
> Third-party actions are code that runs with your credentials. Pin each to a full commit id, with the version in a comment (`uses: owner/action@<40-hex-id>  # v4`), and let a bot update them.

`deploy` edits the overlay only inside the runner, so Git does not record what is running. [[gitops]] fixes that: the pipeline commits the new digest to a configuration repository and an agent in the cluster applies it.

## Pipeline two: Jenkins

**Jenkins** is a CI server you run yourself. A **Jenkinsfile** in the repository describes the pipeline. The **declarative** form has `pipeline`, `agent`, `stages` and `post`. This one expects a multibranch job (so that `branch` and tag conditions work) and an agent with Docker, Go, kubectl, kustomize and the AWS command line. The agent gets its cloud rights from the machine's role, so no keys are stored in Jenkins.

```groovy file=Jenkinsfile local
pipeline {
  agent { label 'docker' }

  options {
    disableConcurrentBuilds()          // two runs must not deploy at once
    timeout(time: 45, unit: 'MINUTES') // nothing waits forever
    buildDiscarder(logRotator(numToKeepStr: '30'))
  }

  environment {
    AWS_REGION = 'eu-west-1'
    REGISTRY   = '123456789012.dkr.ecr.eu-west-1.amazonaws.com'
    CLUSTER    = 'shop'
    TAG        = "${env.GIT_COMMIT}"
  }

  stages {
    stage('Lint and test') {
      steps { sh 'make lint test' }
    }

    stage('Build and scan') {
      steps { sh 'make build scan' }
    }

    stage('Push') {
      when { branch 'main' }
      steps {
        sh '''
          aws ecr get-login-password --region "$AWS_REGION" |
            docker login --username AWS --password-stdin "$REGISTRY"
          make push
        '''
      }
    }

    stage('Deploy to staging') {
      when { branch 'main' }
      steps {
        sh '''
          aws eks update-kubeconfig --name "$CLUSTER" --region "$AWS_REGION"
          make deploy ENV=staging
          make smoke  ENV=staging
        '''
      }
      post {
        failure { sh 'make rollback ENV=staging' }
      }
    }

    stage('Deploy to production') {
      when {
        beforeInput true
        buildingTag()
      }
      input {
        message 'Deploy this version to production?'
        ok 'Deploy'
      }
      steps {
        sh '''
          aws ecr get-login-password --region "$AWS_REGION" |
            docker login --username AWS --password-stdin "$REGISTRY"
          aws eks update-kubeconfig --name "$CLUSTER" --region "$AWS_REGION"
          make promote VERSION="$TAG_NAME"
          make deploy ENV=prod
          make smoke  ENV=prod
        '''
      }
      post {
        failure { sh 'make rollback ENV=prod' }
      }
    }
  }

  post {
    always {
      withCredentials([string(credentialsId: 'chat-webhook', variable: 'WEBHOOK')]) {
        sh '''
          curl -fsS -X POST -H 'Content-Type: application/json' \
            -d "{\\"text\\":\\"$JOB_NAME #$BUILD_NUMBER finished\\"}" "$WEBHOOK" || true
        '''
      }
    }
    cleanup { sh 'docker image prune -f --filter until=168h' }
  }
}
```

Points that are special to Jenkins:

- **Single quotes around shell scripts.** In `sh '...'` the shell reads `$WEBHOOK` from the environment. In `sh "..."` Groovy puts the secret into the command text first, where it can end up in logs.
- **`when`** skips stages for pull requests. **`input`** pauses for approval. `beforeInput true` avoids asking when the stage would be skipped anyway.
- **`post`** inside a stage reacts to that stage's failure. The outer `post` runs for the whole pipeline.
- The agent is not thrown away after a run, so it keeps the build cache, and also fills its disk. Prune old images.
- Waiting for `input` keeps the agent busy. On a busy server, move the approval into its own stage with `agent none`.

## Caching

A cache reuses the result of work whose inputs did not change.

| Cache | Key | Watch out |
|---|---|---|
| Image layers | the instruction and the files it copies | one changed layer rebuilds everything after it |
| Dependency downloads | hash of `go.sum`, `package-lock.json` | never cache build outputs under the same key |
| Registry build cache | a separate repository or tag | grows without a clean-up rule |

A build that suddenly takes much longer usually means an early layer changed: a new base image, or `COPY . .` moved above the dependency step. Sometimes a cache hides a problem, so rebuild without it now and then (`--no-cache`), which also picks up system package fixes.

## Rolling back

```mermaid
flowchart TD
  bad["release is bad"] --> q{"did the schema or data change<br/>in a way old code cannot read?"}
  q -->|no| q2{"how fast must it be?"}
  q -->|yes| fwd["fix forward:<br/>a new release"]
  q2 -->|"now"| undo["rollout undo"]
  q2 -->|"minutes are fine"| redeploy["deploy the previous<br/>commit id"]
```

- `make rollback ENV=prod` uses the Deployment's history. It is fastest.
- `make deploy ENV=prod TAG=<previous commit id>` returns to a known image and the current manifests. It works because old images are kept, so set registry clean-up rules that protect released tags.
- Either way, fix the branch afterwards (`git revert`). Otherwise the next pipeline ships the fault again.
- A rollback does not undo database changes. [[release-strategies]] shows how to keep them compatible.

## When the pipeline fails

| Symptom | Likely cause |
|---|---|
| passes locally, fails in CI | different tool versions, a file that is not committed, a different CPU type |
| `denied` or `no basic auth credentials` on push | not logged in to the registry, or the role lacks push rights |
| `Not authorized to perform sts:AssumeRoleWithWebIdentity` | the trust rule's `sub` does not match, or `id-token: write` is missing |
| `tag is immutable` | a re-run tries to push the same commit again: skip the push when the image exists |
| deploy step times out | the pods are not ready: `kubectl describe pod`, events, logs |
| `exec format error` in the pod | image built for another CPU type: use `--platform` |
| secret visible in a log | Groovy interpolation or `set -x`. Replace the secret |

## Tasks

```task id=ci-make-local
title: Run the steps with make
manual: true
text: |
  In a project of your own (or a small "hello" service), write a Makefile with `lint`, `test` and `build` targets and run `make lint test build`. Check that the image tag is the commit id.
```

```task id=ci-first-workflow
title: A pull request check
manual: true
text: |
  Put the `check` job into a repository of your own and open a pull request with a failing test. See the pipeline turn red, fix it, see it turn green. Then make the check required before merging, in the branch protection settings.
```

```task id=ci-explain
title: Explain the design without looking
manual: true
text: |
  On paper, list the stages in order with one reason each. Then answer: why is nothing rebuilt for production, why does the pull request job have no credentials, and what would a rollback not undo? Compare with the sections above.
```

## What to remember

- Cheap checks first. Publish an image only after tests and scan pass.
- Tag with the commit id, deploy by digest, build once and promote the same image.
- Pull requests get no secrets. Cloud access comes from OIDC with a narrow trust rule.
- Keep the logic in a Makefile or scripts, and let the CI file say when to run it.
- Wait for the rollout, smoke test, and roll back automatically when either fails.
- A rollback restores code and manifests, not data.

## Go deeper

- [OpenID Connect](https://docs.github.com/en/actions/concepts/security/openid-connect): the GitHub documentation. What is inside the token and how a cloud provider decides to trust it.
- [Secure use reference for GitHub Actions](https://docs.github.com/en/actions/reference/security/secure-use): the GitHub documentation. Script injection, third-party actions, untrusted pull requests and runner hardening.
- [Jenkins Pipeline syntax](https://www.jenkins.io/doc/book/pipeline/syntax/): the Jenkins handbook. Every section and directive of a declarative `Jenkinsfile`.
- [Docker build in GitHub Actions](https://docs.docker.com/build/ci/github-actions/): the Docker documentation. The official actions for building and publishing images.
- [Continuous integration](https://martinfowler.com/articles/continuousIntegration.html): Martin Fowler's article on the practices behind the tool, such as small frequent merges and fixing a broken build first.
- [Continuous delivery](https://dora.dev/capabilities/continuous-delivery/): the DORA research programme. How to practise it, the common mistakes and how to measure progress.
- [Hello GitHub Actions](https://github.com/skills/hello-github-actions): a free GitHub Skills exercise that you do in your own copy of a repository; needs a GitHub account.
