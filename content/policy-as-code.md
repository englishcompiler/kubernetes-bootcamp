---
summary: Write rules that the cluster enforces itself, test them like code, and roll them out without breaking the teams that live under them.
time: 150 min
skills: policy
---

Every team has rules: images come from our registry, every workload has an owner, nobody runs a privileged container. A rule written on a wiki page is a wish. In this chapter you turn rules into objects that the API server enforces, try them on the browser cluster, and then see what the two large policy engines, Kyverno and Gatekeeper, add.

You will also learn the part that matters most in production: how to introduce a rule without stopping everyone's work, and how a badly run policy engine can stop a whole cluster.

> [!NOTE]
> Checked against Kubernetes 1.38, Kyverno v1.20.0 (Helm chart 3.10.0) and Gatekeeper v3.24.0 in December 2026. Both engines have changed their APIs and defaults recently: compare with the documentation of your version.

## Why the cluster has to say no

A rule that depends on people reading it fails in ordinary ways. A new colleague never saw the page. Someone copies an old manifest at two in the morning. A chart from the internet sets `privileged: true` and nobody reads all of its templates.

A **policy** is a rule that a program checks. **Policy as code** means that you treat those rules like any other code:

- They live in Git, so you can see who changed a rule and why.
- A change is reviewed in a pull request.
- They have tests with examples that must pass and examples that must fail.
- They reach the cluster through the same pipeline or GitOps tool as your applications.
- They are rolled out in steps, first watching, then blocking.

Follow the life of one rule. Notice that it is checked twice: early in the pipeline, where a mistake is cheap, and again in the cluster, where nobody can skip it.

```mermaid
flowchart TD
  idea["A rule in words"] --> code["Policy file in Git<br/>with test cases"]
  code --> review["Pull request<br/>and review"]
  review --> ci["CI: run the tests,<br/>check all manifests"]
  ci --> cluster["GitOps applies the policy<br/>to the cluster"]
  cluster --> enforce["API server enforces it<br/>on every write"]
  enforce --> report["Reports and alerts"]
  report -->|"the rule was wrong<br/>or unclear"| idea
```

The pipeline check is a courtesy that gives fast feedback. The cluster check is the guarantee. You need both, because `kubectl`, operators and other pipelines never pass through your CI.

A policy is also not a replacement for RBAC ([[rbac]]). RBAC answers *may this account create a Deployment?* A policy answers *is this particular Deployment acceptable?*

## The path of every write

Each time anyone creates, changes or deletes an object, the request walks through the same stations inside the API server. **Admission** is the group of stations after you are identified and authorised, where the content of the request can be changed or refused.

```mermaid
flowchart TD
  req["Request:<br/>create a Deployment"] --> authn["1 Authentication:<br/>who are you?"]
  authn --> authz["2 Authorization (RBAC):<br/>may you do this?"]
  authz --> mut["3 Mutating admission:<br/>change the object"]
  mut --> schema["4 Schema validation:<br/>are the fields legal?"]
  schema --> val["5 Validating admission:<br/>is it acceptable?"]
  val --> etcd[("6 Stored in etcd")]
```

The order matters. Mutation comes first, so validating rules judge the object as it will really be stored. If a mutating step adds a missing label, the validating rule that demands the label is satisfied.

Admission sees **writes only**: create, update, delete and a few special actions such as `exec`. It does not see reads, and it does not look at objects that are already stored. A new rule says nothing about yesterday's Deployments until somebody changes them. Finding old violations is a separate job, done by a **background scan** or **audit**.

| Tool | Where it sits | How the API server reaches it |
|---|---|---|
| Built-in admission plugins (quota, LimitRange, Pod Security Admission) | stations 3 and 5 | compiled into the API server |
| `MutatingAdmissionPolicy` | 3 | evaluated inside the API server |
| `ValidatingAdmissionPolicy` | 5 | evaluated inside the API server |
| Admission webhooks, including Kyverno and Gatekeeper | 3 and 5 | an HTTPS call to a Service |

The last row is different from the others. A webhook is a network call to software that you run. It can be slow or down, and you must decide what happens then.

## What is built in

Kubernetes already has three policy tools. Use them before you install anything.

**Pod Security Admission** applies three fixed levels (`privileged`, `baseline`, `restricted`) to the pods of a namespace, chosen with a label. It is the right tool for "no privileged pods". You cannot add your own rules to it. See [[pod-security]].

**ValidatingAdmissionPolicy** (stable since Kubernetes 1.30) lets you write your own rules as short expressions that the API server evaluates. No server to run, nothing to call, nothing that can be down.

**MutatingAdmissionPolicy** (stable since Kubernetes 1.36) does the same for changing objects. Clusters older than 1.36 need a webhook or an engine for this.

The expressions are written in **CEL**, the Common Expression Language. It is a small language without loops or side effects: an expression reads the object and returns a value. Because it always finishes quickly, the API server can safely run it inside the request.

## Predict, then do: your first policy

```setup
title: Start with a clean cluster
text: This deletes everything in the browser cluster, so the commands below behave as shown.
reset: true
```

A built-in policy takes two objects. The **policy** says what is allowed. The **binding** says where that rule applies and what happens on a violation. Without a binding, a policy does nothing.

This pair asks every Deployment for a `team` label, but only in namespaces that carry the label `policy=on`. The binding starts with `Warn`.

```yaml file=team-label.yaml apply
apiVersion: v1
kind: Namespace
metadata:
  name: shop
  labels:
    policy: "on"
---
apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingAdmissionPolicy
metadata:
  name: need-team
spec:
  failurePolicy: Fail                  # if the expression itself breaks, refuse
  matchConstraints:                    # which requests this rule can look at
    resourceRules:
    - apiGroups: ["apps"]
      apiVersions: ["v1"]
      operations: ["CREATE", "UPDATE"]
      resources: ["deployments"]
  variables:                           # named helpers, computed when first used
  - name: labels
    expression: "object.metadata.?labels.orValue({})"
  validations:                         # each must be true, or the rule is broken
  - expression: "'team' in variables.labels"
    messageExpression: "'Deployment ' + object.metadata.name + ' needs a team label'"
---
apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingAdmissionPolicyBinding
metadata:
  name: need-team
spec:
  policyName: need-team
  validationActions: [Warn]            # Deny, Warn, Audit
  matchResources:
    namespaceSelector:
      matchLabels:
        policy: "on"
```

Two pieces of CEL appear here:

- `object` is the object in the request. On a delete there is no new object, and you use `oldObject`.
- `object.metadata.?labels.orValue({})` means "the labels, or an empty map if the object has none". Without the `?`, reading a field that does not exist is an **error**, not `false`.

```predict
The binding says `Warn`. You create a Deployment in `shop` without a team label. Is it created?
---
Yes. The API server creates it and sends a warning back with the answer. `kubectl` prints the warning.
```

A new policy takes a few seconds to start working.

```sh run
sleep 8
kubectl -n shop create deployment web --image=bootcamp/app:v1
```

```output
Warning: Validation failed for ValidatingAdmissionPolicy 'need-team' with binding 'need-team': Deployment web needs a team label
deployment.apps/web created
```

That is a rule being introduced politely. Now make it block.

```sh run
kubectl patch validatingadmissionpolicybinding need-team --type=merge -p '{"spec":{"validationActions":["Deny"]}}'
sleep 8
```

```sh run fails
kubectl -n shop create deployment web2 --image=bootcamp/app:v1
```

```output
error: failed to create deployment: deployments.apps "web2" is forbidden: ValidatingAdmissionPolicy 'need-team' with binding 'need-team' denied request: Deployment web2 needs a team label
```

Read a rejection from left to right: the object, the policy, the binding, then your message. The message is the only documentation most people will ever read, so make it say what to do.

```predict
`web` was created while the rule only warned. It still has no team label and it keeps running. What happens if you now try to set an environment variable on it?
---
It is refused. The update is a write, and the object as it would be stored still has no label. The running pods are not touched: admission never removes anything.
```

```sh run fails
kubectl -n shop set env deployment/web MESSAGE=hello
```

```output
error: failed to patch env update to pod template: deployments.apps "web" is forbidden: ValidatingAdmissionPolicy 'need-team' with binding 'need-team' denied request: Deployment web needs a team label
```

> [!TRAP]
> A new `Deny` rule can block an urgent fix to an old workload that was fine yesterday. Before you enforce a rule, find the existing violations and get them fixed.

The fix is to meet the rule in the same write or before it:

```sh run
kubectl -n shop label deployment web team=checkout
kubectl -n shop set env deployment/web MESSAGE=hello
kubectl -n shop rollout status deployment/web --timeout=90s
```

In a namespace without the `policy=on` label, nothing changes:

```sh run
kubectl create deployment anything --image=bootcamp/app:v1 --replicas=0
kubectl delete deployment anything
```

### The parts of a policy

```mermaid
flowchart TD
  b["Binding<br/>where, and what to do"] -->|"policyName"| p["Policy<br/>the rule in CEL"]
  b -->|"matchResources"| ns["Namespaces and objects<br/>it applies to"]
  b -->|"paramRef (optional)"| param["Parameter object<br/>the numbers or lists"]
  p -->|"paramKind"| param
```

| Field of the policy | What it does |
|---|---|
| `matchConstraints` | API groups, versions, operations and resources the rule can see. It must be narrow. |
| `matchConditions` | extra CEL filters. If one is false, the rule is skipped. Good for "except requests from the GitOps controller". |
| `variables` | named expressions, used as `variables.name`. Order matters: one may use those above it. |
| `validations` | the rules: `expression`, and `message` or `messageExpression` |
| `paramKind` | the kind of object that holds parameters |
| `auditAnnotations` | extra values written into the audit log |
| `failurePolicy` | `Fail` (default) or `Ignore`: what happens when evaluating the rule raises an error |

| Field of the binding | What it does |
|---|---|
| `policyName` | which policy this binds |
| `validationActions` | `Deny` refuses. `Warn` returns a warning. `Audit` adds a note to the API audit log. `Deny` and `Warn` cannot be combined. |
| `matchResources` | narrows the scope, usually with `namespaceSelector` |
| `paramRef` | which parameter object, by `name` or `selector`, and `parameterNotFoundAction: Allow` or `Deny` |

One policy can have several bindings. The usual pattern is one rule, bound with `Deny` to production namespaces and with `Warn` to development namespaces.

A `matchConditions` example that leaves the controller manager's own requests alone:

```yaml file=match-condition.yaml local
  matchConditions:
  - name: not-from-the-system
    expression: "!request.userInfo.username.startsWith('system:')"
```

`request` describes who is asking and how. Other variables you can use are `namespaceObject` (the namespace of the object, with its labels), `params`, and `authorizer` (to ask RBAC a question).

> [!TIP]
> Type mistakes are reported in `status.typeChecking` of the policy. Check it after you apply one, and test with an object that should pass as well as one that should fail.

```task id=policy-require-owner
title: Write your own rule: pods need an owner
text: |
  Write a ValidatingAdmissionPolicy and a binding (name both `need-owner`) that **deny** any pod without the label `owner`, only in namespaces labelled `owner-check=on`. Create the namespace `lab1` with that label. Pods in `default` must stay unaffected. Write the YAML in a file with `vi`, then apply it.
test: |
  [ "$(kubectl get namespace lab1 -o jsonpath='{.metadata.labels.owner-check}')" = "on" ] &&
  ! kubectl -n lab1 run probe --image=busybox:1.37 --dry-run=server >/dev/null 2>&1 &&
  kubectl -n lab1 run probe --image=busybox:1.37 --labels=owner=me --dry-run=server >/dev/null 2>&1 &&
  kubectl -n default run probe --image=busybox:1.37 --dry-run=server >/dev/null 2>&1
hint: |
  Start from `team-label.yaml`. Pods are in the API group `""`, resource `pods`. A pod with no labels at all must also be refused. `--dry-run=server` runs admission without creating anything.
solution: |
  printf '%s\n' 'apiVersion: admissionregistration.k8s.io/v1' 'kind: ValidatingAdmissionPolicy' 'metadata: {name: need-owner}' 'spec:' '  matchConstraints:' '    resourceRules:' '    - {apiGroups: [""], apiVersions: ["v1"], operations: ["CREATE","UPDATE"], resources: ["pods"]}' '  validations:' '  - expression: has(object.metadata.labels) && "owner" in object.metadata.labels' '    message: every pod needs an owner label' '---' 'apiVersion: admissionregistration.k8s.io/v1' 'kind: ValidatingAdmissionPolicyBinding' 'metadata: {name: need-owner}' 'spec:' '  policyName: need-owner' '  validationActions: [Deny]' '  matchResources:' '    namespaceSelector:' '      matchLabels: {owner-check: "on"}' > owner.yaml
  kubectl apply -f owner.yaml
  kubectl create namespace lab1
  kubectl label namespace lab1 owner-check=on
```

## Parameters: one rule, different limits

Hard-coding a number in a rule means one policy per team. A **parameter object** holds the numbers, and the rule reads them as `params`. Any kind can be a parameter: a ConfigMap, or your own CustomResourceDefinition ([[operators-crds]]) when you want the API server to check the parameters themselves.

```yaml file=replica-limit.yaml apply
apiVersion: v1
kind: ConfigMap
metadata:
  name: replica-limit
  namespace: shop
data:
  maxReplicas: "3"
---
apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingAdmissionPolicy
metadata:
  name: replica-limit
spec:
  paramKind:
    apiVersion: v1
    kind: ConfigMap
  matchConstraints:
    resourceRules:
    - apiGroups: ["apps"]
      apiVersions: ["v1"]
      operations: ["CREATE", "UPDATE"]
      resources: ["deployments"]
    - apiGroups: ["apps"]
      apiVersions: ["v1"]
      operations: ["UPDATE"]
      resources: ["deployments/scale"]     # kubectl scale and autoscalers write here
  validations:
  - expression: "object.spec.replicas <= int(params.data.maxReplicas)"
    messageExpression: "'at most ' + params.data.maxReplicas + ' replicas here, asked for ' + string(object.spec.replicas)"
---
apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingAdmissionPolicyBinding
metadata:
  name: replica-limit
spec:
  policyName: replica-limit
  validationActions: [Deny]
  paramRef:
    name: replica-limit                    # no namespace: look in the request's namespace
    parameterNotFoundAction: Deny
  matchResources:
    namespaceSelector:
      matchLabels:
        policy: "on"
```

Because `paramRef` names no namespace, each namespace brings its own `replica-limit` ConfigMap.

```predict
The policy is bound to every namespace labelled `policy=on`, and `parameterNotFoundAction` is `Deny`. What happens to a Deployment in such a namespace that has no `replica-limit` ConfigMap?
---
It is refused: a missing parameter counts as a failure. With `Allow`, the rule would simply not apply there.
```

```sh run
sleep 8
kubectl -n shop scale deployment web --replicas=2
```

```sh run fails
kubectl -n shop scale deployment web --replicas=5
```

```output
The deployments "web" is invalid: : ValidatingAdmissionPolicy 'replica-limit' with binding 'replica-limit' denied request: at most 3 replicas here, asked for 5
```

> [!TRAP]
> `kubectl scale` and the HorizontalPodAutoscaler do not update the Deployment. They write to the **subresource** `deployments/scale`. A rule that lists only `deployments` does not see them. Every rule about replicas must list both.

Note the second trap hidden here: whoever may edit the parameter ConfigMap may change the limit. Protect parameter objects with RBAC as carefully as the policy.

```task id=policy-limit
title: Give a new namespace its own limit
text: |
  Create the namespace `sandbox`, put it under the two policies above (label `policy=on`), and allow **one** replica there. Then run a Deployment `demo` there with one replica of `bootcamp/app:v1`. Leave the limit of `shop` as it is.
test: |
  [ "$(kubectl -n sandbox get deployment demo -o jsonpath='{.spec.replicas}')" = "1" ] &&
  [ "$(kubectl -n shop get configmap replica-limit -o jsonpath='{.data.maxReplicas}')" = "3" ] &&
  kubectl -n sandbox scale deployment demo --replicas=1 --dry-run=server >/dev/null 2>&1 &&
  ! kubectl -n sandbox scale deployment demo --replicas=2 --dry-run=server >/dev/null 2>&1
hint: |
  The namespace needs its own ConfigMap named `replica-limit` with the key `maxReplicas`. The Deployment also needs a `team` label.
solution: |
  kubectl create namespace sandbox
  kubectl label namespace sandbox policy=on
  kubectl -n sandbox create configmap replica-limit --from-literal=maxReplicas=1
  sleep 3
  printf '%s\n' 'apiVersion: apps/v1' 'kind: Deployment' 'metadata: {name: demo, namespace: sandbox, labels: {team: checkout}}' 'spec:' '  replicas: 1' '  selector: {matchLabels: {app: demo}}' '  template:' '    metadata: {labels: {app: demo}}' '    spec:' '      containers:' '      - {name: app, image: "bootcamp/app:v1", resources: {limits: {memory: 64Mi}}}' > demo.yaml
  kubectl apply -f demo.yaml
```

## Break it: a Deployment with no pods

A tag such as `latest` can point at a different image tomorrow, so a common rule refuses it. The rule belongs on **pods**, because pods are what runs.

```yaml file=no-latest.yaml apply
apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingAdmissionPolicy
metadata:
  name: no-latest
spec:
  matchConstraints:
    resourceRules:
    - apiGroups: [""]
      apiVersions: ["v1"]
      operations: ["CREATE", "UPDATE"]
      resources: ["pods"]
  variables:
  - name: containers                # init containers run images too
    expression: "object.spec.containers + object.spec.?initContainers.orValue([])"
  validations:
  - expression: >-
      variables.containers.all(c, c.image.contains('@') ||
      (c.image.matches(':[^/]+$') && !c.image.endsWith(':latest')))
    message: give every image a tag other than latest, or a digest
---
apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingAdmissionPolicyBinding
metadata:
  name: no-latest
spec:
  policyName: no-latest
  validationActions: [Deny]
  matchResources:
    namespaceSelector:
      matchLabels:
        policy: "on"
```

`matches(':[^/]+$')` asks for a colon after the last slash. That way the port in `registry.example.com:5000/app` is not mistaken for a tag.

Now somebody deploys nginx without a tag.

```yaml file=cache.yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: cache
  namespace: shop
  labels:
    team: checkout
spec:
  replicas: 1
  selector:
    matchLabels: {app: cache}
  template:
    metadata:
      labels: {app: cache}
    spec:
      containers:
      - name: app
        image: nginx
        resources: {limits: {memory: 64Mi}}
```

```predict
The rule looks at pods. Will `kubectl apply` of this Deployment fail?
---
No. A Deployment is not a pod, so the apply succeeds. The refusal happens later, when the ReplicaSet controller tries to create the pod, and nobody is watching that request.
```

```sh run
sleep 8
kubectl apply -f cache.yaml
sleep 5
kubectl -n shop get deployment cache
```

```output
NAME    READY   UP-TO-DATE   AVAILABLE   AGE
cache   0/1     0            0           5s
```

No pods, no error. Follow the chain to see who was told.

```mermaid
flowchart TD
  you["You: apply Deployment"] -->|"accepted"| d["Deployment cache"]
  d --> rs["ReplicaSet"]
  rs -->|"create pod"| adm{"no-latest"}
  adm -->|"denied"| ev["Event FailedCreate<br/>on the ReplicaSet"]
  ev -.-> rs
```

```sh run
kubectl -n shop get events --field-selector reason=FailedCreate
```

```output
LAST SEEN   TYPE      REASON         OBJECT                     MESSAGE
3s          Warning   FailedCreate   replicaset/cache-5d9b6c7   Error creating: pods "cache-5d9b6c7-x2k8q" is forbidden: ValidatingAdmissionPolicy 'no-latest' with binding 'no-latest' denied request: give every image a tag other than latest, or a digest
```

You will see many such lines, because the controller keeps trying. Your names and ages will differ. `kubectl -n shop describe replicaset` shows the same events. Whenever a Deployment has `0` pods and there is no `Pending` pod, look there: admission or a quota refused the create.

To give the person who applies a faster answer, write a second rule for Deployments that checks `object.spec.template.spec`, or let an engine generate it (Kyverno can).

```task id=policy-fix-latest
title: Get the cache running without weakening the rule
text: |
  `cache` in `shop` has no pod. Fix the workload so that its one replica becomes ready. The policy `no-latest` must stay, still denying.
test: |
  [ "$(kubectl -n shop get deployment cache -o jsonpath='{.status.readyReplicas}')" = "1" ] &&
  kubectl get validatingadmissionpolicybinding no-latest -o jsonpath='{.spec.validationActions}' | grep -q Deny &&
  ! kubectl -n shop run probe --image=nginx --dry-run=server >/dev/null 2>&1
hint: |
  The browser cluster has `nginx:1.31`.
solution: |
  kubectl -n shop set image deployment/cache app=nginx:1.31
  kubectl -n shop rollout status deployment/cache --timeout=90s
```

### Warn before you deny

The next rule in the queue is "every container has a memory limit". Some old workloads do not. You start it in `Warn`.

```task id=policy-warn
title: Introduce a rule without blocking anyone
text: |
  Create a policy and binding named `need-limits` for pods in namespaces labelled `policy=on`. Every container must set `resources.limits.memory`. It must **warn** (and may audit), not deny.
test: |
  ! kubectl get validatingadmissionpolicybinding need-limits -o jsonpath='{.spec.validationActions}' | grep -q Deny &&
  kubectl get validatingadmissionpolicybinding need-limits -o jsonpath='{.spec.validationActions}' | grep -q Warn &&
  kubectl -n shop run probe --image=busybox:1.37 --dry-run=server 2>&1 | grep -q "need-limits"
hint: |
  `has()` checks that a field exists. A container without `resources.limits` must not raise an error: check each level, or use `c.?resources.?limits.?memory.hasValue()`.
solution: |
  printf '%s\n' 'apiVersion: admissionregistration.k8s.io/v1' 'kind: ValidatingAdmissionPolicy' 'metadata: {name: need-limits}' 'spec:' '  matchConstraints:' '    resourceRules:' '    - {apiGroups: [""], apiVersions: ["v1"], operations: ["CREATE","UPDATE"], resources: ["pods"]}' '  validations:' '  - expression: object.spec.containers.all(c, c.?resources.?limits.?memory.hasValue())' '    message: every container needs a memory limit' '---' 'apiVersion: admissionregistration.k8s.io/v1' 'kind: ValidatingAdmissionPolicyBinding' 'metadata: {name: need-limits}' 'spec:' '  policyName: need-limits' '  validationActions: [Warn]' '  matchResources:' '    namespaceSelector:' '      matchLabels: {policy: "on"}' > limits.yaml
  kubectl apply -f limits.yaml
```

## Changing objects: MutatingAdmissionPolicy

Refusing is not the only option. Some rules are easier to satisfy for people if the cluster fills in the value. A `MutatingAdmissionPolicy` changes the object on the way in. It also needs a binding.

```yaml file=default-label.yaml apply
apiVersion: admissionregistration.k8s.io/v1
kind: MutatingAdmissionPolicy
metadata:
  name: default-cost-centre
spec:
  matchConstraints:
    resourceRules:
    - apiGroups: ["apps"]
      apiVersions: ["v1"]
      operations: ["CREATE"]
      resources: ["deployments"]
  matchConditions:                       # only when the label is missing
  - name: no-cost-centre
    expression: "!('cost-centre' in object.metadata.?labels.orValue({}))"
  failurePolicy: Fail
  reinvocationPolicy: Never              # IfNeeded: run again if a later step changes the object
  mutations:
  - patchType: ApplyConfiguration        # merge these fields, like server-side apply
    applyConfiguration:
      expression: >-
        Object{metadata: Object.metadata{labels: {"cost-centre": "unassigned"}}}
---
apiVersion: admissionregistration.k8s.io/v1
kind: MutatingAdmissionPolicyBinding
metadata:
  name: default-cost-centre
spec:
  policyName: default-cost-centre
```

`Object{...}` builds the piece of the object that you want to merge in. The other patch type, `JSONPatch`, gives a list of add, replace and remove operations when a merge is not enough.

```sh run
sleep 8
kubectl create deployment tagged --image=bootcamp/app:v1 --replicas=0
kubectl get deployment tagged --show-labels
kubectl delete deployment tagged
```

```output
NAME     READY   UP-TO-DATE   AVAILABLE   AGE   LABELS
tagged   0/0     0            0           0s    app=tagged,cost-centre=unassigned
```

> [!WARNING]
> Mutation makes the stored object differ from the file in Git. A GitOps tool may then report `OutOfSync` for ever, or undo the change and trigger it again. Mutate only fields that your files do not set, and tell the GitOps tool how to compare (see the last part of this chapter).

## Admission webhooks

When CEL is not enough, for example to verify an image signature or to look something up, the API server can call your own server. That is an **admission webhook**. You register it with a `ValidatingWebhookConfiguration` or a `MutatingWebhookConfiguration`.

```mermaid
sequenceDiagram
  participant u as Client
  participant a as API server
  participant w as Webhook Service
  u->>a: create pod
  a->>w: AdmissionReview with the object (HTTPS)
  Note over a,w: waits at most timeoutSeconds
  w-->>a: allowed, or denied with a message, or a patch
  a-->>u: created, or refused
```

```yaml file=webhook.yaml local
apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingWebhookConfiguration
metadata:
  name: example-check
webhooks:
  - name: check.example.com
    admissionReviewVersions: ["v1"]
    sideEffects: None                  # the server changes nothing else
    failurePolicy: Fail                # Fail or Ignore when it cannot be reached
    timeoutSeconds: 5                  # 1 to 30, default 10
    matchPolicy: Equivalent
    namespaceSelector:                 # never call it for these namespaces
      matchExpressions:
        - key: kubernetes.io/metadata.name
          operator: NotIn
          values: [kube-system, policy-system]
    clientConfig:
      service: {name: check, namespace: policy-system, path: /validate}
      caBundle: <base64 CA certificate>
    rules:
      - apiGroups: [""]
        apiVersions: ["v1"]
        operations: [CREATE, UPDATE]
        resources: [pods]
```

`failurePolicy` is the important choice.

| | `Fail` (closed) | `Ignore` (open) |
|---|---|---|
| Webhook down | matching writes are refused | matching writes pass unchecked |
| Risk | an outage of your cluster | a hole in your policy |
| Good for | security rules you must not miss, run with several replicas | tidiness rules |

### Break it: a webhook with nobody behind it

Register a webhook that points at a Service that does not exist, only for namespaces labelled `hook=broken`.

```yaml file=broken-webhook.yaml apply
apiVersion: v1
kind: Namespace
metadata:
  name: hooked
  labels:
    hook: broken
---
apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingWebhookConfiguration
metadata:
  name: broken
webhooks:
- name: check.example.com
  admissionReviewVersions: ["v1"]
  sideEffects: None
  failurePolicy: Fail
  timeoutSeconds: 3
  namespaceSelector:
    matchLabels: {hook: broken}
  clientConfig:
    service: {name: missing, namespace: default, path: /validate}
  rules:
  - apiGroups: [""]
    apiVersions: ["v1"]
    operations: ["CREATE"]
    resources: ["pods", "configmaps"]
```

```sh run fails
sleep 5
kubectl -n hooked create configmap settings --from-literal=a=b
```

```output
error: failed to create configmap: Internal error occurred: failed calling webhook "check.example.com": failed to call webhook: Post "https://missing.default.svc:443/validate?timeout=3s": service "missing" not found
```

The words **failed calling webhook** tell you that no rule was evaluated: the call itself failed. Compare that with **denied the request**, which means a rule said no.

Now imagine the same configuration with no `namespaceSelector`, matching all pods. Every pod in the cluster is refused, including the replacement pods of the webhook's own server. Nothing can heal.

```mermaid
flowchart TD
  down["Webhook pods are gone<br/>(node loss, bad upgrade)"] --> create["Controller creates<br/>a replacement pod"]
  create --> ask["API server calls<br/>the webhook"]
  ask -->|"nobody answers,<br/>failurePolicy Fail"| refused["Pod refused"]
  refused --> down
```

The way out is to remove or relax the configuration. The API server never sends webhook configurations to webhooks, so this always works:

```sh run
kubectl get validatingwebhookconfigurations
kubectl patch validatingwebhookconfiguration broken --type=json -p '[{"op":"replace","path":"/webhooks/0/failurePolicy","value":"Ignore"}]'
kubectl -n hooked create configmap settings --from-literal=a=b
kubectl delete validatingwebhookconfiguration broken
```

> [!NOTE]
> Some engines rewrite their own webhook configurations. During an outage, delete the configuration or scale the engine back up; a manual patch may be reverted when the controller returns.

Protect a real webhook like this:

| Protection | Why |
|---|---|
| 2 or 3 replicas on different nodes, with a PodDisruptionBudget | one node loss must not stop all writes |
| exclude `kube-system` and the engine's own namespace | the cluster and the engine can repair themselves |
| narrow `rules`, plus `matchConditions` and selectors | fewer calls, smaller blast radius. Never match `*` without a reason |
| short `timeoutSeconds` | every matching write waits this long when the webhook hangs |
| `priorityClassName` for the engine pods | they are not evicted first ([[scheduling]]) |
| alerts on webhook errors and latency | `apiserver_admission_webhook_rejection_count` and `apiserver_admission_webhook_admission_duration_seconds` |
| a written break-glass step, tried once | who may delete the configuration, and with which command |

On managed clusters check one more thing: the control plane must be able to reach the webhook Service. A firewall rule that blocks that port looks exactly like a webhook that is down.

## Kyverno

**Kyverno** is a policy engine made for Kubernetes. Policies are Kubernetes objects, and expressions are CEL. It does what the built-in policies cannot: create other objects, change existing ones, delete on a schedule, verify image signatures, scan what already exists and report results.

It runs as four controllers.

```mermaid
flowchart TD
  api["API server"] -->|"webhooks"| adm["Admission controller<br/>validate, mutate,<br/>verify images"]
  adm --> bg["Background controller<br/>generate, mutate existing"]
  rep["Reports controller<br/>scans existing objects"] --> pr[("Policy reports")]
  adm --> pr
  cl["Cleanup controller<br/>deletes on a schedule"]
  bg --> api
  cl --> api
```

### The policy kinds

There are two generations. The current one is a set of kinds in the group `policies.kyverno.io/v1`, one kind per job, written in CEL and shaped like the built-in policies.

| Kind | Job | Older equivalent |
|---|---|---|
| `ValidatingPolicy` | allow, warn or refuse | `validate` rules |
| `MutatingPolicy` | change new or existing objects | `mutate` rules |
| `GeneratingPolicy` | create or copy objects when something happens | `generate` rules |
| `ImageValidatingPolicy` | verify signatures and attestations | `verifyImages` rules |
| `DeletingPolicy` | delete matching objects on a cron schedule | `CleanupPolicy` |
| `PolicyException` | exempt chosen resources | `PolicyException` in `kyverno.io` |

Each policy kind has a `Namespaced...` variant that works only in its own namespace, so a team can own rules without cluster-wide rights.

The older generation is `ClusterPolicy` and `Policy` (`kyverno.io/v1`), with a list of rules of type `validate`, `mutate`, `generate` and `verifyImages`. You will meet them in many clusters and blog posts. They were deprecated in 1.19, and the migration guide names 1.20 as the release that removes them. Check whether your version still serves them, write new policies in the new kinds, and follow the [migration guide](https://kyverno.io/docs/guides/migration-to-cel/) before you upgrade.

### Install it

The files of this part are in `lab/policy/` in the course repository.

```yaml file=kyverno-values.yaml local
admissionController:
  replicas: 3              # this one answers the API server
backgroundController:
  replicas: 2
reportsController:
  replicas: 2
cleanupController:
  replicas: 2
features:
  policyExceptions:
    enabled: true
    namespace: policy-exceptions    # only exceptions written here count
```

```sh local
kind create cluster --name policy
helm repo add kyverno https://kyverno.github.io/kyverno/
helm repo update
helm install kyverno kyverno/kyverno --version 3.10.0 -n kyverno --create-namespace -f kyverno-values.yaml --wait
kubectl get pods -n kyverno
kubectl get crd | grep policies.kyverno.io
```

Kyverno configures its webhooks to fail closed by default. The chart excludes `kube-system` and Kyverno's own namespace. Read the values of your version before you change that.

### A starter library

Every rule here is a `ValidatingPolicy` with the shape you already know. The new field is `autogen`: a rule written for pods is also applied to the objects that create pods, so the person who applies a Deployment gets the answer at once.

**Required labels.** Start in `Audit`: the object is admitted and the failure appears in a report.

```yaml file=require-team-label.yaml local
apiVersion: policies.kyverno.io/v1
kind: ValidatingPolicy
metadata:
  name: require-team-label
spec:
  validationActions: [Audit]           # Deny, Warn, Audit
  matchConstraints:
    resourceRules:
      - apiGroups: [apps]
        apiVersions: [v1]
        operations: [CREATE, UPDATE]
        resources: [deployments, statefulsets, daemonsets]
  validations:
    - expression: "'team' in object.metadata.?labels.orValue({})"
      messageExpression: "object.kind + ' ' + object.metadata.name + ' needs a team label'"
```

**Requests and limits.** Requests drive scheduling and cost, and a memory limit protects the node ([[resources]]).

```yaml file=require-requests-limits.yaml local
apiVersion: policies.kyverno.io/v1
kind: ValidatingPolicy
metadata:
  name: require-requests-limits
spec:
  validationActions: [Audit]
  matchConstraints:
    resourceRules:
      - apiGroups: [""]
        apiVersions: [v1]
        operations: [CREATE, UPDATE]
        resources: [pods]
  autogen:
    podControllers:
      controllers: [deployments, statefulsets, daemonsets, jobs, cronjobs]
  validations:
    - expression: >-
        object.spec.containers.all(c,
          has(c.resources) && has(c.resources.requests) && has(c.resources.limits) &&
          'cpu' in c.resources.requests && 'memory' in c.resources.requests &&
          'memory' in c.resources.limits)
      message: every container needs CPU and memory requests and a memory limit
```

**No `latest`, only allowed registries.** The second rule closes the door on images from anywhere.

```yaml file=allowed-registries.yaml local
apiVersion: policies.kyverno.io/v1
kind: ValidatingPolicy
metadata:
  name: allowed-registries
spec:
  validationActions: [Deny]
  matchConstraints:
    resourceRules:
      - apiGroups: [""]
        apiVersions: [v1]
        operations: [CREATE, UPDATE]
        resources: [pods]
  autogen:
    podControllers:
      controllers: [deployments, statefulsets, daemonsets, jobs, cronjobs]
  variables:
    - name: containers
      expression: >-
        object.spec.containers + object.spec.?initContainers.orValue([])
    - name: allowed
      expression: "['registry.example.com/', 'ghcr.io/example-org/']"
  validations:
    - expression: >-
        variables.containers.all(c,
          variables.allowed.exists(prefix, c.image.startsWith(prefix)))
      message: images must come from registry.example.com or ghcr.io/example-org
```

The `no-latest` rule has the same expression as the built-in one above (file `disallow-latest.yaml`). Keep the trailing slash in every prefix: without it, `registry.example.com.attacker.test/app` would pass.

**No privileged pods.** Pod Security Admission at `baseline` does this already. Write it as a policy when you need exceptions per workload, or reports.

```yaml file=disallow-privileged.yaml local
apiVersion: policies.kyverno.io/v1
kind: ValidatingPolicy
metadata:
  name: disallow-privileged
spec:
  validationActions: [Deny]
  matchConstraints:
    resourceRules:
      - apiGroups: [""]
        apiVersions: [v1]
        operations: [CREATE, UPDATE]
        resources: [pods]
  autogen:
    podControllers:
      controllers: [deployments, statefulsets, daemonsets, jobs, cronjobs]
  variables:
    - name: containers
      expression: >-
        object.spec.containers + object.spec.?initContainers.orValue([])
  validations:
    - expression: >-
        variables.containers.all(c,
          c.?securityContext.?privileged.orValue(false) == false)
      message: privileged containers are not allowed
```

**Probes required** for long-running workloads ([[probes-and-lifecycle]]). Jobs do not need them, so this rule names only Deployments and StatefulSets.

```yaml file=require-probes.yaml local
apiVersion: policies.kyverno.io/v1
kind: ValidatingPolicy
metadata:
  name: require-probes
spec:
  validationActions: [Audit]
  matchConstraints:
    resourceRules:
      - apiGroups: [apps]
        apiVersions: [v1]
        operations: [CREATE, UPDATE]
        resources: [deployments, statefulsets]
  validations:
    - expression: >-
        object.spec.template.spec.containers.all(c,
          has(c.readinessProbe) && has(c.livenessProbe))
      message: every container needs a readiness probe and a liveness probe
```

**Replica limit** from a namespace label, with a default of 10:

```yaml file=replica-limit-kyverno.yaml local
apiVersion: policies.kyverno.io/v1
kind: ValidatingPolicy
metadata:
  name: replica-limit
spec:
  validationActions: [Deny]
  matchConstraints:
    resourceRules:
      - apiGroups: [apps]
        apiVersions: [v1]
        operations: [CREATE, UPDATE]
        resources: [deployments]
  variables:
    - name: max
      expression: >-
        int(namespaceObject.metadata.?labels['example.com/max-replicas'].orValue('10'))
  validations:
    - expression: "object.spec.replicas <= variables.max"
      messageExpression: "'at most ' + string(variables.max) + ' replicas in this namespace'"
```

As written it does not see `kubectl scale`. Add the `deployments/scale` subresource, as you did earlier, if an autoscaler must obey it too.

A `MutatingPolicy` looks like the built-in mutating policy, without a binding:

```yaml file=add-default-labels.yaml local
apiVersion: policies.kyverno.io/v1
kind: MutatingPolicy
metadata:
  name: add-managed-by
spec:
  matchConstraints:
    resourceRules:
      - apiGroups: [apps]
        apiVersions: [v1]
        operations: [CREATE]
        resources: [deployments]
  matchConditions:
    - name: label-is-missing
      expression: "!('example.com/cost-centre' in object.metadata.?labels.orValue({}))"
  mutations:
    - patchType: ApplyConfiguration
      applyConfiguration:
        expression: >-
          Object{metadata: Object.metadata{labels: {"example.com/cost-centre": "unassigned"}}}
```

### Generate defaults for each new namespace

A new namespace should not start wide open. This policy gives every namespace with a `team` label a network policy that denies all traffic ([[network-policy]]) and a quota.

```yaml file=namespace-defaults.yaml local
apiVersion: policies.kyverno.io/v1
kind: GeneratingPolicy
metadata:
  name: namespace-defaults
spec:
  evaluation:
    synchronize:
      enabled: true          # put the objects back if someone edits or deletes them
    generateExisting:
      enabled: false         # true would also change namespaces that already exist
  matchConstraints:
    resourceRules:
      - apiGroups: [""]
        apiVersions: [v1]
        operations: [CREATE]
        resources: [namespaces]
  matchConditions:
    - name: only-team-namespaces
      expression: "'team' in object.metadata.?labels.orValue({})"
  variables:
    - name: ns
      expression: object.metadata.name
  generate:
    - template:
        interpolate: cel       # (( ... )) is replaced by the CEL value
        value: |
          apiVersion: networking.k8s.io/v1
          kind: NetworkPolicy
          metadata:
            name: default-deny
            namespace: (( variables.ns ))
          spec:
            podSelector: {}
            policyTypes: [Ingress, Egress]
          ---
          apiVersion: v1
          kind: ResourceQuota
          metadata:
            name: team-quota
            namespace: (( variables.ns ))
          spec:
            hard:
              requests.cpu: "4"
              requests.memory: 8Gi
              limits.memory: 8Gi
              pods: "40"
```

The YAML `template` form is newer than the CEL `generator.Apply()` form; check its status in your version. Denying egress also blocks DNS, so teams need an allow rule for it.

The background controller creates these objects with its own account, so it needs the right to do so. You grant it with a ClusterRole that carries an aggregation label:

```yaml file=generate-rbac.yaml local
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata:
  name: kyverno-generate-namespace-defaults
  labels:
    rbac.kyverno.io/aggregate-to-background-controller: "true"
    rbac.kyverno.io/aggregate-to-admission-controller: "true"
rules:
  - apiGroups: [networking.k8s.io]
    resources: [networkpolicies]
    verbs: [get, list, watch, create, update, patch, delete]
  - apiGroups: [""]
    resources: [resourcequotas]
    verbs: [get, list, watch, create, update, patch, delete]
```

A `DeletingPolicy` is the opposite: it takes a `schedule` in cron form and `conditions` in CEL, and removes what matches, for example finished Jobs older than a day.

### Verify image signatures

In [[secrets-supply-chain]] you signed images with cosign. A signature protects nothing until admission checks it.

```mermaid
sequenceDiagram
  participant a as API server
  participant k as Kyverno
  participant r as Registry
  a->>k: pod with image shop/api:1.4.0
  k->>r: resolve the tag to a digest, fetch signature
  r-->>k: digest and signature
  Note over k: signed by the release workflow?
  k-->>a: allow, image rewritten to @sha256:...
```

```yaml file=verify-images.yaml local
apiVersion: policies.kyverno.io/v1
kind: ImageValidatingPolicy
metadata:
  name: verify-signatures
spec:
  validationActions: [Deny]
  webhookConfiguration:
    timeoutSeconds: 15                 # a registry call takes longer than a field check
  matchConstraints:
    resourceRules:
      - apiGroups: [""]
        apiVersions: [v1]
        operations: [CREATE, UPDATE]
        resources: [pods]
  matchImageReferences:
    - glob: "registry.example.com/shop/*"
  validationConfigurations:
    mutateDigest: true                 # replace the tag with the verified digest
    required: true
    verifyDigest: true
  attestors:                           # whose signature counts
    - name: release
      cosign:
        keyless:
          identities:
            - subject: https://github.com/example-org/shop/.github/workflows/release.yml@refs/heads/main
              issuer: https://token.actions.githubusercontent.com
  validations:
    - expression: >-
        images.containers.map(image, verifyImageSignatures(image, [attestors.release])).all(n, n > 0)
      message: the image is not signed by the release workflow of the shop
```

Name the exact signer. A pattern that accepts any workflow accepts a signature from anyone who can create a repository. This check depends on your registry being reachable: when it is down, new pods of these images are refused. That is a real availability trade-off.

### Audit, background scans and reports

With `Audit`, or for objects that existed before the policy, results go into **policy reports**: `PolicyReport` objects in each namespace and `ClusterPolicyReport` for cluster-scoped objects. The reports controller scans existing objects periodically (every hour by default). A scan never deletes or blocks anything.

```sh local
kubectl get policyreport -A
kubectl get policyreport -n shop -o wide
kubectl describe policyreport -n shop
```

A result is `pass`, `fail`, `warn`, `error` or `skip` (an exception applied). Reports describe the state **now**, not history: delete the object and its report goes too. For requests that were refused, look at events and metrics. The separate project Policy Reporter shows reports in a web page and can send them to chat.

Rules that depend on who is asking (`request.userInfo`) cannot be checked by a scan. Turn the scan off for them with `spec.evaluation.background.enabled: false`.

### Exceptions

Sooner or later a workload has a good reason to break a rule. Do not edit the rule. Write a `PolicyException`.

```yaml file=policy-exception.yaml local
apiVersion: policies.kyverno.io/v1
kind: PolicyException
metadata:
  name: legacy-importer-latest-tag
  namespace: policy-exceptions
  labels:
    cleanup.kyverno.io/ttl: "2027-03-31"      # Kyverno deletes the exception then
  annotations:
    example.com/owner: team-data
    example.com/reason: the vendor publishes only a latest tag
spec:
  policyRefs:
    - name: disallow-latest
      kind: ValidatingPolicy
  matchConditions:
    - name: only-the-importer
      expression: >-
        object.metadata.namespace == 'data' &&
        object.metadata.name.startsWith('legacy-importer')
```

The end date uses Kyverno's time-to-live label. The cleanup controller needs permission to delete exceptions for it (the lab file includes that ClusterRole). Exceptions are off until you enable them, and `namespace` says where they may be written: allow only the platform team to create objects there.

### The command line in CI

The `kyverno` command line tool runs policies against files, with no cluster.

```yaml file=kyverno-test.yaml local
apiVersion: cli.kyverno.io/v1alpha1
kind: Test
metadata:
  name: starter-library
policies:
  - ../kyverno/require-team-label.yaml
resources:
  - resources.yaml            # one Deployment with the label, one without
results:
  - isValidatingPolicy: true
    policy: require-team-label
    kind: Deployment
    resources: [good]
    result: pass
  - isValidatingPolicy: true
    policy: require-team-label
    kind: Deployment
    resources: [bad]
    result: fail
```

```sh local
brew install kyverno                                   # or download a release binary
kyverno test tests/                                    # do the policies behave as written down?
kyverno apply kyverno/ --resource rendered/            # do our manifests follow them?
```

`kyverno test` tests the **policy**. `kyverno apply` tests your **manifests**. Run both.

```task id=policy-local-kyverno
title: Watch Kyverno audit, then enforce
manual: true
text: |
  On your machine, on a `kind` cluster: create a Deployment without a team label. Install Kyverno, apply `require-team-label.yaml`, and find the failure with `kubectl get policyreport -A` (the first scan can take a moment). Change `Audit` to `Deny` and try to create a second such Deployment. Then delete the cluster.
```

## Gatekeeper

**OPA** (Open Policy Agent) is a general policy engine with its own language, **Rego**. **Gatekeeper** is the Kubernetes front end for it. Its idea is to split a rule into two objects:

- A **ConstraintTemplate** holds the code and declares which parameters it takes. Applying it creates a new CustomResourceDefinition.
- A **Constraint** is an object of that new kind. It says where the rule applies and with which parameters.

```mermaid
flowchart TD
  t["ConstraintTemplate<br/>k8srequiredlabels<br/>code and parameter schema"] -->|"Gatekeeper creates"| crd["CRD<br/>K8sRequiredLabels"]
  crd --> c1["Constraint<br/>deployments need team"]
  crd --> c2["Constraint<br/>namespaces need owner"]
  c1 --> w["Webhook and audit"]
  c2 --> w
```

A platform team writes templates once. Others only write constraints, which are short and hard to get wrong.

```sh local
helm repo add gatekeeper https://open-policy-agent.github.io/gatekeeper/charts
helm install gatekeeper gatekeeper/gatekeeper --version 3.24.0 -n gatekeeper-system --create-namespace --wait
kubectl get pods -n gatekeeper-system      # controller-manager (webhook) and audit
```

### A template in Rego

```yaml file=template-required-labels.yaml local
apiVersion: templates.gatekeeper.sh/v1
kind: ConstraintTemplate
metadata:
  name: k8srequiredlabels              # the kind name, in lower case
spec:
  crd:
    spec:
      names:
        kind: K8sRequiredLabels
      validation:
        openAPIV3Schema:               # schema of spec.parameters
          type: object
          properties:
            labels:
              type: array
              items: {type: string}
  targets:
    - target: admission.k8s.gatekeeper.sh
      code:
        - engine: Rego
          source:
            version: "v1"
            rego: |
              package k8srequiredlabels

              violation contains {"msg": msg} if {
                provided := {label | input.review.object.metadata.labels[label]}
                required := {label | label := input.parameters.labels[_]}
                missing := required - provided
                count(missing) > 0
                msg := sprintf("missing labels: %v", [missing])
              }
```

Read Rego as "there is a violation **if** all these lines are true". `input.review.object` is the object, and `input.parameters` comes from the constraint. Note the direction: built-in policies state what must be true, Gatekeeper states what is wrong.

Older templates use a `rego:` field directly under the target, in the older Rego syntax.

```yaml file=constraint-team-label.yaml local
apiVersion: constraints.gatekeeper.sh/v1beta1
kind: K8sRequiredLabels
metadata:
  name: deployments-need-team
spec:
  enforcementAction: dryrun            # deny (default), warn, dryrun
  match:
    kinds:
      - apiGroups: [apps]
        kinds: [Deployment]
    excludedNamespaces: [kube-system, gatekeeper-system]
  parameters:
    labels: [team]
```

`match` can also use `namespaces`, `namespaceSelector`, `labelSelector`, `scope` and `name`.

### A template in CEL

The same template can carry CEL instead, with the engine `K8sNativeValidation`. Gatekeeper then can generate a built-in `ValidatingAdmissionPolicy` and binding from it, so the API server enforces the rule without a webhook call.

```yaml file=template-replica-limit-cel.yaml local
apiVersion: templates.gatekeeper.sh/v1
kind: ConstraintTemplate
metadata:
  name: k8smaxreplicas
spec:
  crd:
    spec:
      names:
        kind: K8sMaxReplicas
      validation:
        openAPIV3Schema:
          type: object
          properties:
            max: {type: integer}
  targets:
    - target: admission.k8s.gatekeeper.sh
      code:
        - engine: K8sNativeValidation
          source:
            validations:
              - expression: "object.spec.replicas <= variables.params.max"
                messageExpression: "'at most ' + string(variables.params.max) + ' replicas'"
```

Keep Rego for rules CEL cannot express, such as "no two Ingresses may use the same host", which needs a copy of other objects synced into Gatekeeper (`data.inventory`).

### Audit, mutation and the library

The **audit** process re-checks existing objects (every 60 seconds by default) and writes violations into the constraint's status. It keeps only a limited number per constraint (20 by default), and the total count is separate.

```sh local
kubectl get constraints
kubectl describe k8srequiredlabels deployments-need-team     # status.violations
```

**Failing open.** Gatekeeper's validating webhook uses `failurePolicy: Ignore` by default: if it is down, objects pass, and the audit catches them later. Change it to `Fail` only with several replicas and excluded namespaces. Kyverno's default is the opposite. Know which one you run.

**Mutation** uses separate objects (`Assign`, `AssignMetadata`, `ModifySet`, `AssignImage`):

```yaml file=mutation-pull-policy.yaml local
apiVersion: mutations.gatekeeper.sh/v1
kind: Assign
metadata:
  name: always-pull
spec:
  applyTo:
    - groups: [""]
      versions: [v1]
      kinds: [Pod]
  match:
    scope: Namespaced
    namespaces: [shop]
  location: "spec.containers[name: *].imagePullPolicy"
  parameters:
    assign:
      value: Always
```

The [Gatekeeper policy library](https://open-policy-agent.github.io/gatekeeper-library/website/) has ready templates for required labels and probes, allowed repositories, disallowed tags, container limits, replica limits and the Pod Security rules. Read a template before you use it, and pin the version you copied.

### gator

`gator` is Gatekeeper's offline tool. `gator test` checks manifests against templates and constraints. `gator verify` runs test suites.

```yaml file=suite.yaml local
kind: Suite
apiVersion: test.gatekeeper.sh/v1alpha1
metadata:
  name: required-labels
tests:
  - name: deployments-need-team
    template: template-required-labels.yaml
    constraint: constraint-team-label.yaml
    cases:
      - name: with-team-label
        object: samples/allowed.yaml
        assertions:
          - violations: no
      - name: without-team-label
        object: samples/disallowed.yaml
        assertions:
          - violations: yes
            message: team
```

```sh local
brew install gator
gator verify gatekeeper/suite.yaml
gator test -f gatekeeper/template-required-labels.yaml -f gatekeeper/constraint-team-label.yaml -f rendered/
```

`gator test` returns a failing exit status for `deny` violations. A constraint in `dryrun` or `warn` reports without failing the job.

## Which one should you use?

| | Built-in policies | Kyverno | Gatekeeper |
|---|---|---|---|
| Runs where | inside the API server | controllers and webhooks | controllers and webhooks |
| Language | CEL | CEL (older kinds: YAML patterns) | Rego or CEL |
| Refuse or warn | yes | yes | yes |
| Mutate | yes (1.36 and later) | yes, also existing objects | yes |
| Generate objects | no | yes | no |
| Verify image signatures | no | yes | only through an external data provider you run |
| Scan existing objects | no | yes, policy reports | yes, audit in constraint status |
| Exceptions as objects | no (use the binding scope or `matchConditions`) | yes | by scope in `match` |
| Offline testing | server dry run on a test cluster | `kyverno test` | `gator verify` |
| Also used outside Kubernetes | no | JSON payloads | OPA is widely used elsewhere |
| Cost of running it | none | four controllers to size, upgrade and watch | two controllers to size, upgrade and watch |

```mermaid
flowchart TD
  a{"Is it a fixed pod security rule?"} -->|yes| psa["Pod Security Admission"]
  a -->|no| b{"Can the object alone<br/>(plus parameters) answer it?"}
  b -->|yes| c{"Do you need reports on<br/>old objects or exceptions?"}
  c -->|no| vap["Built-in policy"]
  c -->|yes| engine["A policy engine"]
  b -->|"no: registry, other<br/>objects, generate"| engine
  engine --> d{"Team already knows<br/>OPA and Rego?"}
  d -->|yes| gk["Gatekeeper"]
  d -->|no| ky["Kyverno"]
```

Start with the built-in tools. Add one engine when you have a rule they cannot express, and only one: two engines make every rejection a puzzle.

## Rolling a policy out safely

```mermaid
flowchart TD
  t["1 Write the rule and its tests"] --> au["2 Audit: nothing is blocked,<br/>count the violations"]
  au --> fix["3 Fix workloads with their owners,<br/>grant dated exceptions"]
  fix --> wa["4 Warn: authors see<br/>the message at apply time"]
  wa --> de["5 Deny in one namespace,<br/>then in more"]
  de --> mo["6 Watch rejections<br/>and reports"]
```

- **Count before you block.** Zero failures in the reports for a week is a good sign. It proves nothing about workloads that run monthly, so also check CronJobs.
- **Tell people.** A date, the rule, why, and how to fix it. Put a link in the message.
- **Exempt the plumbing deliberately.** System namespaces and add-ons often need privileges. Exempt them by name, not with a wildcard.
- **Every exception has an owner, a reason and an end date.** Without an end date, exceptions become the real policy.
- **Keep a way back.** Returning a binding from `Deny` to `Warn` is one line in Git.

### Checks before the cluster

| Check | Tool | Catches |
|---|---|---|
| Is it valid Kubernetes? | `kubeconform` | misspelt fields, wrong types |
| Do the policies work? | `kyverno test`, `gator verify` | a rule that lets the bad example through |
| Do the manifests follow them? | `kyverno apply`, `gator test`, `conftest` | violations before merge |
| Would this cluster accept it? | `kubectl apply --dry-run=server` | admission, quotas, webhooks of the real cluster |

**Conftest** runs Rego rules against any structured file, which helps when you also want to check Dockerfiles or Terraform plans.

```rego
package main

deny contains msg if {
	input.kind == "Deployment"
	not input.metadata.labels.team
	msg := sprintf("Deployment %v needs a team label", [input.metadata.name])
}
```

```sh local
helm template shop ./chart -f env/prod.yaml > rendered/shop.yaml      # check what will be applied
kubeconform -strict -ignore-missing-schemas -summary rendered/
conftest test --policy conftest/policy rendered/
kubectl apply --dry-run=server -f rendered/
```

Check the **rendered** YAML, not the chart or the Kustomize folder ([[helm]], [[kustomize]]). `--dry-run=server` needs credentials and write permissions on the cluster, so run it from a job you trust. `lab/policy/ci.sh` puts the offline checks in one script.

### Reports and alerts

Alert on the things that mean something is wrong now:

| Signal | Source |
|---|---|
| the engine's pods are not ready | ordinary workload alerts |
| webhook calls fail or slow down | API server webhook metrics above |
| sudden rise in refusals | `apiserver_validating_admission_policy_check_total`, the engine's own metrics |
| new failures in reports | Policy Reporter, or a scheduled query |
| `FailedCreate` events | event export ([[observability]]) |

## Policies and GitOps

With [[argo-cd|Argo CD]] or Flux the person who wrote the manifest is not the one who applies it. So the rejection appears in the tool, not in their terminal.

```mermaid
flowchart TD
  pr["Merge to Git"] --> sync["GitOps controller applies"]
  sync --> adm{"Admission"}
  adm -->|"object refused"| failed["Sync failed:<br/>the message of the policy,<br/>app stays OutOfSync"]
  adm -->|"object accepted,<br/>pods refused"| degraded["Synced, but Progressing<br/>then Degraded"]
  adm -->|"accepted"| ok["Synced and Healthy"]
```

- **A refused object**: the sync operation is marked failed, and the resource shows the API server's message with the policy name. Argo CD may retry according to its retry settings, but the same manifest fails the same way. Fix Git.
- **Refused pods**: the Deployment itself syncs. The app stays `Progressing` and then `Degraded`, and the reason is only in the ReplicaSet's events. Rules on Deployments (autogen) turn this case into the first, clearer one.
- **Mutated objects**: if a policy adds fields, comparison may report a difference. Argo CD can compare with a server-side diff (the annotation `argocd.argoproj.io/compare-options: ServerSideDiff=true,IncludeMutationWebhook=true`), or ignore chosen fields with `ignoreDifferences`.
- **Generated objects** are not in Git. Do not let pruning remove them, and do not manage the same object from both sides.
- **Order**: the engine first, then templates and policies, then applications. With sync waves or separate applications, so that a new cluster does not reject its own add-ons ([[platform-addons]]).

Also send your policies through GitOps. A rule that someone edited by hand is a rule nobody reviewed.

## What goes wrong

| Symptom | Cause | How to confirm | Fix |
|---|---|---|---|
| All writes to some kind fail with `failed calling webhook` | the engine is down or unreachable, `failurePolicy: Fail` | `kubectl get pods -n kyverno` (or `gatekeeper-system`); `kubectl get validatingwebhookconfigurations` | restore the pods; if they cannot start, delete or relax the configuration; then add replicas and exclusions |
| Writes are slow, sometimes time out | overloaded or starved webhook | webhook duration metric; CPU and memory of the engine | more replicas and resources, narrower rules |
| Deployment has 0 pods, apply succeeded | a pod rule refused the create | `kubectl describe replicaset` | fix the pod template; add the rule for Deployments too |
| A new policy does nothing | no binding, wrong scope, or wrong resource list | read the binding's selector and the namespace labels; test with `--dry-run=server` | add the binding or label; wait a few seconds after applying |
| `failed expression` or `no such key` errors | the rule reads a field that is missing | the message names the expression | use `has()`, `in` or `?.orValue()` |
| Scaling ignores the replica rule | `deployments/scale` is not matched | `kubectl scale` succeeds | add the subresource |
| Old violations remain after enforcing | admission only sees writes | reports or audit | fix them, then they stay fixed |
| An urgent fix to an old workload is refused | enforced before old objects were fixed | the message | a short dated exception or back to `Warn`, then fix |
| Sync loops or permanent `OutOfSync` | a mutating policy and Git disagree | the diff in the GitOps tool | server-side diff, ignore the field, or set it in Git |
| Image check refuses everything | registry unreachable, wrong signer identity, missing credentials | engine logs; `cosign verify` by hand | correct the identity and credentials; decide what a registry outage should do |
| Upgrade of the engine removes rules | old policy kinds removed, CRDs not upgraded | release notes; `kubectl get crd` | migrate first, upgrade in a test cluster |

## Review

```task id=policy-review-secret
title: Give a pod its secret the careful way
skill: supply-chain
kind: review
text: |
  In a new namespace `payments`, create a Secret `db` with the key `password`. Run a pod `charger` from `bootcamp/app:v1` that reads the Secret as **files** under `/etc/db` (not as environment variables) and has **no** ServiceAccount token mounted. Get it Ready.
test: |
  [ "$(kubectl -n payments get pod charger -o jsonpath='{.status.containerStatuses[0].ready}')" = "true" ] &&
  [ "$(kubectl -n payments get pod charger -o jsonpath='{.spec.automountServiceAccountToken}')" = "false" ] &&
  [ "$(kubectl -n payments get pod charger -o jsonpath='{.spec.volumes[?(@.secret.secretName=="db")].secret.secretName}')" = "db" ] &&
  [ -z "$(kubectl -n payments get pod charger -o jsonpath='{.spec.containers[0].env}{.spec.containers[0].envFrom}')" ] &&
  kubectl -n payments exec charger -- cat /etc/db/password >/dev/null 2>&1
hint: |
  A `secret` volume with a `volumeMounts` entry, and `automountServiceAccountToken: false` in the pod spec.
solution: |
  kubectl create namespace payments
  kubectl -n payments create secret generic db --from-literal=password=example-only
  printf '%s\n' 'apiVersion: v1' 'kind: Pod' 'metadata: {name: charger, namespace: payments}' 'spec:' '  automountServiceAccountToken: false' '  containers:' '  - name: app' '    image: bootcamp/app:v1' '    resources: {limits: {memory: 64Mi}}' '    volumeMounts: [{name: db, mountPath: /etc/db, readOnly: true}]' '  volumes:' '  - {name: db, secret: {secretName: db}}' > charger.yaml
  kubectl apply -f charger.yaml
  kubectl -n payments wait --for=condition=Ready pod/charger --timeout=90s
```

## What to remember

- Admission runs after RBAC: mutate first, then validate, then store. It sees writes only.
- A built-in policy needs a binding. Start with `Warn` or `Audit`, then `Deny`.
- A rule about pods refuses pods, not Deployments: look at the ReplicaSet's events.
- A webhook that fails closed and is down can stop the whole cluster. Use replicas, exclusions, narrow rules and a break-glass step.
- Use built-in policies first. Add Kyverno or Gatekeeper for what needs generation, signatures, reports or exceptions.
- Test policies with good and bad examples in CI, and check rendered manifests.
- Every exception has an owner, a reason and an end date.

## Go deeper

- [Validating Admission Policy](https://kubernetes.io/docs/reference/access-authn-authz/validating-admission-policy/): the Kubernetes reference, with parameters, type checking and variables.
- [Admission webhook good practices](https://kubernetes.io/docs/concepts/cluster-administration/admission-webhooks-good-practices/): the Kubernetes project's advice on failure policies, scope and avoiding deadlocks. Read it before you run any engine.
- [Kyverno policy library](https://kyverno.io/policies/): many ready policies by the Kyverno project. Check which policy kind and version each one uses.
- [Gatekeeper documentation](https://open-policy-agent.github.io/gatekeeper/website/docs/): the project's guide to templates, audit, mutation and `gator`.
- [OPA policy language](https://www.openpolicyagent.org/docs/policy-language): the official reference for Rego.
- [CEL Playground](https://playcel.undistro.io/): a free web page by Undistro to try CEL expressions against a sample object.
- [Kyverno scenarios on Killercoda](https://killercoda.com/kyverno): free browser labs.
- [Kyverno Certified Associate](https://training.linuxfoundation.org/certification/kyverno-certified-associate-kca/): the paid exam of the Linux Foundation; its topic list is a useful study plan.
