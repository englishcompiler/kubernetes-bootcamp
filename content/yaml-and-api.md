---
summary: Write Kubernetes objects in YAML by hand, understand every part of an object, and read the errors the API server gives.
time: 55 min
skills: api
---

Everything you tell Kubernetes is an **object** sent to its API, usually written as YAML. Small mistakes in that text cause a large share of beginners' failures. This chapter teaches the syntax, the shape of an object, and how to read the error when something is wrong.

By the end you can write a Pod and a Deployment from memory and connect objects with labels.

## YAML in five minutes

**YAML** is a way to write structured data as indented text. It has three building blocks.

A **map** is a set of `key: value` pairs. The space after the colon is required.

```yaml
name: web
replicas: 2
```

A **list** is a sequence of items, each starting with `- `.

```yaml
ports:
  - 80
  - 443
```

**Indentation** shows what belongs to what. Use two spaces per level. **Never tabs.**

```yaml
containers:
  - name: web          # first item of the list
    image: nginx:1.31  # same item: aligned under "name"
    ports:
      - containerPort: 80
  - name: helper       # a second item
    image: busybox:1.37
```

```mermaid
flowchart TD
  root["map"] --> c["containers: a list"]
  c --> i1["item 1: map (name, image, ports)"]
  c --> i2["item 2: map (name, image)"]
  i1 --> p["ports: a list"]
  p --> p1["item: map (containerPort)"]
```

### Strings that do not look like strings

YAML guesses types. Without quotes:

| You write | YAML reads it as |
|---|---|
| `8080` | a number |
| `1.10` | the number 1.1 |
| `true`, `yes`, `no`, `on`, `off` | booleans |
| `NO` (the country code) | the boolean false |
| `null`, `~`, or nothing | empty |

Kubernetes requires strings in many places, such as environment variable values, labels and ConfigMap data. **Quote anything that could be read as another type**: `"8080"`, `"1.10"`, `"no"`.

### Other things you will meet

- `#` starts a comment.
- `|` keeps line breaks in a block of text. `>` joins lines with spaces.
- `{a: 1}` and `[1, 2]` are the one-line forms of a map and a list.
- `---` separates several documents in one file.

```yaml
script: |
  echo one
  echo two
summary: >
  one long sentence
  written on two lines
```

## The shape of every object

All objects have the same top-level parts.

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
  namespace: default
  labels:
    app: web
spec:
  replicas: 2
status:
  readyReplicas: 2
```

| Part | Meaning |
|---|---|
| `apiVersion` | which API group and version defines this kind |
| `kind` | what type of object |
| `metadata` | identity: name, namespace, labels and so on |
| `spec` | what **you want** |
| `status` | what **is**, written by the system. You do not write it |

```mermaid
flowchart LR
  you["You write"] --> spec["spec: desired"]
  ctl["Controllers"] --> status["status: actual"]
  spec --> ctl
  status -->|"you read"| you
```

Some objects, such as ConfigMaps, have `data` instead of `spec`.

### Metadata, field by field

| Field | Meaning |
|---|---|
| `name` | unique within the namespace for this kind. Lowercase letters, digits, `-`, `.` |
| `namespace` | a folder for objects. `default` if you say nothing |
| `labels` | short key-value pairs used to **select** objects |
| `annotations` | free-form notes for tools and people; not used to select |
| `uid` | a unique ID given at creation. A deleted and recreated object has a new one |
| `resourceVersion` | changes on every write; used to detect conflicting edits |
| `generation` | counts changes to `spec`; `status.observedGeneration` says which one a controller has seen |
| `ownerReferences` | the object that created this one. Deleting the owner deletes its children |
| `finalizers` | names of cleanup steps that must finish before the object is really removed |

## API groups and versions

The API is divided into **groups**, so new kinds can be added without clashing. The first and oldest group has no name and is written as just `v1` (Pod, Service, ConfigMap). The others look like `apps/v1`.

| apiVersion | Some kinds |
|---|---|
| `v1` | Pod, Service, ConfigMap, Secret, Namespace |
| `apps/v1` | Deployment, ReplicaSet, StatefulSet, DaemonSet |
| `batch/v1` | Job, CronJob |
| `networking.k8s.io/v1` | NetworkPolicy, Ingress |
| `rbac.authorization.k8s.io/v1` | Role, RoleBinding |

The version tells you how stable it is: `v1alpha1` may change or vanish, `v1beta1` is nearly there, `v1` is stable.

You never need to memorise field names. The cluster describes itself:

```sh local
kubectl api-resources
kubectl explain deployment.spec.strategy
```

## Write a Pod, then a Deployment

```setup
title: Start with a clean cluster
text: This deletes everything in the browser cluster, so the commands below behave as shown.
reset: true
```

First, ask the cluster what kinds exist and what a field means.

```sh run
kubectl api-resources --api-group=apps
kubectl explain pod.spec.containers.image
```

`api-resources` shows each kind, its short name (`deploy`, `rs`) and whether it lives in a namespace. `explain` prints the documentation of a field. Add `--recursive` to see the whole tree.

Here is a Pod. Read it line by line.

```yaml file=pod.yaml
apiVersion: v1
kind: Pod
metadata:
  name: hello
  labels:
    app: hello
spec:
  containers:
    - name: web                 # name of the container inside the pod
      image: bootcamp/app:v1    # which image to run
      ports:
        - containerPort: 8080   # documentation: where it listens
      env:
        - name: MESSAGE         # an environment variable
          value: "from YAML"
      resources:
        limits:
          memory: 64Mi          # Mi = mebibytes
```

```sh run
kubectl apply -f pod.yaml
kubectl wait --for=condition=Ready pod/hello --timeout=60s
kubectl get pod hello
```

Now read what the cluster stored:

```sh run
kubectl get pod hello -o yaml | head -n 30
```

It has far more than you wrote. The API server added defaults, a `uid`, a `resourceVersion` and a `status`. Your fields are only the part you care about.

A Deployment wraps a **template** of a pod and adds how many copies to run.

```yaml file=web.yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
spec:
  replicas: 2
  selector:
    matchLabels:
      app: web             # which pods this Deployment owns...
  template:
    metadata:
      labels:
        app: web           # ...must match these labels
    spec:
      containers:
        - name: web
          image: bootcamp/app:v1
          resources:
            limits:
              memory: 64Mi
```

```sh run
kubectl apply -f web.yaml
kubectl rollout status deploy/web --timeout=90s
kubectl get deploy,pods -l app=web
```

Note that `template` has its own `metadata` and `spec`: it is a pod inside a Deployment.

### Generate instead of typing

You do not have to start from an empty file. Ask `kubectl` to print the YAML **without creating anything**:

```sh run
kubectl create deployment demo --image=bootcamp/app:v1 --dry-run=client -o yaml
```

`--dry-run=client` builds the object on your machine only. Save the output to a file, delete the parts you do not need, and edit. `--dry-run=server` is different: it sends the object to the API server, which checks it fully and then discards it.

## Imperative and declarative

**Imperative** means giving orders: `kubectl create`, `kubectl scale`, `kubectl set image`. **Declarative** means giving a file that describes the result and letting `kubectl apply` work out the changes.

Orders are quick for experiments. Files are what you use for real systems: they can be reviewed, kept in version control and applied again.

```predict
You apply `web.yaml` again without changing it. What happens?
---
Nothing changes. `apply` compares the file with what exists and reports `unchanged`.
```

```sh run
kubectl apply -f web.yaml
```

### How `apply` knows what to change

`apply` records the file it applied in an annotation on the object, `kubectl.kubernetes.io/last-applied-configuration`. Next time it compares three things: the new file, that record and the live object.

```mermaid
flowchart LR
  file["New file"] --> merge["apply"]
  last["Last applied (annotation)"] --> merge
  live["Live object"] --> merge
  merge --> patch["Change only what differs"]
```

The record lets `apply` tell "I removed this field from my file, so remove it" apart from "someone else added this field, leave it".

```sh run
kubectl get deploy web -o jsonpath='{.metadata.annotations}'
```

**Server-side apply** (`kubectl apply --server-side`) moves this work to the API server, which records **which manager owns each field**. If two tools set the same field, you get a **conflict** instead of one silently overwriting the other.

```yaml file=settings.yaml
apiVersion: v1
kind: ConfigMap
metadata:
  name: settings
data:
  level: "info"
```

```sh run
kubectl apply --server-side -f settings.yaml
kubectl patch configmap settings --field-manager=other-tool -p '{"data":{"level":"debug"}}'
```

```predict
The file still says `info`, and another manager changed the value to `debug`. What does a second server-side apply do?
---
It stops with a conflict naming the other manager and the field. You decide: take the field back with `--force-conflicts`, or drop it from your file.
```

```sh run fails
kubectl apply --server-side -f settings.yaml
```

```output
error: Apply failed with 1 conflict: conflict with "other-tool" using v1: .data.level
```

## Finalizers, seen

A finalizer makes deletion wait until something removes it. Normally a controller does that after cleaning up (for example, deleting a cloud disk).

```yaml file=sticky.yaml apply
apiVersion: v1
kind: ConfigMap
metadata:
  name: sticky
  finalizers:
    - example.com/keep
data:
  a: "1"
```

```sh run
kubectl delete configmap sticky --wait=false
kubectl get configmap sticky -o jsonpath='{.metadata.deletionTimestamp}'
```

The object still exists, now with a `deletionTimestamp`. No controller here handles `example.com/keep`, so you remove it yourself:

```sh run
kubectl patch configmap sticky --type=merge -p '{"metadata":{"finalizers":null}}'
kubectl get configmaps
```

> [!TRAP]
> An object or namespace stuck in `Terminating` usually has a finalizer whose controller is gone or broken. Fix the controller if you can. Removing a finalizer by hand skips the cleanup it protected.

## Break the YAML

Each of the following files has one mistake. Apply it, read the message, then look at the explanation. This is the skill that saves the most time.

```mermaid
flowchart TD
  f["your file"] --> y{"Is it valid YAML?"}
  y -->|"no"| e1["error parsing ... line N"]
  y -->|"yes"| s{"Do fields and types fit the schema?"}
  s -->|"no"| e2["unknown field, cannot unmarshal"]
  s -->|"yes"| v{"Do the values pass the rules?"}
  v -->|"no"| e3["is invalid: ..."]
  v -->|"yes"| ok["created"]
```

### 1. A tab or a bad indent

```yaml file=bad-indent.yaml
apiVersion: v1
kind: Pod
metadata:
  name: a
spec:
  containers:
    - name: a
     image: busybox:1.37
```

```sh run fails
kubectl apply -f bad-indent.yaml
```

```output
error: error parsing bad-indent.yaml: error converting YAML to JSON: yaml: line 7: did not find expected '-' indicator
```

The line number is where the parser gave up, which is often the line **before** or **after** your mistake. Here `image` must align under `name`.

### 2. A misspelled field

```yaml file=bad-field.yaml
apiVersion: v1
kind: Pod
metadata:
  name: a
spec:
  containers:
    - name: a
      image: busybox:1.37
      comand: [sleep, "3600"]
```

```sh run fails
kubectl apply -f bad-field.yaml
```

```output
... strict decoding error: unknown field "spec.containers[0].comand"
```

The path `spec.containers[0].comand` points at it: list items are numbered from 0.

### 3. A number where a string belongs

```yaml file=bad-type.yaml
apiVersion: v1
kind: Pod
metadata:
  name: a
spec:
  containers:
    - name: a
      image: busybox:1.37
      env:
        - name: PORT
          value: 8080
```

```sh run fails
kubectl apply -f bad-type.yaml
```

```output
... cannot unmarshal number into Go struct field EnvVar.spec.containers.env.value of type string
```

Quote it: `"8080"`. The words `cannot unmarshal X into ... of type Y` mean: you gave an X where a Y is needed.

### 4. A map where a list belongs, and a wrong group

```yaml file=bad-list.yaml
apiVersion: v1
kind: Pod
metadata:
  name: a
spec:
  containers:
    name: a
    image: busybox:1.37
```

```yaml file=bad-version.yaml
apiVersion: v1
kind: Deployment
metadata:
  name: a
```

```sh run fails
kubectl apply -f bad-list.yaml
kubectl apply -f bad-version.yaml
```

```output
... cannot unmarshal object into Go struct field PodSpec.spec.containers of type []v1.Container
error: resource mapping not found for name: "a" ... no matches for kind "Deployment" in version "v1"
```

`[]` in a type means a list. A missing dash turned the list into a map. The second file asks for a Deployment in the core group; it lives in `apps/v1`.

### 5. Values the rules reject

```yaml file=bad-selector.yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: a
spec:
  selector:
    matchLabels: {app: a}
  template:
    metadata:
      labels: {app: b}
    spec:
      containers:
        - name: a
          image: busybox:1.37
```

```sh run fails
kubectl apply -f bad-selector.yaml
```

```output
The Deployment "a" is invalid: spec.template.metadata.labels: ... `selector` does not match template `labels`
```

This file is well formed but breaks a rule. You will see the same form for a bad name such as `My_Pod`, or a missing required field (`spec.containers[0].name: Required value`).

> [!TIP]
> Before applying an important file, run `kubectl apply --dry-run=server -f file.yaml`. It catches schema and rule errors, and runs the cluster's admission checks, without changing anything.

## Labels and selectors: the glue

Objects do not point at each other by name in most places. They find each other by **labels**. A **selector** is a query such as `app=web`.

```mermaid
flowchart LR
  dep["Deployment (selector app=web)"] --> rs["ReplicaSet"]
  rs --> p1["Pod app=web"]
  rs --> p2["Pod app=web"]
  svc["Service (selector app=web)"] --> p1
  svc --> p2
```

```sh run
kubectl get pods --show-labels
kubectl get pods -l app=web
```

```predict
You change the label of one of the Deployment's pods to `app=quarantine`. What happens?
---
The pod no longer matches the selector, so the ReplicaSet sees only one pod and creates another. The relabelled pod keeps running, owned by nobody. This is a useful trick to take a misbehaving pod out of service and examine it.
```

```sh run
P=$(kubectl get pods -l app=web -o name | head -n 1)
kubectl label $P app=quarantine --overwrite
kubectl get pods --show-labels
```

You should now see two `app=web` pods and one `app=quarantine` pod. Watch **Visualize**: the ReplicaSet creates the replacement.

A Service with a selector that matches nothing is valid but useless, and nothing warns you:

```yaml file=shop.yaml apply
apiVersion: v1
kind: Service
metadata:
  name: shop
spec:
  selector:
    app: webb
  ports:
    - port: 80
      targetPort: 8080
```

```sh run
kubectl get endpointslices -l kubernetes.io/service-name=shop
```

An **EndpointSlice** lists the addresses of the pods behind a Service. Here it is empty (`<unset>`). You will fix it in the last task.

## In a real cluster

- Keep the files in version control and apply them by a pipeline or a GitOps tool ([[gitops]]).
- `kubectl diff -f file.yaml` shows what `apply` would change. It does not work in the browser cluster.
- A tool such as **Helm** or **Kustomize** generates YAML from templates ([[helm]], [[kustomize]]).

```sh local
kubectl diff -f web.yaml
kubectl apply --dry-run=server -f web.yaml
```

## Tasks

```task id=yaml-config
title: Store awkward strings correctly
text: |
  Create a ConfigMap named `locale` with two entries: `country` = `NO` and `version` = `1.10`, both kept exactly as written.
test: |
  [ "$(kubectl get cm locale -o jsonpath='{.data.country}')" = "NO" ] && [ "$(kubectl get cm locale -o jsonpath='{.data.version}')" = "1.10" ]
hint: |
  In a file, quote both values. `kubectl create configmap --from-literal` is another way.
solution: |
  kubectl create configmap locale --from-literal=country=NO --from-literal=version=1.10
```

```task id=yaml-deploy
title: A Deployment of your own
text: |
  Create a Deployment named `api` with three ready pods from `bootcamp/app:v2`, with the label `tier: backend` on the **pods**.
test: |
  [ "$(kubectl get deploy api -o jsonpath='{.status.readyReplicas}')" = "3" ] && [ "$(kubectl get deploy api -o jsonpath='{.spec.template.metadata.labels.tier}')" = "backend" ]
hint: |
  Generate a skeleton with `--dry-run=client -o yaml`, then add the label under `spec.template.metadata.labels`.
solution: |
  kubectl create deployment api --image=bootcamp/app:v2 --replicas=3
  kubectl patch deploy api -p '{"spec":{"template":{"metadata":{"labels":{"tier":"backend"}}}}}'
  kubectl rollout status deploy/api --timeout=90s
```

```task id=yaml-selector
title: Connect the Service `shop` to the `web` pods
text: |
  The Service `shop` has no pods behind it. Change it so that its EndpointSlice lists the `web` pods.
test: |
  kubectl get endpointslices -l kubernetes.io/service-name=shop -o jsonpath='{.items[0].endpoints[0].addresses[0]}' | grep -q 10
hint: |
  Compare `spec.selector` of the Service with the labels on the pods.
solution: |
  kubectl patch service shop -p '{"spec":{"selector":{"app":"web"}}}'
```

## What to remember

- Indent with two spaces, never tabs; quote strings that look like numbers or booleans.
- Every object has `apiVersion`, `kind`, `metadata`, and usually `spec` (your wish) and `status` (reality).
- `kubectl explain` and `api-resources` are the reference; `--dry-run=client -o yaml` writes a skeleton.
- `apply` with files is declarative; server-side apply tracks who owns each field.
- Errors tell you the stage: parsing, schema (`unknown field`, `cannot unmarshal`), or rules (`is invalid`).
- Labels and selectors connect objects; a selector that matches nothing fails silently.

## Go deeper

- [Objects in Kubernetes](https://kubernetes.io/docs/concepts/overview/working-with-objects/): the official description of the object model: `spec`, `status`, required fields and server-side field validation. The pages around it cover names, labels and namespaces.
- [Server-Side Apply](https://kubernetes.io/docs/reference/using-api/server-side-apply/): the reference for field ownership and conflicts. Read "Field management" and "Conflicts" when two tools change the same object.
- [Deprecated API Migration Guide](https://kubernetes.io/docs/reference/using-api/deprecation-guide/): which API versions were removed in which release, and what replaces them. Check it before a cluster upgrade.
- [Kubernetes Configuration Good Practices](https://kubernetes.io/blog/2025/11/25/configuration-good-practices/): an article on the project's blog about writing manifests that last: version control, labels, annotations and YAML traps.
- [Learn X in Y minutes: YAML](https://learnxinyminutes.com/yaml/): a community cheat sheet that shows the whole syntax, including anchors and multi-line strings, in one commented file.
- [YAML 1.2.2 specification](https://yaml.org/spec/1.2.2/): the standard itself, for settling an argument about how a value is read. Note that tools may still follow the older 1.1 rules for words like `yes` and `on`.
