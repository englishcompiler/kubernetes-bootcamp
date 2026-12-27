---
summary: Say which tool fills which gap in a Kubernetes cluster, find out what a cluster already runs, and decide what to add, when, and what it will cost you.
time: 55 min
skills: platform
---

You now know the parts that Kubernetes ships with. A production cluster also runs a set of extra programs: one that deploys from Git, one that adds machines, one that renews certificates, and more. This chapter is the map of those programs.

After it you can name the gap that each tool fills, look at an unknown cluster and tell which tools it runs, and decide what to add first and what to leave out. The other chapters of this part then go deep into one tool each.

## The model: Kubernetes is a base, not a finished platform

Kubernetes does a few things very well. It stores objects through one API, and it runs **controllers**: programs that compare what an object asks for with what exists, and act until the two match (see [[deployments]]). It leaves many other jobs open on purpose, so that you can choose how to do them.

A tool that fills such a gap is usually added in the same way. You install two things:

- **Custom resource definitions (CRDs)**, which teach the API new kinds of object (see [[operators-crds]]).
- A **controller**, which watches those objects and does the work.

Together they are called an **operator**, or more loosely an **add-on**: anything you install into the cluster to give it a new ability. The diagram shows the shape that almost every tool in this chapter has.

```mermaid
flowchart LR
  you["You or a pipeline"] -->|"1 apply YAML"| api["API server<br/>(knows the new kind<br/>because of a CRD)"]
  ctl["Tool's controller<br/>(pods in the cluster)"] -->|"2 watches"| api
  ctl -->|"3 does the work"| world["Pods, nodes,<br/>certificates, DNS,<br/>cloud resources"]
  ctl -->|"4 writes status"| api
```

This shape has a large consequence. You learn a new tool with skills you already have: `kubectl get`, `kubectl describe`, events, status conditions and controller logs. When a tool misbehaves, you ask the same three questions every time:

1. Is my object stored, and is it what I meant?
2. What does the object's `status` and its events say?
3. Is the controller running, and what do its logs say?

> [!WHY]
> Kubernetes could have built all of this in. It did not, because people need different answers: a bank and a three-person start-up do not want the same policy engine or the same delivery process. A small core with a way to extend it lets both use the same API.

## The gaps that plain Kubernetes leaves

Read the table as a list of chores. The second column is what your week looks like without a tool. Some of these chores are fine to do by hand for a long time. The point is to know which one is hurting you before you install anything.

| The need | What you do by hand without a tool | Tool | Chapter |
|---|---|---|---|
| Make the cluster match Git, and notice when it does not | Run `kubectl apply` from a laptop or pipeline; nobody can say what is live | Argo CD, Flux | [[argo-cd]], [[gitops]] |
| Release to a small share of users first, and go back on bad numbers | Run a second Deployment, watch graphs, adjust replica counts | Argo Rollouts, Flagger | [[argo-rollouts]] |
| Add the right machine when pods do not fit, remove it when idle | Guess sizes of node groups, pay for spare machines, resize them yourself | Karpenter, Cluster Autoscaler | [[karpenter]] |
| Scale on a queue length or a schedule, and down to zero | Keep idle workers running, or scale them with a cron script | KEDA | [[keda]] |
| Refuse or fix objects that break company rules | Review every YAML file by eye | Kyverno, Gatekeeper, built-in admission policies | [[policy-as-code]] |
| Get and renew TLS certificates | Request them, copy files into Secrets, keep a calendar of expiry dates | cert-manager | [[platform-addons]] |
| Point a DNS name at each new load balancer | Edit DNS records in a web console | ExternalDNS | [[platform-addons]] |
| Bring passwords from a secret store into the cluster | Create Secrets by hand, update them after every rotation | External Secrets Operator | [[platform-addons]] |
| Restart pods after a ConfigMap or Secret changes | Remember to run `kubectl rollout restart` | Reloader | [[platform-addons]] |
| Restore objects and volumes after a mistake | Hope your YAML files are complete and your disks have snapshots | Velero | [[platform-addons]] |
| Encrypt and authorize traffic between services, with retries and per-route numbers | Add TLS and retry code to every application | Istio, Linkerd, Cilium | [[service-mesh]] |

Two more gaps have their own chapters elsewhere in the course: metrics, logs and traces ([[observability]]), and packaging many YAML files ([[helm]], [[kustomize]]).

> [!TIP]
> Before you add a tool, check whether Kubernetes now does it itself. **Pod Security Admission** ([[pod-security]]) and **ValidatingAdmissionPolicy** cover many policy rules with nothing installed. **MutatingAdmissionPolicy**, which changes objects, is stable since Kubernetes 1.36. From 1.37 the HorizontalPodAutoscaler can go down to zero replicas on external or object metrics (a beta feature, on by default). The built-in features are smaller than the tools, and they are free to run.

## The whole map

The ecosystem is large. It becomes manageable if you sort it by **layer**: at which point of a system's life does the tool act? The overview shows the order, from making a cluster to running it.

```mermaid
flowchart TD
  prov["1 Make the cluster<br/>OpenTofu, eksctl, Cluster API"] --> deliver["2 Deliver software<br/>Helm, Kustomize, Argo CD, Rollouts"]
  deliver --> run["3 Run and scale<br/>HPA, KEDA, Karpenter"]
  run --> connect["4 Connect<br/>Gateway API, mesh, DNS, certificates"]
  guard["Guard rails at every layer<br/>policy, secrets, supply chain"] -.-> deliver
  guard -.-> run
  see["See and recover<br/>Prometheus, Grafana, Velero, OpenCost"] -.-> run
  see -.-> connect
```

The next sections take one layer at a time. Each tool gets a sentence or two: what it is for, and what it replaces. You do not need to remember them all. You need to know that a tool of this type exists when the problem appears.

### Layer 1: making clusters

A cluster is made of cloud resources (network, machines, a control plane). **Infrastructure as code** means describing them in files that a program applies ([[infrastructure-as-code]]). You keep the files in Git, run one of these tools, and it creates or changes the cluster to match.

| Tool | What it is for, and what it replaces |
|---|---|
| **Terraform** | Creates cloud resources from a declared plan. It replaces clicking through a cloud console. Its licence is the Business Source License, which limits some commercial reuse. |
| **OpenTofu** | An open-source fork of Terraform with the same way of working, hosted by the CNCF (the Cloud Native Computing Foundation, a neutral home for open-source projects). Use it where the licence matters to you. |
| **Cluster API** | Manages clusters as Kubernetes objects: a controller in one "management" cluster creates and upgrades the others. It replaces per-cloud scripts when you run many clusters. |
| **eksctl** | A command-line tool that creates an Amazon EKS cluster from one YAML file. It replaces a long list of AWS calls; many teams later move to OpenTofu or Terraform. |

### Layer 2: packaging and delivery

**Packaging** turns many YAML files into one installable unit. **Delivery** gets that unit into the cluster. **Progressive delivery** releases it to a few users first and widens only if it behaves.

```mermaid
flowchart LR
  yaml["Templates and<br/>overlays"] -->|"Helm, Kustomize"| git["Git"]
  git -->|"Argo CD or Flux"| cluster["Cluster"]
  cluster -->|"Argo Rollouts<br/>or Flagger"| users["Users, a few<br/>at a time"]
```

| Tool | What it is for, and what it replaces |
|---|---|
| **Helm** | A package manager: a chart is a set of templates plus values ([[helm]]). It replaces copying and editing YAML for each installation. |
| **Kustomize** | Patches a base set of YAML per environment, built into `kubectl` ([[kustomize]]). It replaces near-identical copies of files. |
| **Argo CD** | Keeps a cluster equal to a Git repository, with a web interface that shows each application ([[argo-cd]]). It replaces `kubectl apply` from pipelines. |
| **Flux** | The same GitOps job as a set of small controllers, with no built-in web interface. Teams choose it for its composability and Helm support. |
| **Argo Rollouts** | Replaces the Deployment object with a `Rollout` that can do canary and blue-green releases and judge them by metrics ([[argo-rollouts]]). |
| **Flagger** | The same goal from the Flux family: it keeps your Deployment and drives a mesh or ingress to shift traffic. |

### Layer 3: scaling

There are three questions: how many pods, how big is each pod, and how many machines. [[autoscaling]] explains the first and third in detail.

```mermaid
flowchart TD
  load["Load changes"] --> pods["How many pods?<br/>HPA, fed by KEDA"]
  load --> size["How big a pod?<br/>VPA"]
  pods --> pending["Pods that do<br/>not fit: Pending"]
  size --> pending
  pending --> nodes["How many nodes?<br/>Karpenter or<br/>Cluster Autoscaler"]
```

| Tool | What it is for, and what it replaces |
|---|---|
| **HPA** (HorizontalPodAutoscaler) | Built in. Changes the replica count to hold a metric at a target. It replaces manual `kubectl scale`. |
| **VPA** (VerticalPodAutoscaler) | An add-on that suggests or sets CPU and memory requests from real use. It replaces guessing. |
| **KEDA** | Feeds the HPA from event sources (queues, streams, a schedule) and handles the step between zero and one replica ([[keda]]). |
| **Cluster Autoscaler** | Grows and shrinks node groups that you defined in the cloud. It replaces resizing groups by hand. |
| **Karpenter** | Looks at the pending pods and starts a machine that fits them, choosing the type itself ([[karpenter]]). It replaces a long list of fixed node groups. |

### Layer 4a: guard rails (policy and supply chain)

**Admission** is the moment when the API server checks a write before it stores it. That is where policy tools act: they can refuse an object, change it, or create related ones.

```mermaid
flowchart LR
  req["kubectl apply"] --> auth["Who are you,<br/>may you? (RBAC)"]
  auth --> psa["Pod Security<br/>Admission"]
  psa --> pol["Admission policies,<br/>Kyverno, Gatekeeper"]
  pol --> store[("Stored in etcd")]
  store --> watch["Falco watches<br/>what the pod<br/>really does"]
```

| Tool | What it is for, and what it replaces |
|---|---|
| **Pod Security Admission** | Built in. A namespace label rejects pods that ask for dangerous powers ([[pod-security]]). |
| **ValidatingAdmissionPolicy** | Built in. Your own rules in CEL (Common Expression Language, small one-line expressions). It replaces many simple webhooks. |
| **Kyverno** | A policy engine with Kubernetes-style policies that can validate, mutate, generate and verify image signatures ([[policy-as-code]]). |
| **Gatekeeper** | Policy with Open Policy Agent. Rules are written in Rego or CEL. Fits teams that already use OPA elsewhere. |
| **Trivy** | Scans images, files and clusters for known vulnerabilities and bad settings. It replaces reading security bulletins by hand. |
| **cosign** | Signs container images and checks the signature (part of the Sigstore project). It replaces trusting a tag. |
| **Falco** | Watches system calls on the nodes and raises an alert when a container does something unusual, such as starting a shell. Admission checks what is asked for; Falco checks what happens. |

### Layer 4b: secrets, certificates and DNS

A Kubernetes Secret is only stored data ([[config]]). It must come from somewhere, and it must not sit in Git as plain text ([[secrets-supply-chain]]).

```mermaid
flowchart LR
  vault["Secret store:<br/>Vault or a cloud<br/>secrets manager"] -->|"External Secrets<br/>Operator"| sec["Kubernetes<br/>Secret"]
  ca["Certificate<br/>authority"] -->|"cert-manager"| sec
  gw["Service or<br/>Gateway"] -->|"ExternalDNS"| dns["DNS records"]
  sec --> pod["Pods"]
```

| Tool | What it is for, and what it replaces |
|---|---|
| **External Secrets Operator** | Copies values from an outside secret store into Secrets and keeps them fresh. It replaces pasting passwords into `kubectl create secret`. |
| **Sealed Secrets** | Encrypts a Secret so that only your cluster can decrypt it, which makes the file safe to commit. |
| **SOPS** | Encrypts the values inside YAML files with a key you control; Flux can decrypt them, and Argo CD can with a plugin. |
| **Vault** | A separate secret store with access rules, audit and short-lived credentials. HashiCorp Vault uses the Business Source License; OpenBao is an open-source fork. |
| **cert-manager** | Requests, stores and renews certificates from a public or private authority ([[tls-certificates]]). It replaces the expiry calendar. |
| **ExternalDNS** | Creates DNS records from Services, Ingresses and Gateway routes. It replaces editing DNS by hand. |

### Layer 4c: traffic and mesh

Two directions of traffic have names. **North-south** traffic enters or leaves the cluster. **East-west** traffic flows between services inside it.

| Tool | What it is for, and what it replaces |
|---|---|
| **Gateway API implementations** (Envoy Gateway, Istio, Cilium, NGINX Gateway Fabric, Traefik, kgateway, cloud load balancer controllers) | Turn Gateway and HTTPRoute objects into a working proxy ([[ingress-gateway]]). They replace Ingress controllers and their private annotations. The widely used ingress-nginx project was retired in March 2026. |
| **Istio** | A full service mesh: encryption, identity, routing and telemetry between services, with sidecars or without ([[service-mesh]]). |
| **Linkerd** | A smaller mesh with its own light proxy, aimed at doing the common things with little configuration. |
| **Cilium** | The network plugin itself, built on eBPF (small programs run safely inside the Linux kernel). It enforces policies, can replace kube-proxy, and offers mesh features. |

### Layer 5: seeing, recovering and paying

| Tool | What it is for, and what it replaces |
|---|---|
| **Prometheus** | Collects and queries metrics, and evaluates alert rules ([[observability]]). |
| **Grafana** | Dashboards over metrics, logs and traces. It replaces reading raw query output. |
| **Loki** | Stores logs, indexed by labels. It replaces `kubectl logs` on pods that no longer exist. |
| **Tempo** | Stores traces, the timed path of a request through services. Jaeger does the same job. |
| **OpenTelemetry** | A standard and a collector for producing and moving metrics, logs and traces. It replaces vendor-specific agents in your code. |
| **Velero** | Backs up Kubernetes objects and volume data, and restores them ([[platform-addons]]). |
| **OpenCost** | Splits the cloud bill by namespace and workload from usage data. It replaces guessing who spends what. |

```mermaid
flowchart LR
  app["Your pods"] -->|"metrics, logs,<br/>traces"| otel["OpenTelemetry<br/>Collector"]
  otel --> prom["Prometheus"]
  otel --> loki["Loki"]
  otel --> tempo["Tempo"]
  prom --> graf["Grafana"]
  loki --> graf
  tempo --> graf
```

### Layer 6: developer platform, batch and pipelines

These tools sit on top of the others. They are about how people use the cluster.

| Tool | What it is for, and what it replaces |
|---|---|
| **Backstage** | A web portal with a catalogue of services, their owners, docs and templates. It replaces a wiki page that is out of date. |
| **Crossplane** | Manages cloud resources (databases, buckets) as Kubernetes objects, and lets you define your own higher-level kinds. |
| **kro** (Kube Resource Orchestrator) | Groups several objects behind one new kind that you define in YAML, without writing a controller. It is young: check its version before you rely on it. |
| **vCluster** | Runs a virtual cluster with its own API server inside a namespace of a real one. It replaces one real cluster per team or per test. |
| **Kueue** | Queues batch jobs and admits them when quota is free. It replaces a pile of Pending pods fighting for room. |
| **KubeRay** | Runs Ray, a framework for distributed Python and machine learning, as Kubernetes objects. |
| **GitHub Actions** | CI that runs on the code host, outside the cluster ([[ci-pipelines]]). |
| **Tekton** | CI pipelines as Kubernetes objects, run as pods. |
| **Argo Workflows** | Runs multi-step jobs as a graph of pods: data processing, machine learning, CI. It replaces chains of CronJobs. |

A **portal** (Backstage) is the screen. A **platform API** (Crossplane, kro) is what the screen creates. They solve different problems, and many teams need neither for a long time.

## How the tools work together

No single tool delivers software. They pass work to each other through Git and through the API. Two flows matter most. Follow each arrow and notice that no tool calls another tool directly.

### From a commit to production

```mermaid
sequenceDiagram
  participant dev as Developer
  participant ci as CI pipeline
  participant git as Config repository
  participant cd as Argo CD
  participant ro as Argo Rollouts
  participant prom as Prometheus
  dev->>ci: push code
  ci->>ci: test, build image, scan, sign
  ci->>git: commit the new image tag
  cd->>git: sees the change
  cd->>ro: apply the Rollout with the new image
  ro->>ro: start a few new pods (canary)
  ro->>prom: ask for the error rate
  prom-->>ro: numbers
  alt numbers are good
    ro->>ro: move more traffic, then all
  else numbers are bad
    ro->>ro: send all traffic back to the old version
  end
```

Three design choices are visible here.

- **CI never holds cluster credentials.** It only writes to Git. Argo CD pulls from inside the cluster.
- **The image is built once.** The same signed image moves through every environment; only the configuration differs.
- **The decision to continue is made from measurements,** not by the person who clicked "deploy".

The failure mode to remember: after Rollouts goes back to the old version, Git still asks for the new one. Fix or revert the commit, or the next change will try the bad image again.

### When load arrives

```mermaid
sequenceDiagram
  participant q as Queue
  participant keda as KEDA
  participant hpa as HPA
  participant sch as Scheduler
  participant karp as Karpenter
  participant cloud as Cloud API
  keda->>q: how many messages?
  keda->>hpa: here is the number as a metric
  hpa->>sch: more replicas (new pods)
  sch-->>sch: no node has room: pods stay Pending
  karp->>sch: sees the unschedulable pods
  karp->>cloud: start a machine that fits them
  cloud-->>sch: the node joins the cluster
  sch->>sch: place the pods
```

Each step adds delay: polling the queue (seconds), the HPA loop (about 15 seconds), starting a machine (often one to two minutes), pulling images, and starting the program. If your load arrives faster than that, you need some spare capacity or a schedule that scales up early.

## See it in a cluster

How do you tell which of these tools a cluster has? Ask the API. Every operator leaves its CRDs there.

The setup below wipes the browser cluster and installs a few CRDs that **stand in** for real tools. They have the real API groups and kind names, but simplified schemas, and **no controller**. Nothing will act on the objects. That is deliberate: it shows exactly which part of a tool is only data.

```setup
title: A cluster with some tools "installed"
text: This deletes everything in the browser cluster, then adds stand-in CRDs for a few tools. They are marked with the annotation bootcamp.dev/stand-in, and no controller is behind them.
button: Set it up
reset: true
run: |
  cat <<'Y' | kubectl apply -f -
  apiVersion: apiextensions.k8s.io/v1
  kind: CustomResourceDefinition
  metadata:
    name: applications.argoproj.io
    annotations: {bootcamp.dev/stand-in: "true", api-approved.kubernetes.io: "unapproved, practice stand-in"}
  spec:
    group: argoproj.io
    scope: Namespaced
    names: {plural: applications, singular: application, kind: Application}
    versions:
    - name: v1alpha1
      served: true
      storage: true
      subresources: {status: {}}
      schema: {openAPIV3Schema: {type: object, x-kubernetes-preserve-unknown-fields: true}}
  ---
  apiVersion: apiextensions.k8s.io/v1
  kind: CustomResourceDefinition
  metadata:
    name: scaledobjects.keda.sh
    annotations: {bootcamp.dev/stand-in: "true", api-approved.kubernetes.io: "unapproved, practice stand-in"}
  spec:
    group: keda.sh
    scope: Namespaced
    names: {plural: scaledobjects, singular: scaledobject, kind: ScaledObject}
    versions:
    - name: v1alpha1
      served: true
      storage: true
      subresources: {status: {}}
      schema: {openAPIV3Schema: {type: object, x-kubernetes-preserve-unknown-fields: true}}
  ---
  apiVersion: apiextensions.k8s.io/v1
  kind: CustomResourceDefinition
  metadata:
    name: nodepools.karpenter.sh
    annotations: {bootcamp.dev/stand-in: "true", api-approved.kubernetes.io: "unapproved, practice stand-in"}
  spec:
    group: karpenter.sh
    scope: Cluster
    names: {plural: nodepools, singular: nodepool, kind: NodePool}
    versions:
    - name: v1
      served: true
      storage: true
      subresources: {status: {}}
      schema: {openAPIV3Schema: {type: object, x-kubernetes-preserve-unknown-fields: true}}
  ---
  apiVersion: apiextensions.k8s.io/v1
  kind: CustomResourceDefinition
  metadata:
    name: certificates.cert-manager.io
    annotations: {bootcamp.dev/stand-in: "true", api-approved.kubernetes.io: "unapproved, practice stand-in"}
  spec:
    group: cert-manager.io
    scope: Namespaced
    names: {plural: certificates, singular: certificate, kind: Certificate}
    versions:
    - name: v1
      served: true
      storage: true
      subresources: {status: {}}
      schema: {openAPIV3Schema: {type: object, x-kubernetes-preserve-unknown-fields: true}}
  ---
  apiVersion: apiextensions.k8s.io/v1
  kind: CustomResourceDefinition
  metadata:
    name: validatingpolicies.policies.kyverno.io
    annotations: {bootcamp.dev/stand-in: "true", api-approved.kubernetes.io: "unapproved, practice stand-in"}
  spec:
    group: policies.kyverno.io
    scope: Cluster
    names: {plural: validatingpolicies, singular: validatingpolicy, kind: ValidatingPolicy}
    versions:
    - name: v1
      served: true
      storage: true
      subresources: {status: {}}
      schema: {openAPIV3Schema: {type: object, x-kubernetes-preserve-unknown-fields: true}}
  Y
  kubectl wait --for=condition=Established crd --all --timeout=60s
```

```predict
The tools' CRDs are installed. How many new pods are running for them?
---
None. A CRD is an entry in the API server, not a program. A real installation would also create controller pods, usually in a namespace named after the tool.
```

```sh run
kubectl get crd
kubectl get pods -A
```

```output
NAME                                     SCOPE        VERSIONS            CREATED AT
applications.argoproj.io                 Namespaced   v1alpha1(storage)   2026-12-27T07:37:45Z
certificates.cert-manager.io             Namespaced   v1(storage)         2026-12-27T07:37:45Z
nodepools.karpenter.sh                   Cluster      v1(storage)         2026-12-27T07:37:45Z
scaledobjects.keda.sh                    Namespaced   v1alpha1(storage)   2026-12-27T07:37:45Z
validatingpolicies.policies.kyverno.io   Cluster      v1(storage)         2026-12-27T07:37:45Z
```

Your dates will differ, and `get pods -A` lists no controller for any of these (only the cluster's own `coredns` pod). A CRD's name is `<plural>.<group>`, and the group usually names the project. `api-resources` shows the same from the client's side:

```sh run
kubectl api-resources --api-group=keda.sh
kubectl api-resources --api-group=karpenter.sh
kubectl api-resources --namespaced=false --api-group=policies.kyverno.io
kubectl get crd -o custom-columns=NAME:.metadata.name,SCOPE:.spec.scope,STANDIN:.metadata.annotations.bootcamp\\.dev/stand-in
```

The `NAMESPACED` column matters when you think about permissions. A `Certificate` lives in a namespace, so a team can own its certificates. A `NodePool` is cluster-wide: it decides what machines the whole cluster may buy, so only the platform team should write it ([[rbac]]).

On an unknown cluster this is one of your first three commands ([[taking-over]]). Add `kubectl get deploy -A` to find the controllers, and `kubectl get validatingwebhookconfigurations,mutatingwebhookconfigurations` to find who can block or change your writes.

```task id=plat-inventory
title: Take an inventory
text: |
  Find out which API groups own the kinds `ScaledObject`, `NodePool` and `ValidatingPolicy`. Record the answer in a ConfigMap named `toolbox` in `default`, with the keys `scaling`, `nodes` and `policy`, each holding the full API group name.
test: |
  [ "$(kubectl get cm toolbox -o jsonpath='{.data.scaling}')" = "keda.sh" ] && [ "$(kubectl get cm toolbox -o jsonpath='{.data.nodes}')" = "karpenter.sh" ] && [ "$(kubectl get cm toolbox -o jsonpath='{.data.policy}')" = "policies.kyverno.io" ]
hint: |
  `kubectl api-resources` has an `APIVERSION` column: the part before the `/` is the group. Then use `kubectl create configmap` with `--from-literal`.
solution: |
  kubectl create configmap toolbox --from-literal=scaling=keda.sh --from-literal=nodes=karpenter.sh --from-literal=policy=policies.kyverno.io
```

## A CRD is only a table

Now ask one of these "tools" to do something. A `Certificate` tells cert-manager: obtain a certificate for these names and put it in this Secret.

```yaml file=certificate.yaml
apiVersion: cert-manager.io/v1
kind: Certificate
metadata:
  name: shop-tls
spec:
  secretName: shop-tls            # where the key and certificate must end up
  dnsNames:
  - shop.example.com
  issuerRef:
    name: company-ca              # which authority signs it
    kind: ClusterIssuer
```

```predict
The API server accepts the object. A minute later, is there a Secret named `shop-tls`?
---
No. Accepting an object means it was stored. Creating the Secret is the controller's job, and no controller is running.
```

```task id=plat-certificate
title: Ask for a certificate
text: |
  Apply `certificate.yaml`. Then look for the Secret it asks for, and for events about it.
test: |
  [ "$(kubectl get certificate shop-tls -o jsonpath='{.spec.secretName}')" = "shop-tls" ]
hint: |
  `kubectl apply -f certificate.yaml`, then `kubectl get secret` and `kubectl describe certificate shop-tls`.
solution: |
  kubectl apply -f certificate.yaml
```

```sh run
sleep 3
kubectl get certificate
kubectl get secrets
kubectl describe certificate shop-tls
```

No Secret, no events, no status. This is what a **half-installed tool** looks like: the CRDs are there, the controller is missing, crashed, or not watching your namespace. Nothing reports an error, because nobody is there to report one. When a custom object "does nothing", check the controller first:

```mermaid
flowchart TD
  a["Object applied,<br/>nothing happens"] --> b{"Any status or<br/>events on it?"}
  b -->|yes| c["Read the reason:<br/>the controller is working<br/>and tells you why"]
  b -->|no| d{"Controller pod<br/>running?"}
  d -->|no| e["Install or repair<br/>the controller"]
  d -->|yes| f["Read its logs: wrong namespace,<br/>a selector, or missing RBAC"]
```

Now be the controller. A controller does two things: it changes the world, then it writes what it did into `status`.

```task id=plat-controller
title: Play the controller
text: |
  Do cert-manager's job by hand for `shop-tls`: create a Secret named `shop-tls` (any placeholder values for the keys `tls.crt` and `tls.key` will do), then set the Certificate's status to one condition with `type` `Ready` and `status` `"True"`.
test: |
  [ "$(kubectl get secret shop-tls -o jsonpath='{.metadata.name}')" = "shop-tls" ] && [ "$(kubectl get certificate shop-tls -o jsonpath='{.status.conditions[?(@.type=="Ready")].status}')" = "True" ]
hint: |
  `kubectl create secret generic` with two `--from-literal` options. Status is written through its subresource: `kubectl patch ... --subresource=status --type=merge`.
solution: |
  kubectl create secret generic shop-tls --from-literal=tls.crt=placeholder --from-literal=tls.key=placeholder
  kubectl patch certificate shop-tls --subresource=status --type=merge -p '{"status":{"conditions":[{"type":"Ready","status":"True","reason":"IssuedByHand"}]}}'
```

```sh run
kubectl get certificate shop-tls -o jsonpath='{.status.conditions[0].type}={.status.conditions[0].status} ({.status.conditions[0].reason})'; echo
```

You did once what the controller does all the time. The real one also renews before expiry, retries after errors and reacts to every change. That "all the time" is what you pay for, and what you must keep running.

> [!TRAP]
> Uninstalling a tool is a two-sided job. Removing the controller but leaving the objects can strand them with **finalizers** that nobody will clear. Removing a CRD deletes **every object of that kind** in the cluster. Read the uninstall page of a tool before you install it.

## How to choose a tool

### What CNCF maturity levels tell you

The CNCF hosts many of these projects and gives each a level. The levels describe the **project**, not the quality of a fit for you.

| Level | What it says | What it does not say |
|---|---|---|
| **Sandbox** | An early or experimental project accepted for incubation in the open. Anything can change, and it may be abandoned. | It is not a warning that the code is bad. Some sandbox projects are widely used. |
| **Incubating** | Used in production by several adopters, with a healthy group of contributors and a defined process. | Not that the API is final or that every feature is stable. |
| **Graduated** | Proven broad adoption, stable governance, committers from more than one organization, and a completed security audit. | Not that it is free of bugs or security holes, that it suits a small team, or that every component in it is equally mature. |

Some examples as of December 2026: Argo, Flux, Helm, Prometheus, cert-manager, KEDA, Kyverno, Open Policy Agent, Istio, Linkerd, Cilium, Crossplane, Falco and OpenTelemetry are graduated. Backstage, OpenCost and Tekton are incubating. External Secrets Operator, SOPS, OpenTofu, Velero and KubeRay are sandbox projects. Karpenter, Kueue and kro are developed within Kubernetes special interest groups, and some tools (Grafana, Loki, Tempo, Trivy, Vault, vCluster) are outside the CNCF. Check the [CNCF project list](https://www.cncf.io/projects/) for today's levels.

### Signs of a healthy project

- **Releases** arrive regularly, and there is a written policy for which versions get security fixes.
- **More than one company** employs the maintainers. A single vendor can change the licence or stop publishing builds.
- **Kubernetes versions** are stated per release, and new Kubernetes releases are supported soon.
- **Upgrade notes** exist and describe breaking changes, especially to CRDs.
- **Security reports** have a documented channel and published advisories.
- **Issues get answers.** Read the last month of them.
- **You can leave.** Standard APIs (Gateway API, OpenTelemetry) are easier to replace than private ones.

### What every controller costs

A tool is not free because its licence is. Each one adds:

| Cost | What it means in practice |
|---|---|
| Upgrades | Several releases a year, each with a supported range of Kubernetes versions. Your cluster upgrade now waits for the slowest add-on. |
| CRDs | New kinds with their own versions and migrations. Helm does not upgrade CRDs placed in a chart's `crds/` folder. |
| Resources | Memory and CPU for the controllers, sometimes an agent on every node. |
| Permissions | Often cluster-wide read or write access. A stolen token of that controller is a serious event. |
| Failure modes | A webhook that is down can block all writes it covers. A stopped controller lets things drift or expire silently. |
| People | Someone must be paged when it breaks, and must understand it well enough to fix it at night. |

> [!WARNING]
> An admission webhook with `failurePolicy: Fail` that is unavailable stops the API server from accepting the objects it covers. If it covers pods in every namespace, a broken policy engine can stop the cluster from restarting its own parts. Exclude system namespaces, run several replicas, and alert on it.

### Try it in a throwaway cluster

Never evaluate a tool in a cluster that matters. A local cluster in Docker Desktop with kind costs a few minutes:

```sh local
kind create cluster --name try-tool
kubectl get crd,clusterrole,validatingwebhookconfiguration,mutatingwebhookconfiguration -o name | sort > before.txt
# install the tool exactly as its documentation says, then:
kubectl get crd,clusterrole,validatingwebhookconfiguration,mutatingwebhookconfiguration -o name | sort > after.txt
diff before.txt after.txt
kind delete cluster --name try-tool
```

That `diff` shows what the installation really added. Then answer these before you go further:

1. **Problem:** which chore from the gap table does it remove, and how often does that chore happen?
2. **Smaller answer:** can a built-in feature or a short script do it?
3. **Permissions:** read its ClusterRoles. Why does it need each one?
4. **Break it:** delete its pods, then scale them to zero. What keeps working, and what stops?
5. **Upgrade:** install the previous version, then upgrade. Did anything need manual steps?
6. **Remove it:** what remains after uninstalling?
7. **Observe it:** does it expose metrics, and which alert would tell you it is unhealthy?
8. **Owner:** which person or team will be responsible?

### Managed or self-run

Cloud providers can run some of these for you. On Amazon EKS:

- **EKS add-ons** are selected components that AWS packages and tests; you choose when to upgrade them. Examples are the network plugin, CoreDNS and storage drivers.
- **EKS Auto Mode** lets AWS manage the nodes and core pieces: compute (built on Karpenter), block storage and load balancing.
- **EKS Capabilities** are fully managed features that run outside your cluster: Argo CD, AWS Controllers for Kubernetes (manage AWS resources as objects) and kro. They are billed by the hour.

Other providers have similar offers, such as managed Istio, managed Prometheus, and node provisioning built on Karpenter.

| | Managed version | Run it yourself |
|---|---|---|
| Upgrades and patching | The provider's job, on their schedule | Yours, on your schedule |
| Versions and settings | Limited to what is offered | Anything the project supports |
| Money | Extra fee | Nodes plus your time |
| Debugging | Fewer logs and knobs visible | Full access |
| Portability | Tied to that provider's variant | Same everywhere |

A good default for a small team is to take the managed version of anything that is not a source of advantage, and to check the version lag before you do.

## An order of adoption

Add tools when the problem appears. The order below works for most new clusters: first what is painful to add later, then what saves daily work, then what needs experience to run.

```mermaid
flowchart TD
  d0["Day 0, before the first app<br/>infrastructure as code, GitOps controller,<br/>Pod Security, metrics and logs, backups"]
  m1["First month<br/>cert-manager, ExternalDNS, External Secrets,<br/>alerts, node autoscaling, Gateway"]
  q1["First quarter<br/>admission policies or Kyverno, KEDA where<br/>queues exist, cost reports, image signing"]
  later["Later, when the need is proven<br/>progressive delivery, service mesh,<br/>developer portal, platform APIs"]
  d0 --> m1 --> q1 --> later
```

Why these are first: a GitOps controller added on day 0 means every later tool is installed from Git, with history. Backups and metrics added after the first incident are too late for that incident.

Here are two reference stacks. They are starting points, not rules.

### A small team (a few services, one or two clusters)

| Job | Choice |
|---|---|
| Cluster | Managed Kubernetes, described in OpenTofu or Terraform |
| Packaging | Kustomize for your apps, Helm for third-party software |
| Delivery | Argo CD or Flux |
| Nodes | The provider's autoscaling (for example EKS Auto Mode) |
| Pods | HPA |
| Traffic in | One Gateway API implementation, preferably the provider's |
| Certificates and DNS | cert-manager or the provider's certificates, ExternalDNS |
| Secrets | External Secrets Operator with the provider's secret store |
| Policy | Pod Security Admission and a few ValidatingAdmissionPolicies |
| Observability | A hosted service, or kube-prometheus-stack and Loki |
| Backup | Provider snapshots, tested restores |
| Mesh | None |

### A larger platform team (many teams, many clusters)

| Job | Choice |
|---|---|
| Clusters | OpenTofu or Cluster API, one module per cluster type |
| Delivery | Argo CD with ApplicationSets, one repository layout for all |
| Releases | Argo Rollouts with metric analysis for important services |
| Nodes and pods | Karpenter, HPA, KEDA, VPA in recommendation mode |
| Policy and supply chain | Kyverno or Gatekeeper, cosign signatures, Trivy, Falco |
| Secrets | Vault or a cloud store with External Secrets Operator |
| Traffic | Gateway API at the edge; a mesh where identity or per-route data is needed |
| Observability | OpenTelemetry, Prometheus with long-term storage, Grafana, Loki, Tempo |
| Recovery and cost | Velero with restore drills, OpenCost |
| Developer platform | Backstage templates, Crossplane or kro for self-service resources |

## Anti-patterns

| Anti-pattern | Why it hurts | Instead |
|---|---|---|
| **Too many tools** | Each has upgrades and failure modes; nobody knows all of them | Keep a short list and remove what is not used |
| **A mesh only for encryption** | A large system for one feature | Check whether the network plugin can encrypt traffic, or use TLS in the app ([[service-mesh]]) |
| **Operators with cluster-admin that nobody reviewed** | One bug or stolen token owns the cluster | Read the RBAC before installing; narrow it where the tool allows |
| **Tools installed by hand, outside Git** | Nobody can rebuild the cluster or see what changed | Install every add-on through Argo CD or Flux, with pinned versions |
| **No owner** | Versions age until an upgrade is forced and risky | Write an owner next to each tool, with an upgrade date |
| **Latest version by default** | An unplanned change arrives on a random day | Pin chart and image versions; upgrade on purpose |
| **Adopting before understanding the base** | The tool hides a problem it cannot fix | Know the built-in behaviour first |

A simple inventory that answers most of these is a table in your configuration repository: tool, version, why it is there, owner, how to upgrade, how to remove.

## Platform engineering in short

When many teams share clusters, each team should not have to learn all of the above. **Platform engineering** is the practice of building those choices into a product for your own developers.

- An **internal developer platform** is that product: the set of APIs, templates, pipelines and docs through which developers get what they need without opening a ticket.
- A **golden path** is one well-supported way to do a common task, such as "create a new HTTP service". It comes with a repository template, a pipeline, dashboards and alerts.
- A **paved road** is the same idea as a promise: if you stay on it, the platform team keeps it smooth (upgrades, security, support). You may leave it, and then you maintain your own way.

```mermaid
flowchart LR
  dev["Developer"] -->|"fills a short form<br/>or a small YAML"| port["Platform API<br/>or portal"]
  port --> repo["Git: app and config<br/>from a template"]
  repo --> tools["Argo CD, policies,<br/>scaling, monitoring"]
  tools --> run["A running, observed<br/>service"]
```

The test of a platform is not how many tools it contains. It is how long a new service takes to reach production, and whether teams choose the paved road without being forced. Start with one golden path for the most common kind of service, and improve it from what users tell you.

## What goes wrong

| Symptom | Likely cause | How to confirm | Fix |
|---|---|---|---|
| A custom object has no status | Controller missing or not watching | `kubectl get deploy -A`, controller logs | Install or repair the controller |
| `no matches for kind` on apply | CRD not installed yet, or wrong `apiVersion` | `kubectl get crd`, `kubectl api-resources` | Install CRDs first; in GitOps, order them before the objects |
| Every apply fails with `failed calling webhook` | The webhook's pods are down or its certificate expired | `kubectl get validatingwebhookconfigurations,mutatingwebhookconfigurations`, the pods behind the named Service | Restore the pods or certificate |
| An object stays `Terminating` | A finalizer and no controller | `metadata.finalizers` | Get the controller running; remove the finalizer only as a last resort |
| Cluster upgrade breaks an add-on | Version not supported on the new Kubernetes | The add-on's support table | Upgrade add-ons first, test in a copy |

## Review

```task id=plat-review-operators
title: A kind of your own, with a rule
skill: operators
kind: review
text: |
  Add a CustomResourceDefinition for the kind `Database` in the group `shop.example.com`, version `v1`, namespaced, plural `databases`. Its `spec.size` is required and may only be `small` or `large`. Then create a Database named `orders` with size `small` in `default`.
test: |
  [ "$(kubectl get database.shop.example.com orders -o jsonpath='{.spec.size}')" = "small" ] && ! kubectl patch database.shop.example.com orders --type=merge -p '{"spec":{"size":"huge"}}' --dry-run=server
hint: |
  The CRD's name is `<plural>.<group>`. The limit is an `enum` in `openAPIV3Schema`; required fields are listed in `required`.
solution: |
  printf '%s\n' 'apiVersion: apiextensions.k8s.io/v1' 'kind: CustomResourceDefinition' 'metadata:' '  name: databases.shop.example.com' 'spec:' '  group: shop.example.com' '  scope: Namespaced' '  names: {plural: databases, singular: database, kind: Database}' '  versions:' '  - name: v1' '    served: true' '    storage: true' '    schema:' '      openAPIV3Schema:' '        type: object' '        required: [spec]' '        properties:' '          spec:' '            type: object' '            required: [size]' '            properties:' '              size: {type: string, enum: [small, large]}' > database-crd.yaml
  kubectl apply -f database-crd.yaml
  kubectl wait --for=condition=Established crd/databases.shop.example.com --timeout=30s
  printf '%s\n' 'apiVersion: shop.example.com/v1' 'kind: Database' 'metadata: {name: orders}' 'spec: {size: small}' > orders.yaml
  kubectl apply -f orders.yaml
```

## What to remember

- Most tools are CRDs plus a controller. Debug them like any object: spec, status, events, controller logs.
- A CRD without a controller accepts your object and does nothing, silently.
- Name the chore before you choose the tool, and check the built-in features first.
- Maturity levels describe the project, not whether it fits you.
- Every controller costs upgrades, permissions, failure modes and an owner.
- Add in order: what is hard to add later first, mesh and portals last.
- Install everything from Git, with pinned versions and a named owner.

## Go deeper

- [Operator pattern](https://kubernetes.io/docs/concepts/extend-kubernetes/operator/): the Kubernetes documentation on the shape that most of these tools share.
- [CNCF projects](https://www.cncf.io/projects/): the foundation's own list with the current maturity level of each project.
- [CNCF Cloud Native Landscape](https://landscape.cncf.io/): an interactive map of the whole ecosystem. Use it to find alternatives, not as a shopping list.
- [CNCF Platforms white paper](https://tag-app-delivery.cncf.io/whitepapers/platforms/): what an internal platform is for and which capabilities it offers, written by the CNCF's app delivery group.
- [Platform engineering maturity model](https://tag-app-delivery.cncf.io/whitepapers/platform-eng-maturity-model/): the same group's way to judge where an organization stands and what to improve next.
- [Introduction to Kubernetes (LFS158)](https://training.linuxfoundation.org/training/introduction-to-kubernetes/): a free Linux Foundation course that needs an account; a good second pass over the base.
- [OpenGitOps principles](https://opengitops.dev/): four short principles behind the delivery tools in this part.
