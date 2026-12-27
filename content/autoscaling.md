---
summary: Let the number of pods and nodes follow the load, and find out why an autoscaler is not doing anything.
time: 55 min
skills: autoscaling
---

Load changes during the day. If you run enough copies for the busiest minute, you pay for idle machines the rest of the time. If you run too few, users get errors. **Autoscaling** adjusts the number (or size) of things for you.

After this chapter you know how the pod autoscaler decides, how to read one that is broken, and what adds machines when pods no longer fit.

## The model

There are three different things you can scale:

| What | Scaled by | Question it answers |
|---|---|---|
| Number of pods | **HorizontalPodAutoscaler** (HPA) | do we need more copies? |
| Size of each pod | **VerticalPodAutoscaler** (VPA) | is each copy the right size? |
| Number of nodes | **Cluster Autoscaler** or **Karpenter** | is there room for the pods? |

The HPA is built into Kubernetes. It is a control loop in the controller manager (see [[architecture]]) that runs about every 15 seconds. It reads a measurement, compares it with your target, and changes `replicas` on a Deployment or StatefulSet.

In the diagram, follow the loop: the HPA only changes a number. The usual Deployment machinery does the rest.

```mermaid
flowchart LR
  pods["Pods"] -->|usage| ms["metrics-server"]
  ms -->|"Metrics API"| hpa["HPA controller"]
  hpa -->|"set replicas"| dep["Deployment"]
  dep --> rs["ReplicaSet"]
  rs --> pods
```

**metrics-server** is a small add-on that collects CPU and memory use from every node. It keeps only the latest values. It is what `kubectl top` and the HPA read. It is not a monitoring system (see [[observability]] for that).

### The formula

The HPA computes:

```text
desired replicas = ceil( current replicas × current value / target value )
```

`ceil` means "round up". Example: 4 pods, average CPU at 90%, target 60%. That gives `ceil(4 × 90 / 60)` = 6 pods. Later, 6 pods average 20%: `ceil(6 × 20 / 60)` = 2.

Three details keep it calm:

- **Tolerance.** If the ratio is within 10% of 1.0, nothing changes.
- **Bounds.** The result is kept between `minReplicas` and `maxReplicas`.
- **Several metrics.** It computes a number for each and takes the **largest**.

### CPU percentage means percentage of the request

A target of "70% CPU" means 70% of the container's CPU **request** (see [[resources]]), not of its limit and not of the node.

If the request is 100m (a tenth of a CPU), the HPA acts when a pod averages 70m. Halve the request and it scales twice as eagerly. **Without a CPU request there is nothing to divide by**, and the HPA cannot work at all.

### What you can scale on

| Metric type | Measures | Example |
|---|---|---|
| `Resource` | CPU or memory of the pods | 70% CPU |
| `ContainerResource` | one container, ignoring sidecars | CPU of `api` only |
| `Pods` | a custom number per pod | requests per second |
| `Object` | a number about one Kubernetes object | requests on an Ingress |
| `External` | something outside the cluster | length of a cloud queue |

The last three need an **adapter** (an add-on that feeds a monitoring system's numbers to the HPA). Pick a metric that falls when you add pods. CPU works for a web API that burns CPU. It does not work for a worker that mostly waits on a database: its CPU stays low while its queue grows.

> [!TRAP]
> Scaling on memory often only goes up. Many programs keep memory after they have used it, so the average never drops and the extra pods stay.

## Flapping and stabilization

Load is noisy. If the autoscaler reacted to every wobble, pods would be created and deleted all the time. This is **flapping**: it wastes start-up time and drops connections.

The HPA has a **stabilization window** to stop it. When scaling down, it looks at all its recommendations from the last 300 seconds and uses the highest. A short dip changes nothing. Scaling up has no window by default: more load should be handled at once.

You can tune both directions under `behavior`. Each **policy** limits how fast the number may change:

```yaml
behavior:
  scaleUp:
    stabilizationWindowSeconds: 0
    policies:
    - {type: Percent, value: 100, periodSeconds: 60}   # at most double per minute
  scaleDown:
    stabilizationWindowSeconds: 600                    # wait 10 minutes
    policies:
    - {type: Pods, value: 1, periodSeconds: 60}        # then one pod per minute
```

The usual shape is **fast up, slow down**.

## Predict, then do

```setup
title: Start with a clean cluster
text: This deletes everything in the browser cluster.
reset: true
```

```yaml file=web.yaml apply
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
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
        resources:
          requests: {cpu: 100m, memory: 48Mi}
          limits: {memory: 48Mi}
```

```yaml file=hpa.yaml apply
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: web
spec:
  scaleTargetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: web
  minReplicas: 2
  maxReplicas: 5
  metrics:
  - type: Resource
    resource:
      name: cpu
      target:
        type: Utilization
        averageUtilization: 70
```

`scaleTargetRef` names what to scale. `metrics` says what to watch.

> [!LAB]
> The browser cluster has **no metrics-server**, so the HPA cannot read CPU here. That is useful: a blind HPA is a common real failure, and you can learn to read it. The working version runs on your own machine further down.

```predict
The HPA wants CPU numbers that nobody provides. Does it delete pods, add pods, or leave them?
---
It leaves them. An autoscaler that cannot measure does not guess. It reports the problem in its conditions and events.
```

```sh run
kubectl rollout status deploy/web --timeout=90s
kubectl wait --for=jsonpath='{.status.currentReplicas}'=2 hpa/web --timeout=60s
kubectl get hpa
```

```output
NAME   REFERENCE        TARGETS              MINPODS   MAXPODS   REPLICAS   AGE
web    Deployment/web   cpu: <unknown>/70%   2         5         2          40s
```

`<unknown>/70%` reads "current value unknown, target 70%".

## Read a broken HPA

`describe` is where the reason is. The HPA may need a few seconds before the first report appears.

```sh run
sleep 20
kubectl describe hpa web
```

```output
Conditions:
  Type           Status  Reason                   Message
  AbleToScale    True    SucceededGetScale        the HPA controller was able to get the target's current scale
  ScalingActive  False   FailedGetResourceMetric  ... unable to fetch metrics from resource metrics API: 404 page not found
```

Read the conditions first:

| Condition | If it is `False` |
|---|---|
| `AbleToScale` | the target does not exist or cannot be changed |
| `ScalingActive` | the metric cannot be read, or scaling is switched off |
| `ScalingLimited` (when shown as `True`) | the answer was cut by `minReplicas`, `maxReplicas` or a policy |

And the usual causes of `<unknown>`:

| Message contains | Cause | Fix |
|---|---|---|
| `unable to fetch metrics from resource metrics API` | metrics-server missing or unhealthy | install or repair it |
| `missing request for cpu` | the pods have no CPU request | set requests |
| `did not match any pods` or no ready pods | wrong selector, or pods not ready | fix the pods |

Check for metrics-server yourself:

```sh run fails
kubectl top pods
```

### The bounds still work

A blind HPA still enforces `minReplicas` and `maxReplicas`, because that needs no measurement.

```predict
`minReplicas` is 2. You scale the Deployment to 1 by hand. What happens?
---
The HPA sets it back to 2 within about 15 seconds. When an HPA exists, it owns the replica count.
```

```sh run
kubectl scale deploy web --replicas=1
kubectl wait --for=jsonpath='{.spec.replicas}'=2 deploy/web --timeout=60s
kubectl scale deploy web --replicas=8
kubectl wait --for=jsonpath='{.spec.replicas}'=5 deploy/web --timeout=60s
kubectl get events --field-selector reason=SuccessfulRescale
```

```output
New size: 2; reason: Current number of replicas below Spec.MinReplicas
New size: 5; reason: Current number of replicas above Spec.MaxReplicas
```

The **Visualize** tab shows the ReplicaSet creating and deleting pods after each change.

> [!TRAP]
> If your Deployment file says `replicas: 2` and an HPA manages the same Deployment, every `kubectl apply` resets the count to 2 until the HPA corrects it. In files that go with an HPA, leave `replicas` out.

An HPA only acts on a target with at least one replica. If you scale the Deployment to 0, scaling is switched off until you scale it back up.

### Manual scaling and the short command

With no HPA, `kubectl scale` is all you need. There is also a command that creates an HPA for you:

```sh run
kubectl create deployment api --image=bootcamp/app:v1
kubectl autoscale deployment api --min=1 --max=4 --cpu=80%
kubectl get hpa api -o yaml
```

Look at the output: it is the same kind of object as `hpa.yaml`. Keep the YAML file for anything real, so the settings are in version control.

```task id=as-create
title: Create an HPA with memory and CPU targets
text: |
  Create a Deployment named `worker` (image `bootcamp/app:v1`) and an HPA named `worker` for it, with 1 to 3 replicas, targeting 60% CPU **and** 80% memory.
test: |
  [ "$(kubectl get hpa worker -o jsonpath='{.spec.minReplicas} {.spec.maxReplicas} {.spec.scaleTargetRef.name}')" = "1 3 worker" ] && kubectl get hpa worker -o jsonpath='{range .spec.metrics[*]}{.resource.name}={.resource.target.averageUtilization}{"\n"}{end}' | grep -qw cpu=60 && kubectl get hpa worker -o jsonpath='{range .spec.metrics[*]}{.resource.name}={.resource.target.averageUtilization}{"\n"}{end}' | grep -qw memory=80
hint: |
  `kubectl autoscale` accepts both `--cpu` and `--memory`. A value with `%` means utilisation of the request.
solution: |
  kubectl create deployment worker --image=bootcamp/app:v1
  kubectl autoscale deployment worker --min=1 --max=3 --cpu=60% --memory=80%
```

```task id=as-floor
title: Raise the floor
text: |
  A sale starts soon. Make sure the Deployment `web` never has fewer than 4 replicas, without touching the Deployment itself.
test: |
  [ "$(kubectl get hpa web -o jsonpath='{.spec.minReplicas}')" = "4" ] && [ "$(kubectl get deploy web -o jsonpath='{.status.readyReplicas}')" = "4" ]
hint: |
  Change `minReplicas` on the HPA with `kubectl patch`, then give the HPA a moment to act.
solution: |
  kubectl patch hpa web -p '{"spec":{"minReplicas":4}}'
  kubectl scale deploy web --replicas=2
  kubectl wait --for=jsonpath='{.status.readyReplicas}'=4 deploy/web --timeout=90s
```

```task id=as-behavior
title: Make scale-down slow and gentle
text: |
  Change the HPA `web` so that when scaling down it waits 600 seconds (stabilization window) and then removes at most 1 pod per 60 seconds.
test: |
  [ "$(kubectl get hpa web -o jsonpath='{.spec.behavior.scaleDown.stabilizationWindowSeconds} {.spec.behavior.scaleDown.policies[0].type} {.spec.behavior.scaleDown.policies[0].value} {.spec.behavior.scaleDown.policies[0].periodSeconds}')" = "600 Pods 1 60" ]
hint: |
  Patch `spec.behavior.scaleDown`, or edit `hpa.yaml` with `vi` and apply it again.
solution: |
  kubectl patch hpa web -p '{"spec":{"behavior":{"scaleDown":{"stabilizationWindowSeconds":600,"policies":[{"type":"Pods","value":1,"periodSeconds":60}]}}}}'
```

## Watch it scale on your machine

On a `kind` cluster you can install metrics-server and create load. The test app below (`hpa-example`, from the Kubernetes project) burns CPU on every request.

```sh local
kind create cluster --name scale
kubectl apply -f https://github.com/kubernetes-sigs/metrics-server/releases/latest/download/components.yaml
# kind uses self-signed kubelet certificates, so metrics-server must not verify them (lab only)
kubectl patch -n kube-system deployment metrics-server --type=json \
  -p '[{"op":"add","path":"/spec/template/spec/containers/0/args/-","value":"--kubelet-insecure-tls"}]'
kubectl -n kube-system rollout status deploy/metrics-server
kubectl create deployment php --image=registry.k8s.io/hpa-example --port=80
kubectl set resources deployment php --requests=cpu=200m
kubectl expose deployment php --port=80
kubectl autoscale deployment php --min=1 --max=8 --cpu=50%
kubectl run load --image=busybox:1.37 -- sh -c 'while true; do wget -qO- http://php >/dev/null; done'
kubectl get hpa php --watch
```

Within a minute or two the target value climbs and the replicas rise. Then delete the load and watch: the pods stay for about five minutes before they go. That is the scale-down window.

```sh local
kubectl delete pod load
kubectl get hpa php --watch
kind delete cluster --name scale
```

## VerticalPodAutoscaler: the right size

The **VPA** is an add-on. It watches real usage over time and works out what your requests should be. Its **update mode** says what it does with the answer:

| Mode | Effect |
|---|---|
| `Off` | only shows recommendations |
| `Initial` | sets requests on new pods only |
| `Recreate` | evicts pods so they restart with new requests |
| `InPlaceOrRecreate` | resizes running pods if possible, else recreates them |

`Off` is a safe, useful start: run it for a week and compare its advice with your requests.

Do not let HPA and VPA act on the same metric. The HPA adds pods because usage is high compared with the request, the VPA raises the request, and they fight.

## More nodes: Cluster Autoscaler and Karpenter

> [!NOTE]
> This section is the short version. [[karpenter]] covers node autoscaling in depth: NodePools, consolidation, Spot capacity, disruption budgets and what goes wrong.

Pods are only useful if a node has room. A **node autoscaler** watches for the one clear signal of "not enough machines": a pod that is `Pending` because it does not fit (see [[scheduling]]).

```predict
Each node here has 10 CPUs. A Deployment asks for 3 replicas with a request of 6 CPUs each. There are 2 nodes. What happens?
---
Two pods can run, one per node. The third is `Pending` with `Insufficient cpu`. A node autoscaler would react to exactly this.
```

```yaml file=big.yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: big
spec:
  replicas: 3
  selector:
    matchLabels: {app: big}
  template:
    metadata:
      labels: {app: big}
    spec:
      containers:
      - name: app
        image: bootcamp/app:v1
        resources:
          requests: {cpu: "6", memory: 48Mi}
          limits: {memory: 48Mi}
```

```sh run
kubectl apply -f big.yaml
sleep 10
kubectl get pods -l app=big -o wide
kubectl get events --field-selector reason=FailedScheduling
kubectl delete -f big.yaml
```

```output
0/2 nodes are available: 2 Insufficient cpu. preemption: 0/2 nodes are available: 2 No preemption victims found for incoming pod.
```

Note that the pods use almost no CPU. They are Pending because of what they **ask** for. Oversized requests make a node autoscaler buy machines that sit idle.

The two common node autoscalers work differently:

```mermaid
flowchart TD
  pending["Pending pod that does not fit"] --> ca["Cluster Autoscaler"]
  pending --> kp["Karpenter"]
  ca --> group["Grow a node group:<br/>fixed machine type"]
  kp --> pick["Pick the best machine type<br/>for the waiting pods"]
  group --> join["New node joins,<br/>pod is scheduled"]
  pick --> join
```

| | Cluster Autoscaler | Karpenter |
|---|---|---|
| You define | node groups with a machine type and a min and max size | a `NodePool`: allowed types and limits |
| Adds | one more machine of a group | a machine chosen to fit the pending pods |
| Removes | nodes that are underused and whose pods fit elsewhere | also **consolidates**: replaces nodes with cheaper or fewer ones |
| Good for | small, simple clusters | mixed workloads, spot machines, tight packing |

Both evict pods when they remove a node. Set PodDisruptionBudgets first, and make your apps shut down cleanly (see [[probes-and-lifecycle]]).

## KEDA and scaling to zero

> [!NOTE]
> This section is the short version. [[keda]] covers event-driven scaling in depth: every part of a ScaledObject, the common scalers, credentials, ScaledJobs and scale to zero.

**KEDA** (Kubernetes Event-Driven Autoscaling) is an add-on that scales on events: messages in a queue, a schedule, a Prometheus query and many more. You write a `ScaledObject`; KEDA creates and drives an HPA for you.

Its special skill is **scale to zero**. With no messages, it removes all pods. When the first message arrives, it starts one. The HPA alone normally stops at one replica.

```yaml
apiVersion: keda.sh/v1alpha1
kind: ScaledObject
metadata:
  name: worker
spec:
  scaleTargetRef: {name: worker}
  minReplicaCount: 0
  maxReplicaCount: 20
  triggers:
  - type: redis
    metadata:
      address: cache:6379
      listName: jobs
      listLength: "50"      # aim for 50 waiting jobs per pod
```

Scale to zero suits workers that can wait for a cold start. It does not suit an API that a person is waiting on.

## Under load: the order of defences

Autoscaling takes time. Count the delays:

| Step | Typical time |
|---|---|
| metrics collected and HPA reacts | 15 to 60 s |
| pod scheduled, image pulled, app starts | 5 to 60 s |
| readiness probe passes | 5 to 30 s |
| **if no node has room:** a new machine boots and joins | 1 to 4 min more |

So build the defences in layers, each covering the gap of the one after it.

```mermaid
flowchart TD
  load["Load rises"] --> head["Spare room already running<br/>(headroom)"]
  head --> hpa["HPA adds pods<br/>(seconds)"]
  hpa --> node["Node autoscaler adds machines<br/>(minutes)"]
  node --> back["Backpressure: queue work,<br/>limit callers"]
  back --> shed["Load shedding:<br/>refuse some requests early"]
```

- **Backpressure** means telling the sender to slow down: a queue with a limit, or an HTTP 429 "too many requests".
- **Load shedding** means rejecting the least important work so the rest still succeeds. A fast error is better than every request timing out.

**Capacity headroom** is the room you keep free for the minutes while scaling happens. Three ways to buy it:

1. A lower target, such as 60% instead of 90%.
2. A higher `minReplicas`.
3. **Placeholder pods**: very low priority pods that hold room. When real pods need it, they preempt the placeholders, which go Pending and trigger a new node.

Set `maxReplicas` with care. It should reflect what your **database** can take. More API pods against a full database only make things worse.

> [!TIP]
> Before changing an autoscaler, find the bottleneck. "HPA at max and still slow" usually means the slow part is somewhere else.

## Review

```task id=as-review-scheduling
title: A reserved node
skill: scheduling
kind: review
text: |
  Reserve the node `tab-2` for caching: give it the taint `reserved=cache:NoSchedule`. Then create a Deployment named `cache` with 2 replicas (image `bootcamp/app:v1`) that runs only on `tab-2`.
test: |
  [ "$(kubectl get node tab-2 -o jsonpath='{.spec.taints[?(@.key=="reserved")].effect}')" = "NoSchedule" ] && [ "$(kubectl get deploy cache -o jsonpath='{.status.readyReplicas}')" = "2" ] && [ "$(kubectl get pods -l app=cache -o jsonpath='{range .items[*]}{.spec.nodeName}{"\n"}{end}' | sort -u)" = "tab-2" ] && kubectl get deploy cache -o jsonpath='{.spec.template.spec.tolerations[*].key}' | grep -qw reserved
hint: |
  The pods need both a toleration (to be allowed) and a `nodeSelector` (to be sent there).
solution: |
  kubectl taint nodes tab-2 reserved=cache:NoSchedule
  kubectl create deployment cache --image=bootcamp/app:v1 --replicas=2
  kubectl patch deploy cache -p '{"spec":{"template":{"spec":{"nodeSelector":{"kubernetes.io/hostname":"tab-2"},"tolerations":[{"key":"reserved","operator":"Equal","value":"cache","effect":"NoSchedule"}]}}}}'
  kubectl rollout status deploy/cache --timeout=90s
```

## What to remember

- HPA changes the number of pods, VPA the size of each pod, a node autoscaler the number of nodes.
- `desired = ceil(current × value / target)`, kept between `minReplicas` and `maxReplicas`.
- CPU utilisation is a share of the **request**. No request, no scaling.
- `<unknown>` means the HPA cannot measure. `kubectl describe hpa` says why.
- Scale up fast, scale down slowly, to avoid flapping.
- Node autoscalers react to Pending pods, so requests drive your bill.
- KEDA scales on events and can go to zero.
- Autoscaling is slow compared with a traffic spike: keep headroom and have a way to refuse work.

## Go deeper

- [Horizontal Pod Autoscaling](https://kubernetes.io/docs/concepts/workloads/autoscaling/horizontal-pod-autoscale/): the Kubernetes documentation. Read "Algorithm details" for how unready pods and missing metrics change the formula, and "Configurable scaling behavior" for every field of `behavior`.
- [Node Autoscaling](https://kubernetes.io/docs/concepts/cluster-administration/node-autoscaling/): the Kubernetes documentation. Provisioning, consolidation and the two autoscalers, and how they combine with workload autoscaling.
- [Karpenter: disruption](https://karpenter.sh/docs/concepts/disruption/): the Karpenter project. How consolidation, drift and expiry remove nodes, and how NodePool disruption budgets and pod annotations hold it back.
- [Scaling Deployments, StatefulSets and Custom Resources](https://keda.sh/docs/latest/concepts/scaling-deployments/): the KEDA documentation. Every field of a `ScaledObject`, including activation thresholds, pausing and taking over an existing HPA.
- [Kubernetes autoscaling strategies](https://learnkube.com/kubernetes-autoscaling-strategies): LearnKube. It measures the lead time from load to a running pod and shows headroom with placeholder pods, a good next step after "Under load".
- [Addressing Cascading Failures](https://sre.google/sre-book/addressing-cascading-failures/): a chapter of Google's Site Reliability Engineering book, free online. Read "Load Shedding and Graceful Degradation" and "Retries" for what to do while new capacity is still on its way.
- [Kubernetes Autoscaling course](https://kodekloud.com/courses/kubernetes-autoscaling): KodeKloud (paid). Hands-on sections on HPA, VPA, the Cluster Proportional Autoscaler and KEDA.
