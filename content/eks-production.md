---
summary: Plan an EKS platform, run a release through it with checks and ways back, and keep it running, upgraded and affordable.
time: 75 min
skills: aws-release
---

A cluster that runs your pods is not yet a production system. Production means that one failure does not take you down, that a release can be checked and undone, that data can be brought back, and that someone knows what to do at night. This chapter is a plan with reasons: the platform you build once, the release you repeat, and the operating work afterwards. It builds on [[eks-networking]] and [[eks-identity]].

> [!WARNING]
> A small EKS setup costs real money: the control plane, nodes, NAT gateway, load balancer and database together often come to several hundred dollars a month, and a forgotten sandbox still bills every hour. Practise in a **sandbox account** with a budget alert, and destroy everything the same day.

## The target architecture

> [!NOTE]
> The node layer has a chapter of its own: [[karpenter]] covers NodePools, Spot capacity, consolidation and the IAM setup on EKS in depth.

Look at what lives in each layer and what is outside the cluster.

```mermaid
flowchart TD
  users((Users)) --> dns["Route 53 and ACM"]
  dns --> alb["Load balancer<br/>public subnets, 3 zones"]
  alb --> eks["EKS nodes and pods<br/>private subnets, 3 zones"]
  eks --> rds[("RDS<br/>Multi-AZ")]
  eks --> aws["S3, SQS, Secrets Manager"]
  ecr["ECR images"] --> eks
  git["Git repository"] --> gitops["GitOps agent<br/>in the cluster"]
  gitops --> eks
  eks --> obs["Metrics, logs, alerts"]
```

| Choice | Recommendation | Why |
|---|---|---|
| Zones | three | one can fail, and a database quorum survives |
| Nodes | private subnets, **managed node groups** or **Karpenter** | AWS replaces and updates them in a controlled way |
| Compute | on-demand for the baseline, spot for work that tolerates interruption | spot is cheap but can be taken with two minutes' notice |
| Database | managed (RDS), Multi-AZ | backups, failover and patching are done for you |
| Access | access entries and Pod Identity | no long-lived keys |
| Changes | infrastructure as code, applications by GitOps or a pipeline | reviewed, repeatable, reversible |

A **managed node group** is a set of EC2 machines that AWS creates, drains and replaces for you, with a size range. **Karpenter** is a controller that creates nodes of the right size when pods are waiting and removes them when they are not needed. It gives better packing and more instance choice; node groups are simpler. A common pattern is a small node group for system components and Karpenter for applications. **EKS Auto Mode** goes further and lets AWS manage nodes and several add-ons.

```yaml file=nodepool.yaml local
apiVersion: karpenter.sh/v1
kind: NodePool
metadata:
  name: general
spec:
  template:
    spec:
      nodeClassRef:
        group: karpenter.k8s.aws
        kind: EC2NodeClass
        name: default
      requirements:
        - key: kubernetes.io/arch
          operator: In
          values: [arm64]
        - key: karpenter.sh/capacity-type
          operator: In
          values: [on-demand]
  limits:
    cpu: "64"
  disruption:
    consolidationPolicy: WhenEmptyOrUnderutilized
    consolidateAfter: 5m
```

### The add-ons

A new cluster needs more than a control plane. **Add-ons** are the system components you install. EKS can manage several of them and update them with the cluster.

| Add-on | Does | Notes |
|---|---|---|
| Amazon VPC CNI | pod networking | or another CNI you choose |
| CoreDNS | cluster DNS | run at least two, spread across nodes |
| kube-proxy | Service routing on each node | |
| EBS CSI driver | creates disks for PersistentVolumes | needs an IAM role |
| Pod Identity agent | credentials for pods | |
| AWS Load Balancer Controller | ALB and NLB from your objects | |
| ExternalDNS | DNS records in Route 53 | |
| cert-manager or ACM | certificates | ACM for AWS load balancers, cert-manager inside the cluster |
| metrics-server | CPU and memory for autoscaling | required by the HorizontalPodAutoscaler |
| observability | metrics, logs, traces, alerts | see [[observability]] |
| GitOps agent | keeps the cluster equal to Git | Argo CD or Flux, see [[gitops]] |

### Create it

Use a file, not clicks. The **eksctl** config below shows the shape; **Terraform** is the usual choice for a team, so that the network, cluster, roles and database live in one reviewed code base ([[infrastructure-as-code]]). Versions are examples: use a current supported one.

```yaml file=cluster.yaml local
apiVersion: eksctl.io/v1alpha5
kind: ClusterConfig
metadata:
  name: shop
  region: eu-west-1
  version: "1.34"
accessConfig:
  authenticationMode: API
  bootstrapClusterCreatorAdminPermissions: false
  accessEntries:
    - principalARN: arn:aws:iam::123456789012:role/platform-admin
      accessPolicies:
        - policyARN: arn:aws:eks::aws:cluster-access-policy/AmazonEKSClusterAdminPolicy
          accessScope:
            type: cluster
vpc:
  cidr: 10.40.0.0/16
  clusterEndpoints:
    privateAccess: true
    publicAccess: true
  publicAccessCIDRs: ["203.0.113.5/32"]
  nat:
    gateway: HighlyAvailable
addons:
  - name: vpc-cni
  - name: coredns
  - name: kube-proxy
  - name: eks-pod-identity-agent
  - name: aws-ebs-csi-driver
    podIdentityAssociations:
      - namespace: kube-system
        serviceAccountName: ebs-csi-controller-sa
        wellKnownPolicies:
          ebsCSIController: true
managedNodeGroups:
  - name: system
    instanceType: m7g.large
    privateNetworking: true
    desiredCapacity: 3
    minSize: 3
    maxSize: 6
cloudWatch:
  clusterLogging:
    enableTypes: [api, audit, authenticator]
```

```sh local
eksctl create cluster -f cluster.yaml --dry-run     # read what it would make
eksctl create cluster -f cluster.yaml               # costs money from now on
aws eks update-kubeconfig --name shop --region eu-west-1 --role-arn arn:aws:iam::123456789012:role/platform-admin
kubectl get nodes -L topology.kubernetes.io/zone
kubectl get pods -A
```

A Terraform version of the core, using the widely used community module (check its current inputs):

```hcl file=main.tf local
module "eks" {
  source  = "terraform-aws-modules/eks/aws"
  version = "~> 21.0"

  name               = "shop"
  kubernetes_version = "1.34"
  vpc_id             = module.vpc.vpc_id
  subnet_ids         = module.vpc.private_subnets

  endpoint_public_access       = true
  endpoint_public_access_cidrs = ["203.0.113.5/32"]

  eks_managed_node_groups = {
    system = {
      instance_types = ["m7g.large"]
      ami_type       = "AL2023_ARM_64_STANDARD"
      min_size       = 3
      max_size       = 6
      desired_size   = 3
    }
  }
}
```

The default StorageClass for EKS disks should be encrypted and should wait for a pod before creating the disk, because a disk lives in one zone:

```yaml file=gp3.yaml local
apiVersion: storage.k8s.io/v1
kind: StorageClass
metadata:
  name: gp3
  annotations:
    storageclass.kubernetes.io/is-default-class: "true"
provisioner: ebs.csi.aws.com
parameters:
  type: gp3
  encrypted: "true"
volumeBindingMode: WaitForFirstConsumer
allowVolumeExpansion: true
```

## Environments and accounts

Keep environments in **separate AWS accounts**: a mistake or a stolen credential in development cannot touch production, and the bill splits itself. AWS Organizations groups accounts and can forbid dangerous actions for all of them.

| Account | Holds | Who may change it |
|---|---|---|
| shared | the image registry, CI, DNS root | platform team |
| development | cheap cluster, fake data | developers |
| staging | a copy of production in shape, not in size | the pipeline |
| production | the real system | the pipeline and, rarely, a few people |

Staging is useful only if it behaves like production: same add-ons, same versions, same network shape, same image. Settings differ (size, addresses, secrets), never code.

## The release pipeline

A release is a chain of steps. Each step has a check, and a failed check stops the chain.

```mermaid
flowchart TD
  c["Commit reviewed and merged"] --> b["Build image and test"]
  b --> s{"Scan: serious vulnerability?"}
  s -->|yes| stop["Stop and fix"]
  s -->|no| p["Push to ECR, immutable tag"]
  p --> st["Deploy to staging"]
  st --> v{"Smoke test and metrics ok?"}
  v -->|no| stop
  v -->|yes| ap["Approve"]
  ap --> prod["Deploy the same digest to production"]
  prod --> w["Watch, then keep or roll back"]
```

**Build once, promote the same image.** The image tested in staging is the one that runs in production, identified by its **digest** (a fingerprint of the content). A tag can be moved; a digest cannot. Turn on tag immutability in ECR.

```sh local
REG=123456789012.dkr.ecr.eu-west-1.amazonaws.com
aws ecr create-repository --repository-name shop/api --image-tag-mutability IMMUTABLE \
  --image-scanning-configuration scanOnPush=true
aws ecr get-login-password --region eu-west-1 | docker login --username AWS --password-stdin $REG

VERSION=1.4.0
docker buildx build --platform linux/amd64,linux/arm64 -t $REG/shop/api:$VERSION --push .
trivy image --severity HIGH,CRITICAL --exit-code 1 $REG/shop/api:$VERSION
aws ecr describe-images --repository-name shop/api --image-ids imageTag=$VERSION \
  --query 'imageDetails[0].imageDigest' --output text
```

Build for the processor your nodes have. An amd64 image on an arm64 (Graviton) node dies with `exec format error`.

The pipeline signs in to AWS with a short-lived role (for example GitHub Actions or your CI server using OIDC), not with a stored access key. See [[ci-pipelines]].

### Push or pull

Two ways to get the new image into the cluster:

- **Push**: the pipeline runs `helm upgrade` against the cluster. Simple, and the result is in the job log. The pipeline needs cluster credentials.
- **Pull (GitOps)**: the pipeline commits the new image digest to a Git repository, and an agent in the cluster applies it. Git records every change, drift is corrected, and the pipeline needs no cluster access ([[gitops]]).

```yaml file=api-values-prod.yaml local
image:
  repository: 123456789012.dkr.ecr.eu-west-1.amazonaws.com/shop/api
  digest: sha256:0000000000000000000000000000000000000000000000000000000000000000
replicaCount: 3
resources:
  requests:
    cpu: 200m
    memory: 256Mi
  limits:
    memory: 512Mi
```

A push release with Helm 4 (in Helm 3 the flag is `--atomic`):

```sh local
helm upgrade --install api ./charts/shop -n shop -f api-values-prod.yaml \
  --wait --timeout 5m --rollback-on-failure
```

`--rollback-on-failure` returns the objects to the old version if the new pods do not become ready. It cannot undo a database migration that already ran, or anything the new pods already did.

## Data

The database is the part that is hard to take back.

| | RDS (managed) | Database in the cluster |
|---|---|---|
| Backups and point-in-time restore | built in | you build and test them |
| Failover | built in with Multi-AZ | an operator, which you must understand |
| Patching | a maintenance window | yours |
| Cost | higher per hour | lower, plus your time |
| Good for | production | development, or a team with database experience |

Give the application its own database user with only the rights it needs. Require TLS. Store the password in Secrets Manager and watch for rotation: if the application holds a password that AWS changes automatically, it works until the next rotation and then fails. See [[data-services]].

**Backups that are not tested do not count.** A restore to a point in time creates a **new** database with a new address; it never repairs the old one. Practise it and time it: that time is your real recovery time.

```sh local
aws rds describe-db-instances --db-instance-identifier shop \
  --query 'DBInstances[0].[DBInstanceStatus,BackupRetentionPeriod,LatestRestorableTime,MultiAZ]'
aws rds create-db-snapshot --db-instance-identifier shop --db-snapshot-identifier shop-before-1-4-0
aws rds restore-db-instance-to-point-in-time --source-db-instance-identifier shop \
  --target-db-instance-identifier shop-restore --use-latest-restorable-time   # a second, billed database
```

### Migrations: expand, then contract

During a rolling update, old and new code run side by side, and a schema change that ran first is used by both. So the **old code must work with the new schema**. Make changes in steps. To rename a column `name` to `title`:

| Release | Schema | Code | Old code still works? |
|---|---|---|---|
| 1 expand | add `title`, optional | writes both, reads `name` | yes |
| 2 migrate | copy old rows in small batches | reads `title` | yes |
| 3 contract | drop `name` | uses only `title` | no, so wait days before this step |

Run migrations as a Job that must succeed before the new version starts ([[jobs-daemonsets]]), and make them safe to run twice.

## Before go-live: the readiness checklist

One "no" is a reason to wait.

| Area | Question |
|---|---|
| Health | readiness, liveness and startup probes set and honest ([[probes-and-lifecycle]])? |
| Resources | requests and memory limits set on every container ([[resources]])? |
| Availability | at least two replicas, PodDisruptionBudgets, spread across zones ([[scheduling]])? |
| Scaling | autoscaling tested, and room for the surge pods of a rollout ([[autoscaling]])? |
| Shutdown | the app finishes requests after SIGTERM? |
| Alerts | alerts on symptoms (errors, latency, saturation), reaching a person? |
| Runbooks | the first three actions for each alert, written down? |
| Data | backup taken **and** restored once? |
| Rollback | tried, not just described? |
| Load | load-tested at more than the expected peak ([[performance-capacity]])? |
| Security | no public database; least-privilege roles; no secrets in images or Git; image scanned ([[pod-security]])? |
| Certificates and quotas | certificate valid for more than 30 days; AWS service quotas have room? |

A production Deployment that answers several rows at once:

```yaml file=api.yaml local
apiVersion: apps/v1
kind: Deployment
metadata:
  name: api
  namespace: shop
spec:
  replicas: 3
  strategy:
    type: RollingUpdate
    rollingUpdate:
      maxSurge: 1
      maxUnavailable: 0
  selector:
    matchLabels:
      app: api
  template:
    metadata:
      labels:
        app: api
    spec:
      topologySpreadConstraints:
        - maxSkew: 1
          topologyKey: topology.kubernetes.io/zone
          whenUnsatisfiable: ScheduleAnyway
          labelSelector:
            matchLabels:
              app: api
      containers:
        - name: api
          image: 123456789012.dkr.ecr.eu-west-1.amazonaws.com/shop/api@sha256:0000000000000000000000000000000000000000000000000000000000000000
          ports:
            - containerPort: 8080
          resources:
            requests:
              cpu: 200m
              memory: 256Mi
            limits:
              memory: 512Mi
          readinessProbe:
            httpGet:
              path: /readyz
              port: 8080
          livenessProbe:
            httpGet:
              path: /healthz
              port: 8080
            periodSeconds: 15
---
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata:
  name: api
  namespace: shop
spec:
  maxUnavailable: 1
  selector:
    matchLabels:
      app: api
```

## The release, step by step

Do the steps in order and do not skip a check.

```mermaid
sequenceDiagram
  participant Y as You
  participant C as Cluster
  participant L as Load balancer
  participant U as Users
  Y->>C: 1 preflight checks
  Y->>C: 2 migration Job, then deploy
  C-->>Y: 3 rollout status
  Y->>L: 4 test through the real balancer
  Y->>U: 5 open traffic (DNS or weight)
  U-->>Y: 6 watch metrics against stop numbers
  Y->>C: 7 keep, or roll back
```

### 1. Preflight

```sh local
kubectl config current-context                 # the right cluster?
aws sts get-caller-identity                    # the right account and role?
kubectl -n shop get deploy,pdb,hpa
helm -n shop list
kubectl -n shop describe quota
kubectl get nodes
kubectl -n shop get events --field-selector type=Warning --sort-by=.lastTimestamp
aws rds describe-db-instances --db-instance-identifier shop --query 'DBInstances[0].LatestRestorableTime'
```

Check: nothing unhealthy already, a recent backup exists, the person who can decide is available, and it is not late Friday.

### 2. Migrate and deploy

```sh local
kubectl -n shop apply -f migrate-job.yaml
kubectl -n shop wait --for=condition=Complete job/api-migrate-1-4-0 --timeout=5m
kubectl -n shop logs job/api-migrate-1-4-0
kubectl -n shop apply -f api.yaml
```

Check: the Job is `Complete`. If it failed, stop: nothing new is running yet.

### 3. Watch the rollout

```sh local
kubectl -n shop rollout status deploy/api --timeout=5m
kubectl -n shop get pods -l app=api -o wide
kubectl -n shop logs -l app=api --since=5m --prefix | grep -iE 'error|panic'
```

Check: all pods ready, no restarts, no new errors.

### 4. Test through the real front door

**Deploy** puts a version into the cluster; **release** gives it to users. Test between them, through the real load balancer with the real host name, before DNS points there:

```sh local
LB=$(kubectl -n shop get ingress edge -o jsonpath='{.status.loadBalancer.ingress[0].hostname}')
IP=$(dig +short $LB | head -1)
curl -sS --resolve shop.example.com:443:$IP https://shop.example.com/healthz
```

Check: a full user journey works, not only the health page: sign in, place an order, upload a file.

### 5. Move traffic

For a first launch, lower the DNS record's lifetime (TTL) **a day earlier**, then point the name at the new balancer. Old answers stay cached for the old lifetime, so keep the old system running for a while: it is your way back. For later releases, choose rolling, blue-green or canary ([[release-strategies]]).

### 6. Watch with stop numbers

Write the limits down **before** you start, so nobody argues during a problem:

| Signal | Example of a stop number |
|---|---|
| share of 5xx errors | above 1% for 5 minutes |
| slowest 5% of requests (p95) | twice the same hour yesterday |
| restarts | any crash loop or out-of-memory kill |
| database connections | above 80% of the maximum |
| healthy targets | fewer than expected |
| business number | orders per minute at half the usual |

The last row catches the case where every technical graph is green and nobody can pay. Watch for at least 30 minutes, then again after the next busy period and the next morning.

### 7. Close

Tag the release, note what happened, and remove the old system only after it has had no traffic for several days.

## The ways back after a bad release

First decide **what moved**: code, configuration, data, or traffic. Each has its own way back.

```mermaid
flowchart TD
  bad["Release is bad"] --> q{"What is wrong?"}
  q -->|"code or config"| r["Roll back the Deployment<br/>or revert in Git"]
  q -->|"data destroyed"| d["Restore to a point in time"]
  q -->|"whole system or region"| f["Fail over or point DNS back"]
  q -->|"schema, additive only"| n["Old code still runs: just roll back code"]
```

| Way back | Use when | Loses |
|---|---|---|
| `kubectl rollout undo` or `helm rollback` | code or config is bad and the old version is still valid | nothing |
| Revert the commit (GitOps) | you use GitOps: the only way that lasts | nothing |
| Fix forward | the schema already moved in a way old code cannot use | time |
| Restore data | rows were destroyed or corrupted | everything written after the restore point |
| Fail over | a zone, a region or a whole stack is broken | depends on how replication was set up |

```sh local
kubectl -n shop rollout history deploy/api
kubectl -n shop rollout undo deploy/api
helm -n shop history api && helm -n shop rollback api --wait
git revert HEAD && git push          # GitOps: the agent applies the old state
```

> [!TRAP]
> After a `kubectl rollout undo` in a GitOps cluster, the agent sees that the cluster differs from Git and puts the bad version back. A rollback is finished only when the **source** says the old version too.

## Upgrading the cluster

EKS supports each Kubernetes version for a limited time: **standard support** first, then **extended support** at a much higher price per hour. Upgrade about two or three times a year. Order matters: control plane first, **one minor version at a time**, then add-ons, then nodes. Nodes may be older than the control plane, never newer.

```sh local
aws eks list-insights --cluster-name shop          # deprecated APIs still in use, and by whom
aws eks update-cluster-version --name shop --kubernetes-version 1.35   # cannot be paused
aws eks describe-addon-versions --addon-name coredns --kubernetes-version 1.35
aws eks update-addon --cluster-name shop --addon-name coredns
aws eks update-nodegroup-version --cluster-name shop --nodegroup-name system
```

The node update drains nodes one by one and respects PodDisruptionBudgets. A budget that allows no eviction (for example `minAvailable: 1` with one replica) stalls it; raise the replicas rather than forcing. Try every upgrade on staging first, and read the release notes for removed APIs. AWS has added a limited way to roll a control plane upgrade back for a short period; check the current documentation for its conditions before you count on it. See [[cluster-operations]].

## Cost

An EKS bill has a few main parts.

| Part | Driver | How to keep it down |
|---|---|---|
| Control plane | per cluster per hour; far more in extended support | fewer clusters; upgrade on time |
| Compute | node hours, usually the largest part | right-size requests, Karpenter consolidation, Graviton, spot, Savings Plans |
| Load balancers | count and traffic | share one Ingress for many services |
| NAT gateway | hours and gigabytes | S3 gateway endpoint, interface endpoints for heavy services |
| Cross-zone traffic | gigabytes | topology-aware routing where safe |
| Storage | disks, snapshots, images | delete unused volumes, ECR lifecycle rules |
| Database | instance size, storage, Multi-AZ | size from real load; stop dev instances at night |
| Logs and metrics | gigabytes ingested and kept | drop noise, set retention |

Requests are what you pay for, because the scheduler packs nodes by requests. Compare them with real use regularly ([[performance-capacity]]). Tag every resource with its environment and owner so the bill can be read, and set budget alerts.

## Disaster recovery

Two numbers decide the design. **RPO** (recovery point objective) is how much data you may lose. **RTO** (recovery time objective) is how long you may be down.

| Strategy | What runs in the second region | RTO | Cost |
|---|---|---|---|
| Backup and restore | only copies of data | hours | low |
| Pilot light | data replicated, little else | tens of minutes | low to medium |
| Warm standby | a small working copy | minutes | medium |
| Active-active | full copies serving users | near zero | high, and complex |

For most teams the right answer is three zones in one region, plus backups copied to another region and a tested rebuild from code. A cluster should be disposable: its definition is in Terraform, its applications in Git, and only the data needs saving. Practise the rebuild once a year and measure the time.

## Clean up a sandbox

Delete in this order, so that controllers can still remove what they created:

```sh local
kubectl delete ingress,svc --all -n shop      # releases the load balancers
kubectl delete pvc --all -n shop              # releases the disks
eksctl delete cluster -f cluster.yaml
aws rds delete-db-instance --db-instance-identifier shop --skip-final-snapshot   # sandbox only
aws rds delete-db-instance --db-instance-identifier shop-restore --skip-final-snapshot
```

Then look for leftovers that still bill: NAT gateways, Elastic IPs, load balancers, volumes and snapshots.

## Self-check

```task id=eksprod-checklist
title: Run the readiness checklist on a system
manual: true
text: |
  Take a system you know (or the shop example) and answer every row of the checklist with yes or no and the evidence. Write down the three most dangerous "no" answers and what you would do first.
```

```task id=eksprod-wayback
title: Write the release plan with ways back
manual: true
text: |
  Plan a release that renames a database column. List the releases in order, the check after each step, the stop numbers, and the way back at every point.
```

```task id=eksprod-drill
title: Rehearse a release and a rollback in a sandbox
manual: true
text: |
  In a sandbox account (this costs money until deleted), deploy a small app to EKS, release a second version, roll it back, and restore a database snapshot while timing it. Delete everything the same day.
```

## What to remember

- Three zones, private nodes, managed database, no long-lived keys.
- Separate accounts for environments; the infrastructure is code.
- Build once, scan, and promote the same digest to production.
- Deploy is not release: test through the real load balancer before users arrive.
- The old code must work with the new schema; change the schema in steps.
- Write stop numbers and the way back before you start.
- Backups and rollbacks only count after you have tried them.
- Upgrade on schedule, and watch the bill by requests, NAT, load balancers and logs.

## Go deeper

- [Amazon EKS Best Practices Guide](https://docs.aws.amazon.com/eks/latest/best-practices/introduction.html): AWS. Use its reliability, security and cost sections as a second review of your readiness checklist.
- [Best practices for cluster upgrades](https://docs.aws.amazon.com/eks/latest/best-practices/cluster-upgrades.html): the Best Practices Guide. An upgrade checklist, how to find removed APIs, and in-place against blue-green cluster upgrades.
- [Disaster recovery options in the cloud](https://docs.aws.amazon.com/whitepapers/latest/disaster-recovery-workloads-on-aws/disaster-recovery-options-in-the-cloud.html): an AWS whitepaper. The four strategies of this chapter in detail, with the AWS services for each.
- [AWS EKS Terraform module](https://github.com/terraform-aws-modules/terraform-aws-eks): the community module used above. Check its inputs and examples before you copy the block in this chapter.
- [Canarying Releases](https://sre.google/workbook/canarying-releases/): a chapter of Google's Site Reliability Workbook, free online. How to choose the signals and stop numbers for a gradual release.
- [Ensuring rollback safety during deployments](https://builder.aws.com/content/3F04j2yRAAMBuPSPs50xwXZqg01/ensuring-rollback-safety-during-deployments): Sandeep Pokkunuri, Amazon Builders' Library. Why old and new versions must understand each other, and the two-phase technique that keeps a rollback possible.
- [Kubernetes production readiness checklist](https://learnkube.com/production-best-practices): LearnKube. A longer list for the application, its manifests, security, scaling and going live.
- [Amazon EKS Workshop](https://www.eksworkshop.com/): AWS's hands-on labs for autoscaling with Karpenter, observability, security and automation. Running them in your own account costs money.
