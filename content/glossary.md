---
summary: Look up any term used in the course, in plain words, and jump to the chapter that teaches it.
time: 20 min
---

Short meanings of the words you meet in Kubernetes and around it, in alphabetical order. The last column links to the chapter that teaches the term. Use your browser's search to find a word.


## A

| Term | Meaning | Chapter |
|---|---|---|
| Access entry | An EKS record that lets an AWS identity in to the cluster and says which user name and groups it gets. | [[eks-identity]] |
| Access mode | How many nodes or pods may mount a volume at once, such as ReadWriteOnce. | [[storage]] |
| Access policy (EKS) | A ready-made set of Kubernetes permissions that AWS lets you attach to an access entry. | [[eks-identity]] |
| ACM | AWS Certificate Manager: issues and renews TLS certificates for AWS load balancers and other services. | [[eks-networking]] |
| Active-active | Two or more full copies of a system that all serve users at the same time. | [[eks-production]] |
| Admission control | Checks that run on every write to the API server and can change or reject it. | [[pod-security]] |
| Affinity | A rule that pulls pods towards nodes, or towards other pods, with certain labels. | [[scheduling]] |
| ALB | AWS Application Load Balancer: routes HTTP and HTTPS by host and path. | [[eks-networking]] |
| Alert | A message raised when a measured condition stays true, so that a person can act. | [[observability]] |
| Alertmanager | The Prometheus component that groups, silences and routes alerts to people. | [[observability]] |
| Annotation | A key and value on an object that holds extra information for tools; it is not used to select objects. | [[yaml-and-api]] |
| API group | A family of related kinds, such as apps or batch, that forms part of an apiVersion. | [[yaml-and-api]] |
| API server | The front door of the cluster: every read and change goes through it, and it stores state in etcd. | [[architecture]] |
| apiVersion | The group and version of an object's kind, such as apps/v1. | [[yaml-and-api]] |
| Argo CD | A GitOps tool that keeps a cluster equal to what a Git repository says. | [[gitops]] |
| ARN | Amazon Resource Name: the unique identifier of an AWS resource. | [[eks-identity]] |
| Audit log | A record of who did what to the API and when. | [[secrets-supply-chain]] |
| Authentication | Proving who is calling. | [[rbac]] |
| Authorization | Deciding what the caller may do. | [[rbac]] |
| Autoscaling | Adding or removing pods, resources or nodes automatically as demand changes. | [[autoscaling]] |
| Availability zone | A separate group of data centres inside a cloud region that can fail on its own. | [[eks-networking]] |
| AZ rebalancing | Moving capacity so that the zones hold similar numbers of nodes again. | [[eks-production]] |

## B

| Term | Meaning | Chapter |
|---|---|---|
| Backoff | Waiting longer after each failed try, so that retries do not hammer a failing system. | [[troubleshooting]] |
| Base image | The image you start from in a Dockerfile, on top of which your layers are added. | [[containers]] |
| Base64 | A way to write bytes as text; anyone can decode it, so it is not encryption. | [[config]] |
| Bin packing | Placing pods so that nodes are well filled, using fewer of them. | [[performance-capacity]] |
| Blast radius | How much is affected when one thing fails or is broken into. | [[cluster-operations]] |
| Blue-green | Running the old and new versions side by side and switching all traffic in one step. | [[release-strategies]] |
| BuildKit | The modern engine that Docker uses to build images. | [[containers]] |
| Burstable | The quality-of-service class of a pod that requests less than its limits, or sets only some of them. | [[resources]] |

## C

| Term | Meaning | Chapter |
|---|---|---|
| CA (certificate authority) | A trusted party that signs certificates. | [[tls-certificates]] |
| Canary | Sending a small share of traffic to a new version to judge it before going further. | [[release-strategies]] |
| Capability (Linux) | One slice of root's power, such as binding low ports, that can be given or dropped. | [[pod-security]] |
| Capacity planning | Working out how much hardware a system needs, including room for growth and failures. | [[performance-capacity]] |
| Cardinality | The number of different time series a metric produces; high values are costly. | [[observability]] |
| CD (continuous delivery or deployment) | Moving tested changes to environments automatically, with or without a manual approval. | [[ci-pipelines]] |
| cgroup | A Linux feature that limits and measures the CPU and memory of a group of processes. | [[linux-processes]] |
| Chart | A Helm package: templates and default values for a set of objects. | [[helm]] |
| Checksum annotation | A hash of the configuration put on the pod template so that a config change rolls the pods. | [[helm]] |
| CI (continuous integration) | Building and testing every change automatically. | [[ci-pipelines]] |
| CIDR | A notation for a block of IP addresses, such as 10.40.0.0/16. | [[networking-basics]] |
| CloudTrail | The AWS record of calls made to AWS APIs. | [[eks-identity]] |
| CloudWatch | AWS's service for metrics, logs and alarms. | [[observability]] |
| Cluster | A control plane plus the nodes it manages. | [[architecture]] |
| Cluster autoscaler | A component that adds nodes for pods that cannot be placed and removes nodes that are not needed. | [[autoscaling]] |
| ClusterIP | The default Service type: one stable virtual address reachable inside the cluster. | [[services]] |
| ClusterRole | A set of permissions that is not tied to one namespace. | [[rbac]] |
| ClusterRoleBinding | Gives a ClusterRole to a user, group or ServiceAccount across the whole cluster. | [[rbac]] |
| CNI | Container Network Interface: the plugin that gives pods their network. | [[services]] |
| ConfigMap | An object holding non-secret configuration as keys and values. | [[config]] |
| Conntrack | The kernel table that tracks network connections; when it is full, new ones are dropped. | [[performance-capacity]] |
| Container | A process that runs with its own view of files, network and process list, started from an image. | [[containers]] |
| Container runtime | The software on a node that pulls images and runs containers, such as containerd. | [[architecture]] |
| containerd | A widely used container runtime. | [[containers]] |
| Context | A kubeconfig entry that combines a cluster, a user and a default namespace. | [[kubectl]] |
| Control loop | Code that repeatedly compares the wanted state with the real state and acts on the difference. | [[architecture]] |
| Control plane | The components that manage the cluster: API server, etcd, scheduler and controller manager. | [[architecture]] |
| Controller | A control loop that manages one kind of object. | [[architecture]] |
| Controller manager | The process that runs the built-in controllers. | [[architecture]] |
| Cordon | Marking a node so that no new pods are scheduled on it. | [[scheduling]] |
| CoreDNS | The DNS server that answers name lookups inside the cluster. | [[services]] |
| CPU throttling | Pausing a process because it has used up its CPU limit for the current time slice. | [[resources]] |
| CrashLoopBackOff | The state of a container that keeps exiting and is restarted after growing delays. | [[probes-and-lifecycle]] |
| CRD | CustomResourceDefinition: an object that adds a new kind to the Kubernetes API. | [[operators-crds]] |
| CreateContainerConfigError | A pod cannot start because something it refers to, often a ConfigMap or Secret key, is missing. | [[troubleshooting]] |
| CRI | Container Runtime Interface: how the kubelet talks to the container runtime. | [[architecture]] |
| CronJob | Creates a Job on a repeating schedule. | [[jobs-daemonsets]] |
| CSI | Container Storage Interface: the plugin system for storage drivers. | [[storage]] |
| Custom resource | An object of a kind added by a CRD. | [[operators-crds]] |

## D

| Term | Meaning | Chapter |
|---|---|---|
| DaemonSet | Runs one pod on every node, or on every matching node. | [[jobs-daemonsets]] |
| Declarative | Describing the state you want and letting the system reach it, instead of listing steps. | [[yaml-and-api]] |
| Deployment | Manages a set of identical, replaceable pods and updates them gradually. | [[deployments]] |
| Digest | A fingerprint of an image's content; unlike a tag it cannot be moved. | [[containers]] |
| Disaster recovery | The plan and tools for bringing a system back after a large failure. | [[eks-production]] |
| Distroless | An image that holds only the application and what it needs, without a shell or package manager. | [[pod-security]] |
| DNS | The system that turns names into addresses. | [[networking-basics]] |
| Docker Desktop | An application that runs containers on your computer. | [[containers]] |
| Dockerfile | The text file of steps that builds an image. | [[containers]] |
| Downward API | A way for a pod to read facts about itself, such as its name, as variables or files. | [[config]] |
| Drain | Evicting the pods of a node, respecting disruption budgets, before maintenance. | [[scheduling]] |
| Drift | A difference between what is declared, in Git or in code, and what really exists. | [[gitops]] |
| Dry run | Checking what a command would do without doing it. | [[kubectl]] |

## E

| Term | Meaning | Chapter |
|---|---|---|
| EBS | Elastic Block Store: AWS network disks that live in one availability zone. | [[storage]] |
| ECR | Elastic Container Registry: AWS's private image registry. | [[eks-production]] |
| EFS | Elastic File System: AWS's shared network file system that many pods can mount. | [[eks-production]] |
| Egress | Traffic leaving a pod or a network. | [[network-policy]] |
| EKS | Elastic Kubernetes Service: Kubernetes with a control plane that AWS runs. | [[eks-networking]] |
| EKS add-on | A cluster component, such as CoreDNS, that EKS can install and update for you. | [[eks-production]] |
| Elastic IP | A fixed public IPv4 address in AWS. | [[eks-networking]] |
| emptyDir | A scratch volume that lives as long as its pod. | [[storage]] |
| Encryption at rest | Keeping stored data, such as Secrets in etcd, encrypted on disk. | [[secrets-supply-chain]] |
| EndpointSlice | The list of ready pod addresses behind a Service. | [[services]] |
| ENI | Elastic Network Interface: a virtual network card in AWS. | [[eks-networking]] |
| Ephemeral container | A temporary container added to a running pod to debug it. | [[troubleshooting]] |
| Error budget | The amount of failure an SLO allows before you must slow down changes. | [[observability]] |
| etcd | The key-value database that holds all cluster state. | [[architecture]] |
| Event | A short-lived record of something that happened to an object, such as a failed pull. | [[troubleshooting]] |
| Eviction | Removing a pod from a node, for maintenance or because the node is short of resources. | [[resources]] |
| Exec probe | A probe that runs a command inside the container and checks its exit code. | [[probes-and-lifecycle]] |
| Exit code | The number a process returns when it ends; 0 means success. | [[linux-processes]] |
| Expand and contract | Changing a schema or API in steps so that old and new code both keep working. | [[release-strategies]] |
| External Secrets | A controller that copies secrets from an external manager into Kubernetes Secrets. | [[secrets-supply-chain]] |
| ExternalDNS | A controller that writes DNS records from Services and Ingresses. | [[eks-networking]] |
| ExternalName | A Service that is only a DNS alias for a name outside the cluster. | [[services]] |
| externalTrafficPolicy | A Service setting that chooses whether outside traffic may hop between nodes; Local keeps the client address. | [[services]] |

## F

| Term | Meaning | Chapter |
|---|---|---|
| Failover | Switching to a standby copy when the primary fails. | [[data-services]] |
| Fargate | AWS compute that runs each pod without you managing a node. | [[eks-production]] |
| Field selector | A server-side filter on object fields, such as status.phase. | [[kubectl]] |
| Finalizer | A marker that stops an object being removed until some cleanup is done. | [[yaml-and-api]] |
| Flow log | An AWS record of network connections and whether they were accepted or rejected. | [[eks-networking]] |
| Flux | A GitOps tool that applies what is in Git to a cluster. | [[gitops]] |
| FQDN | A fully qualified domain name, such as web.default.svc.cluster.local. | [[services]] |

## G

| Term | Meaning | Chapter |
|---|---|---|
| Gateway | A Gateway API object that describes an entry point with its listeners. | [[ingress-gateway]] |
| Gateway API | The newer set of objects for routing traffic into a cluster. | [[ingress-gateway]] |
| GatewayClass | Says which implementation handles a Gateway. | [[ingress-gateway]] |
| GitOps | Running systems by keeping their wanted state in Git and letting an agent apply it. | [[gitops]] |
| Golden signals | Latency, traffic, errors and saturation: four measures worth watching for any service. | [[observability]] |
| Graceful shutdown | Finishing current work after SIGTERM before exiting. | [[probes-and-lifecycle]] |
| Grafana | A tool for dashboards and alerts over metrics and logs. | [[observability]] |
| Graviton | AWS's arm64 processors. | [[eks-production]] |
| Guaranteed | The quality-of-service class of a pod whose requests equal its limits. | [[resources]] |

## H

| Term | Meaning | Chapter |
|---|---|---|
| Headless Service | A Service without a virtual IP; DNS returns the pod addresses. | [[services]] |
| Health check | A test that a load balancer or kubelet uses to decide whether something is working. | [[probes-and-lifecycle]] |
| Helm | The package manager for Kubernetes. | [[helm]] |
| Helm hook | A Job or other object Helm runs at a certain moment, such as before an upgrade. | [[helm]] |
| hostPath | A volume that mounts a directory of the node; risky and tied to that node. | [[storage]] |
| HPA | HorizontalPodAutoscaler: changes the number of pods from measured load. | [[autoscaling]] |
| HTTPRoute | A Gateway API object with the rules that send HTTP requests to Services. | [[ingress-gateway]] |

## I

| Term | Meaning | Chapter |
|---|---|---|
| IAM | AWS Identity and Access Management: who may do what in AWS. | [[eks-identity]] |
| Idempotent | Safe to run more than once with the same result. | [[jobs-daemonsets]] |
| Image | A read-only package of files and settings from which containers start. | [[containers]] |
| Image layer | One step of an image; unchanged layers are cached and shared. | [[containers]] |
| ImagePullBackOff | A pod cannot download its image and waits longer between tries. | [[troubleshooting]] |
| IMDS | Instance Metadata Service: a local address where an EC2 machine hands out information and credentials. | [[eks-identity]] |
| Immutable tag | An image tag that the registry does not allow to be overwritten. | [[secrets-supply-chain]] |
| Incident | An unplanned event that hurts users or threatens to. | [[incidents]] |
| Infrastructure as code | Describing servers, networks and services in files that a tool applies. | [[infrastructure-as-code]] |
| Ingress | Traffic coming in; also the older object for HTTP routing into a cluster. | [[ingress-gateway]] |
| Ingress controller | The program that reads Ingress objects and routes the traffic. | [[ingress-gateway]] |
| Init container | A container that runs to completion before the main containers start. | [[pods]] |
| Internet gateway | The VPC component that connects public subnets to the internet. | [[eks-networking]] |
| IP address | The number that identifies a network interface. | [[networking-basics]] |
| IRSA | IAM Roles for Service Accounts: pods get AWS roles through OIDC. | [[eks-identity]] |

## J

| Term | Meaning | Chapter |
|---|---|---|
| Job | Runs pods until a set number of them succeed. | [[jobs-daemonsets]] |
| JSONPath | A small language for picking fields from kubectl output. | [[kubectl]] |

## K

| Term | Meaning | Chapter |
|---|---|---|
| Karpenter | A controller that creates right-sized nodes for waiting pods. | [[autoscaling]] |
| KEDA | A project that scales workloads from events such as queue length, down to zero if wanted. | [[autoscaling]] |
| Kernel | The core of an operating system; containers on a node share it. | [[linux-processes]] |
| Kind | The type of an object, such as Pod or Service. | [[yaml-and-api]] |
| kind (tool) | Kubernetes in Docker: a tool for local clusters. |  |
| kube-proxy | The node component that makes Service addresses work. | [[services]] |
| kubeadm | A tool that installs and upgrades Kubernetes on your own machines. | [[cluster-operations]] |
| kubeconfig | The file with cluster addresses, credentials and contexts that kubectl reads. | [[kubectl]] |
| kubectl | The command line tool for the Kubernetes API. | [[kubectl]] |
| kubelet | The agent on each node that starts containers and reports their state. | [[architecture]] |
| Kustomize | A tool that changes plain YAML through overlays without templates. | [[kustomize]] |

## L

| Term | Meaning | Chapter |
|---|---|---|
| Label | A key and value on an object that selectors use to find it. | [[yaml-and-api]] |
| Latency | The time a request takes. | [[performance-capacity]] |
| Layer 4 and layer 7 | Network levels: layer 4 sees connections (TCP), layer 7 sees requests (HTTP). | [[networking-basics]] |
| Least privilege | Giving each identity only what it needs. | [[rbac]] |
| Limit | The most of a resource a container may use. | [[resources]] |
| LimitRange | Sets default, minimum and maximum resources for containers in a namespace. | [[resources]] |
| Liveness probe | A check whose failure makes the kubelet restart the container. | [[probes-and-lifecycle]] |
| Load balancer | Spreads connections or requests over several servers. | [[services]] |
| Load test | Putting planned traffic on a system to find its limits before users do. | [[performance-capacity]] |
| Loki | A log store that indexes labels rather than the full text. | [[observability]] |

## M

| Term | Meaning | Chapter |
|---|---|---|
| Managed node group | EC2 nodes that EKS creates, updates and replaces as a group. | [[eks-production]] |
| Manifest | A YAML or JSON file that describes objects. | [[yaml-and-api]] |
| Metrics | Numbers measured over time, such as requests per second. | [[observability]] |
| metrics-server | Supplies current CPU and memory use to kubectl top and the autoscaler. | [[autoscaling]] |
| Mi (mebibyte) | 1,048,576 bytes; the usual unit for memory in manifests. | [[resources]] |
| Microservices | A system built from small services that are deployed separately. | [[why-kubernetes]] |
| Migration | A change to a database schema, run as part of a release. | [[data-services]] |
| Millicore | A thousandth of a CPU core, written as 100m. | [[resources]] |
| Multi-AZ | Keeping copies in several availability zones. | [[eks-production]] |
| Mutual TLS | TLS where both sides prove who they are with certificates. | [[tls-certificates]] |

## N

| Term | Meaning | Chapter |
|---|---|---|
| Namespace (Kubernetes) | A named area of a cluster that groups objects and scopes names, rights and quotas. | [[yaml-and-api]] |
| Namespace (Linux) | A kernel feature that gives a process its own view of something, such as the network. | [[linux-processes]] |
| NAT | Network address translation: rewriting addresses as packets pass. | [[networking-basics]] |
| NAT gateway | A managed AWS service that lets private machines call out to the internet. | [[eks-networking]] |
| Network ACL | A stateless allow and deny list on an AWS subnet. | [[eks-networking]] |
| NetworkPolicy | Rules that say which pods may talk to which. | [[network-policy]] |
| NLB | AWS Network Load Balancer: balances TCP and UDP connections. | [[eks-networking]] |
| Node | A machine, real or virtual, that runs pods. | [[architecture]] |
| Node selector | Restricts a pod to nodes with given labels. | [[scheduling]] |
| NodePort | A Service type that opens the same port on every node. | [[services]] |

## O

| Term | Meaning | Chapter |
|---|---|---|
| OCI | Open Container Initiative: the standards for images and runtimes. | [[containers]] |
| OIDC | OpenID Connect: a standard for proving identity with signed tokens. | [[eks-identity]] |
| OOMKilled | A container stopped because it used more memory than its limit. | [[resources]] |
| Operator | A controller that knows how to run a particular piece of software from custom resources. | [[operators-crds]] |
| Orchestrator | Software that places and keeps containers running across machines. | [[why-kubernetes]] |
| Overlay (Kustomize) | A folder of changes applied on top of a base. | [[kustomize]] |
| ownerReference | A link from an object to its parent; deleting the parent removes the child. | [[architecture]] |

## P

| Term | Meaning | Chapter |
|---|---|---|
| Pending | A pod that has been accepted but is not running yet, often because no node fits it or an image is still downloading. | [[troubleshooting]] |
| PID | Process ID: the number of a running process; PID 1 is the first one. | [[linux-processes]] |
| Pipeline | The automated chain from a commit to a running version. | [[ci-pipelines]] |
| Pod | The smallest thing Kubernetes runs: one or more containers sharing network and storage. | [[pods]] |
| Pod Identity | An EKS feature that gives a pod's ServiceAccount an AWS role. | [[eks-identity]] |
| Pod Security Standards | Three levels, privileged, baseline and restricted, that limit what pods may do. | [[pod-security]] |
| PodDisruptionBudget | Limits how many pods of a set may be evicted on purpose at once. | [[scheduling]] |
| Point-in-time restore | Creating a copy of a database as it was at a chosen moment. | [[data-services]] |
| Port | A number that tells which program on a machine a connection is for. | [[networking-basics]] |
| Port forward | A tunnel from your computer to a port in the cluster. | [[kubectl]] |
| Postmortem | A written, blame-free account of an incident and what will change. | [[incidents]] |
| Preemption | Removing lower-priority pods to make room for a higher-priority one. | [[scheduling]] |
| preStop hook | A command or pause that runs before a container is told to stop. | [[probes-and-lifecycle]] |
| PriorityClass | Gives pods a rank for scheduling and preemption. | [[scheduling]] |
| Private subnet | A subnet with no route from the internet. | [[eks-networking]] |
| Probe | A regular check of a container's health. | [[probes-and-lifecycle]] |
| Process | A running program. | [[linux-processes]] |
| Projected volume | A volume that combines several sources, such as a token and a ConfigMap. | [[config]] |
| Prometheus | A system that collects and queries metrics. | [[observability]] |
| PromQL | The query language of Prometheus. | [[observability]] |
| Public subnet | A subnet with a route to an internet gateway. | [[eks-networking]] |
| PV | PersistentVolume: a piece of storage in the cluster. | [[storage]] |
| PVC | PersistentVolumeClaim: a request for storage. | [[storage]] |

## Q

| Term | Meaning | Chapter |
|---|---|---|
| QoS class | Guaranteed, Burstable or BestEffort; it affects which pods are evicted first. | [[resources]] |
| Quorum | The majority of members that must agree for a clustered store to work. | [[cluster-operations]] |

## R

| Term | Meaning | Chapter |
|---|---|---|
| RBAC | Role-based access control: permissions granted through roles and bindings. | [[rbac]] |
| RDS | AWS's managed relational database service. | [[eks-production]] |
| Readiness probe | A check that decides whether a pod receives traffic. | [[probes-and-lifecycle]] |
| Reconciliation | Making the real state match the wanted state, again and again. | [[architecture]] |
| Recreate strategy | Stopping all old pods before starting new ones. | [[deployments]] |
| Region | A geographic area of a cloud, made of several availability zones. | [[eks-networking]] |
| Registry | A server that stores and serves images. | [[containers]] |
| Release | Making a deployed version available to users; also a Helm installation of a chart. | [[release-strategies]] |
| Replica | One of several identical copies. | [[deployments]] |
| ReplicaSet | Keeps a given number of identical pods running; Deployments manage them. | [[deployments]] |
| Request | The amount of a resource reserved for a container and used by the scheduler. | [[resources]] |
| ResourceQuota | A cap on the total resources and objects in a namespace. | [[resources]] |
| resourceVersion | A marker of an object's version, used to prevent two writers overwriting each other. | [[yaml-and-api]] |
| Restart policy | Whether a container is restarted after it ends: Always, OnFailure or Never. | [[pods]] |
| Retry | Trying a failed call again; safe only with limits and idempotent actions. | [[performance-capacity]] |
| Reverse proxy | A server that receives requests and passes them to other servers. | [[networking-basics]] |
| Role (AWS IAM) | An identity that others assume to get temporary credentials. | [[eks-identity]] |
| Role (Kubernetes) | A set of permissions inside one namespace. | [[rbac]] |
| RoleBinding | Gives a role to users, groups or ServiceAccounts in one namespace. | [[rbac]] |
| Rollback | Returning to an earlier version. | [[deployments]] |
| Rolling update | Replacing pods a few at a time. | [[deployments]] |
| Rollout | The process of moving a Deployment to a new version. | [[deployments]] |
| Root | The all-powerful user with ID 0. | [[linux-processes]] |
| Route 53 | AWS's DNS service. | [[eks-networking]] |
| Route table | The list of where packets go for each destination in a subnet. | [[eks-networking]] |
| RPO | Recovery point objective: how much data you may lose. | [[eks-production]] |
| RTO | Recovery time objective: how long you may be down. | [[eks-production]] |
| RunAsNonRoot | A setting that stops a container starting as the root user. | [[pod-security]] |
| Runbook | Written first steps for handling an alert or task. | [[incidents]] |

## S

| Term | Meaning | Chapter |
|---|---|---|
| S3 | AWS's object storage. | [[eks-identity]] |
| SBOM | Software bill of materials: a list of what is inside a piece of software. | [[secrets-supply-chain]] |
| Scheduler | The component that picks a node for each new pod. | [[architecture]] |
| seccomp | A Linux filter on which system calls a process may use. | [[pod-security]] |
| Secret | An object for sensitive values such as passwords and tokens. | [[config]] |
| Secrets Manager | AWS's service that stores and rotates secrets. | [[eks-identity]] |
| Security group | A stateful allow list on an AWS network interface. | [[eks-networking]] |
| securityContext | Settings that limit what a pod or container may do on the node. | [[pod-security]] |
| Selector | A query over labels that picks a set of objects. | [[services]] |
| Server-side apply | Applying in the API server, which records who owns each field. | [[kubectl]] |
| Service | A stable name and address for a set of pods. | [[services]] |
| Service mesh | Proxies or agents that add encryption, retries and telemetry between services. | [[observability]] |
| ServiceAccount | The identity a pod uses to talk to the API. | [[rbac]] |
| Sidecar | A helper container that runs beside the main one in the same pod. | [[pods]] |
| SIGKILL | The signal that ends a process at once; it cannot be caught. | [[linux-processes]] |
| Signal | A message the kernel delivers to a process, such as SIGTERM. | [[linux-processes]] |
| SIGTERM | The polite signal asking a process to stop. | [[linux-processes]] |
| Single point of failure | One part whose failure stops the whole system. | [[performance-capacity]] |
| SLI and SLO | A service level indicator is what you measure; the objective is the target for it. | [[observability]] |
| SOPS | A tool that encrypts the values in YAML files so they can live in Git. | [[secrets-supply-chain]] |
| Spot instance | Cheap spare cloud capacity that can be taken back at short notice. | [[performance-capacity]] |
| StartupProbe | A check that holds off the other probes until a slow application has started. | [[probes-and-lifecycle]] |
| StatefulSet | Manages pods that need stable names and their own storage. | [[storage]] |
| Static pod | A pod the kubelet runs from a file on the node, without the API server creating it. | [[cluster-operations]] |
| StorageClass | Describes a kind of storage and how to create it. | [[storage]] |
| STS | AWS Security Token Service: issues temporary credentials. | [[eks-identity]] |
| Subnet | A slice of a network's address range, in one availability zone on AWS. | [[eks-networking]] |
| Subresource | A part of a resource with its own permission, such as pods/log. | [[rbac]] |
| Supply chain | Everything that goes into the software you run, from code to base images. | [[secrets-supply-chain]] |

## T

| Term | Meaning | Chapter |
|---|---|---|
| Taint | A mark on a node that keeps pods away unless they tolerate it. | [[scheduling]] |
| Target group | The set of addresses an AWS load balancer sends to, with health checks. | [[eks-networking]] |
| TCP | The reliable, connection-based transport protocol. | [[networking-basics]] |
| terminationGracePeriodSeconds | The time a pod has to stop before it is killed. | [[probes-and-lifecycle]] |
| Terraform | A tool that creates cloud resources from code and tracks them in a state file. | [[infrastructure-as-code]] |
| Terraform state | The record of what Terraform manages; it can contain secrets. | [[infrastructure-as-code]] |
| Throughput | The amount of work done per unit of time. | [[performance-capacity]] |
| TLS | The protocol that encrypts connections and checks who the server is. | [[tls-certificates]] |
| Toleration | A pod's permission to run on a node with a matching taint. | [[scheduling]] |
| Topology spread constraint | A rule that spreads pods evenly over zones or nodes. | [[scheduling]] |
| Trace | The path of one request through several services, with the time spent in each. | [[observability]] |
| Trust policy | The document on an AWS role that says who may assume it. | [[eks-identity]] |
| TTL | Time to live: how long a DNS answer or cached item stays valid. | [[networking-basics]] |

## U

| Term | Meaning | Chapter |
|---|---|---|
| UDP | A transport protocol without connections or delivery guarantees. | [[networking-basics]] |

## V

| Term | Meaning | Chapter |
|---|---|---|
| Velero | A tool that backs up cluster objects and volumes. | [[cluster-operations]] |
| Version skew | The allowed difference between versions of cluster components. | [[cluster-operations]] |
| Volume | Storage that a container can mount. | [[storage]] |
| volumeBindingMode | Says whether a volume is created at once or when a pod first uses the claim. | [[storage]] |
| VolumeSnapshot | A point-in-time copy of a volume. | [[storage]] |
| VPA | VerticalPodAutoscaler: recommends or sets requests for pods. | [[autoscaling]] |
| VPC | Virtual Private Cloud: your private network in a cloud region. | [[eks-networking]] |
| VPC CNI | AWS's pod network plugin, which gives pods VPC addresses. | [[eks-networking]] |
| VPC endpoint | A private way from a VPC to an AWS service. | [[eks-networking]] |

## W

| Term | Meaning | Chapter |
|---|---|---|
| Warm standby | A small working copy of a system kept ready to take over. | [[eks-production]] |
| Watch | A long request that streams changes to objects as they happen. | [[architecture]] |
| Webhook (admission) | A service the API server calls to check or change writes. | [[operators-crds]] |
| Worker node | A node that runs application pods. | [[architecture]] |
| Workload | An application running on the cluster, or the object that manages it. | [[deployments]] |

## X

| Term | Meaning | Chapter |
|---|---|---|
| X.509 certificate | The standard certificate format used for TLS and cluster identity. | [[tls-certificates]] |

## Y

| Term | Meaning | Chapter |
|---|---|---|
| YAML | A text format for structured data, used for Kubernetes manifests. | [[yaml-and-api]] |

## Z

| Term | Meaning | Chapter |
|---|---|---|
| Zombie process | A finished process whose parent has not yet collected its exit status. | [[linux-processes]] |
