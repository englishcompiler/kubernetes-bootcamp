---
summary: Name every part of a cluster, follow a change from kubectl to a running container, and say what stops working when a part fails.
time: 50 min
skills: architecture
---

When a pod does not appear, "Kubernetes is broken" is not a useful diagnosis. A cluster is a handful of programs with one job each, and they talk through one place. This chapter shows who does what, so that you know where to look.

## The parts

A cluster has a **control plane** (the brain: it stores wishes and decides) and **nodes** (the machines that run your containers).

```mermaid
flowchart TD
  user["kubectl and other clients"] --> api["API server"]
  api --> etcd[("etcd")]
  cm["Controller manager"] --> api
  sch["Scheduler"] --> api
  kubelet["kubelet (on each node)"] --> api
  kubelet --> rt["Container runtime"]
  rt --> pods["Pods"]
```

Every arrow to the API server is a client asking or telling it something. **No component talks to another directly.** They only read and write objects through the API server.

### Control plane

| Component | Job |
|---|---|
| **API server** (`kube-apiserver`) | the front door. Checks every request and is the only part that reads and writes the database |
| **etcd** | a distributed key-value database holding every object. The cluster's memory |
| **scheduler** (`kube-scheduler`) | chooses a node for each new pod |
| **controller manager** (`kube-controller-manager`) | runs many control loops: Deployment, ReplicaSet, Job, node, EndpointSlice and more |
| **cloud controller manager** | the loops that need the cloud provider: load balancers, node lifecycle, routes |

### On every node

| Component | Job |
|---|---|
| **kubelet** | learns which pods belong on its node, starts them through the runtime, reports their state, runs probes |
| **container runtime** | pulls images and runs containers, usually containerd (see [[containers]]) |
| **kube-proxy** | sets up the network rules that make a Service address reach pods. Some network plugins replace it |
| **CNI plugin** | (Container Network Interface) gives each pod its network and IP address |
| **CSI plugin** | (Container Storage Interface) attaches and mounts volumes |

CNI and CSI are standard interfaces, so different network and storage products can plug in.

### Add-ons

Not part of the core, but usually present: a **DNS server** (CoreDNS) for names inside the cluster, **metrics-server** for CPU and memory figures (needed by autoscaling, see [[autoscaling]]), and an **Ingress or Gateway controller** for traffic from outside ([[ingress-gateway]]).

## The life of `kubectl apply`

Follow one `kubectl apply -f web.yaml` of a new Deployment from your keyboard to a running container.

```mermaid
sequenceDiagram
  participant u as kubectl
  participant a as API server
  participant e as etcd
  participant c as Controllers
  participant s as Scheduler
  participant k as kubelet
  u->>a: create Deployment
  a->>a: authenticate, authorise, admit, validate
  a->>e: store
  a-->>u: created
  a-->>c: watch: new Deployment
  c->>a: create ReplicaSet, then Pods
  a-->>s: watch: Pod with no node
  s->>a: bind Pod to a node
  a-->>k: watch: Pod for my node
  k->>k: pull image, start container
  k->>a: update Pod status
```

1. **Authentication**: who are you? (A certificate or token.)
2. **Authorisation**: may you create Deployments in this namespace? (RBAC, see [[rbac]].)
3. **Admission**: plug-in checks that run before anything is stored. **Mutating** admission may change the object (for example add defaults). **Validating** admission may refuse it (for example a policy that forbids root containers, see [[pod-security]]).
4. **Validation**: the object must match the schema and rules of its kind.
5. **Storage**: the object is written to etcd. You get `created` **now**, before any container exists.
6. The **Deployment controller** sees a Deployment without a ReplicaSet and creates one.
7. The **ReplicaSet controller** sees a ReplicaSet with too few pods and creates pods. They have no node yet.
8. The **scheduler** sees pods without a node, filters the nodes that can run each one, scores them and records its choice.
9. The **kubelet** of that node sees a pod assigned to it, asks the runtime to pull the image and start the containers.
10. The kubelet writes the result into the pod's **status**. Controllers update the status of the ReplicaSet and Deployment from it.

So `created` means "I have stored your wish", not "it is running". Use `kubectl rollout status` to wait for the second.

## How the loops work

### Watches and informers

A controller does not ask "anything new?" over and over. It opens a **watch**: a long request on which the API server sends every change. An **informer** is the usual helper library that keeps a local, up-to-date copy of the objects from a watch, so that controllers can read without loading the server.

### Level-triggered

A controller reacts to events to know *when* to look, but decides *what to do* from the current state: "there should be 3, I see 2". If it misses events or restarts, it just looks again. This is **level-triggered** (react to the current level), as opposed to **edge-triggered** (react to each change and hope none is lost).

```mermaid
flowchart LR
  watch["Watch: something changed"] --> queue["Work queue"]
  queue --> read["Read current desired and actual state"]
  read --> diff{"Match?"}
  diff -->|"no"| act["Take one step"]
  diff -->|"yes"| stop["Done"]
  act --> watch
```

### Optimistic concurrency

Many programs write the same objects. Instead of locking, every object has a `resourceVersion`. When you send an update, you send the version you read. If the object has changed since, the server answers with a **conflict**, and you read again and retry. Nothing is silently overwritten.

### Leader election

In a highly available cluster, several copies of the controller manager and scheduler run, but only one acts at a time. They compete for a **lease** object; the holder renews it, and if it stops, another takes over. API servers can all serve requests at once.

## High availability and etcd quorum

etcd stores copies on several members. A write is accepted only when more than half of them have it. That majority is the **quorum**.

| etcd members | Quorum | Members that may fail |
|---|---|---|
| 1 | 1 | 0 |
| 3 | 2 | 1 |
| 5 | 3 | 2 |
| 4 | 3 | 1 (no better than 3) |

Use an odd number. Without quorum the cluster's memory can no longer be written, so no change can be made. A production control plane has 3 (or 5) etcd members and several API servers behind a load balancer, spread over failure zones. Managed services do this for you.

## What stops working when a part dies

The most useful property of this design: **running containers do not depend on the control plane being up.**

| Failed part | What stops | What keeps working |
|---|---|---|
| API server | all changes and all `kubectl` | containers already running; Services with their current rules |
| etcd (quorum lost) | writes; usually the whole API | same as above |
| scheduler | new pods stay `Pending` | existing pods |
| controller manager | no replacement pods, no rollouts, no endpoint updates | existing pods |
| cloud controller manager | new cloud load balancers and node updates | existing ones |
| kubelet on a node | its pods are no longer watched; after a while the node is `NotReady` and pods are replaced elsewhere | containers that are already running |
| container runtime on a node | containers on it cannot start or be restarted | the other nodes |
| kube-proxy | Service rules on that node go stale | pod-to-pod by IP |
| DNS add-on | names fail, so most apps fail | connections by IP |
| CNI plugin | new pods get no network | usually the existing ones |

## Look at a real control plane

The cluster on this page has a real API server, controller manager and scheduler, compiled to run in your browser. The page itself plays the kubelet and runtime: each pod is a small Linux machine.

```setup
title: Start with a clean cluster
text: This deletes everything in the browser cluster, so the commands below behave as shown.
reset: true
```

```sh run
kubectl get nodes
kubectl get componentstatuses
kubectl get --raw '/readyz?verbose'
```

`componentstatuses` is deprecated, but it is a quick view of the parts. The last command asks the API server whether it is ready, with every internal check listed: each `[+]` line passed. `etcd` among them is its connection to the database.

```sh run
kubectl get pods -A
```

You may see a `coredns` pod stuck in `Pending` in `kube-system`. That is expected here; names still resolve in the browser cluster. You see no pods for the API server or scheduler because they are not run as pods on this page. On a cluster you set up yourself with `kubeadm` or `kind`, they appear in `kube-system`.

### The event chain

Create a Deployment and see who did what.

```sh run
kubectl create deployment web --image=bootcamp/app:v1 --replicas=2
kubectl rollout status deploy/web --timeout=90s
```

```predict
Which component writes an event about creating the pods: the Deployment controller or the ReplicaSet controller?
---
The ReplicaSet controller. The Deployment controller only creates and scales ReplicaSets. Each object's events tell you the work of the controller that owns it.
```

```sh run
kubectl describe deploy web | tail -n 4
kubectl describe replicaset -l app=web | tail -n 5
kubectl describe $(kubectl get pods -l app=web -o name | head -n 1) | tail -n 7
```

```output
  Normal  ScalingReplicaSet  5s   deployment-controller  Scaled up replica set web-7c7f658ff9 from 0 to 2
  ...
  Normal  SuccessfulCreate   5s   replicaset-controller  Created pod: web-7c7f658ff9-gtbt6
  ...
  Normal  Scheduled          5s   default-scheduler      Successfully assigned default/web-7c7f658ff9-gtbt6 to tab-1
  Normal  Pulled             5s   kubelet                ...
  Normal  Created            5s   kubelet                ...
  Normal  Started            5s   kubelet                ...
```

Read the `From` column top to bottom: it is the path from the sequence diagram. In **Visualize** you see the same chain as objects appearing.

### Ownership

Each object records who made it.

```sh run
kubectl get pod -l app=web -o jsonpath='{.items[0].metadata.ownerReferences[0].kind}{" "}{.items[0].metadata.ownerReferences[0].name}{"\n"}'
kubectl get replicaset -l app=web -o jsonpath='{.items[0].metadata.ownerReferences[0].kind}{" "}{.items[0].metadata.ownerReferences[0].name}{"\n"}'
```

```output
ReplicaSet web-7c7f658ff9
Deployment web
```

```mermaid
flowchart LR
  p["Pod"] -->|"owned by"| rs["ReplicaSet"]
  rs -->|"owned by"| d["Deployment"]
```

Deleting an owner deletes what it owns. This is called **garbage collection**.

### When the scheduler cannot

```predict
You ask for a node with the label `disk=fast` and no node has it. Where do you expect the explanation to appear, and from whom?
---
On the pod, as a `FailedScheduling` event from `default-scheduler`. The API server accepted the pod; only the scheduler cannot place it.
```

```yaml file=pinned.yaml apply
apiVersion: v1
kind: Pod
metadata:
  name: pinned
spec:
  nodeSelector:
    disk: fast
  containers:
    - name: app
      image: bootcamp/app:v1
      resources:
        limits:
          memory: 64Mi
```

```sh run
sleep 3
kubectl get pod pinned
kubectl describe pod pinned | tail -n 4
```

```output
NAME     READY   STATUS    RESTARTS   AGE
pinned   0/1     Pending   0          3s
Events:
  Type     Reason            Age   From               Message
  Warning  FailedScheduling  3s    default-scheduler  0/2 nodes are available: 2 node(s) didn't match Pod's node affinity/selector. ...
```

`Pending` with no node means: look at the scheduler's events. The pod stays like this until a node matches. You will fix it in a task.

### Optimistic concurrency

```sh run
kubectl create configmap notes --from-literal=a=1
kubectl get configmap notes -o yaml > notes.yaml
kubectl patch configmap notes -p '{"data":{"a":"2"}}'
```

`notes.yaml` now holds an old `resourceVersion`.

```predict
You `replace` the object with that old file. What happens?
---
The API server refuses with "the object has been modified". The version in your file is older than the stored one, so writing it would silently undo the change.
```

```sh run fails
kubectl replace -f notes.yaml
```

```output
Error from server (Conflict): error when replacing "notes.yaml": Operation cannot be fulfilled on configmaps "notes": the object has been modified; please apply your changes to the latest version and try again
```

Controllers meet this often and simply read again and retry.

### Leases

```sh run
kubectl get leases -A
```

You see one lease per node (the kubelet's heartbeat, in `kube-node-lease`) and one for the API server. A highly available cluster also has leases named for the controller manager and scheduler, showing which copy leads.

## In a real cluster

- On a self-managed cluster the control plane runs as **static pods**: the kubelet starts them from files in `/etc/kubernetes/manifests`, with no controller needed.
- On managed services (EKS, GKE, AKS) you do not see the control plane at all. You manage nodes and the objects.
- **Backups**: etcd holds every object. Snapshot it, or keep every object in Git so you can rebuild (see [[cluster-operations]]).

```sh local
kind create cluster --name shop
kubectl get pods -n kube-system -o wide
docker exec shop-control-plane ls /etc/kubernetes/manifests
kind delete cluster --name shop
```

## Tasks

```task id=arch-unschedulable
title: Let the pending pod run
text: |
  Make the pod `pinned` reach `Running` without deleting it or editing it.
test: |
  [ "$(kubectl get pod pinned -o jsonpath='{.status.phase}')" = "Running" ]
hint: |
  The pod asks for a node label. You can put labels on nodes.
solution: |
  kubectl label node tab-2 disk=fast
  kubectl wait --for=condition=Ready pod/pinned --timeout=90s
```

```task id=arch-owner
title: Note down the chain
text: |
  Add an annotation `rs` to the Deployment `web` whose value is the exact name of the ReplicaSet it owns.
test: |
  [ "$(kubectl get deploy web -o jsonpath='{.metadata.annotations.rs}')" = "$(kubectl get replicaset -l app=web -o jsonpath='{.items[0].metadata.name}')" ]
hint: |
  `kubectl get replicaset -l app=web`, then `kubectl annotate deploy web rs=...`.
solution: |
  kubectl annotate deploy web rs=$(kubectl get replicaset -l app=web -o jsonpath='{.items[0].metadata.name}')
```

```task id=arch-paused
title: Change the wish while the controller is paused
text: |
  Pause the rollout of `web`, then set its image to `bootcamp/app:v2`. The template must say `v2` while the running pods still run `v1`.
test: |
  [ "$(kubectl get deploy web -o jsonpath='{.spec.paused}')" = "true" ] && kubectl get deploy web -o jsonpath='{.spec.template.spec.containers[0].image}' | grep -q ':v2' && [ "$(kubectl get pods -l app=web -o jsonpath='{.items[*].spec.containers[0].image}' | grep -c ':v2')" = "0" ]
hint: |
  `kubectl rollout pause`, then `kubectl set image`. The container is called `app`.
solution: |
  kubectl rollout pause deploy/web
  kubectl set image deploy/web app=bootcamp/app:v2
```

A paused Deployment is a controller told to wait. `kubectl rollout resume deploy/web` lets it continue.

## What to remember

- Everything goes through the API server; only it talks to etcd.
- A request passes authentication, authorisation, admission and validation, then is stored.
- `created` means stored. Controllers, the scheduler and the kubelet do the rest, each with its own events.
- Controllers watch and compare current state, so missed events do no harm.
- `resourceVersion` prevents lost updates; leader election keeps one active controller.
- etcd needs a majority: 3 members survive 1 failure.
- Running containers survive a control-plane outage; changes and healing do not.

## Go deeper

- [Cluster Architecture](https://kubernetes.io/docs/concepts/architecture/): the official map of every component, plus the variations in how a control plane can be run.
- [Operating etcd clusters for Kubernetes](https://kubernetes.io/docs/tasks/administer-cluster/configure-upgrade-etcd/): the official guide to securing, backing up and restoring etcd. Read the backup and restore sections before you run a cluster yourself.
- [What happens inside the Kubernetes API server?](https://learnkube.com/kubernetes-api-explained): an article by LearnKube that follows one request through authentication, authorisation, admission, validation and etcd.
- [Raft Consensus Algorithm](https://raft.github.io/): the home page of the algorithm etcd uses, with an interactive visualisation. Stop a server there and watch a new leader get elected.
- [Kubernetes the Hard Way](https://github.com/kelseyhightower/kubernetes-the-hard-way): a free lab by Kelsey Hightower in which you install every component by hand on your own machines. The best way to make this chapter concrete.
- [Kubernetes Deconstructed (Carson Anderson, CNCF)](https://www.youtube.com/watch?v=90kZRyPcRZw): a conference talk that takes a cluster apart one layer at a time. It is some years old, but the model still holds.
