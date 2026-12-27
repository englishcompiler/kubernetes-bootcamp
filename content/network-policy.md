---
summary: Decide which pods may talk to which, without cutting off DNS by accident.
time: 55 min
skills: netpol
---

By default, every pod in a cluster can reach every other pod, in any namespace. If an attacker takes over one small web pod, it can open a connection straight to your database. **NetworkPolicy** is the object that closes those doors.

After this chapter you can write a set of policies that allows exactly the traffic a system needs, and test it.

## The model

A NetworkPolicy is a **list of allowed connections** for a group of pods. It has these parts:

| Field | Meaning |
|---|---|
| `podSelector` | the pods this policy protects (`{}` means every pod in the namespace) |
| `policyTypes` | `Ingress` (traffic coming in), `Egress` (traffic going out), or both |
| `ingress` | who may connect to these pods, and on which ports |
| `egress` | where these pods may connect, and on which ports |

Here, "ingress" means incoming traffic. It has nothing to do with the Ingress object of [[ingress-gateway]].

Four rules explain all the behaviour:

1. A pod that no policy selects is **open**.
2. As soon as one policy selects a pod for a direction, that direction is **closed**, except for what policies allow.
3. Policies only **add** permissions. There is no "deny" rule, and order does not matter. The result is the union of all of them.
4. Replies are allowed automatically. You write rules for who **starts** a connection.

The diagram shows a connection passing two checks: one as it leaves the caller, one as it arrives.

```mermaid
flowchart LR
  a["Pod A"] --> eg{"Egress policies on A:<br/>is B allowed?"}
  eg -->|yes or no policy| ing{"Ingress policies on B:<br/>is A allowed?"}
  ing -->|yes or no policy| b["Pod B"]
  eg -->|no| drop["Packet dropped"]
  ing -->|no| drop
```

Both ends must agree.

> [!WARNING]
> Policies are enforced by the **network plugin** (CNI), not by the API server. With a plugin that does not support them, the objects are accepted and do nothing. Test that a blocked connection really is blocked.

## Predict, then do

```setup
title: Start with a clean cluster
text: This deletes everything in the browser cluster.
reset: true
```

You will build a small system with three tiers. `web` calls `api`, and `api` calls `db`. There is also a pod called `probe` in a `monitoring` namespace, and two pods that have no business anywhere: `other` and `intruder`. (`db` is the demo app standing in for a database.)

```yaml file=apps.yaml apply
apiVersion: apps/v1
kind: Deployment
metadata:
  name: api
spec:
  replicas: 1
  selector:
    matchLabels: {app: api}
  template:
    metadata:
      labels: {app: api}
    spec:
      containers:
      - name: app
        image: bootcamp/app:v1
        resources:
          limits: {memory: 48Mi}
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: db
spec:
  replicas: 1
  selector:
    matchLabels: {app: db}
  template:
    metadata:
      labels: {app: db}
    spec:
      containers:
      - name: app
        image: bootcamp/app:v1
        resources:
          limits: {memory: 48Mi}
---
apiVersion: v1
kind: Service
metadata: {name: api}
spec:
  selector: {app: api}
  ports:
  - {port: 80, targetPort: 8080}
---
apiVersion: v1
kind: Service
metadata: {name: db}
spec:
  selector: {app: db}
  ports:
  - {port: 80, targetPort: 8080}
---
apiVersion: v1
kind: Pod
metadata:
  name: web
  labels: {role: web}
spec:
  containers:
  - name: client
    image: busybox:1.37
    command: ["sleep", "3600"]
    resources:
      limits: {memory: 48Mi}
---
apiVersion: v1
kind: Pod
metadata:
  name: other
  labels: {role: other}
spec:
  containers:
  - name: client
    image: busybox:1.37
    command: ["sleep", "3600"]
    resources:
      limits: {memory: 48Mi}
```

```yaml file=monitoring.yaml apply
apiVersion: v1
kind: Namespace
metadata:
  name: monitoring
---
apiVersion: v1
kind: Pod
metadata:
  name: probe
  namespace: monitoring
  labels: {role: probe}
spec:
  containers:
  - name: client
    image: busybox:1.37
    command: ["sleep", "3600"]
    resources:
      limits: {memory: 48Mi}
---
apiVersion: v1
kind: Pod
metadata:
  name: intruder
  namespace: monitoring
  labels: {role: intruder}
spec:
  containers:
  - name: client
    image: busybox:1.37
    command: ["sleep", "3600"]
    resources:
      limits: {memory: 48Mi}
```

```sh run
kubectl wait --for=condition=Ready pod/web pod/other --timeout=60s
kubectl wait -n monitoring --for=condition=Ready pod/probe pod/intruder --timeout=60s
kubectl rollout status deploy/api --timeout=60s
kubectl rollout status deploy/db --timeout=60s
kubectl exec other -- wget -T 3 -qO- http://db
```

```output
Hello from db-6b9c7d8f5-k2mzp | version v1 | color blue
```

A random pod reaches the database. That is the default.

## Close the doors: default deny

The first policy to write selects **every** pod and allows nothing.

```yaml file=deny-ingress.yaml
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: deny-ingress
spec:
  podSelector: {}
  policyTypes: [Ingress]
```

```predict
After this is applied, `web` calls `api`. Will it get "connection refused" or something else?
---
It times out. A policy silently drops packets. "Refused" would mean something answered and said no.
```

```sh run
kubectl apply -f deny-ingress.yaml
sleep 3
```

```sh run fails
kubectl exec web -- wget -T 3 -qO- http://api
```

```output
wget: download timed out
```

This difference is your main debugging clue:

| What you see | Meaning |
|---|---|
| `Connection refused` | the packet arrived; nothing listens on that port, or a Service has no endpoints |
| timeout | the packet was dropped: a policy, a firewall, or no route |
| `bad address` | the name did not resolve: DNS is wrong or blocked |

Always test with a time limit, such as `wget -T 3`.

## Allow by pod label

Now open one door: pods labelled `role=web` may call the `api` pods.

```yaml file=allow-web.yaml
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: allow-web-to-api
spec:
  podSelector:
    matchLabels: {app: api}
  ingress:
  - from:
    - podSelector:
        matchLabels: {role: web}
    ports:
    - {protocol: TCP, port: 8080}
```

> [!TRAP]
> The port in a policy is the **pod's** port (8080), not the Service's port (80). The rule is checked after the Service has already been translated to a pod address.

```predict
Which of these two can call `api` now: `web`, `other`?
---
Only `web`. `other` does not carry `role=web`, so no rule allows it.
```

```sh run
kubectl apply -f allow-web.yaml
sleep 3
kubectl exec web -- wget -T 3 -qO- http://api
```

```sh run fails
kubectl exec other -- wget -T 3 -qO- http://api
```

```sh run
kubectl get networkpolicy
kubectl describe networkpolicy allow-web-to-api
```

`describe` turns the YAML into words. Read it to check that you wrote what you meant. The **Visualize** tab shows each policy as it is created.

```task id=np-db
title: Let `api` reach `db`
text: |
  Write a policy so that the `api` pods can call the `db` pods. Nothing else (for example `web`) may reach `db`.
test: |
  kubectl exec deploy/api -- wget -T 3 -qO- http://db | grep -q 'Hello from db' && ! kubectl exec web -- wget -T 3 -qO- http://db
hint: |
  The policy protects `app: db`. Its `from` selects `app: api`. The port is the pod's port. Copy `allow-web.yaml` and change it, for example with `vi`.
solution: |
  printf 'apiVersion: networking.k8s.io/v1\nkind: NetworkPolicy\nmetadata: {name: allow-api-to-db}\nspec:\n  podSelector: {matchLabels: {app: db}}\n  ingress:\n  - from:\n    - podSelector: {matchLabels: {app: api}}\n    ports:\n    - {port: 8080}\n' > allow-db.yaml
  kubectl apply -f allow-db.yaml
  sleep 3
```

## Allow by namespace

A `podSelector` inside `from` only matches pods in the **policy's own namespace**. To let another namespace in, use a `namespaceSelector`. Every namespace has the label `kubernetes.io/metadata.name` set to its name.

```yaml file=allow-monitoring.yaml
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: allow-monitoring-to-api
spec:
  podSelector:
    matchLabels: {app: api}
  ingress:
  - from:
    - namespaceSelector:
        matchLabels: {kubernetes.io/metadata.name: monitoring}
    ports:
    - {port: 8080}
```

```sh run
kubectl apply -f allow-monitoring.yaml
sleep 3
kubectl exec -n monitoring probe -- wget -T 3 -qO- http://api.default
```

This allows **every** pod in `monitoring`, including `intruder`. To be narrower, put both selectors in the **same** list item. A single dash changes the meaning completely.

```yaml
# AND: pods labelled role=probe that are also in "monitoring"
- from:
  - namespaceSelector: {matchLabels: {kubernetes.io/metadata.name: monitoring}}
    podSelector: {matchLabels: {role: probe}}

# OR: any pod in "monitoring", plus pods labelled role=probe in this namespace
- from:
  - namespaceSelector: {matchLabels: {kubernetes.io/metadata.name: monitoring}}
  - podSelector: {matchLabels: {role: probe}}
```

```mermaid
flowchart TD
  both["One list item with two selectors"] --> and["AND: namespace and label<br/>must both match"]
  two["Two list items"] --> or["OR: either one is enough"]
```

```task id=np-probe
title: Only the probe may check the database
text: |
  Let the `probe` pod in `monitoring` reach `db`. Other pods in `monitoring`, such as `intruder`, must stay blocked.
test: |
  kubectl exec -n monitoring probe -- wget -T 3 -qO- http://db.default | grep -q 'Hello from db' && ! kubectl exec -n monitoring intruder -- wget -T 3 -qO- http://db.default
hint: |
  One `from` item with both `namespaceSelector` and `podSelector`.
solution: |
  printf 'apiVersion: networking.k8s.io/v1\nkind: NetworkPolicy\nmetadata: {name: allow-probe-to-db}\nspec:\n  podSelector: {matchLabels: {app: db}}\n  ingress:\n  - from:\n    - namespaceSelector: {matchLabels: {kubernetes.io/metadata.name: monitoring}}\n      podSelector: {matchLabels: {role: probe}}\n    ports:\n    - {port: 8080}\n' > allow-probe.yaml
  kubectl apply -f allow-probe.yaml
  sleep 3
```

### Addresses outside the cluster: ipBlock

For destinations that are not pods, such as a database server elsewhere, use an address range:

```yaml
egress:
- to:
  - ipBlock:
      cidr: 192.0.2.0/24
      except: [192.0.2.10/32]
  ports:
  - {port: 5432}
```

Use `ipBlock` for outside addresses only. Pod addresses change, and some network plugins do not match pods or nodes with `ipBlock` at all.

## Egress, and the rule everyone forgets

So far only incoming traffic is restricted. Restricting outgoing traffic is just as valuable: a taken-over pod cannot send your data away.

```yaml file=deny-egress.yaml
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: deny-egress
spec:
  podSelector: {}
  policyTypes: [Egress]
```

```predict
`web` is allowed into `api` by an ingress rule. You now block all egress. What error does `wget http://api` show?
---
`bad address`. Before connecting, `web` has to ask DNS for the address of `api`, and that question is outgoing traffic too.
```

```sh run
kubectl apply -f deny-egress.yaml
sleep 3
```

```sh run fails
kubectl exec web -- wget -T 3 -qO- http://api
```

```output
wget: bad address 'api'
```

The error says nothing about a policy. It looks like a DNS failure. Always allow DNS when you restrict egress: **UDP and TCP port 53** to the DNS pods, which run in `kube-system`.

```yaml file=allow-dns.yaml
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: allow-dns
spec:
  podSelector: {}
  policyTypes: [Egress]
  egress:
  - to:
    - namespaceSelector:
        matchLabels: {kubernetes.io/metadata.name: kube-system}
    ports:
    - {protocol: UDP, port: 53}
    - {protocol: TCP, port: 53}
```

```sh run
kubectl apply -f allow-dns.yaml
sleep 3
kubectl exec web -- nslookup api.default.svc.cluster.local
```

```sh run fails
kubectl exec web -- wget -T 3 -qO- http://api
```

The name now resolves, and the connection times out: `web` still has no permission to leave towards `api`. That is your job.

```task id=np-egress
title: Finish the three-tier set
text: |
  Keep the default deny for egress. Add egress rules so that `web` can call `api` again and `api` can call `db` again. `web` must still not reach `db`.
test: |
  kubectl get networkpolicy deny-egress && kubectl exec web -- wget -T 3 -qO- http://api | grep -q 'Hello from api' && kubectl exec deploy/api -- wget -T 3 -qO- http://db | grep -q 'Hello from db' && ! kubectl exec web -- wget -T 3 -qO- http://db
hint: |
  Two policies with `policyTypes: [Egress]`: one selects `role: web` and allows `to` pods with `app: api`; one selects `app: api` and allows `to` pods with `app: db`. Port 8080.
solution: |
  printf 'apiVersion: networking.k8s.io/v1\nkind: NetworkPolicy\nmetadata: {name: web-egress}\nspec:\n  podSelector: {matchLabels: {role: web}}\n  policyTypes: [Egress]\n  egress:\n  - to:\n    - podSelector: {matchLabels: {app: api}}\n    ports:\n    - {port: 8080}\n' > web-egress.yaml
  printf 'apiVersion: networking.k8s.io/v1\nkind: NetworkPolicy\nmetadata: {name: api-egress}\nspec:\n  podSelector: {matchLabels: {app: api}}\n  policyTypes: [Egress]\n  egress:\n  - to:\n    - podSelector: {matchLabels: {app: db}}\n    ports:\n    - {port: 8080}\n' > api-egress.yaml
  kubectl apply -f web-egress.yaml -f api-egress.yaml
  sleep 3
```

## A typical set for a real system

Here is what you end up with. Arrows are the only connections that work.

```mermaid
flowchart LR
  proxy["Front proxy<br/>(ingress namespace)"] --> web["web"]
  web --> api["api"]
  api --> db[("db")]
  mon["monitoring"] -.->|metrics| api
  web -.->|port 53| dns["cluster DNS"]
  api -.->|port 53| dns
```

1. **Default deny** for ingress and egress in each namespace.
2. **Allow DNS** for every pod.
3. **One rule per arrow**: an egress allow at the caller and an ingress allow at the callee.
4. **Traffic from outside**: allow the ingress or gateway namespace into the front tier only.
5. **Monitoring**: allow the metrics collector to reach the metrics ports.

Some gaps to know about. NetworkPolicy works on addresses and ports, not on HTTP paths or host names. It has no deny rule and no logging. Some plugins (Cilium, Calico) add their own richer policy types for these.

### Testing and debugging

- Test **both** ways: what must work works, and what must not work times out.
- On a timeout, list the policies of **both** namespaces and check the egress side and the ingress side.
- `kubectl port-forward` is not filtered by policies, so it is not a test of them.
- To tell policy from application trouble, call the pod IP from an allowed pod.

> [!LOCAL]
> Check that your own cluster's network plugin enforces policies before you rely on them. `kind`'s default plugin does in recent versions; managed cloud clusters often need the feature switched on.

## Review

```task id=np-review-ingress
title: A route to the API
skill: ingress
kind: review
text: |
  Create an Ingress named `public`, class `traefik`, that sends every path of `api.example.com` to the Service `api` on port 80.
test: |
  [ "$(kubectl get ingress public -o jsonpath='{.spec.ingressClassName} {.spec.rules[0].host} {.spec.rules[0].http.paths[0].pathType} {.spec.rules[0].http.paths[0].backend.service.name} {.spec.rules[0].http.paths[0].backend.service.port.number}')" = "traefik api.example.com Prefix api 80" ]
hint: |
  `kubectl create ingress` with a `--rule`.
solution: |
  kubectl create ingress public --class=traefik --rule="api.example.com/*=api:80"
```

## What to remember

- Pods are open until a policy selects them. Then only the listed traffic passes.
- Policies only add. There is no deny rule and no order.
- A connection needs an egress allow at the caller and an ingress allow at the callee, where either side has policies.
- Allow DNS (UDP and TCP 53) whenever you restrict egress.
- Two selectors in one item mean AND. Two items mean OR.
- A dropped packet times out. Test with a time limit, for both allowed and forbidden paths.
- The network plugin must support policies, or nothing happens.

## Go deeper

- [Network Policies](https://kubernetes.io/docs/concepts/services-networking/network-policies/): the Kubernetes documentation. Read "Behavior of to and from selectors" and "What you can't do with network policies (at least, not yet)".
- [Kubernetes Network Policy Recipes](https://github.com/ahmetb/kubernetes-network-policy-recipes): by Ahmet Alp Balkan and contributors. Ready YAML for common cases such as deny all, one namespace only, and limiting egress, each with a way to test it.
- [Network Policy Editor](https://editor.networkpolicy.io/): a free visual editor in the browser. Draw the allowed paths and read the YAML, or paste a policy to see what it allows.
- [Get started with Kubernetes network policy](https://docs.tigera.io/calico/latest/network-policy/get-started/kubernetes-policy/kubernetes-network-policy): the Calico documentation. A second explanation of the same object, with default deny as the recommended starting point.
- [Overview of Network Policy](https://docs.cilium.io/en/stable/security/policy/): the Cilium documentation. The entry to Cilium's richer policies, which can match HTTP requests and DNS names.
- [Network Policy API](https://network-policy-api.sigs.k8s.io/): the Kubernetes working group for the next step: cluster-wide rules set by administrators, which can also deny.
- [Network security](https://docs.aws.amazon.com/eks/latest/best-practices/network-security.html): the Amazon EKS Best Practices Guide. Default deny in practice, monitoring enforcement, and when to use a security group instead of a policy.
