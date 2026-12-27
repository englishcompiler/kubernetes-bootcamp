---
summary: Install, design and operate Argo CD - the Application object, ordering, multi-tenancy, ApplicationSets, many clusters, secrets, and how to debug it.
time: 120 min
skills: argocd
---

[[gitops]] showed the idea: an agent in the cluster keeps the cluster equal to a Git repository. This chapter is about running that agent for real. You learn how Argo CD is built, every important field of its `Application` object, how to order a release, how to share one Argo CD between teams and clusters, and what to do when it says `OutOfSync` and you do not know why.

> [!NOTE]
> Checked against Argo CD 3.6 (release 3.6.7, Helm chart `argo-cd` 10.20.14) in December 2026. Field names and defaults change between versions: compare with the documentation of your version.

## The problem it solves

A pipeline that runs `kubectl apply` works on the first day. Over months, four problems appear.

| With `kubectl apply` in a pipeline | What Argo CD does instead |
|---|---|
| It runs once. A change made by hand afterwards stays unnoticed | It compares Git and the cluster all the time |
| The pipeline holds powerful cluster credentials | The credentials stay inside the cluster; the pipeline only writes to Git |
| A file you delete from Git leaves its object running | It knows which objects it created and can delete them (**pruning**) |
| "Did it work?" means reading a job log | Each application has a live **sync status** and **health status** |

The first model is called **push**: something outside sends changes in. Argo CD is **pull**: something inside reads Git and acts. You met the comparison in [[gitops]]. What matters now is the loop it runs, which is called **reconciliation**: read what is wanted, read what exists, compare, act if allowed, record the result.

```mermaid
flowchart TD
  git["Git: desired state"] -->|"1 render manifests"| want["Wanted objects"]
  live["Cluster: live objects"] -->|"2 watch"| have["Existing objects"]
  want --> cmp{"3 equal?"}
  have --> cmp
  cmp -->|"yes"| synced["Synced"]
  cmp -->|"no"| out["OutOfSync"]
  out -->|"4 sync, if automated or asked"| live
```

The loop is started by three things. A **timer**: by default every 120 seconds plus up to 60 seconds of random delay, so that hundreds of applications do not ask Git at the same moment. A **webhook**: the Git server calls Argo CD on each push, so a change is seen at once. A **cluster event**: Argo CD watches the objects it manages, so a manual change is noticed within seconds, without waiting for the timer.

Note what "render manifests" means. Git rarely holds final YAML. It holds a Helm chart, a Kustomize folder or plain files. Argo CD first turns that into plain objects, and only then compares.

## Architecture

Argo CD is not one program. It is several, and knowing which does what is half of debugging it.

```mermaid
flowchart TD
  you["UI, CLI, webhooks"] --> server["argocd-server<br/>API, UI, login, RBAC"]
  server --> redis[("Redis<br/>cache")]
  ctrl["application controller<br/>compare and sync"] --> repo["repo server<br/>clone and render"]
  appset["ApplicationSet controller"] -->|"creates Applications"| k8s["Kubernetes API<br/>Applications, Secrets"]
  ctrl --> k8s
  server --> k8s
  repo --> git["Git and Helm registries"]
  ctrl --> targets["Managed clusters"]
  notif["notifications controller"] --> k8s
```

Look at where the arrows end. Argo CD keeps no database of its own. Applications, projects, repository credentials and cluster credentials are all Kubernetes objects (custom resources and Secrets) in its namespace. Redis holds only a cache that can be rebuilt.

| Component | Kind | What it does | If it is down |
|---|---|---|---|
| `argocd-application-controller` | StatefulSet | Watches clusters, compares, runs syncs and hooks, sets status | Nothing syncs, statuses freeze. Running applications keep running |
| `argocd-repo-server` | Deployment | Clones repositories and renders Helm, Kustomize, plugins | Applications show a comparison error; no new syncs |
| `argocd-server` | Deployment | API, web UI, CLI, login, RBAC, webhooks | No UI or CLI. Automated syncs still happen |
| `argocd-applicationset-controller` | Deployment | Turns ApplicationSets into Applications | Existing Applications work; no new, changed or removed ones from templates |
| `argocd-redis` | Deployment (HA: several) | Cache for rendered manifests and cluster state | Slow and heavy on Git and the API while the cache refills; UI errors |
| `argocd-dex-server` | Deployment | Optional bridge to login providers (SSO) | SSO login fails. Local accounts still work |
| `argocd-notifications-controller` | Deployment | Sends messages on state changes | No messages. Syncing is unaffected |

The most important line of this table: **Argo CD is not in the request path of your applications.** If all of it is down, your pods keep serving. You only lose deployment and visibility.

> [!WHY]
> The repo server is separate because rendering is the risky part. It runs tools on content from repositories, uses much memory for large charts, and can be scaled on its own.

## Install on your own machine

The browser cluster cannot run Argo CD, so this section and the other `Your machine` blocks use kind on Docker Desktop. The same files are in the course repository under `lab/argocd/`.

### Which installation

| Variant | What you get | Use it for |
|---|---|---|
| Non-HA (`install.yaml`, or the chart's defaults) | one copy of each component, all features | trying it, small internal use |
| HA (`ha/install.yaml`, or the chart with `redis-ha`) | several copies and a replicated Redis; needs **at least three nodes** | production |
| `namespace-install.yaml` | no cluster-wide rights in its own cluster | an Argo CD that only deploys to other clusters |
| Core (`core-install.yaml`) | controller, repo server, ApplicationSet controller, Redis. No API server, no UI, no SSO | platform admins who only use Git and Kubernetes RBAC |

With **core** there are no Argo CD users and no Argo CD RBAC: who may do what is decided by who may push to Git and by Kubernetes RBAC. The CLI works with `argocd login --core`, talking straight to the Kubernetes API.

### With the Helm chart

The chart is maintained by the community in the `argo-helm` project. It is the common way in production because settings live in one values file that you can keep in Git.

```yaml file=argocd/values.yaml local
# A small installation for a laptop. Not for production.
configs:
  cm:
    # how often Git is checked when no webhook arrives
    timeout.reconciliation: 60s
  params:
    # the server speaks plain HTTP; TLS is ended in front of it (or nowhere, on a laptop)
    server.insecure: true
dex:
  enabled: false          # no SSO in the lab
notifications:
  enabled: true
```

```yaml file=argocd/values-ha.yaml local
# The chart's high-availability shape. Needs three or more nodes.
redis-ha:
  enabled: true
controller:
  replicas: 1
server:
  replicas: 2
repoServer:
  replicas: 2
applicationSet:
  replicas: 2
```

```sh local
kind create cluster --name gitops
helm repo add argo https://argoproj.github.io/argo-helm
helm repo update
helm install argocd argo/argo-cd --version 10.20.14 \
  --namespace argocd --create-namespace -f argocd/values.yaml --wait
kubectl -n argocd get pods
```

### With plain manifests

```sh local
kubectl create namespace argocd
kubectl apply -n argocd --server-side --force-conflicts \
  -f https://raw.githubusercontent.com/argoproj/argo-cd/v3.6.7/manifests/install.yaml
```

`--server-side` is required: one of the CustomResourceDefinitions is too large for the annotation that a normal `apply` writes. The manifests bind cluster rights to a ServiceAccount in a namespace called `argocd`, so another namespace needs that binding changed. Pin a version tag, as above, not the `stable` branch.

### First login, CLI and UI

The first password of the user `admin` is generated and stored in a Secret. Get the `argocd` CLI from the [releases page](https://github.com/argoproj/argo-cd/releases) (or Homebrew), forward a port, and log in.

```sh local
kubectl -n argocd port-forward svc/argocd-server 8080:80
# in a second terminal
argocd admin initial-password -n argocd
argocd login localhost:8080 --username admin --plaintext
argocd account update-password
kubectl -n argocd delete secret argocd-initial-admin-secret
```

`--plaintext` matches `server.insecure: true` above. With the plain manifests the server uses its own certificate: forward `8080:443` and log in with `--insecure`. Open `http://localhost:8080` for the UI. The UI shows each application as a tree of objects with their status; the CLI shows the same in text.

| Command | What it does |
|---|---|
| `argocd app list` | all applications with sync and health |
| `argocd app get shop` | one application: resources, conditions, last operation |
| `argocd app diff shop` | what differs between Git and the cluster |
| `argocd app sync shop` | apply now |
| `argocd app history shop` / `argocd app rollback shop 3` | earlier syncs; go back to one |
| `argocd app manifests shop` | the objects Argo CD rendered |

## The Application, field by field

An **Application** is a custom resource that says: take *this* from Git and keep *that* place equal to it. Here is one with the fields you will use.

```yaml file=argocd/application.yaml local
apiVersion: argoproj.io/v1alpha1
kind: Application
metadata:
  name: shop-staging
  namespace: argocd
  finalizers:
    - resources-finalizer.argocd.argoproj.io
spec:
  project: shop
  source:
    repoURL: https://github.com/YOUR_USER/shop-config.git
    targetRevision: main
    path: apps/shop/overlays/staging
  destination:
    server: https://kubernetes.default.svc
    namespace: shop-staging
  syncPolicy:
    automated:
      enabled: true
      prune: true
      selfHeal: true
      allowEmpty: false
    syncOptions:
      - CreateNamespace=true
      - ApplyOutOfSyncOnly=true
      - PruneLast=true
    retry:
      limit: 5
      backoff:
        duration: 5s
        factor: 2
        maxDuration: 3m
  revisionHistoryLimit: 10
```

| Field | Meaning |
|---|---|
| `metadata.finalizers` | with it, deleting the Application also deletes the objects it created (a **cascade**). Without it, they stay |
| `spec.project` | which AppProject limits this application (next sections) |
| `source.repoURL`, `targetRevision`, `path` | repository; branch, tag, commit or `HEAD`; folder inside it |
| `source.chart` | instead of `path`, when the source is a Helm chart repository; `targetRevision` is then the chart version |
| `destination.server` or `destination.name` | the target cluster, by API address or by registered name |
| `destination.namespace` | used for objects that do not name a namespace themselves |
| `syncPolicy.automated` | sync without a person pressing a button |
| `automated.prune` | also delete objects that disappeared from Git |
| `automated.selfHeal` | also sync when only the cluster changed |
| `automated.allowEmpty` | allow a sync that would delete *everything*. Keep it `false`: an empty folder is usually a mistake |
| `syncPolicy.retry` | how often and how patiently a failed sync is tried again |

A finalizer is a note on an object that stops it from being removed until a controller has done its clean-up.

A common surprise: automated sync tries a given commit **once** (plus retries). If it fails for good, it is not tried again until Git changes, unless `selfHeal` is on. So "I fixed the cluster problem and nothing happens" often means: press sync, or push a commit.

### Multiple sources

Often a chart comes from one place and your values from another. Use `sources` (a list) instead of `source`. A source with `ref` provides files that other sources can point at with `$name`.

```yaml file=argocd/multi-source.yaml local
apiVersion: argoproj.io/v1alpha1
kind: Application
metadata:
  name: monitoring
  namespace: argocd
spec:
  project: platform
  sources:
    - repoURL: https://prometheus-community.github.io/helm-charts
      chart: prometheus
      targetRevision: 31.3.1
      helm:
        valueFiles:
          - $values/platform/prometheus/values.yaml
    - repoURL: https://github.com/YOUR_USER/shop-config.git
      targetRevision: main
      ref: values
  destination:
    server: https://kubernetes.default.svc
    namespace: monitoring
  syncPolicy:
    syncOptions:
      - CreateNamespace=true
```

The second source has no `path`, so it contributes no objects, only the values file. Use this to join a chart and its values. Do not use it to bundle unrelated things into one application: for that there are ApplicationSets.

### Sync options

Options change how a sync applies objects. Most can be set for the whole application in `syncOptions`, or on one object with the annotation `argocd.argoproj.io/sync-options`.

| Option | Effect | Use it when |
|---|---|---|
| `CreateNamespace=true` | creates the destination namespace | the namespace is not a manifest of its own |
| `ServerSideApply=true` | uses server-side apply, and takes over conflicting fields | objects are too large for client-side apply, or you share objects with other controllers |
| `ApplyOutOfSyncOnly=true` | applies only objects that differ | applications with hundreds of objects |
| `PruneLast=true` | deletes removed objects after the others are healthy | you replace one object by another with a new name |
| `PrunePropagationPolicy=foreground` | how children are deleted | you need the delete to finish first |
| `Prune=false` (per object) | never delete this one automatically | volumes, namespaces, anything holding data |
| `Prune=confirm`, `Delete=confirm` (per object) | wait for a person to approve | critical objects |
| `SkipDryRunOnMissingResource=true` | do not fail when the kind does not exist yet | a CRD and its objects arrive in the same sync |
| `Replace=true` | `kubectl replace` instead of apply | rare. It can recreate objects and cause outages |
| `RespectIgnoreDifferences=true` | also leave ignored fields alone while syncing | you use `ignoreDifferences` |
| `FailOnSharedResource=true` | fail if another application already owns an object | catch two apps fighting |

`ApplyOutOfSyncOnly` differs from a **selective sync** (choosing resources by hand in the UI): with the option, hooks still run and the sync is recorded in history; a selective sync does neither.

### Sync status, health status, refresh and sync

Two separate questions, two separate answers.

- **Sync status**: does the cluster match Git? `Synced`, `OutOfSync` or `Unknown`.
- **Health status**: do the objects work? Argo CD has a rule per kind. A Deployment is healthy when its new pods are available; a Job when it succeeded.

```mermaid
stateDiagram-v2
  [*] --> Missing: not created yet
  Missing --> Progressing: applied
  Progressing --> Healthy: ready
  Progressing --> Degraded: deadline passed
  Healthy --> Progressing: new version
  Healthy --> Degraded: pods fail
  Progressing --> Suspended: paused on purpose
  Suspended --> Progressing: resumed
```

`Synced` and `Degraded` together means: your change arrived, and it is broken. `OutOfSync` and `Healthy` means: it works, but it is not what Git says.

Two buttons look alike and are not. **Refresh** reads Git again and compares; it changes nothing in the cluster. A **hard refresh** also throws away the cached rendered manifests. **Sync** applies the desired state to the cluster.

`argocd app diff` shows the difference before you sync. **History** lists past syncs with their commit. **Rollback** syncs an older commit from that list. It does not change Git, so Argo CD refuses it while automated sync is on. In a GitOps setup the normal way back is `git revert`; rollback is the emergency tool.

## Be the controller yourself

No controller acts on anything here. You will do its work by hand: store the desired state in files, compare, apply, detect drift, heal it and prune. After this, every button in Argo CD has a meaning.

```setup
title: Start with a clean cluster
text: This deletes everything in the browser cluster, so the commands below behave as shown.
reset: true
```

The folder `config` plays the Git repository. It holds a Deployment, its Service and a ConfigMap. Every object carries the label `app.kubernetes.io/instance: shop`, so that you can later ask "which objects belong to this application?".

```yaml file=config/web.yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
  labels: {app.kubernetes.io/instance: shop}
spec:
  replicas: 2
  selector:
    matchLabels: {app: web}
  template:
    metadata:
      labels: {app: web}
    spec:
      containers:
      - name: app
        image: bootcamp/app:v1
        readinessProbe:
          httpGet: {path: /readyz, port: 8080}
          periodSeconds: 2
        resources: {limits: {memory: 48Mi}}
---
apiVersion: v1
kind: Service
metadata:
  name: web
  labels: {app.kubernetes.io/instance: shop}
spec:
  selector: {app: web}
  ports: [{port: 80, targetPort: 8080}]
```

```yaml file=config/flags.yaml
apiVersion: v1
kind: ConfigMap
metadata:
  name: flags
  labels: {app.kubernetes.io/instance: shop}
data:
  checkout: "classic"
```

### Write the Application down

To make the object real, you register a tiny stand-in for the `Application` kind. It has two extra columns, `SYNC` and `HEALTH`.

> [!LAB]
> This is **not** the real CustomResourceDefinition of Argo CD, and nothing acts on the object. You are the controller, and you will write its status yourself.

```yaml file=application-crd.yaml apply
apiVersion: apiextensions.k8s.io/v1
kind: CustomResourceDefinition
metadata:
  name: applications.argoproj.io
spec:
  group: argoproj.io
  scope: Namespaced
  names: {kind: Application, plural: applications, singular: application, shortNames: [app]}
  versions:
  - name: v1alpha1
    served: true
    storage: true
    subresources: {status: {}}
    schema:
      openAPIV3Schema: {type: object, x-kubernetes-preserve-unknown-fields: true}
    additionalPrinterColumns:
    - {name: Sync, type: string, jsonPath: .status.sync.status}
    - {name: Health, type: string, jsonPath: .status.health.status}
```

```yaml file=shop-app.yaml
apiVersion: argoproj.io/v1alpha1
kind: Application
metadata:
  name: shop
  namespace: argocd
spec:
  project: default
  source:
    repoURL: https://git.example.com/example-org/shop-config.git
    targetRevision: main
    path: config
  destination:
    server: https://kubernetes.default.svc
    namespace: default
```

```sh run
kubectl create namespace argocd
kubectl wait --for=condition=Established crd/applications.argoproj.io --timeout=60s
kubectl apply -f shop-app.yaml
```

### Compare, then sync

A **server-side dry run** sends the files to the API server, which works out what would change and saves nothing. That is your "compare" step.

```predict
Nothing from `config` exists yet. What will a dry run say about each object, and what would Argo CD call this state?
---
All three say `created (server dry run)`. The sync status is OutOfSync and the health is Missing.
```

```sh run
kubectl apply -f config/ --dry-run=server
kubectl patch app shop -n argocd --subresource=status --type=merge -p '{"status":{"sync":{"status":"OutOfSync"},"health":{"status":"Missing"}}}'
kubectl get app -n argocd
```

```output
configmap/flags created (server dry run)
deployment.apps/web created (server dry run)
service/web created (server dry run)
application.argoproj.io/shop patched
NAME   SYNC        HEALTH
shop   OutOfSync   Missing
```

Now sync, wait until the Deployment is healthy, and record it.

```sh run
kubectl apply -f config/
kubectl rollout status deploy/web --timeout=90s
kubectl patch app shop -n argocd --subresource=status --type=merge -p '{"status":{"sync":{"status":"Synced"},"health":{"status":"Healthy"}}}'
kubectl get app -n argocd
```

### Drift and self-heal

**Drift** is a change in the cluster that is not in Git. Make two: scale the Deployment, and add a label.

```predict
You scale `web` to 4 and add the label `team=payments` by hand. Which of the two will the comparison report?
---
Only the replica count. The file sets `replicas`, so a different value is drift. The file says nothing about a label `team`, so an extra label is not a difference. Argo CD compares the same way: what Git declares.
```

```sh run
kubectl scale deploy web --replicas=4
kubectl label deploy web team=payments
kubectl apply -f config/ --dry-run=server
```

```output
configmap/flags unchanged (server dry run)
deployment.apps/web configured (server dry run)
service/web unchanged (server dry run)
```

`configured` means "I would change this": that is `OutOfSync`. Without self-heal, Argo CD would stop here and show it. With `selfHeal: true` it applies Git again. A controller does that forever; you do it three times.

```sh run
for i in 1 2 3; do kubectl apply -f config/; sleep 2; done
kubectl get deploy web --show-labels
```

The replicas are back to 2 after the first round, the next rounds change nothing, and the label is still there. Applying again and again is safe because apply only moves the cluster **towards** the files. That property is called **idempotence**, and every reconciliation loop depends on it.

### Who owns a field

An autoscaler writes `replicas` all the time. If Git also sets it, the two fight: the autoscaler scales up, self-heal scales down. **Server-side apply** makes this visible. The API server records, for every field, which program (the **field manager**) last set it.

```yaml file=ssa/api.yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: api
spec:
  replicas: 2
  selector:
    matchLabels: {app: api}
  template:
    metadata:
      labels: {app: api}
    spec:
      containers:
      - name: app
        image: bootcamp/app:v1
        resources: {limits: {memory: 48Mi}}
```

```yaml file=ssa/api-no-replicas.yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: api
spec:
  selector:
    matchLabels: {app: api}
  template:
    metadata:
      labels: {app: api}
    spec:
      containers:
      - name: app
        image: bootcamp/app:v1
        resources: {limits: {memory: 48Mi}}
```

```sh run
kubectl apply -f ssa/api.yaml --server-side --field-manager=argocd
kubectl rollout status deploy/api --timeout=90s
kubectl scale deploy api --replicas=3
```

```predict
`argocd` applies the same file again. The file says 2, but someone else set 3 a moment ago. What does the API server do?
---
It refuses with a conflict and names the field `.spec.replicas` and the other manager. It will not let one manager silently overwrite another.
```

```sh run fails
kubectl apply -f ssa/api.yaml --server-side --field-manager=argocd
```

```output
error: Apply failed with 1 conflict: conflict with "js" with subresource "scale" using apps/v1: .spec.replicas
```

In the browser cluster the other manager is shown as `js`; on your machine it is `kubectl` (or the autoscaler's controller). The clean answer is: **do not put the field in Git if someone else owns it.**

```sh run
kubectl apply -f ssa/api-no-replicas.yaml --server-side --field-manager=argocd
kubectl get deploy api -o jsonpath='{.spec.replicas}{"\n"}'
```

It applies cleanly and the count stays 3.

> [!TRAP]
> Argo CD's `ServerSideApply=true` runs with `--force-conflicts`: it takes the field instead of stopping at the conflict. So turning on server-side apply does **not** end the fight with an autoscaler. Remove `replicas` from the manifest, or tell Argo CD to ignore it.

```sh run
kubectl delete deploy api
```

### Pruning

Now remove the ConfigMap from the "repository". Deleting a file does not delete the object.

```sh run
rm -rf config/flags.yaml
kubectl apply -f config/
kubectl get configmap flags
```

`kubectl apply` can delete what disappeared, with `--prune`. It needs a label selector, so that it only looks at objects of this application, and it only removes objects that were created by `apply`.

```sh run
kubectl apply -f config/ --prune -l app.kubernetes.io/instance=shop --dry-run=server
```

```output
deployment.apps/web unchanged (server dry run)
service/web unchanged (server dry run)
configmap/flags pruned (server dry run)
```

Look first, then do it.

```sh run
kubectl apply -f config/ --prune -l app.kubernetes.io/instance=shop
kubectl get configmap
```

You may see a warning that `v1 Endpoints` is deprecated: `--prune` looks through many kinds, including old ones. `flags` is gone.

`--prune` is a weak tool: a wrong selector deletes the wrong things. Argo CD is stricter. It marks every object with an annotation that names the application, the kind, the namespace and the object, and prunes only objects that carry its own mark.

```task id=argocd-git-change
title: Change the desired state, not the cluster
text: |
  The shop needs three copies of `web`. Do it the GitOps way: change the file `config/web.yaml`, apply the folder, and wait until three pods are ready. (`vi config/web.yaml` works; `kubectl scale` does not count.)
test: |
  kubectl get deploy web -o jsonpath='{.metadata.annotations.kubectl\.kubernetes\.io/last-applied-configuration}' | grep -q '"replicas":3' && [ "$(kubectl get deploy web -o jsonpath='{.status.readyReplicas}')" = "3" ]
hint: |
  The number you want is in `spec.replicas` of the Deployment in the file.
solution: |
  cat config/web.yaml | tr 2 3 > web.new
  cat web.new > config/web.yaml
  kubectl apply -f config/
  kubectl rollout status deploy/web --timeout=90s
```

Now someone applies an extra Service from a file that is not in the repository, but carries the application's label. A colleague also keeps a ConfigMap with notes.

```yaml file=legacy.yaml
apiVersion: v1
kind: Service
metadata:
  name: web-old
  labels: {app.kubernetes.io/instance: shop}
spec:
  selector: {app: web}
  ports: [{port: 81, targetPort: 8080}]
---
apiVersion: v1
kind: ConfigMap
metadata:
  name: team-notes
data:
  note: "not part of the application"
```

```sh run
kubectl apply -f legacy.yaml
```

```task id=argocd-prune
title: Prune what is not in the repository
text: |
  Remove every object that carries the application's label but is not in `config/`, without naming it in a delete command. `web`, its Service and `team-notes` must survive.
test: |
  [ -z "$(kubectl get svc web-old -o name --ignore-not-found)" ] && kubectl get deploy web >/dev/null && kubectl get svc web >/dev/null && kubectl get configmap team-notes >/dev/null
hint: |
  `kubectl apply` with `--prune` and a label selector. Try it with `--dry-run=server` first.
solution: |
  kubectl apply -f config/ --prune -l app.kubernetes.io/instance=shop
```

## Order: phases, hooks and waves

By default Argo CD applies everything in one sync, in a sensible kind order (namespaces first, custom resources late). Some releases need more: migrate the database **before** the new code starts, test **after** it is up.

A sync has **phases**. A **hook** is an object that runs in a chosen phase, marked with the annotation `argocd.argoproj.io/hook`.

| Phase | When | Typical use |
|---|---|---|
| `PreSync` | before anything else is applied | database migration, backup |
| `Sync` | together with the normal manifests | complex orchestration |
| `PostSync` | after everything is applied and healthy | smoke test, announcement |
| `SyncFail` | when the sync failed | clean up, alert |
| `PreDelete` | before the Application's objects are deleted | drain, export |
| `PostDelete` | after they are all deleted | remove outside resources |
| `Skip` | never applied | switch off a hook from a chart |

Inside a phase, **sync waves** order objects. A wave is a whole number in the annotation `argocd.argoproj.io/sync-wave`; the default is 0 and negative numbers are allowed. Argo CD applies the lowest wave, waits until those objects are healthy (with a pause of 2 seconds between waves), then the next.

```mermaid
flowchart TD
  pre["PreSync<br/>migration Job"] -->|"succeeded"| w1["Sync wave -1<br/>ConfigMap, Secret"]
  w1 -->|"healthy"| w2["Sync wave 0<br/>Deployment, Service"]
  w2 -->|"healthy"| w3["Sync wave 1<br/>edge"]
  w3 -->|"all healthy"| post["PostSync<br/>smoke test Job"]
  pre -->|"failed"| fail["SyncFail hook<br/>rest is not applied"]
```

The full order is: phase, then wave, then kind, then name. When pruning, waves run **backwards**, so that things are removed in the reverse order of creation.

A migration hook looks like this.

```yaml file=argocd/migrate-hook.yaml local
apiVersion: batch/v1
kind: Job
metadata:
  name: migrate
  annotations:
    argocd.argoproj.io/hook: PreSync
    argocd.argoproj.io/hook-delete-policy: BeforeHookCreation
    argocd.argoproj.io/sync-wave: "-1"
spec:
  backoffLimit: 1
  activeDeadlineSeconds: 600
  template:
    spec:
      restartPolicy: Never
      containers:
        - name: migrate
          image: registry.example.com/shop/api:1.4.2
          args: ["migrate"]
          envFrom:
            - secretRef: {name: api-database}
```

`hook-delete-policy` says when the old hook object is removed. `BeforeHookCreation` (the default) deletes the previous Job just before the new one, so you can still read its logs afterwards. `HookSucceeded` and `HookFailed` delete it right away. Do not set `ttlSecondsAfterFinished` on a hook Job: if Kubernetes removes it before Argo CD has read the result, the sync can wait for a Job that is gone.

Four rules for migration hooks:

- **Safe to run twice.** Hooks run on *every* sync, including self-heal and changes that have nothing to do with the database. Use a migration tool that records what it has done.
- **Its inputs must already exist.** A PreSync hook runs before the Secret and ServiceAccount of the same application are applied. Keep the database Secret outside the application, or make it a hook in a lower wave.
- **Compatible with the running version.** The old pods are still serving while it runs. Use expand, migrate, contract ([[release-strategies]]).
- **Short.** The sync stays open while the hook runs, and stopping the sync does not undo what the hook started.

### Do the waves by hand

Three files: the migration (PreSync), the new application (wave 0) and, as a failing example, a broken migration. The demo image's `job` mode works a few seconds and ends.

```yaml file=waves/migrate.yaml
apiVersion: batch/v1
kind: Job
metadata:
  name: migrate
  annotations: {argocd.argoproj.io/hook: PreSync}
spec:
  backoffLimit: 0
  template:
    spec:
      restartPolicy: Never
      containers:
      - name: migrate
        image: bootcamp/app:v1
        args: ["job"]
        env: [{name: SECONDS, value: "3"}]
        resources: {limits: {memory: 48Mi}}
```

```yaml file=waves/api.yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: api
  annotations: {argocd.argoproj.io/sync-wave: "0"}
spec:
  replicas: 2
  selector:
    matchLabels: {app: api}
  template:
    metadata:
      labels: {app: api}
    spec:
      containers:
      - name: app
        image: bootcamp/app:v1
        readinessProbe:
          httpGet: {path: /readyz, port: 8080}
          periodSeconds: 2
        resources: {limits: {memory: 48Mi}}
```

The annotations do nothing here. They are the written instruction that you follow: run the Job, wait for success, only then apply the Deployment.

```sh run
kubectl apply -f waves/migrate.yaml
kubectl wait --for=condition=Complete job/migrate --timeout=90s
kubectl logs job/migrate --tail=1
kubectl apply -f waves/api.yaml
kubectl rollout status deploy/api --timeout=90s
```

Now a migration that fails.

```yaml file=waves/migrate-broken.yaml
apiVersion: batch/v1
kind: Job
metadata:
  name: migrate-broken
spec:
  backoffLimit: 0
  template:
    spec:
      restartPolicy: Never
      containers:
      - name: migrate
        image: bootcamp/app:v1
        args: ["job"]
        env: [{name: SECONDS, value: "2"}, {name: FAIL, value: "true"}]
        resources: {limits: {memory: 48Mi}}
```

```predict
The Job of this release fails. What should happen to the Deployment of the same release?
---
Nothing. The sync stops at the failed phase, and the old version keeps running. That is the point of putting the migration before the code.
```

```sh run
kubectl apply -f waves/migrate-broken.yaml
kubectl wait --for=condition=Failed job/migrate-broken --timeout=90s
kubectl logs job/migrate-broken --tail=2
kubectl get deploy api
```

The next release is version 2. Its migration and Deployment are below.

```yaml file=waves/migrate-v2.yaml
apiVersion: batch/v1
kind: Job
metadata:
  name: migrate-v2
  annotations: {argocd.argoproj.io/hook: PreSync}
spec:
  backoffLimit: 0
  template:
    spec:
      restartPolicy: Never
      containers:
      - name: migrate
        image: bootcamp/app:v2
        args: ["job"]
        env: [{name: SECONDS, value: "3"}]
        resources: {limits: {memory: 48Mi}}
```

```yaml file=waves/api-v2.yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: api
spec:
  replicas: 2
  selector:
    matchLabels: {app: api}
  template:
    metadata:
      labels: {app: api}
    spec:
      containers:
      - name: app
        image: bootcamp/app:v2
        readinessProbe:
          httpGet: {path: /readyz, port: 8080}
          periodSeconds: 2
        resources: {limits: {memory: 48Mi}}
```

```task id=argocd-waves
title: Release version 2 in the right order
text: |
  Release version 2 of `api` with `waves/migrate-v2.yaml` and `waves/api-v2.yaml`. The migration must have **succeeded before** the new Deployment version is applied. The checker compares the times.
test: |
  done=$(kubectl get job migrate-v2 -o jsonpath='{.status.completionTime}') && [ -n "$done" ] && made=$(kubectl get rs -l app=api -o jsonpath='{range .items[*]}{.spec.template.spec.containers[0].image} {.metadata.creationTimestamp}{"\n"}{end}' | grep ':v2 ' | cut -d' ' -f2) && [ -n "$made" ] && [ "$(printf '%s\n' "$done" "$made" | sort | head -n 1)" = "$done" ] && [ "$(kubectl get deploy api -o jsonpath='{.status.updatedReplicas}')" = "2" ]
hint: |
  Apply one file, wait for the condition, apply the other.
solution: |
  kubectl apply -f waves/migrate-v2.yaml
  kubectl wait --for=condition=Complete job/migrate-v2 --timeout=90s
  kubectl apply -f waves/api-v2.yaml
  kubectl rollout status deploy/api --timeout=90s
```

## Projects, RBAC and multi-tenancy

An **AppProject** is a fence around a group of applications. It answers three questions: from which repositories, into which clusters and namespaces, and which kinds of object.

```yaml file=argocd/project-shop.yaml local
apiVersion: argoproj.io/v1alpha1
kind: AppProject
metadata:
  name: shop
  namespace: argocd
spec:
  description: The shop team
  sourceRepos:
    - https://github.com/YOUR_USER/shop-config.git
  destinations:
    - server: https://kubernetes.default.svc
      namespace: shop-*
  clusterResourceWhitelist:
    - {group: "", kind: Namespace}
  namespaceResourceBlacklist:
    - {group: "", kind: ResourceQuota}
    - {group: "", kind: LimitRange}
  roles:
    - name: developer
      description: see and sync the shop applications
      policies:
        - p, proj:shop:developer, applications, get, shop/*, allow
        - p, proj:shop:developer, applications, sync, shop/*, allow
        - p, proj:shop:developer, logs, get, shop/*, allow
      groups:
        - example-org:shop-developers
  orphanedResources:
    warn: true
```

| Field | Meaning |
|---|---|
| `sourceRepos` | allowed repositories; glob patterns, `!` to exclude |
| `destinations` | allowed cluster and namespace pairs |
| `clusterResourceWhitelist` | cluster-wide kinds that may be created. Empty means none |
| `namespaceResourceBlacklist` / `Whitelist` | namespaced kinds to forbid, or the only ones allowed |
| `roles` | permissions inside this project, given to login groups or to tokens |
| `orphanedResources` | warn about objects in the target namespaces that no application owns |

Every application belongs to a project. The built-in project `default` allows **everything**. Empty it, so that an application without a real project can do nothing:

```yaml file=argocd/project-default-locked.yaml local
apiVersion: argoproj.io/v1alpha1
kind: AppProject
metadata:
  name: default
  namespace: argocd
spec:
  sourceRepos: []
  destinations: []
  namespaceResourceBlacklist:
    - {group: "*", kind: "*"}
```

### RBAC and login

Argo CD has its own permission system, separate from Kubernetes [[rbac]]. Kubernetes RBAC limits what Argo CD itself can do in the cluster; Argo CD RBAC limits what **people** can ask Argo CD to do. It has two built-in roles, `role:readonly` and `role:admin`, and rules written as lines of a policy file:

```yaml file=argocd/rbac-cm.yaml local
apiVersion: v1
kind: ConfigMap
metadata:
  name: argocd-rbac-cm
  namespace: argocd
  labels:
    app.kubernetes.io/part-of: argocd
data:
  policy.default: ""
  policy.csv: |
    p, role:operator, applications, get, */*, allow
    p, role:operator, applications, sync, */*, allow
    p, role:operator, applications, action/*, */*, allow
    p, role:operator, logs, get, */*, allow
    g, example-org:platform, role:admin
    g, example-org:oncall, role:operator
  scopes: '[groups]'
```

A `p` line is `subject, resource, action, project/application, allow or deny`. A `g` line puts a person or a login group into a role. `scopes` says which claim of the login token carries the groups. Everything in `policy.default` is granted to every signed-in user and cannot be taken away by a `deny` rule, so keep it empty or minimal.

**SSO** (single sign-on) lets people log in with the company's account. Either configure `oidc.config` in `argocd-cm` to talk to a provider that speaks OpenID Connect, or `dex.config`, where the bundled Dex translates from LDAP, SAML, GitHub and others. Then disable the shared admin user (`admin.enabled: "false"`). For pipelines, create a local account with `apiKey` only, or a token for a project role.

Test a rule before you rely on it:

```sh local
argocd admin settings rbac can example-org:oncall sync applications 'shop/shop-prod' --namespace argocd
```

### Multi-tenancy

To let several teams share one Argo CD:

1. One AppProject per team, each with its own repositories and namespaces.
2. Kubernetes objects that limit a team (quotas, network policies, RBAC) come from the **platform** repository, and the team's project forbids those kinds.
3. Only the platform team may create projects, and ApplicationSets.
4. **Applications in any namespace** lets a team keep its Application objects in its own namespace. The platform enables the namespaces (`application.namespaces` in `argocd-cmd-params-cm`), and each project lists the ones it accepts in `spec.sourceNamespaces`. Both must agree. Without the second check, a team could name a more powerful project.
5. **Sync impersonation** (beta since 3.5) makes a sync run as a chosen ServiceAccount of the destination (`destinationServiceAccounts` in the project), so Kubernetes RBAC limits each team too.

> [!WARNING]
> Anyone who can create or edit an Application in the `argocd` namespace can use any project. Treat write access to that namespace as cluster administration.

## Many applications

### App of apps

An Application can manage other Application objects, because they are ordinary Kubernetes objects. One **root** application points at a folder full of Application manifests. You apply the root once; from then on, adding an application is adding a file.

```mermaid
flowchart TD
  root["root app<br/>folder apps-of-apps/"] --> a["Application ingress"]
  root --> b["Application monitoring"]
  root --> c["Application shop-staging"]
  a --> ao["its objects"]
  b --> bo["its objects"]
  c --> co["its objects"]
```

It is the usual way to **bootstrap** a new cluster: ingress, certificates, monitoring, then the applications, in waves. One catch: Argo CD does not judge the health of an `Application` object by default, so waves between child applications do not wait. Add the health rule for `argoproj.io_Application` (shown under "Custom health checks").

### ApplicationSet

An **ApplicationSet** is one template plus a **generator** that produces the parameter sets. The controller creates one Application per set, updates them, and removes them when the set disappears.

```mermaid
flowchart LR
  gen["Generator<br/>list, cluster, git, pull request"] --> params["Parameter sets"]
  tpl["Template"] --> ctl["ApplicationSet controller"]
  params --> ctl
  ctl --> apps["One Application per set"]
```

| Generator | Produces one set per | Use it for |
|---|---|---|
| `list` | entry you write | a few fixed environments |
| `clusters` | cluster registered in Argo CD (filtered by labels) | "install this on every production cluster" |
| `git` directories | folder that matches a path | "every folder under `apps/` is a service" |
| `git` files | JSON or YAML file that matches | teams describe their app in a small file |
| `matrix` | combination of two generators | every service on every cluster |
| `merge` | base set, overridden by matching keys | defaults with per-cluster exceptions |
| `pullRequest` | open pull request | a preview environment per pull request |
| `scmProvider` | repository of an organisation | every repository gets an app |

The templates use Go template syntax (the same family as Helm) when `goTemplate: true`. Add `goTemplateOptions: ["missingkey=error"]`, so that a misspelt name fails instead of becoming an empty string.

```yaml file=argocd/appset-matrix.yaml local
apiVersion: argoproj.io/v1alpha1
kind: ApplicationSet
metadata:
  name: shop
  namespace: argocd
spec:
  goTemplate: true
  goTemplateOptions: ["missingkey=error"]
  generators:
    - matrix:
        generators:
          - git:
              repoURL: https://github.com/YOUR_USER/shop-config.git
              revision: main
              directories:
                - path: apps/*
          - clusters:
              selector:
                matchLabels: {tier: apps}
  syncPolicy:
    preserveResourcesOnDeletion: true
  template:
    metadata:
      name: '{{.path.basename}}-{{.name}}'
      labels:
        env: '{{.metadata.labels.env}}'
    spec:
      project: shop
      source:
        repoURL: https://github.com/YOUR_USER/shop-config.git
        targetRevision: main
        path: '{{.path.path}}/overlays/{{.metadata.labels.env}}'
      destination:
        server: '{{.server}}'
        namespace: 'shop-{{.path.basename}}'
      syncPolicy:
        syncOptions: [CreateNamespace=true]
```

For every folder under `apps/` and every cluster labelled `tier: apps`, this creates one Application that picks the overlay named by the cluster's `env` label.

A preview per pull request:

```yaml file=argocd/appset-previews.yaml local
apiVersion: argoproj.io/v1alpha1
kind: ApplicationSet
metadata:
  name: previews
  namespace: argocd
spec:
  goTemplate: true
  goTemplateOptions: ["missingkey=error"]
  generators:
    - pullRequest:
        requeueAfterSeconds: 300
        github:
          owner: YOUR_USER
          repo: shop
          labels: [preview]
          tokenRef: {secretName: github-token, key: token}
  template:
    metadata:
      name: 'preview-{{.number}}'
    spec:
      project: previews
      source:
        repoURL: https://github.com/YOUR_USER/shop.git
        targetRevision: '{{.head_sha}}'
        path: deploy/preview
      destination:
        server: https://kubernetes.default.svc
        namespace: 'preview-{{.number}}'
      syncPolicy:
        automated: {prune: true, selfHeal: true}
        syncOptions: [CreateNamespace=true]
```

The `labels` filter matters: without it, **anyone** who opens a pull request gets their code run in your cluster.

**Deletion is the sharp edge.** By default, when a parameter set disappears (a folder is renamed, a cluster label is removed), the Application is deleted **and so are its objects**. `preserveResourcesOnDeletion: true` keeps the objects. While you learn, you can also set `syncPolicy.applicationsSync: create-update` so that the controller never deletes an Application; the controller must be started with policy override enabled for that field to count.

### Progressive syncs

Changing a template updates all generated applications at once. **Progressive syncs** (beta) update them in groups and wait for each group to be healthy. It has to be switched on in the controller (`applicationsetcontroller.enable.progressive.syncs: "true"` in `argocd-cmd-params-cm`).

```yaml file=argocd/appset-rolling.yaml local
# goes under spec: of the ApplicationSet
strategy:
  type: RollingSync
  rollingSync:
    steps:
      - matchExpressions:
          - {key: env, operator: In, values: [staging]}
      - matchExpressions:
          - {key: env, operator: In, values: [prod]}
        maxUpdate: 25%
```

It selects Applications by **their labels** (that is why the template above sets `env`). The controller does the syncing itself, so automated sync is switched off on these applications.

### Which pattern

| Need | Use |
|---|---|
| a handful of hand-written, different applications, installed in order | app of apps |
| many applications of the same shape | ApplicationSet |
| the same thing on many clusters | ApplicationSet with the cluster generator |
| both | an app of apps whose folder holds ApplicationSets |

A small generator by hand shows the idea. One manifest, two "parameter sets":

```yaml file=gen/web.yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
spec:
  replicas: 1
  selector:
    matchLabels: {app: web}
  template:
    metadata:
      labels: {app: web}
    spec:
      containers:
      - name: app
        image: bootcamp/app:v1
        resources: {limits: {memory: 48Mi}}
```

```sh run
for env in dev qa; do kubectl create namespace shop-$env; kubectl apply -n shop-$env -f gen/; done
kubectl get deploy -A -l '!app.kubernetes.io/instance'
```

Removing `qa` from the list would mean deleting its namespace, and everything in it. That is exactly what the real controller does when a set disappears.

```sh run
kubectl delete namespace shop-dev shop-qa
```

## Many clusters

Two shapes exist, and many organisations mix them.

```mermaid
flowchart TD
  subgraph hub["Hub and spoke"]
    a1["one Argo CD"] --> c1["cluster A"]
    a1 --> c2["cluster B"]
  end
  subgraph each["One per cluster"]
    g["Git"] --> d1["Argo CD in A"]
    g --> d2["Argo CD in B"]
  end
```

| | Hub and spoke | One Argo CD per cluster |
|---|---|---|
| One screen for everything | yes | no |
| What the hub can do if attacked | change **every** cluster | only its own cluster |
| Network | the hub must reach each API server | each only needs Git |
| Load | grows with the fleet; needs sharding | small everywhere |
| Upkeep | one to upgrade | many to upgrade, ideally themselves through GitOps |

A common split: one Argo CD for non-production clusters and another for production, so that testing an upgrade or a mistake in one cannot reach the other.

A registered cluster is just a Secret with a label. `argocd cluster add <context>` creates a ServiceAccount in the target cluster (by default with full rights) and stores its token in such a Secret. You can also write it declaratively, which fits GitOps better.

```yaml file=argocd/cluster-eks.example.yaml local
apiVersion: v1
kind: Secret
metadata:
  name: prod-eu
  namespace: argocd
  labels:
    argocd.argoproj.io/secret-type: cluster
    env: prod
    tier: apps
type: Opaque
stringData:
  name: prod-eu
  server: https://ABCDEF1234567890.gr7.eu-west-1.eks.amazonaws.com
  config: |
    {
      "awsAuthConfig": {
        "clusterName": "prod-eu",
        "roleARN": "arn:aws:iam::123456789012:role/argocd-deploy"
      },
      "tlsClientConfig": {"insecure": false, "caData": "<base64-certificate>"}
    }
```

The labels are what the cluster generator selects on. For EKS no long-lived token is stored:

```mermaid
sequenceDiagram
  participant C as Argo CD controller pod
  participant IAM as AWS IAM
  participant API as Target EKS API
  C->>IAM: my pod identity (IRSA or Pod Identity)
  IAM-->>C: may assume the role argocd-deploy
  C->>IAM: assume role, ask for a cluster token
  IAM-->>C: short-lived token
  C->>API: request with the token
  API->>API: access entry maps the role to Kubernetes RBAC
```

The pods of the application controller, the ApplicationSet controller and the server get an AWS identity; that identity may assume one role per target cluster; an **access entry** in the target cluster gives the role its Kubernetes rights ([[eks-identity]]).

## Rendering: Helm, Kustomize and plugins

The repo server turns a source into objects. It recognises a `Chart.yaml` as Helm, a `kustomization.yaml` as Kustomize, and otherwise applies the plain files.

**Helm.** Argo CD runs `helm template` and applies the result. It does **not** run `helm install`, so `helm list` shows nothing and Argo CD keeps the history. Helm hooks are translated into Argo CD hooks. Values come from `valueFiles` (in the repository or another source), `valuesObject` (inline) and `parameters` (highest priority).

```yaml file=argocd/helm-source.yaml local
# goes under spec: of an Application
source:
  repoURL: https://github.com/YOUR_USER/shop-config.git
  targetRevision: main
  path: charts/shop-service
  helm:
    releaseName: api
    valueFiles:
      - values.yaml
      - values-prod.yaml
    valuesObject:
      replicaCount: 3
```

Because rendering happens without a release, template functions such as `lookup` return nothing, and functions that generate random values produce a new result at every comparison: the application is `OutOfSync` for ever. Pass such values in from outside.

**Kustomize.** The `kustomize` block can set images, replicas, namespace and patches from the Application. Prefer to keep them in the repository, where review happens ([[kustomize]]).

**Plugins.** A *config management plugin* is your own render command, running as a sidecar container of the repo server. It is powerful and it is code that runs on repository content: review it like code.

### The rendered manifests pattern

With Helm or Kustomize in Git, a reviewer sees a change of a value, not the change of the objects. The **rendered manifests pattern** adds a step: render in CI and commit the plain YAML to a separate branch or folder that Argo CD syncs.

```mermaid
flowchart LR
  dry["Source<br/>chart and values"] -->|"render"| wet["Branch env/prod<br/>plain YAML"]
  wet -->|"pull request shows<br/>the exact objects"| review["review"]
  review --> argo["Argo CD applies"]
```

It gives readable diffs, an exact record of what ran, and independence from a new chart or tool version. Argo CD has this built in as the **source hydrator** (beta since 3.5): an Application gets `sourceHydrator.drySource` (what to render) and `syncSource` (where to commit and sync from). It must be enabled and needs credentials that may write to the repository.

```yaml file=argocd/hydrator.yaml local
# goes under spec: of an Application, instead of source
sourceHydrator:
  drySource:
    repoURL: https://github.com/YOUR_USER/shop-config.git
    targetRevision: main
    path: apps/shop/overlays/prod
  syncSource:
    targetBranch: env/prod
    path: shop
```

With `hydrateTo.targetBranch`, it pushes to a staging branch instead, so that a person or pipeline merges the change before it is applied.

## Secrets

Argo CD applies whatever Git says, so plain Secrets must not be in Git. Put the secret **into the cluster by a separate controller**, and let Argo CD manage only a harmless description of it.

| Tool | What is in Git | Where the value lives | Rotation |
|---|---|---|---|
| External Secrets Operator | `ExternalSecret`: names and keys | a secret manager (AWS, Vault, ...) | change it there; no commit |
| Sealed Secrets | `SealedSecret`: encrypted for one cluster | in Git, encrypted | re-seal and commit |
| SOPS with an operator or plugin | encrypted files | in Git, encrypted | re-encrypt and commit |
| Secrets Store CSI driver | a `SecretProviderClass` | a secret manager, mounted as files | change it there |

```mermaid
flowchart LR
  git["Git<br/>ExternalSecret"] --> argo["Argo CD"]
  argo --> es["ExternalSecret object"]
  eso["External Secrets Operator"] --> es
  vault[("Secret manager")] --> eso
  eso --> sec["Secret in the namespace"]
  sec --> pod["Pod"]
```

```yaml file=argocd/external-secret.yaml local
apiVersion: external-secrets.io/v1
kind: ExternalSecret
metadata:
  name: api-database
spec:
  refreshInterval: 1h
  secretStoreRef: {kind: ClusterSecretStore, name: shop-secrets}
  target: {name: api-database}
  data:
    - secretKey: DATABASE_PASSWORD
      remoteRef: {key: shop/prod/database, property: password}
```

The project's documentation **strongly advises against** plugins that fetch secrets while rendering. The repo server then needs access to every secret, the rendered manifests with the values are cached in Redis in plain text and returned by internal APIs, a secret changes only when something syncs, and the pattern cannot be combined with rendered manifests. Background: [[secrets-supply-chain]].

The `Secret` that the operator creates is not in Git. It carries no Argo CD mark, so it is neither compared nor pruned.

## Living with other controllers

Argo CD is rarely the only writer. The symptom of two writers is an application that is `OutOfSync` right after a sync, or syncs for ever.

| Writer | What it changes | Answer |
|---|---|---|
| HorizontalPodAutoscaler, KEDA | `spec.replicas` | remove `replicas` from Git |
| Argo Rollouts | Service selectors, route weights | ignore those fields |
| cert-manager, webhooks | `caBundle`, injected sidecars | ignore those fields |
| an operator | defaults written into custom resources | write the defaults in Git, or ignore |

**`ignoreDifferences`** removes fields from the comparison. By JSON pointer, by a `jq` expression, or by field manager:

```yaml file=argocd/ignore.yaml local
# goes under spec: of an Application
ignoreDifferences:
  - group: apps
    kind: Deployment
    jsonPointers: [/spec/replicas]
  - group: admissionregistration.k8s.io
    kind: MutatingWebhookConfiguration
    jqPathExpressions: ['.webhooks[].clientConfig.caBundle']
  - group: "*"
    kind: "*"
    managedFieldsManagers: [kube-controller-manager]
syncPolicy:
  syncOptions:
    - RespectIgnoreDifferences=true
```

Without `RespectIgnoreDifferences=true`, ignored fields are not reported, but a sync for another reason still writes Git's value over them.

Keep the list short: an ignored field is a place where drift goes unnoticed. **Server-side diff** (`argocd.argoproj.io/compare-options: ServerSideDiff=true`) removes many false differences at the source, because the API server itself, with its defaults and admission checks, predicts the result.

### Resource tracking

How does Argo CD know which objects belong to an application? Since version 3.0 by the annotation `argocd.argoproj.io/tracking-id`, whose value names the application, kind, namespace and name. The older **label** method used `app.kubernetes.io/instance`, which many Helm charts also set, so applications claimed each other's objects. `annotation+label` adds the label for other tools while tracking by annotation. If two Argo CD instances manage one cluster, give each an `installationID`.

### Orphaned resources

An **orphaned resource** is an object in a project's namespace that no application owns: usually a leftover or a manual change. `orphanedResources: {warn: true}` in the project shows them. Enable it only for well-scoped namespaces: watching a busy shared namespace costs memory and CPU.

## Sync windows, notifications, image updates, health

### Sync windows

A **sync window** in a project allows or forbids syncing at certain times. `deny` wins over `allow`.

```yaml file=argocd/sync-windows.yaml local
# goes under spec: of an AppProject
syncWindows:
  - kind: deny
    schedule: "0 18 * * 5"       # Friday 18:00 ...
    duration: 62h                # ... until Monday 08:00
    timeZone: Europe/Berlin
    applications: ["*-prod"]
    manualSync: true             # a person may still sync by hand
```

With `manualSync: true`, people can still deploy an urgent fix during the freeze. Remember that windows also block **self-heal**, so drift stays during a freeze.

### Notifications

The notifications controller watches Applications and sends messages. You define **services** (Slack, e-mail, webhook), **templates** (the message) and **triggers** (when), and applications or projects subscribe with an annotation. The project ships a catalogue of ready triggers such as `on-sync-failed` and `on-health-degraded`.

```yaml file=argocd/notifications-cm.yaml local
apiVersion: v1
kind: ConfigMap
metadata:
  name: argocd-notifications-cm
  namespace: argocd
data:
  service.slack: |
    token: $slack-token
  template.app-broken: |
    message: "{{.app.metadata.name}} is {{.app.status.health.status}} at {{.app.status.sync.revision}}"
  trigger.on-health-degraded: |
    - when: app.status.health.status == 'Degraded'
      send: [app-broken]
  subscriptions: |
    - recipients: [slack:shop-alerts]
      triggers: [on-health-degraded]
```

`$slack-token` refers to a key in the Secret `argocd-notifications-secret`. The single-application form is the annotation `notifications.argoproj.io/subscribe.on-health-degraded.slack: shop-alerts`.

### Image Updater

**Argo CD Image Updater** is a separate project that watches a container registry and updates applications when a new tag appears. Version 1.x is configured with an `ImageUpdater` custom resource (older versions used annotations on the Application). It works with Helm, Kustomize and plugin sources, not plain YAML, and its own documentation advises care before using it for critical production.

```yaml file=argocd/image-updater.yaml local
apiVersion: argocd-image-updater.argoproj.io/v1alpha1
kind: ImageUpdater
metadata:
  name: shop-staging
  namespace: argocd
spec:
  writeBackConfig:
    method: git
    gitConfig:
      writeBackTarget: kustomization
  applicationRefs:
    - namePattern: shop-staging
      images:
        - alias: api
          imageName: registry.example.com/shop/api:1.x
          commonUpdateSettings:
            updateStrategy: semver
```

`semver` picks the highest version that fits `1.x`; `digest` follows a moving tag by its digest; `newest-build` takes the most recently built image. The `git` write-back commits the change, so Git stays true. The default `argocd` method changes the Application object only, and that change is lost if the Application is recreated from Git.

### Custom health checks

Argo CD knows the built-in kinds and many popular custom resources. For your own, you write a short script in Lua that reads the object and returns a status. It goes into `argocd-cm`.

```yaml file=argocd/health.yaml local
apiVersion: v1
kind: ConfigMap
metadata:
  name: argocd-cm
  namespace: argocd
  labels:
    app.kubernetes.io/part-of: argocd
data:
  resource.customizations.health.argoproj.io_Application: |
    hs = {}
    hs.status = "Progressing"
    hs.message = ""
    if obj.status ~= nil and obj.status.health ~= nil then
      hs.status = obj.status.health.status
      hs.message = obj.status.health.message or ""
    end
    return hs
```

The key is `resource.customizations.health.<group>_<Kind>`. With Helm, put such keys under `configs.cm` in the values file rather than editing the ConfigMap. Without a health check, a custom resource counts as healthy as soon as it exists, and waves do not wait for it.

## Operating Argo CD

### Size and sharding

| Symptom | Component | What to change |
|---|---|---|
| syncs queue up, statuses lag | application controller | more memory and CPU; raise `--status-processors` (default 20) and `--operation-processors` (10) |
| one controller cannot hold all clusters in memory | application controller | **shard**: more replicas and `ARGOCD_CONTROLLER_REPLICAS`; each replica takes some clusters |
| rendering is slow, `context deadline exceeded` | repo server | more replicas; `--parallelismlimit` if it runs out of memory |
| repo server runs out of disk | repo server | a volume for its temporary directory |
| heavy memory use from many kinds you do not manage | controller | `resource.exclusions` in `argocd-cm` |

Sharding divides **clusters**, not applications: with one cluster, a second replica does nothing.

### Repo server caching

Rendering is expensive, so results are cached, keyed by repository revision and settings, for 24 hours by default. Git is checked often; rendering happens only when the revision changes. Two consequences:

- A remote Kustomize base or a Helm chart changed **without a new version** is not seen. Do a hard refresh, and pin versions.
- In a **monorepo** (one repository for everything) each commit changes the revision for every application. The annotation `argocd.argoproj.io/manifest-generate-paths` lists the folders an application depends on, so other commits do not re-render it.

Configure a **webhook** from your Git server to `https://argocd.example.com/api/webhook`, with a shared secret stored in `argocd-secret` (for GitHub the key is `webhook.github.secret`).

### Upgrades

Read the upgrade notes for **every** minor version you cross, one at a time: defaults change (3.0 changed the tracking method and RBAC rules; 3.6.6 moved to Helm 4). Upgrade a non-production instance first. Keep the installation itself in Git, so that Argo CD upgrades Argo CD; do that with manual sync.

### Backup and restore

Git holds your applications only if you wrote them as manifests. Repository and cluster credentials, and anything created in the UI, exist only in the cluster.

```sh local
argocd admin export -n argocd > argocd-backup.yaml
argocd admin import -n argocd - < argocd-backup.yaml
```

The file contains secrets in readable form: encrypt it. Test the restore on a kind cluster. Run the export with the same version as the server.

### Metrics and alerts

Each component serves Prometheus metrics ([[observability]]). These are worth alerting on:

| Metric | Alert when |
|---|---|
| `argocd_app_info{sync_status="OutOfSync"}` | an application stays out of sync longer than a normal deploy |
| `argocd_app_info{health_status="Degraded"}` | degraded for more than a few minutes |
| `argocd_app_sync_total{phase=~"Error\|Failed"}` | syncs fail |
| `argocd_cluster_connection_status` | 0: a cluster cannot be reached |
| `argocd_git_request_total` | errors or a sharp rise: rate limits at the Git server |
| `argocd_app_reconcile` | the histogram gets slow: the controller is overloaded |

Also alert from outside when the controller's metrics disappear. An Argo CD that is down raises no alarm about itself.

### Hardening

- Use SSO, then **disable the admin user**. Delete the initial password Secret.
- Keep `policy.default` empty; give the least that works. Lock the `default` project.
- Read-only repository credentials, one per repository or organisation. Writing is only for the hydrator and Image Updater.
- Do not expose the UI to the internet without need. Set a webhook secret.
- Leave the web terminal (`exec.enabled`) off.
- Keep network policies on the repo server and Redis: they hold rendered manifests.
- Limit what the controller may do in target clusters, and use `ServerSideApply` or impersonation deliberately.
- Patch promptly. Argo CD holds the keys to your clusters.

## Promotion, CI and Rollouts

**Folders, not branches**, for environments ([[gitops]] explains why). The pipeline's part ends with a commit:

```mermaid
sequenceDiagram
  participant CI
  participant R as Registry
  participant G as Config repo
  participant A as Argo CD
  CI->>R: push image, get digest
  CI->>G: commit digest to overlays/staging
  A->>G: pull, sync staging
  CI->>A: argocd app wait shop-staging --health
  CI->>G: pull request: same digest to overlays/prod
  A->>G: after merge, sync prod
```

The CI job needs no cluster rights. For the wait step it needs a token of a project role with `get` only.

```sh local
argocd app wait shop-staging --sync --health --timeout 300
```

Argo CD changes objects; it does not decide how traffic moves to a new version. A Deployment does a rolling update. For canary and blue-green with automatic checks, replace the Deployment with a Rollout: Argo CD applies it and shows it as `Suspended` while it waits at a pause, `Degraded` when it aborts. That is [[argo-rollouts]].

Tools that write promotions for you (for example Kargo, or your own pipeline) sit between CI and Argo CD. Whatever you choose, the change must arrive **in Git**.

## A full lab on your machine

The folder `lab/argocd/repo` in the course repository is a small configuration repository: a base and two overlays, a migration hook, a smoke test hook, a project and a root application. Copy it into a Git repository of your own, replace `YOUR_USER`, push, and then:

```sh local
kubectl apply -f repo/bootstrap/project.yaml
kubectl apply -f repo/bootstrap/root.yaml
argocd app list
argocd app get shop-staging
kubectl -n shop-staging scale deploy api --replicas=5     # watch self-heal undo it
```

## What goes wrong

```mermaid
flowchart TD
  start["Application is not right"] --> a{"ComparisonError?"}
  a -->|"yes"| r["repository access or<br/>rendering: repo server logs"]
  a -->|"no"| b{"OutOfSync after sync?"}
  b -->|"yes"| w["another writer:<br/>argocd app diff"]
  b -->|"no"| c{"sync failed or stuck?"}
  c -->|"yes"| h["read the operation message:<br/>hook, order, permission"]
  c -->|"no"| d["healthy? kubectl describe<br/>the pods"]
```

| Symptom | Cause | How to confirm | Fix |
|---|---|---|---|
| `ComparisonError`, `Unknown` | bad credentials, wrong path or revision, template error | `argocd app get APP`; repo server logs | fix access or the chart; hard refresh |
| `OutOfSync` for ever | a controller or webhook changes a field; random values in a chart | `argocd app diff APP`; `kubectl get -o yaml --show-managed-fields` | remove the field from Git, ignore it, or use server-side diff |
| `permission denied ... not permitted in project` | the project does not allow that repo, namespace or kind | `argocd proj get NAME` | change the project on purpose |
| sync stuck "waiting for completion of hook" | hook Job cannot schedule, pull its image or finish; or it was removed by a TTL | `kubectl describe job`; events | fix the Job, `argocd app terminate-op APP`, sync again |
| `no matches for kind` | custom object before its CRD | the operation message | CRD in an earlier wave, or `SkipDryRunOnMissingResource=true` |
| `metadata.annotations: Too long` | a large object with client-side apply | the sync error | `ServerSideApply=true` |
| pushed a fix, nothing happens | polling delay, webhook missing, a sync window, or retries used up | webhook delivery log; `argocd app get` shows windows and the last operation | refresh, fix the webhook, sync by hand |
| an application and its objects disappeared | ApplicationSet set vanished, or cascade delete of a parent | ApplicationSet controller logs and Git history | restore in Git; set `preserveResourcesOnDeletion` |
| two applications flip an object back and forth | both contain it | `SharedResourceWarning` condition | one owner; `FailOnSharedResource=true` |
| hotfix by hand vanished | self-heal | history shows a new sync | commit the fix; in an emergency disable automated sync first |
| controller restarts, `OOMKilled` | too many objects cached | pod status; memory graph | more memory, exclusions, shards |

```sh local
kubectl -n argocd logs statefulset/argocd-application-controller --tail=100
kubectl -n argocd logs deploy/argocd-repo-server --tail=100
kubectl -n argocd get applications.argoproj.io shop-staging -o jsonpath='{.status.conditions}{"\n"}{.status.operationState.message}{"\n"}'
```

## Tasks

```task id=argocd-local-lab
title: Run the lab with the real Argo CD
manual: true
text: |
  On your machine: install Argo CD on kind with the chart, push `lab/argocd/repo` to your own repository, apply the project and the root application. Then (1) scale a Deployment by hand and watch self-heal, (2) delete a manifest in Git and watch it pruned, (3) make the migration hook fail and check that the Deployment did not change.
```

## Review

```setup
title: A repository with two environments
text: Adds the namespaces review-staging and review-prod and the folder review-repo to your home folder. Nothing is deleted.
button: Prepare
run: |
  mkdir -p /root/review-repo/staging /root/review-repo/prod
  for e in staging prod; do
  v=v1
  if [ "$e" = staging ]; then v=v2; fi
  cat > /root/review-repo/$e/api.yaml <<EOF
  apiVersion: apps/v1
  kind: Deployment
  metadata:
    name: catalog
  spec:
    replicas: 1
    selector:
      matchLabels: {app: catalog}
    template:
      metadata:
        labels: {app: catalog}
      spec:
        containers:
        - name: app
          image: bootcamp/app:$v
          resources: {limits: {memory: 48Mi}}
  EOF
  kubectl create namespace review-$e
  kubectl apply -n review-$e -f /root/review-repo/$e/api.yaml
  done
```

```task id=argocd-review-gitops
title: Promote staging to production
skill: gitops
kind: review
text: |
  The folders `review-repo/staging` and `review-repo/prod` are the source of truth for the namespaces `review-staging` and `review-prod`. Staging has been tested. Promote its version to production the GitOps way: the repository must say it, and production must be updated from the repository.
test: |
  [ "$(kubectl get deploy catalog -n review-prod -o jsonpath='{.spec.template.spec.containers[0].image}')" = "bootcamp/app:v2" ] && kubectl get deploy catalog -n review-prod -o jsonpath='{.metadata.annotations.kubectl\.kubernetes\.io/last-applied-configuration}' | grep -q 'bootcamp/app:v2'
hint: |
  Compare the two files, change the production one, then apply it to the production namespace.
solution: |
  cat review-repo/staging/api.yaml > review-repo/prod/api.yaml
  kubectl apply -n review-prod -f review-repo/prod/api.yaml
  kubectl rollout status deploy/catalog -n review-prod --timeout=90s
```

## What to remember

- Argo CD renders Git, compares with the cluster, and acts. Sync status says "matches"; health says "works".
- The controller compares and applies, the repo server renders, the server serves people. Your apps do not depend on any of them to run.
- Automated sync, prune and self-heal are three separate switches. Deleting with a finalizer removes the objects too.
- Phases order hooks, waves order objects. Hooks run on every sync, so make them safe to repeat.
- A project limits repositories, destinations and kinds. Lock `default`, and treat the `argocd` namespace as administrator access.
- ApplicationSets generate applications; check what happens when a set disappears.
- A field has one owner. Leave autoscaled fields out of Git.
- Secrets come from a controller in the cluster, not from rendering. Back up what is not in Git.

## Go deeper

- [Argo CD documentation](https://argo-cd.readthedocs.io/en/stable/): the official reference. Start with the user guide, then the operator manual.
- [Sync phases and waves](https://argo-cd.readthedocs.io/en/stable/user-guide/sync-waves/): the project's own page with the full ordering rules and hook behaviour.
- [ApplicationSet documentation](https://argo-cd.readthedocs.io/en/stable/operator-manual/applicationset/): every generator with examples, plus the security notes to read before using one.
- [High availability and scaling](https://argo-cd.readthedocs.io/en/stable/operator-manual/high_availability/): what to tune when it gets slow, component by component.
- [argo-helm chart](https://github.com/argoproj/argo-helm/tree/main/charts/argo-cd): every value of the Helm chart, and the HA examples.
- [Codefresh GitOps certification](https://learning.codefresh.io/): a free course with hands-on labs about Argo CD; needs an account.
- [OpenGitOps](https://opengitops.dev/): the vendor-neutral principles behind GitOps, short and worth reading.
