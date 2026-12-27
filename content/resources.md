---
summary: Set CPU and memory requests and limits, predict what gets killed or left pending, and share a cluster with quotas.
time: 60 min
skills: resources
---

A cluster is a pile of CPU and memory that many programs share. Unless you say what each needs, one greedy program can starve the rest, and the scheduler has to guess where pods fit. This chapter shows how you state those needs and what happens when a program exceeds them.

## Requests and limits

Each container can declare two numbers for CPU and for memory:

- **Request**: the amount it is guaranteed. The **scheduler** (the part that picks a node for each pod) only places a pod on a node with that much not yet promised to others.
- **Limit**: the most it may use. The **kernel** on the node enforces this while the program runs.

Follow a pod from the wish to the running program.

```mermaid
flowchart TD
  spec["Pod: request 64Mi, limit 128Mi"] --> sch["Scheduler:<br/>is 64Mi still unpromised on a node?"]
  sch -->|yes| run["Runs on that node"]
  sch -->|no| pend["Pending"]
  run --> use["Program uses memory"]
  use -->|"up to 128Mi"| ok["Fine"]
  use -->|"more than 128Mi"| kill["Killed"]
```

The scheduler looks at **requests**, never at what programs really use right now. A node can be 90 percent idle and still refuse a pod, because the requests of the pods on it add up to everything.

```yaml
resources:
  requests:
    cpu: 100m        # a tenth of one CPU core
    memory: 64Mi     # 64 mebibytes
  limits:
    memory: 128Mi
```

### Units

- **CPU**: `1` is one core. `1000m` (millicores) is the same. `100m` is a tenth.
- **Memory**: `Mi` is 1024 × 1024 bytes, `Gi` is 1024 Mi. `M` and `G` are slightly smaller decimal units.

> [!TRAP]
> `memory: 128m` means 0.128 bytes, because `m` means "thousandth". You meant `128Mi`.

If you set a limit but no request, the request becomes equal to the limit.

## CPU and memory fail differently

CPU can be shared out in time. Memory cannot be taken back.

| | Over the CPU limit | Over the memory limit |
|---|---|---|
| What happens | **throttled**: the container is paused for part of each 100 ms window | **killed** by the kernel (OOM, "out of memory") |
| You see | slow answers, nothing in the logs | a restart, exit code 137 |
| Recovery | runs slowly and carries on | the program starts again from nothing |

CPU throttling is hard to notice. A container limited to `200m` may use 20 ms of CPU in every 100 ms window and then waits. Average usage looks modest, while some requests take far longer than usual.

> [!LAB]
> The browser cluster stores CPU requests and limits and uses them for scheduling and quotas, but it does not throttle. You learn throttling from the model here; memory limits are real.

## A program that takes too much memory

```setup
title: Start with a clean cluster
text: This deletes everything in the browser cluster, so the commands below behave as shown.
reset: true
```

```yaml file=hog.yaml apply
apiVersion: v1
kind: Pod
metadata:
  name: hog
spec:
  containers:
  - name: app
    image: bootcamp/app:v1
    resources:
      requests: {cpu: 50m, memory: 64Mi}
      limits: {memory: 64Mi}
```

The app has a switch, `/admin/hog`, that makes it hold on to memory.

```predict
The limit is 64Mi. You ask the app to hold 20 MiB, then 200 MiB. What happens each time, and what does the pod look like afterwards?
---
20 MiB fits. 200 MiB does not: the kernel kills the program. The kubelet restarts the container, so `RESTARTS` goes up and the last state shows exit code 137.
```

```sh run
kubectl wait --for=condition=Ready pod/hog --timeout=90s
IP=$(kubectl get pod hog -o jsonpath='{.status.podIP}'); wget -qO- "http://$IP:8080/admin/hog?mb=20"
kubectl get pod hog
wget -qO- "http://$IP:8080/admin/hog?mb=200" || echo "the connection broke: the program was killed"
sleep 5
kubectl get pod hog
kubectl describe pod hog
```

```output
holding 20 MiB now
NAME   READY   STATUS    RESTARTS   AGE
hog    1/1     Running   0          1s
wget: ...: EOF
the connection broke: the program was killed
NAME   READY   STATUS             RESTARTS     AGE
hog    0/1     CrashLoopBackOff   1 (5s ago)   6s
...
    Last State:     Terminated
      Reason:       Error
      Exit Code:    137
    Restart Count:  1
```

Exit code **137** is 128 + 9: the program was forced to stop. On a real cluster the reason reads `OOMKilled`. In the browser cluster it reads `Error`, so look at the exit code.

The kill can also happen for a reason you did not set: when a whole **node** runs low on memory, the kubelet removes pods to protect itself. That is called **eviction**, and it looks different: the pod's status is `Evicted`.

## Eviction, briefly

The kubelet watches the node's free memory and disk. When either drops below a threshold, it evicts pods until the node is healthy again, and marks the node with a condition such as `MemoryPressure`. A Deployment then makes replacement pods, often on another node. This is why a pod with no requests is risky: it was placed without reserving anything, so it is the first to go when the node is squeezed. Disk can cause eviction too: logs and `emptyDir` files count against a pod's local storage.

## Quality of service

Kubernetes sorts every pod into one of three **QoS classes** (quality of service) from its requests and limits. You do not set the class. It decides who is sacrificed first when a node runs short.

| Class | Rule | Under memory pressure |
|---|---|---|
| `Guaranteed` | every container has CPU and memory limits, and requests equal to them | evicted last |
| `Burstable` | at least one request or limit, but not Guaranteed | in the middle |
| `BestEffort` | no requests and no limits at all | evicted first |

```mermaid
flowchart LR
  pressure["Node short of memory"] --> be["1. BestEffort"]
  be --> bu["2. Burstable using<br/>more than requested"]
  bu --> gu["3. Guaranteed<br/>and the rest"]
```

More precisely, the kubelet looks first at pods that use more memory than they requested, then at pod priority (see [[scheduling]]).

```predict
`hog` has a memory limit, a memory request and a CPU request, but no CPU limit. Which class is it?
---
`Burstable`. Guaranteed needs a limit for both CPU and memory.
```

```sh run
kubectl run solid --image=busybox:1.37 --overrides='{"spec":{"containers":[{"name":"solid","image":"busybox:1.37","command":["sleep","3600"],"resources":{"requests":{"cpu":"100m","memory":"48Mi"},"limits":{"cpu":"100m","memory":"48Mi"}}}]}}'
kubectl run loose --image=busybox:1.37 -- sleep 3600
kubectl get pods -o custom-columns=NAME:.metadata.name,QOS:.status.qosClass
kubectl get pod solid -o jsonpath='{.status.qosClass}{"\n"}'
```

```output
NAME    QOS
hog     Burstable
loose   BestEffort
solid   Guaranteed
Guaranteed
```

```sh run
kubectl delete pod hog solid loose
```

```task id=res-guaranteed
title: Make a Guaranteed pod
text: |
  Create a pod named `steady` from `nginx:1.31` whose QoS class is `Guaranteed`, with a memory limit of 48Mi.
test: |
  [ "$(kubectl get pod steady -o jsonpath='{.status.qosClass}')" = "Guaranteed" ] && [ "$(kubectl get pod steady -o jsonpath='{.spec.containers[0].resources.limits.memory}')" = "48Mi" ]
hint: |
  Both CPU and memory need limits. If you give only limits, the requests copy them.
solution: |
  kubectl run steady --image=nginx:1.31 --overrides='{"spec":{"containers":[{"name":"steady","image":"nginx:1.31","resources":{"limits":{"cpu":"100m","memory":"48Mi"}}}]}}'
  kubectl wait --for=condition=Ready pod/steady --timeout=90s
```

## How full is a node?

A node does not offer all of its hardware to pods. Some is kept for the operating system and the kubelet. What is left is **allocatable**. A node also has a maximum number of pods.

```sh run
kubectl delete pod steady --ignore-not-found
kubectl describe node tab-1
```

```output
Allocatable:
  cpu:     10
  memory:  16Gi
  pods:    8
...
Allocated resources:
  Resource   Requests    Limits
  cpu        0 (0%)      0 (0%)
  memory     0 (0%)      0 (0%)
```

The CPU and memory figures depend on your computer. The pod limit of 8 is how the browser cluster is set up; real nodes usually allow 30 to 110 or more. `Allocated resources` adds up the requests and limits of the pods on the node. Limits may add up to more than the node has. That is **overcommit**.

A pod that fits nowhere stays `Pending`.

```predict
A pod requests 500 CPU cores. What does the scheduler do?
---
It tries every node, finds none with enough unpromised CPU, and leaves the pod Pending. The event says why.
```

```yaml file=huge.yaml apply
apiVersion: v1
kind: Pod
metadata:
  name: huge
spec:
  containers:
  - name: c
    image: busybox:1.37
    command: ["sleep", "3600"]
    resources:
      requests: {cpu: "500"}
      limits: {memory: 48Mi}
```

```sh run
sleep 3
kubectl get pod huge
kubectl describe pod huge
```

```output
NAME   READY   STATUS    RESTARTS   AGE
huge   0/1     Pending   0          3s
...
  Warning  FailedScheduling  0/2 nodes are available: 2 Insufficient cpu. ...
```

A node can also be full by pod count. To see it without starting many pods, close one node for new pods with `cordon`, then ask for ten.

```sh run
kubectl delete pod huge
kubectl cordon tab-2
kubectl create deployment fill --image=busybox:1.37 --replicas=10 -- sleep 3600
sleep 20
kubectl get pods
kubectl get events --field-selector reason=FailedScheduling
```

```output
fill-764dfc9f9c-2f8lf   1/1     Running   0   20s
fill-764dfc9f9c-4vhlj   0/1     Pending   0   20s
...
  0/2 nodes are available: 1 Too many pods, 1 node(s) were unschedulable. ...
```

The same reading applies to `Insufficient memory`, `Insufficient cpu` and `Too many pods`: the scheduler has found no node with room. A real cluster may add a node for you ([[autoscaling]]). Put the node back:

```sh run
kubectl delete deploy fill
kubectl uncordon tab-2
```

## Sharing a cluster: LimitRange and ResourceQuota

Teams and environments usually get their own **namespace**, a named compartment of the cluster. Two objects control what happens inside one:

- A **LimitRange** sets defaults and bounds for **each container**.
- A **ResourceQuota** caps the **total** for the namespace: pods, requests, limits, and more.

```mermaid
flowchart TD
  pod["New pod arrives<br/>in namespace team"] --> lr["LimitRange:<br/>fill in missing values,<br/>refuse out-of-bounds"]
  lr --> rq["ResourceQuota:<br/>would the total exceed the cap?"]
  rq -->|no| made["Pod created"]
  rq -->|yes| refused["Refused: never created"]
```

```sh run
kubectl create namespace team
```

```yaml file=team.yaml apply
apiVersion: v1
kind: LimitRange
metadata: {name: defaults, namespace: team}
spec:
  limits:
  - type: Container
    defaultRequest: {cpu: 100m, memory: 48Mi}   # used when a container has none
    default: {memory: 64Mi}                     # default limit
    max: {memory: 128Mi}
---
apiVersion: v1
kind: ResourceQuota
metadata: {name: team-quota, namespace: team}
spec:
  hard:
    pods: "2"
    requests.cpu: 500m
    requests.memory: 256Mi
    limits.memory: 512Mi
```

```predict
You create a Deployment with 3 replicas in `team`, and the quota allows 2 pods. Is the third pod Pending?
---
No. It is never created. The quota rejects the request to create it, so there is no third pod to look at. The message is on the ReplicaSet.
```

```sh run
kubectl create deployment web -n team --image=bootcamp/app:v1 --replicas=3
```

```sh run fails
kubectl rollout status deploy/web -n team --timeout=20s
```

```sh run
kubectl get deploy,rs,pods -n team
kubectl describe rs -n team
```

```output
deployment.apps/web   2/3     2            2
...
  Warning  FailedCreate  replicaset-controller  Error creating: pods "web-69d488c465-ncg5r" is forbidden: exceeded quota: team-quota, requested: pods=1, used: pods=2, limited: pods=2
```

Open **Visualize**: the ReplicaSet wants three and has two. When a Deployment has fewer pods than you asked for and nothing is Pending, **describe the ReplicaSet**.

Your Deployment gave no resources, yet the pods have some. The LimitRange added them:

```sh run
kubectl get pods -n team -o jsonpath='{.items[0].spec.containers[0].resources}{"\n"}'
kubectl describe resourcequota -n team
```

```output
{"limits":{"memory":"64Mi"},"requests":{"cpu":"100m","memory":"48Mi"}}
Resource         Used   Hard
limits.memory    128Mi  512Mi
pods             2      2
requests.cpu     200m   500m
requests.memory  96Mi   256Mi
```

A container that asks for more than the LimitRange maximum is refused at once:

```sh run fails
kubectl run big -n team --image=busybox:1.37 --overrides='{"spec":{"containers":[{"name":"big","image":"busybox:1.37","command":["sleep","3600"],"resources":{"limits":{"memory":"256Mi"}}}]}}'
```

```output
Error from server (Forbidden): pods "big" is forbidden: maximum memory usage per Container is 128Mi, but limit is 256Mi
```

### What a quota can count

A quota is not only about CPU and memory. It can cap the number of objects in a namespace, so that a runaway script cannot fill the cluster.

| Key | Caps |
|---|---|
| `requests.cpu`, `requests.memory` | the sum of all requests |
| `limits.cpu`, `limits.memory` | the sum of all limits |
| `pods` | pods that are not finished |
| `requests.storage`, `persistentvolumeclaims` | disk space and claims (see [[storage]]) |
| `services`, `services.loadbalancers` | Services, especially the ones that cost money |
| `configmaps`, `secrets`, `count/deployments.apps` | numbers of objects |

A quota only stops **new** things. Lowering it below current use does not delete anything, it only blocks the next creation. Remember that a rolling update needs spare room: with `maxSurge`, a new pod exists beside the old ones for a moment, and a quota sized to exactly today's pods makes the rollout stall.

Namespaces are the unit for quotas, and also for permissions ([[rbac]]) and network rules ([[network-policy]]). A common layout is one namespace per team or per environment, each with a quota and a LimitRange.

> [!NOTE]
> Once a namespace has a quota on `requests.cpu` or `limits.memory`, every pod must state those values. A LimitRange with defaults keeps that from breaking simple deployments.

```task id=res-quota
title: Make room for all three
text: |
  Get all three `web` pods in `team` ready.
test: |
  [ "$(kubectl get deploy web -n team -o jsonpath='{.status.readyReplicas}')" = "3" ]
hint: |
  Raise the pod quota. The ReplicaSet waits longer and longer between retries, so give it a push with a restart.
solution: |
  kubectl patch resourcequota team-quota -n team -p '{"spec":{"hard":{"pods":"5"}}}'
  sleep 2
  kubectl rollout restart deploy/web -n team
  kubectl rollout status deploy/web -n team --timeout=90s
```

## How to choose the numbers

Do not guess. Measure the app under realistic load, then set:

1. **CPU request**: roughly what one pod uses at the busy-but-normal level (a high percentile such as p95, meaning 95% of samples are below it).
2. **Memory request**: the steady memory use under load plus a margin.
3. **Memory limit**: equal to the request for important services. Then the pod can never be a surprise victim of a neighbour.
4. **CPU limit**: usually none, or generous.

```mermaid
flowchart LR
  m["Measure real usage"] --> r["Set requests<br/>near p95"]
  r --> l["Set memory limit"]
  l --> o["Watch: restarts,<br/>throttling, waste"]
  o --> m
```

People disagree about CPU limits, and both sides are reasonable:

- **Without a CPU limit**, a pod can borrow idle CPU. Requests still guarantee its share. Latency is usually better.
- **With a CPU limit**, behaviour is predictable and one team cannot lean on another's spare capacity. Some runtimes also use the limit to size their thread pools. The price is throttling.

Programs with their own memory settings (Java heap, Go's `GOMEMLIMIT`, database caches) need headroom below the container limit, because other things in the process use memory too. A common starting point is 75 to 90 percent of the limit.

On a real cluster with a metrics server:

```sh local
kubectl top pod -n shop --containers
kubectl describe node <node-name>
```

Clusters often request two or three times what they use, which you pay for. The autoscaler also measures CPU as a percentage of the **request** ([[autoscaling]]), so requests change how it behaves.

## Review

```task id=res-review-config
title: A setting from a ConfigMap
skill: config
kind: review
text: |
  Create a ConfigMap `greet` with the key `GREETING` set to `namaste`, and a running pod `greeter` (busybox) that has it as an environment variable called `GREETING`.
test: |
  [ "$(kubectl exec greeter -- printenv GREETING)" = "namaste" ]
hint: |
  `envFrom` or `env` with `configMapKeyRef`.
solution: |
  kubectl create configmap greet --from-literal=GREETING=namaste
  kubectl run greeter --image=busybox:1.37 --overrides='{"spec":{"containers":[{"name":"greeter","image":"busybox:1.37","command":["sleep","3600"],"envFrom":[{"configMapRef":{"name":"greet"}}]}]}}'
  kubectl wait --for=condition=Ready pod/greeter --timeout=90s
```

## What to remember

- Requests reserve room for scheduling. Limits cap use while running.
- Over the CPU limit: slower. Over the memory limit: killed, exit 137.
- QoS class follows from requests and limits: Guaranteed is evicted last, BestEffort first.
- `Pending` with `FailedScheduling` means no node has room by requests, or by pod count.
- LimitRange sets per-container defaults; ResourceQuota caps a namespace. A refused pod is never created, so read the ReplicaSet.
- Measure first, then set requests from real usage.

## Go deeper

- [Resource Management for Pods and Containers](https://kubernetes.io/docs/concepts/configuration/manage-resources-containers/): the reference for units, scheduling by requests, how limits are applied, local disk and in-place resizing.
- [Node-pressure Eviction](https://kubernetes.io/docs/concepts/scheduling-eviction/node-pressure-eviction/): the full rules behind "Eviction, briefly": signals, thresholds and the order in which pods are chosen.
- [Setting the right requests and limits in Kubernetes](https://learnkube.com/setting-cpu-memory-limits-requests): LearnKube's article that follows both numbers down to Linux cgroups, throttling and the out-of-memory killer.
- [For the Love of God, Stop Using CPU Limits on Kubernetes](https://home.robusta.dev/blog/stop-using-cpu-limits): an opinion piece by Robusta that argues one side of a real debate. Weigh it against your own need for predictable performance.
- [Vertical Pod Autoscaling](https://kubernetes.io/docs/concepts/workloads/autoscaling/vertical-pod-autoscale/): the official page on the add-on that recommends or sets requests from observed use. Start with the "Off" update mode.
- [Goldilocks](https://goldilocks.docs.fairwinds.com/): an open source tool by Fairwinds that shows suggested requests and limits for your workloads, built on those recommendations.
