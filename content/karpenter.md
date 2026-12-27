---
summary: Explain how Karpenter turns waiting pods into the right machines, write its NodePool and NodeClass, and run it safely without surprise bills or outages.
time: 100 min
skills: karpenter
---

A pod that fits on no node waits forever, and a node with nothing on it costs money every hour. **Karpenter** is a controller that fixes both: it starts machines chosen for the pods that are waiting, and removes or swaps machines that are no longer worth their price.

[[autoscaling]] introduced node autoscalers in a few paragraphs. This chapter is for the person who will run one: how it decides, every object you write, how it takes nodes away, and what to look at when it does something you did not expect.

> [!NOTE]
> Checked against Karpenter 1.16 (with the AWS provider) in December 2026. The APIs are `karpenter.sh/v1` for `NodePool` and `NodeClaim` and `karpenter.k8s.aws/v1` for `EC2NodeClass`. Clusters that have not been upgraded for a long time may still show the older `v1beta1` objects (and even older ones called `Provisioner`). Compare with the documentation of your version.

> [!WARNING]
> Karpenter creates real machines, so it needs a cloud. The browser cluster cannot run it, and this course never runs it for you. In the browser you do its work by hand, which is the best way to understand it. The commands for AWS are marked "Your machine" and **cost money**.

## Why node autoscaling exists

The scheduler places pods on nodes that already exist (see [[scheduling]]). It never creates a node. When the pod autoscaler adds copies of your app and no node has room, the new pods stay `Pending`, and the extra load has nowhere to go.

Follow the chain in the diagram. Each step is done by a different program.

```mermaid
flowchart LR
  load["More load"] --> hpa["HPA or KEDA<br/>asks for more pods"]
  hpa --> pending["Scheduler: no room,<br/>pods Pending"]
  pending --> na["Node autoscaler<br/>starts machines"]
  na --> run["Pods are scheduled<br/>and serve"]
```

A **node autoscaler** is the program in the fourth box. It reacts to one signal: a pod that the scheduler marked **unschedulable**. It does not watch CPU graphs. A cluster can be at 100% real CPU use and get no new node, because no pod is waiting. A cluster can be idle and get ten new nodes, because pods *ask* for a lot.

> [!WHY]
> The request is the only promise the scheduler can plan with. Real use changes every second; a request is a number written in the pod. So requests decide what you pay for.

## Cluster Autoscaler and Karpenter

Two node autoscalers are common.

The **Cluster Autoscaler** works with **node groups**. A node group is a set of identical machines that the cloud keeps at a size you choose (on AWS, an Auto Scaling group). Every group has one machine shape (or a few of the same CPU and memory size), a minimum and a maximum. When a pod is pending, the Cluster Autoscaler asks: "would a new machine of group A help? Of group B?" and raises the size of one group by one or more.

**Karpenter** has no node groups. You describe the machines you are willing to accept ("compute, general or memory families, generation 3 or newer, AMD or ARM, Spot or on-demand"). For each batch of pending pods it looks across hundreds of **instance types** (the cloud's machine models) and launches the ones that fit those pods at a good price.

```mermaid
flowchart TD
  pods["Pending pods:<br/>3 x 3 CPU, 1 x 12 CPU"] --> ca["Cluster Autoscaler"]
  pods --> kp["Karpenter"]
  ca --> g["Which node group?<br/>Add machines of that group's fixed size"]
  kp --> t["Which instance types fit these pods?<br/>Ask the cloud for the best offer"]
  g --> j["Nodes join"]
  t --> j
```

| | Cluster Autoscaler | Karpenter |
|---|---|---|
| You manage | node groups, one for each shape, zone or purpose | a few `NodePool` rules |
| Choice of machine | fixed per group | per batch of pending pods |
| How it launches | changes the group's desired size | calls the cloud's fleet API itself |
| Time to add capacity | often minutes | usually shorter: no group to resize (booting the machine takes most of the time in both) |
| Scale down | removes underused nodes whose pods fit elsewhere | removes, merges and **replaces** nodes with cheaper ones |
| Keeping nodes fresh | your own process for upgrading groups | built in: drift and expiry replace nodes |
| Clouds | very many | AWS and Azure are the mature ones; several other providers exist |
| Kubernetes version | release matched to your cluster's version | its own releases, with a compatibility table |

**Bin packing** means fitting pods onto machines with as little empty space as possible. With fixed groups, the packing is as good as the shapes you guessed months ago. Karpenter picks the shape after it has seen the pods.

Choose the **Cluster Autoscaler** when your cloud has no good Karpenter provider, when your workloads are steady and similar, or when policy requires fixed, pre-approved groups. Choose **Karpenter** when pod sizes vary, when you use Spot, when you maintain many node groups, or when node upgrades take too much of your time.

Do not let both manage the same pods. They would each add a node for one pending pod.

## How Karpenter works, step by step

Read the diagram from top to bottom. Note who binds the pod at the end: not Karpenter.

```mermaid
sequenceDiagram
  participant S as kube-scheduler
  participant A as API server
  participant K as Karpenter
  participant C as Cloud (EC2)
  participant N as New node
  S->>A: pod is Unschedulable
  A->>K: watch: a pod cannot be placed
  K->>K: batch pods, simulate placement
  K->>A: create NodeClaim
  K->>C: launch one of these instance types
  C->>N: machine boots with your image
  N->>A: kubelet registers the node
  S->>A: bind the pods to the node
```

1. **The scheduler fails.** It tries to place a pod, finds no node, and sets the pod's condition `PodScheduled=False` with reason `Unschedulable`.
2. **Karpenter batches.** It waits a short moment so that pods created together are handled together. The window closes after one second without a new pod, and after ten seconds at most (the `BATCH_IDLE_DURATION` and `BATCH_MAX_DURATION` settings).
3. **Scheduling simulation.** Karpenter runs its own copy of the scheduling rules: requests, node selectors, affinity, spread, taints, volume zones, plus the DaemonSets a new node would carry. It first checks whether existing or already starting nodes can take the pods. Only what is left needs a new node.
4. **NodeClaim.** For each node it wants, it creates a `NodeClaim` object: "I need one node with these constraints, from this list of instance types".
5. **Launch.** The cloud provider part of Karpenter asks EC2 for one instance from that list. EC2 picks using price and availability.
6. **Register.** The machine boots, its kubelet joins the cluster, and Karpenter links the Node object to the NodeClaim.
7. **Bind.** The ordinary scheduler places the pods. Karpenter never binds a pod itself.

Step 7 matters when you debug. Karpenter *simulates* where pods will go, but the scheduler decides. Another pod can take the space first, and then Karpenter computes again.

A NodeClaim moves through conditions you can read.

```mermaid
stateDiagram-v2
  [*] --> Created
  Created --> Launched: instance exists
  Launched --> Registered: node object appeared
  Registered --> Initialized: node Ready, resources reported, startup taints gone
  Initialized --> Draining: disruption chosen
  Draining --> Terminated: pods gone, instance deleted
  Terminated --> [*]
```

If a claim stops at `Launched` and never reaches `Registered`, the machine started but could not join: think network, IAM role or a broken image. Karpenter deletes such claims after a timeout and tries again.

## Be Karpenter

Now do the steps yourself. The browser cluster has two nodes, each with 10 CPUs and room for eight pods.

```setup
title: Start with a clean cluster
text: This deletes everything in the browser cluster, so the commands below behave as shown.
reset: true
```

```yaml file=web.yaml apply
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
spec:
  replicas: 4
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
          requests: {cpu: "4", memory: 48Mi}
          limits: {memory: 64Mi}
```

Each pod asks for 4 CPUs. The app uses almost nothing, but the scheduler only looks at the request.

```sh run
kubectl rollout status deploy/web --timeout=90s
kubectl get pods -o wide
```

Two pods per node. Each node has 2 CPUs left over.

```predict
Load rises and the autoscaler asks for 6 replicas. How many of the new pods start, and why?
---
None. A new pod needs 4 free CPUs on one node, and each node has only 2. The free 4 CPUs of the cluster are split in two pieces, and a pod cannot be split.
```

```sh run
kubectl scale deploy web --replicas=6
sleep 8
kubectl get pods
kubectl get events --field-selector reason=FailedScheduling
```

```output
web-675bdf86b4-ht58z   0/1     Pending   0          8s
web-675bdf86b4-slgzb   0/1     Pending   0          8s
...
0/2 nodes are available: 2 Insufficient cpu. preemption: 0/2 nodes are available: 2 No preemption victims found for incoming pod.
```

Read the pending pods the way Karpenter does: what does each one need, and why is it waiting?

```sh run
kubectl get pods --field-selector=status.phase=Pending -o jsonpath='{range .items[*]}{.metadata.name}{"  cpu="}{.spec.containers[0].resources.requests.cpu}{"  memory="}{.spec.containers[0].resources.requests.memory}{"  "}{.status.conditions[?(@.type=="PodScheduled")].reason}{"\n"}{end}'
```

```output
web-675bdf86b4-ht58z  cpu=4  memory=48Mi  Unschedulable
web-675bdf86b4-slgzb  cpu=4  memory=48Mi  Unschedulable
```

Now do the simulation. Two pods need 8 CPUs together. One 10 CPU node holds both. So one `NodeClaim`, not two. Add the node: this is the "launch and register" step.

```setup
title: A third node joins
text: This adds the node tab-3 to the running cluster. Nothing is deleted.
button: Add a node
nodes: 3
```

```sh run
kubectl rollout status deploy/web --timeout=90s
kubectl get pods -o wide
```

Both waiting pods landed on `tab-3`. You did not move them: the scheduler noticed the new node and bound them. Open the **Visualize** tab to see the pods spread over three nodes.

Karpenter labels every node it makes, so that you can tell where it came from. Do the same:

```sh run
kubectl label node tab-3 karpenter.sh/nodepool=default
kubectl get nodes -L karpenter.sh/nodepool
```

### What Karpenter reads from a pod

Karpenter never looks inside your program. Everything it knows about a pod is in the pod's fields.

| Pod field | Effect on the node Karpenter launches |
|---|---|
| `resources.requests` (CPU, memory, ephemeral storage, GPUs) | the size. All containers are added up |
| `nodeSelector` | the node must carry these labels, for example an architecture or a zone |
| `affinity.nodeAffinity` | the same, with more operators. *Preferred* rules are tried first and dropped if impossible |
| `affinity.podAffinity` and `podAntiAffinity` | how many nodes, and in which zones |
| `topologySpreadConstraints` | nodes in several zones or hosts, to keep the spread |
| `tolerations` | which tainted NodePools may be used |
| PersistentVolumeClaims | the zone of an existing disk |
| `priorityClassName` | what may be pushed out to make room (by the scheduler) |

You can ask for these yourself. This prints the constraints of every pod:

```sh run
kubectl get pods -o jsonpath='{range .items[*]}{.metadata.name}{"  requests="}{.spec.containers[*].resources.requests}{"  selector="}{.spec.nodeSelector}{"  spread="}{.spec.topologySpreadConstraints}{"\n"}{end}'
```

**Missing requests break everything.** A pod with no CPU or memory request counts as zero. Karpenter believes a hundred of them fit on a tiny node. The node then runs out of memory, pods are killed, and no new node is added because nothing is Pending. Set requests on every container, and use a `LimitRange` (see [[resources]]) to give a default to the ones people forget.

**DaemonSet overhead.** A **DaemonSet** runs one pod on every node (log agent, network agent). Their requests are used up before your pods arrive. Karpenter adds them to its size calculation. This favours fewer, larger nodes when the agents are heavy: ten small nodes pay the agents ten times.

### A selector that nothing matches

Some pods ask for a particular kind of node. Here, one wants cheap interruptible capacity:

```yaml file=picky.yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: picky
spec:
  replicas: 1
  selector:
    matchLabels: {app: picky}
  template:
    metadata:
      labels: {app: picky}
    spec:
      nodeSelector:
        karpenter.sh/capacity-type: spot
      containers:
      - name: app
        image: bootcamp/app:v1
        resources:
          requests: {cpu: "1", memory: 48Mi}
          limits: {memory: 64Mi}
```

```sh run
kubectl apply -f picky.yaml
sleep 8
kubectl get pods -l app=picky
kubectl get events --field-selector reason=FailedScheduling
```

The event for the `picky` pod says it did not match the node selector. There is plenty of CPU free. No node carries the label `karpenter.sh/capacity-type=spot`. Karpenter would launch a Spot node, because it knows that label and can satisfy it. You play that part in this task.

```task id=kp-spot
title: Provide Spot capacity for `picky`
text: |
  Treat `tab-3` as the Spot node that Karpenter just launched: give it the label that the pod `picky` asks for, so that it runs there. Do not change the Deployment.
test: |
  [ "$(kubectl get node tab-3 -o jsonpath='{.metadata.labels.karpenter\.sh/capacity-type}')" = "spot" ] && [ "$(kubectl get deploy picky -o jsonpath='{.status.readyReplicas}')" = "1" ]
hint: |
  `kubectl label node` with the key and value from the pod's `nodeSelector`.
solution: |
  kubectl label node tab-3 karpenter.sh/capacity-type=spot
  kubectl rollout status deploy/picky --timeout=90s
```

### Break it: a pod that no machine can hold

```predict
A pod asks for 12 CPUs. Your nodes have 10. You keep adding 10 CPU nodes. When does it start?
---
Never. More of the same size does not help. Karpenter would log that no instance type met the requirements, and it would launch nothing.
```

```yaml file=whale.yaml
apiVersion: v1
kind: Pod
metadata:
  name: whale
  labels: {app: whale}
spec:
  containers:
  - name: app
    image: bootcamp/app:v1
    resources:
      requests: {cpu: "12", memory: 48Mi}
      limits: {memory: 64Mi}
```

```sh run
kubectl apply -f whale.yaml
sleep 8
kubectl get pods -l app=whale
kubectl get events --field-selector reason=FailedScheduling
kubectl delete pod whale
```

The event for `whale` counts three nodes, all with `Insufficient cpu`. In a real cluster the same happens when a NodePool allows only sizes that are too small, or when a pod's selector and the NodePool contradict each other. The pod stays Pending and you pay nothing, which makes it easy to miss. Alert on pods that are Pending for more than a few minutes.

## NodePool: the rules for new nodes

A **NodePool** says which nodes Karpenter may create for you and how it may treat them. Without at least one NodePool, Karpenter does nothing.

The diagram shows how the three objects you will meet point at each other.

```mermaid
flowchart LR
  np["NodePool<br/>what and how much"] -->|nodeClassRef| nc["EC2NodeClass<br/>cloud details"]
  np -->|creates| claim["NodeClaim<br/>one wanted node"]
  claim --> inst["Instance"]
  claim --> node["Node"]
```

The browser cluster has no Karpenter, so it does not know the kind `NodePool`. A **CustomResourceDefinition** (CRD, see [[operators-crds]]) can teach the API server the name. This one checks nothing, and no controller acts on it. It lets you practise writing and reading the object.

```yaml file=nodepool-crd.yaml apply
apiVersion: apiextensions.k8s.io/v1
kind: CustomResourceDefinition
metadata:
  name: nodepools.karpenter.sh
spec:
  group: karpenter.sh
  scope: Cluster
  names: {plural: nodepools, singular: nodepool, kind: NodePool}
  versions:
  - name: v1
    served: true
    storage: true
    schema:
      openAPIV3Schema:
        type: object
        x-kubernetes-preserve-unknown-fields: true
    additionalPrinterColumns:
    - {name: CPU-Limit, type: string, jsonPath: .spec.limits.cpu}
    - {name: Weight, type: integer, jsonPath: .spec.weight}
```

The NodePool below has the shape of the real one. Read it before you apply it; the tables after it explain each part.

```yaml file=nodepool.yaml
apiVersion: karpenter.sh/v1
kind: NodePool
metadata:
  name: default
spec:
  weight: 10                       # higher is tried first
  limits:                          # stop creating nodes past these totals
    cpu: "100"
    memory: 400Gi
  disruption:
    consolidationPolicy: WhenEmptyOrUnderutilized
    consolidateAfter: 5m           # leave a node alone for 5m after its pods change
    budgets:
    - nodes: "10%"                 # at most 10% of nodes disrupted at once
    - nodes: "0"                   # none at all during working hours (UTC)
      schedule: "0 9 * * mon-fri"
      duration: 8h
      reasons: ["Drifted", "Underutilized"]
  template:                        # every node from this pool looks like this
    metadata:
      labels:
        billing-team: shop
    spec:
      nodeClassRef:
        group: karpenter.k8s.aws
        kind: EC2NodeClass
        name: default
      expireAfter: 720h            # replace a node after 30 days
      terminationGracePeriod: 24h  # the longest a drain may take
      requirements:
      - key: karpenter.k8s.aws/instance-category
        operator: In
        values: ["c", "m", "r"]
      - key: karpenter.k8s.aws/instance-generation
        operator: Gt
        values: ["3"]
      - key: kubernetes.io/arch
        operator: In
        values: ["amd64", "arm64"]
      - key: kubernetes.io/os
        operator: In
        values: ["linux"]
      - key: karpenter.sh/capacity-type
        operator: In
        values: ["spot", "on-demand"]
      - key: topology.kubernetes.io/zone
        operator: In
        values: ["eu-west-1a", "eu-west-1b", "eu-west-1c"]
```

```sh run
kubectl wait --for=condition=Established crd/nodepools.karpenter.sh --timeout=60s
kubectl apply -f nodepool.yaml
kubectl get nodepools
```

### Requirements

A **requirement** is a label key, an operator and values. The operators are `In`, `NotIn`, `Exists`, `DoesNotExist`, `Gt`, `Lt`, `Gte` and `Lte`.

| Key | Meaning | Example values |
|---|---|---|
| `karpenter.k8s.aws/instance-category` | the letter of the family | `c` compute, `m` general, `r` memory |
| `karpenter.k8s.aws/instance-family` | family | `m6i`, `c7g` |
| `karpenter.k8s.aws/instance-generation` | newer is usually better value | `Gt 3` |
| `karpenter.k8s.aws/instance-cpu` | number of vCPUs | `4`, `8`, `16` |
| `node.kubernetes.io/instance-type` | exact type | `m6i.xlarge` |
| `kubernetes.io/arch` | processor architecture | `amd64`, `arm64` |
| `karpenter.sh/capacity-type` | how you buy it | `spot`, `on-demand`, `reserved` |
| `topology.kubernetes.io/zone` | availability zone | `eu-west-1a` |

A pod's own constraints are **added** to these. A node is possible only where the two overlap. If a pod asks for `eu-west-1d` and the pool lists only a, b and c, nothing is launched.

> [!TIP]
> Restrict as little as you can. Every excluded type removes a chance to find capacity or a better price. Exclude what you have a reason to exclude: very old generations, sizes too small to hold your DaemonSets, architectures you have not built images for.

Requirements may also carry `minValues`, which demands a minimum variety ("consider at least 5 families"). It keeps Spot launches flexible.

`arm64` needs images built for both architectures (see [[containers]]). If you allow `arm64` and ship an `amd64`-only image, the pod lands on an ARM node and fails to start. Karpenter cannot read your image.

### Template settings

| Field | What it does |
|---|---|
| `metadata.labels`, `annotations` | copied to every node of the pool |
| `taints` | only pods that tolerate them may use these nodes, and only such pods cause a launch |
| `startupTaints` | temporary taints that an agent removes when the node is ready (for example a network agent). Pods need not tolerate them |
| `expireAfter` | maximum age of a node. Default `720h`; `Never` switches it off |
| `terminationGracePeriod` | after this long in draining, remaining pods are deleted anyway |

### Limits and weight

`limits` is a cost brake. Karpenter adds up the CPU and memory of the pool's nodes and stops launching when a new node would pass the limit. There is **no limit by default**: a bug that creates thousands of pods then creates hundreds of machines. When the limit is reached, pods stay Pending, and the NodePool status and Karpenter's events say why.

When several pools could take a pod, the highest `weight` is tried first, and the next one if it cannot serve (for example, its limit is reached). Either give pools weights or make them exclusive with taints and requirements, so that you can predict which one is used.

```task id=kp-nodepool
title: A NodePool for batch work
text: |
  Write and apply a NodePool named `batch` (any NodeClass name). It must allow only `spot` capacity, taint its nodes `workload=batch:NoSchedule`, and stop at 40 CPUs in total.
test: |
  [ "$(kubectl get nodepool batch -o jsonpath='{.spec.limits.cpu}')" = "40" ] && [ "$(kubectl get nodepool batch -o jsonpath='{.spec.template.spec.taints[?(@.key=="workload")].effect}')" = "NoSchedule" ] && [ "$(kubectl get nodepool batch -o jsonpath='{.spec.template.spec.requirements[?(@.key=="karpenter.sh/capacity-type")].values[*]}')" = "spot" ]
hint: |
  Copy `nodepool.yaml` in `vi` and keep what you need: `limits`, `template.spec.taints` and one requirement.
solution: |
  printf '%s\n' 'apiVersion: karpenter.sh/v1' 'kind: NodePool' 'metadata: {name: batch}' 'spec:' '  limits: {cpu: "40"}' '  template:' '    spec:' '      nodeClassRef: {group: karpenter.k8s.aws, kind: EC2NodeClass, name: default}' '      taints: [{key: workload, value: batch, effect: NoSchedule}]' '      requirements:' '      - {key: karpenter.sh/capacity-type, operator: In, values: ["spot"]}' > batch.yaml
  kubectl apply -f batch.yaml
```

## EC2NodeClass: the AWS details

The NodePool is cloud neutral. The **EC2NodeClass** holds what only AWS knows: which disk image, which network, which IAM role. Several NodePools may share one.

```yaml file=nodeclass.yaml local
apiVersion: karpenter.k8s.aws/v1
kind: EC2NodeClass
metadata:
  name: default
spec:
  # the IAM role the machines run with
  role: KarpenterNodeRole-karpenter-lab

  # which disk image (AMI). Pin a version in production.
  amiSelectorTerms:
  - alias: al2023@v20260101        # replace with a version that exists in your region

  # where the machines go, found by tags
  subnetSelectorTerms:
  - tags:
      karpenter.sh/discovery: karpenter-lab
  securityGroupSelectorTerms:
  - tags:
      karpenter.sh/discovery: karpenter-lab

  blockDeviceMappings:
  - deviceName: /dev/xvda
    ebs:
      volumeSize: 50Gi
      volumeType: gp3
      encrypted: true

  metadataOptions:
    httpEndpoint: enabled
    httpTokens: required           # IMDSv2 only
    httpPutResponseHopLimit: 1     # ordinary pods cannot reach the node's credentials

  # propagated to the EC2 resources, for the bill
  tags:
    team: shop
```

**AMI selection.** An **AMI** (Amazon Machine Image) is the disk a machine boots from. `amiSelectorTerms` finds it by `alias` (an EKS image family and version, such as `al2023@...` or `bottlerocket@...`), by `id`, by `name` or by `tags`. `alias: al2023@latest` works, but then a new image from AWS replaces your nodes on a day you did not choose, without having been tested. Pin a version, test the next one in a staging cluster, then change the value. Changing it replaces the nodes, gradually (see drift below).

**Subnets and security groups** are chosen by tags or IDs. Within one term all conditions must match; several terms are alternatives. Among the subnets of a zone, Karpenter takes the one with most free IP addresses. All matching security groups are attached.

**Role or instance profile.** Give `role` and Karpenter creates the instance profile. Give `instanceProfile` if you manage it yourself (needed in VPCs without internet access). Set exactly one.

**Block devices.** The default root volume for Amazon Linux 2023 is 20 GiB. Container images and logs fill that quickly, and a full disk makes the kubelet evict pods.

**Metadata options.** The **instance metadata service** hands out the node role's credentials to anything on the machine that can reach it. A hop limit of 1 keeps ordinary pods out. These are also the defaults; write them so that nobody changes them by accident.

**User data** is a script or configuration run at boot (`spec.userData`). Karpenter merges it with the bootstrap settings it generates. Use it sparingly: it is untested code that runs on every new node. There is also `spec.kubelet` for kubelet settings such as `maxPods` and reserved resources.

Check that the class resolved what you meant before you rely on it:

```sh local
kubectl get ec2nodeclass default -o jsonpath='{.status.subnets}{"\n"}{.status.securityGroups}{"\n"}{.status.amis}{"\n"}'
kubectl get ec2nodeclass default -o jsonpath='{range .status.conditions[*]}{.type}={.status} {.message}{"\n"}{end}'
```

A NodeClass that is not `Ready` launches nothing.

## NodeClaim: one node, from wish to machine

You do not write **NodeClaims**. Karpenter creates one for each node, and you read them to debug. Its `spec` is immutable.

```sh local
kubectl get nodeclaims
kubectl describe nodeclaim default-abcde
```

```text
NAME            TYPE          ZONE         NODE                                   READY   AGE
default-abcde   c7g.2xlarge   eu-west-1b   ip-192-0-2-10.eu-west-1.compute.internal   True    7m
```

In the description, look for these:

| Part | Tells you |
|---|---|
| `spec.requirements` | the final constraints, with the list of instance types Karpenter offered to EC2 |
| `spec.resources.requests` | what the pods it was made for ask |
| `status.providerID` | the EC2 instance |
| `status.conditions` | `Launched`, `Registered`, `Initialized`, `Ready`, and later `Drifted` or `Consolidatable` |
| Events | `DisruptionBlocked` and its reason |

Deleting a NodeClaim (or its Node) makes Karpenter drain the node and terminate the instance. That is the clean way to remove one by hand.

## Disruption: how nodes leave

Karpenter calls removing or replacing a node **disruption**. It is where the savings come from and where most production surprises come from.

Some methods are **graceful**: Karpenter chooses the moment, starts a replacement first when one is needed, and obeys your budgets. Others are **forceful**: something is going to happen whether you like it or not.

| Method | Trigger | Kind | Limited by budgets |
|---|---|---|---|
| Consolidation | the node is empty or could be replaced by something cheaper | graceful | yes |
| Drift | the node no longer matches the NodePool or NodeClass | graceful | yes |
| Node auto repair (alpha) | the node reports it is unhealthy | graceful | yes (reason `Unhealthy`) |
| Expiration | the node is older than `expireAfter` | forceful | no |
| Interruption | AWS will take the instance away | forceful | no |
| Manual delete | you delete the Node or NodeClaim | forceful | no |

Every one of them drains the node in the same way. Follow the path.

```mermaid
flowchart TD
  pick["Pick a node"] --> sim["Simulate: where do its pods go?"]
  sim --> taint["Taint it:<br/>karpenter.sh/disrupted:NoSchedule"]
  taint --> repl["Launch a replacement if needed,<br/>wait until ready"]
  repl --> drain["Evict pods<br/>(PDBs respected)"]
  drain --> del["Terminate instance,<br/>remove Node object"]
```

### Consolidation

Three settings of `consolidationPolicy`:

| Policy | Considers | Use when |
|---|---|---|
| `WhenEmpty` | only nodes with no pods of yours (DaemonSet pods do not count) | moving pods is expensive |
| `Balanced` | nodes where the saving is large compared with the pods moved | you want most of the saving with less churn |
| `WhenEmptyOrUnderutilized` (default) | any node that could be removed or made cheaper | cost matters most and apps restart well |

It acts in two ways. **Delete**: the pods fit in the free room of other nodes, so the node just goes. **Replace**: the pods would fit on the others plus one cheaper node, so Karpenter starts that node and then drains the old one. It can merge several nodes into one.

`consolidateAfter` is a quiet period: the timer restarts whenever a pod is added to or removed from the node. The default is `0s`, which is eager. Workloads that scale up and down every few minutes then cause constant node churn. Start with some minutes. `Never` switches consolidation off.

Why is that half empty node still there? Karpenter tells you with `Unconsolidatable` events: a PDB, a `do-not-disrupt` pod, no cheaper option, or pods that cannot move because of affinity or spread. **Preferred** anti-affinity and spread also hold nodes back, because Karpenter tries to keep satisfying them.

When choosing between nodes, Karpenter prefers the ones whose removal disrupts least: fewer pods, lower priority, closer to expiry, lower disruption cost. You can set the cost per pod with the annotation `karpenter.sh/disruption-cost` (alpha): higher means "move me last".

For Spot nodes, Karpenter deletes by default but does not *replace* a Spot node with a cheaper Spot node unless you enable the `SpotToSpotConsolidation` feature, and even then it wants at least 15 candidate types for a one-to-one swap. Always chasing the cheapest Spot machine leads to the one most likely to be taken back.

### Drift

A node **drifts** when what it was built from no longer matches what you ask for now. It is the same idea as a Deployment whose pod template changed (see [[deployments]]).

Examples: you change a taint, label or requirement in the NodePool so that the node no longer complies; you change the AMI, subnets or security groups in the NodeClass; `alias: ...@latest` resolves to a newer image. Karpenter marks the NodeClaim `Drifted` and replaces the nodes, as fast as the budgets allow.

Changing `weight`, `limits` or `disruption` does **not** drift nodes: they guide Karpenter's decisions and are not properties of a machine.

> [!TIP]
> Drift is your node upgrade tool. To patch the operating system or move to a new Kubernetes version's image, change the AMI version and let drift roll through, one budgeted batch at a time. See [[cluster-operations]].

### Expiration

After `expireAfter`, the node is drained. This limits how long a machine can carry old packages or a slow leak. It is **forceful**: budgets do not delay it, and Karpenter does not wait for a replacement before it starts draining. Nodes created together expire together, so spread your workloads and give them disruption budgets.

### Interruption

A **Spot instance** is spare capacity that AWS sells at a large discount and takes back with about **two minutes** of warning. AWS also announces maintenance of hardware and instances that are stopping.

Karpenter learns of these through an **SQS queue** (a message queue of AWS): AWS sends the events to EventBridge, which forwards them into the queue, which Karpenter reads.

```mermaid
sequenceDiagram
  participant E as EC2
  participant Q as SQS queue
  participant K as Karpenter
  participant N as Old node
  participant R as New node
  E->>Q: Spot interruption warning (2 min)
  K->>Q: read message
  K->>N: taint and drain
  K->>E: launch replacement
  E->>R: boot and join
  E->>N: instance reclaimed
```

Without the queue (the `interruptionQueue` setting), nodes simply disappear and pods die without a drain. Two minutes is the budget for everything: your app's `terminationGracePeriodSeconds` should be well below it (see [[probes-and-lifecycle]]). AWS also sends earlier "rebalance recommendations"; Karpenter reports them as events but does not drain for them.

### Node auto repair

With the alpha feature gate `NodeRepair`, Karpenter replaces nodes whose conditions say they are broken (not ready for too long, failing hardware). The conditions come from the kubelet and from a node monitoring agent that you install. A safety rule stops repair when more than 20% of a pool is unhealthy, because then the cause is shared (a bad image, a zone problem) and new nodes would not help.

## What limits disruption

Four tools. Use them together.

**1. PodDisruptionBudget (PDB).** It states how many pods of a set must stay available (see [[scheduling]]). Karpenter drains through the eviction API, so it obeys PDBs, and it does not even choose a node where a PDB allows zero evictions. A PDB with `maxUnavailable: 0`, or `minAvailable` equal to the replica count, pins its nodes forever.

**2. `karpenter.sh/do-not-disrupt`.** An annotation on a pod, a node or a NodeClaim. On a pod it blocks consolidation of that pod's node, and drift too unless a `terminationGracePeriod` is set. The value may be `"true"` or a duration such as `"4h"` counted from the pod's start, which suits batch jobs:

```yaml
metadata:
  annotations:
    karpenter.sh/do-not-disrupt: "4h"
```

It does **not** stop expiration, interruption or manual deletion from happening. It does make an expired node wait in a half drained state.

**3. `terminationGracePeriod`** on the NodePool is the upper bound that beats the two above. After it, remaining pods are deleted. It also makes drift go ahead on nodes with blocking PDBs, so that a security patch cannot be blocked forever. The longest a node can live is about `expireAfter` plus `terminationGracePeriod`. Set it whenever you use `do-not-disrupt` with expiry.

**4. Disruption budgets** on the NodePool limit how many nodes are disrupted at once by the graceful methods. The default is `10%`.

```yaml
disruption:
  budgets:
  - nodes: "20%"
    reasons: ["Empty", "Drifted"]
  - nodes: "5"                      # never more than 5 nodes, for any of the default reasons
  - nodes: "0"                      # freeze during business hours, UTC
    schedule: "0 9 * * mon-fri"
    duration: 8h
    reasons: ["Underutilized", "Drifted"]
```

All budgets that are active at a moment apply, and the **smallest** wins. Percentages round up. `schedule` is a cron expression in UTC and needs a `duration`. Since 1.16, a budget without `reasons` covers `Empty`, `Drifted` and `Underutilized`, and no longer node repair; add `Unhealthy` to limit that too. Budgets do not hold back expiration or interruption.

## Be the consolidator

The load is over. Scale down, then remove the node you no longer need. `picky` goes too.

```predict
`web` has 6 replicas on 3 nodes. You scale to 3. Which nodes can you now remove?
---
Three pods need 12 CPUs, so two nodes are enough (two pods fit on each). But the pods left are probably spread one per node. Nothing is empty: to free a node, a pod must be moved.
```

```sh run
kubectl delete deploy picky
kubectl scale deploy web --replicas=3
kubectl rollout status deploy/web --timeout=90s
kubectl get pods -o wide
```

A careless team protects the app like this:

```sh run
kubectl create poddisruptionbudget web --selector=app=web --min-available=3
kubectl get pdb
```

`ALLOWED DISRUPTIONS` is 0. Now try to empty `tab-3`, the newest node.

```sh run fails
kubectl drain tab-3 --ignore-daemonsets --timeout=20s
```

```output
node/tab-3 cordoned
evicting pod default/web-675bdf86b4-ls8s8
error when evicting pods/"web-675bdf86b4-ls8s8" -n "default" (will retry after 5s): Cannot evict pod as it would violate the pod's disruption budget.
...
```

`drain` first **cordons** the node (no new pods), then asks to evict each pod. The API refuses. Karpenter would not even have chosen this node: it would leave you paying for it and record an `Unconsolidatable` event.

```task id=kp-consolidate
title: Empty `tab-3` without dropping below two pods
text: |
  Change the budget so that `web` must keep at least 2 pods available, then drain `tab-3`. All 3 `web` pods must be ready again on the other nodes.
test: |
  [ "$(kubectl get pdb web -o jsonpath='{.spec.minAvailable}')" = "2" ] && [ "$(kubectl get node tab-3 -o jsonpath='{.spec.unschedulable}')" = "true" ] && [ "$(kubectl get pods -l app=web -o jsonpath='{range .items[*]}{.spec.nodeName}{"\n"}{end}' | grep -c tab-3)" = "0" ] && [ "$(kubectl get deploy web -o jsonpath='{.status.readyReplicas}')" = "3" ]
hint: |
  `kubectl patch pdb web` on `spec.minAvailable`, then the same drain command.
solution: |
  kubectl patch pdb web -p '{"spec":{"minAvailable":2}}'
  kubectl drain tab-3 --ignore-daemonsets --timeout=60s
  kubectl rollout status deploy/web --timeout=90s
```

The node is empty. Karpenter would now terminate the instance and delete the Node object. Do the same:

```setup
title: The instance is terminated
text: This removes the node tab-3. The rest of the cluster stays.
button: Remove the node
```

```sh run
kubectl get nodes
kubectl get pods -o wide
```

You just did consolidation: simulate, cordon, drain with budgets respected, terminate.

## Spot and on-demand

| Capacity type | What it is | Price | Can be taken away |
|---|---|---|---|
| `on-demand` | pay per second, no promise from you | full | no |
| `spot` | spare capacity | usually much cheaper | yes, with about 2 minutes of notice |
| `reserved` | capacity you reserved in advance (capacity reservations and blocks) | paid whether used or not | no |

A savings plan or reserved instance is a billing discount, not a capacity type: it applies by itself to matching on-demand machines.

When a pool allows several types, Karpenter tries `reserved` first, then `spot`, then `on-demand`. If EC2 says a type and zone has no capacity, Karpenter remembers that for a few minutes and picks another offer.

```mermaid
flowchart TD
  pending["Pending pods"] --> res{"Reserved<br/>capacity free?"}
  res -->|yes| useR["Use the reservation"]
  res -->|no| spot{"Spot offer<br/>available?"}
  spot -->|yes| useS["Launch Spot"]
  spot -->|no| od{"Pool allows<br/>on-demand?"}
  od -->|yes| useO["Launch on-demand"]
  od -->|no| wait["Pods stay Pending"]
```

**Diversify.** Each instance type in each zone is its own pool of spare capacity. A request that lists many types and several zones rarely fails and rarely loses everything at once. A pool that allows only one type gives up the main protection Spot has. EC2 chooses by a mix of price and how likely interruption is (`price-capacity-optimized`), so it is not always the very cheapest.

| Suits Spot | Keep on on-demand |
|---|---|
| stateless services with several replicas | a single replica of anything |
| queue workers that retry a message ([[keda]]) | databases and other stateful sets |
| CI jobs, batch work with checkpoints | long jobs that cannot resume |
| test environments | your cluster's critical add-ons |

To keep some replicas on on-demand, spread over the capacity type:

```yaml
topologySpreadConstraints:
- maxSkew: 1
  topologyKey: karpenter.sh/capacity-type
  whenUnsatisfiable: DoNotSchedule
  labelSelector:
    matchLabels: {app: api}
```

This gives about half and half. Other ratios need two NodePools that carry an extra label of your own, with more values in the Spot pool, and a spread over that label.

## Design choices

### One NodePool or several

Start with **one**. A single broad pool packs better than many narrow ones, because any pod can share any node. Add a pool only for a real difference:

```mermaid
flowchart LR
  pods["Pending pods"] --> gen["general<br/>weight 10, Spot and on-demand"]
  pods -->|"tolerates gpu taint"| gpu["gpu<br/>GPU families, tainted"]
  pods -->|"tolerates team taint"| team["payments<br/>own limit, on-demand only"]
  gen --> cls["EC2NodeClass default"]
  gpu --> cls2["EC2NodeClass gpu"]
  team --> cls
```

| Reason | How |
|---|---|
| GPU machines are costly | a tainted pool, so that only pods that tolerate it can cause one |
| A team needs its own cost cap or isolation | a tainted pool with its own `limits` and `tags` |
| ARM for some services | allow `arm64` in the pool; services with multi-arch images pick it up, or select it with `nodeSelector` |
| Critical add-ons must not move | a pool with `on-demand` and `WhenEmpty`, or a small fixed node group |
| Use a discount you already bought | a high `weight` pool limited to the types it covers, capped by `limits`, with a general pool below |

### Where Karpenter itself runs

Karpenter is a Deployment (two replicas by default, one active). It must not run on a node it manages: it could consolidate its own node, and if all its nodes are gone, nothing can create new ones. Run it on a small **managed node group** (for example two machines in two zones) or on Fargate (AWS's way to run a pod without managing a node). The chart's default node affinity already keeps it off Karpenter nodes.

### Headroom: spare room on purpose

A new node takes a minute or more to become useful. **Headroom** is capacity that is already there. The common trick is **placeholder pods**: pods that do nothing, request the size you want to keep free, and have a priority lower than everything else. A real pod that needs the room **preempts** them (the scheduler removes the lower priority pod). The placeholder becomes Pending, and Karpenter adds a node for it, ahead of the next need.

```mermaid
flowchart TD
  full["Node holds real pods<br/>and one placeholder"] --> need["A real pod arrives"]
  need --> pre["Scheduler preempts<br/>the placeholder"]
  pre --> now["Real pod starts at once"]
  pre --> pend["Placeholder is Pending"]
  pend --> kp["Karpenter adds a node"]
  kp --> refill["Headroom is back"]
```

Right now `web` has 3 pods on 2 nodes, so there is room for exactly one more pod of that size.

```task id=kp-headroom
title: Hold room for one pod with a placeholder
text: |
  Create a PriorityClass `placeholder` with value `-10`. Create a Deployment `headroom` with one replica of `busybox:1.37` that only sleeps, uses that priority class, and requests 4 CPUs and 16Mi of memory (limit 48Mi). It must be running.
test: |
  [ "$(kubectl get priorityclass placeholder -o jsonpath='{.value}')" = "-10" ] && [ "$(kubectl get deploy headroom -o jsonpath='{.spec.template.spec.priorityClassName} {.spec.template.spec.containers[0].resources.requests.cpu} {.status.readyReplicas}')" = "placeholder 4 1" ]
hint: |
  `kubectl create priorityclass placeholder --value=-10`. Create the Deployment with `-- sleep 1000000`, then patch `priorityClassName` and set the resources.
solution: |
  kubectl create priorityclass placeholder --value=-10
  kubectl create deployment headroom --image=busybox:1.37 -- sleep 1000000
  kubectl patch deploy headroom -p '{"spec":{"template":{"spec":{"priorityClassName":"placeholder"}}}}'
  kubectl set resources deploy/headroom --requests=cpu=4,memory=16Mi --limits=memory=48Mi
  kubectl rollout status deploy/headroom --timeout=90s
```

```predict
You scale `web` from 3 to 4. Which pod is pushed out, and what would Karpenter do next?
---
The placeholder. Its priority is -10, lower than the default of 0. `web` gets its room at once, the new placeholder is Pending, and Karpenter would add a node for it.
```

```sh run
kubectl scale deploy web --replicas=4
kubectl rollout status deploy/web --timeout=90s
kubectl get pods
kubectl get events --field-selector reason=Preempted
```

Headroom costs money all the time. Size it from how fast your load grows during the minute or two a node needs. Karpenter also has an alpha or beta `CapacityBuffer` feature, depending on your version, that keeps spare room without real pods; check its status before you rely on it.

```sh run
kubectl delete deploy web headroom
kubectl delete pdb web
kubectl delete priorityclass placeholder
```

## Installing on EKS

This section follows the official "Getting Started" guide. Its files are in the `lab/karpenter/` folder of the course repository.

> [!WARNING]
> **This costs money from the first command.** An EKS control plane, two EC2 machines, a NAT gateway and every node Karpenter launches are billed by the hour. Left running for a month, such a lab costs a few hundred US dollars. Use a sandbox account, set a budget alert first, and delete everything the same day. These commands are never run by the course's checks.

Karpenter needs five things from AWS. The diagram shows who uses which.

```mermaid
flowchart LR
  kp["Karpenter pod"] -->|"Pod Identity"| crole["Controller IAM role"]
  crole -->|"launch, terminate"| ec2["EC2 instances"]
  crole -->|read| q["Interruption queue (SQS)"]
  ec2 -->|assume| nrole["Node IAM role"]
  nrole -->|"access entry or aws-auth"| api["Cluster API"]
  kp -->|"tag discovery"| net["Subnets and<br/>security groups"]
```

1. **A node role.** What the machines run as: the usual worker node policies.
2. **A way for those nodes to join.** An EKS access entry of type `EC2_LINUX`, or a mapping in the `aws-auth` ConfigMap (the guide uses the latter through `eksctl`).
3. **A controller role.** Permission to launch and delete instances, limited by tags. The pod gets it through **EKS Pod Identity** (an EKS feature that gives a ServiceAccount an IAM role), or through **IRSA** (IAM Roles for Service Accounts, the older way, using the cluster's OIDC provider). See [[eks-identity]].
4. **Discovery tags** `karpenter.sh/discovery: <cluster>` on the subnets and security groups.
5. **The interruption queue** and the EventBridge rules that feed it.

The guide creates the roles, policies and queue with one CloudFormation template (AWS's own way to declare resources), and the cluster with `eksctl`.

```sh local
export CLUSTER_NAME=karpenter-lab
export AWS_DEFAULT_REGION=eu-west-1
export KARPENTER_VERSION=1.16.0
export KUBECONFIG="$HOME/.kube/karpenter-lab.conf"    # keep your other clusters out of reach

curl -fsSL "https://raw.githubusercontent.com/aws/karpenter-provider-aws/v${KARPENTER_VERSION}/website/content/en/preview/getting-started/getting-started-with-karpenter/cloudformation.yaml" -o cloudformation.yaml
aws cloudformation deploy --stack-name "Karpenter-${CLUSTER_NAME}" \
  --template-file cloudformation.yaml --capabilities CAPABILITY_NAMED_IAM \
  --parameter-overrides "ClusterName=${CLUSTER_NAME}"

./create-cluster.sh     # eksctl, with the Pod Identity association; see lab/karpenter/
aws iam create-service-linked-role --aws-service-name spot.amazonaws.com || true   # once per account
```

The Spot line fails with "already taken" if the account has used Spot before; that is fine. Then install the chart from AWS's public registry:

```sh local
helm registry logout public.ecr.aws || true
helm upgrade --install karpenter oci://public.ecr.aws/karpenter/karpenter \
  --version "${KARPENTER_VERSION}" --namespace kube-system \
  --set "settings.clusterName=${CLUSTER_NAME}" \
  --set "settings.interruptionQueue=${CLUSTER_NAME}" \
  --set controller.resources.requests.cpu=1 \
  --set controller.resources.requests.memory=1Gi \
  --set controller.resources.limits.cpu=1 \
  --set controller.resources.limits.memory=1Gi \
  --wait
```

Then apply the NodeClass and NodePool, and try it:

```sh local
kubectl apply -f nodeclass.yaml -f nodepool-default.yaml
kubectl apply -f inflate.yaml            # pause pods that each request 1 CPU
kubectl scale deployment inflate --replicas=5
kubectl get nodeclaims -w                # Ctrl-C to leave
kubectl logs -f -n kube-system -l app.kubernetes.io/name=karpenter -c controller
kubectl scale deployment inflate --replicas=0    # watch consolidation remove the node
```

Delete the lab in the right order: Karpenter's nodes first, while Karpenter still runs, then the rest. `lab/karpenter/destroy.sh` does this.

> [!TIP]
> Set the kube-scheduler to prefer full nodes (the `MostAllocated` scoring strategy) if your EKS setup allows it. The default spreads pods out, which leaves half empty nodes for Karpenter to clean up afterwards.

### EKS Auto Mode: Karpenter run for you

**EKS Auto Mode** is a cluster option in which AWS runs the node autoscaling (built on Karpenter), and also manages networking, load balancing and storage drivers. You still write `NodePool` objects, but the class is `NodeClass` in the group `eks.amazonaws.com`, and the instance labels start with `eks.amazonaws.com/`. Nodes live at most 21 days, and you cannot log in to them.

| | Karpenter you install | EKS Auto Mode |
|---|---|---|
| Who upgrades the controller | you | AWS |
| Node image and access | your choice | fixed by AWS |
| Built-in pools | none | `system` and `general-purpose`, which you can only turn on or off |
| Cost | EC2 only | EC2 plus a management fee per instance |

Pick it when you want less to operate and can accept AWS's choices. See [[eks-production]].

### Other clouds

On Azure, AKS offers **node auto-provisioning**, built on Karpenter, with its own `AKSNodeClass`. Providers for other clouds and for Cluster API exist, with differing maturity. The `NodePool` and `NodeClaim` objects are the same everywhere; only the NodeClass differs.

## Operating Karpenter

### What to watch

Karpenter serves Prometheus metrics on port 8080 (see [[observability]]).

| Question | Metric or event |
|---|---|
| How long do pods wait to run? | `karpenter_pods_startup_duration_seconds` |
| Are pods stuck? | `karpenter_scheduler_unschedulable_pods_count` |
| How many nodes are made and removed? | `karpenter_nodeclaims_created_total`, `karpenter_nodeclaims_terminated_total` |
| Why are they disrupted? | `karpenter_voluntary_disruption_decisions_total` |
| Are we near a limit? | `karpenter_nodepools_usage` against `karpenter_nodepools_limit` |
| Is the cloud refusing? | `karpenter_cloudprovider_errors_total` |
| Are interruptions handled? | `karpenter_interruption_received_messages_total` |

```sh local
kubectl get events -A --field-selector source=karpenter --sort-by=.lastTimestamp
kubectl describe node <name>        # look for Unconsolidatable and DisruptionBlocked
kubectl logs -n kube-system -l app.kubernetes.io/name=karpenter -c controller --tail=100
```

Good alerts: pods Pending longer than 10 minutes, a pool above 80% of its limit, cloud provider errors rising, and a sudden jump in nodes created per hour (churn).

### Upgrades

1. Read the upgrade guide for every version you pass. Minor releases can change defaults.
2. Check the compatibility table: your Kubernetes version may require a newer Karpenter. Upgrade Karpenter **before** the cluster.
3. Upgrade the CRDs too. Helm does not update CRDs that it installed from the `crds` folder of a chart, so the project publishes a separate `karpenter-crd` chart.
4. Compare the new controller IAM policy with yours. New features need new permissions.
5. Use `helm upgrade --reset-then-reuse-values`. With `--reuse-values` the old image version is kept.
6. Try it in staging, then freeze disruption (`nodes: "0"`) if you want to upgrade at a quiet time.

```sh local
helm upgrade --install karpenter-crd oci://public.ecr.aws/karpenter/karpenter-crd --version 1.16.0 -n kube-system
helm upgrade karpenter oci://public.ecr.aws/karpenter/karpenter --version 1.16.0 -n kube-system --reset-then-reuse-values --wait
```

### Moving from the Cluster Autoscaler

Do it without a big switch:

```mermaid
flowchart TD
  a["Set PDBs and requests<br/>on every workload"] --> b["Install Karpenter<br/>beside the node groups"]
  b --> c["Keep a small group for<br/>Karpenter and critical add-ons"]
  c --> d["Scale the Cluster Autoscaler to 0"]
  d --> e["Shrink old node groups<br/>a few nodes at a time"]
  e --> f["Watch: pods move to<br/>Karpenter nodes"]
```

The pods drained from the old groups become Pending, and Karpenter provides for them. Without PDBs, shrinking a group can take down every replica at once. Keep the old groups at their minimum until you have run a full busy day.

### Reading the cost

Node cost is the requests of your pods divided by how well you pack them, times the price of the capacity. Check in this order:

1. **Requests against real use.** This is usually the largest waste, and no autoscaler fixes it ([[performance-capacity]]).
2. **Allocation**: requested CPU and memory divided by allocatable, per NodePool. Low numbers point at blocked consolidation.
3. **Mix**: how many nodes are Spot, on-demand or reserved.
4. **Churn**: many short-lived nodes pay for boot time without doing work.

Tag nodes through the NodeClass `tags` so that the bill can be split by team.

## What goes wrong

| Symptom | Cause | How to confirm | Fix |
|---|---|---|---|
| Pods Pending, no NodeClaim | no NodePool matches: taint not tolerated, contradicting selector, size too large | Karpenter log: "no instance type met the scheduling requirements" | widen the requirements or fix the pod |
| Pods Pending, pool silent | `limits` reached | `kubectl describe nodepool`, usage metric | raise the limit on purpose, or find the runaway |
| NodeClaim stuck at `Launched` | instance cannot join: node role not mapped, no route to the API, wrong security group | EC2 console output, `describe nodeclaim` | fix access entry or network |
| NodeClaim disappears and returns | launch fails: no Spot capacity, a missing permission, subnet out of IP addresses | Karpenter log, `cloudprovider_errors` | more types and zones, fix IAM, bigger subnets |
| NodeClass not `Ready` | selector matches nothing, or invalid AMI version or kubelet setting | `status.conditions` | correct the tags or version |
| Half empty nodes stay | PDB, `do-not-disrupt`, spread or affinity, `consolidateAfter` | node events `Unconsolidatable` | loosen the one that blocks |
| Nodes come and go constantly | `consolidateAfter` too short, workloads that scale often, requests far from use | NodeClaim ages, decisions metric | longer quiet period, `Balanced` policy |
| Nodes run out of memory | pods without memory requests | `kubectl describe node`, evictions | set requests and a LimitRange |
| Outage when Spot is reclaimed | few replicas, no interruption queue, slow shutdown | events, queue metrics | queue, replicas, spread, on-demand share |
| All nodes replaced one morning | `alias: ...@latest` picked up a new image | NodeClaims `Drifted` | pin the AMI version |
| Node will not finish draining | `do-not-disrupt` or a strict PDB with expiry | events, the pods left on the node | set `terminationGracePeriod`, fix the PDB |
| Uninstalled Karpenter, nodes cannot be deleted | finalizers with no controller left | node's `metadata.finalizers` | delete NodePools before uninstalling |

## Review

```task id=kp-review-capacity
title: Size a service from measurements
skill: capacity
kind: review
text: |
  A load test shows that one pod of the service `quote` reaches its limit at 50 requests per second. You plan to use 60% of that. The peak is 150 requests per second, and you want one spare pod. At planned load a pod uses 200m CPU and about 40Mi of memory.
  Create a Deployment `quote` (image `bootcamp/app:v1`) with the right number of replicas, a CPU request of `200m`, a memory request of `48Mi` and a memory limit of `64Mi`, and get all pods ready.
test: |
  [ "$(kubectl get deploy quote -o jsonpath='{.spec.replicas} {.status.readyReplicas} {.spec.template.spec.containers[0].resources.requests.cpu} {.spec.template.spec.containers[0].resources.requests.memory} {.spec.template.spec.containers[0].resources.limits.memory}')" = "6 6 200m 48Mi 64Mi" ]
hint: |
  Pods = peak / (limit per pod x 0.6), rounded up, plus the spare.
solution: |
  kubectl create deployment quote --image=bootcamp/app:v1 --replicas=6
  kubectl set resources deploy/quote --requests=cpu=200m,memory=48Mi --limits=memory=64Mi
  kubectl rollout status deploy/quote --timeout=90s
```

## What to remember

- A node autoscaler reacts to unschedulable pods. Requests, not real use, decide what it buys.
- Karpenter picks instance types per batch of pods; the Cluster Autoscaler grows fixed groups.
- `NodePool` says what is allowed and how nodes may be disrupted; `EC2NodeClass` says how to build them; `NodeClaim` is one node's record.
- Set `limits` on every pool, pin the AMI version, keep Karpenter off its own nodes, and configure the interruption queue.
- Consolidation, drift and repair obey budgets; expiration and interruption do not.
- PDBs and `do-not-disrupt` protect pods, and `terminationGracePeriod` puts an end to the protection.
- Spot needs several types, several zones, several replicas and fast shutdown.

## Go deeper

- [Karpenter documentation](https://karpenter.sh/docs/): the project's reference. Start with the concepts pages and keep the version selector on your release.
- [Disruption](https://karpenter.sh/docs/concepts/disruption/): the official page on consolidation, drift, expiry, interruption and every control. Read it before you run Karpenter in production.
- [Scheduling](https://karpenter.sh/docs/concepts/scheduling/): which pod constraints Karpenter understands, with fallback and capacity spread examples.
- [EKS best practices: Karpenter](https://docs.aws.amazon.com/eks/latest/best-practices/karpenter.html): AWS's advice on NodePool design, Spot, limits and availability.
- [EKS Workshop: Karpenter](https://www.eksworkshop.com/docs/fundamentals/compute/karpenter/): AWS's hands-on lab. It needs an AWS account and costs money.
- [EKS Auto Mode](https://docs.aws.amazon.com/eks/latest/userguide/automode.html): what AWS manages for you and where it differs.
- [Troubleshooting](https://karpenter.sh/docs/troubleshooting/): the project's list of known failures with the log lines they produce.
