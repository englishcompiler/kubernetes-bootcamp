---
summary: Give people and programs exactly the permissions they need, and prove what they can and cannot do.
time: 55 min
skills: rbac
---

Every action in a cluster is a request to the API server. Who may delete a Deployment? Who may read the database password? Without an answer, every person and every program that can reach the API can do everything.

After this chapter you can create identities, grant them narrow permissions with **RBAC** (role-based access control), and check the result.

## The model: two questions

The API server asks two separate questions about each request (see [[architecture]]):

1. **Authentication**: who are you? Proven by a certificate or a token.
2. **Authorization**: may you do this? Decided by RBAC.

After those, **admission** checks the object itself (see [[pod-security]]). The diagram shows where a request can be refused.

```mermaid
flowchart LR
  req["Request"] --> authn{"Authentication:<br/>who?"}
  authn -->|unknown| e1["401 Unauthorized"]
  authn -->|known| authz{"Authorization:<br/>allowed?"}
  authz -->|no| e2["403 Forbidden"]
  authz -->|yes| adm["Admission checks"] --> etcd[("stored in etcd")]
```

`401` means "I do not know who you are". `403` means "I know, and the answer is no".

### Users, groups and ServiceAccounts

| Identity | For | Is it a Kubernetes object? |
|---|---|---|
| **User** | people | No. The name comes from a certificate or an identity provider |
| **Group** | sets of users | No. Comes from the same place |
| **ServiceAccount** | programs, mostly pods | Yes, it lives in a namespace |

A ServiceAccount's full name is `system:serviceaccount:<namespace>:<name>`. Every namespace has one called `default`, which pods use if you name no other.

### Roles and bindings

A permission is made of two objects:

- A **Role** is a list of allowed actions.
- A **RoleBinding** gives a role to someone (a **subject**).

Each rule in a role names API groups, resources and verbs:

```yaml
rules:
- apiGroups: ["apps"]            # "" means the core group (pods, services, secrets)
  resources: ["deployments"]
  verbs: ["get", "list", "watch", "patch"]
```

`kubectl api-resources` shows each resource's group. The verbs are `get`, `list`, `watch`, `create`, `update`, `patch`, `delete` and `deletecollection`.

RBAC only **adds**. There is no deny rule. To take something away, do not grant it. A request is allowed if **any** binding of the caller, or of one of the caller's groups, has a rule that matches it. So when you look for the reason someone can do something, you have to check all their bindings, not only the one you have in mind.

> [!WHY]
> Splitting "what is allowed" (the role) from "who gets it" (the binding) means you write a set of rules once and hand it to many identities. When a person leaves, you remove a binding or a group membership and the role stays as it is.

## Predict, then do

```setup
title: Start with a clean cluster
text: This deletes everything in the browser cluster.
reset: true
```

Create a namespace, an application, and a ServiceAccount called `reporter`.

```yaml file=team.yaml apply
apiVersion: v1
kind: Namespace
metadata:
  name: team-a
---
apiVersion: v1
kind: ServiceAccount
metadata:
  name: reporter
  namespace: team-a
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
  namespace: team-a
spec:
  replicas: 1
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
          limits: {memory: 48Mi}
---
apiVersion: v1
kind: Pod
metadata:
  name: caller
  namespace: team-a
spec:
  serviceAccountName: reporter
  containers:
  - name: c
    image: alpine:3.25
    command: ["sleep", "3600"]
    resources:
      limits: {memory: 48Mi}
```

You are logged in as an administrator. `--as` asks the API server to treat one request as coming from someone else (**impersonation**). It is the easiest way to test permissions.

```predict
`reporter` is new and has no binding. Can it list pods in its own namespace?
---
No. A new ServiceAccount can do almost nothing: a few harmless questions about itself.
```

```sh run
kubectl rollout status deploy/web -n team-a --timeout=90s
kubectl wait -n team-a --for=condition=Ready pod/caller --timeout=60s
kubectl auth whoami
```

```sh run fails
kubectl get pods -n team-a --as=system:serviceaccount:team-a:reporter
```

```output
Error from server (Forbidden): pods is forbidden: User "system:serviceaccount:team-a:reporter" cannot list resource "pods" in API group "" in the namespace "team-a"
```

Read a `Forbidden` message carefully. It gives you everything you need to write the rule: **who**, the **verb** (`list`), the **resource** (`pods`), the **API group** (`""`) and the **namespace**.

## How a pod calls the API

The pod `caller` runs as `reporter`. Kubernetes puts a **token** for that account into the pod:

```sh run
kubectl exec -n team-a caller -- ls /var/run/secrets/kubernetes.io/serviceaccount
kubectl exec -n team-a caller -- sh -c 'cut -d. -f2 /var/run/secrets/kubernetes.io/serviceaccount/token | base64 -d 2>/dev/null; echo'
```

The second command shows the inside of the token (the end may be cut off). Look for `sub` (which account), `exp` (when it expires) and the pod's name.

This is a **projected** token: short-lived, tied to this pod, renewed by the kubelet, and useless after the pod is deleted. For a token outside a pod, use `kubectl create token reporter -n team-a --duration=10m`. Avoid the old style of long-lived token stored in a Secret.

The program in the pod sends the token with each request:

```mermaid
sequenceDiagram
  participant K as kubelet
  participant P as Pod
  participant A as API server
  K->>P: mount token and CA certificate
  P->>A: GET pods, Authorization Bearer token
  A->>A: who is it? may it list pods?
  A-->>P: 200 with a list, or 403
```

```predict
You send this request from the pod now. Which status comes back?
---
403. The token proves who the pod is (so not 401), but no rule allows listing pods yet.
```

```sh run fails
kubectl exec -n team-a caller -- sh -c 'wget -qO- --no-check-certificate --header "Authorization: Bearer $(cat /var/run/secrets/kubernetes.io/serviceaccount/token)" https://kubernetes.default.svc/api/v1/namespaces/team-a/pods'
```

`--no-check-certificate` is a shortcut for this small tool. A real client library checks the server with the mounted `ca.crt`.

## Grant a permission

```sh run
kubectl create role pod-reader -n team-a --verb=get,list,watch --resource=pods
kubectl create rolebinding reporter-reads -n team-a --role=pod-reader --serviceaccount=team-a:reporter
```

The same two objects as YAML:

```yaml
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata: {name: pod-reader, namespace: team-a}
rules:
- apiGroups: [""]
  resources: ["pods"]
  verbs: ["get", "list", "watch"]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata: {name: reporter-reads, namespace: team-a}
subjects:
- kind: ServiceAccount
  name: reporter
  namespace: team-a
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: Role
  name: pod-reader
```

Run the same call again. The permission applies at once, with no restart.

```sh run
kubectl exec -n team-a caller -- sh -c 'wget -qO- --no-check-certificate --header "Authorization: Bearer $(cat /var/run/secrets/kubernetes.io/serviceaccount/token)" https://kubernetes.default.svc/api/v1/namespaces/team-a/pods | head -n 8'
kubectl auth can-i --list --as=system:serviceaccount:team-a:reporter -n team-a | grep -E 'Resources|pods'
```

```output
{
  "kind": "PodList",
  "apiVersion": "v1",
  ...
```

`auth can-i --list` shows everything an identity may do in a namespace. The other lines it prints (not shown here) are harmless defaults for every account.

The permission stops at the namespace and at the resource:

```sh run fails
kubectl get pods -n default --as=system:serviceaccount:team-a:reporter
kubectl get secrets -n team-a --as=system:serviceaccount:team-a:reporter
kubectl logs caller -n team-a --as=system:serviceaccount:team-a:reporter
```

Look at the last error: it names `pods/log`. Logs, `exec`, port forwarding and scaling are **subresources**, granted separately as `pods/log`, `pods/exec`, `pods/portforward` and `deployments/scale`.

A rule can also be limited to single objects with `resourceNames: ["web-config"]`. That works for `get`, `update`, `patch` and `delete`, but cannot restrict `create`, and barely helps with `list`.

```task id=rbac-logs
title: Let the reporter read logs
text: |
  Allow the ServiceAccount `reporter` to read the logs of pods in `team-a`.
test: |
  kubectl logs caller -n team-a --as=system:serviceaccount:team-a:reporter
hint: |
  Logs are the subresource `pods/log`, with the verb `get`. Create a second Role and RoleBinding.
solution: |
  kubectl create role log-reader -n team-a --verb=get --resource=pods/log
  kubectl create rolebinding reporter-logs -n team-a --role=log-reader --serviceaccount=team-a:reporter
```

```task id=rbac-deployer
title: A deployer with narrow rights
text: |
  Create a ServiceAccount `deployer` in `team-a` that may get, list, watch and patch Deployments there. It must not be able to delete them or read Secrets.
test: |
  kubectl get deploy -n team-a --as=system:serviceaccount:team-a:deployer && kubectl patch deploy web -n team-a --dry-run=server -p '{"metadata":{"labels":{"checked":"yes"}}}' --as=system:serviceaccount:team-a:deployer && ! kubectl delete deploy web -n team-a --dry-run=server --as=system:serviceaccount:team-a:deployer && ! kubectl get secrets -n team-a --as=system:serviceaccount:team-a:deployer
hint: |
  `kubectl create serviceaccount`, then `create role` with `--resource=deployments.apps`, then `create rolebinding`.
solution: |
  kubectl create serviceaccount deployer -n team-a
  kubectl create role deploy-editor -n team-a --verb=get,list,watch,patch --resource=deployments.apps
  kubectl create rolebinding deployer-edits -n team-a --role=deploy-editor --serviceaccount=team-a:deployer
```

## Role or ClusterRole, and which binding

A **ClusterRole** is a role that belongs to no namespace. A **ClusterRoleBinding** grants it everywhere. That gives four combinations:

| Role kind | Binding kind | Result |
|---|---|---|
| Role | RoleBinding | the permissions, in that one namespace |
| ClusterRole | RoleBinding | the ClusterRole's rules, **only in the binding's namespace**. Write once, reuse |
| ClusterRole | ClusterRoleBinding | the rules in all namespaces, and on cluster-wide objects such as nodes |
| Role | ClusterRoleBinding | not allowed |

```mermaid
flowchart TD
  role["Role in team-a"] --> rb["RoleBinding in team-a"]
  cr["ClusterRole"] --> rb
  cr --> crb["ClusterRoleBinding"]
  rb --> one["Rights in team-a only"]
  crb --> all["Rights in the whole cluster"]
```

The second row is the one you will use most. Kubernetes ships ClusterRoles made for it:

| ClusterRole | Gives |
|---|---|
| `view` | read most objects. No Secrets |
| `edit` | change most objects, including Secrets and exec into pods |
| `admin` | `edit`, plus managing Roles and RoleBindings in the namespace |
| `cluster-admin` | everything, everywhere |

```sh run
kubectl get clusterrole view edit admin cluster-admin
kubectl describe clusterrole cluster-admin
```

`view`, `edit` and `admin` are **aggregated**: they are built automatically from every ClusterRole with a matching label. An add-on can extend them for its own resource types:

```yaml
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata:
  name: view-reports
  labels:
    rbac.authorization.k8s.io/aggregate-to-view: "true"
rules:
- apiGroups: ["example.com"]
  resources: ["reports"]
  verbs: ["get", "list", "watch"]
```

```task id=rbac-view
title: Read-only access for a person
text: |
  The user `dana` should be able to look at everything that the built-in role `view` allows, in `team-a` only.
test: |
  kubectl get pods -n team-a --as=dana && ! kubectl get pods -n default --as=dana && ! kubectl get secrets -n team-a --as=dana
hint: |
  A RoleBinding can point at a ClusterRole, with `--clusterrole`. The subject is `--user`.
solution: |
  kubectl create rolebinding dana-view -n team-a --clusterrole=view --user=dana
```

## Least privilege: the dangerous permissions

**Least privilege** means: grant what the job needs, in the namespace it needs, and nothing more. Some permissions are worth far more than they look:

| Permission | Why it is dangerous |
|---|---|
| `get`, `list` or `watch` on `secrets` | `list` returns the full values, so it is as strong as `get` |
| `create` on `pods` (or Deployments) | a new pod can mount any Secret or use any ServiceAccount in the namespace |
| `create` on `pods/exec` | a shell inside a running application, with its identity and data |
| `bind` on roles | hand out roles that you do not hold yourself |
| `escalate` on roles | write rules stronger than your own |
| `impersonate` | act as another user or group |
| `*` for verbs or resources | includes things that will only exist in the future |

Good habits:

- One ServiceAccount per application, not `default`.
- A pod that never calls the API should not get a token: set `automountServiceAccountToken: false`.
- Prefer a RoleBinding to a ClusterRoleBinding.
- Bind people through groups, so that joining and leaving happen in one place.

> [!TRAP]
> A ClusterRoleBinding where a RoleBinding was meant turns "admin of one team" into "admin of everything". Check the kind of every binding in review.

## Auditing: who can do what

| Question | Command |
|---|---|
| what may I, or someone, do here? | `kubectl auth can-i --list -n team-a --as=...` |
| who is bound in a namespace? | `kubectl get rolebindings -n team-a -o wide` |
| who is bound cluster-wide? | `kubectl get clusterrolebindings -o wide` |
| what does this role allow? | `kubectl describe role pod-reader -n team-a` |

RBAC tells you who **can**. The API server's **audit log** tells you who **did**. It is configured on the control plane, and managed clusters offer it as a switch.

> [!LAB]
> Use `--list`, as above. In the browser cluster, the single-question form of `auth can-i` never returns when the answer is no.

> [!LOCAL]
> On a cloud cluster, people log in through the cloud's identity system, which maps them to Kubernetes users and groups. RBAC then works exactly as here. For the AWS version see [[eks-identity]].

## Review

```task id=rbac-review-architecture
title: A pod without the scheduler
skill: architecture
kind: review
text: |
  Run a pod named `direct` (image `bootcamp/app:v1`) in the `default` namespace on node `tab-2`, without the scheduler being involved in any way.
test: |
  [ "$(kubectl get pod direct -o jsonpath='{.spec.nodeName} {.status.phase}')" = "tab-2 Running" ] && [ -z "$(kubectl get events --field-selector involvedObject.name=direct,reason=Scheduled -o name)" ]
hint: |
  What does the scheduler write into a pod? Write it yourself.
solution: |
  kubectl run direct --image=bootcamp/app:v1 --overrides='{"spec":{"nodeName":"tab-2"}}'
  kubectl wait --for=condition=Ready pod/direct --timeout=60s
```

## What to remember

- Authentication says who you are (401), authorization says what you may do (403).
- Users and groups come from outside; ServiceAccounts are objects in a namespace.
- A Role lists verbs on resources. A binding gives it to someone. Permissions only add.
- A ClusterRole with a RoleBinding grants its rules in one namespace only.
- Pods carry short-lived tokens. Turn the token off where it is not needed.
- `secrets` list, pod creation, `pods/exec`, `bind`, `escalate`, `impersonate` and `*` deserve suspicion.
- Test with `--as` and `auth can-i --list`, both for what must work and what must not.

## Go deeper

- [Using RBAC Authorization](https://kubernetes.io/docs/reference/access-authn-authz/rbac/): the Kubernetes reference. Read "Aggregated ClusterRoles", "User-facing roles" and "Privilege escalation prevention and bootstrapping".
- [Role Based Access Control Good Practices](https://kubernetes.io/docs/concepts/security/rbac-good-practices/): the Kubernetes documentation. Each dangerous permission explained, including ones not listed here, such as creating persistent volumes and token requests.
- [The mechanics of Kubernetes RBAC](https://learnkube.com/rbac-kubernetes): LearnKube. Builds Roles and bindings scenario by scenario, which helps if the four combinations still blur.
- [Authentication between microservices using Kubernetes identities](https://learnkube.com/microservices-authentication-kubernetes): LearnKube. Goes beyond this chapter: use projected ServiceAccount tokens with an audience to prove one service's identity to another.
- [OWASP Kubernetes Top Ten](https://kubernetes-top10.owasp.org/): the OWASP Foundation. Read "Overly Permissive Authorization Configurations" (K02 in the 2025 list) and then the rest as a threat list.
- [Killer Shell CKS scenarios](https://killercoda.com/killer-shell-cks): free practice scenarios on Killercoda (needs an account), written for the security exam.
- [Certified Kubernetes Security Specialist (CKS)](https://www.cncf.io/training/certification/cks/): CNCF. The exam (paid) and its curriculum, a useful study map for this chapter and the next. It requires the CKA first.
