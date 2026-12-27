---
summary: Run a cluster from a Git repository with Argo CD or Flux, and promote, roll back and detect drift through Git.
time: 65 min
skills: gitops
---

After a few months of `kubectl apply` by hand and from pipelines, nobody can say for sure what is running in the cluster or who changed it. **GitOps** answers this with one rule: the cluster runs what a Git repository says, and a program in the cluster keeps it that way.

After this chapter you can explain pull-based deployment, lay out a configuration repository, read Argo CD and Flux manifests, promote a change between environments, and handle the problems that come with it.

The browser cluster has no access to Git servers and cannot run these tools, so the manifests here are for your own cluster. A kind cluster and a Git repository are enough to try them.

## The model

With **push** deployment, a pipeline holds the keys to the cluster and sends changes to it. With **pull** deployment, an agent inside the cluster reads Git and applies what it finds. The pipeline only writes to Git. Look at who has access to what.

```mermaid
flowchart LR
  dev["Developer"] -->|"pull request"| git["Config repository"]
  ci["CI pipeline"] -->|"commit new image"| git
  agent["Agent in the cluster<br/>Argo CD or Flux"] -->|"1 pull"| git
  agent -->|"2 apply"| api["API server"]
  api -->|"3 compare"| agent
```

The agent runs the same kind of loop as the controllers in [[architecture]]: compare what is wanted with what exists, then act. Here "what is wanted" is in Git.

| | Push (pipeline applies) | Pull (GitOps) |
|---|---|---|
| Who holds cluster rights | the CI system, from outside | an agent inside the cluster |
| Manual change in the cluster | stays until the next deploy | is detected, and reverted if you allow it |
| "What is running?" | read pipeline logs | read the repository |
| Result of a deploy | in the pipeline log | in the agent's status |
| Extra things to run | none | the agent |

Push is fine for one small team and one cluster. Pull pays off with several clusters or environments, or when you need an audit trail.

### Git as the source of truth

For this to hold:

- **Everything declarative is in Git**: Deployments, Services, config, policies, the agent's own settings.
- **The only way to change is a commit**, reviewed like code. The history answers who, what, when and why.
- **The cluster's state can be rebuilt** from the repository. Data in volumes and secrets held elsewhere cannot, so back them up separately.

## Repository layout

Use **two repositories**: the application's code, and its deployment configuration.

```mermaid
flowchart LR
  app["app repo<br/>code, Dockerfile"] -->|"CI builds"| reg["registry"]
  app -->|"CI commits the digest"| cfg["config repo<br/>YAML per environment"]
  cfg --> st["staging cluster"]
  cfg --> pr["prod cluster"]
  reg --> st
  reg --> pr
```

Why separate: a configuration change does not rebuild code, the commit that updates an image does not trigger the pipeline again, and fewer people need write access to production configuration.

```
shop-config/
  apps/
    api/
      base/                  Deployment, Service, kustomization.yaml
      overlays/staging/      kustomization.yaml  (image digest, replicas)
      overlays/prod/         kustomization.yaml
  infrastructure/            namespaces, ingress controller, cert-manager, policies
  clusters/
    staging/                 what this cluster runs (Flux objects or Argo apps)
    prod/
```

**Environments are folders, not branches.** With a branch per environment you promote by merging, which drags along every other difference, and merge conflicts appear in the files that must differ. With folders, one branch shows all environments side by side, and promoting is a small, readable change.

## Argo CD

> [!NOTE]
> This section is the short version. [[argo-cd]] goes through Argo CD in depth: projects and access, sync waves and hooks, ApplicationSets, many clusters, and how to run it day to day.

[Argo CD](https://argo-cd.readthedocs.io/) has a web interface and two main objects (both are custom resources, see [[operators-crds]]):

- **Application**: "take this folder of this repository and keep that namespace of that cluster equal to it".
- **AppProject**: a fence. It limits which repositories, clusters, namespaces and kinds a group of Applications may use.

Install it on a test cluster (check the current instructions):

```sh local
kubectl create namespace argocd
kubectl apply -n argocd --server-side --force-conflicts \
  -f https://raw.githubusercontent.com/argoproj/argo-cd/stable/manifests/install.yaml
kubectl -n argocd rollout status deploy/argocd-server
kubectl -n argocd port-forward svc/argocd-server 8080:443
```

```yaml file=argocd/project-shop.yaml local
apiVersion: argoproj.io/v1alpha1
kind: AppProject
metadata:
  name: shop
  namespace: argocd
spec:
  description: The shop services
  sourceRepos:
    - https://git.example.com/example-org/shop-config.git
  destinations:
    - server: https://kubernetes.default.svc     # the cluster Argo CD runs in
      namespace: shop-*
  clusterResourceWhitelist:                      # cluster-wide kinds it may create
    - {group: "", kind: Namespace}
```

```yaml file=argocd/app-api-prod.yaml local
apiVersion: argoproj.io/v1alpha1
kind: Application
metadata:
  name: api-prod
  namespace: argocd
  finalizers:
    - resources-finalizer.argocd.argoproj.io    # deleting the app deletes what it made
spec:
  project: shop
  source:
    repoURL: https://git.example.com/example-org/shop-config.git
    targetRevision: main
    path: apps/api/overlays/prod
  destination:
    server: https://kubernetes.default.svc
    namespace: shop-prod
  syncPolicy:
    automated:
      prune: true          # delete objects that were removed from Git
      selfHeal: true       # undo manual changes
    syncOptions:
      - CreateNamespace=true
      - RespectIgnoreDifferences=true   # also leave ignored fields alone when syncing
    retry:
      limit: 5
      backoff: {duration: 10s, factor: 2, maxDuration: 3m}
  ignoreDifferences:
    - group: apps
      kind: Deployment
      jsonPointers:
        - /spec/replicas   # an autoscaler owns this field
```

What the settings decide:

| Setting | Off | On |
|---|---|---|
| `automated` | a person presses **Sync** | every commit is applied |
| `prune` | removed files leave their objects behind | they are deleted |
| `selfHeal` | drift is shown but left alone | drift is reverted |

Argo CD shows two separate things. **Sync status** says whether the cluster matches Git (`Synced`, `OutOfSync`). **Health** says whether the objects work (`Healthy`, `Progressing`, `Degraded`), for example whether a Deployment's pods are ready. `Synced` and `Degraded` means: your change arrived and it is broken.

It looks at Git every few minutes. A webhook from the Git server makes it react at once.

### Order: waves and hooks

By default everything is applied together, in a sensible kind order. When order matters, give objects a **sync wave** number. Lower waves go first, and the next wave starts only when the earlier one is healthy. A **hook** runs at a stage of the sync, for example a migration before anything changes.

```yaml file=apps/api/base/migrate-job.yaml local
apiVersion: batch/v1
kind: Job
metadata:
  name: migrate
  annotations:
    argocd.argoproj.io/hook: PreSync
    argocd.argoproj.io/hook-delete-policy: BeforeHookCreation
spec:
  backoffLimit: 1
  template:
    spec:
      restartPolicy: Never
      containers:
        - name: migrate
          image: shop-api          # the overlay replaces it with the real image
          args: ["migrate"]
```

```yaml file=apps/api/base/wave-example.yaml local
# goes on an object that must exist before the others (waves can be negative)
metadata:
  annotations:
    argocd.argoproj.io/sync-wave: "-1"
```

### Many applications

Writing one Application per service and environment gets repetitive. Two patterns help:

- **App of apps**: one root Application points at a folder that contains Application manifests. Adding a service is adding a file.
- **ApplicationSet**: a template plus a generator that produces Applications from a list, from folders in Git, or from the clusters Argo CD knows.

```yaml file=argocd/appset.yaml local
apiVersion: argoproj.io/v1alpha1
kind: ApplicationSet
metadata:
  name: shop-staging
  namespace: argocd
spec:
  goTemplate: true
  generators:
    - git:
        repoURL: https://git.example.com/example-org/shop-config.git
        revision: main
        directories:
          - path: apps/*/overlays/staging
  template:
    metadata:
      name: '{{index .path.segments 1}}-staging'
    spec:
      project: shop
      source:
        repoURL: https://git.example.com/example-org/shop-config.git
        targetRevision: main
        path: '{{.path.path}}'
      destination:
        server: https://kubernetes.default.svc
        namespace: shop-staging
      syncPolicy:
        automated: {prune: true, selfHeal: true}
        syncOptions: [CreateNamespace=true]
```

A root application for the app-of-apps pattern is an ordinary Application whose folder holds other Applications. It is the one object you apply by hand:

```yaml file=argocd/root.yaml local
apiVersion: argoproj.io/v1alpha1
kind: Application
metadata:
  name: root
  namespace: argocd
spec:
  project: default
  source:
    repoURL: https://git.example.com/example-org/shop-config.git
    targetRevision: main
    path: argocd            # projects, applications and application sets live here
  destination:
    server: https://kubernetes.default.svc
    namespace: argocd
  syncPolicy:
    automated: {prune: false, selfHeal: true}
```

```sh local
kubectl apply -f argocd/root.yaml        # once, on a new cluster
argocd app list
argocd app diff api-prod                 # what differs between Git and the cluster
argocd app sync api-prod                 # apply now
argocd app history api-prod
```

Pruning is off on the root on purpose: removing one file by mistake must not delete a whole application.

## Flux

[Flux](https://fluxcd.io/) does the same job as a set of small controllers, with no built-in web interface. You describe **where** to read and **what** to apply as separate objects.

| Flux object | Argo CD equivalent | Says |
|---|---|---|
| `GitRepository` | the `repoURL` in an Application | where to read, and how often |
| `Kustomization` | Application with a Kustomize folder | which folder to apply |
| `HelmRelease` | Application with a Helm chart | which chart and values to install |

`flux bootstrap` installs Flux **and** commits its own manifests to your repository, so Flux manages itself from then on.

```sh local
flux check --pre
flux bootstrap github --owner=example-org --repository=shop-config \
  --branch=main --path=clusters/prod
```

```yaml file=clusters/prod/source.yaml local
apiVersion: source.toolkit.fluxcd.io/v1
kind: GitRepository
metadata:
  name: shop-config
  namespace: flux-system
spec:
  interval: 1m
  url: https://git.example.com/example-org/shop-config.git
  ref: {branch: main}
  secretRef: {name: shop-config-auth}     # read-only credentials
```

```yaml file=clusters/prod/apps.yaml local
apiVersion: kustomize.toolkit.fluxcd.io/v1
kind: Kustomization
metadata:
  name: infrastructure
  namespace: flux-system
spec:
  interval: 10m
  sourceRef: {kind: GitRepository, name: shop-config}
  path: ./infrastructure
  prune: true
  wait: true                 # report ready only when the objects are healthy
---
apiVersion: kustomize.toolkit.fluxcd.io/v1
kind: Kustomization
metadata:
  name: api
  namespace: flux-system
spec:
  interval: 10m
  dependsOn:
    - name: infrastructure   # namespaces and CRDs first
  sourceRef: {kind: GitRepository, name: shop-config}
  path: ./apps/api/overlays/prod
  prune: true
  wait: true
  timeout: 5m
  decryption:                # decrypt SOPS files on the way in
    provider: sops
    secretRef: {name: sops-age}
```

A Helm release, using a chart kept in the same repository ([[helm]]):

```yaml file=clusters/prod/worker.yaml local
apiVersion: helm.toolkit.fluxcd.io/v2
kind: HelmRelease
metadata:
  name: worker
  namespace: shop-prod
spec:
  interval: 10m
  chart:
    spec:
      chart: ./charts/shop-service
      sourceRef: {kind: GitRepository, name: shop-config, namespace: flux-system}
  values:
    replicaCount: 2
  install:
    remediation: {retries: 3}
  upgrade:
    remediation: {retries: 3, strategy: rollback}
  driftDetection:
    mode: enabled
```

```sh local
flux get kustomizations
flux reconcile kustomization api --with-source      # do not wait for the interval
flux events --for Kustomization/api
```

Choose Argo CD when people want to see and click through the state of many applications. Choose Flux when you prefer small building blocks managed purely as YAML. Do not let both manage the same objects.

## Promotion

**Promoting** means moving a tested version to the next environment. With folders, it is copying one line.

```mermaid
sequenceDiagram
  participant CI
  participant G as Config repo
  participant S as Staging
  participant H as You
  participant P as Prod
  CI->>G: commit digest to overlays/staging
  S->>G: pull and apply
  CI->>S: smoke tests
  CI->>G: open pull request: same digest to overlays/prod
  H->>G: review and merge
  P->>G: pull and apply
```

```yaml file=apps/api/overlays/prod/kustomization.yaml local
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
namespace: shop-prod
resources:
  - ../../base
images:
  - name: shop-api
    newName: registry.example.com/shop/api
    digest: sha256:0000000000000000000000000000000000000000000000000000000000000000   # written by CI
```

The pipeline step that writes it ([[ci-pipelines]]):

```sh local
git clone --depth 1 "$CONFIG_REPO_URL" cfg && cd cfg/apps/api/overlays/staging
kustomize edit set image shop-api=registry.example.com/shop/api@"$DIGEST"
git commit -am "api: staging to $GIT_SHA"
git pull --rebase && git push
```

Give CI write access to the configuration repository only, with branch rules that require a review for anything under `overlays/prod`.

### Image update automation

The agent can also watch the registry and write the commit itself: Flux has image automation controllers, and Argo CD has the separate Image Updater. It suits development and staging. For production, a pull request that a person merges is usually worth the minute it costs. Whatever you choose, the update must end up **in Git**, not only in the cluster.

## Secrets with GitOps

Everything is in Git, and secrets must not be in Git as plain text. The options from [[secrets-supply-chain]] fit like this:

- **SOPS**: encrypted files in the repository. Flux decrypts them itself. Argo CD needs a plugin or an operator in the cluster.
- **Sealed Secrets**: commit `SealedSecret` objects. Works with both.
- **External Secrets Operator**: commit only `ExternalSecret` objects. Works with both, and rotation needs no commit.

## Drift

**Drift** is any difference between Git and the cluster: someone ran `kubectl edit`, another controller changed a field, or a sync failed half way. The agent compares continuously and reports `OutOfSync` or a drift event. Send these to your alerts: with self-heal off, an unnoticed difference is exactly what GitOps was meant to remove.

### Know when it breaks

A pipeline that deploys tells you in its own log when something fails. With pull deployment, the failure happens later, inside the cluster, and nobody is watching unless you arrange it. Do both of these:

- **Notifications**: Argo CD Notifications and the Flux notification controller send a message to chat when a sync fails or an app becomes unhealthy, and can write the result back to the Git commit.
- **A check after promotion**: the pipeline waits for the agent to report the new revision healthy (`argocd app wait api-staging --health --timeout 300`), then runs the smoke test. Otherwise it would test the old version and pass.

Both agents also expose metrics. Alert on an application that stays out of sync or unhealthy for more than a few minutes.

## Rollback is `git revert`

```sh local
git log --oneline -- apps/api/overlays/prod
git revert <commit>      # a new commit that undoes it
git push
```

The agent applies the old state like any other change, and the history shows what happened. Using a rollback button or `helm rollback` against an agent with self-heal is useless: it will put the newest Git state back. A revert does not undo database migrations ([[release-strategies]]).

## What goes wrong

```mermaid
flowchart TD
  s["OutOfSync or<br/>keeps syncing"] --> a{"who else writes<br/>the field?"}
  a -->|"autoscaler or webhook"| i["remove it from Git or<br/>ignore that difference"]
  a -->|"a person"| h["put the change in Git,<br/>or pause sync"]
  a -->|"no one: apply fails"| e["read the sync error:<br/>order, permissions, YAML"]
```

| Problem | Why | Fix |
|---|---|---|
| permanently `OutOfSync`, or syncing in a loop | something changes a field after apply: an autoscaler's `replicas`, a webhook adding defaults | leave the field out of Git, or `ignoreDifferences` |
| your hotfix disappears after a minute | self-heal did its job | commit the fix. In an incident, pause first (`argocd app set api-prod --sync-policy none`, or `flux suspend kustomization api`) and resume afterwards |
| `no matches for kind ...` on first sync | a custom object is applied before its CustomResourceDefinition | put CRDs in an earlier wave or a `dependsOn` Kustomization |
| removed a file, object still there | prune is off | turn it on, or delete by hand |
| pruning deleted data | a namespace or PersistentVolumeClaim left Git | protect them (`argocd.argoproj.io/sync-options: Prune=false`, or `kustomize.toolkit.fluxcd.io/prune: disabled`) |
| nothing updates | bad repository credentials, wrong path or branch | read the status of the Application or the GitRepository |
| two agents or an agent plus a pipeline fight | two owners for one object | exactly one owner |

> [!WARNING]
> Whoever can merge to the configuration repository can change the cluster. Protect its main branch and require reviews, and keep the Git credentials of the agent read-only.

## Tasks

```task id=gitops-argo
title: Sync a folder with Argo CD
manual: true
text: |
  On a kind cluster, install Argo CD and point an Application with `automated`, `prune` and `selfHeal` at a folder of your own repository that holds a small Deployment. Change the replica count with `kubectl scale` and watch it come back. Then change it in Git and watch it apply.
```

```task id=gitops-revert
title: Roll back with a revert
manual: true
text: |
  Commit an image tag that does not exist. Watch the app become `Degraded` (or the Flux Kustomization not ready). Fix it with `git revert` only, without touching the cluster.
```

```task id=gitops-layout
title: Design the repository
manual: true
text: |
  On paper, lay out a config repository for `edge`, `api` and `worker` in staging and prod. Mark which lines differ between environments, who may merge to each folder, and where secrets live.
```

## What to remember

- GitOps: an agent in the cluster pulls from Git and keeps reconciling. CI writes to Git, not to the cluster.
- Keep code and configuration in separate repositories, with environments as folders.
- Sync status says "matches Git". Health says "works". You need both.
- Self-heal reverts manual changes, so fix in Git or pause the agent first.
- Promotion is a reviewed commit of the same digest. Rollback is `git revert`.
- One owner per object, and order CRDs before the objects that use them.

## Go deeper

- [GitOps principles](https://opengitops.dev/): the OpenGitOps project. The four principles that any GitOps tool should meet, in a few lines.
- [Argo CD: best practices](https://argo-cd.readthedocs.io/en/stable/user-guide/best_practices/): the project's guide. Why to separate configuration from code, what to leave out of Git and how to keep a revision immutable.
- [Argo CD: sync phases and waves](https://argo-cd.readthedocs.io/en/stable/user-guide/sync-waves/): the full ordering rules, hook clean-up and an example database migration.
- [Argo CD: ApplicationSet](https://argo-cd.readthedocs.io/en/stable/operator-manual/applicationset/): how to generate many Applications from one definition.
- [Flux: ways of structuring your repositories](https://fluxcd.io/flux/guides/repository-structure/): the Flux guide. Compares one repository with several (per environment, team or application); useful with any agent.
- [Flux: get started](https://fluxcd.io/flux/get-started/): a hands-on tutorial that installs Flux and syncs a sample application; needs a cluster and a Git account.
- [DevOps and Workflow Management with Argo (LFS256)](https://training.linuxfoundation.org/training/devops-and-workflow-management-with-argo-lfs256/): a Linux Foundation online course on the Argo tools, including Argo CD and Rollouts; paid.
