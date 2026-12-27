---
summary: Use kubectl confidently, from contexts and namespaces to filtering, formatting, safe changes and a comfortable setup on your own machine.
time: 55 min
skills: kubectl
---

`kubectl` is how you look at and change a cluster. Most daily work is a small set of commands combined well. This chapter teaches them, the ways to filter and shape output, and the habits that stop you from changing the wrong thing.

## What kubectl does

`kubectl` is a client. It turns your command into HTTP requests to the [[architecture|API server]] and prints the answer. It needs to know where the server is and who you are. Both come from a **kubeconfig** file.

```mermaid
flowchart LR
  cmd["kubectl get pods"] --> cfg["kubeconfig: which cluster, which user"]
  cfg --> api["API server"]
  api --> out["Answer, formatted by kubectl"]
```

## Kubeconfig, contexts and namespaces

A kubeconfig holds three lists and one pointer.

| Part | Holds |
|---|---|
| **clusters** | server address and its certificate authority |
| **users** | credentials: a token, a certificate or a helper program |
| **contexts** | a cluster, a user and a default namespace, under one name |
| **current-context** | the context used when you say nothing |

```mermaid
flowchart TD
  cur["current-context"] --> ctx["context: dev"]
  ctx --> cl["cluster: address and CA"]
  ctx --> us["user: credential"]
  ctx --> ns["namespace: shop"]
```

`kubectl` looks for the file in this order: the `--kubeconfig` flag, then the `KUBECONFIG` environment variable, then `~/.kube/config`. If none is valid, it tries `localhost:8080` and you see "connection refused". That message usually means a configuration problem, not a dead cluster.

A **namespace** is a named section of a cluster that groups objects. Names only need to be unique inside one. Some kinds, such as Node and PersistentVolume, are not in any namespace.

## The verbs

Almost every command is `kubectl <verb> <kind> <name> <flags>`.

| Verb | Does |
|---|---|
| `get` | list or show objects |
| `describe` | readable detail, including events |
| `logs` | what containers printed |
| `events` | recent events |
| `explain` | documentation of fields |
| `exec` | run a command in a container |
| `port-forward` | reach a pod from your machine |
| `apply` | create or update from files |
| `edit`, `patch` | change a live object |
| `label`, `annotate` | change labels and annotations |
| `scale`, `rollout` | change replica counts, manage updates |
| `delete` | remove |
| `wait` | block until a condition is true |

**Read before you write.** `get`, `describe`, `logs`, `events` and `explain` change nothing.

## Try it

```setup
title: Start with a clean cluster
text: This deletes everything in the browser cluster, so the commands below behave as shown.
reset: true
```

```sh run
kubectl config current-context
kubectl config get-contexts
kubectl config view
```

```output
CURRENT   NAME         CLUSTER      AUTHINFO   NAMESPACE
*         tabernetes   tabernetes   admin
```

The context is `tabernetes` and the user `admin`. `config view` shows the file with the secret hidden. Who the server thinks you are:

```sh run
kubectl auth whoami
kubectl cluster-info
```

### A namespace of your own

```sh run
kubectl create namespace shop
kubectl config set-context --current --namespace=shop
kubectl config view --minify -o jsonpath='{..namespace}{"\n"}'
```

The second command changes the **default namespace of the context**, so you no longer type `-n shop`. The third confirms it.

```sh run
kubectl create deployment api --image=bootcamp/app:v1 --replicas=2
kubectl create deployment edge --image=nginx:1.31
kubectl expose deploy api --port=80 --target-port=8080
kubectl rollout status deploy/api --timeout=90s
kubectl rollout status deploy/edge --timeout=90s
kubectl get all
```

`get all` shows the common kinds in the namespace. It does **not** show everything: ConfigMaps, Secrets and many others are left out.

### Looking closer

```sh run
kubectl get pods -o wide
kubectl describe deploy api
kubectl logs deploy/api --tail=5
kubectl exec deploy/api -- env
```

`logs deploy/api` and `exec deploy/api` pick one pod of the Deployment for you. For a specific pod or container use its name and `-c`.

To follow logs or watch changes live, use these (press Ctrl-C to stop):

```sh run interactive
kubectl get pods -w
kubectl logs -f deploy/api
```

A shell inside a container:

```sh run interactive
kubectl exec -it deploy/api -- sh
```

Type `exit` to leave.

## Shaping the output

| Flag | Gives |
|---|---|
| `-o wide` | extra columns such as node and IP |
| `-o yaml`, `-o json` | the whole object |
| `-o name` | just `kind/name`, ideal for scripts |
| `-o jsonpath='...'` | pick fields |
| `-o custom-columns=...` | your own table |
| `--sort-by=.field` | order the list |
| `-A` | all namespaces |
| `-l key=value` | only objects with that label |
| `--field-selector` | only objects with that field value |
| `--show-labels` | a column of labels |

A **JSONPath** expression walks the object: `.items[0].metadata.name` means "the name of the first item". `{range .items[*]}...{end}` repeats for each item.

```sh run
kubectl get pods -o custom-columns=NAME:.metadata.name,NODE:.spec.nodeName,IP:.status.podIP
kubectl get pods -o jsonpath='{range .items[*]}{.metadata.name}{"\t"}{.spec.containers[0].image}{"\n"}{end}'
kubectl get pods --sort-by=.metadata.creationTimestamp -o name
```

```output
NAME                    NODE    IP
api-5f7d994f5f-97wvh    tab-1   10.244.0.2
...
api-5f7d994f5f-97wvh	bootcamp/app:v1
...
```

### Selectors

```predict
You ask for pods with `-l app=api` and `--field-selector spec.nodeName=tab-1`. Which pods appear?
---
Only the `api` pods running on node tab-1. Both filters must match. Labels are chosen by you; field selectors use fields of the object, and only some fields support them.
```

```sh run
kubectl get pods --show-labels
kubectl get pods -l app=api --field-selector spec.nodeName=tab-1
kubectl get pods -l 'app in (api,edge)'
kubectl get pods -l app!=api
kubectl get pods -A --field-selector status.phase=Pending
```

The last one lists what is pending anywhere. You may see the browser cluster's `coredns` pod, which stays pending here.

## Changing things

| Way | When |
|---|---|
| `apply -f` | the normal way: from a file you keep |
| `scale`, `set image`, `label`, `annotate` | small, specific changes |
| `patch` | change one field from a script |
| `edit` | open the live object in an editor. Handy to experiment, but the change is in no file |

```sh run
kubectl label pods -l app=api tier=backend
kubectl get pods -L tier
kubectl annotate deploy api owner=shop-team
kubectl patch deploy api -p '{"spec":{"replicas":3}}'
kubectl rollout status deploy/api --timeout=90s
```

`-L tier` adds a column with that label's value. `patch` sends a small change; the rest of the object stays as it was.

```predict
The `api` pods have the label `tier=backend` that you added by hand. You scale up to 3. Does the new pod have it?
---
No. New pods come from the Deployment's template, which does not contain `tier`. To keep a label on future pods, put it in `spec.template.metadata.labels`.
```

```sh run
kubectl get pods -L tier
```

Update the image and watch the rollout ([[deployments]] covers it):

```sh run
kubectl set image deploy/api app=bootcamp/app:v2
kubectl rollout status deploy/api --timeout=90s
kubectl rollout history deploy/api
```

To edit interactively (`:q` leaves without saving in the editor):

```sh run interactive
kubectl edit deploy api
```

## Reaching a pod: port-forward

`port-forward` opens a tunnel from your machine through the API server to a pod. It is for testing and debugging, not for real traffic. The `&` runs it in the background so you can continue.

```sh run
kubectl port-forward deploy/api 8080:8080 &
sleep 2
wget -qO- localhost:8080
kill %1
```

```output
Hello from api-748fbf5d68-fl78h | version v2 | color green
```

## Events, waiting and piping

```sh run
kubectl events --for deploy/api
kubectl events --types=Warning
kubectl wait --for=condition=Available deploy/api --timeout=60s
```

`wait` blocks until a condition holds, which makes scripts reliable. It is better than `sleep`.

Feeding one command into another with `xargs` (it takes lines of input and puts each into a command; `{}` marks where):

```sh run
kubectl get pods -l app=api -o name | xargs -I{} kubectl get {} -o jsonpath='{.metadata.name}{" "}{.status.podIP}{"\n"}'
```

Generate YAML instead of writing from nothing:

```sh run
kubectl create service clusterip cache --tcp=6379:6379 --dry-run=client -o yaml
```

## Safety habits

Each of these has saved someone's working day.

1. **Check where you are** before changing anything: `kubectl config current-context` and the namespace.
2. **Look first**, with the same selector you will delete with: `get` before `delete`.
3. **Rehearse** with `--dry-run=server`: the server checks the request and does nothing.
4. **Name the namespace** in destructive commands. Never run `delete --all` without `-n`.
5. **Read before you write**: `get -o yaml` to keep a copy.

```mermaid
flowchart TD
  a["Want to delete something"] --> b["Check context and namespace"]
  b --> c["get with the same selector"]
  c --> d["delete with --dry-run=server"]
  d --> e["delete for real"]
```

```predict
`kubectl delete pod -l app=api --dry-run=server`: how many pods are gone afterwards?
---
None. The server reports what it would delete and changes nothing. Even a real delete of pods would not remove the application, because the ReplicaSet would replace them.
```

```sh run
kubectl get pods -l app=api
kubectl delete pod -l app=api --dry-run=server
kubectl get pods -l app=api
```

> [!WARNING]
> `kubectl delete namespace NAME` deletes everything inside it, with no confirmation. `delete -f folder/` deletes everything the files describe.

> [!LAB]
> `kubectl auth can-i <verb> <kind>` does not return in the browser cluster when the answer is no. Use `kubectl auth can-i --list` here.

## A comfortable setup on your own machine

The browser terminal is small on purpose. On your computer you can do much more. Add to your shell's start file (`~/.zshrc` or `~/.bashrc`):

```sh local
alias k=kubectl
export do='--dry-run=client -o yaml'
source <(kubectl completion zsh)
```

Then `k create deploy web --image=nginx $do > web.yaml` writes a skeleton, and Tab completes names. Use `bash` instead of `zsh` in the completion line if that is your shell.

```sh local
kubectl config get-contexts
export KUBECONFIG=~/.kube/dev.yaml:~/.kube/test.yaml
kubectl config view --flatten
```

**krew** is a plugin manager for kubectl. A plugin is any program named `kubectl-something` on your `PATH`. Popular ones:

```sh local
kubectl krew install ctx ns
kubectl ctx
kubectl ns shop
```

`kubectx` and `kubens` do the same as `kubectl ctx` and `kubectl ns`. **k9s** is a full-screen terminal view of a cluster:

```sh local
k9s --readonly
```

In k9s, type `:pods` or `:deploy` to jump, `/` to filter, `l` for logs, `d` to describe. Start in read-only mode on anything important.

> [!TIP]
> Keep a separate kubeconfig file for production and do not export it in your everyday shell. Pass it on each command, so that you cannot change production by accident.

## Tasks

```task id=kc-namespace
title: Make a second namespace and fill it
text: |
  Create a namespace `staging` with a Deployment `api` of two ready pods from `bootcamp/app:v1`. Do not change your default namespace to do it.
test: |
  [ "$(kubectl get deploy api -n staging -o jsonpath='{.status.readyReplicas}')" = "2" ]
hint: |
  Add `-n staging` to the commands.
solution: |
  kubectl create namespace staging
  kubectl create deployment api --image=bootcamp/app:v1 --replicas=2 -n staging
  kubectl rollout status deploy/api -n staging --timeout=90s
```

```task id=kc-label
title: Label a group of pods in one command
text: |
  Give every pod of the `edge` Deployment in `shop` the label `tier=frontend`.
test: |
  [ "$(kubectl get pods -n shop -l app=edge,tier=frontend -o name | wc -l)" -ge 1 ] && [ "$(kubectl get pods -n shop -l app=edge,tier!=frontend -o name | wc -l)" = "0" ]
hint: |
  `kubectl label pods` accepts `-l`.
solution: |
  kubectl label pods -n shop -l app=edge tier=frontend
```

```task id=kc-image
title: Change one field and wait for it
text: |
  Change the `edge` Deployment in `shop` to run `nginx:1.30`, and wait until the rollout is done.
test: |
  [ "$(kubectl get deploy edge -n shop -o jsonpath='{.spec.template.spec.containers[0].image}')" = "nginx:1.30" ] && [ "$(kubectl get deploy edge -n shop -o jsonpath='{.status.updatedReplicas}')" = "1" ] && [ "$(kubectl get deploy edge -n shop -o jsonpath='{.status.readyReplicas}')" = "1" ]
hint: |
  `kubectl set image` needs the container name. Look with `kubectl get deploy edge -n shop -o wide`.
solution: |
  kubectl set image deploy/edge -n shop nginx=nginx:1.30
  kubectl rollout status deploy/edge -n shop --timeout=90s
```

## Review

```task id=kc-review-api
title: An object written to order
skill: api
kind: review
text: |
  In the namespace `shop`, create a ConfigMap named `flags` with the label `app: api` and two entries: `debug` with the value `false` and `retries` with the value `3`.
test: |
  [ "$(kubectl get cm flags -n shop -o jsonpath='{.metadata.labels.app}')" = "api" ] && [ "$(kubectl get cm flags -n shop -o jsonpath='{.data.debug}')" = "false" ] && [ "$(kubectl get cm flags -n shop -o jsonpath='{.data.retries}')" = "3" ]
hint: |
  Values in `data` must be strings. `kubectl create configmap --from-literal` and `kubectl label` are one route; a YAML file is the other.
solution: |
  kubectl create configmap flags -n shop --from-literal=debug=false --from-literal=retries=3
  kubectl label configmap flags -n shop app=api
```

## What to remember

- A kubeconfig holds clusters, users and contexts; check the current context and namespace before changing anything.
- Read with `get`, `describe`, `logs`, `events`, `explain` before writing.
- Filter with `-l` and `--field-selector`; shape with `-o`, `jsonpath`, `custom-columns`, `--sort-by`.
- New pods come from the template: labels added by hand are lost on replacement.
- Rehearse destructive commands with `--dry-run=server` and name the namespace.
- `port-forward` is for testing, not for serving users.
- On your machine, use completion, context switching tools and k9s.

## Go deeper

- [kubectl Quick Reference](https://kubernetes.io/docs/reference/kubectl/quick-reference/): the official list of everyday commands: completion, contexts, patching, output formats and verbosity levels.
- [JSONPath Support](https://kubernetes.io/docs/reference/kubectl/jsonpath/): the reference for `-o jsonpath`, with ranges, filters and examples of each function.
- [Configure Access to Multiple Clusters](https://kubernetes.io/docs/tasks/access-application-cluster/configure-access-multiple-clusters/): an official walk-through of clusters, users and contexts across several kubeconfig files and `KUBECONFIG`.
- [kubectx and kubens](https://github.com/ahmetb/kubectx): Ahmet Alp Balkan's small tools for switching context and namespace quickly.
- [K9s](https://k9scli.io/): a terminal interface for looking around a cluster. Learn it after the commands, so that you know what it does for you.
- [Krew](https://krew.sigs.k8s.io/docs/): the plugin manager for kubectl, a Kubernetes SIG project. Plugins run with your permissions, so check who wrote one before you install it.
- [Killercoda: CKA practice](https://killercoda.com/cka): free tasks on real clusters, checked automatically (sign-in needed), in the style of the administrator exam. Good for building speed.
