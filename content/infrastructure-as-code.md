---
summary: Describe networks and clusters as reviewed files with Terraform, and bootstrap a new cluster in the right order.
time: 75 min
skills: iac
---

Kubernetes objects are already files. But the cluster itself, its network, its database and its permissions are often made by clicking in a web console. Nobody remembers every click, so the second environment differs from the first. **Infrastructure as code** (IaC) puts all of that in files too.

After this chapter you can explain how Terraform works, read a configuration that creates a cloud cluster, know the other ways clusters are made, and bootstrap a local cluster with one script.

None of this runs in the browser cluster: the commands are for your own machine.

## Why infrastructure as code

- **Repeatable**: a new environment is the same files with different values.
- **Reviewable**: a change is a pull request, and you see its effect before it happens.
- **Recoverable**: if a region or an account is lost, you can rebuild (the data still needs its own backups).
- **Documented**: the files say what exists. A console does not say why.

There are two styles. A **script** lists steps ("create this, then that"). A **declarative** tool is given the wanted end state and works out the steps, like Kubernetes itself. [Terraform](https://developer.hashicorp.com/terraform) is the most used declarative tool; OpenTofu is its open-source fork with the same language.

## The model: files, state, reality

Terraform compares three things. Keep this picture in mind for every problem you meet.

```mermaid
flowchart LR
  files["Configuration<br/>what you want"] --> tf["terraform plan"]
  state[("State<br/>what Terraform made")] --> tf
  cloud["Cloud<br/>what exists"] --> tf
  tf --> plan["Plan<br/>create, change, destroy"]
  plan -->|"terraform apply"| cloud
  plan -->|"records the result"| state
```

| Word | Meaning |
|---|---|
| **provider** | a plugin that talks to one system (AWS, Google, Kubernetes, GitHub) |
| **resource** | one thing Terraform creates and manages |
| **data source** | something that exists already and is only read |
| **state** | the record that links each resource in your files to a real object |
| **module** | a folder of resources used as one unit, with inputs and outputs |
| **variable**, **output** | the inputs and results of a configuration or module |

The everyday cycle:

```sh local
terraform init        # download providers and modules, connect to the state
terraform fmt -recursive && terraform validate
terraform plan -out=tfplan
terraform apply tfplan   # applies exactly what you read
terraform destroy        # removes everything in this state
```

**Read every plan.** The signs: `+` create, `~` change in place, `-` destroy, and `-/+` **destroy and create again**. The last one on a database or a cluster means data loss or an outage. The plan line `# forces replacement` says which setting causes it.

## State

Without state, Terraform could not know that the VPC in your file is the VPC with id `vpc-0abc` in the cloud. State also holds attribute values, **including passwords**, in plain text.

On your laptop the state is a file, `terraform.tfstate`. A team needs **remote state**: one shared, encrypted, versioned copy, with **locking** so that two people cannot apply at the same time.

```mermaid
sequenceDiagram
  participant A as Alice
  participant S as Remote state
  participant B as Bob
  A->>S: take the lock
  B->>S: take the lock
  S-->>B: refused, Alice holds it
  A->>S: write new state, release
  B->>S: take the lock, read the new state
```

Never commit state to Git, never edit it by hand, and turn on versioning for the bucket so you can get an earlier one back. If a run is killed and the lock stays, make sure nobody is applying, then `terraform force-unlock <id>`.

## A complete example: a network and an EKS cluster

This creates a **VPC** (a private network in AWS) across three zones and an **EKS** cluster (managed Kubernetes) with a **managed node group** (virtual machines that AWS creates and replaces for you). It uses the public community modules [vpc](https://registry.terraform.io/modules/terraform-aws-modules/vpc/aws) and [eks](https://registry.terraform.io/modules/terraform-aws-modules/eks/aws).

> [!WARNING]
> Applying this **costs real money**: the EKS control plane, a NAT gateway and the nodes are billed by the hour. Use a test account, set a budget alert, and run `terraform destroy` **the same day**.

Versions are examples. Check the current module documentation, because major versions rename inputs.

```hcl file=eks/versions.tf local
terraform {
  required_version = ">= 1.11"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }

  backend "s3" {
    bucket       = "example-terraform-state-123456789012" # must exist already
    key          = "shop/dev/eks.tfstate"
    region       = "eu-west-1"
    encrypt      = true
    use_lockfile = true # locking, stored next to the state
  }
}

provider "aws" {
  region = var.region
  default_tags {
    tags = {
      project     = "shop"
      environment = var.environment
      managed_by  = "terraform"
    }
  }
}
```

**What it does.** `required_providers` pins which plugin and which major version. `backend "s3"` is the remote state: the bucket is made once, by hand or by a separate small configuration, because it must exist before `init`. The `key` differs per environment. `default_tags` labels every resource, so you can find it and its cost.

```hcl file=eks/variables.tf local
variable "region" {
  type    = string
  default = "eu-west-1"
}

variable "environment" {
  type = string
  validation {
    condition     = contains(["dev", "staging", "prod"], var.environment)
    error_message = "environment must be dev, staging or prod."
  }
}

variable "kubernetes_version" {
  type    = string
  default = "1.34" # an example: pick a version your provider currently supports
}

variable "admin_cidrs" {
  type        = list(string)
  description = "Addresses allowed to reach the API server, for example [\"203.0.113.5/32\"]."
}
```

**What it does.** Variables are the inputs. `validation` stops a typo before anything is created. `admin_cidrs` has no default on purpose, so you must decide who can reach your cluster.

```hcl file=eks/main.tf local
data "aws_availability_zones" "available" {
  state = "available"
}

locals {
  name = "shop-${var.environment}"
  azs  = slice(data.aws_availability_zones.available.names, 0, 3)
}

module "vpc" {
  source  = "terraform-aws-modules/vpc/aws"
  version = "~> 6.0"

  name = local.name
  cidr = "10.0.0.0/16"
  azs  = local.azs

  private_subnets = ["10.0.0.0/19", "10.0.32.0/19", "10.0.64.0/19"]
  public_subnets  = ["10.0.96.0/22", "10.0.100.0/22", "10.0.104.0/22"]

  enable_nat_gateway = true
  single_nat_gateway = var.environment != "prod"

  public_subnet_tags  = { "kubernetes.io/role/elb" = 1 }
  private_subnet_tags = { "kubernetes.io/role/internal-elb" = 1 }
}

module "eks" {
  source  = "terraform-aws-modules/eks/aws"
  version = "~> 21.0"

  name               = local.name
  kubernetes_version = var.kubernetes_version

  vpc_id     = module.vpc.vpc_id
  subnet_ids = module.vpc.private_subnets

  endpoint_public_access       = true
  endpoint_public_access_cidrs = var.admin_cidrs

  enable_cluster_creator_admin_permissions = true

  addons = {
    vpc-cni                = { before_compute = true }
    eks-pod-identity-agent = { before_compute = true }
    kube-proxy             = {}
    coredns                = {}
  }

  eks_managed_node_groups = {
    default = {
      instance_types = ["t3.large"]
      min_size       = 2
      max_size       = 4
      desired_size   = 2
    }
  }
}
```

Block by block:

- `data` reads the zones of the region instead of hard-coding them. `locals` are named values used more than once.
- **VPC**: private subnets are large, because every pod takes an address from them. Nodes live there and have no public address. They reach the internet through a **NAT gateway**. One gateway is cheaper; production uses one per zone so that losing a zone does not cut the others off. The subnet tags tell the load balancer controller where to put load balancers.
- **EKS**: `vpc_id = module.vpc.vpc_id` connects the two modules, and also tells Terraform the order. The API server is public but only for your addresses.
- `enable_cluster_creator_admin_permissions` gives whoever applies this admin access. Real setups grant named roles instead.
- `addons` are the cluster's own components. The network plugin must exist **before** the nodes, or they never become Ready.
- The node group keeps 2 to 4 machines. The number changes only if something, such as a cluster autoscaler, changes it.

```hcl file=eks/outputs.tf local
output "cluster_name" {
  value = module.eks.cluster_name
}

output "configure_kubectl" {
  value = "aws eks update-kubeconfig --region ${var.region} --name ${module.eks.cluster_name}"
}
```

```sh local
cd eks
terraform init
terraform plan -var environment=dev -var 'admin_cidrs=["203.0.113.5/32"]' -out=tfplan
terraform apply tfplan          # about 15 to 20 minutes
terraform output -raw configure_kubectl
kubectl get nodes
# the same day:
terraform destroy -var environment=dev -var 'admin_cidrs=["203.0.113.5/32"]'
```

Delete Services of type `LoadBalancer`, Ingresses and volumes **before** destroying. Kubernetes controllers created cloud objects that Terraform does not know about, and they keep costing money and block the VPC from being deleted. Commit `.terraform.lock.hcl`, which pins the exact provider versions.

## Modules, environments, import and drift

**Modules** hide detail behind a few inputs. Pin their versions. Write your own when you repeat a group of resources, not before.

For several environments there are two common layouts:

```
folders per environment                 workspaces
  modules/platform/                       one folder
  envs/dev/   main.tf  backend  tfvars    terraform workspace select dev
  envs/prod/  main.tf  backend  tfvars    terraform workspace select prod
```

| | Folders | Workspaces |
|---|---|---|
| State | separate backend settings, can be separate accounts | same backend, one state per workspace |
| What you are about to change | visible from the folder you are in | depends on a hidden current setting |
| Differences between environments | explicit | `terraform.workspace` conditions |

Prefer folders for long-lived environments: applying to production by mistake is much harder. Workspaces suit short-lived copies of the same thing.

**Import** adopts something that already exists. Describe it, add an `import` block, and check that the plan shows no changes:

```hcl file=eks/import.tf local
import {
  to = aws_ecr_repository.api
  id = "shop/api"
}

resource "aws_ecr_repository" "api" {
  name                 = "shop/api"
  image_tag_mutability = "IMMUTABLE"
  lifecycle {
    prevent_destroy = true # a plan that would delete it fails
  }
}
```

If you rename a resource in the files, add a `moved` block (`from`, `to`). Without it Terraform destroys the old one and creates a new one.

**Drift** is a difference between state and reality, usually from a console change. `terraform plan` shows it and would undo it. Run `terraform plan -detailed-exitcode` on a schedule (exit code 2 means there are changes) so drift is found within a day. If a field is meant to be changed by something else, such as the node count, list it in `lifecycle { ignore_changes = [...] }`.

In a pipeline ([[ci-pipelines]]): run `plan` on the pull request and post it, run `apply` of that saved plan after merge and approval, and let only one run at a time.

## How clusters are made

```mermaid
flowchart TD
  q{"What is the cluster for?"}
  q -->|"learning, CI tests"| kind["kind or k3d<br/>nodes are containers"]
  q -->|"production in a cloud"| managed["EKS, GKE, AKS<br/>provider runs the control plane"]
  q -->|"your own machines"| kubeadm["kubeadm or a distribution<br/>you run everything"]
```

### kind on a laptop

**kind** ("Kubernetes in Docker") runs each node as a container on Docker Desktop or Docker Engine. This config makes one control plane and two workers, and publishes ports 80 and 443 of the first node as 8080 and 8443 on your machine:

```yaml file=kind.yaml local
kind: Cluster
apiVersion: kind.x-k8s.io/v1alpha4
name: shop
nodes:
  - role: control-plane
    labels:
      ingress-ready: "true"        # the ingress controller is placed here
    extraPortMappings:
      - {containerPort: 80, hostPort: 8080, listenAddress: 127.0.0.1, protocol: TCP}
      - {containerPort: 443, hostPort: 8443, listenAddress: 127.0.0.1, protocol: TCP}
  - role: worker
  - role: worker
```

Port mappings can only be set when the cluster is created. To change them, delete and recreate it, which is cheap if a script does it.

### kubeadm in outline

`kubeadm` turns machines you already have into a cluster. You prepare each machine (container runtime, kubelet), then:

```sh local
sudo kubeadm init --control-plane-endpoint k8s.example.com:6443 --pod-network-cidr 10.244.0.0/16
# install a network plugin, then run the printed join command on each worker:
sudo kubeadm join k8s.example.com:6443 --token <token> --discovery-token-ca-cert-hash sha256:<hash>
```

You then own etcd backups, certificate renewal and upgrades ([[cluster-operations]]).

### Managed services

| | They manage | You still manage |
|---|---|---|
| **EKS** (AWS), **GKE** (Google), **AKS** (Azure) | API server, etcd and its backups, control plane upgrades you trigger or schedule, high availability | node sizes and upgrades, add-on versions, networking design, RBAC, your workloads, cost |
| "Autopilot" or "auto" modes | also the nodes | workloads, access, cost |

## The bootstrap order of a new cluster

A new cluster is empty. The pieces depend on each other, so the order matters.

```mermaid
flowchart TD
  n["1 network"] --> c["2 cluster"]
  c --> cni["3 CNI: pod network"]
  cni --> ing["4 ingress or gateway"]
  ing --> cm["5 cert-manager"]
  cm --> git["6 GitOps agent"]
  git --> apps["7 applications"]
```

| Step | Why here |
|---|---|
| Network, then cluster | the cluster is placed into the network |
| CNI | without a pod network, nodes stay `NotReady` and nothing runs |
| Ingress | the front door needs the pod network |
| cert-manager | issues the certificates the front door serves ([[tls-certificates]]) |
| GitOps agent | from here on, Git installs the rest |
| Applications | need all of the above, plus their namespaces and secrets |

A common split: Terraform does steps 1 and 2 and installs the agent; [[gitops]] does everything after. Terraform and GitOps must not both manage the same object.

## A bootstrap script for kind

`up.sh` performs the same order on a laptop. Put it beside `kind.yaml`. It can be run again safely: every step creates only what is missing.

```sh file=up.sh local
#!/usr/bin/env bash
# Build the local shop cluster from nothing. Safe to run again.
set -euo pipefail
cd "$(dirname "$0")"

CLUSTER=shop
CTX="kind-$CLUSTER"
step() { printf '\n== %s\n' "$*"; }

for tool in kind kubectl helm docker; do
  command -v "$tool" >/dev/null || { echo "missing: $tool" >&2; exit 1; }
done

step "cluster"
if ! kind get clusters | grep -qx "$CLUSTER"; then
  kind create cluster --config kind.yaml
fi
k() { kubectl --context "$CTX" "$@"; }
h() { helm --kube-context "$CTX" "$@"; }
k wait node --all --for=condition=Ready --timeout=180s

step "ingress controller"
h upgrade --install traefik traefik --repo https://traefik.github.io/charts \
  -n traefik --create-namespace --wait --timeout 5m \
  --set ports.web.hostPort=80 \
  --set ports.websecure.hostPort=443 \
  --set service.spec.type=ClusterIP \
  --set updateStrategy.rollingUpdate.maxSurge=0 \
  --set updateStrategy.rollingUpdate.maxUnavailable=1 \
  --set-string 'nodeSelector.ingress-ready=true' \
  --set 'tolerations[0].key=node-role.kubernetes.io/control-plane' \
  --set 'tolerations[0].operator=Exists' \
  --set 'tolerations[0].effect=NoSchedule'

step "cert-manager"
h upgrade --install cert-manager cert-manager --repo https://charts.jetstack.io \
  -n cert-manager --create-namespace --wait --timeout 5m \
  --set crds.enabled=true

step "GitOps agent"
k create namespace argocd --dry-run=client -o yaml | k apply -f -
k apply -n argocd --server-side --force-conflicts \
  -f https://raw.githubusercontent.com/argoproj/argo-cd/stable/manifests/install.yaml
k -n argocd rollout status deploy/argocd-server --timeout=300s

step "applications"
if [ -f argocd/root.yaml ]; then
  k apply -f argocd/root.yaml
else
  echo "no argocd/root.yaml yet: add it to let Git install the applications"
fi

step "done. http://localhost:8080 reaches the ingress controller"
```

Line by line:

| Lines | What and why |
|---|---|
| `set -euo pipefail` | stop at the first failing command, unset variable or broken pipe |
| `cd "$(dirname "$0")"` | relative paths work from wherever you call the script |
| the `for` loop | fail at once with a clear message if a tool is missing |
| `kind get clusters \| grep -qx` | create only if it does not exist |
| `k()` and `h()` | **always name the context**, so the script can never act on another cluster that happens to be current |
| `k wait node` | do not install anything before nodes are Ready (kind brings its own network plugin) |
| `helm upgrade --install --wait` | same command for first and later runs, and continue only when ready |
| the `--set` lines | the controller listens on the node's ports 80 and 443, on the labelled node, although it is a control plane node. No surge, because two pods cannot share a host port |
| `create namespace --dry-run \| apply` | the idempotent way to create |
| `--server-side` | these objects are too large for the annotation that client-side apply writes |
| the last `if` | hand over to Git when there is something to hand over |

Install pinned chart versions (`--version`) and a fixed Argo CD release, not `stable`, once it matters that two runs give the same result. When a step fails, read its message, fix the cause and run the script again. When the cluster is in a bad state, `kind delete cluster --name shop` and start over: that is the benefit of having the script.

## Tasks

```task id=iac-up
title: Bootstrap a cluster with the script
manual: true
text: |
  Save `kind.yaml` and `up.sh` in a folder and run `bash up.sh`. Run it a second time and check it finishes without errors. Then delete the cluster and build it again.
```

```task id=iac-plan
title: Read a plan without applying it
manual: true
text: |
  With a cloud test account, run `terraform init` and `terraform plan` on the EKS example. Count the resources. Find one setting that would cause `-/+` if you changed it later. You do not need to apply.
```

```task id=iac-local-state
title: See state and drift for free
manual: true
text: |
  Write a configuration with the `hashicorp/local` provider that creates one file. Apply it, look at `terraform state list`, change the file by hand, and run `terraform plan`. Explain what Terraform wants to do and why.
```

## What to remember

- Terraform compares your files, its state and the real world, then shows a plan. Read it, especially `-/+`.
- State is shared, locked, encrypted and never in Git.
- Separate environments with folders and separate state.
- Delete cloud objects that Kubernetes created before destroying a cluster, and destroy test clusters the same day.
- Managed services run the control plane. Nodes, add-ons, access and cost stay yours.
- Bootstrap in order: network, cluster, CNI, ingress, certificates, GitOps agent, applications.

## Go deeper

- [Terraform on AWS: get started](https://developer.hashicorp.com/terraform/tutorials/aws-get-started): HashiCorp's step-by-step tutorials. Create, change and destroy real resources; an AWS account can cost money.
- [Terraform style guide](https://developer.hashicorp.com/terraform/language/style): HashiCorp's conventions for file layout, naming, modules, environments and version pinning.
- [OpenTofu documentation](https://opentofu.org/docs/intro/): the open-source fork of Terraform, with its own language and command reference.
- [Terraform Best Practices](https://www.terraform-best-practices.com/): a free community book by Anton Babenko and contributors. How to structure code from a small project to a large one.
- [Amazon EKS best practices guide](https://docs.aws.amazon.com/eks/latest/best-practices/introduction.html): AWS. What to configure after the cluster exists: security, reliability, scaling, networking and cost.
- [Creating a cluster with kubeadm](https://kubernetes.io/docs/setup/production-environment/tools/kubeadm/create-cluster-kubeadm/): the Kubernetes documentation. The complete version of the outline above.
- [Kubernetes The Hard Way](https://github.com/kelseyhightower/kubernetes-the-hard-way): Kelsey Hightower's free lab that builds a cluster by hand, so you see what a managed service does for you.
