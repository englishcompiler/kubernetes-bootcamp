---
summary: Control who can use an EKS cluster and what each pod may do in AWS, and debug an access error to its cause.
time: 60 min
skills: aws-identity
---

Running a cluster on AWS means two permission systems at once: **AWS IAM** decides what may be done to AWS resources, and **Kubernetes RBAC** ([[rbac]]) decides what may be done inside the cluster. People, pipelines and pods need to cross from one to the other. This chapter teaches IAM from zero, then each crossing, and ends with a complete example: a pod that may read one storage bucket and nothing else.

> [!WARNING]
> The `local` commands change real permissions, and creating a cluster costs money by the hour. Work in a **sandbox account**, never in one that holds production, and delete what you create the same day. Never paste real access keys into files, chats or Git.

## The model: two locks

To act on a cluster you pass two checks. **Authentication** asks "who are you?". **Authorization** asks "may you do this?". On EKS, AWS answers the first one and Kubernetes (with a little help from AWS) answers the second.

Look at the three kinds of caller and the bridge each one uses.

```mermaid
flowchart TD
  person["Person or pipeline<br/>IAM role"] -->|"access entry"| k8s["Kubernetes API<br/>groups and RBAC"]
  pod["Pod<br/>ServiceAccount"] -->|"Pod Identity or IRSA"| iam["IAM role"]
  iam --> svc["AWS services<br/>S3, SQS, ..."]
  node["Node<br/>node role"] --> svc
  node --> k8s
```

| Caller | Starts in | Needs to reach | Bridge |
|---|---|---|---|
| a person or CI pipeline | AWS | Kubernetes | **access entry** |
| a pod | Kubernetes | AWS | **IAM role for its ServiceAccount** |
| a node | AWS | both | **node role** |

## IAM from zero

**IAM** (Identity and Access Management) is AWS's permission system. It has a few words:

| Word | Meaning | Kubernetes cousin |
|---|---|---|
| **principal** | who is asking: a user, a role session, or an AWS service | user, ServiceAccount |
| **user** | a long-lived identity with a password and perhaps access keys | none |
| **role** | an identity with no password that others *assume* (put on) for a while | a bit like a ServiceAccount |
| **policy** | a JSON document listing what is allowed or denied | Role |
| **STS** | Security Token Service: hands out temporary credentials | token requests |

Prefer roles over users. A user's access key lives until someone removes it, and keys leak. A role gives **temporary credentials** (a key, a secret and a session token) that expire in hours or less. People sign in through single sign-on (IAM Identity Center) and get a role.

### Two kinds of policy

- An **identity policy** is attached to a user or role: "this role may read that bucket".
- A **resource policy** is attached to a thing, such as a bucket or a queue: "these principals may use me". It names a `Principal`.

A policy statement has four parts: **Effect** (`Allow` or `Deny`), **Action** (`s3:GetObject`), **Resource** (an **ARN**, Amazon Resource Name, such as `arn:aws:s3:::shop-reports-123456789012`), and optionally **Condition**.

Every role also has a **trust policy**: the list of who may assume it. So a role has two documents:

| Document | Answers | Seen in the console as |
|---|---|---|
| trust policy | **who** may wear this role | Trust relationships |
| permission policy | **what** the wearer may do | Permissions |

Half of all "access denied" puzzles are the trust policy, while people stare at the permission policy.

### How AWS decides

For one request in one account, in simple form:

```mermaid
flowchart TD
  q["Request"] --> d{"Explicit Deny anywhere?"}
  d -->|yes| no["Denied"]
  d -->|no| l{"Organisation limits and boundaries allow it?"}
  l -->|no| no
  l -->|yes| a{"Some policy allows it?"}
  a -->|no| no
  a -->|yes| ok["Allowed"]
```

An explicit deny always wins. Silence means no. Kubernetes RBAC has no deny at all: it can only add permissions.

**Least privilege** means giving each identity only the actions and resources it needs. In practice: name the resource (never `"Resource": "*"` when an ARN exists), list actions (never `s3:*`), and add conditions when they narrow things. It limits the damage when something is stolen.

### Read an error like a sentence

```text
User: arn:aws:sts::123456789012:assumed-role/shop-reports/eks-shop-reports-5f7
is not authorized to perform: s3:PutObject
on resource: "arn:aws:s3:::other-bucket/x"
because no identity-based policy allows the s3:PutObject action
```

Read all four parts: **who** (which role and session), **what action**, **which resource**, and **why** ("no policy allows" or "explicit deny in ..."). If "who" is not what you expected, stop there. That is the bug.

```sh local
aws sts get-caller-identity          # who am I really? Run this first, always
aws iam get-role --role-name shop-reports --query Role.AssumeRolePolicyDocument
aws iam list-attached-role-policies --role-name shop-reports
aws iam list-role-policies --role-name shop-reports
```

> [!TRAP]
> A trust policy with `"Principal": {"AWS": "arn:aws:iam::123456789012:root"}` does **not** mean only the root user. It means "the account decides": any identity in that account whose own policy allows `sts:AssumeRole` on this role can use it. For real systems, name the exact role and add a condition such as multi-factor authentication.

## How a person gets into the cluster

When you run `kubectl get pods` against EKS, this happens:

```mermaid
sequenceDiagram
  participant K as kubectl
  participant C as aws CLI
  participant A as API server
  participant S as AWS STS
  K->>C: run "aws eks get-token"
  C-->>K: signed request as a token
  K->>A: request with the token
  A->>S: who signed this?
  S-->>A: role shop-dev, session anna
  A->>A: access entry, then access policy or RBAC
  A-->>K: answer, Unauthorized or Forbidden
```

The token is a **pre-signed URL**: your machine signs an STS `GetCallerIdentity` request without sending it. The cluster sends it, and AWS answers who signed it. Your secret key never leaves your machine. The token lasts about 15 minutes.

```sh local
aws eks update-kubeconfig --name shop --region eu-west-1 --role-arn arn:aws:iam::123456789012:role/shop-dev
grep -A6 'exec:' ~/.kube/config        # kubeconfig runs "aws eks get-token" for you
kubectl auth whoami                    # the user name and groups the cluster sees
```

Because the kubeconfig runs the command each time, it fetches a new token by itself. A token copied into a CI variable does not, and a long deployment fails halfway with `Unauthorized`.

### Access entries and access policies

The cluster must map an IAM principal to a Kubernetes user and groups. Today this is done with **access entries**, managed through the AWS API.

| Authentication mode | Who is consulted |
|---|---|
| `CONFIG_MAP` | only the old `aws-auth` ConfigMap |
| `API_AND_CONFIG_MAP` | both (access entries win) |
| `API` | only access entries. The best choice; you cannot go back |

An **access policy** is a ready-made set of Kubernetes permissions that AWS provides. You attach it to an entry, for the whole cluster or for some namespaces.

| Access policy | Roughly like | Notes |
|---|---|---|
| `AmazonEKSClusterAdminPolicy` | `cluster-admin` | very few people |
| `AmazonEKSAdminPolicy` | `admin` | admin of the chosen namespaces |
| `AmazonEKSEditPolicy` | `edit` | can read Secrets and `exec` into pods |
| `AmazonEKSViewPolicy` | `view` | cannot read Secrets: a good default |
| `AmazonEKSAdminViewPolicy` | read all | reads Secrets too |

```sh local
# a developer: read-only in one namespace
aws eks create-access-entry --cluster-name shop \
  --principal-arn arn:aws:iam::123456789012:role/shop-dev \
  --kubernetes-groups shop:viewers
aws eks associate-access-policy --cluster-name shop \
  --principal-arn arn:aws:iam::123456789012:role/shop-dev \
  --policy-arn arn:aws:eks::aws:cluster-access-policy/AmazonEKSViewPolicy \
  --access-scope type=namespace,namespaces=shop

aws eks list-access-entries --cluster-name shop
aws eks list-associated-access-policies --cluster-name shop \
  --principal-arn arn:aws:iam::123456789012:role/shop-dev
```

### Groups and RBAC

For anything finer than the ready-made policies, give the entry a **Kubernetes group** and bind RBAC to that group. A group is only a name; the binding gives it meaning.

```yaml file=deployer-rbac.yaml local
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: deployer
  namespace: shop
rules:
  - apiGroups: [""]
    resources: [services, configmaps, pods, pods/log, events]
    verbs: [get, list, watch, create, update, patch, delete]
  - apiGroups: [apps]
    resources: [deployments, replicasets]
    verbs: [get, list, watch, create, update, patch, delete]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: deployer
  namespace: shop
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: Role
  name: deployer
subjects:
  - apiGroup: rbac.authorization.k8s.io
    kind: Group
    name: "shop:deployer"
```

Access policies and RBAC **add up**; neither can take rights away. Two things follow:

- `kubectl auth can-i --list` shows only what RBAC grants, so it can look as if a right is missing when an access policy gives it. Check the entry too.
- An audit of RoleBindings alone misses everyone whose rights come from access policies.

Group names may not begin with `system:`, so nobody can be put into `system:masters` this way.

> [!NOTE]
> Older clusters use the `aws-auth` ConfigMap in `kube-system`. It maps role ARNs to users and groups. A single formatting mistake in it can lock everyone out, which is why access entries replaced it.

```yaml file=aws-auth.yaml local
apiVersion: v1
kind: ConfigMap
metadata:
  name: aws-auth
  namespace: kube-system
data:
  mapRoles: |
    - rolearn: arn:aws:iam::123456789012:role/shop-dev
      username: dev:{{SessionName}}
      groups:
        - shop:viewers
```

Two more facts that cost people hours. The identity that **creates** a cluster is admin by default, without appearing in any list you would think to check (set `bootstrapClusterCreatorAdminPermissions` to false and add entries yourself). And if you delete an IAM role and create it again with the same name, the old access entry no longer matches it: create the entry again.

## "Unauthorized" or "Forbidden"

These are different failures with different owners.

```mermaid
flowchart TD
  e["kubectl fails"] --> q{"What does it say?"}
  q -->|"Unauthorized"| a["Authentication failed:<br/>the cluster does not know you"]
  q -->|"Forbidden"| z["Authorization failed:<br/>it knows you and says no"]
  a --> a1["wrong AWS profile, expired login,<br/>no access entry"]
  z --> z1["access policy or RBAC is missing<br/>for this verb, resource, namespace"]
```

| You see | Check, in order |
|---|---|
| `You must be logged in to the server (Unauthorized)` | `aws sts get-caller-identity`; is the login expired; is there an access entry for **that** role (not the user you expect); is the cluster name and region right |
| `Forbidden: User "arn:...:assumed-role/shop-dev/anna" cannot list resource "secrets" in ... namespace "shop"` | the message names the verb, resource and namespace: check the access policy scope and the RoleBinding for your groups |
| `Unable to connect` or a timeout | not an identity problem: it is the network ([[eks-networking]]) |

```sh local
aws sts get-caller-identity
aws eks describe-cluster --name shop --query cluster.accessConfig.authenticationMode
kubectl auth whoami
kubectl auth can-i create pods --subresource=exec -n shop
```

`kubectl auth can-i create pods/exec` asks about a pod **named** exec. Use `--subresource=exec`.

## How a pod gets AWS permissions

A program using an AWS SDK looks for credentials in a fixed order: environment variables, a web identity token file, container credentials, and finally the **instance metadata service** (a local address, `169.254.169.254`, where an EC2 machine hands out its own role's credentials).

### The node role, and why it is not the answer

Every node has a role so it can join the cluster, pull images and (with the VPC CNI) manage addresses. If a pod can reach the metadata service, it can use that role. Every pod on the node would share the same powers, and adding your application's S3 permission to the node role gives it to **all** pods.

So give each workload its own role, and keep pods away from the node's role: require IMDSv2 with a **hop limit of 1** on the nodes (the answer then cannot travel into a pod's network), and block `169.254.169.254` with a NetworkPolicy.

```sh local
aws ec2 describe-instances --query 'Reservations[].Instances[].[InstanceId,MetadataOptions.HttpTokens,MetadataOptions.HttpPutResponseHopLimit]' --output table
```

### IAM Roles for Service Accounts (IRSA)

The cluster can prove who a pod is. It signs a token for the pod's ServiceAccount, and it publishes the public keys at an **OIDC** (OpenID Connect) address. IAM trusts that address, and the pod exchanges its token for role credentials.

```mermaid
sequenceDiagram
  participant P as Pod
  participant S as AWS STS
  participant I as IAM OIDC provider
  participant B as S3
  Note over P: token file mounted,<br/>audience sts.amazonaws.com
  P->>S: AssumeRoleWithWebIdentity(token, role)
  S->>I: is the signature valid?
  S->>S: does the trust policy match sub and aud?
  S-->>P: temporary credentials
  P->>B: GetObject with those credentials
```

Four pieces:

1. An **IAM OIDC provider** for the cluster (once per cluster).
2. A role whose **trust policy** names that provider and the exact ServiceAccount.
3. An **annotation** on the ServiceAccount: `eks.amazonaws.com/role-arn`.
4. A webhook that adds two environment variables (`AWS_ROLE_ARN`, `AWS_WEB_IDENTITY_TOKEN_FILE`) and a short-lived **projected token** file to new pods.

The trust policy condition is the important part. `sub` is `system:serviceaccount:<namespace>:<name>`; `aud` is who the token is meant for. Without a `sub` condition, **any** ServiceAccount in the cluster could assume the role.

### EKS Pod Identity

**Pod Identity** is the newer and simpler way. You create an **association** ("ServiceAccount `reports` in namespace `shop` uses role `shop-reports`"). An agent running on every node (an EKS add-on, `eks-pod-identity-agent`) hands credentials to the pod at `http://169.254.170.23`. No OIDC provider, no annotation, and one trust policy that works for every cluster.

```mermaid
sequenceDiagram
  participant P as Pod
  participant G as Pod Identity agent on node
  participant E as EKS auth API
  participant B as S3
  P->>G: give me credentials (token file)
  G->>E: exchange token for this association
  E-->>G: temporary credentials for the role
  G-->>P: credentials
  P->>B: GetObject
```

| | IRSA | Pod Identity |
|---|---|---|
| Setup per cluster | create an OIDC provider | install the agent add-on |
| Trust policy | mentions the cluster's provider and ServiceAccount | the same for all: `pods.eks.amazonaws.com` |
| Link | annotation on the ServiceAccount | association made through the EKS API |
| Works on Fargate or outside EKS | yes | no (EKS on EC2 nodes, Linux) |
| Cross-account | trust the provider in the other account | role chaining with a target role |

For new EKS clusters on EC2 nodes, use Pod Identity. Use IRSA where Pod Identity is not available or an existing setup already works.

> [!WARNING]
> Kubernetes rights turn into AWS rights. Anyone who can **create pods** in a namespace can start one with any ServiceAccount there, and so use its AWS role. Keep strong roles out of namespaces where many people or pipelines can deploy.

## A worked example: read one bucket, nothing else

The `shop` system has a `reports` service that reads files from the bucket `shop-reports-123456789012`. It needs to list the bucket and read its objects, and no more.

**Listing** is an action on the bucket (`arn:aws:s3:::name`). **Reading** is an action on the objects (`arn:aws:s3:::name/*`). They need two statements.

```json file=read-one-bucket.json local
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "ListOneBucket",
      "Effect": "Allow",
      "Action": "s3:ListBucket",
      "Resource": "arn:aws:s3:::shop-reports-123456789012"
    },
    {
      "Sid": "ReadObjectsInIt",
      "Effect": "Allow",
      "Action": "s3:GetObject",
      "Resource": "arn:aws:s3:::shop-reports-123456789012/*"
    }
  ]
}
```

With **Pod Identity**, the trust policy names the Pod Identity service:

```json file=trust-pod-identity.json local
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "EksPodIdentity",
      "Effect": "Allow",
      "Principal": { "Service": "pods.eks.amazonaws.com" },
      "Action": ["sts:AssumeRole", "sts:TagSession"]
    }
  ]
}
```

```yaml file=reports.yaml local
apiVersion: v1
kind: ServiceAccount
metadata:
  name: reports
  namespace: shop
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: reports
  namespace: shop
spec:
  replicas: 1
  selector:
    matchLabels:
      app: reports
  template:
    metadata:
      labels:
        app: reports
    spec:
      serviceAccountName: reports
      containers:
        - name: cli
          image: public.ecr.aws/aws-cli/aws-cli:latest   # pin a version in real use
          command: ["sleep", "3600"]
          resources:
            requests:
              cpu: 50m
              memory: 128Mi
            limits:
              memory: 256Mi
```

```sh local
aws s3api create-bucket --bucket shop-reports-123456789012 \
  --create-bucket-configuration LocationConstraint=eu-west-1
aws iam create-role --role-name shop-reports \
  --assume-role-policy-document file://trust-pod-identity.json
aws iam put-role-policy --role-name shop-reports --policy-name read-one-bucket \
  --policy-document file://read-one-bucket.json

aws eks create-addon --cluster-name shop --addon-name eks-pod-identity-agent
kubectl create namespace shop
kubectl apply -f reports.yaml
aws eks create-pod-identity-association --cluster-name shop --namespace shop \
  --service-account reports --role-arn arn:aws:iam::123456789012:role/shop-reports
# pods get credentials only if created after the association
kubectl -n shop rollout restart deploy/reports
kubectl -n shop rollout status deploy/reports
```

Then prove both directions. A permission test that only shows success proves little.

```sh local
kubectl -n shop exec deploy/reports -- aws sts get-caller-identity          # the shop-reports role
kubectl -n shop exec deploy/reports -- aws s3 ls s3://shop-reports-123456789012   # works
kubectl -n shop exec deploy/reports -- aws s3 cp /etc/hostname s3://shop-reports-123456789012/x  # AccessDenied
kubectl -n shop exec deploy/reports -- aws s3 ls                              # AccessDenied: cannot list buckets
```

### The same with IRSA

The role's trust policy names the cluster's OIDC provider and pins `sub` and `aud`. Replace the long ID with your cluster's.

```json file=trust-irsa.json local
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": {
        "Federated": "arn:aws:iam::123456789012:oidc-provider/oidc.eks.eu-west-1.amazonaws.com/id/EXAMPLE0000000000000000000000000"
      },
      "Action": "sts:AssumeRoleWithWebIdentity",
      "Condition": {
        "StringEquals": {
          "oidc.eks.eu-west-1.amazonaws.com/id/EXAMPLE0000000000000000000000000:sub": "system:serviceaccount:shop:reports",
          "oidc.eks.eu-west-1.amazonaws.com/id/EXAMPLE0000000000000000000000000:aud": "sts.amazonaws.com"
        }
      }
    }
  ]
}
```

```yaml file=reports-sa-irsa.yaml local
apiVersion: v1
kind: ServiceAccount
metadata:
  name: reports
  namespace: shop
  annotations:
    eks.amazonaws.com/role-arn: arn:aws:iam::123456789012:role/shop-reports
```

```sh local
eksctl utils associate-iam-oidc-provider --cluster shop --approve
aws eks describe-cluster --name shop --query cluster.identity.oidc.issuer --output text
aws iam update-assume-role-policy --role-name shop-reports --policy-document file://trust-irsa.json
kubectl apply -f reports-sa-irsa.yaml && kubectl -n shop rollout restart deploy/reports
kubectl -n shop exec deploy/reports -- env | grep AWS_
```

### Debugging a pod's access

| Symptom | Likely cause |
|---|---|
| `Unable to locate credentials` | pod older than the association or annotation; wrong ServiceAccount; agent add-on missing; egress policy blocks `169.254.170.23` |
| Caller identity shows the **node** role | the pod fell through to the metadata service: no identity set up |
| `AccessDenied` on `AssumeRoleWithWebIdentity` | `sub` or `aud` in the trust policy does not match exactly |
| `AccessDenied` on `ListBucket` while `GetObject` works | listing needs the bucket ARN, reading needs `/*` |
| Still works minutes after you removed the permission | existing sessions and cached credentials take time to change |

## Cross-account access

Companies often keep production, staging and shared services in separate AWS accounts. A pod in account `123456789012` that reads a bucket in another account needs **both sides** to agree:

1. A role in the other account with the permission, whose trust policy allows your pod's role to assume it, or a bucket policy that allows your role.
2. Your role's identity policy allows `sts:AssumeRole` on that role (or the S3 actions on that bucket).

```json file=trust-from-other-account.json local
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": { "AWS": "arn:aws:iam::123456789012:role/shop-reports" },
      "Action": ["sts:AssumeRole", "sts:TagSession"]
    }
  ]
}
```

Pod Identity can do this second hop for you: an association can name a **target role** in another account, and the pod receives that role's credentials.

## Secrets from AWS into pods

**Secrets Manager** stores secrets and can rotate them (change them on a schedule). **Parameter Store** (part of Systems Manager) stores configuration values and encrypted parameters, and is cheaper and simpler. Both charge a little, mostly per secret and per call.

| Way | How it works | Note |
|---|---|---|
| Application calls the SDK | the pod's role may read the secret | nothing stored in the cluster; code change |
| Secrets Store CSI driver with the AWS provider | secrets appear as files in the pod | optionally copied into a Kubernetes Secret |
| External Secrets Operator | a controller copies secrets into Kubernetes Secrets | familiar to applications; the Secret exists in the cluster |

See [[secrets-supply-chain]] for the trade-offs. The permission is narrow, again:

```json file=read-one-secret.json local
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["secretsmanager:GetSecretValue", "secretsmanager:DescribeSecret"],
      "Resource": "arn:aws:secretsmanager:eu-west-1:123456789012:secret:shop/db-??????"
    }
  ]
}
```

## Who did it: auditing

| Record | Holds | Where |
|---|---|---|
| **CloudTrail** | calls to AWS APIs: who changed a role, an access entry, a security group | CloudTrail → Event history (90 days, free) |
| **EKS control plane audit log** | calls to the Kubernetes API: who deleted a Deployment | CloudWatch Logs; **off by default** and billed by volume |

```sh local
aws eks update-cluster-config --name shop \
  --logging '{"clusterLogging":[{"types":["api","audit","authenticator"],"enabled":true}]}'
aws cloudtrail lookup-events \
  --lookup-attributes AttributeKey=EventName,AttributeValue=CreateAccessEntry \
  --query 'Events[].[EventTime,Username]' --output table
```

```text
# CloudWatch Logs Insights on the cluster's log group: who changed something?
fields @timestamp, user.username, verb, objectRef.resource, objectRef.name
| filter @logStream like /kube-apiserver-audit/
| filter verb in ["create","patch","update","delete"]
| sort @timestamp desc
| limit 50
```

The user name includes the role **session name**. If your pipeline sets it to the build number and people use their own names, a shared role still points to one run or one person.

## Before you build: write the matrix

Decide who may do what **before** creating anything, and then test each row.

| Who | In AWS | In the cluster |
|---|---|---|
| platform team | admin role with multi-factor authentication | cluster admin access policy |
| developers | `eks:DescribeCluster` | view in their namespaces |
| CI pipeline | push images, `eks:DescribeCluster` | a `deployer` Role in one namespace |
| `reports` pod | read one bucket | no API token mounted |
| nodes | join, pull images | the node identity |

Clean up the sandbox when you are done:

```sh local
aws eks list-pod-identity-associations --cluster-name shop
aws iam delete-role-policy --role-name shop-reports --policy-name read-one-bucket
aws iam delete-role --role-name shop-reports
aws s3 rb s3://shop-reports-123456789012 --force
```

## Self-check

```task id=eksid-explain
title: Explain the two locks to someone
manual: true
text: |
  Without notes, explain: what a trust policy and a permission policy each answer; why an AWS administrator may still get `Unauthorized` from `kubectl`; and the difference between `Unauthorized` and `Forbidden`.
```

```task id=eksid-bucket
title: Build the one-bucket pod and break it
manual: true
text: |
  In a sandbox account (a cluster costs money every hour), follow the worked example. Show that listing and reading work and that writing fails. Then delete the association, restart the pod and read the error. Delete everything the same day.
```

```task id=eksid-matrix
title: Write the access matrix for a system you know
manual: true
text: |
  List every person, pipeline and pod that needs access, with its AWS rights and cluster rights, and how you would prove that each cannot do more.
```

## What to remember

- A role has two documents: the trust policy (who may wear it) and the permission policy (what it may do).
- An explicit deny wins in IAM; RBAC can only allow.
- People reach the cluster through access entries; give groups meaning with RBAC.
- `Unauthorized` is "who are you?", `Forbidden` is "you may not".
- Give each pod its own role (Pod Identity, or IRSA) and keep pods away from the node role.
- Pin the exact ServiceAccount in IRSA trust policies (`sub` and `aud`).
- Permission to create pods includes the AWS rights of every ServiceAccount in that namespace.

## Go deeper

- [Identity and access management](https://docs.aws.amazon.com/eks/latest/best-practices/identity-and-access-management.html): the Amazon EKS Best Practices Guide. Recommendations for cluster access and pod identities, including how to protect the node role.
- [Policy evaluation logic](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_evaluation-logic.html): the AWS IAM user guide. The full decision order, with permissions boundaries and organization policies that this chapter leaves out.
- [Grant IAM users access with EKS access entries](https://docs.aws.amazon.com/eks/latest/userguide/access-entries.html): the Amazon EKS user guide on entries, access policies and groups, with the considerations to read before you switch modes.
- [EKS Pod Identity](https://docs.aws.amazon.com/eks/latest/userguide/pod-identities.html): the Amazon EKS user guide. Setup steps, limits and where Pod Identity is not available.
- [IAM roles for service accounts](https://docs.aws.amazon.com/eks/latest/userguide/iam-roles-for-service-accounts.html): the Amazon EKS user guide for IRSA, with the OpenID Connect background.
- [EKS Workshop: Cluster Access Management API](https://www.eksworkshop.com/docs/security/cluster-access-management/): AWS's hands-on lab, including moving away from `aws-auth`. The same security section has labs for IRSA and Pod Identity. Running them in your own account costs money.
- [External Secrets Operator](https://external-secrets.io/latest/introduction/overview/): the project's overview of `SecretStore` and `ExternalSecret`, and who should be allowed to write each.
- [AWS IAM course](https://kodekloud.com/courses/aws-iam): KodeKloud (paid). Policies, federation, STS and multi-factor authentication from the beginning, if IAM is new to you.
