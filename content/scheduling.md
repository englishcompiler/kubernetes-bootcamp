---
summary: Control which node each pod lands on, read why a pod is Pending, and take a node out of service without an outage.
time: 60 min
skills: scheduling
---

Every new pod needs a node. The **scheduler** picks one. Most of the time you never notice it, until a pod sits in `Pending`, all your copies land on one machine, or you cannot empty a node for an upgrade.

After this chapter you can steer pods towards or away from nodes, read the scheduler's error messages, and drain a node safely.

## The model: filter, then score

The scheduler is a program in the control plane (see [[architecture]]). It watches for pods that have no node yet. For each one it does two steps:

1. **Filter.** Throw away every node that cannot run the pod. Not enough room, wrong labels, a taint the pod does not tolerate, and so on.
2. **Score.** Rank the nodes that are left, and pick the best one.

Then it writes the node name into the pod. That is all it does. The **kubelet** (the agent on each node) notices the pod and starts its containers.

In the diagram, look at where a pod can stop: if the filter leaves no node, the pod waits.

```mermaid
flowchart TD
  new["New pod without a node"] --> filter["Filter: which nodes can run it?"]
  filter -->|none left| pending["Pending<br/>FailedScheduling event"]
  filter -->|some left| score["Score the remaining nodes"]
  score --> bind["Bind: write nodeName into the pod"]
  bind --> kubelet["kubelet starts the containers"]
  pending -->|something changes| filter
```

The scheduler retries a Pending pod when something changes: a node is added, a pod leaves, a label is edited.

> [!WHY]
> The scheduler decides **once**. It never moves a running pod because a better node appeared. If nodes become unbalanced, they stay unbalanced until pods are recreated.

### Requests are what the scheduler counts

A container's **request** is the amount of CPU and memory reserved for it (see [[resources]]). The scheduler adds up the requests of all pods on a node. A pod fits only if its request fits in what is left.

It does not look at what pods really use. A node can be 90% idle and still be "full", because the pods on it asked for a lot. A node can also be packed with pods that have no requests, and then run out of memory under load.

The main filters are:

| Filter | The question |
|---|---|
| Resources | Is there room for the pod's requests? |
| Pod count | Is the node below its maximum number of pods? |
| Node selector and affinity | Does the node have the labels the pod demands? |
| Taints | Does the pod tolerate the node's taints? |
| Pod affinity and spread | Would placing it here break a placement rule? |
| Volumes | Can this node attach the pod's disks? |
| Cordon | Is the node open for new pods? |

## Look at your nodes

This chapter uses three nodes. Start with an empty cluster.

```setup
title: Start with a clean cluster of three nodes
text: This deletes everything in the browser cluster and gives you three nodes, tab-1, tab-2 and tab-3.
reset: true
nodes: 3
```

```sh run
kubectl get nodes
kubectl get node tab-1 --show-labels
kubectl describe node tab-1
```

In the `describe` output, find these parts:

- **Labels**: key and value pairs on the node. Kubernetes adds some itself, such as `kubernetes.io/hostname`.
- **Taints**: marks that push pods away. More on them below.
- **Allocatable**: what pods may use on this node, including `pods: 8`.
- **Allocated resources**: the sum of the requests of the pods already there.

> [!LAB]
> Every node here has the taint `tabernetes.dev/tab=browser:PreferNoSchedule`. It is a soft taint that all three share, so it changes nothing in these exercises. Each node holds at most 8 pods.

## Choosing nodes by label

Some pods need particular nodes: ones with fast disks, a GPU, or a certain CPU type. You mark the nodes with **labels** and tell the pod which labels it needs.

The simplest way is `nodeSelector`: the pod only runs on nodes that have **all** the listed labels. Label one node first.

```sh run
kubectl label node tab-2 disk=ssd
```

```yaml file=pinned.yaml apply
apiVersion: v1
kind: Pod
metadata:
  name: pinned
spec:
  nodeSelector:
    disk: ssd
  containers:
  - name: app
    image: bootcamp/app:v1
    resources:
      limits: {memory: 48Mi}
```

```sh run
kubectl wait --for=condition=Ready pod/pinned --timeout=60s
kubectl get pod pinned -o wide
```

```output
NAME     READY   STATUS    RESTARTS   AGE   IP           NODE    NOMINATED NODE   READINESS GATES
pinned   1/1     Running   0          0s    10.244.2.2   tab-2   <none>           <none>
```

Your IP and age will differ. The `NODE` column shows `tab-2`.

### Node affinity: the same idea with more choice

`nodeAffinity` can do what `nodeSelector` does, and two things more. It has operators (`In`, `NotIn`, `Exists`, `DoesNotExist`, `Gt`, `Lt`), and it has two strengths:

| Field | Strength | If no node matches |
|---|---|---|
| `requiredDuringSchedulingIgnoredDuringExecution` | a hard rule (filter) | the pod stays Pending |
| `preferredDuringSchedulingIgnoredDuringExecution` | a wish (score), with a weight from 1 to 100 | the pod runs somewhere else |

The second half of each long name, `IgnoredDuringExecution`, means: if a node's label changes later, running pods are not moved.

```yaml
affinity:
  nodeAffinity:
    requiredDuringSchedulingIgnoredDuringExecution:
      nodeSelectorTerms:
      - matchExpressions:
        - {key: kubernetes.io/arch, operator: In, values: [arm64]}
    preferredDuringSchedulingIgnoredDuringExecution:
    - weight: 80
      preference:
        matchExpressions:
        - {key: disk, operator: In, values: [ssd]}
```

This reads: "must be an arm64 node; would like an SSD".

### nodeName: skipping the scheduler

A pod can name its node directly with `spec.nodeName`. Then the scheduler is not involved at all, so none of its checks run either. If the node does not exist or cannot take the pod, the pod just fails or hangs. You will rarely need it.

### Reading a Pending pod

What if nothing matches? Ask for a disk type that no node has.

```predict
A pod asks for `disk: nvme` and no node has that label. What status does it get, and does anything report why?
---
It stays `Pending` forever. The scheduler records an event on the pod with the reason for every node.
```

```sh run
kubectl run nope --image=nginx:1.31 --overrides='{"spec":{"nodeSelector":{"disk":"nvme"}}}'
sleep 3
kubectl get pod nope
kubectl describe pod nope
```

The last lines of `describe` are the important ones:

```output
Events:
  Type     Reason            Age   From               Message
  ----     ------            ----  ----               -------
  Warning  FailedScheduling  3s    default-scheduler  0/3 nodes are available: 3 node(s) didn't match Pod's node affinity/selector. preemption: 0/3 nodes are available: 3 Preemption is not helpful for scheduling.
```

Read it like this. `0/3 nodes are available` is the result of the filter. Then comes a count for each reason: here all 3 nodes failed the selector. The part after `preemption:` says whether removing other pods could help. Here it could not.

| Message part | Meaning |
|---|---|
| `Insufficient cpu` / `Insufficient memory` | requests are larger than the free room |
| `Too many pods` | the node reached its pod limit |
| `didn't match Pod's node affinity/selector` | labels do not match |
| `had untolerated taint` | a taint the pod does not tolerate |
| `didn't match pod topology spread constraints` | placing it would make the spread too uneven |
| `didn't match pod anti-affinity rules` | a pod it must avoid is already there |
| `were unschedulable` | the node is cordoned |
| `had volume node affinity conflict` | the pod's disk lives somewhere this node cannot reach |

The **Visualize** tab shows the same thing: the pod appears outside the nodes, with the scheduler's event.

```sh run
kubectl delete pod nope pinned
```

```task id=sched-pin
title: Run a pod on a node you labelled
text: |
  Label the node `tab-3` with `disk=nvme`. Then run a pod named `fast` (image `nginx:1.31`) that can only run on nodes with that label.
test: |
  [ "$(kubectl get pod fast -o jsonpath='{.spec.nodeSelector.disk}{" "}{.spec.nodeName}{" "}{.status.phase}')" = "nvme tab-3 Running" ]
hint: |
  `kubectl label node`, then `kubectl run` with `--overrides` as in the `nope` example, or write a YAML file with `nodeSelector`.
solution: |
  kubectl label node tab-3 disk=nvme
  kubectl run fast --image=nginx:1.31 --overrides='{"spec":{"nodeSelector":{"disk":"nvme"}}}'
  kubectl wait --for=condition=Ready pod/fast --timeout=60s
```

## Taints and tolerations: keeping pods away

Labels let a pod choose nodes. A **taint** lets a node refuse pods. A **toleration** is a pod's permission to ignore a taint.

A taint has the form `key=value:effect`. There are three effects:

| Effect | New pods without a toleration | Running pods without a toleration |
|---|---|---|
| `NoSchedule` | not scheduled here | left alone |
| `PreferNoSchedule` | avoided if possible | left alone |
| `NoExecute` | not scheduled here | evicted |

In the diagram, notice that the toleration opens the door and does not pull the pod through it.

```mermaid
flowchart LR
  plain["Pod without toleration"] -.->|refused| tainted["Node tab-1<br/>taint dedicated=batch"]
  tol["Pod with toleration"] -->|allowed| tainted
  tol -->|also allowed| other["Node tab-2<br/>no taint"]
  plain --> other
```

> [!TRAP]
> A toleration does not **attract** a pod. To reserve a node for one kind of work you need both: a taint (keeps others out) and a label with a `nodeSelector` (brings your pods in).

Kubernetes uses taints itself. Control-plane nodes carry one so your apps stay off them. A node that stops answering gets a `NoExecute` taint, and every pod has a default toleration for it of 300 seconds. That is why pods on a dead node are replaced after about five minutes, not at once.

### Watch pods avoid a tainted node

```sh run
kubectl taint nodes tab-1 dedicated=batch:NoSchedule
```

```predict
You create a Deployment with 3 replicas. Where do the pods go?
---
Only to `tab-2` and `tab-3`. The filter removes `tab-1` for every one of them.
```

```sh run
kubectl create deployment plain --image=bootcamp/app:v1 --replicas=3
kubectl rollout status deploy/plain --timeout=90s
kubectl get pods -l app=plain -o wide
```

Now give a pod permission. The toleration must match the taint's key, value and effect. This pod also uses a `nodeSelector`, so that it really goes to `tab-1`.

```yaml file=tolerant.yaml apply
apiVersion: v1
kind: Pod
metadata:
  name: tolerant
spec:
  tolerations:
  - key: dedicated
    operator: Equal
    value: batch
    effect: NoSchedule
  nodeSelector:
    kubernetes.io/hostname: tab-1
  containers:
  - name: app
    image: bootcamp/app:v1
    resources:
      limits: {memory: 48Mi}
```

```sh run
kubectl wait --for=condition=Ready pod/tolerant --timeout=60s
kubectl get pod tolerant -o wide
```

### NoExecute throws running pods out

`NoSchedule` only affects new pods. `NoExecute` also removes pods that are already running.

```sh run
kubectl taint nodes tab-1 maintenance=now:NoExecute
sleep 3
kubectl get pods -o wide
kubectl get events --field-selector involvedObject.name=tolerant
```

The pod `tolerant` is gone. It tolerated `dedicated`, but not `maintenance`, and a pod must tolerate **every** taint that matters. The events show `TaintManagerEviction`. A bare pod like this one is not recreated. A pod from a Deployment would be.

Remove both taints. A minus sign at the end removes a taint.

```sh run
kubectl taint nodes tab-1 dedicated- maintenance-
kubectl delete deployment plain
```

```task id=sched-taint
title: Tolerate a taint
text: |
  Taint `tab-1` with `team=data:NoSchedule`. Then run a pod named `etl` (image `bootcamp/app:v1`) that tolerates this taint and runs on `tab-1`.
test: |
  [ "$(kubectl get pod etl -o jsonpath='{.spec.nodeName}{" "}{.status.phase}')" = "tab-1 Running" ] && kubectl get pod etl -o jsonpath='{.spec.tolerations[*].key}' | grep -qw team
hint: |
  The pod needs two things: a toleration for key `team`, and a `nodeSelector` on `kubernetes.io/hostname`.
solution: |
  kubectl taint nodes tab-1 team=data:NoSchedule
  kubectl run etl --image=bootcamp/app:v1 --overrides='{"spec":{"nodeSelector":{"kubernetes.io/hostname":"tab-1"},"tolerations":[{"key":"team","operator":"Equal","value":"data","effect":"NoSchedule"}]}}'
  kubectl wait --for=condition=Ready pod/etl --timeout=60s
```

Remove the taint again before you continue, so it does not disturb the next exercises.

```sh run
kubectl taint nodes tab-1 team- || true
kubectl delete pod etl fast --ignore-not-found
```

## Placing pods relative to each other

So far the rules looked at node labels. Some rules look at **other pods**.

- **Pod affinity**: "put me close to pods with these labels". For example, an API next to its cache.
- **Pod anti-affinity**: "keep me away from pods with these labels". For example, never two database copies on one node.

Both need a `topologyKey`: the node label that defines what "close" means. With `kubernetes.io/hostname`, close means the same node. With `topology.kubernetes.io/zone`, it means the same **zone** (in a cloud, a zone is a separate data centre in one region). Like node affinity, both come in required and preferred forms.

A required anti-affinity has a strict limit: with one copy per node at most, four replicas cannot fit on three nodes. The fourth stays Pending.

### Topology spread constraints

Anti-affinity can only say "not together". **Topology spread constraints** say "keep the copies even", which is usually what you want.

| Field | Meaning |
|---|---|
| `topologyKey` | what counts as one group: a node, a zone |
| `maxSkew` | the largest allowed difference between the fullest and the emptiest group |
| `whenUnsatisfiable` | `DoNotSchedule` (hard) or `ScheduleAnyway` (soft) |
| `labelSelector` | which pods to count |
| `nodeTaintsPolicy` | `Honor` leaves tainted nodes out of the count; the default, `Ignore`, counts them |

Six replicas with `maxSkew: 1` over three nodes become 2, 2 and 2:

```mermaid
flowchart TD
  dep["Deployment web, 6 replicas<br/>maxSkew 1 by hostname"] --> n1["tab-1: 2 pods"]
  dep --> n2["tab-2: 2 pods"]
  dep --> n3["tab-3: 2 pods"]
```

```yaml file=web.yaml apply
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
spec:
  replicas: 6
  selector:
    matchLabels: {app: web}
  template:
    metadata:
      labels: {app: web}
    spec:
      topologySpreadConstraints:
      - maxSkew: 1
        topologyKey: kubernetes.io/hostname
        whenUnsatisfiable: DoNotSchedule
        nodeTaintsPolicy: Honor
        labelSelector:
          matchLabels: {app: web}
      containers:
      - name: app
        image: bootcamp/app:v1
        resources:
          limits: {memory: 48Mi}
```

```sh run
kubectl rollout status deploy/web --timeout=90s
kubectl get pods -l app=web -o wide
```

Count the pods per node in the `NODE` column: two each. The **Visualize** tab draws the same picture, with the pods inside their nodes.

```task id=sched-spread
title: One copy on every node
text: |
  Create a Deployment named `api` (image `bootcamp/app:v1`) with 3 replicas, and add a rule so that the scheduler puts exactly one on each node.
test: |
  [ "$(kubectl get deploy api -o jsonpath='{.status.readyReplicas}')" = "3" ] && [ "$(kubectl get pods -l app=api -o jsonpath='{range .items[*]}{.spec.nodeName}{"\n"}{end}' | sort -u | wc -l)" -eq 3 ] && kubectl get deploy api -o jsonpath='{.spec.template.spec.topologySpreadConstraints}{.spec.template.spec.affinity}' | grep -q kubernetes.io/hostname
hint: |
  Either a `topologySpreadConstraints` entry with `maxSkew: 1`, or a required `podAntiAffinity`, both with `topologyKey: kubernetes.io/hostname`.
solution: |
  kubectl create deployment api --image=bootcamp/app:v1 --replicas=3
  kubectl patch deploy api -p '{"spec":{"template":{"spec":{"topologySpreadConstraints":[{"maxSkew":1,"topologyKey":"kubernetes.io/hostname","whenUnsatisfiable":"DoNotSchedule","labelSelector":{"matchLabels":{"app":"api"}}}]}}}}'
  kubectl rollout status deploy/api --timeout=90s
```

## A full node, and priority

Now see what happens when there is no room. Delete the Deployments, then close two nodes for new pods with `cordon`, so only `tab-1` is left.

```sh run
kubectl delete deployment web
kubectl delete deployment api --ignore-not-found
kubectl wait --for=delete pod -l app=web --timeout=60s
kubectl wait --for=delete pod -l app=api --timeout=60s
kubectl cordon tab-2 tab-3
```

```predict
A node takes 8 pods. You ask for 10 copies and only one node is open. What happens to the other two?
---
8 run. 2 stay `Pending` with `Too many pods`. The Deployment keeps wanting 10 and waits.
```

```sh run
kubectl create deployment many --image=bootcamp/app:v1 --replicas=10
sleep 10
kubectl get deployment many
kubectl get pods -l app=many --field-selector=status.phase=Pending
kubectl get events --field-selector reason=FailedScheduling
```

```output
0/3 nodes are available: 1 Too many pods, 2 node(s) were unschedulable. preemption: 0/3 nodes are available: ...
```

This is a real limit on real clusters too. Each node has a maximum number of pods, often 110, and much lower on some small cloud machines.

### PriorityClass and preemption

Not all pods matter equally. A **PriorityClass** is a named number. A pod points to it with `priorityClassName`.

Priority does two things. Higher priority pods are scheduled first. And if a high priority pod fits nowhere, the scheduler may **preempt**: remove lower priority pods to make room.

```sh run
kubectl create priorityclass high --value=1000
kubectl run vip --image=bootcamp/app:v1 --overrides='{"spec":{"priorityClassName":"high"}}'
kubectl wait --for=condition=Ready pod/vip --timeout=60s
kubectl get pods -o wide
kubectl get events --field-selector reason=Preempted
```

`vip` runs on the full node. One of the `many` pods was removed, and its Deployment made a replacement that is now Pending.

Use this with care. If everyone's pods are "high", nobody is. Two common uses are: a top class for things the cluster cannot live without, and a very low class for empty placeholder pods that hold spare room until real work arrives (see [[autoscaling]]).

```sh run
kubectl delete deployment many
kubectl delete pod vip
kubectl uncordon tab-2 tab-3
```

## Taking a node away

Nodes need upgrades, reboots and replacement. You want to empty a node without an outage.

| Command | What it does |
|---|---|
| `kubectl cordon NODE` | no new pods here; running pods stay |
| `kubectl drain NODE` | cordon, then ask every pod on the node to leave |
| `kubectl uncordon NODE` | open the node again |

`drain` does not delete pods. It asks the API to **evict** them. An eviction is a polite delete that the API may refuse.

### PodDisruptionBudget

A **PodDisruptionBudget** (PDB) says how many pods of a group may be down because of **voluntary** disruption: a drain, a node upgrade, or an autoscaler removing a node. It cannot help against a crash or a dead machine.

You give one of two fields:

| Field | Says | With 6 replicas |
|---|---|---|
| `minAvailable: 5` | at least 5 must stay healthy | 1 may be evicted at a time |
| `maxUnavailable: 1` | at most 1 may be missing | 1 may be evicted at a time |

`maxUnavailable` is usually the safer choice, because it keeps working when you change the number of replicas.

The diagram shows what happens to each eviction request.

```mermaid
sequenceDiagram
  participant D as kubectl drain
  participant A as API server
  participant R as ReplicaSet
  D->>A: evict pod 1
  A->>A: budget allows 1: yes
  A-->>D: evicted
  R->>A: create a replacement
  D->>A: evict pod 2
  A-->>D: refused until the replacement is Ready
  D->>A: retry every 5 seconds
```

### A budget that blocks every drain

```sh run
kubectl apply -f web.yaml
kubectl rollout status deploy/web --timeout=90s
kubectl create poddisruptionbudget web --selector=app=web --min-available=6
kubectl get poddisruptionbudget
```

```output
NAME   MIN AVAILABLE   MAX UNAVAILABLE   ALLOWED DISRUPTIONS   AGE
web    6               N/A               0                     0s
```

`ALLOWED DISRUPTIONS` is 0: six are required and six exist.

```predict
You drain tab-3 now. What happens?
---
The node is cordoned, but every eviction is refused. `drain` retries until its timeout. Without `--timeout` it would retry forever.
```

```sh run fails
kubectl drain tab-3 --ignore-daemonsets --delete-emptydir-data --timeout=20s
```

```output
node/tab-3 cordoned
evicting pod default/web-f789fcf4d-j6685
error when evicting pods/"web-f789fcf4d-j6685" -n "default" (will retry after 5s): Cannot evict pod as it would violate the pod's disruption budget.
...
error: unable to drain node "tab-3" due to error: ... global timeout reached: 20s
```

The node is left cordoned. It looks healthy but takes no new pods, so do not forget it.

```sh run
kubectl get nodes
kubectl uncordon tab-3
```

The flags: `--ignore-daemonsets` is needed because DaemonSet pods would come straight back. `--delete-emptydir-data` accepts that `emptyDir` contents are lost. `drain` also refuses to remove a bare pod that no controller would recreate, unless you add `--force`.

> [!TRAP]
> `minAvailable` equal to the number of replicas, including `minAvailable: 1` with a single replica, blocks every drain. Check `ALLOWED DISRUPTIONS` with `kubectl get pdb -A` before maintenance. Do not reach for `--disable-eviction`: it skips the protection somebody set on purpose.

A drain can also hang when the replacement pod cannot start: no room, or a disk tied to the old node. Or a strict spread rule forbids every remaining node. That last one is why `web.yaml` sets `nodeTaintsPolicy: Honor`. A cordoned node gets a taint, and with `Honor` it no longer counts as an empty group.

```task id=sched-drain
title: Fix the budget and drain the node
text: |
  Change the budget `web` so that one pod may be unavailable at a time. Then drain `tab-3` successfully. Leave the node cordoned.
test: |
  [ "$(kubectl get pdb web -o jsonpath='{.spec.maxUnavailable}')" = "1" ] && [ "$(kubectl get node tab-3 -o jsonpath='{.spec.unschedulable}')" = "true" ] && [ -z "$(kubectl get pods -l app=web --field-selector spec.nodeName=tab-3 -o name)" ] && [ "$(kubectl get deploy web -o jsonpath='{.status.readyReplicas}')" = "6" ]
hint: |
  A budget cannot have both fields. Delete the old one and create a new one with `--max-unavailable=1`. Then run `drain` again with a longer timeout.
solution: |
  kubectl delete poddisruptionbudget web
  kubectl create poddisruptionbudget web --selector=app=web --max-unavailable=1
  kubectl drain tab-3 --ignore-daemonsets --delete-emptydir-data --timeout=90s
  kubectl rollout status deploy/web --timeout=90s
```

Watch it in the **Visualize** tab: pods leave `tab-3` one at a time, and the ReplicaSet makes each replacement on another node. When the machine is "repaired", open it again.

```sh run
kubectl uncordon tab-3
kubectl get pods -l app=web -o wide
```

Notice that nothing moves back. `tab-3` stays empty until new pods are created. `kubectl rollout restart deploy/web` would spread them again.

## Why spread across nodes and zones

Three replicas on one node are one failure away from zero. A node can crash, and a zone can lose power or network. Spreading is what turns "several copies" into real availability.

A sensible default for a service that must stay up:

- at least 2 replicas, better 3;
- a soft spread over zones, and a soft spread over nodes;
- a PDB with `maxUnavailable: 1`;
- requests set on every container, so the scheduler's picture is true.

Soft rules (`ScheduleAnyway`) keep you running when the ideal is impossible. Use hard rules only when running a second copy in the wrong place is worse than not running it.

```mermaid
flowchart TD
  svc["3 replicas of api"] --> z1["zone a: node with 1 pod"]
  svc --> z2["zone b: node with 1 pod"]
  svc --> z3["zone c: node with 1 pod"]
  z1 -.->|zone a fails| rest["2 of 3 keep serving"]
```

## In production

> [!LOCAL]
> Cloud providers label every node with `topology.kubernetes.io/zone` and an instance type. Node upgrades are a loop of cordon, drain, replace. Managed node groups and autoscalers do this for you and respect PDBs.

To try several nodes on your own machine, create a `kind` cluster:

```yaml file=kind-3.yaml local
kind: Cluster
apiVersion: kind.x-k8s.io/v1alpha4
nodes:
- role: control-plane
- role: worker
- role: worker
- role: worker
```

```sh local
kind create cluster --name sched --config kind-3.yaml
kubectl get nodes --show-labels
kind delete cluster --name sched
```

## Review

```task id=sched-review-batch
title: A batch job with parallel workers
skill: batch
kind: review
text: |
  Create a Job named `report` that runs the image `bootcamp/app:v1` with the argument `job`. It must finish successfully 3 times, running 2 pods at once.
test: |
  [ "$(kubectl get job report -o jsonpath='{.spec.completions} {.spec.parallelism} {.status.succeeded}')" = "3 2 3" ]
hint: |
  A Job has `spec.completions` and `spec.parallelism`. Start from `kubectl create job ... --dry-run=client -o yaml`, or patch before the pods finish.
solution: |
  printf 'apiVersion: batch/v1\nkind: Job\nmetadata: {name: report}\nspec:\n  completions: 3\n  parallelism: 2\n  template:\n    spec:\n      restartPolicy: Never\n      containers:\n      - name: report\n        image: bootcamp/app:v1\n        args: [job]\n        resources: {limits: {memory: 48Mi}}\n' > report.yaml
  kubectl apply -f report.yaml
  kubectl wait --for=condition=Complete job/report --timeout=90s
```

## What to remember

- The scheduler filters nodes, scores the rest, and decides once. It never rebalances running pods.
- It counts **requests**, not real usage.
- For a Pending pod, read the `FailedScheduling` event: it counts the reasons per node.
- `nodeSelector` and node affinity attract pods to nodes. Taints repel them. A toleration permits and does not attract.
- Use topology spread constraints to keep replicas even across nodes and zones.
- `cordon` closes a node, `drain` empties it through evictions, `uncordon` opens it again.
- A PDB limits voluntary disruption only. If it allows zero disruptions, a drain never finishes.

## Go deeper

- [Assigning Pods to Nodes](https://kubernetes.io/docs/concepts/scheduling-eviction/assign-pod-node/): the Kubernetes documentation. Read "Inter-pod affinity and anti-affinity" for the YAML that this chapter only describes, and "Operators" for the full list.
- [Pod Topology Spread Constraints](https://kubernetes.io/docs/concepts/scheduling-eviction/topology-spread-constraints/): the Kubernetes documentation. The examples with two constraints and with conflicting constraints show why a pod can stay Pending under a spread rule; also read "Known limitations".
- [Specifying a Disruption Budget for your Application](https://kubernetes.io/docs/tasks/run-application/configure-pdb/): the Kubernetes documentation. It adds how percentages are rounded and the "Unhealthy Pod Eviction Policy", which matters when broken pods block a drain.
- [Choosing a worker node size](https://learnkube.com/kubernetes-node-size): LearnKube (formerly Learnk8s). How much of a node is reserved and not available to pods, and how node size affects resilience and scaling.
- [Descheduler](https://github.com/kubernetes-sigs/descheduler): a Kubernetes SIG project for the gap this chapter points out: the scheduler never rebalances. The README explains the strategies that evict badly placed pods so that they are scheduled again.
- [Kubernetes playground](https://killercoda.com/playgrounds/scenario/kubernetes): Killercoda, a kubeadm cluster in the browser (needs an account). Use it to repeat the taint and drain steps on a cluster with a real control-plane node.
- [Certified Kubernetes Administrator (CKA) course](https://kodekloud.com/courses/cka-certification-course-certified-kubernetes-administrator/): KodeKloud (paid), with practice labs. The "Scheduling" and "Cluster Maintenance" sections drill this chapter's skills for the exam.
