---
summary: Keep secrets out of Git, know which images you run and prove where they came from.
time: 70 min
skills: supply-chain
---

A running application depends on two things that attackers want: the **secrets** it holds (passwords, API keys) and the **software** it is made of (your code, its libraries, the base image). This chapter shows where each one can leak or be swapped, and which tool closes which gap.

After it you can explain why base64 protects nothing, choose a way to keep secrets in Git or out of it, pin and scan images, sign them, and make the cluster refuse what it should not run.

## Part one: the model for secrets

A Kubernetes **Secret** is an object that holds small sensitive values. [[config|ConfigMaps and Secrets]] showed how pods read it. What it does not do is encrypt anything by itself. Look at where a value travels, and at who can see it at each stop.

```mermaid
flowchart LR
  dev["Developer laptop"] -->|"git push"| git["Git repository"]
  git -->|"pipeline or GitOps"| api["API server"]
  api -->|"stores"| etcd[("etcd")]
  api -->|"sends to the node"| pod["Pod: env or file"]
  pod -->|"may print it"| logs["Logs"]
```

| Stop | Who can read the value there | What protects it |
|---|---|---|
| Git | everyone who has ever cloned the repository | encrypt it, or do not put it there |
| API server | anyone RBAC lets `get` or `list` Secrets | RBAC |
| etcd | anyone with the disk or a backup | encryption at rest |
| Node | root on a node that runs the pod | node hardening, few people with node access |
| Pod and logs | anyone who can exec into the pod or read its logs | RBAC, careful code |

### Why a Secret in Git is a leak

A Secret manifest stores values as **base64**. Base64 is a way to write bytes as text. It has no key, so anyone can reverse it. Committing a Secret manifest is the same as committing the password in plain text.

Git also never forgets. Deleting the file in a new commit leaves it in the history, in every clone and in every fork.

> [!TRAP]
> If a secret reached Git, **replace the secret first** (change the password, revoke the key). Then remove it and set up a safe place for the new one. Rewriting history is optional cleanup. It cannot recall the copies other people already have.

### The options

> [!NOTE]
> The External Secrets Operator, Sealed Secrets and the other tools named here are installed and operated in [[platform-addons]].

You still want Git to describe your whole system ([[gitops]]). There are two families of answers: put an **encrypted** secret in Git, or put only a **reference** in Git and keep the value in a secret store.

```mermaid
flowchart TD
  q{"Where does the value live?"}
  q -->|"in Git, encrypted"| enc["Sealed Secrets<br/>SOPS with age"]
  q -->|"in an external store"| ext["External Secrets Operator<br/>CSI secrets store driver<br/>Vault tools"]
  enc --> k8s["Kubernetes Secret<br/>in the cluster"]
  ext --> k8s
  ext -->|"CSI and agents can skip the Secret"| file["File inside the pod"]
```

| Tool | How it works | Good when | The price |
|---|---|---|---|
| **Sealed Secrets** | You encrypt with the cluster's public key into a `SealedSecret` object. A controller in the cluster decrypts it into a Secret. | One or a few clusters, simple needs | If the controller's private key is lost and not backed up, every sealed file must be made again. By default a sealed value only works for one name and namespace. |
| **SOPS with age** | SOPS encrypts the values in a YAML file and leaves the keys readable. `age` provides the key pairs. The pipeline or a GitOps tool decrypts. | You like "edit a file, open a pull request" and have no secret store | You must hand out and rotate private keys. Removing a person does not take back what they already decrypted. |
| **External Secrets Operator** (ESO) | A controller reads a cloud secret store (AWS Secrets Manager, Google Secret Manager, Azure Key Vault and others) and creates Kubernetes Secrets. Git holds only the *name* of the secret. | You run in a cloud and want central audit and rotation | One more controller, and a store that costs money. The cluster needs an identity that may read the store. |
| **Secrets Store CSI driver** | A storage driver mounts secrets from the store directly into the pod as files when the pod starts. | You do not want the value kept as a Secret in etcd | Pods fail to start when the store is unreachable. Environment variables need an extra sync to a Secret. |
| **Vault** | A secret server with its own access rules. It can also issue **dynamic** credentials: a new database user that expires after an hour. | Many teams, strict audit, short-lived credentials | It is a serious system to run: unsealing, backups, high availability. |

Here is what each one looks like. A SOPS setup says which files are encrypted and for whom:

```yaml file=.sops.yaml local
creation_rules:
  - path_regex: environments/prod/.*\.enc\.yaml$
    encrypted_regex: ^(data|stringData)$
    age: age1replace-with-the-prod-public-key
  - path_regex: environments/dev/.*\.enc\.yaml$
    encrypted_regex: ^(data|stringData)$
    age: age1replace-with-the-dev-public-key
```

```sh local
age-keygen -o key.txt            # prints the public key (age1...); keep key.txt out of Git
sops --encrypt secret.yaml > environments/dev/db.enc.yaml
export SOPS_AGE_KEY_FILE=$PWD/key.txt
sops --decrypt environments/dev/db.enc.yaml | kubectl apply -f -
```

Separate keys per environment are the point: a developer's laptop can decrypt dev, and only the production cluster and a few people can decrypt prod.

With the External Secrets Operator, the file in Git contains no value at all. Check the `apiVersion` against the version you install.

```yaml file=external-secret.yaml local
apiVersion: external-secrets.io/v1
kind: ExternalSecret
metadata:
  name: shop-db
  namespace: shop
spec:
  refreshInterval: 1h              # how often to read the store again
  secretStoreRef:
    kind: ClusterSecretStore
    name: cloud-secrets            # says which store and which identity to use
  target:
    name: shop-db                  # the Kubernetes Secret to create
  data:
    - secretKey: password          # key inside that Secret
      remoteRef:
        key: prod/shop/db          # name of the entry in the store
        property: password
```

### Encryption at rest

By default the API server writes Secrets into **etcd** (the cluster's database, see [[architecture]]) as they are. Anyone who copies the disk or a backup reads them. **Encryption at rest** makes the API server encrypt before writing.

On a cluster you run yourself, you give the API server an encryption configuration:

```yaml file=encryption-config.yaml local
apiVersion: apiserver.config.k8s.io/v1
kind: EncryptionConfiguration
resources:
  - resources: ["secrets"]
    providers:
      - kms:                       # first provider: used for new writes
          apiVersion: v2
          name: cloud-kms
          endpoint: unix:///var/run/kms/plugin.sock
      - identity: {}               # lets the server still read old, unencrypted entries
```

Three things to remember:

- A **KMS** (key management service) is best, because the key that protects the data never sits on the same disk as the data. A static key written in this file is better than nothing, but whoever steals the machine gets both.
- Only **new writes** are encrypted. Rewrite existing Secrets once: `kubectl get secrets -A -o json | kubectl replace -f -`.
- It does nothing against someone who asks the API server. The API server decrypts for anyone RBAC allows.

Managed clusters differ: some encrypt Secrets with a key of yours only if you switch it on. Check your provider's documentation for what is on by default.

### Rotation

**Rotation** means replacing a secret with a new one. Design for it before you need it, because after a leak you will do it under pressure.

The safe order never has a moment without a working credential:

```mermaid
sequenceDiagram
  participant O as You
  participant D as Database
  participant S as Secret
  participant P as Pods
  O->>D: add a second user (or second password)
  O->>S: write the new credential
  O->>P: restart pods (kubectl rollout restart)
  P->>D: connect with the new credential
  O->>D: check nobody uses the old one, then delete it
```

Remember that environment variables are read once, at start. A changed Secret reaches them only after a restart. Mounted files update after a short delay, but your program must read the file again.

### RBAC on secrets

[[rbac|RBAC]] decides who may read a Secret. Three facts surprise people:

- `list` and `watch` return the full objects, values included. Allowing `list` but not `get` protects nothing.
- Anyone who may **create a pod** in a namespace can read any Secret there, by mounting it into their pod. You will see this below.
- Give the right to read specific Secrets with `resourceNames`, and only to what needs it. A ServiceAccount that does not call the API should have `automountServiceAccountToken: false`.

### What never to log

Logs are copied to other systems, kept for months and read by many people. Never write to them:

- passwords, tokens, API keys, private keys, session cookies, `Authorization` headers
- connection strings, which often contain the password (`postgres://user:password@host/db`)
- the whole environment (`env`), a whole request, or a whole configuration object "for debugging"
- in CI scripts, anything printed by `set -x` while a secret is in a variable

## Predict, then look

The cluster below is real, so you can check the claims above yourself.

```setup
title: Start with a clean cluster
text: This deletes everything in the browser cluster, so the commands below behave as shown.
reset: true
```

### A Secret is only encoded

Make a namespace and a Secret:

```sh run
kubectl create namespace vault
kubectl -n vault create secret generic db --from-literal=password=s3cr3t-pass
```

```predict
You print the Secret as YAML. Will you see the password, stars, or something unreadable?
---
Something that looks unreadable and is not. It is base64, and the next command reverses it without any key.
```

```sh run
kubectl -n vault get secret db -o yaml
kubectl -n vault get secret db -o jsonpath='{.data.password}' | base64 -d; echo
```

```output
data:
  password: czNjcjN0LXBhc3M=
...
s3cr3t-pass
```

### Credentials for a private registry

A **registry** is the server that stores images. A private one needs a login. Kubernetes keeps it in a Secret of type `kubernetes.io/dockerconfigjson`, and a pod points to it with `imagePullSecrets`. The login below is fake.

```sh run
kubectl -n vault create secret docker-registry regcred --docker-server=registry.example.com --docker-username=ci-puller --docker-password=not-a-real-token
kubectl -n vault get secret regcred -o jsonpath='{.type}'; echo
kubectl -n vault get secret regcred -o jsonpath='{.data.\.dockerconfigjson}' | base64 -d; echo
```

```output
kubernetes.io/dockerconfigjson
{"auths":{"registry.example.com":{"username":"ci-puller","password":"not-a-real-token","auth":"Y2ktcHVsbGVyOm5vdC1hLXJlYWwtdG9rZW4="}}}
```

The same story: readable by anyone who may read Secrets. Give a registry login that can only **pull**.

Writing `imagePullSecrets` into every pod is tedious. Attach it to a ServiceAccount instead, and every new pod of that account gets it.

```sh run
kubectl -n vault create serviceaccount web
kubectl -n vault patch serviceaccount web -p '{"imagePullSecrets":[{"name":"regcred"}]}'
kubectl -n vault run p1 --image=bootcamp/app:v1 --overrides='{"spec":{"serviceAccountName":"web"}}'
kubectl -n vault get pod p1 -o jsonpath='{.spec.imagePullSecrets}'; echo
```

```output
[{"name":"regcred"}]
```

You never wrote that field on the pod. An **admission** step (a check that runs inside the API server before an object is saved) added it.

### RBAC that says no to secrets

Create an account that may look at pods and ConfigMaps only.

```sh run
kubectl -n vault create serviceaccount viewer
kubectl -n vault create role app-reader --verb=get,list,watch --resource=pods,configmaps
kubectl -n vault create rolebinding viewer-reads --role=app-reader --serviceaccount=vault:viewer
```

```predict
`viewer` lists the pods and then asks for the Secret `db`. What happens to each request?
---
The list works. The Secret request is refused with `Forbidden`, because RBAC only adds permissions and nothing added this one.
```

```sh run fails
kubectl -n vault get pods --as=system:serviceaccount:vault:viewer
kubectl -n vault get secret db --as=system:serviceaccount:vault:viewer
```

```output
Error from server (Forbidden): secrets "db" is forbidden: User "system:serviceaccount:vault:viewer" cannot get resource "secrets" in API group "" in the namespace "vault"
```

## Break it: read a secret without permission to read secrets

Now an account that deploys applications. It may create pods and read their logs. It may **not** read Secrets.

```sh run
kubectl -n vault create serviceaccount deployer
kubectl -n vault create role pod-runner --verb=get,list,create,patch --resource=pods,pods/log
kubectl -n vault create rolebinding deployer-runs --role=pod-runner --serviceaccount=vault:deployer
```

```yaml file=peek.yaml
apiVersion: v1
kind: Pod
metadata:
  name: peek
  namespace: vault
spec:
  restartPolicy: Never
  containers:
  - name: peek
    image: busybox:1.37
    command: ["sh", "-c", "cat /secret/password; echo"]
    volumeMounts:
    - {name: db, mountPath: /secret, readOnly: true}
    resources:
      limits: {memory: 48Mi}
  volumes:
  - name: db
    secret: {secretName: db}
```

```predict
`deployer` cannot `get` Secrets. It creates this pod that mounts the Secret `db` and prints it. Is the pod refused?
---
No. RBAC checks the request "create a pod". It does not check what the pod mounts. The kubelet fetches the Secret for the pod, and the log shows the password.
```

```sh run
kubectl apply -f peek.yaml --as=system:serviceaccount:vault:deployer
kubectl -n vault wait --for=jsonpath='{.status.phase}'=Succeeded pod/peek --timeout=90s
kubectl -n vault logs peek --as=system:serviceaccount:vault:deployer
```

```output
pod/peek created
pod/peek condition met
s3cr3t-pass
```

> [!WHY]
> This is why "may create pods" means "may use everything in this namespace". Separate what must not mix into **different namespaces**, and use an admission policy if some pods must not mount some Secrets.

## Part two: the supply chain

The **software supply chain** is everything between a line of source code and a running container. Each link can be broken or swapped.

```mermaid
flowchart LR
  src["Source code"] --> deps["Libraries"]
  deps --> build["CI build"]
  base["Base image"] --> build
  build --> reg["Registry"]
  reg -->|"admission check"| cluster["Cluster"]
```

| Link | The question | The answer |
|---|---|---|
| Source | Who can merge? Are there secrets in it? | branch protection, review, a secret scanner |
| Libraries | Which versions, with which known holes? | lock files, scanning, updates |
| Base image | Who made it and can it change under you? | a trusted source, pinned by digest |
| Build | Could someone change it on the way? | a clean CI runner, no long-lived keys |
| Registry | Who may push? | narrow push rights, immutable tags |
| Cluster | Is this really the image we built? | signatures checked at admission |

### Choose a small base image

Every program in an image is something that can have a flaw and something an attacker can use. A smaller image has fewer of both.

| Base | Contains | Use it for |
|---|---|---|
| a full distribution (`debian`, `ubuntu`) | a shell, a package manager, many tools | builds, or when you really need them |
| `-slim` or `alpine` variants | a much smaller system with a shell | most interpreted languages. Alpine uses a different C library (musl), so test |
| **distroless** | your program and the few files it needs, no shell | compiled programs and runtimes in production |
| `scratch` | nothing at all | a single static binary |

A **multi-stage build** ([[containers]]) compiles in a big image and copies only the result into a small one. Run as a numeric non-root user, so the `restricted` [[pod-security|Pod Security]] level can check it.

```dockerfile file=Dockerfile local
# Versions are examples: check the current ones.
FROM golang:1.24 AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 go build -o /out/api ./cmd/api

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /out/api /api
USER 65532
ENTRYPOINT ["/api"]
```

Without a shell you cannot `kubectl exec` into it. Use `kubectl debug` on a real cluster, which adds a temporary tool container next to it.

### Pin by digest

A **tag** (`nginx:1.31`) is a label that can be moved to a different image at any time. A **digest** (`nginx@sha256:...`) is a hash of the image's content, so it can only ever mean one thing.

```sh local
docker pull nginx:1.31
docker image inspect nginx:1.31 --format '{{index .RepoDigests 0}}'
```

```yaml file=pinned-image.yaml local
# In a Deployment's pod template. The tag is for people; the digest decides.
containers:
  - name: api
    image: registry.example.com/shop/api:1.4.2@sha256:<64-hex-characters>
```

Pinning means you do not get security fixes by accident. A bot updates the digest in a pull request (see below), so you get them on purpose.

### Scan images

A **scanner** compares the packages in an image with a database of known vulnerabilities (each has a **CVE** number). [Trivy](https://trivy.dev/) is a common one.

```sh local
trivy image --severity HIGH,CRITICAL --ignore-unfixed registry.example.com/shop/api:1.4.2
trivy image --exit-code 1 --severity CRITICAL --ignore-unfixed registry.example.com/shop/api:1.4.2
trivy config ./k8s          # mistakes in manifests and Dockerfiles
trivy fs --scanners secret .   # secrets left in the source tree
```

`--exit-code 1` makes the command fail, which stops a pipeline ([[ci-pipelines]]). When a scan shows a hundred findings, ask two questions first: **is a fixed version available**, and **is the vulnerable code used** by your program? Changing to a smaller base image often removes more findings than a month of patching.

Also scan images that are already running, on a schedule. An image that was clean on Monday can be vulnerable on Friday.

> [!NOTE]
> Scanners and their release pipelines are part of your supply chain too. Pin their versions, and in CI pin third-party actions and tools to a full commit id or digest.

### SBOM: the ingredient list

A **software bill of materials** (SBOM) is a machine-readable list of every package in an image. When the next famous library flaw appears, you search your SBOMs and know in minutes which images contain it.

```sh local
trivy image --format cyclonedx --output sbom.cdx.json registry.example.com/shop/api:1.4.2
trivy sbom sbom.cdx.json       # scan the list again later, without the image
```

The common formats are CycloneDX and SPDX. **Provenance** is a related record: a signed statement of which source, commit and build system made the image. The [SLSA](https://slsa.dev/) levels describe how trustworthy that record is.

### Sign and verify with cosign

A signature answers one question: did *our pipeline* make this image? [cosign](https://docs.sigstore.dev/), from the Sigstore project, signs a digest and stores the signature in the registry next to the image.

With **keyless** signing there is no private key to store. The CI job proves who it is with a short-lived identity token (OIDC, explained in [[ci-pipelines]]), and the signature records that identity.

```mermaid
sequenceDiagram
  participant CI as CI job
  participant S as Sigstore
  participant R as Registry
  participant K as Cluster admission
  CI->>S: here is my identity token
  S-->>CI: short-lived certificate
  CI->>R: push image and signature
  K->>R: fetch signature for the digest
  K->>K: signed by our workflow on main?
  K-->>CI: admit or deny
```

```sh local
# in CI, after the push: sign the digest, not the tag
cosign sign --yes registry.example.com/shop/api@sha256:<digest>
cosign attest --yes --type cyclonedx --predicate sbom.cdx.json registry.example.com/shop/api@sha256:<digest>

# anyone can verify: say WHO must have signed, or the check means little
cosign verify \
  --certificate-identity https://github.com/example-org/shop/.github/workflows/release.yml@refs/heads/main \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  registry.example.com/shop/api@sha256:<digest>
```

With a key pair instead: `cosign generate-key-pair`, then `cosign sign --key cosign.key` and `cosign verify --key cosign.pub`. Now you must protect and rotate `cosign.key`.

### Admission: make the cluster refuse

> [!NOTE]
> [[policy-as-code]] covers these policies in depth, including image signature checks with Kyverno and how to roll a policy out without breaking deployments.

Signing is useless until something checks. **Admission control** is the step where the API server may reject an object before saving it.

- [[pod-security|Pod Security Admission]] checks how a pod is allowed to run.
- A **ValidatingAdmissionPolicy** is built into Kubernetes. You write rules as short expressions (CEL). It can check fields, but it cannot contact a registry, so it cannot verify signatures.
- A policy engine such as [Kyverno](https://kyverno.io/) or the Sigstore policy-controller runs as a webhook and **can** verify signatures.

Try the built-in one. It demands that images in marked namespaces are written with a digest.

```yaml file=require-digest.yaml apply
apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingAdmissionPolicy
metadata:
  name: require-digest
spec:
  failurePolicy: Fail
  matchConstraints:
    resourceRules:
    - apiGroups: [""]
      apiVersions: ["v1"]
      operations: ["CREATE", "UPDATE"]
      resources: ["pods"]
  validations:
  - expression: object.spec.containers.all(c, c.image.contains('@sha256:'))
    message: images must be pinned by digest
---
apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingAdmissionPolicyBinding
metadata:
  name: require-digest
spec:
  policyName: require-digest
  validationActions: ["Deny"]
  matchResources:
    namespaceSelector:
      matchLabels:
        digest-only: "true"
```

```sh run
kubectl create namespace pinned
kubectl label namespace pinned digest-only=true
sleep 5
```

```sh run fails
kubectl -n pinned run web --image=bootcamp/app:v1
```

```output
The pods "web" is invalid: : ValidatingAdmissionPolicy 'require-digest' with binding 'require-digest' denied request: images must be pinned by digest
```

A real policy also covers `initContainers`, and starts with `validationActions: ["Warn"]` so you see who would be blocked before you block them.

A signature policy with Kyverno looks like this in its older policy kind, `ClusterPolicy`, which many clusters and articles still use. Kyverno deprecated that kind in version 1.19, and its migration guide names version 1.20 for the removal. For a current cluster, write the same rule as an `ImageValidatingPolicy`: [[policy-as-code]] shows it in full, next to the other new policy kinds.

```yaml file=verify-signature.yaml local
apiVersion: kyverno.io/v1
kind: ClusterPolicy
metadata:
  name: verify-shop-images
spec:
  validationFailureAction: Enforce
  webhookTimeoutSeconds: 15
  rules:
    - name: signed-by-our-pipeline
      match:
        any:
          - resources:
              kinds: ["Pod"]
              namespaces: ["shop"]
      verifyImages:
        - imageReferences: ["registry.example.com/shop/*"]
          mutateDigest: true          # replaces the tag with the digest that was verified
          attestors:
            - entries:
                - keyless:
                    subject: https://github.com/example-org/shop/.github/workflows/release.yml@refs/heads/main
                    issuer: https://token.actions.githubusercontent.com
```

> [!WARNING]
> A webhook sits in the path of every matching request. If it is down and set to fail closed, no new pods start, including the ones needed to repair it. Run it with several replicas and leave system namespaces out.

### Private registries in production

On managed clouds, nodes usually pull from the cloud's own registry with the node's identity, so you need no pull Secret. For other registries use a pull-only token in an `imagePullSecrets` Secret, delivered by one of the secret tools above. Turn on **immutable tags** so a pushed tag cannot be overwritten, and add clean-up rules that never delete images still in use.

### Dependency updates

Old dependencies are the largest source of known holes. A bot such as **Dependabot** or **Renovate** opens a pull request when a library, a base image digest or a CI action has a new version. Your tests decide whether it is safe to merge.

```yaml file=.github/dependabot.yml local
version: 2
updates:
  - package-ecosystem: gomod
    directory: /
    schedule: {interval: weekly}
  - package-ecosystem: docker
    directory: /
    schedule: {interval: weekly}
  - package-ecosystem: github-actions
    directory: /
    schedule: {interval: weekly}
```

## Tasks

```task id=supply-pull-secret
title: Give the account `builder` its own pull secret
text: |
  In the namespace `vault` (create it if you reset the cluster), make a registry Secret named `mirror-cred` for `mirror.example.com` with any fake user and password. Make a ServiceAccount `builder` whose pods pull with it.
test: |
  [ "$(kubectl -n vault get secret mirror-cred -o jsonpath='{.type}')" = "kubernetes.io/dockerconfigjson" ] &&
  [ "$(kubectl -n vault get serviceaccount builder -o jsonpath='{.imagePullSecrets[0].name}')" = "mirror-cred" ]
hint: |
  `kubectl create secret docker-registry`, then `kubectl patch serviceaccount`.
solution: |
  kubectl -n vault create secret docker-registry mirror-cred --docker-server=mirror.example.com --docker-username=pull --docker-password=fake
  kubectl -n vault create serviceaccount builder
  kubectl -n vault patch serviceaccount builder -p '{"imagePullSecrets":[{"name":"mirror-cred"}]}'
```

```task id=supply-rbac
title: An account that sees pods but no secrets
text: |
  In `vault`, create a ServiceAccount `dashboard`. It must be able to list pods there and must not be able to read Secrets.
test: |
  kubectl -n vault get pods --as=system:serviceaccount:vault:dashboard >/dev/null 2>&1 &&
  ! kubectl -n vault get secrets --as=system:serviceaccount:vault:dashboard >/dev/null 2>&1
hint: |
  You need a ServiceAccount, a Role for `pods` only, and a RoleBinding.
solution: |
  kubectl -n vault create serviceaccount dashboard
  kubectl -n vault create role pods-only --verb=get,list --resource=pods
  kubectl -n vault create rolebinding dashboard-pods --role=pods-only --serviceaccount=vault:dashboard
```

## Review

```task id=supply-review-podsec
title: Run a pod that a restricted namespace accepts
skill: podsec
kind: review
text: |
  Create the namespace `fort` so that it enforces the `restricted` Pod Security Standard. Then run a pod named `guard` in it from `bootcamp/app:v1`, and get it Ready.
test: |
  [ "$(kubectl get namespace fort -o jsonpath='{.metadata.labels.pod-security\.kubernetes\.io/enforce}')" = "restricted" ] &&
  [ "$(kubectl -n fort get pod guard -o jsonpath='{.status.containerStatuses[0].ready}')" = "true" ]
hint: |
  Restricted wants four things: run as non-root, a seccomp profile, no privilege escalation, and all capabilities dropped. The error message names each one that is missing.
solution: |
  kubectl create namespace fort
  kubectl label namespace fort pod-security.kubernetes.io/enforce=restricted
  kubectl -n fort run guard --image=bootcamp/app:v1 --overrides='{"spec":{"securityContext":{"runAsNonRoot":true,"seccompProfile":{"type":"RuntimeDefault"}},"containers":[{"name":"guard","image":"bootcamp/app:v1","securityContext":{"allowPrivilegeEscalation":false,"capabilities":{"drop":["ALL"]}},"resources":{"limits":{"memory":"64Mi"}}}]}}'
  kubectl -n fort wait --for=condition=Ready pod/guard --timeout=60s
```

## What to remember

- Base64 is not encryption. A Secret in Git is a leaked secret: replace it first.
- Keep secrets in Git encrypted (Sealed Secrets, SOPS) or keep only a reference (External Secrets, CSI driver, Vault).
- Turn on encryption at rest, and remember it does not stop anyone who may ask the API.
- `list` on Secrets reveals values, and the right to create pods reveals every Secret in the namespace.
- Use small base images, pin them by digest, scan them, and let a bot propose updates.
- A signature matters only when admission verifies it, and says who must have signed.

## Go deeper

- [Good practices for Kubernetes Secrets](https://kubernetes.io/docs/concepts/security/secrets-good-practices/): the Kubernetes documentation. A short checklist split between cluster administrators and developers.
- [Encrypting confidential data at rest](https://kubernetes.io/docs/tasks/administer-cluster/encrypt-data/): the Kubernetes documentation. The full procedure behind encryption at rest, including how to verify it and rotate the key.
- [External Secrets Operator: API overview](https://external-secrets.io/latest/introduction/overview/): the project's own guide. Explains `SecretStore` and `ExternalSecret`, and who should be allowed to edit each.
- [Secrets Management Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Secrets_Management_Cheat_Sheet.html): OWASP. Best practice beyond Kubernetes: the life of a secret, auditing, CI/CD and emergency access.
- [Verifying signatures](https://docs.sigstore.dev/cosign/verifying/verify/): the Sigstore documentation. Every form of `cosign verify`, including attestations and keyless identity checks.
- [SLSA build track](https://slsa.dev/spec/v1.2/build-track-basics): the SLSA specification. What each build level asks of your build system, in one page.
- [Securing Your Software Supply Chain with Sigstore (LFS182)](https://training.linuxfoundation.org/training/securing-your-software-supply-chain-with-sigstore-lfs182/): a free online course from the Linux Foundation with hands-on labs; needs an account.
