---
summary: Read and design the AWS network under an EKS cluster, follow a packet through it, and find where a connection is blocked.
time: 60 min
skills: aws-network
---

You know what a pod, a Service and an Ingress are. On AWS, each of them lands on top of a network that you, not Kubernetes, have to design. This chapter explains that network from zero, shows how Amazon's managed Kubernetes (**EKS**, Elastic Kubernetes Service) uses it, and gives you a method for "it does not connect". The browser cluster cannot run AWS, so the commands here are for your own machine.

> [!WARNING]
> Commands that create AWS resources cost money from the moment they succeed. Use a separate **sandbox account** that holds nothing important, set a budget alert first, and delete everything the same day. NAT gateways, load balancers and clusters keep billing while you sleep.

## The model: an address range with doors

AWS is split into **regions**: separate geographic areas such as `eu-west-1` (Ireland) or `us-east-1` (Virginia). Each region has several **availability zones** (AZs): groups of data centres with their own power and cooling, close enough to each other that traffic between them is fast. Zones are named like `eu-west-1a`. The idea behind them is simple: one zone can fail, so you put copies of your system in more than one.

Inside one region you create a **VPC** (Virtual Private Cloud): your own private network. A VPC has an address range written in **CIDR** notation, such as `10.40.0.0/16`. The `/16` says that the first 16 bits are fixed, which leaves 65,536 addresses. See [[networking-basics]] if CIDR is new.

A **subnet** is a slice of the VPC that lives in exactly **one** zone. A **route table** is attached to each subnet and answers one question: "a packet leaves for this address, where does it go next?".

Look at the picture below for the three kinds of subnet and the doors that lead out.

```mermaid
flowchart TD
  net((Internet)) --> igw["Internet gateway"]
  igw --> pub["Public subnets<br/>load balancer, NAT gateway"]
  pub --> priv["Private subnets<br/>nodes and pods"]
  priv --> db["Database subnets<br/>no route to the internet"]
  priv -->|"outbound only"| nat["NAT gateway"]
  nat --> igw
  priv -->|"no internet needed"| vpce["VPC endpoints<br/>S3, ECR and others"]
```

| Door | What it is | Direction |
|---|---|---|
| **Internet gateway** (IGW) | connects the VPC to the internet for things with a public address | in and out |
| **NAT gateway** | lets private things call out, using the gateway's public address | out only (answers return) |
| **VPC endpoint** | a private way to an AWS service, without the internet | out |
| Peering, Transit Gateway, VPN, Direct Connect | links to other VPCs and offices | in and out |

### What makes a subnet public

AWS has no "public" switch on a subnet. A subnet is **public** if its route table has a route `0.0.0.0/0` (meaning "everything else") to an internet gateway. It is **private** if it does not. A tag named `private` changes nothing.

```predict
Your database subnet has a name tag "private-db", but somebody attached it to the route table that sends `0.0.0.0/0` to the internet gateway. Is it private?
---
No. It is public. The name is only a label for humans. Whether a subnet is public depends only on its route table. (The database would also need a public address to be reached from outside, but you have removed one of the walls.)
```

## Plan the addresses first

You cannot easily take this decision back. A subnet **cannot be resized**, and AWS reserves 5 addresses in every subnet. A `/24` gives 251 usable addresses, a `/20` gives 4,091.

In an EKS private subnet, addresses are used by every node, by **every pod** (with the default network plugin), by load balancers and by the network interfaces that EKS creates for its control plane (leave at least 16 free per subnet for upgrades).

A sensible plan for a small production system, spread over three zones:

| Subnet | Zone a | Zone b | Zone c | Route `0.0.0.0/0` to | Holds |
|---|---|---|---|---|---|
| public | `10.40.0.0/24` | `10.40.1.0/24` | `10.40.2.0/24` | internet gateway | load balancers, NAT |
| private | `10.40.16.0/20` | `10.40.32.0/20` | `10.40.48.0/20` | NAT gateway | nodes and pods |
| database | `10.40.100.0/24` | `10.40.101.0/24` | `10.40.102.0/24` | nothing | database |

Rules:

1. Make private subnets large. Public and database subnets can be small.
2. The VPC range must not overlap with your office, other VPCs, or anything you might connect later. Overlapping networks cannot be joined.
3. Use three zones from the start, even with only two nodes. Adding a zone later means new subnets and new node groups.
4. The **Service range** of the cluster (where ClusterIPs come from) must not overlap with the VPC either, and cannot be changed after creation.

## Build it, so you know the parts

For real systems, use Terraform ([[infrastructure-as-code]]). Typing it once by hand in a sandbox teaches the parts. The NAT gateway is billed from the moment it exists.

```sh local
export AWS_REGION=eu-west-1
VPC=$(aws ec2 create-vpc --cidr-block 10.40.0.0/16 --query Vpc.VpcId --output text)
# EKS needs both DNS settings on
aws ec2 modify-vpc-attribute --vpc-id $VPC --enable-dns-support
aws ec2 modify-vpc-attribute --vpc-id $VPC --enable-dns-hostnames

# one public and one private subnet in zone a (repeat for b and c)
PUB=$(aws ec2 create-subnet --vpc-id $VPC --availability-zone ${AWS_REGION}a \
  --cidr-block 10.40.0.0/24 --query Subnet.SubnetId --output text)
PRIV=$(aws ec2 create-subnet --vpc-id $VPC --availability-zone ${AWS_REGION}a \
  --cidr-block 10.40.16.0/20 --query Subnet.SubnetId --output text)

# internet gateway and NAT gateway (the NAT gateway costs money every hour)
IGW=$(aws ec2 create-internet-gateway --query InternetGateway.InternetGatewayId --output text)
aws ec2 attach-internet-gateway --internet-gateway-id $IGW --vpc-id $VPC
EIP=$(aws ec2 allocate-address --domain vpc --query AllocationId --output text)
NAT=$(aws ec2 create-nat-gateway --subnet-id $PUB --allocation-id $EIP \
  --query NatGateway.NatGatewayId --output text)
aws ec2 wait nat-gateway-available --nat-gateway-ids $NAT

# route tables: public goes to the internet gateway, private to the NAT gateway
RT_PUB=$(aws ec2 create-route-table --vpc-id $VPC --query RouteTable.RouteTableId --output text)
RT_PRIV=$(aws ec2 create-route-table --vpc-id $VPC --query RouteTable.RouteTableId --output text)
aws ec2 create-route --route-table-id $RT_PUB --destination-cidr-block 0.0.0.0/0 --gateway-id $IGW
aws ec2 create-route --route-table-id $RT_PRIV --destination-cidr-block 0.0.0.0/0 --nat-gateway-id $NAT
aws ec2 associate-route-table --route-table-id $RT_PUB --subnet-id $PUB
aws ec2 associate-route-table --route-table-id $RT_PRIV --subnet-id $PRIV

# S3 traffic goes through a free gateway endpoint, not through NAT
aws ec2 create-vpc-endpoint --vpc-id $VPC --vpc-endpoint-type Gateway \
  --service-name com.amazonaws.$AWS_REGION.s3 --route-table-ids $RT_PRIV

# tags that tell the load balancer controller where it may put load balancers
aws ec2 create-tags --resources $PUB  --tags Key=kubernetes.io/role/elb,Value=1
aws ec2 create-tags --resources $PRIV --tags Key=kubernetes.io/role/internal-elb,Value=1
```

To check a network, whoever built it, use `aws ec2 describe-subnets` and `describe-route-tables` (filter by `vpc-id`): for each subnet, note its zone, its free addresses and where `0.0.0.0/0` points.

## Security groups and network ACLs

A **security group** is a guest list attached to a **network interface** (an ENI, Elastic Network Interface: the virtual network card of a node, a load balancer or a database).

- It has only **allow** rules. All rules of all groups on an interface are added together.
- It is **stateful**: if a connection is allowed in, the answer may go back out without a rule.
- The source of a rule can be an address range **or another security group**. "Allow from `sg-nodes`" means "from any interface that wears `sg-nodes`". Addresses change; this badge does not.
- A new group allows nothing in and everything out.

A **network ACL** (access control list) guards a whole subnet and works differently:

| | Security group | Network ACL |
|---|---|---|
| Attached to | a network interface | a subnet |
| Rules | allow only | allow and deny, numbered, first match wins |
| Memory | stateful | **stateless**: you must also allow the answers |
| Default | nothing in, all out | all in, all out |
| Use it for | almost everything | blocking an address range in a hurry |

> [!TRAP]
> Someone "hardens" a subnet's ACL so it allows only port 443 in. Every outbound call breaks. A pod calls out from a random port such as 41000, the answer comes back **to** port 41000, and the stateless ACL drops it. Leave ACLs at their defaults unless you have a written reason.

## How EKS uses the network

EKS runs the control plane for you, in an AWS account you never see. To talk to your nodes it places a few network interfaces (two to four) into subnets of **your** VPC.

Look at where the two kinds of traffic to the API server go.

```mermaid
flowchart TD
  you["You: kubectl"] -->|"public endpoint, allowed addresses only"| api["API server<br/>in the AWS account"]
  node["Node in private subnet"] -->|"private endpoint, inside the VPC"| eni["Control plane ENIs<br/>in your subnets"]
  eni --> api
  api -->|"logs, exec, webhooks"| eni2["same ENIs"]
  eni2 --> node
```

### The API endpoint

The API server has a **public** endpoint, a **private** one, or both.

| Setting | Your laptop | Nodes | When |
|---|---|---|---|
| public only (the default) | reachable from anywhere | leave the VPC to reach it | tutorials only |
| public with allow-list, plus private | from listed addresses | stay inside the VPC | the common production choice |
| private only | through a VPN or a machine inside the VPC | stay inside the VPC | strictest |

A public endpoint does not mean anyone can use the cluster: every request still needs AWS credentials and permissions (see [[eks-identity]]). The allow-list matters for the day a credential leaks.

```sh local
aws eks update-cluster-config --name shop --resources-vpc-config \
  endpointPublicAccess=true,publicAccessCidrs="203.0.113.5/32",endpointPrivateAccess=true
aws eks describe-cluster --name shop --query cluster.resourcesVpcConfig
```

If you restrict the public endpoint to your office and leave private access off, the nodes are locked out too, because they also use the public endpoint. They turn `NotReady`.

### Nodes live in private subnets

Put nodes in private subnets. They have no public address, nobody on the internet can connect to them, and they call out through the NAT gateway. To pull images from **ECR** (Elastic Container Registry, AWS's image registry) and to talk to other AWS services, they use NAT or VPC endpoints.

Useful endpoints for a private cluster: `s3` (gateway, free, ECR keeps image layers in S3), and interface endpoints for `ecr.api`, `ecr.dkr`, `sts`, `eks-auth`, `logs`, `ec2` and `elasticloadbalancing`. An **interface endpoint** puts a private address for the service into your subnet. Each one costs a small amount per hour in each zone, plus per gigabyte, so add the ones whose NAT traffic is larger than their price, or all of them if the cluster must have no internet access at all.

### The VPC CNI: pods get real VPC addresses

A **CNI plugin** (Container Network Interface) gives pods their network. EKS's default is the **Amazon VPC CNI**. Instead of building a separate overlay network, it gives each pod an address from your subnet.

To do that it attaches extra network interfaces to the node and gives each one several secondary addresses. A pod's address is one of them, so it is reachable from anywhere in the VPC, and security groups and flow logs see it.

```mermaid
flowchart TD
  subgraph node["Node m7g.large"]
    e1["ENI 1<br/>node address + 9 spare"]
    e2["ENI 2<br/>9 spare"]
    e3["ENI 3<br/>9 spare"]
  end
  e1 --> p1["pods get spare addresses"]
  e2 --> p1
  e3 --> p1
  p1 --> sub["taken from the subnet<br/>10.40.16.0/20"]
```

The catch: an instance type limits how many interfaces and addresses it can have. An `m7g.large` allows 3 interfaces with 10 addresses each. The first address of each interface is the interface's own, so the maximum number of pods is `3 × (10 − 1) + 2 = 29`. (The 2 are pods that use the node's own network.)

**Prefix delegation** raises the limit. Each slot on an interface holds a block of 16 addresses (a `/28`) instead of one. The arithmetic then allows hundreds, so the limit AWS recommends (110 pods on small nodes) becomes the real one.

```sh local
kubectl -n kube-system set env daemonset aws-node ENABLE_PREFIX_DELEGATION=true
kubectl -n kube-system set env daemonset aws-node WARM_PREFIX_TARGET=1
kubectl -n kube-system get daemonset aws-node -o yaml | grep -A1 PREFIX
```

The node's `maxPods` setting must be raised as well (usually through the node group's launch settings), and only new nodes pick up the change. For an add-on managed by EKS, set these values in the add-on configuration instead, or EKS may put them back.

> [!TRAP]
> A prefix needs 16 **contiguous** free addresses. A subnet can show 60 free addresses and have no free `/28` at all, because they are scattered. Pods then fail with an error about insufficient CIDR blocks while the console says there is room. Use large subnets that hold little else, or reserve prefixes with a subnet CIDR reservation.

### Running out of addresses

When the subnet is empty, new pods stay in `ContainerCreating` and the events mention that no IP address could be assigned. Ways out:

- **Plan larger subnets** (best, and only possible before you build).
- **Add subnets** and node groups that use them.
- **Custom networking**: give pods addresses from a different, secondary range of the VPC, often `100.64.0.0/16` (a range reserved for this sort of shared use). Nodes keep their addresses; pods use new subnets defined by an `ENIConfig` object per zone. It works, but it adds moving parts and slightly lowers pod density.
- **IPv6** clusters, which effectively never run out. Choose this at cluster creation.

```yaml file=eniconfig-a.yaml local
apiVersion: crd.k8s.amazonaws.com/v1alpha1
kind: ENIConfig
metadata:
  name: eu-west-1a
spec:
  subnet: subnet-0123456789abcdef0
  securityGroups:
    - sg-0123456789abcdef0
```

```sh local
kubectl -n kube-system set env daemonset aws-node AWS_VPC_K8S_CNI_CUSTOM_NETWORK_CFG=true
kubectl -n kube-system set env daemonset aws-node ENI_CONFIG_LABEL_DEF=topology.kubernetes.io/zone
kubectl apply -f eniconfig-a.yaml
```

> [!NOTE]
> Some clusters replace the VPC CNI with Cilium or Calico. Addressing, pod density and security groups then behave differently.

### Security groups in an EKS system

EKS creates a **cluster security group** and puts it on the control plane interfaces and on the nodes of managed node groups. It allows everything from itself, so nodes and control plane can talk freely. With the VPC CNI, pods by default wear the security groups of their node.

So a database rule "allow 5432 from the cluster security group" admits **every pod in the cluster**. Three layers answer three questions:

| Question | Answered by |
|---|---|
| May the cluster reach the database? | security group |
| May this service reach the database? | [[network-policy\|NetworkPolicy]] (the VPC CNI can enforce it if you enable it) |
| May this user read this table? | the database's own users and grants |

```sh local
SG_CLUSTER=$(aws eks describe-cluster --name shop \
  --query cluster.resourcesVpcConfig.clusterSecurityGroupId --output text)
aws ec2 authorize-security-group-ingress --group-id sg-0db0000000000000 \
  --ip-permissions "IpProtocol=tcp,FromPort=5432,ToPort=5432,UserIdGroupPairs=[{GroupId=$SG_CLUSTER}]"
```

**Security groups for pods** gives selected pods their own groups, so that only the `api` pods, and not the others, can reach the database. You enable `ENABLE_POD_ENI` on the VPC CNI and write a `SecurityGroupPolicy`. It needs instance types that support it (current Nitro types do, the `t` family does not) and limits how many such pods fit on a node.

```yaml file=sgp.yaml local
apiVersion: vpcresources.k8s.aws/v1beta1
kind: SecurityGroupPolicy
metadata:
  name: api-to-db
  namespace: shop
spec:
  podSelector:
    matchLabels:
      app: api
  securityGroups:
    groupIds:
      - sg-0a1b2c3d4e5f67890
```

## Load balancers: from YAML to AWS

You do not create the load balancer yourself. You write a Service or an Ingress, and the **AWS Load Balancer Controller**, running in your cluster with its own AWS permissions, creates the AWS objects. Without it, a Service of type `LoadBalancer` gets an older, limited kind of load balancer and an Ingress does nothing.

```mermaid
flowchart TD
  yaml["Your Service or Ingress"] --> ctrl["AWS Load Balancer Controller"]
  ctrl -->|"calls AWS APIs"| lb["Load balancer"]
  lb --> li["Listener<br/>port 443 with certificate"]
  li --> tg["Target group"]
  tg -->|"instance targets"| np["node port on each node"]
  tg -->|"ip targets"| pod["pod addresses"]
```

| You write | AWS creates | Works at |
|---|---|---|
| Service of type `LoadBalancer` | **NLB** (Network Load Balancer) | TCP and UDP (layer 4) |
| Ingress with class `alb` | **ALB** (Application Load Balancer) | HTTP and HTTPS: paths, hosts, redirects (layer 7) |

The controller also supports the Gateway API (see [[ingress-gateway]]) in recent versions; check its documentation for what is covered.

**Choose an ALB** when AWS should route HTTP for you, terminate TLS, and attach a web application firewall. **Choose an NLB** when you need plain TCP, a static address per zone, very low latency, or you already run your own HTTP proxy inside the cluster.

### Instance or IP targets

| Target type | The balancer sends to | Notes |
|---|---|---|
| `instance` | a node port on each node; the node forwards to a pod | works with any CNI; an extra hop; the Service needs a NodePort |
| `ip` | the pod address directly | needs pods with VPC addresses (the VPC CNI); one hop less; works with Fargate |

With `ip` targets, also turn on **pod readiness gates** (a label on the namespace). Then a new pod counts as ready only once the balancer sees it healthy, so a rollout does not remove old pods too early.

### Subnet tags

The controller finds subnets by tag:

| Tag | Value | Used for |
|---|---|---|
| `kubernetes.io/role/elb` | `1` | internet-facing balancers, on public subnets |
| `kubernetes.io/role/internal-elb` | `1` | internal balancers, on private subnets |

A missing tag is the most common reason for a Service stuck with `EXTERNAL-IP <pending>`.

### A Service and an Ingress, written out

```yaml file=edge-nlb.yaml local
apiVersion: v1
kind: Service
metadata:
  name: edge
  namespace: shop
  annotations:
    service.beta.kubernetes.io/aws-load-balancer-scheme: internet-facing   # default is internal
    service.beta.kubernetes.io/aws-load-balancer-nlb-target-type: ip
spec:
  type: LoadBalancer
  loadBalancerClass: service.k8s.aws/nlb
  selector:
    app: edge
  ports:
    - port: 80
      targetPort: 8080
```

```yaml file=edge-alb.yaml local
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: edge
  namespace: shop
  annotations:
    alb.ingress.kubernetes.io/scheme: internet-facing
    alb.ingress.kubernetes.io/target-type: ip
    alb.ingress.kubernetes.io/listen-ports: '[{"HTTPS":443}]'
    alb.ingress.kubernetes.io/certificate-arn: arn:aws:acm:eu-west-1:123456789012:certificate/00000000-0000-0000-0000-000000000000
    alb.ingress.kubernetes.io/healthcheck-path: /healthz
spec:
  ingressClassName: alb
  rules:
    - host: shop.example.com
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: edge
                port:
                  number: 80
```

```sh local
# install the controller with Helm (its IAM role comes first), then:
kubectl apply -f edge-alb.yaml
kubectl -n shop get ingress edge
kubectl -n kube-system logs deploy/aws-load-balancer-controller --tail=50
```

Each load balancer costs money per hour and by usage. A Service of type `LoadBalancer` per application adds up, so one Ingress (or Gateway) that serves many applications is the usual design. The `alb.ingress.kubernetes.io/group.name` annotation lets several Ingresses share one ALB.

## DNS and certificates

**Route 53** is AWS's DNS service. A **hosted zone** holds the records of one domain. For an AWS load balancer you create an **alias** record: like a CNAME, but allowed at the top of the domain (`example.com`) and free to query.

**ExternalDNS** is a controller that watches Services and Ingresses and writes the records for you. It reads the `host` of an Ingress, or the annotation `external-dns.alpha.kubernetes.io/hostname` on a Service. It writes a matching TXT record to mark what it owns, so it does not overwrite records that people made.

**ACM** (AWS Certificate Manager) issues free TLS certificates for AWS load balancers. You prove you own the domain with a DNS record. Keep that record: renewal uses it again. See [[tls-certificates]].

## The four journeys

Most network problems are one missing hop on one of four paths.

### 1. Internet to pod

With an ALB and `ip` targets. Each arrow needs a rule.

```mermaid
sequenceDiagram
  participant C as Client
  participant D as Route 53
  participant L as ALB (public subnet)
  participant P as Pod (private subnet)
  C->>D: where is shop.example.com?
  D-->>C: addresses of the ALB
  C->>L: HTTPS 443
  L->>P: HTTP to the pod address, port 8080
  P-->>L: answer
  L-->>C: answer
```

Needed: the DNS record; a certificate for that name; the ALB in public subnets and `internet-facing`; the ALB's security group open on 443; the pod's security group allowing the ALB's group on 8080 (the controller manages this); any NetworkPolicy allowing traffic from the ALB's addresses.

### 2. Pod to internet

```mermaid
sequenceDiagram
  participant P as Pod
  participant N as Node
  participant G as NAT gateway
  participant S as Outside service
  P->>N: request from pod address
  N->>G: source rewritten to node address
  G->>S: source rewritten to the NAT's public address
  S-->>G: answer
  G-->>N: answer
  N-->>P: answer
```

Needed: DNS resolution, egress allowed by NetworkPolicy, the private route `0.0.0.0/0` to the NAT, the NAT gateway *available* in a public subnet, and that subnet's route to the internet gateway. The outside service sees the NAT's public address, so give that one to partners who keep an allow-list.

### 3. Pod to pod across nodes

```mermaid
sequenceDiagram
  participant A as Pod A on node 1
  participant V as VPC network
  participant B as Pod B on node 2
  A->>V: packet to B's VPC address
  V->>B: routed like any VPC address
  B-->>A: answer, the same way back
```

With the VPC CNI there is no tunnel. Needed: the node security groups allow each other, and NetworkPolicy allows the flow.

### 4. Pod to an AWS API or a database

```mermaid
sequenceDiagram
  participant P as Pod
  participant E as VPC endpoint or NAT
  participant A as AWS API (S3, SQS, ...)
  participant DB as Database
  P->>A: via endpoint or NAT, signed with a temporary credential
  A-->>P: answer
  P->>DB: connect to 5432 on a private address
  DB-->>P: answer
  Note over E,A: the endpoint keeps this traffic off the internet
```

For an AWS API the pod also needs **permission**, not only a path ([[eks-identity]]). For a database, the path is the VPC's own `local` route (always present); the database's security group must admit the pod's group, and the client should use TLS.

## Break it: what fails and how to see it

| Symptom | Likely cause | Where to look |
|---|---|---|
| Pods stuck `ContainerCreating` | no free addresses, or no free `/28` | `kubectl describe pod` events; subnet's available address count |
| Pods `Pending`: "Too many pods" | node's pod limit reached | `kubectl describe node`, raise `maxPods` or add nodes |
| `EXTERNAL-IP <pending>` or Ingress without address | controller missing, no IAM permission, or subnets not tagged | `kubectl describe` on the Service or Ingress; controller log |
| Targets `unhealthy` | security group blocks the balancer, wrong health path or port | EC2 console → Target Groups → Targets, shows a reason |
| Works from the office, not from a phone | balancer is `internal`, or group allows only the office | `aws elbv2 describe-load-balancers`, look at `Scheme` |
| New nodes never appear | no NAT route, DNS hostnames off, no access to the API, or missing access entry | EC2 system log; `describe-route-tables` |
| Calls to outside time out | NAT missing or deleted | route table of the private subnet |
| Name does not resolve | CoreDNS, egress policy on port 53, or a missing record | `nslookup` from a pod, Route 53 |
| Database times out from one zone only | that subnet has another route table or ACL | compare the subnets |

A **timeout** in AWS usually means a security group, a route or an ACL silently dropped the packet.

```sh local
# 1 does the name resolve from inside a pod?
kubectl -n shop exec deploy/api -- nslookup db.example.internal
# 2 which security groups does the thing at this address wear, and what do they allow?
aws ec2 describe-network-interfaces --filters Name=addresses.private-ip-address,Values=10.40.17.5 \
  --query 'NetworkInterfaces[].[Description,Groups]'
aws ec2 describe-security-group-rules --filters Name=group-id,Values=sg-0123456789abcdef0 --output table
# 3 why are targets unhealthy?
aws elbv2 describe-target-health --target-group-arn "$TG_ARN" \
  --query 'TargetHealthDescriptions[].[Target.Id,TargetHealth.State,TargetHealth.Reason]' --output table
```

Two AWS tools answer harder cases:

- **Reachability Analyzer** reads your configuration and says whether a path exists from one interface to another, and which component blocks it. It sends no packets and charges per analysis. It knows nothing of NetworkPolicy, so "reachable" plus a timeout points at Kubernetes.
- **VPC flow logs** record each connection with `ACCEPT` or `REJECT`. An `ACCEPT` one way and `REJECT` on the way back is the mark of a stateless ACL. No line at all means the packet never left the node.

## What it costs

Approximate prices in US regions; check the AWS pricing pages for yours.

| Thing | Charged | Rough size |
|---|---|---|
| EKS control plane | per hour | about $0.10 (much more in extended support) |
| NAT gateway | per hour and per GB | about $0.045 an hour and $0.045 per GB |
| Load balancer | per hour and by usage | a few cents an hour each |
| Public IPv4 address | per hour | about $0.005 each |
| Interface endpoint | per hour per zone and per GB | about $0.01 an hour per zone |
| Traffic between zones | per GB | about $0.01 each direction |

To keep it down: add the free S3 gateway endpoint, use one NAT gateway outside production (production wants one per zone, or a regional NAT gateway, so one zone's failure does not cut outbound calls), and share load balancers.

> [!WARNING]
> Deleting order matters. Delete Services of type `LoadBalancer` and Ingresses **before** the cluster, so the controller can remove the balancers. Otherwise they stay and keep billing. Then delete node groups, cluster, NAT gateway, Elastic IP, subnets and VPC, and check the bill the next day.

## Self-check

```task id=eksnet-plan
title: Plan addresses for a three-zone cluster
manual: true
text: |
  On paper, plan a VPC for a system that may grow to 30 nodes of `m7g.large` with 40 pods each. Choose the VPC range, nine subnets with their sizes, and say which route each kind has. Then work out whether your private subnets have enough addresses, including the loss of one zone.
```

```task id=eksnet-journeys
title: Draw the four journeys from memory
manual: true
text: |
  Without looking back, draw internet to pod, pod to internet, pod to pod and pod to database. On each arrow write what must be true (route, security group, policy, DNS).
```

```task id=eksnet-sandbox
title: Build a VPC, inspect it, delete it
manual: true
text: |
  In a sandbox account (this costs money while the NAT gateway exists), create the VPC with the console's **VPC and more** option. Run the three describe commands from this chapter, explain each route, then delete everything the same day, including the Elastic IP.
```

## What to remember

- A region has several availability zones; a VPC spans the region and each subnet sits in one zone.
- A subnet is public only if its route table sends `0.0.0.0/0` to an internet gateway.
- Plan large private subnets first: with the VPC CNI every pod takes a VPC address.
- Security groups are stateful allow-lists on interfaces; network ACLs are stateless rules on subnets.
- A controller turns your Service or Ingress into a load balancer; subnet tags tell it where.
- For "it does not connect", name the journey, then check each hop.
- NAT gateways, load balancers and idle clusters cost money. Delete sandbox resources the same day.

## Go deeper

- [VPC and subnet considerations](https://docs.aws.amazon.com/eks/latest/best-practices/subnets.html): the Amazon EKS Best Practices Guide. Endpoint modes, private nodes, security groups and one NAT gateway per zone, with the reasons.
- [View Amazon EKS networking requirements for VPC and subnets](https://docs.aws.amazon.com/eks/latest/userguide/network-reqs.html): the Amazon EKS user guide. The exact requirements to check before you create a cluster.
- [Optimizing IP address utilization](https://docs.aws.amazon.com/eks/latest/best-practices/ip-opt.html): the Best Practices Guide. What to do when addresses run short, including IPv6 and custom networking.
- [Load balancing](https://docs.aws.amazon.com/eks/latest/best-practices/load-balancing.html): the Best Practices Guide. Choosing ALB or NLB and target types, and how to avoid errors during rollouts.
- [AWS Load Balancer Controller](https://kubernetes-sigs.github.io/aws-load-balancer-controller/latest/): the project's documentation: installation and every annotation for Services and Ingresses.
- [Reachability Analyzer](https://docs.aws.amazon.com/vpc/latest/reachability/what-is-reachability-analyzer.html): the Amazon VPC documentation on the path checker used in "Break it", including what each analysis costs.
- [EKS Workshop: Amazon VPC CNI](https://www.eksworkshop.com/docs/networking/vpc-cni/): AWS's hands-on labs for network policies, security groups for pods, custom networking and prefix delegation. Running them in your own account costs money.
