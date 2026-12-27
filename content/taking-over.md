---
summary: Take over a system you did not build by asking the right questions, proving the answers on the cluster and writing down what you found.
time: 75 min
skills: takeover
---

One day you will be handed a system that already runs, that people depend on, and that you have never seen. The person who built it may be busy or gone, and the documentation is old or missing. You cannot know every tool. What carries over is a set of **questions** and an order to ask them in. This chapter gives you both, then lets you practise on an unknown system.

## The model: questions before tools

```mermaid
flowchart TD
  h["First hour:<br/>is it healthy, who uses it?"] --> m["First day:<br/>map how a request flows"]
  m --> s["State, access,<br/>deploy path, expiry"]
  s --> r["Risk list"]
  r --> c["First safe change"]
  c --> d["Documents for<br/>the next person"]
```

> [!WARNING]
> Stay read-only until you can say three things: "I know what this command changes", "I know how to undo it", and "I know who is using this right now". If one is missing, look, do not touch.

### The first hour

1. **What is it for, and who uses it?** Ask people. Servers cannot tell you what "down" costs.
2. **Is it healthy now?** Open the user-facing page or call the main endpoint. Look at alerts and recent events.
3. **Has anything changed lately?** Releases, configuration, certificates.
4. **Who do I call?** Get one name for the system and one for its data.
5. **Do I have access, and only what I need?** Check that you are pointed at the right cluster before every command.

### The questions for any system

| # | Question | Where the answer hides |
|---|---|---|
| 1 | What does it do, for whom, and what does being down cost? | people, contracts, support tickets |
| 2 | Where does a request enter? | DNS, load balancers, Ingress or Gateway |
| 3 | What are the parts and who calls whom? | Services, environment variables, ConfigMaps, NetworkPolicies |
| 4 | Where does the data live, and is it backed up? | PVCs, StatefulSets, managed databases, buckets |
| 5 | When was a restore last tested? | ask; "we have backups" is not an answer |
| 6 | How does a change reach production, and how is it undone? | CI files, GitOps repository, Helm history, shell history |
| 7 | Where do configuration and secrets come from? | values files, ConfigMaps, Secrets, a secret store |
| 8 | How would we know it is broken? | dashboards, alerts, or "a customer calls" |
| 9 | How much can it take? | requests, limits, autoscaler maximum, connection limits |
| 10 | How has it failed before? | postmortems, tickets, restart counts |
| 11 | Who and what has access? | RBAC, cloud IAM, keys of people who left |
| 12 | What does it cost, and what expires or fills up? | bills, disks, certificates, domains, quotas |
| 13 | What does it depend on outside? | external APIs, DNS provider, registry |
| 14 | Who owns each part? | the answer "nobody" is a finding |

Write "unknown" where you do not know. An honest gap is useful; a guess written as fact will mislead you later.

## Answering with the cluster and the repository

Draw from the outside in: the entry point, then Services, then workloads, then data.

```mermaid
flowchart LR
  in["Ingress or<br/>load balancer"] --> svc["Services"]
  svc --> wl["Deployments and<br/>StatefulSets"]
  wl --> data[("Volumes and<br/>databases")]
  cfg["ConfigMaps and<br/>Secrets"] -.-> wl
  pol["NetworkPolicies"] -.-> wl
```

| To learn | On the cluster | In the repository |
|---|---|---|
| what runs | `kubectl get pods -A`, `kubectl get deploy,sts,ds,cronjob -A` | manifests, charts |
| entry points | `kubectl get ingress,gateway,httproute,svc -A` | DNS and infrastructure code |
| who calls whom | `env` and `envFrom`, ConfigMaps (look for `_URL`, `_ADDR`, `_HOST`), `get netpol` | application settings |
| data | `kubectl get pvc,pv -A` | database connection settings, backup jobs |
| how it is deployed | annotations and labels (`helm.sh/chart`, Argo CD tracking), `rollout history` | pipeline files |
| access | `kubectl get rolebindings,clusterrolebindings -A` | access requests, IAM code |
| failure history | restart counts, events | commit messages with "fix", "revert" |

A NetworkPolicy is a free architecture diagram: it lists who is allowed to talk to whom. It shows what is *allowed*, not what really happens, so confirm with configuration and logs.

In the repository, read in this order: the README, the pipeline file, the deployment manifests or charts, then the configuration keys the code reads. When the repository and the cluster disagree, the cluster is what is running now, and the difference itself is a finding.

## Practice: an unknown system

Somebody left you a system in the namespace `shopfront`. You were told only: "it is the order system, please look after it". Press the button to create it.

```setup
title: Receive an unknown system
text: This deletes everything in the browser cluster, then builds a small system that you did not write.
button: Hand it over
reset: true
run: |
  kubectl create namespace shopfront
  kubectl apply -f - <<'YAML'
  apiVersion: v1
  kind: ConfigMap
  metadata: {name: api-settings, namespace: shopfront}
  data:
    REDIS_ADDR: cache:6379
    MESSAGE: orders service
  ---
  apiVersion: apps/v1
  kind: Deployment
  metadata: {name: edge, namespace: shopfront}
  spec:
    replicas: 2
    selector: {matchLabels: {app: edge}}
    template:
      metadata: {labels: {app: edge}}
      spec:
        containers:
          - name: app
            image: bootcamp/app:v2
            env:
              - {name: BACKEND_URL, value: "http://api/visits"}
            readinessProbe: {httpGet: {path: /readyz, port: 8080}}
            resources: {limits: {memory: 64Mi}}
  ---
  apiVersion: apps/v1
  kind: Deployment
  metadata: {name: api, namespace: shopfront}
  spec:
    replicas: 2
    selector: {matchLabels: {app: api}}
    template:
      metadata: {labels: {app: api}}
      spec:
        containers:
          - name: app
            image: bootcamp/app:v1
            envFrom:
              - configMapRef: {name: api-settings}
            readinessProbe: {httpGet: {path: /readyz, port: 8080}}
            resources: {limits: {memory: 64Mi}}
  ---
  apiVersion: apps/v1
  kind: Deployment
  metadata: {name: worker, namespace: shopfront}
  spec:
    replicas: 1
    selector: {matchLabels: {app: worker}}
    template:
      metadata: {labels: {app: worker}}
      spec:
        containers:
          - name: app
            image: bootcamp/app:v1
            env:
              - {name: BACKEND_URL, value: "http://api/"}
  ---
  apiVersion: v1
  kind: Service
  metadata: {name: edge, namespace: shopfront}
  spec:
    selector: {app: edge}
    ports: [{port: 80, targetPort: 8080}]
  ---
  apiVersion: v1
  kind: Service
  metadata: {name: api, namespace: shopfront}
  spec:
    selector: {app: api}
    ports: [{port: 80, targetPort: 8080}]
  ---
  apiVersion: v1
  kind: Service
  metadata: {name: worker, namespace: shopfront}
  spec:
    selector: {app: workers}
    ports: [{port: 80, targetPort: 8080}]
  ---
  apiVersion: v1
  kind: Service
  metadata: {name: cache, namespace: shopfront}
  spec:
    clusterIP: None
    selector: {app: cache}
    ports: [{port: 6379}]
  ---
  apiVersion: apps/v1
  kind: StatefulSet
  metadata: {name: cache, namespace: shopfront}
  spec:
    serviceName: cache
    replicas: 1
    selector: {matchLabels: {app: cache}}
    template:
      metadata: {labels: {app: cache}}
      spec:
        containers:
          - name: valkey
            image: valkey/valkey:9
            args: ["--appendonly", "yes", "--dir", "/data"]
            readinessProbe: {exec: {command: ["valkey-cli", "ping"]}, periodSeconds: 3}
            resources: {limits: {memory: 96Mi}}
            volumeMounts: [{name: data, mountPath: /data}]
    volumeClaimTemplates:
      - metadata: {name: data}
        spec:
          accessModes: ["ReadWriteOnce"]
          resources: {requests: {storage: 1Gi}}
  ---
  apiVersion: networking.k8s.io/v1
  kind: NetworkPolicy
  metadata: {name: cache-clients, namespace: shopfront}
  spec:
    podSelector: {matchLabels: {app: cache}}
    policyTypes: [Ingress]
    ingress:
      - from: [{podSelector: {matchLabels: {app: api}}}]
        ports: [{port: 6379}]
  ---
  apiVersion: networking.k8s.io/v1
  kind: Ingress
  metadata: {name: shop, namespace: shopfront}
  spec:
    rules:
      - host: shop.example.com
        http:
          paths:
            - path: /
              pathType: Prefix
              backend: {service: {name: edge, port: {number: 80}}}
  YAML
  kubectl rollout status statefulset/cache -n shopfront --timeout=120s
  kubectl rollout status deploy/api -n shopfront --timeout=90s
  kubectl rollout status deploy/edge -n shopfront --timeout=90s
  kubectl rollout status deploy/worker -n shopfront --timeout=90s
```

### What runs?

```sh run
kubectl get namespaces
kubectl get deploy,sts,pods -n shopfront
```

Note the names, the replica counts and which workload is a StatefulSet. A StatefulSet usually means data.

### Where does traffic enter?

```predict
There is no load balancer in this cluster. Which object would tell you the public host name, and which Service receives the traffic?
---
An Ingress (or an HTTPRoute). It names the host and the backend Service. No controller acts on it here, but the object still documents the intention.
```

```sh run
kubectl get ingress,svc -n shopfront
kubectl get ingress shop -n shopfront -o jsonpath='{.spec.rules[0].host} goes to {.spec.rules[0].http.paths[0].backend.service.name}'
```

### Who calls whom?

Read the environment of each Deployment. This query prints name, image, variables and imported ConfigMaps:

```sh run
kubectl get deploy -n shopfront -o jsonpath='{range .items[*]}{.metadata.name}{"  "}{.spec.template.spec.containers[0].image}{"  env="}{.spec.template.spec.containers[0].env}{"  envFrom="}{.spec.template.spec.containers[0].envFrom}{"\n"}{end}'
```

One workload takes its settings from a ConfigMap, so its connections are not visible in the line above. Find the ConfigMap and read it:

```sh run
kubectl get configmap -n shopfront
kubectl get configmap api-settings -n shopfront -o jsonpath='{.data}'
kubectl describe netpol -n shopfront
```

Now you can predict the path of a request. Then prove it by sending one:

```sh run
IP=$(kubectl get svc edge -n shopfront -o jsonpath='{.spec.clusterIP}')
wget -qO- http://$IP/call
```

```output
edge-789b4677d6-ttxm9 called http://api/visits and got 200 OK:
visit number 1 (counted in Redis at cache:6379, answered by api-6777547ff8-glhlp)
```

One request crossed `edge`, then `api`, then the cache. Draw what you found, before reading on. Pod names on your screen will differ.

> [!TIP]
> Following **one real request** from the entry to the disk teaches more than reading every file. Remember that such a test may write data, as this one did to a counter. On a production system, choose a read-only request.

### Where is the data?

```sh run
kubectl get pvc -n shopfront
kubectl get sts cache -n shopfront -o jsonpath='{.spec.template.spec.containers[0].args}'
kubectl get cronjobs,jobs -n shopfront
```

The data is on one volume, written by one pod. The last command shows that nothing backs it up. That is a finding for your risk list, whatever else you discover.

### Is it healthy?

```predict
All pods are `Running` and ready. Does that prove that the system is healthy?
---
No. Ready means a probe passes (or that there is no probe). A Service can still point at nothing, and a feature nobody has tried today can be broken.
```

```sh run
kubectl get endpointslices -n shopfront
kubectl get events -n shopfront --field-selector type=Warning
kubectl get deploy -n shopfront -o custom-columns=NAME:.metadata.name,REPLICAS:.spec.replicas,MEMLIMIT:.spec.template.spec.containers[0].resources.limits.memory
```

Look for an empty `ENDPOINTS` column, and for gaps in the last table. The **Visualize** tab shows the same system as a picture, with a warning on anything that has no endpoints. You may also see a warning from the cache's readiness probe. At startup that is normal: the store takes a few seconds to start.

### The first safe change

Your first change should be small, easy to check and easy to undo. Fixing something clearly broken qualifies; rewriting the deploy pipeline does not. Every change follows the same loop, and the important box is the one before the change:

```mermaid
flowchart TD
  rec["1 Record the current state"] --> undo["2 Write down how to undo"]
  undo --> ch["3 Change one thing"]
  ch --> ver{"4 Works as expected?"}
  ver -->|yes| note["5 Note it, fix the source"]
  ver -->|no| back["Undo"]
  back --> rec
```

Before you touch the broken Service, record how it looked:

```sh run
kubectl get svc worker -n shopfront -o yaml
kubectl get pods -n shopfront --show-labels
```

```task id=take-fix-endpoints
title: Repair the Service that points at nothing
text: |
  One Service in `shopfront` has no endpoints. Find out why and repair it, without restarting any pod.
test: |
  kubectl get endpointslices -n shopfront -l kubernetes.io/service-name=worker -o jsonpath='{.items[*].endpoints[*].addresses[*]}' | grep -q .
hint: |
  Compare the Service's selector with the labels of the pods it should select.
solution: |
  kubectl patch svc worker -n shopfront -p '{"spec":{"selector":{"app":"worker"}}}'
```

```task id=take-owner
title: Mark who talks to the cache
text: |
  Find which Deployment connects to the cache, and annotate that Deployment (only that one) with `owner=orders-team`.
test: |
  [ "$(kubectl get deploy api -n shopfront -o jsonpath='{.metadata.annotations.owner}')" = "orders-team" ] && [ -z "$(kubectl get deploy edge -n shopfront -o jsonpath='{.metadata.annotations.owner}')" ] && [ -z "$(kubectl get deploy worker -n shopfront -o jsonpath='{.metadata.annotations.owner}')" ]
hint: |
  Look for the variable that holds the cache's address, also in ConfigMaps. The NetworkPolicy agrees. `kubectl annotate deploy NAME key=value`.
solution: |
  kubectl annotate deploy api -n shopfront owner=orders-team
```

```task id=take-state
title: Label the state
text: |
  Find the volume claim that holds data you could not rebuild, and label it `backup=required`, so that the next person sees it.
test: |
  [ "$(kubectl get pvc data-cache-0 -n shopfront -o jsonpath='{.metadata.labels.backup}')" = "required" ]
hint: |
  `kubectl get pvc -n shopfront`, then `kubectl label pvc NAME -n shopfront key=value`.
solution: |
  kubectl label pvc data-cache-0 -n shopfront backup=required
```

Changes made by hand like these are lost if the system is deployed again from a repository. On a real system, make them in the source ([[gitops]]).

## The first week

| Day | Goal | Leave behind |
|---|---|---|
| 1 | follow one request from the user to the disk and back | a one-page diagram |
| 2 | follow one change from commit to production, and find how it is undone | a deploy and rollback runbook you have tried |
| 3 | list all state: size, growth, backup, last restore | a state table |
| 4 | list access and everything that expires | a calendar with alerts |
| 5 | break something small in a test environment and see who notices | a list of failures no alert catches |

Then write the **risk list**: each risk with how likely it is, how much it hurts and the cheapest thing that reduces it. Show it to the owner before fixing. Good first improvements are boring: a tested restore, an expiry alert, a written rollback.

Do not, in the first month, rewrite the pipeline, change the platform, or remove something because you cannot see why it exists. Find out why first. A nightly restart that "nobody needs" may be hiding a memory leak.

## The documents to leave behind

1. **One-page map**: entry, parts, data, dependencies.
2. **Operating notes**: how to deploy, roll back, restart, and check health.
3. **State and backups**, with the date of the last restore.
4. **Access and owners**.
5. **Runbooks** for the alerts that exist ([[incidents]]).
6. **Risk list** and open questions.

```task id=take-document
title: Write the one-page map of `shopfront`
manual: true
text: |
  Write down the entry point, every workload, who calls whom, where the data is, and at least three risks. Good answers include: no backup of the cache volume; one replica of the cache and of the worker; no memory limit on the worker; no password on the cache; no PodDisruptionBudget; `edge` has two replicas but nothing spreads them over nodes.
```

```task id=take-new-tool
title: Learn an unknown tool in an evening
manual: true
text: |
  Pick a tool you have never used. Answer on one page: what problem came before it, its main objects, where it keeps the truth, whether it runs once or keeps correcting, how it proves who it is, how to preview a change, and how it fails.
```

## What to remember

- Ask questions in order: purpose, health, path of a request, data, delivery, access.
- Stay read-only until you know what a command changes, how to undo it and who is affected.
- Draw from the entry point inward; prove the drawing with one real request.
- Find the state and ask when a restore was last tested.
- Healthy pods do not prove a healthy system.
- Make the first change small, recorded and reversible.
- Leave a map, a runbook and a risk list. Write "unknown" where it is true.

## Go deeper

- [Accelerating SREs to on-call and beyond](https://sre.google/sre-book/accelerating-sre-on-call/): from Google's free SRE book. How to learn an unfamiliar system, including taking it apart from the outside in.
- [The service lifecycle and SRE engagement](https://sre.google/workbook/engagement-model/): from the free workbook. What to check when a team takes responsibility for a service that already runs.
- [The C4 model](https://c4model.com/): Simon Brown's simple way to draw a system at four levels, for your one-page map.
- [The twelve-factor app](https://12factor.net/): a classic checklist of where configuration, state and logs should live. Each broken factor is a candidate for your risk list.
- [Architectural decision records](https://adr.github.io/): templates for writing down why something is the way it is, so the next person does not have to guess.
- [Pluto](https://pluto.docs.fairwinds.com/): Fairwinds' open-source scanner for deprecated APIs, a quick first audit of an old cluster.
