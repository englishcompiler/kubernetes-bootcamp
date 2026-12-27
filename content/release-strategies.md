---
summary: Choose how a new version reaches users, run blue-green and canary releases by hand, and keep database changes reversible.
time: 70 min
skills: releases
---

A new version can be correct in every test and still fail with real users. A **release strategy** decides how many users meet it first, how you notice trouble and how fast you can go back.

After this chapter you can compare the strategies, run a blue-green and a canary release with nothing but Deployments and a Service, roll back, and change a database without breaking the old version.

## The model: deploy is not release

**Deploying** means the new version is running. **Releasing** means users get it. Every strategy is a way to separate the two, so that a problem hits few people or nobody.

```mermaid
flowchart TD
  rec["Recreate<br/>stop old, start new"]
  roll["Rolling update<br/>replace pods a few at a time"]
  bg["Blue-green<br/>two full copies, switch"]
  can["Canary<br/>small share first"]
  shadow["Shadow<br/>copy traffic, discard answers"]
  flag["Feature flag<br/>code is there, switched off"]
```

| Strategy | Needs | Two versions at once? | Way back | Main risk |
|---|---|---|---|---|
| **Recreate** | nothing | no | redeploy | downtime |
| **Rolling** (default) | good readiness probes | yes, briefly | `rollout undo` | a fault that passes the probe reaches everyone |
| **Blue-green** | twice the capacity | only if you test green | switch back, seconds | all users move at once |
| **Canary** | traffic to judge by, metrics | yes, for longer | remove the canary | needs someone or something watching |
| **Shadow** | a proxy that copies requests | yes | stop copying | copied requests can write or send things twice |
| **Feature flag** | code and a flag store | one version, two behaviours | switch off | old flags pile up and interact |

Whenever two versions run at once, they must agree on the data, the API and the messages they exchange.

**Recreate** and **rolling** are settings of a Deployment ([[deployments]]):

```yaml file=strategy.yaml local
# rolling update that never drops below the wanted count
spec:
  strategy:
    type: RollingUpdate
    rollingUpdate:
      maxSurge: 1
      maxUnavailable: 0
  minReadySeconds: 10      # a new pod must stay ready this long to count
```

Use `type: Recreate` only when two versions must never run together, and accept the gap.

## Blue-green: switch a selector

You run the old version (**blue**) and the new one (**green**) side by side. A Service picks one of them by label. Changing the label is the release.

```mermaid
flowchart LR
  users["Clients"] --> svc["Service web<br/>selector color=blue"]
  svc --> blue["Deployment web-blue<br/>version v1"]
  svc -.->|"after the switch"| green["Deployment web-green<br/>version v2"]
```

```setup
title: Start with a clean cluster
text: This deletes everything in the browser cluster, so the commands below behave as shown.
reset: true
```

```yaml file=blue.yaml apply
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web-blue
spec:
  replicas: 3
  selector:
    matchLabels: {app: web, color: blue}
  template:
    metadata:
      labels: {app: web, color: blue}
    spec:
      containers:
      - name: app
        image: bootcamp/app:v1
        readinessProbe:
          httpGet: {path: /readyz, port: 8080}
          periodSeconds: 2
        resources:
          limits: {memory: 48Mi}
```

```yaml file=web-svc.yaml apply
apiVersion: v1
kind: Service
metadata:
  name: web
spec:
  selector: {app: web, color: blue}
  ports:
  - {port: 80, targetPort: 8080}
```

A client pod plays the users. Calls from a pod are spread over the Service's endpoints.

```sh run
kubectl rollout status deploy/web-blue --timeout=90s
kubectl run client --image=busybox:1.37 -- sleep 3600
kubectl wait --for=condition=Ready pod/client --timeout=60s
kubectl exec client -- wget -qO- http://web
```

Now deploy green. Nobody uses it yet.

```yaml file=green.yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web-green
spec:
  replicas: 3
  selector:
    matchLabels: {app: web, color: green}
  template:
    metadata:
      labels: {app: web, color: green}
    spec:
      containers:
      - name: app
        image: bootcamp/app:v2
        readinessProbe:
          httpGet: {path: /readyz, port: 8080}
          periodSeconds: 2
        resources:
          limits: {memory: 48Mi}
```

```sh run
kubectl apply -f green.yaml
kubectl rollout status deploy/web-green --timeout=90s
kubectl exec client -- sh -c 'for i in $(seq 1 10); do wget -qO- http://web; done' | grep -o 'version v[0-9]' | sort | uniq -c
```

Test green before anyone sees it, by calling one of its pods directly:

```sh run
IP=$(kubectl get pod -l color=green -o jsonpath='{.items[0].status.podIP}')
wget -qO- http://$IP:8080/
```

On a real cluster you would give green its own "preview" Service and run the smoke tests against it.

```predict
You change the Service's selector from `color: blue` to `color: green`. Do any pods restart? What do the next ten calls show?
---
No pod restarts or moves. Only the Service's list of endpoints changes, so all ten calls show v2.
```

```sh run
kubectl patch svc web -p '{"spec":{"selector":{"color":"green"}}}'
sleep 2
kubectl exec client -- sh -c 'for i in $(seq 1 10); do wget -qO- http://web; done' | grep -o 'version v[0-9]' | sort | uniq -c
kubectl get endpointslices -l kubernetes.io/service-name=web
```

```output
     10 version v2
```

In the **Visualize** tab, the Service now points at the green pods, and the blue ones are still running. Keep blue until you trust green: it is your way back. Connections that were already open stay on blue until they close.

```task id=rel-back-to-blue
title: Switch the traffic back
text: |
  Green has a problem. Send all traffic of the Service `web` to blue again.
test: |
  [ "$(kubectl get svc web -o jsonpath='{.spec.selector.color}')" = "blue" ]
hint: |
  The switch is one field of the Service.
solution: |
  kubectl patch svc web -p '{"spec":{"selector":{"color":"blue"}}}'
```

Make room before the next part:

```sh run
kubectl delete deployment web-blue web-green
kubectl delete service web
```

## Canary: a small share first

A **canary** release gives the new version a few of the requests and watches them. The plain Kubernetes way is two Deployments behind one Service. The Service spreads connections roughly evenly over **pods**, so the share of traffic follows the share of pods.

```mermaid
flowchart LR
  c["Clients"] --> s["Service api<br/>selector app=api"]
  s -->|"about 4 of 5"| st["api-stable<br/>4 pods, v1"]
  s -->|"about 1 of 5"| ca["api-canary<br/>1 pod, v2"]
```

```yaml file=stable.yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: api-stable
spec:
  replicas: 4
  selector:
    matchLabels: {app: api, track: stable}
  template:
    metadata:
      labels: {app: api, track: stable}
    spec:
      containers:
      - name: app
        image: bootcamp/app:v1
        readinessProbe:
          httpGet: {path: /readyz, port: 8080}
          periodSeconds: 2
        resources:
          limits: {memory: 48Mi}
---
apiVersion: v1
kind: Service
metadata:
  name: api
spec:
  selector: {app: api}
  ports:
  - {port: 80, targetPort: 8080}
```

```yaml file=canary.yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: api-canary
spec:
  replicas: 1
  selector:
    matchLabels: {app: api, track: canary}
  template:
    metadata:
      labels: {app: api, track: canary}
    spec:
      containers:
      - name: app
        image: bootcamp/app:v2
        readinessProbe:
          httpGet: {path: /readyz, port: 8080}
          periodSeconds: 2
        resources:
          limits: {memory: 48Mi}
```

The Service selects only `app: api`, so it matches both tracks. Each Deployment selects its own track, so they do not fight over pods.

```sh run
kubectl apply -f stable.yaml -f canary.yaml
kubectl rollout status deploy/api-stable --timeout=90s
kubectl rollout status deploy/api-canary --timeout=90s
```

```predict
There are four v1 pods and one v2 pod. You make 20 requests. How many answers say v2: exactly four?
---
About four, rarely exactly. Each connection picks a pod at random, so small samples vary. Run it twice and compare.
```

```sh run
kubectl exec client -- sh -c 'for i in $(seq 1 20); do wget -qO- http://api; done' | grep -o 'version v[0-9]' | sort | uniq -c
kubectl exec client -- sh -c 'for i in $(seq 1 20); do wget -qO- http://api; done' | grep -o 'version v[0-9]' | sort | uniq -c
```

```output
     17 version v1
      3 version v2
     14 version v1
      6 version v2
```

This method is coarse. A 1% canary would need 99 stable pods, and one user may see both versions from one request to the next. For exact shares, a Gateway or a service mesh splits by **weight** ([[ingress-gateway]]):

```yaml file=weighted-route.yaml local
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata:
  name: api
spec:
  parentRefs: [{name: shop}]
  hostnames: ["shop.example.com"]
  rules:
    - backendRefs:
        - {name: api-stable, port: 80, weight: 95}
        - {name: api-canary, port: 80, weight: 5}
```

To judge a canary, compare **its** error rate and latency with the stable version over the same minutes, not with yesterday. Decide the limits and the waiting time before you start. A canary that gets ten requests proves nothing.

```task id=rel-canary-half
title: Give the canary half of the traffic
text: |
  The canary looks fine. Make stable and canary run two ready pods each.
test: |
  [ "$(kubectl get deploy api-stable -o jsonpath='{.status.readyReplicas}')" = "2" ] &&
  [ "$(kubectl get deploy api-canary -o jsonpath='{.status.readyReplicas}')" = "2" ] &&
  [ "$(kubectl get deploy api-stable -o jsonpath='{.spec.replicas}')" = "2" ]
hint: |
  `kubectl scale`, twice.
solution: |
  kubectl scale deploy api-stable --replicas=2
  kubectl scale deploy api-canary --replicas=2
  kubectl rollout status deploy/api-canary --timeout=90s
```

## Health gates and rolling back

A **health gate** is a check that must pass before a release goes further. The readiness probe is the first one. Version `v3` of the demo app crashes at start. Ship it to the canary.

```predict
The canary has two ready v2 pods. You set its image to v3. What happens to the v2 pods, and what do users see?
---
The rolling update starts one v3 pod, which never becomes ready. The update stops there and the v2 pods stay. Users keep getting v1 and v2 answers, and none from v3.
```

```sh run
kubectl set image deploy/api-canary app=bootcamp/app:v3
sleep 15
kubectl get pods -l app=api
kubectl exec client -- sh -c 'for i in $(seq 1 20); do wget -qO- -T 3 http://api; done' | grep -o 'version v[0-9]' | sort | uniq -c
```

The gate held because the fault is one the probe can see. A version that starts well and answers wrongly would pass. That is why canaries also watch error rates.

A stuck rollout does not undo itself. Read why, then go back:

```sh run
kubectl rollout history deploy/api-canary
kubectl get deploy api-canary -o jsonpath='{.status.conditions[?(@.type=="Progressing")].reason}'; echo
```

```task id=rel-rollback
title: Roll the broken canary back
text: |
  `api-canary` is stuck on a crashing version. Return it to the version that worked, with all its pods ready.
test: |
  [ "$(kubectl get deploy api-canary -o jsonpath='{.spec.template.spec.containers[0].image}')" = "bootcamp/app:v2" ] &&
  kubectl rollout status deploy/api-canary --timeout=5s
hint: |
  `kubectl rollout` has a verb that returns to the previous revision.
solution: |
  kubectl rollout undo deploy/api-canary
  kubectl rollout status deploy/api-canary --timeout=90s
```

`rollout undo` warns that the object was managed with `kubectl apply`. It means your file still says `v2` or whatever you last applied, and the cluster was changed by another route. In real work, put the old version back in Git as well.

To finish a good canary you update `api-stable` to the new image and then scale the canary to zero. To abort one, scale it to zero at once.

## Shadow traffic and feature flags

**Shadowing** (mirroring) sends a copy of real requests to the new version and throws its answers away. It shows crashes and slowness under real load with no user at risk. It is safe only for requests without side effects: a mirrored "place order" creates a second order unless the shadow has its own database and fake payment and mail services. The Gateway API has a `RequestMirror` filter for it.

A **feature flag** is a condition in your code, read from configuration or a flag service: `if flags.enabled("new-checkout", user)`. You deploy with it off and turn it on for staff, then 1% of users, then all. Switching off takes seconds and needs no deploy. The price is two code paths to test. Delete a flag soon after the feature is everywhere.

## Database changes: expand, migrate, contract

Code is easy to roll back. Data is not. During any rolling, blue-green or canary release **old and new code use the same database**, and after a rollback old code meets the new schema. So every change must be **backwards compatible first**.

Renaming a column in one step breaks every old pod at once. Split it into steps, each released on its own:

```mermaid
flowchart TD
  a["1 expand: add the new column, nullable"] --> b["2 release code that writes both,<br/>still reads the old one"]
  b --> c["3 migrate: copy old rows in batches"]
  c --> d["4 release code that reads the new one"]
  d --> e["5 release code that stops writing the old one"]
  e --> f["6 contract: drop the old column"]
```

```sql local
-- 1 expand (safe for old code: it ignores the column)
ALTER TABLE orders ADD COLUMN customer_email text;

-- 3 migrate, in small batches so no long lock builds up
UPDATE orders SET customer_email = email
WHERE id IN (SELECT id FROM orders
             WHERE customer_email IS NULL AND email IS NOT NULL LIMIT 1000);

-- 6 contract, days later, when no running or rollback-able version uses it
ALTER TABLE orders DROP COLUMN email;
```

After any step before the last you can roll the code back one release. The contract step is the only one with no way back, so take a backup and wait.

Watch for hidden locks: on a large table some changes block writes. Create indexes with `CREATE INDEX CONCURRENTLY` in PostgreSQL, and set a `lock_timeout` so a migration gives up instead of queueing everyone. Run migrations as one Job before the rollout ([[helm]] hooks, [[gitops]] hooks), never in every pod at start. The same rule holds for APIs and queue messages: add first, remove later.

## Automating it: Argo Rollouts and Flagger

> [!NOTE]
> This section is the short version. [[argo-rollouts]] covers Argo Rollouts in depth: every step type, traffic routing, analysis from metrics, aborting and rolling back.

Doing canaries by hand is slow and people get bored watching. Two common controllers do it for you:

- **[Argo Rollouts](https://argo-rollouts.readthedocs.io/)** replaces the Deployment with a `Rollout` object that lists the steps.
- **[Flagger](https://flagger.app/)** keeps your Deployment and adds a `Canary` object that describes the analysis. It creates the second copy and shifts the traffic itself.

```mermaid
stateDiagram-v2
  [*] --> step: new image
  step --> analysis: set weight
  analysis --> step: metrics good
  analysis --> aborted: metrics bad
  step --> promoted: all steps done
  aborted --> [*]: traffic back to stable
  promoted --> [*]
```

```yaml file=rollout.yaml local
apiVersion: argoproj.io/v1alpha1
kind: Rollout
metadata:
  name: api
spec:
  replicas: 5
  selector:
    matchLabels: {app: api}
  template:
    metadata:
      labels: {app: api}
    spec:
      containers:
        - name: api
          image: registry.example.com/shop/api:1.4.2
          ports: [{containerPort: 8080}]
          readinessProbe:
            httpGet: {path: /readyz, port: 8080}
  strategy:
    canary:
      steps:
        - setWeight: 10
        - pause: {duration: 5m}
        - analysis:
            templates: [{templateName: error-rate}]
        - setWeight: 50
        - pause: {duration: 10m}
---
apiVersion: argoproj.io/v1alpha1
kind: AnalysisTemplate
metadata:
  name: error-rate
spec:
  metrics:
    - name: error-rate
      interval: 1m
      count: 5
      successCondition: result[0] < 0.01
      failureLimit: 1
      provider:
        prometheus:
          address: http://prometheus.monitoring:9090
          query: |
            sum(rate(app_errors_total{app="api"}[2m]))
            / sum(rate(app_requests_total{app="api"}[2m]))
```

Without a traffic router, `setWeight` is approximated with pod counts, as you did by hand. A real analysis must query only the canary's pods (Rollouts can pass their hash into the query) and must treat "no data" as a failure or wait, not as success. A failed analysis aborts and moves traffic back with nobody awake.

## The release checklist

Before:

- The exact image (digest) passed tests in staging.
- Database changes are compatible with the version that runs now. A backup exists and restore was tried.
- The way back is written down: which command, which previous version, who decides.
- Stop numbers are agreed: for example error rate above 1% or slow requests doubled for 5 minutes.
- Config and secrets the new version needs are already in place.

During:

- Change one thing at a time, so a problem points at its cause.
- Watch errors, latency and one business number (orders per minute).
- If a stop number is crossed, roll back first and investigate afterwards.

After:

- Smoke test passed, old version removed only after a quiet period.
- The release is recorded: what, when, who.
- Follow-ups filed: flags to delete, contract step to run.

## Review

```task id=rel-review-kustomize
title: Generate a ConfigMap with a content hash
skill: kustomize
kind: review
text: |
  Without writing a ConfigMap manifest, create a ConfigMap in `default` whose name starts with `review-flags-` and ends in a hash of its content, holding `MODE=canary`. Use the tool built into `kubectl` for it, with a folder `review`.
test: |
  name=$(kubectl get configmap -o name | grep '^configmap/review-flags-' | head -n 1) &&
  [ -n "$name" ] &&
  [ "$(kubectl get $name -o jsonpath='{.data.MODE}')" = "canary" ]
hint: |
  A `kustomization.yaml` with a `configMapGenerator`, applied with `-k`.
solution: |
  mkdir -p review
  printf '%s\n' 'configMapGenerator:' '- name: review-flags' '  literals:' '  - MODE=canary' > review/kustomization.yaml
  kubectl apply -k review
```

## What to remember

- Deploying runs a version. Releasing gives it to users. Strategies separate the two.
- Rolling needs honest readiness probes. Blue-green needs double capacity and switches in seconds. Canary needs traffic and metrics.
- With plain Services a canary's share follows the pod count. Weights need a Gateway or a mesh.
- A failing readiness probe stops a rollout but does not undo it.
- Change schemas by expand, migrate, contract, so the previous version always still works.
- Agree on stop numbers and the way back before you start.

## Go deeper

- [Argo Rollouts: canary strategy](https://argo-rollouts.readthedocs.io/en/stable/features/canary/): the project's documentation. Every canary step and how weights work with and without a traffic router.
- [Argo Rollouts: analysis](https://argo-rollouts.readthedocs.io/en/stable/features/analysis/): how metric checks run in the background or as a step, and what makes a rollout abort.
- [Flagger: deployment strategies](https://docs.flagger.app/usage/deployment-strategies): the Flagger documentation. Canary, A/B, blue-green and traffic mirroring, each with its `Canary` object.
- [HTTP traffic splitting](https://gateway-api.sigs.k8s.io/guides/user-guides/traffic-splitting/): the Gateway API guide. Canary and blue-green by weight, without depending on pod counts.
- [Canarying releases](https://sre.google/workbook/canarying-releases/): a free chapter of Google's Site Reliability Workbook. How to size a canary and which metrics to judge it by.
- [Parallel change](https://martinfowler.com/bliki/ParallelChange.html): a short article on Martin Fowler's site about expand, migrate, contract for any interface.
- [Feature toggles](https://martinfowler.com/articles/feature-toggles.html): a long article on Martin Fowler's site. The kinds of flags and how to keep them from piling up.
