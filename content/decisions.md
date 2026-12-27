---
summary: Choose between the usual options in Kubernetes by knowing when each one wins and what it costs you.
time: 30 min
---

Most questions in Kubernetes have several right answers. This page gives each recurring choice as a table or a short flow: the options, when to take each, and the price. Follow the links to learn the subject.

## Four questions that settle most choices

1. **What fails, and who notices?** Prefer the option whose failure is loud and small.
2. **How many moving parts does it add?** Every extra controller must be upgraded, watched and debugged.
3. **Can I undo it in one step?**
4. **Does the team's size justify it?** Much popular tooling assumes many services and several teams.

## Which workload object?

See [[deployments]], [[storage]] and [[jobs-daemonsets]].

```mermaid
flowchart TD
  q{"Does it run forever?"} -->|no| j{"On a schedule?"}
  j -->|yes| cj["CronJob"]
  j -->|no| job["Job"]
  q -->|yes| n{"One copy on every node?"}
  n -->|yes| ds["DaemonSet"]
  n -->|no| s{"Stable name or own disk per copy?"}
  s -->|yes| sts["StatefulSet"]
  s -->|no| dep["Deployment"]
```

| Option | Choose when | Trade-off |
|---|---|---|
| Deployment | copies are interchangeable | no stable identity or per-copy disk |
| StatefulSet | each copy needs its own name and volume | slower, ordered updates; disks remain after deletion |
| DaemonSet | log collectors, network agents, one per node | capacity cost grows with node count |
| Job / CronJob | work that ends | you must handle retries and running twice |

## ConfigMap, Secret or an external secret store?

See [[config]] and [[secrets-supply-chain]].

| Option | Choose when | Trade-off |
|---|---|---|
| ConfigMap | the value could be printed in a log without harm | anyone with read access sees it |
| Secret | passwords, tokens, keys, in a small setup | only base64 in the API; protect with RBAC and encryption at rest |
| Encrypted files in Git (for example SOPS) | GitOps, few secrets, no extra service | you manage the decryption keys |
| External store (Vault, AWS Secrets Manager) with an operator or CSI driver | many secrets, rotation, central audit | another system that must be up; setup work |

## Environment variable or mounted file?

See [[config]].

| Option | Choose when | Trade-off |
|---|---|---|
| Environment variable | a few simple values the app reads at start | changes need a restart; can leak through dumps and debug pages |
| Mounted file | large or structured config, certificates, or the app can reload | updates arrive after a delay; a `subPath` mount never updates |

## How is it reached: ClusterIP, NodePort, LoadBalancer, Ingress or Gateway?

See [[services]] and [[ingress-gateway]].

```mermaid
flowchart TD
  q{"Who calls it?"} -->|"only pods"| c["ClusterIP Service"]
  q -->|"outside the cluster"| h{"HTTP or HTTPS?"}
  h -->|no| lb["LoadBalancer Service"]
  h -->|yes| g{"New setup, or routing needs beyond host and path?"}
  g -->|yes| gw["Gateway API"]
  g -->|no| ing["Ingress"]
```

| Option | Choose when | Trade-off |
|---|---|---|
| ClusterIP | internal traffic | not reachable from outside |
| NodePort | labs, or behind your own load balancer | high port numbers, exposes every node |
| LoadBalancer | TCP or UDP from outside | one cloud load balancer, and its cost, per Service |
| Ingress | simple host and path routing with a controller you already run | extras are controller-specific annotations |
| Gateway API | new work, traffic splitting, teams that share one entrance | newer; needs a controller that supports it |

## Which probes?

See [[probes-and-lifecycle]].

| Probe | Add it when | On failure | Do not |
|---|---|---|---|
| readiness | almost always | pod gets no traffic | fail it for something every replica shares, or all leave at once |
| liveness | the process can hang and a restart helps | container restarts | check a database or another service |
| startup | the app is slow to start | restarts after the allowed time | use a long initial delay in its place |

## Requests and limits: what policy?

See [[resources]] and [[performance-capacity]].

| Setting | Recommendation | Why |
|---|---|---|
| CPU request | set it from measured use | the scheduler and autoscaler depend on it |
| Memory request | set it near normal use | too low gets the pod evicted first |
| Memory limit | set it; equal to the request for critical pods | a leak is contained; equal values give predictable behaviour |
| CPU limit | often leave out, unless tenants must be contained | a limit throttles the process and adds latency, even on an idle node |

## More pods, bigger pods, or more nodes?

See [[autoscaling]].

```mermaid
flowchart TD
  q{"What is short?"} -->|"one pod is too small"| v["Raise requests (VPA can recommend)"]
  q -->|"too much work for the copies"| h["HPA: more pods"]
  h --> p{"Pods Pending?"}
  p -->|yes| n["Node autoscaler: more nodes"]
  q -->|"a database or another dependency"| f["Fix that: more pods make it worse"]
```

| Option | Choose when | Trade-off |
|---|---|---|
| Horizontal Pod Autoscaler | stateless, more copies help | needs metrics and requests; adds database connections |
| Vertical Pod Autoscaler | one copy must be bigger, or you want advice | may restart pods; do not let it and an HPA act on the same metric |
| Cluster Autoscaler or Karpenter | pods are waiting for room | new nodes take minutes |
| Scheduled scaling or spare capacity | known peaks or sudden spikes | you pay for idle room |

## Helm, Kustomize or plain YAML?

See [[helm]] and [[kustomize]].

| Option | Choose when | Trade-off |
|---|---|---|
| Plain YAML | one environment, a few objects | copy and paste between environments |
| Kustomize | the same objects with small differences | no conditions or loops; patches can become hard to follow |
| Helm | you need parameters, packaging, releases and rollback, or install third-party software | templates are harder to read and debug |

## Push from CI or pull with GitOps?

See [[ci-pipelines]] and [[gitops]].

| Option | Choose when | Trade-off |
|---|---|---|
| CI pushes (`helm upgrade`, `kubectl apply`) | small team, one or two clusters | CI holds cluster credentials; manual changes go unnoticed |
| GitOps agent pulls | several clusters, audit and drift correction matter | another component; urgent manual fixes are reverted if self-heal is on |

## Rolling, blue-green or canary?

See [[release-strategies]].

```mermaid
flowchart TD
  q{"Can old and new run side by side?"} -->|no| r["Recreate: accept downtime"]
  q -->|yes| c{"Is a bad release very costly?"}
  c -->|no| ro["Rolling update"]
  c -->|yes| m{"Enough traffic and metrics to judge a sample?"}
  m -->|yes| ca["Canary"]
  m -->|no| bg["Blue-green with a test before switching"]
```

| Option | Choose when | Trade-off |
|---|---|---|
| Rolling | the default; good readiness probes | both versions serve at once; rollback takes as long as a rollout |
| Blue-green | you want to test fully, then switch in one step | double capacity for a while |
| Canary | you can measure errors on a small share | needs traffic splitting and good metrics |

## Database in the cluster or managed?

See [[data-services]].

| Option | Choose when | Trade-off |
|---|---|---|
| Managed service (RDS and similar) | production data | higher price, less control |
| In cluster with an operator | the team knows the database well, or no managed one exists | you own backups, failover and upgrades |
| In cluster, a simple StatefulSet | development and learning | no failover; losing the disk loses the data |

## One cluster or many? Namespaces or clusters?

See [[cluster-operations]].

| Option | Choose when | Trade-off |
|---|---|---|
| Namespaces in one cluster | teams or environments that trust each other | shared control plane, nodes and upgrades; isolation needs RBAC, quotas and policies |
| Cluster per environment | production must be isolated | more to run and pay for |
| Cluster per team or customer | strong isolation, rules, or regions require it | a fleet needs automation |

A namespace is not a security wall by itself: nodes, and cluster-wide objects such as CRDs, are shared.

## Managed Kubernetes, your own, or none?

See [[architecture]] and [[why-kubernetes]].

| Option | Choose when | Trade-off |
|---|---|---|
| Managed (EKS, GKE, AKS) | you are in a cloud | a fee, and the provider's upgrade calendar |
| Self-managed (kubeadm and others) | own hardware, special needs | etcd backups, certificates and upgrades are yours |
| No Kubernetes (a VM, Docker Compose, a serverless or app platform) | few services, small team, little change | less to learn; you outgrow it when you need scheduling, self-healing and many services |

## What NetworkPolicy default?

See [[network-policy]].

| Option | Choose when | Trade-off |
|---|---|---|
| Default deny, then allow each flow | application namespaces | every new dependency needs a rule, and DNS must be allowed |
| Default allow (no policies) | a throwaway cluster | one broken pod can reach everything |
| Deny incoming only | a first step | a compromised pod can still call out |

Check that your network plugin enforces policies. If it does not, the objects are accepted and ignored.

## Where does TLS end?

See [[tls-certificates]].

| Option | Choose when | Trade-off |
|---|---|---|
| At the cloud load balancer | managed certificates, simple setup | traffic inside the network is plain unless encrypted again |
| At the Ingress or Gateway, with cert-manager | you want the same setup in any cluster | you run and watch certificate issuing |
| In the pod (passthrough) | the application must see the client's TLS | no routing by path; every app handles certificates |
| Between all services (mesh mTLS) | strict requirements, many teams | a large system to operate |

## IRSA or Pod Identity (on AWS)?

See [[eks-identity]].

| Option | Choose when | Trade-off |
|---|---|---|
| Pod Identity | new EKS clusters on EC2 nodes | needs an agent add-on; not for Fargate or clusters outside EKS |
| IRSA | Fargate, other setups, or it already works | an OIDC provider per cluster and a trust policy per role |
| Node role | only for what every node needs | every pod that reaches the metadata service gets it |

## Spot or on-demand?

See [[eks-production]] and [[performance-capacity]].

| Option | Choose when | Trade-off |
|---|---|---|
| Spot | stateless, restart-safe work, several instance types allowed | much cheaper, but can be taken back with about two minutes' warning |
| On-demand | databases, single replicas, slow starters | full price |
| Commitments (Savings Plans) | a steady baseline | cheaper only if you keep using it |

## One chart or route for everything, or one per service?

See [[helm]] and [[ingress-gateway]].

| Option | Choose when | Trade-off |
|---|---|---|
| One shared chart, values per service | services look alike | a change to the chart touches all of them |
| A chart per service | services differ a lot | repeated templates drift apart |
| One host with paths (`/`, `/api`) | one product, no cross-origin trouble | routes are coupled |
| A host per service | separate products or teams | more names and certificates |

## A service mesh or not?

| Option | Choose when | Trade-off |
|---|---|---|
| No mesh | a handful of services and NetworkPolicy is enough | no automatic encryption or per-call metrics |
| Mesh (Istio, Linkerd, Cilium) | many services, mutual TLS, retries and traffic control needed | a proxy or agent on the path of every request |

See [[network-policy]] and [[observability]].

## Go deeper

- [Choose boring technology](https://boringtechnology.club/): Dan McKinley's talk on why each new tool has a price, the best single answer to "should we add this".
- [Amazon EKS best practices guide](https://docs.aws.amazon.com/eks/latest/best-practices/introduction.html): AWS's recommendations with their reasons, on security, networking, reliability and cost.
- [Multi-tenancy](https://kubernetes.io/docs/concepts/security/multi-tenancy/): the official comparison of namespaces, clusters and the isolation each gives.
- [Kubernetes Patterns](https://www.redhat.com/rhdc/managed-files/cl-oreilly-kubernetes-patterns-ebook-399085-202306-en.pdf): the O'Reilly book by Bilgin Ibryam and Roland Huss, as a PDF that Red Hat hosts free. It explains which workload shape fits which problem.
- [Architectural decision records](https://adr.github.io/): how to write down the choice, the other options and the price, so that it can be revisited.
