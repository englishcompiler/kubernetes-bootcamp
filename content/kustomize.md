---
summary: Keep one set of plain YAML files and adapt it to each environment with overlays.
time: 60 min
skills: kustomize
---

You have a Deployment and a Service that work. Now you need them in dev and in production, with different replica counts, settings and image versions. Copying the files gives you two sets that drift apart. **Kustomize** keeps one set and describes only the differences.

After this chapter you can build a base and overlays, patch any field, generate ConfigMaps that trigger rollouts, and choose between Kustomize and [[helm|Helm]].

## The model

A **base** is a folder of ordinary Kubernetes YAML. An **overlay** is a folder that points at a base and says what to change. There are no blanks or template language in the files: every file stays valid YAML, and Kustomize edits the objects.

```mermaid
flowchart TD
  base["base<br/>deployment, service, settings"] --> dev["overlays/dev<br/>small changes"]
  base --> prod["overlays/prod<br/>replicas, image, limits"]
  dev -->|"kubectl apply -k"| c1["namespace shop-dev"]
  prod -->|"kubectl apply -k"| c2["namespace shop-prod"]
```

The file that drives each folder is always called `kustomization.yaml`. Kustomize is built into `kubectl`:

| Command | What it does |
|---|---|
| `kubectl kustomize <folder>` | **render**: print the final YAML, change nothing |
| `kubectl apply -k <folder>` | render and apply |
| `kubectl delete -k <folder>` | delete what the folder renders |

The things a `kustomization.yaml` can do:

| Field | Effect |
|---|---|
| `resources` | files or folders to include |
| `namespace` | put every namespaced object in this namespace |
| `namePrefix`, `nameSuffix` | rename objects, and update the references between them |
| `labels` | add labels |
| `images` | change the image name, tag or digest |
| `replicas` | change the replica count by object name |
| `patches` | change any other field |
| `configMapGenerator`, `secretGenerator` | build ConfigMaps and Secrets from values or files |
| `components` | optional features you can switch on |

## Build the base

```setup
title: Start with a clean cluster
text: This deletes everything in the browser cluster, so the commands below behave as shown.
reset: true
```

A normal Deployment. Note that it refers to a ConfigMap called `web-settings`, which no file defines yet.

```yaml file=base/deployment.yaml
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
        envFrom:
        - configMapRef: {name: web-settings}
        resources:
          limits: {memory: 48Mi}
```

```yaml file=base/service.yaml
apiVersion: v1
kind: Service
metadata:
  name: web
spec:
  selector: {app: web}
  ports:
  - {port: 80, targetPort: 8080}
```

The kustomization lists the files and **generates** the ConfigMap.

```yaml file=base/kustomization.yaml
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
resources:
- deployment.yaml
- service.yaml
configMapGenerator:
- name: web-settings
  literals:
  - MESSAGE=hello from the base
  - LOG_LEVEL=info
```

```predict
You render the base. What will the ConfigMap be called, and what will the Deployment's `configMapRef` say?
---
The name gets a hash of the content added, like `web-settings-69d468m2b7`, and the reference in the Deployment is rewritten to match.
```

```sh run
kubectl kustomize base
```

```output
apiVersion: v1
data:
  LOG_LEVEL: info
  MESSAGE: hello from the base
kind: ConfigMap
metadata:
  name: web-settings-69d468m2b7
---
...
        envFrom:
        - configMapRef:
            name: web-settings-69d468m2b7
```

Your hash is the same as long as your values are the same: it is computed from the content.

## The dev overlay

Dev takes the base, puts it in its own namespace, adds `dev-` to the names, and overrides one setting. Its settings live in a small `.env` file, which you will edit later.

```yaml file=overlays/dev/settings.env
MESSAGE=hello from dev
LOG_LEVEL=debug
```

```yaml file=overlays/dev/kustomization.yaml
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
resources:
- ../../base
namespace: shop-dev
namePrefix: dev-
labels:
- pairs: {env: dev}
  includeTemplates: true
configMapGenerator:
- name: web-settings
  behavior: merge
  envs:
  - settings.env
```

`behavior: merge` means "change the ConfigMap the base generates" instead of making a second one. `includeTemplates` puts the label on the pods too. Kustomize leaves selectors alone here, which matters because a Deployment's selector cannot be changed after creation.

```sh run
kubectl create namespace shop-dev
kubectl apply -k overlays/dev
kubectl -n shop-dev rollout status deploy/dev-web --timeout=90s
kubectl -n shop-dev get configmaps,deploy,svc
```

```output
NAME                                   DATA   AGE
configmap/dev-web-settings-hb78ct5d9m  2      5s
...
deployment.apps/dev-web   1/1     1            1           5s
service/dev-web           ClusterIP   10.96.12.4   <none>   80/TCP   5s
```

Every name starts with `dev-`, and the references inside the objects followed. The Service is now `dev-web`, so other programs must call it by that name. Open the **Visualize** tab to see the Deployment, its ReplicaSet, the pod and the Service's endpoint.

Ask the pod what it sees:

```sh run
IP=$(kubectl -n shop-dev get svc dev-web -o jsonpath='{.spec.clusterIP}')
wget -qO- http://$IP
```

```output
Hello from dev-web-... | version v1 | color blue
hello from dev
```

## Why the hash matters

A pod reads environment variables once, when it starts. If you change a ConfigMap and keep its name, the Deployment's template does not change, so **nothing restarts** and the pods keep the old value.

With a hash in the name, a changed value makes a **new ConfigMap with a new name**. The reference in the pod template changes, and that is an ordinary rolling update, with the usual history and rollback.

```mermaid
flowchart LR
  edit["edit settings.env"] --> gen["new name<br/>web-settings-newhash"]
  gen --> tmpl["pod template<br/>points to it"]
  tmpl --> rs["new ReplicaSet"]
  rs --> pods["new pods read<br/>the new value"]
```

```predict
You change `MESSAGE` in `settings.env` and apply again. How many ConfigMaps and ReplicaSets will `shop-dev` have afterwards?
---
Two of each. The new pair is in use. The old ConfigMap is not deleted by `apply`, and the old ReplicaSet is kept at zero replicas, so you can roll back and it still finds its ConfigMap.
```

```sh run
printf '%s\n' 'MESSAGE=hello again from dev' 'LOG_LEVEL=debug' > overlays/dev/settings.env
kubectl apply -k overlays/dev
kubectl -n shop-dev rollout status deploy/dev-web --timeout=90s
kubectl -n shop-dev get configmaps,replicasets
wget -qO- http://$IP
```

```output
NAME                                    DATA   AGE
configmap/dev-web-settings-5t8m7k4ff4   2      8s
configmap/dev-web-settings-hb78ct5d9m   2      2m
...
NAME                                 DESIRED   CURRENT   READY   AGE
replicaset.apps/dev-web-66d4d8c78c   1         1         1       8s
replicaset.apps/dev-web-c59f79bd6    0         0         0       2m
...
hello again from dev
```

Because old ConfigMaps stay, they pile up over months. Remove unused ones now and then, or let a GitOps tool prune them ([[gitops]]).

> [!TRAP]
> Setting `disableNameSuffixHash: true` removes the hash and also removes the automatic restart. Use it only for a ConfigMap that something else reads by a fixed name.

## The prod overlay: patches, images, secrets, components

Production differs in more ways. There are two kinds of patch.

A **strategic merge patch** is a partial object. You write only the fields to change, and lists such as `containers` are merged by `name`.

```yaml file=overlays/prod/resources-patch.yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
spec:
  template:
    spec:
      containers:
      - name: app
        resources:
          requests: {cpu: 50m, memory: 48Mi}
          limits: {memory: 64Mi}
```

A **JSON 6902 patch** is a list of exact operations (`add`, `replace`, `remove`) on paths. Use it to remove something or to change one item of a list that has no name to merge by.

A **component** is a piece of configuration that several overlays can switch on. This one adds a disruption budget ([[scheduling]]) and a slower, safer rollout.

```yaml file=components/highly-available/pdb.yaml
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata:
  name: web
spec:
  minAvailable: 2
  selector:
    matchLabels: {app: web}
```

```yaml file=components/highly-available/kustomization.yaml
apiVersion: kustomize.config.k8s.io/v1alpha1
kind: Component
resources:
- pdb.yaml
patches:
- target: {kind: Deployment, name: web}
  patch: |-
    - op: add
      path: /spec/strategy
      value:
        type: RollingUpdate
        rollingUpdate: {maxSurge: 1, maxUnavailable: 0}
```

```yaml file=overlays/prod/kustomization.yaml
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
resources:
- ../../base
components:
- ../../components/highly-available
namespace: shop-prod
namePrefix: prod-
labels:
- pairs: {env: prod}
  includeTemplates: true
images:
- name: bootcamp/app
  newTag: v2
replicas:
- name: web
  count: 3
patches:
- path: resources-patch.yaml
- target: {kind: Deployment, name: web}
  patch: |-
    - op: add
      path: /spec/template/spec/containers/0/env
      value:
      - {name: REDIS_PASSWORD, valueFrom: {secretKeyRef: {name: web-secret, key: password}}}
configMapGenerator:
- name: web-settings
  behavior: merge
  literals:
  - MESSAGE=hello from prod
secretGenerator:
- name: web-secret
  literals:
  - password=change-me
```

Inside the overlay you refer to objects by their **base names** (`web`, `web-secret`). Prefixes and hashes are added afterwards.

> [!WARNING]
> A password written in `kustomization.yaml` is a password in Git. It is here only to show the generator. Real projects use one of the tools in [[secrets-supply-chain]].

```predict
The base says image `v1` and one replica. What does the prod render say, and did you have to edit any base file?
---
`v2` and three replicas, plus the patches and the budget. The base is untouched: dev still renders from the same files.
```

```sh run
kubectl kustomize overlays/prod | grep -E '^kind|image:|replicas:|minAvailable|maxSurge|name: prod'
kubectl create namespace shop-prod
kubectl apply -k overlays/prod
kubectl -n shop-prod rollout status deploy/prod-web --timeout=120s
kubectl -n shop-prod get deploy,pods,pdb
```

Reading the render before applying it is the habit that matters. In a pull request, comparing the render of the old and new branch shows the real change. On your machine:

```sh local
kubectl kustomize overlays/prod > after.yaml      # on your branch
git stash && kubectl kustomize overlays/prod > before.yaml && git stash pop
diff -u before.yaml after.yaml
kubectl diff -k overlays/prod                     # compare with what is running
```

## Break it

The most common mistake is a patch whose name does not match any object. Make a copy of dev with a wrong name in it:

```yaml file=overlays/broken/patch.yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: wbe
spec:
  replicas: 5
```

```yaml file=overlays/broken/kustomization.yaml
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
resources:
- ../../base
patches:
- path: patch.yaml
```

```sh run fails
kubectl kustomize overlays/broken
```

```output
error: no resource matches strategic merge patch "Deployment.v1.apps/wbe.[noNs]": no matches for Id Deployment.v1.apps/wbe.[noNs]; failed to find unique target for patch Deployment.v1.apps/wbe.[noNs]
```

Other errors you will meet:

| Message or symptom | Cause | Fix |
|---|---|---|
| `no matches for Id ...; failed to find unique target` | patch name or kind is wrong, or you used the prefixed name | use the name as written in the base |
| `behavior must be merge or replace` / `id ... exists` | an overlay generates a ConfigMap the base already generates | add `behavior: merge` |
| `must build at directory` / `no such file` | `resources` path is wrong, or a file is missing from the list | paths are relative to the folder of the kustomization |
| `spec.selector: field is immutable` | labels were added to selectors of an existing Deployment | use `labels` without `includeSelectors` |
| a deleted file's object stays in the cluster | `apply` never deletes | delete it by hand, or let GitOps prune |

## In production

A real repository usually has this shape, with one folder per service and one overlay per environment:

```
deploy/
  api/
    base/              deployment.yaml  service.yaml  kustomization.yaml
    overlays/
      dev/             kustomization.yaml  settings.env
      staging/         kustomization.yaml  settings.env
      prod/            kustomization.yaml  settings.env  resources-patch.yaml
  components/
    highly-available/  kustomization.yaml  pdb.yaml
```

Rules that keep it healthy:

- **Keep the base boring.** It should be valid on its own, with safe defaults. Anything only one environment needs goes in that overlay.
- **Keep overlays small.** If an overlay repeats most of the base, move the shared part down or make it a component.
- **The pipeline sets the image, nothing else.** A release changes one `newTag` (or `digest`) line in one overlay, so the diff says exactly what is being released ([[ci-pipelines]]).
- **Render in the pipeline** on every pull request, so a broken patch fails before merge and not during a release.

```sh local
# check that every overlay still renders, and that the API server accepts the result
for dir in deploy/*/overlays/*; do
  echo "== $dir"
  kubectl kustomize "$dir" | kubectl apply --dry-run=server -f - || exit 1
done

# set the image without editing by hand (needs the standalone kustomize program)
cd deploy/api/overlays/prod
kustomize edit set image registry.example.com/shop/api:3f9c2ab
```

`--dry-run=server` also runs the cluster's admission checks, so it catches a Pod Security or policy violation that rendering alone does not.

The version of Kustomize inside `kubectl` can be older than the standalone program. Use the same one on laptops and in the pipeline, or you may see different output from the same files.

## Kustomize or Helm

```mermaid
flowchart TD
  q{"Whose software is it?"}
  q -->|"third party publishes a chart"| helm["Helm"]
  q -->|"yours"| q2{"Many switches, loops,<br/>or shared with others?"}
  q2 -->|yes| helm
  q2 -->|"a few fields differ"| kust["Kustomize"]
```

| | Kustomize | Helm |
|---|---|---|
| Method | edit valid YAML with patches | fill a template |
| Input | overlays | values files |
| History and rollback | none: use Git | releases and `helm rollback` |
| Installed | part of `kubectl` | separate tool |
| Packaging for others | weak | good |
| Weak point | many optional features get awkward | templates are hard to read |

They combine well: render a third-party chart with `helm template`, then adjust it with a Kustomize overlay. Argo CD and Flux can both do this for you. On your machine, Kustomize also has a `helmCharts` field, which needs `kubectl kustomize --enable-helm` and the `helm` program.

```sh local
helm template redis-like ./some-chart -n shop > base/rendered.yaml
# then list rendered.yaml under resources: and patch it in an overlay
```

## Tasks

```task id=kust-dev-message
title: Change the dev message with a rollout
text: |
  Make the dev app answer with the message `release candidate`. Change the overlay's files, not the live objects. The Deployment `dev-web` must use a ConfigMap that holds the new message.
test: |
  cm=$(kubectl -n shop-dev get deploy dev-web -o jsonpath='{.spec.template.spec.containers[0].envFrom[0].configMapRef.name}') &&
  [ "$(kubectl -n shop-dev get configmap $cm -o jsonpath='{.data.MESSAGE}')" = "release candidate" ] &&
  kubectl -n shop-dev rollout status deploy/dev-web --timeout=5s
hint: |
  Rewrite `overlays/dev/settings.env` (with `vi` or `printf`) and apply the overlay again.
solution: |
  printf '%s\n' 'MESSAGE=release candidate' 'LOG_LEVEL=debug' > overlays/dev/settings.env
  kubectl apply -k overlays/dev
  kubectl -n shop-dev rollout status deploy/dev-web --timeout=90s
```

```task id=kust-promote
title: Promote dev to version v2
text: |
  Make the dev overlay run `bootcamp/app:v2`, again by changing its files.
test: |
  [ "$(kubectl -n shop-dev get deploy dev-web -o jsonpath='{.spec.template.spec.containers[0].image}')" = "bootcamp/app:v2" ] &&
  kubectl -n shop-dev rollout status deploy/dev-web --timeout=5s
hint: |
  Add an `images:` entry to `overlays/dev/kustomization.yaml`, as the prod overlay has.
solution: |
  printf '%s\n' 'images:' '- name: bootcamp/app' '  newTag: v2' >> overlays/dev/kustomization.yaml
  kubectl apply -k overlays/dev
  kubectl -n shop-dev rollout status deploy/dev-web --timeout=90s
```

```task id=kust-qa-overlay
title: Write a third overlay
text: |
  Create `overlays/qa`: namespace `shop-qa` (create the namespace too), name prefix `qa-`, two replicas of `web`. Apply it.
test: |
  [ "$(kubectl -n shop-qa get deploy qa-web -o jsonpath='{.status.readyReplicas}')" = "2" ]
hint: |
  One new `kustomization.yaml` with `resources`, `namespace`, `namePrefix` and `replicas`.
solution: |
  mkdir -p overlays/qa
  printf '%s\n' 'resources:' '- ../../base' 'namespace: shop-qa' 'namePrefix: qa-' 'replicas:' '- name: web' '  count: 2' > overlays/qa/kustomization.yaml
  kubectl create namespace shop-qa
  kubectl apply -k overlays/qa
  kubectl -n shop-qa rollout status deploy/qa-web --timeout=90s
```

## Review

```task id=kust-review-net
title: Make a program reachable by name
skill: network-basics
kind: review
text: |
  In the namespace `default`, run a pod named `server` from `bootcamp/app:v1`. Make other pods able to reach it at `http://catalog/`, with no port in the URL.
test: |
  [ "$(kubectl get svc catalog -o jsonpath='{.spec.ports[0].port}')" = "80" ] &&
  [ "$(kubectl get svc catalog -o jsonpath='{.spec.ports[0].targetPort}')" = "8080" ] &&
  kubectl get endpointslices -l kubernetes.io/service-name=catalog -o jsonpath='{.items[*].endpoints[*].conditions.ready}' | grep -q true
hint: |
  Which port does the program listen on, and which port does a URL without a number use? A name comes from a Service.
solution: |
  kubectl run server --image=bootcamp/app:v1
  kubectl wait --for=condition=Ready pod/server --timeout=60s
  kubectl expose pod server --name=catalog --port=80 --target-port=8080
```

## What to remember

- A base is plain YAML. An overlay lists what differs. Nothing is templated.
- Read `kubectl kustomize` before `kubectl apply -k`.
- Generated ConfigMaps and Secrets carry a content hash, so a changed value causes a rolling update.
- Use strategic merge patches to change fields, JSON 6902 patches for exact list or removal operations.
- `apply` does not delete: old ConfigMaps and removed objects stay until something prunes them.
- Helm suits packaged software with many options. Kustomize suits your own few differences.

## Go deeper

- [Declarative management using Kustomize](https://kubernetes.io/docs/tasks/manage-kubernetes-objects/kustomization/): the Kubernetes documentation. Walks through generators, cross-cutting fields, patches and overlays, with a table of every feature.
- [kustomization file reference](https://kubectl.docs.kubernetes.io/references/kustomize/kustomization/): the SIG CLI reference. Look up each field of `kustomization.yaml`.
- [Components](https://kubectl.docs.kubernetes.io/guides/config_management/components/): the SIG CLI guide. A worked example of optional features that several overlays can switch on.
- [Kustomize examples](https://github.com/kubernetes-sigs/kustomize/tree/master/examples): the maintainers' repository of small, focused examples.
- [Templating YAML in Kubernetes with real code](https://learnkube.com/templating-yaml-with-code): a LearnKube article. Compares Kustomize with other ways to produce YAML, including generating it from code.
- [Kustomize](https://kodekloud.com/courses/kustomize): a KodeKloud course with practice labs; paid.
