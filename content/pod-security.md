---
summary: Write a pod that runs with as little power as possible, and make the cluster refuse pods that do not.
time: 50 min
skills: podsec
---

A container is not a sealed box. It is a process on a shared machine (see [[linux-processes]] and [[containers]]). If an attacker finds a bug in your application, what the container is allowed to do decides how far they get.

After this chapter you can harden a pod, enforce that across a namespace, and read the message when a pod is refused.

## What a container can do by default

Unless you say otherwise:

- the process usually runs as **root** (user id 0), if the image does not choose another user;
- it can **write** to its own filesystem, so an attacker can drop tools there;
- it has a set of **Linux capabilities**: slices of root's power, such as changing file owners or opening raw network sockets;
- it may gain **more** privileges, for example through a setuid program;
- an **API token** for its ServiceAccount is mounted into it (see [[rbac]]).

All containers on a node share one kernel. A root process that escapes its container is root on the node, next to every other application there.

The diagram shows the chain an attacker tries to walk, and each arrow is a place to stop them.

```mermaid
flowchart LR
  bug["Bug in the app"] --> shell["Shell in the container"]
  shell --> root["Root and extra powers"]
  root --> node["Escape to the node"]
  shell --> token["Use the API token"]
  node --> all["Every pod on the node"]
```

## The securityContext

`securityContext` is where you take powers away. Some fields go on the pod, some on each container.

| Field | What it does | Level |
|---|---|---|
| `runAsNonRoot: true` | refuse to start a container that would run as root | pod or container |
| `runAsUser`, `runAsGroup` | the user and group ids to run as | pod or container |
| `fsGroup` | the group that owns mounted volumes, so a non-root user can write | pod |
| `allowPrivilegeEscalation: false` | the process cannot gain more rights than it started with | container |
| `readOnlyRootFilesystem: true` | the container's filesystem cannot be written | container |
| `capabilities.drop: ["ALL"]` | remove every Linux capability | container |
| `seccompProfile: RuntimeDefault` | block rarely needed system calls | pod or container |

A **system call** is a request from a program to the kernel. **seccomp** is the kernel filter that limits which ones a process may make.

And the settings that give power away. Avoid them for ordinary applications:

| Field | Gives the pod |
|---|---|
| `privileged: true` | practically full control of the node |
| `hostNetwork` | the node's network, including local services |
| `hostPID` | sight of every process on the node |
| `hostIPC` | the node's shared memory |
| `hostPath` volume | files of the node's filesystem |

Node agents (log collectors, network plugins) sometimes need them. Your web application does not.

## Predict, then do

```setup
title: Start with a clean cluster
text: This deletes everything in the browser cluster.
reset: true
```

First, a pod with no settings at all.

```sh run
kubectl run plain --image=busybox:1.37 -- sleep 3600
kubectl wait --for=condition=Ready pod/plain --timeout=60s
kubectl exec plain -- id
kubectl exec plain -- sh -c 'echo evil > /bin/evil; ls /bin/evil'
kubectl exec plain -- ls /var/run/secrets/kubernetes.io/serviceaccount
kubectl exec plain -- grep CapEff /proc/1/status
```

```output
uid=0(root) gid=0(root)
/bin/evil
ca.crt
namespace
token
CapEff:	000001ffffffffff
```

Root, a writable filesystem, a token, and capabilities (`CapEff` is a bit mask: each 1 is a power).

> [!LAB]
> Each pod here is its own small virtual machine, and it starts with **all** capabilities. A normal runtime gives a shorter default list. The browser cluster also differs in what it enforces: `runAsUser` and dropped capabilities work, and Pod Security Admission works. But `runAsNonRoot`, `readOnlyRootFilesystem`, `allowPrivilegeEscalation` and seccomp are accepted and **not enforced** by the node here. On a real cluster they are.

## Pod Security Standards

You cannot review every pod by hand. Kubernetes defines three levels, the **Pod Security Standards**:

| Level | Allows | Use for |
|---|---|---|
| `privileged` | everything | system components |
| `baseline` | ordinary pods, but blocks the obvious dangers: privileged, host namespaces, `hostPath` | a sensible minimum |
| `restricted` | only hardened pods: non-root, no escalation, all capabilities dropped, seccomp set | applications |

**Pod Security Admission** is the built-in check that applies a level to a namespace. You switch it on with labels. Each mode can have its own level:

| Label | Effect on a violating pod |
|---|---|
| `pod-security.kubernetes.io/enforce` | refused |
| `pod-security.kubernetes.io/warn` | allowed, with a warning to you |
| `pod-security.kubernetes.io/audit` | allowed, noted in the audit log |

```yaml file=secure.yaml apply
apiVersion: v1
kind: Namespace
metadata:
  name: secure
  labels:
    pod-security.kubernetes.io/enforce: restricted
```

```predict
You run a plain pod in `secure`. What happens?
---
The API server refuses it at once, and the message lists every rule it breaks. Nothing is stored.
```

```sh run fails
kubectl run web --image=bootcamp/app:v1 -n secure
```

```output
Error from server (Forbidden): pods "web" is forbidden: violates PodSecurity "restricted:latest": allowPrivilegeEscalation != false (container "web" must set securityContext.allowPrivilegeEscalation=false), unrestricted capabilities (container "web" must set securityContext.capabilities.drop=["ALL"]), runAsNonRoot != true (pod or container "web" must set securityContext.runAsNonRoot=true), seccompProfile (pod or container "web" must set securityContext.seccompProfile.type to "RuntimeDefault" or "Localhost")
```

The message is a to-do list: four problems, each with the field to set.

### Break it: the Deployment with no pods

```predict
You create a Deployment in the same namespace instead. Is it refused too?
---
No. The rules apply to pods. The Deployment is accepted (with a warning), and then its ReplicaSet fails to create every pod.
```

```sh run
kubectl create deployment web --image=bootcamp/app:v1 -n secure
sleep 5
kubectl get deploy,replicaset,pods -n secure
kubectl get events -n secure --field-selector reason=FailedCreate | tail -n 1
```

The Deployment shows `0/1` and there is no pod to describe. The reason is on the ReplicaSet, in its events. The **Visualize** tab shows the chain: Deployment, ReplicaSet, and no pod.

> [!TRAP]
> "My Deployment was created but there are no pods" is almost always something that refuses pods: admission or a quota. Run `kubectl describe replicaset`.

## A hardened pod to copy

```yaml file=hardened.yaml
apiVersion: v1
kind: Pod
metadata:
  name: hardened
  namespace: secure
spec:
  automountServiceAccountToken: false
  securityContext:
    runAsNonRoot: true
    runAsUser: 65534
    runAsGroup: 65534
    seccompProfile:
      type: RuntimeDefault
  containers:
  - name: app
    image: bootcamp/app:v1
    resources:
      requests: {cpu: 50m, memory: 48Mi}
      limits: {memory: 48Mi}
    securityContext:
      allowPrivilegeEscalation: false
      readOnlyRootFilesystem: true
      capabilities:
        drop: ["ALL"]
    volumeMounts:
    - {name: tmp, mountPath: /tmp}
  volumes:
  - name: tmp
    emptyDir: {}
```

```sh run
kubectl apply -f hardened.yaml
kubectl wait -n secure --for=condition=Ready pod/hardened --timeout=60s
kubectl exec -n secure hardened -- id
kubectl exec -n secure hardened -- grep CapEff /proc/1/status
kubectl exec -n secure hardened -- sh -c 'touch /tmp/ok; ls /tmp'
```

```output
uid=65534(nobody) gid=65534(nobody)
CapEff:	0000000000000000
ok
```

It runs as `nobody`, with no capabilities, and it can write in `/tmp`.

```sh run fails
kubectl exec -n secure hardened -- ls /var/run/secrets/kubernetes.io/serviceaccount
```

The token is gone because of `automountServiceAccountToken: false`. Set it on every pod that does not call the API.

```task id=podsec-fix
title: Make the refused Deployment run
text: |
  Fix the Deployment `web` in namespace `secure` so that its pod is admitted and becomes ready. Do not weaken the namespace.
test: |
  [ "$(kubectl get deploy web -n secure -o jsonpath='{.status.readyReplicas}')" = "1" ] && [ "$(kubectl get namespace secure -o jsonpath='{.metadata.labels.pod-security\.kubernetes\.io/enforce}')" = "restricted" ]
hint: |
  The error message names four fields. Put them into the pod template, with `kubectl patch` or by writing the Deployment in a file. The container is called `app`.
solution: |
  kubectl patch deploy web -n secure -p '{"spec":{"template":{"spec":{"securityContext":{"runAsNonRoot":true,"seccompProfile":{"type":"RuntimeDefault"}},"containers":[{"name":"app","securityContext":{"allowPrivilegeEscalation":false,"capabilities":{"drop":["ALL"]}}}]}}}}'
  kubectl rollout status deploy/web -n secure --timeout=90s
```

## Read-only root filesystem

With `readOnlyRootFilesystem: true`, an attacker cannot change programs or save tools in the container. Many applications still need to write somewhere: temporary files, a cache, a socket. Give them exactly those places as volumes. An `emptyDir` is an empty folder that lives as long as the pod (see [[storage]]).

```mermaid
flowchart TD
  c["Container"] --> root["/ from the image:<br/>read-only"]
  c --> tmp["/tmp: emptyDir,<br/>writable"]
```

Forget a folder and the app fails with `Read-only file system` in its logs. The fix is another `emptyDir` for that path, not turning the protection off.

`restricted` does **not** require this setting. Add it yourself.

```task id=podsec-readonly
title: Lock the filesystem of `web`
text: |
  Give the container of `web` (namespace `secure`) a read-only root filesystem, with a writable `/tmp` from an `emptyDir`. The pod must be ready.
test: |
  [ "$(kubectl get deploy web -n secure -o jsonpath='{.spec.template.spec.containers[0].securityContext.readOnlyRootFilesystem} {.spec.template.spec.containers[0].volumeMounts[?(@.mountPath=="/tmp")].name} {.status.readyReplicas} {.status.unavailableReplicas}')" = "true tmp 1 " ] && [ -n "$(kubectl get deploy web -n secure -o jsonpath='{.spec.template.spec.volumes[?(@.name=="tmp")].emptyDir}')" ]
hint: |
  Three additions to the pod template: the field on the container, a `volumeMounts` entry, and a `volumes` entry. Name the volume `tmp`.
solution: |
  kubectl patch deploy web -n secure -p '{"spec":{"template":{"spec":{"volumes":[{"name":"tmp","emptyDir":{}}],"containers":[{"name":"app","securityContext":{"readOnlyRootFilesystem":true},"volumeMounts":[{"name":"tmp","mountPath":"/tmp"}]}]}}}}'
  kubectl rollout status deploy/web -n secure --timeout=90s
```

## Rolling it out without breaking things

Turning `enforce: restricted` on a namespace that already runs pods does not stop them. It bites at the next restart, which may be during an incident. So go in steps:

1. Set `warn` and `audit` to `restricted`, keep `enforce` lower.
2. Ask what would fail: `kubectl label --dry-run=server --overwrite namespace NAME pod-security.kubernetes.io/enforce=restricted`.
3. Fix the workloads.
4. Raise `enforce`.

```task id=podsec-stages
title: Prepare a namespace in stages
text: |
  Create a namespace `staging` that **refuses** pods below `baseline` and **warns** about pods below `restricted`. Then run a plain pod named `probe` (image `busybox:1.37`, command `sleep 3600`) in it.
test: |
  [ "$(kubectl get namespace staging -o jsonpath='{.metadata.labels.pod-security\.kubernetes\.io/enforce} {.metadata.labels.pod-security\.kubernetes\.io/warn}')" = "baseline restricted" ] && [ "$(kubectl get pod probe -n staging -o jsonpath='{.status.phase}')" = "Running" ]
hint: |
  `kubectl label namespace` accepts several labels at once.
solution: |
  kubectl create namespace staging
  kubectl label namespace staging pod-security.kubernetes.io/enforce=baseline pod-security.kubernetes.io/warn=restricted
  kubectl run probe -n staging --image=busybox:1.37 -- sleep 3600
  kubectl wait -n staging --for=condition=Ready pod/probe --timeout=60s
```

## Admission control in general

> [!NOTE]
> The rules beyond Pod Security Admission have a chapter of their own: [[policy-as-code]] covers admission policies, Kyverno and Gatekeeper in depth, with a starter set of policies.

Pod Security Admission is one example of **admission control**: checks that run after you are authenticated and authorized, before the object is stored.

```mermaid
flowchart LR
  req["Create request"] --> auth["Who, and allowed?"]
  auth --> mut["Mutating admission:<br/>may change the object"]
  mut --> val["Validating admission:<br/>may refuse it"]
  val --> etcd[("stored")]
```

| Tool | What it is |
|---|---|
| Admission webhooks | your own server that the API server asks to change or refuse objects |
| `ValidatingAdmissionPolicy` | rules written in CEL (a small expression language), checked inside the API server, no server to run |
| Kyverno, OPA Gatekeeper | add-ons with richer policies: required labels, allowed registries, signed images |

A webhook sits in the path of every write it matches. If it is down and set to fail closed, nobody can create anything, so run it with care.

Here is a built-in policy that demands a `team` label on every Deployment in the namespace `labels-demo`.

```yaml file=policy.yaml apply
apiVersion: v1
kind: Namespace
metadata:
  name: labels-demo
---
apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingAdmissionPolicy
metadata:
  name: need-team
spec:
  failurePolicy: Fail
  matchConstraints:
    resourceRules:
    - apiGroups: ["apps"]
      apiVersions: ["v1"]
      operations: ["CREATE", "UPDATE"]
      resources: ["deployments"]
  validations:
  - expression: "has(object.metadata.labels) && 'team' in object.metadata.labels"
    message: every Deployment needs a team label
---
apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingAdmissionPolicyBinding
metadata:
  name: need-team
spec:
  policyName: need-team
  validationActions: [Deny]
  matchResources:
    namespaceSelector:
      matchLabels: {kubernetes.io/metadata.name: labels-demo}
```

The policy holds the rule. The **binding** says where it applies. It takes a few seconds to take effect.

```sh run fails
sleep 10
kubectl create deployment unlabelled --image=bootcamp/app:v1 --replicas=0 -n labels-demo
```

```output
error: failed to create deployment: deployments.apps "unlabelled" is forbidden: ValidatingAdmissionPolicy 'need-team' with binding 'need-team' denied request: every Deployment needs a team label
```

## In production

> [!LOCAL]
> On a real cluster the node does enforce every field. A pod with `runAsNonRoot: true` whose image runs as root stays in `CreateContainerConfigError`. A write to a read-only filesystem fails with `Read-only file system`.

See it on `kind`:

```sh local
kind create cluster --name sec
kubectl run ro --image=busybox:1.37 --overrides='{"spec":{"containers":[{"name":"ro","image":"busybox:1.37","command":["sleep","3600"],"securityContext":{"readOnlyRootFilesystem":true}}]}}'
kubectl wait --for=condition=Ready pod/ro --timeout=60s
kubectl exec ro -- touch /x        # touch: /x: Read-only file system
kubectl run nr --image=busybox:1.37 --overrides='{"spec":{"securityContext":{"runAsNonRoot":true}}}' -- sleep 3600
kubectl get pod nr                 # CreateContainerConfigError
kind delete cluster --name sec
```

Harden the **image** too: a numeric non-root `USER`, a port above 1024 (no special capability needed), and as few tools inside as possible. Combine this chapter with [[network-policy]] and narrow [[rbac]]: each limits a different next step of an attacker.

## Review

```task id=podsec-review-rbac
title: An account that may only look at pods
skill: rbac
kind: review
text: |
  In the namespace `secure`, create a ServiceAccount `inspector` that can list the pods there and cannot read Secrets.
test: |
  kubectl get pods -n secure --as=system:serviceaccount:secure:inspector && ! kubectl get secrets -n secure --as=system:serviceaccount:secure:inspector
hint: |
  A ServiceAccount, a Role and a RoleBinding.
solution: |
  kubectl create serviceaccount inspector -n secure
  kubectl create role inspect-pods -n secure --verb=get,list --resource=pods
  kubectl create rolebinding inspector-pods -n secure --role=inspect-pods --serviceaccount=secure:inspector
```

## What to remember

- By default a container may be root, can write its filesystem and holds an API token.
- Harden with `runAsNonRoot`, `allowPrivilegeEscalation: false`, `capabilities.drop: ["ALL"]`, `seccompProfile: RuntimeDefault` and a read-only root filesystem.
- `privileged`, host namespaces and `hostPath` hand the node to the pod.
- Pod Security Admission applies `privileged`, `baseline` or `restricted` per namespace, in `enforce`, `audit` or `warn` mode.
- A Deployment with no pods: read the ReplicaSet's events.
- Introduce `restricted` with `warn` first.
- Turn off the ServiceAccount token where it is not used.

## Go deeper

- [Pod Security Standards](https://kubernetes.io/docs/concepts/security/pod-security-standards/): the Kubernetes documentation. The exact fields and allowed values of `baseline` and `restricted`. Keep it open when a pod is refused.
- [Restrict a Container's Syscalls with seccomp](https://kubernetes.io/docs/tutorials/security/seccomp/): a Kubernetes tutorial on `kind`: audit the system calls, block them, then write a profile that allows only what is needed.
- [Validating Admission Policy](https://kubernetes.io/docs/reference/access-authn-authz/validating-admission-policy/): the Kubernetes reference. Parameters, match conditions, messages and failure policy for your own CEL rules.
- [Kyverno introduction](https://kyverno.io/docs/introduction/): the Kyverno project. What a policy engine adds beyond the built-in levels.
- [NSA and CISA Kubernetes Hardening Guide](https://www.cisa.gov/news-events/alerts/2022/03/15/updated-kubernetes-hardening-guide): CISA's announcement, with a link to the guide (PDF). It covers pods, network, authentication and logging together. The page is archived and the 2022 text predates newer features.
- [CIS Kubernetes Benchmark](https://www.cisecurity.org/benchmark/kubernetes): the Center for Internet Security. A free PDF for non-commercial use with checks you can audit a cluster against, including a separate edition for Amazon EKS.
- [kube-bench](https://github.com/aquasecurity/kube-bench): an open-source tool from Aqua Security that runs the CIS checks for you.
- [Certified Kubernetes Security Specialist (CKS) course](https://kodekloud.com/courses/certified-kubernetes-security-specialist-cks): KodeKloud (paid), with labs and mock exams. "System Hardening" and "Minimize Microservice Vulnerabilities" continue from here.
