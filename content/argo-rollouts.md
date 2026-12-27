---
summary: Release with blue-green and canary steps that measure the new version, abort by themselves, and work with traffic routers, autoscalers and Argo CD.
time: 110 min
skills: rollouts
---

A Deployment replaces pods as soon as the new ones are **ready**. Ready only means "the probe answered". A version that starts well and then fails one request in five passes every probe and reaches all your users. **Argo Rollouts** adds the missing part: release in steps, **measure** at each step, and go back on your own if the numbers are bad.

After this chapter you can write a Rollout with blue-green or canary steps, send exact shares of traffic to a new version, write an analysis that promotes or aborts, operate a release from the command line, and move a running Deployment to a Rollout.

> [!NOTE]
> Checked against Argo Rollouts 1.11 (release 1.11.0, Helm chart `argo-rollouts` 2.44.2) and its Gateway API plugin 0.18.0 in December 2026. Compare field names with the documentation of your version.

[[release-strategies]] explains the strategies themselves and lets you run blue-green and canary by hand. Here we build what comes after: the decision.

## Why a rolling update is not enough

A rolling update ([[deployments]]) has one gate, readiness, and no memory of how the new version behaves. It cannot:

- stop at 10% and wait;
- send 1% of requests (not pods) to the new version;
- look at error rates and decide;
- go back by itself. `progressDeadlineSeconds` only reports.

**Progressive delivery** means exposing a new version to a growing share of users, with a check between each step and an automatic way back. It is a loop:

```mermaid
flowchart TD
  step["Expose a bit more<br/>weight 5, 20, 50"] --> wait["Let traffic arrive"]
  wait --> measure["Measure the new version<br/>errors, latency"]
  measure --> good{"Good enough?"}
  good -->|"yes"| step
  good -->|"no"| abort["Abort: traffic back<br/>to the old version"]
  good -->|"all steps done"| done["Promote"]
```

The words you need:

| Word | Meaning |
|---|---|
| **stable** | the version that was last fully released |
| **canary** | the new version while it is being judged |
| **promote** | move on to the next step, or make the new version stable |
| **abort** | give up and send everything back to stable |
| **analysis** | the automatic measurement that decides |

## Architecture

Argo Rollouts is a controller in your cluster plus some custom resources ([[operators-crds]]). It does not need Argo CD.

```mermaid
flowchart TD
  you["You or Argo CD"] -->|"apply"| ro["Rollout object"]
  ctl["Argo Rollouts controller"] -->|"watches"| ro
  ctl -->|"creates and scales"| rs["ReplicaSets<br/>stable and canary"]
  ctl -->|"edits selectors"| svc["Services"]
  ctl -->|"edits weights"| router["Traffic router<br/>Gateway, Istio, ALB"]
  ctl -->|"creates"| ar["AnalysisRun"]
  ar -->|"queries"| prom["Metrics, Jobs, web APIs"]
```

| Part | What it is |
|---|---|
| `Rollout` | replaces a Deployment: the same pod template, plus a `strategy` with steps |
| `AnalysisTemplate`, `ClusterAnalysisTemplate` | how to measure, for one namespace or for all |
| `AnalysisRun` | one execution of a template, with its results |
| `Experiment` | short-lived ReplicaSets run side by side for comparison |
| controller | does the work; if it is down, releases stop where they are and pods keep serving |
| kubectl plugin | `kubectl argo rollouts ...`: watch, promote, abort |
| dashboard | the same in a browser, started by the plugin |

A Rollout does what a Deployment does, **and owns its ReplicaSets itself**. It labels each with `rollouts-pod-template-hash`, the fingerprint of the pod template, much as a Deployment uses `pod-template-hash`. That label is how it tells the versions apart in Services and metrics.

```mermaid
flowchart TD
  subgraph d["Deployment"]
    dp["Deployment"] --> drs1["ReplicaSet old"]
    dp --> drs2["ReplicaSet new"]
  end
  subgraph r["Rollout"]
    rp["Rollout"] --> rs1["ReplicaSet stable"]
    rp --> rs2["ReplicaSet canary"]
    rp --> run["AnalysisRun"]
  end
```

### A first Rollout

```yaml file=rollouts/first.yaml local
apiVersion: argoproj.io/v1alpha1
kind: Rollout
metadata:
  name: api
spec:
  replicas: 5
  revisionHistoryLimit: 3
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
        - setWeight: 20
        - pause: {duration: 5m}
        - setWeight: 50
        - pause: {}
```

Everything down to `template` is what you know from a Deployment. The `strategy` is new. The first time you create a Rollout there is no earlier version, so the steps are **skipped** and all pods start at once. Steps run on every later change of the template.

## Blue-green

Blue-green runs a complete second copy and switches all traffic at once. With Rollouts you name two Services, and the controller edits their selectors.

```yaml file=rollouts/bluegreen.yaml local
apiVersion: argoproj.io/v1alpha1
kind: Rollout
metadata:
  name: api
spec:
  replicas: 4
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
  strategy:
    blueGreen:
      activeService: api-active
      previewService: api-preview
      previewReplicaCount: 1
      autoPromotionEnabled: false
      scaleDownDelaySeconds: 300
      prePromotionAnalysis:
        templates: [{templateName: smoke}]
        args:
          - {name: service, value: api-preview}
      postPromotionAnalysis:
        templates: [{templateName: success-rate}]
---
apiVersion: v1
kind: Service
metadata:
  name: api-active
spec:
  selector: {app: api}
  ports: [{port: 80, targetPort: 8080}]
---
apiVersion: v1
kind: Service
metadata:
  name: api-preview
spec:
  selector: {app: api}
  ports: [{port: 80, targetPort: 8080}]
```

| Field | Meaning | Default |
|---|---|---|
| `activeService` | the Service users call. Required | |
| `previewService` | points at the new version before promotion, for tests | none |
| `previewReplicaCount` | run fewer new pods until promotion, to save money | all |
| `autoPromotionEnabled` | switch without waiting for a person | `true` |
| `autoPromotionSeconds` | switch after waiting this long | none |
| `prePromotionAnalysis` | must pass **before** users see the new version | none |
| `postPromotionAnalysis` | watched **after** the switch; failure switches back | none |
| `scaleDownDelaySeconds` | keep the old pods this long after the switch | 30 |
| `abortScaleDownDelaySeconds` | keep the new pods this long after an abort | 30 |

The phases, in order:

```mermaid
sequenceDiagram
  participant C as Controller
  participant N as New ReplicaSet
  participant P as Preview Service
  participant A as Active Service
  C->>P: point at the new hash
  C->>N: create, scale to previewReplicaCount
  Note over N: wait until available
  C->>C: prePromotionAnalysis
  Note over C: pause if autoPromotionEnabled is false
  C->>N: scale to full size
  C->>A: point at the new hash (promotion)
  C->>C: postPromotionAnalysis
  Note over C: old ReplicaSet lives on for scaleDownDelaySeconds
```

And the states of the two Services at each phase:

```mermaid
flowchart LR
  subgraph before["1 preview"]
    a1["active"] --> b1["blue v1"]
    p1["preview"] --> g1["green v2"]
  end
  subgraph after["2 promoted"]
    a2["active"] --> g2["green v2"]
    p2["preview"] --> g2
    b2["blue v1<br/>waits, then 0"]
  end
```

Two points people miss. `scaleDownDelaySeconds` is not only your way back: changing a Service selector takes a moment to reach every node, and old pods must stay until no node sends to them. Keep at least 30 seconds. And post-promotion analysis needs the old pods still there to be a fast way back, so set the delay longer than the analysis. Behind an AWS load balancer the selector switch is not atomic, so prefer canary there ([[eks-networking]]).

### Using the preview

`previewService` is only useful if something calls it. Run automated tests against it in `prePromotionAnalysis`, or give testers a separate host name that routes to it. The preview pods talk to the **same** database and queues as the active ones. A test order placed through preview is a real order, and a preview worker takes real jobs. Give test requests a test account, and do not start consumers in the preview if they would process production messages.

With `previewReplicaCount: 1` the tests are cheap, but a load test against one pod says nothing about the full size. Before the switch the controller scales the new ReplicaSet to the full count and waits until it is available, so the switch itself never lands on a single pod.

To promote by hand:

```sh local
kubectl argo rollouts get rollout api          # Paused, preview ready
kubectl argo rollouts promote api              # switch the active Service
kubectl argo rollouts undo api                 # changed your mind: the old template again
```

While the old ReplicaSet is still scaled up, going back to it is immediate: the controller only moves the selector.

## Canary

A canary strategy is a list of **steps**, run in order.

| Step | What it does |
|---|---|
| `setWeight: 20` | aim for 20% of traffic on the new version |
| `pause: {duration: 5m}` | wait, then continue |
| `pause: {}` | wait until someone promotes |
| `setCanaryScale` | set the number of canary pods independently of the weight (traffic router only) |
| `analysis` | run a measurement and wait for its result |
| `experiment` | run extra ReplicaSets for comparison |
| `setHeaderRoute` | send requests with a certain header to the canary (router only) |
| `setMirrorRoute` | copy requests to the canary and discard the answers (router only) |

```yaml file=rollouts/canary-steps.yaml local
# goes under spec: of a Rollout
strategy:
  canary:
    maxSurge: 1
    maxUnavailable: 0
    steps:
      - setWeight: 10
      - pause: {duration: 5m}
      - analysis:
          templates: [{templateName: success-rate}]
      - setWeight: 30
      - pause: {duration: 10m}
      - setWeight: 60
      - pause: {duration: 10m}
```

After the last step the canary is promoted: it gets 100% and becomes stable. A canary with **no steps** behaves like a rolling update using `maxSurge` and `maxUnavailable`.

```mermaid
stateDiagram-v2
  [*] --> Progressing: template changed
  Progressing --> Paused: pause step
  Paused --> Progressing: time over or promote
  Progressing --> Healthy: all steps done
  Progressing --> Degraded: analysis failed or aborted
  Paused --> Degraded: abort
  Degraded --> Progressing: retry
```

### What a weight means without a router

A plain Service spreads connections over **pods**. Without a traffic router, the controller can only approximate a weight by choosing how many pods of each version run.

| replicas | `setWeight` | canary pods | stable pods | real share |
|---|---|---|---|---|
| 10 | 10 | 1 | 9 | 10% |
| 10 | 41 | 4 | 6 | 40% |
| 5 | 10 | 1 | 4 | 20% |
| 2 | 5 | 1 | 1 or 2 | 33% to 50% |

The controller rounds so that the weight is best approximated, and at least one canary pod runs for any weight above zero. Small replica counts make small canaries impossible. Also, one user can hit the old version on one request and the new one on the next.

### With a traffic router

A **traffic router** is something that can split requests by percentage: a Gateway, an ingress controller, a load balancer or a service mesh. Then weights are exact and have nothing to do with pod counts. You give the Rollout two Services, `stableService` and `canaryService`; the controller points each at one ReplicaSet and tells the router how to divide the requests.

```mermaid
flowchart LR
  users["Clients"] --> route["Router<br/>95 / 5"]
  route -->|"95%"| ss["stable Service"]
  route -->|"5%"| cs["canary Service"]
  ss --> s["10 stable pods"]
  cs --> c["1 canary pod"]
  ctl["Controller"] -.->|"sets the weights"| route
```

With a router the stable ReplicaSet **stays at full size** during the release, so that an abort can send everything back at once. That costs extra pods. `dynamicStableScale: true` shrinks stable as the weight moves, at the price of a slower way back.

| Router | How the Rollout names it | What the controller edits |
|---|---|---|
| Gateway API (plugin) | `plugins: argoproj-labs/gatewayAPI` | weights in an `HTTPRoute` |
| NGINX Ingress | `nginx: {stableIngress: ...}` | a second canary `Ingress` with annotations |
| Istio | `istio: {virtualService: ...}` | a `VirtualService` (and optionally a `DestinationRule`) |
| AWS Load Balancer Controller | `alb: {ingress: ..., servicePort: ...}` | a weighted action on the `Ingress` |
| Traefik | `traefik: {weightedTraefikServiceName: ...}` | a `TraefikService` |

The Ingress NGINX project of the Kubernetes community has been retired, so choose a maintained controller for new work ([[ingress-gateway]]). New traffic routers are added as **plugins**, and the Gateway API plugin is the one that covers many implementations (Envoy Gateway, Cilium, Traefik, kgateway and more). Plugins are a beta feature of Argo Rollouts with a stable interface.

```yaml file=rollouts/gateway-canary.yaml local
# goes under spec: of a Rollout
strategy:
  canary:
    stableService: api-stable
    canaryService: api-canary
    trafficRouting:
      managedRoutes:
        - name: by-header
      plugins:
        argoproj-labs/gatewayAPI:
          namespace: default
          httpRoutes:
            - name: api
              useHeaderRoutes: true
    steps:
      - setCanaryScale: {replicas: 1}
      - setHeaderRoute:
          name: by-header
          match:
            - headerName: X-Canary
              headerValue: {exact: "yes"}
      - pause: {}                 # testers only, 0% of real users
      - setHeaderRoute: {name: by-header}     # no match: remove it
      - setCanaryScale: {matchTrafficWeight: true}
      - setWeight: 10
      - pause: {duration: 10m}
      - setWeight: 50
      - pause: {duration: 10m}
```

**Header routing** sends marked requests, for example from your test team, to the canary while everyone else stays on stable. Every header route you use must be listed in `managedRoutes`; the controller creates and removes them. It works with Istio, ALB, APISIX and the Gateway API plugin (which needs a recent Gateway API version).

**Mirroring** (`setMirrorRoute`, supported with Istio) copies a percentage of requests to the canary and throws its answers away. Users are not affected, but writes happen twice, so mirror only requests that are safe to repeat ([[release-strategies]]).

> [!TRAP]
> Do not let `setCanaryScale` and `setWeight` drift apart. `setCanaryScale: {replicas: 1}` followed by `setWeight: 90` sends 90% of traffic to one pod. Set `matchTrafficWeight: true` to return to the normal behaviour.

## Analysis

An **AnalysisTemplate** says what to measure and what counts as good. The Rollout creates an **AnalysisRun** from it.

```yaml file=rollouts/analysis-success-rate.yaml local
apiVersion: argoproj.io/v1alpha1
kind: AnalysisTemplate
metadata:
  name: success-rate
spec:
  args:
    - name: namespace
    - name: canary-hash
  metrics:
    - name: success-rate
      initialDelay: 45s
      interval: 30s
      count: 5
      successCondition: len(result) > 0 && !isNaN(result[0]) && result[0] >= 0.95
      failureLimit: 1
      consecutiveErrorLimit: 4
      provider:
        prometheus:
          address: http://prometheus-server.monitoring.svc:80
          query: |
            sum(rate(http_request_duration_seconds_count{
              namespace="{{args.namespace}}",
              rollouts_pod_template_hash="{{args.canary-hash}}",
              path="root", status!~"5.."}[1m]))
            /
            sum(rate(http_request_duration_seconds_count{
              namespace="{{args.namespace}}",
              rollouts_pod_template_hash="{{args.canary-hash}}",
              path="root"}[1m]))
```

The query, from the inside out ([[observability]] explains PromQL):

1. `http_request_duration_seconds_count` counts requests, with labels for the path and the status code. Our lab application (`podinfo`) serves it.
2. `rollouts_pod_template_hash="..."` keeps **only the canary's pods**. This is the most important part. A query over all pods hides a bad canary behind a healthy stable version: 5% of traffic failing completely still looks like 95% success.
3. `path="root"` keeps user requests and leaves out health checks, which succeed even when the application is broken.
4. `rate(...[1m])` turns the counter into requests per second over the last minute.
5. The first sum counts requests that did not end in a server error (`status!~"5.."`), the second counts all. The result is a number between 0 and 1.

| Field | Meaning |
|---|---|
| `interval`, `count` | measure every so often, this many times |
| `initialDelay` | wait first, so that metrics for the new pods exist |
| `successCondition`, `failureCondition` | expressions on `result` |
| `failureLimit` | how many failed measurements are tolerated (default 0) |
| `consecutiveErrorLimit` | how many times in a row the provider may be unreachable (default 4) |
| `inconclusiveLimit` | how many unclear results are tolerated (default 0) |
| `consecutiveSuccessLimit` | require this many successes in a row |
| `dryRun` | (in the spec of the template) measure and report, without affecting the release |

Each measurement is **Successful**, **Failed**, **Inconclusive** or **Error**. If only a `successCondition` is given, anything else fails. If both conditions are given and neither is true, it is **Inconclusive**: the Rollout **pauses** and waits for a person. A failed run **aborts** the Rollout. An error means the measurement could not be taken at all.

```mermaid
stateDiagram-v2
  [*] --> Running: AnalysisRun created
  Running --> Successful: all good enough
  Running --> Failed: over failureLimit
  Running --> Inconclusive: neither condition
  Running --> Error: provider unreachable
  Successful --> [*]: rollout continues
  Failed --> [*]: rollout aborts
  Inconclusive --> [*]: rollout pauses
  Error --> [*]: rollout aborts
```

> [!TRAP]
> **No data is the dangerous case.** A canary that receives no requests produces an empty result or 0 divided by 0. Decide what that means, and write it down in the condition. `len(result) > 0 && !isNaN(result[0]) && ...` treats silence as failure. Also make sure there is traffic: an analysis at 1% at three in the night may see ten requests.

### Step analysis and background analysis

- **Step analysis**: an `analysis` item in `steps`. The rollout waits until the run ends. Use it for a gate: "do not pass 10% until this is good".
- **Background analysis**: `strategy.canary.analysis`. It runs beside the steps and can abort at any moment. Use it to watch the whole release. `startingStep` delays it until the canary receives real traffic.

```yaml file=rollouts/background.yaml local
# goes under spec: of a Rollout
strategy:
  canary:
    analysis:
      templates: [{templateName: success-rate}]
      startingStep: 1
      args:
        - name: namespace
          valueFrom: {fieldRef: {fieldPath: metadata.namespace}}
        - name: canary-hash
          valueFrom: {podTemplateHashValue: Latest}
    steps:
      - setWeight: 20
      - pause: {duration: 5m}
      - setWeight: 50
      - pause: {duration: 5m}
```

A background run without `count` continues until the rollout ends. A step run with `count: 0` never runs, so give step metrics a count or none.

`podTemplateHashValue: Latest` is the canary's hash, `Stable` the old one. A template that uses both can compare the two versions **over the same minutes**, which is fairer than a fixed number.

### Other providers

Prometheus is one provider. There are others for Datadog, New Relic, CloudWatch and more, plus two general ones.

```yaml file=rollouts/analysis-job-web.yaml local
apiVersion: argoproj.io/v1alpha1
kind: ClusterAnalysisTemplate
metadata:
  name: smoke
spec:
  args:
    - name: service
  metrics:
    - name: smoke-test
      provider:
        job:
          spec:
            backoffLimit: 0
            template:
              spec:
                restartPolicy: Never
                containers:
                  - name: test
                    image: busybox:1.37
                    command: ["wget", "-qO-", "-T", "5", "http://{{args.service}}/"]
    - name: orders-ok
      successCondition: result >= 0.99
      provider:
        web:
          url: http://checks.internal.example.com/orders/ratio
          jsonPath: "{$.ratio}"
```

A **Job** metric succeeds when the Job ends with exit code 0. It is the simplest way to run your own tests. A Job whose image cannot be pulled becomes Inconclusive and pauses the release. A **web** metric calls a URL and judges the answer. A **ClusterAnalysisTemplate** is shared by all namespaces; a Rollout refers to it with `clusterScope: true`.

Tokens for a provider come from a Secret through `args[].valueFrom.secretKeyRef`, never as literal text in the template.

## Designing a release that can decide

The YAML is the easy part. The quality of a progressive release depends on four choices.

### What to measure

Start with what a user would notice: the share of failed requests and the latency. Add one number about the business if a bad release could succeed technically and still hurt, for example orders completed per minute. Leave out causes such as CPU or memory: a new version may use more of both and be perfectly good.

A latency gate uses the histogram from [[observability]]. It takes the 99th percentile of the canary:

```yaml file=rollouts/analysis-latency.yaml local
# goes under spec.metrics of an AnalysisTemplate that has the same two args
- name: p99-latency
  interval: 30s
  count: 5
  successCondition: len(result) > 0 && !isNaN(result[0]) && result[0] < 0.5
  failureLimit: 1
  provider:
    prometheus:
      address: http://prometheus-server.monitoring.svc:80
      query: |
        histogram_quantile(0.99, sum by (le) (
          rate(http_request_duration_seconds_bucket{
            namespace="{{args.namespace}}",
            rollouts_pod_template_hash="{{args.canary-hash}}",
            path="root"}[1m])))
```

### A fixed limit or a comparison

| Judge against | Example | Good | Weak |
|---|---|---|---|
| a fixed limit | success at least 99% | simple, easy to explain | a bad day of a dependency fails good releases |
| the stable version, same minutes | canary errors no more than stable errors plus 1 point | cancels out outside trouble | two queries, more to get wrong |
| a baseline copy of stable, started together with the canary | canary against baseline | fair: both are new, with cold caches | costs extra pods |

A fixed limit is the right start. Move to a comparison when good releases are aborted for reasons that have nothing to do with them.

For the third row, an `experiment` step starts short-lived ReplicaSets from the stable and the new template at the same time and passes their hashes to an analysis:

```yaml file=rollouts/experiment-step.yaml local
# goes under spec.strategy.canary of a Rollout
steps:
  - experiment:
      duration: 30m
      templates:
        - {name: baseline, specRef: stable}
        - {name: canary, specRef: canary}
      analyses:
        - name: compare
          templateName: compare-error-rate
          args:
            - name: baseline-hash
              value: "{{templates.baseline.podTemplateHash}}"
            - name: canary-hash
              value: "{{templates.canary.podTemplateHash}}"
```

Without a traffic router the experiment pods receive no user traffic unless a Service selects them, so give them load or give the step a `weight` (router only).

### How long and how much

A measurement is only as good as the number of requests behind it. A rough rule: to notice an error rate of 1% you need at least a few hundred requests in the window, because with 50 requests the expected number of errors is half of one.

| Traffic of the service | 5% canary receives | Time to see 500 requests |
|---|---|---|
| 1000 requests per second | 50 per second | 10 seconds |
| 20 per second | 1 per second | about 8 minutes |
| 1 per second | 1 every 20 seconds | almost 3 hours |

For a quiet service a canary proves little. Use a larger first step, a longer pause, synthetic test traffic, or a blue-green release with a thorough pre-promotion test.

Also think about **when** a fault shows. Errors at start appear in seconds. A memory leak, a full connection pool or a daily batch may need hours. Short steps catch the first kind only.

### A sensible default

Start with three gates: weight 5 for 5 minutes, then 25 for 10 minutes, then 50 for 10 minutes, each watching errors and latency. After full promotion, keep your ordinary alerts in view for an hour. Few steps with long enough windows are better than many short ones. A release that takes three hours will be skipped with `promote --full` when somebody is in a hurry.

### Labels for your dashboards

To draw stable and canary as separate lines, ask the controller to label their pods for as long as each has that role:

```yaml file=rollouts/metadata.yaml local
# goes under spec.strategy.canary of a Rollout
stableMetadata:
  labels: {role: stable}
canaryMetadata:
  labels: {role: canary}
```

These labels change at promotion, so never use them in a selector. Blue-green has `activeMetadata` and `previewMetadata`.

## Be the controller yourself

The browser cluster has no Argo Rollouts and no Prometheus. You will play the controller: keep two Deployments behind the Services, follow a written step list, run the measurement as a Job (that is exactly Rollouts' Job provider), and decide.

```setup
title: Start with a clean cluster
text: This deletes everything in the browser cluster, so the commands below behave as shown.
reset: true
```

The release plan, which a Rollout would hold in its `steps`:

| Step | stable pods | canary pods | Gate to pass |
|---|---|---|---|
| 0 | 5 | 0 | |
| 1: weight 20 | 4 | 1 | success rate of the canary at least 95% |
| 2: weight 40 | 3 | 2 | the same |
| 3: promote | 5 (new version) | 0 | |

The application is called `api`. It calls a second service, `orders`. `api` (all pods) is what users call; `api-canary` selects only the new pods, like the `canaryService` of a Rollout.

```yaml file=shop.yaml apply
apiVersion: apps/v1
kind: Deployment
metadata:
  name: orders
spec:
  replicas: 1
  selector:
    matchLabels: {app: orders}
  template:
    metadata:
      labels: {app: orders}
    spec:
      containers:
      - name: app
        image: bootcamp/app:v1
        resources: {limits: {memory: 48Mi}}
---
apiVersion: v1
kind: Service
metadata:
  name: orders
spec:
  selector: {app: orders}
  ports: [{port: 80, targetPort: 8080}]
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: api-stable
spec:
  replicas: 5
  selector:
    matchLabels: {app: api, track: stable}
  template:
    metadata:
      labels: {app: api, track: stable}
    spec:
      containers:
      - name: app
        image: bootcamp/app:v1
        env:
        - {name: BACKEND_URL, value: "http://orders"}
        readinessProbe:
          httpGet: {path: /readyz, port: 8080}
          periodSeconds: 2
        resources: {limits: {memory: 48Mi}}
---
apiVersion: v1
kind: Service
metadata:
  name: api
spec:
  selector: {app: api}
  ports: [{port: 80, targetPort: 8080}]
---
apiVersion: v1
kind: Service
metadata:
  name: api-canary
spec:
  selector: {app: api, track: canary}
  ports: [{port: 80, targetPort: 8080}]
---
apiVersion: v1
kind: Pod
metadata:
  name: client
spec:
  containers:
  - name: client
    image: busybox:1.37
    command: ["sleep", "3600"]
```

The path `/call` of the demo app calls its `BACKEND_URL` and shows the answer. It fails when the backend cannot be reached.

```sh run
kubectl rollout status deploy/orders --timeout=90s
kubectl rollout status deploy/api-stable --timeout=90s
kubectl wait --for=condition=Ready pod/client --timeout=60s
kubectl exec client -- wget -qO- http://api/call
```

### Step 1: a canary that looks healthy

The new version is `v2`. It has a mistake that no probe will find: it calls `orders-v2`, a service that does not exist.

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
        env:
        - {name: BACKEND_URL, value: "http://orders-v2"}
        readinessProbe:
          httpGet: {path: /readyz, port: 8080}
          periodSeconds: 2
        resources: {limits: {memory: 48Mi}}
```

```predict
The canary calls a service that does not exist. Will the canary pod become ready?
---
Yes. The readiness path `/readyz` only says that the program runs. A rolling update would carry on and replace every pod.
```

```sh run
kubectl scale deploy api-stable --replicas=4
kubectl apply -f canary.yaml
kubectl rollout status deploy/api-canary --timeout=90s
kubectl get pods -l app=api -L track
```

Open **Visualize**: the Service `api` now reaches five pods, one of them new, and `api-canary` reaches only that one.

### Measure

The first idea is to measure what users see. Make 30 calls to `api` and count the successes.

```predict
One pod of five is broken. Roughly what success rate will 30 calls to `api` show? And the same 30 calls to `api-canary`?
---
About 80% through `api`, and 0% through `api-canary`. If the canary had only 1% of traffic, the overall figure would look fine while every canary request failed. Judge the canary alone.
```

```sh run
kubectl exec client -- sh -c 'n=0; for i in $(seq 1 30); do wget -qO- -T 3 http://api/call >/dev/null 2>&1 && n=$((n+1)); done; echo "all pods: $n of 30"'
kubectl exec client -- sh -c 'n=0; for i in $(seq 1 30); do wget -qO- -T 3 http://api-canary/call >/dev/null 2>&1 && n=$((n+1)); done; echo "canary only: $n of 30"'
```

```output
all pods: 24 of 30
canary only: 0 of 30
```

Your first number varies, because each call picks a pod at random.

Now write the measurement down so that a machine can repeat it. This Job is your **AnalysisRun**: it calls the canary 30 times, computes the success rate and ends with exit code 0 only if it is at least `MIN` percent.

```yaml file=analysis.yaml
apiVersion: batch/v1
kind: Job
metadata:
  name: analysis
spec:
  backoffLimit: 0
  template:
    spec:
      restartPolicy: Never
      containers:
      - name: analysis
        image: bootcamp/app:v1
        env:
        - {name: TARGET, value: "http://api-canary/call"}
        - {name: MIN, value: "95"}
        command: ["sh", "-c"]
        args:
        - |
          n=0
          for i in $(seq 1 30); do
            wget -qO- -T 3 $TARGET >/dev/null 2>&1 && n=$((n+1))
          done
          rate=$((n * 100 / 30))
          echo "success rate ${rate}% (${n} of 30), needed ${MIN}%"
          [ $rate -ge $MIN ]
        resources: {limits: {memory: 48Mi}}
```

```sh run
kubectl apply -f analysis.yaml
kubectl wait --for=condition=Failed job/analysis --timeout=90s
kubectl logs job/analysis
kubectl get job analysis
```

```output
success rate 0% (0 of 30), needed 95%
NAME       STATUS   COMPLETIONS   DURATION   AGE
analysis   Failed   0/1           2s         2s
```

The gate failed. Prometheus would reach the same answer from the counters every pod keeps. Read them directly:

```sh run
for p in $(kubectl get pods -l app=api,track=canary -o jsonpath='{.items[*].status.podIP}'); do wget -qO- http://$p:8080/metrics | grep '^app_'; done
```

`app_errors_total` divided by `app_requests_total` is the error rate of the canary pod: the same calculation as the PromQL query above, done by eye.

```task id=rollouts-abort
title: Abort the release
text: |
  The analysis failed. Do what the controller would do: remove the canary and give all five places back to the stable version.
test: |
  [ "$(kubectl get deploy api-canary -o jsonpath='{.spec.replicas}')" = "0" ] && [ "$(kubectl get deploy api-stable -o jsonpath='{.spec.replicas}')" = "5" ] && [ "$(kubectl get deploy api-stable -o jsonpath='{.status.readyReplicas}')" = "5" ]
hint: |
  Two `kubectl scale` commands.
solution: |
  kubectl scale deploy api-canary --replicas=0
  kubectl scale deploy api-stable --replicas=5
  kubectl rollout status deploy/api-stable --timeout=90s
```

After an abort the pod template still holds the bad version. In Rollouts the object is then **Degraded**: the cluster serves the old version, while the desired state still says the new one. Someone has to fix the version, not only the traffic.

### Fix and release

The fix is a new template for the canary, calling the right service.

```yaml file=canary-fixed.yaml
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
        env:
        - {name: BACKEND_URL, value: "http://orders"}
        readinessProbe:
          httpGet: {path: /readyz, port: 8080}
          periodSeconds: 2
        resources: {limits: {memory: 48Mi}}
```

A Job cannot be changed after creation, so delete the old run first. Rollouts creates a new AnalysisRun for each gate for the same reason.

```sh run
kubectl scale deploy api-stable --replicas=4
kubectl apply -f canary-fixed.yaml
kubectl rollout status deploy/api-canary --timeout=90s
kubectl delete job analysis
kubectl apply -f analysis.yaml
kubectl wait --for=condition=Complete job/analysis --timeout=90s
kubectl logs job/analysis
```

The gate passes. Go to step 2 and measure again.

```sh run
kubectl scale deploy api-stable --replicas=3
kubectl scale deploy api-canary --replicas=2
kubectl rollout status deploy/api-canary --timeout=90s
kubectl delete job analysis
kubectl apply -f analysis.yaml
kubectl wait --for=condition=Complete job/analysis --timeout=90s
kubectl logs job/analysis
```

### How the controller really tells versions apart

You labelled the pods `track: stable` and `track: canary` by hand. Rollouts needs no such labels: it **adds the pod-template-hash to the Service selector**. A Deployment has the same kind of hash, so you can do it.

```sh run
HASH=$(kubectl get pods -l app=api,track=canary -o jsonpath='{.items[0].metadata.labels.pod-template-hash}'); echo $HASH
kubectl patch svc api-canary -p "{\"spec\":{\"selector\":{\"pod-template-hash\":\"$HASH\"}}}"
kubectl get svc api-canary -o jsonpath='{.spec.selector}'; echo
kubectl get endpointslices -l kubernetes.io/service-name=api-canary
```

The Service now selects exactly the pods of that one template. Rollouts does this with its own label, `rollouts-pod-template-hash`, on `stableService`, `canaryService`, `activeService` and `previewService`. Take the key out again (`null` removes it in a merge patch), so that the next release can use the Service:

```sh run
kubectl patch svc api-canary -p '{"spec":{"selector":{"pod-template-hash":null}}}'
```

To finish the release, the stable Deployment takes the new template and the canary goes away.

```yaml file=stable-v2.yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: api-stable
spec:
  replicas: 5
  selector:
    matchLabels: {app: api, track: stable}
  template:
    metadata:
      labels: {app: api, track: stable}
    spec:
      containers:
      - name: app
        image: bootcamp/app:v2
        env:
        - {name: BACKEND_URL, value: "http://orders"}
        readinessProbe:
          httpGet: {path: /readyz, port: 8080}
          periodSeconds: 2
        resources: {limits: {memory: 48Mi}}
```

```task id=rollouts-promote
title: Promote version 2
text: |
  The canary passed both gates. Make version 2 the stable version with five ready pods, and remove the canary. Keep this order: the new stable pods must be ready before the canary goes.
test: |
  [ "$(kubectl get deploy api-stable -o jsonpath='{.spec.template.spec.containers[0].image}')" = "bootcamp/app:v2" ] && [ "$(kubectl get deploy api-stable -o jsonpath='{.status.updatedReplicas}')" = "5" ] && [ "$(kubectl get deploy api-stable -o jsonpath='{.status.availableReplicas}')" = "5" ] && [ "$(kubectl get deploy api-canary -o jsonpath='{.spec.replicas}')" = "0" ]
hint: |
  `stable-v2.yaml` holds the new stable Deployment.
solution: |
  kubectl apply -f stable-v2.yaml
  kubectl rollout status deploy/api-stable --timeout=90s
  kubectl scale deploy api-canary --replicas=0
```

### The next release arrives

Another release is shipped. You do not know whether it is good.

```sh run
kubectl scale deploy api-stable --replicas=4
kubectl set env deploy/api-canary MESSAGE=release-3 BACKEND_URL=http://orders-v3
kubectl scale deploy api-canary --replicas=1
kubectl rollout status deploy/api-canary --timeout=90s
```

```yaml file=analysis-release3.yaml
apiVersion: batch/v1
kind: Job
metadata:
  name: analysis-release3
spec:
  backoffLimit: 0
  template:
    spec:
      restartPolicy: Never
      containers:
      - name: analysis
        image: bootcamp/app:v1
        command: ["sh", "-c"]
        args:
        - |
          n=0
          for i in $(seq 1 30); do
            wget -qO- -T 3 http://api-canary/call >/dev/null 2>&1 && n=$((n+1))
          done
          echo "success ${n} of 30"
          [ $n -ge 29 ]
        resources: {limits: {memory: 48Mi}}
```

```task id=rollouts-decide
title: Judge release 3 and act
text: |
  Measure the canary with `analysis-release3.yaml`, read the result, and do what it calls for. When you are done, the decision must be visible in the cluster: the measurement exists, and traffic is where it belongs.
test: |
  [ "$(kubectl get job analysis-release3 -o jsonpath='{.status.failed}')" = "1" ] && [ "$(kubectl get deploy api-canary -o jsonpath='{.spec.replicas}')" = "0" ] && [ "$(kubectl get deploy api-stable -o jsonpath='{.status.readyReplicas}')" = "5" ]
hint: |
  Apply the file, wait, read the log with `kubectl logs job/analysis-release3`, then abort or promote.
solution: |
  kubectl apply -f analysis-release3.yaml
  kubectl wait --for=condition=Failed job/analysis-release3 --timeout=90s
  kubectl logs job/analysis-release3
  kubectl scale deploy api-canary --replicas=0
  kubectl scale deploy api-stable --replicas=5
  kubectl rollout status deploy/api-stable --timeout=90s
```

You have now done everything the controller does: scale two sets of pods, point Services, measure the new one only, and decide. The controller does it at any hour, the same way every time.

## Operating a rollout

On your machine, the plugin is your main tool. Install it with Homebrew (`brew install argoproj/tap/kubectl-argo-rollouts`) or from the [releases page](https://github.com/argoproj/argo-rollouts/releases).

```sh local
kubectl argo rollouts get rollout api --watch         # live tree: steps, pods, analysis
kubectl argo rollouts set image api api=registry.example.com/shop/api:1.4.3
kubectl argo rollouts promote api                     # continue past a pause
kubectl argo rollouts promote api --full              # skip all remaining steps and analysis
kubectl argo rollouts abort api                       # back to stable now
kubectl argo rollouts retry rollout api               # try the aborted version again
kubectl argo rollouts undo api --to-revision=2        # put an earlier template back
kubectl argo rollouts pause api
kubectl argo rollouts restart api                     # replace all pods, no new version
kubectl argo rollouts lint -f rollout.yaml            # check a manifest before applying
kubectl argo rollouts dashboard                       # web UI on localhost:3100
```

| Command | What changes |
|---|---|
| `abort` | traffic goes to stable; the template still says the new version; status Degraded |
| `retry` | starts the same version again from step 1 |
| `undo` | changes the template back (a normal change, or a fast one inside the rollback window) |
| `promote --full` | releases without any further checking. An emergency tool |

What an aborted rollout looks like:

```mermaid
flowchart TD
  a["analysis fails"] --> b["weight 0 on canary<br/>stable serves all"]
  b --> c["canary pods removed<br/>after 30 seconds"]
  c --> d["status Degraded<br/>message RolloutAborted"]
  d --> e{"next?"}
  e -->|"fix the template"| f["new rollout from step 1"]
  e -->|"it was a fluke"| g["retry"]
  e -->|"put the old template back"| h["Healthy"]
```

Without a traffic router, abort is a rolling update back to stable and takes as long as pods take to start. With a router the stable pods are still there, and the switch is immediate.

**Rollback windows.** Normally, going back to an older template runs all the steps again, which is not what you want in an incident. With `spec.rollbackWindow.revisions: 3`, a return to one of the last three revisions skips steps and analysis. It applies to both strategies. Set `revisionHistoryLimit` at least as high.

**Restart and progress.** `progressDeadlineSeconds` (600) marks a stuck rollout; with `progressDeadlineAbort: true` it also aborts.

### Who may promote

A promotion is a change to the Rollout object, so Kubernetes RBAC decides who may do it ([[rbac]]). The standard installation adds Rollout permissions to the built-in `view`, `edit` and `admin` roles, so anyone with `edit` in a namespace can promote or skip checks. If releases need a second person, give most people `view` and a small group or a pipeline the right to patch `rollouts` and `rollouts/status`.

### Looking after the controller

The controller is one more thing to run.

- Run two replicas. Leader election is on by default: one works, the other waits.
- The chart and the manifests install **CustomResourceDefinitions**. Upgrade them together with the controller, and read the release notes first.
- Keep the plugin version of the kubectl command close to the controller's version.
- If the controller is down during a release, the release waits at its current step with its current weights. Nothing is lost, and nothing is aborted either, so alert on it.

The controller serves Prometheus metrics on port 8090:

| Metric | Use it to |
|---|---|
| `rollout_info` | alert on a rollout whose phase stays `Degraded` or `Paused` too long |
| `rollout_info_replicas_unavailable` | see pods missing during a release |
| `analysis_run_info` | count failed, inconclusive and errored runs |
| `rollout_reconcile_error` | find a controller that cannot do its work |
| `rollout_duration_seconds` | learn how long releases really take |

## Living with other tools

### HPA

A HorizontalPodAutoscaler ([[autoscaling]]) can target a Rollout directly, because a Rollout has the same `scale` interface as a Deployment.

```yaml file=rollouts/hpa.yaml local
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: api
spec:
  scaleTargetRef:
    apiVersion: argoproj.io/v1alpha1
    kind: Rollout
    name: api
  minReplicas: 4
  maxReplicas: 20
  metrics:
    - type: Resource
      resource:
        name: cpu
        target: {type: Utilization, averageUtilization: 70}
```

The HPA sets the total; the controller divides it between stable and canary. Two cautions. The HPA averages over both versions, so a canary that burns CPU makes the whole application scale. And with a router you can pin the canary with `setCanaryScale`, so that only stable follows the load.

### Argo CD

[[argo-cd]] applies the Rollout like any object and understands its health: `Progressing` while pods change, `Suspended` at a pause, `Degraded` when aborted. You can promote and abort from the Argo CD UI.

Two settings are needed:

- Remove `replicas` from Git if an HPA owns it.
- The controller edits Service selectors and route weights, so tell Argo CD not to fight it.

```yaml file=rollouts/argocd-ignore.yaml local
# goes under spec: of the Application
ignoreDifferences:
  - group: gateway.networking.k8s.io
    kind: HTTPRoute
    jqPathExpressions:
      - .spec.rules[].backendRefs[].weight
syncPolicy:
  syncOptions:
    - RespectIgnoreDifferences=true
```

Header routes add whole rules to the route; ignore those by name, as the plugin's documentation shows.

An abort does **not** change Git. The application is Degraded and Synced: the cluster was asked for the new version and refused it. Fix forward, or revert the commit. Do not use `argocd app rollback` for this.

```mermaid
sequenceDiagram
  participant G as Git
  participant A as Argo CD
  participant R as Rollouts
  G->>A: new image
  A->>R: apply Rollout
  R->>R: steps and analysis
  R-->>A: aborted: Degraded
  A-->>G: (nothing is written)
  G->>A: revert or fix commit
  A->>R: apply
  R-->>A: Healthy
```

### Service meshes

With Istio, weights live in a `VirtualService`, either between two Services (host-level) or between two subsets of one Service (subset-level, with a `DestinationRule`). A mesh also gives the metrics for analysis without changing your code, and it splits traffic **between services** inside the cluster, where an ingress cannot. See [[service-mesh]].

```yaml file=rollouts/istio.yaml local
# goes under spec.strategy.canary of a Rollout
trafficRouting:
  istio:
    virtualService:
      name: api
      routes: [primary]
```

### Notifications

The controller sends messages through the same notifications engine as Argo CD. Configure services and templates in `argo-rollouts-notification-configmap` (a ready set is published as `notifications-install.yaml`) and subscribe on the Rollout:

```yaml file=rollouts/notify.yaml local
# goes under metadata: of a Rollout
annotations:
  notifications.argoproj.io/subscribe.on-rollout-aborted.slack: shop-alerts
  notifications.argoproj.io/subscribe.on-rollout-completed.slack: shop-releases
```

## Install and try it on your machine

The folder `lab/rollouts` installs, on kind: Argo Rollouts with the Gateway API plugin, Envoy Gateway as the router, and Prometheus. The application is `podinfo`, a small open-source demo service that exports request metrics and can be told to fail at random.

```sh local
cd lab/rollouts
./install.sh
kubectl apply -f app/
kubectl argo rollouts get rollout api --watch
```

The controller alone, without the chart:

```sh local
kubectl create namespace argo-rollouts
kubectl apply -n argo-rollouts -f https://github.com/argoproj/argo-rollouts/releases/download/v1.11.0/install.yaml
```

The plugin is registered in the chart values:

```yaml file=rollouts/values-rollouts.yaml local
controller:
  trafficRouterPlugins:
    - name: argoproj-labs/gatewayAPI
      location: https://github.com/argoproj-labs/rollouts-plugin-trafficrouter-gatewayapi/releases/download/v0.18.0/gatewayapi-plugin-linux-arm64
```

Use `linux-amd64` on an Intel or AMD machine; `install.sh` picks it for you. The controller downloads the file when it starts and **does not start if it cannot**. In production, copy the plugin into the image or mount it from your own place, and set its `sha256`.

Then send traffic and release a bad version:

```sh local
# terminal 1: a way in
kubectl -n envoy-gateway-system port-forward \
  "$(kubectl -n envoy-gateway-system get svc -l gateway.envoyproxy.io/owning-gateway-name=shop -o name)" 8888:80
# terminal 2: users
while true; do curl -s -o /dev/null -w '%{http_code} ' http://localhost:8888/; sleep 0.2; done
# terminal 3: a release that fails about one request in three
kubectl apply -f bad-release.yaml
kubectl argo rollouts get rollout api --watch
```

You should see the canary get its share, the AnalysisRun measure it, and the rollout abort by itself.

## Moving from a Deployment

You can change the manifest, or point a Rollout at the Deployment.

**Convert the manifest.** Change `apiVersion` to `argoproj.io/v1alpha1`, `kind` to `Rollout`, and replace `strategy`. Then delete the Deployment **after** the Rollout's pods are ready: a Rollout does not adopt a Deployment's pods, so both sets run side by side for a while, both behind the Service.

**`workloadRef`.** Keep the Deployment as the place where the pod template lives, and let a Rollout manage the pods.

```yaml file=rollouts/workload-ref.yaml local
apiVersion: argoproj.io/v1alpha1
kind: Rollout
metadata:
  name: api
spec:
  replicas: 5
  selector:
    matchLabels: {app: api}
  workloadRef:
    apiVersion: apps/v1
    kind: Deployment
    name: api
    scaleDown: progressively
  strategy:
    canary:
      steps:
        - setWeight: 20
        - pause: {duration: 5m}
```

`scaleDown` says when the Deployment's own pods go: `never`, `onsuccess` (after the Rollout is healthy) or `progressively` (as the Rollout scales up). You then release by editing the **Deployment's** template. It is a gentle step, useful when a chart you do not control produces the Deployment.

```mermaid
flowchart TD
  a["Deployment serving"] --> b["create Rollout with workloadRef<br/>both run, capacity doubles"]
  b --> c["Rollout healthy"]
  c --> d["Deployment scaled to 0"]
  d --> e["release by editing the template"]
```

Update the things that pointed at the Deployment: the HPA target, the Argo CD application, dashboards and runbooks. PodDisruptionBudgets and Services select pods by label and keep working.

A sensible path: convert with steps and pauses only, then add analysis in `dryRun` mode, watch its verdicts for a few releases, and only then let it decide.

## Flagger

[Flagger](https://flagger.app/) is the other common tool. Differences that matter:

| | Argo Rollouts | Flagger |
|---|---|---|
| What you write | a `Rollout` instead of a Deployment | a `Canary` beside your Deployment |
| What it creates | ReplicaSets | a `-primary` copy of the Deployment and Services |
| Steps | an explicit list | a rule: add `stepWeight` every interval up to `maxWeight` |
| Manual control | promote, abort, a UI | mostly automatic; webhooks for gates |
| Fits with | Argo CD | Flux (same ecosystem, though both work anywhere) |
| Without a traffic router | yes, by pod ratio | blue-green style; weighted canary needs a router or mesh |

Choose Rollouts when people want to see and steer releases; choose Flagger when you want to leave Deployments alone and rules are enough.

## What it does not solve

- **Database changes.** Old and new code run together and share data. Use expand, migrate, contract ([[release-strategies]]).
- **Incompatible messages and APIs.** A canary that writes a new message format can break stable consumers, even at 1%.
- **Queue workers and jobs.** There is no request traffic to weigh. A Rollout can still replace worker pods in steps, and an analysis can watch the failure rate of processed messages, but with pod ratios as the only control. Use separate queues or feature flags.
- **Slow faults.** A memory leak that needs a day is not seen in ten minutes.
- **Dependencies between services.** A Rollout covers one application.
- **A missing signal.** If you cannot measure whether a request failed, there is nothing to analyse.

## What goes wrong

```mermaid
flowchart TD
  s["Rollout not moving"] --> a{"status?"}
  a -->|"Paused"| b["a pause step or<br/>an inconclusive analysis"]
  a -->|"Degraded"| c["aborted: read the<br/>AnalysisRun"]
  a -->|"Progressing"| d["pods not ready:<br/>describe them"]
```

| Symptom | Cause | How to confirm | Fix |
|---|---|---|---|
| Rollout `Paused` and nobody meant it | `pause: {}` step, or an inconclusive analysis | `kubectl argo rollouts get rollout api`; `kubectl get analysisrun` | promote or abort; write clearer conditions |
| every release aborts at once | wrong Prometheus address or label, so the result is empty | `kubectl describe analysisrun NAME`: measurements and messages | test the query in Prometheus with a real hash |
| analysis passes, users see errors | query covers all pods, includes health checks, or there was no traffic | run the query with and without the hash | filter by hash and user paths; require a minimum request rate |
| canary gets no traffic | no router configured, or the route does not point at the two Services | `kubectl get httproute -o yaml`: weights | list `stableService` and `canaryService` as backends |
| weights jump back | Argo CD reverts the route | Argo CD shows diffs on the route | `ignoreDifferences` with `RespectIgnoreDifferences` |
| 20% asked, 50% received | few replicas and no router | count the pods | more replicas, or a router |
| controller does not start | the plugin download failed | controller logs | host the plugin yourself |
| pods double during releases | router keeps stable at full size | `kubectl get rs` | plan capacity, or `dynamicStableScale` |
| old version comes back unexpectedly | someone applied an old file inside the rollback window | Git and rollout history | one source of truth |

```sh local
kubectl argo rollouts get rollout api
kubectl get analysisrun
kubectl describe analysisrun "$(kubectl get analysisrun -o name | tail -n 1 | cut -d/ -f2)"
kubectl -n argo-rollouts logs deploy/argo-rollouts --tail=100
```

## Tasks

```task id=rollouts-local-abort
title: Watch a real rollout abort itself
manual: true
text: |
  On kind with `lab/rollouts`: release `bad-release.yaml` while traffic runs. Watch the AnalysisRun fail and the weights return to stable. Then release a good version and watch it finish. Write down how long the bad version had traffic, and which setting would shorten that.
```

## Review

```setup
title: Three shop pods, one of them unwell
text: Adds the namespace review-obs with three pods and some traffic. Nothing else is changed.
button: Prepare
run: |
  kubectl create namespace review-obs
  for i in 1 2 3; do kubectl run checkout-$i -n review-obs --image=bootcamp/app:v1 --labels=app=checkout; done
  kubectl wait -n review-obs --for=condition=Ready pod -l app=checkout --timeout=90s
  for i in 1 2 3; do
  IP=$(kubectl get pod checkout-$i -n review-obs -o jsonpath='{.status.podIP}')
  for n in 1 2 3 4 5 6 7 8; do wget -qO- http://$IP:8080/ >/dev/null 2>&1; done
  done
  IP=$(kubectl get pod checkout-2 -n review-obs -o jsonpath='{.status.podIP}')
  for n in 1 2 3 4 5 6 7 8; do wget -qO- http://$IP:8080/call?url=http://payments/ >/dev/null 2>&1 || true; done
  echo ready
```

```task id=rollouts-review-observability
title: Find the pod that is failing
skill: observability
kind: review
text: |
  In the namespace `review-obs`, one pod of `checkout` is failing some requests, although all three are Running and Ready. Find it from what the pods report about themselves, and mark exactly that pod with the label `suspect=true`.
test: |
  [ "$(kubectl get pods -n review-obs -l suspect=true -o name | wc -l)" -eq 1 ] && IP=$(kubectl get pods -n review-obs -l suspect=true -o jsonpath='{.items[0].status.podIP}') && wget -qO- http://$IP:8080/metrics | grep -qE '^app_errors_total[{].*[}] ([5-9]|[1-9][0-9]+)$'
hint: |
  Every pod serves `/metrics` on port 8080. Which counter counts failures?
solution: |
  for p in checkout-1 checkout-2 checkout-3; do IP=$(kubectl get pod $p -n review-obs -o jsonpath='{.status.podIP}'); echo $p; wget -qO- http://$IP:8080/metrics | grep '^app_errors'; done
  kubectl label pod checkout-2 -n review-obs suspect=true
```

## What to remember

- Ready is not the same as working. Progressive delivery measures the new version before more users get it.
- A Rollout is a Deployment with steps. It owns its ReplicaSets and tells them apart by a hash in the Service selectors.
- Without a traffic router a weight is only a ratio of pods.
- Judge the canary alone, on user requests, and decide what "no data" means.
- Failed aborts, inconclusive pauses. An abort does not change Git.
- Blue-green switches all at once and keeps the old pods briefly; canary grows step by step.
- Data and message compatibility remain your job.

## Go deeper

- [Argo Rollouts documentation](https://argo-rollouts.readthedocs.io/en/stable/): the official reference. Read "Concepts", then the two strategy pages.
- [Analysis and progressive delivery](https://argo-rollouts.readthedocs.io/en/stable/features/analysis/): every analysis field, with the failure and inconclusive rules.
- [Gateway API plugin](https://rollouts-plugin-trafficrouter-gatewayapi.readthedocs.io/en/latest/): installation, permissions and examples for many Gateway implementations.
- [Traffic management](https://argo-rollouts.readthedocs.io/en/stable/features/traffic-management/): what each router supports, header routing and mirroring.
- [Flagger documentation](https://docs.flagger.app/): the alternative, with tutorials for meshes and gateways.
- [Google SRE Workbook: canarying releases](https://sre.google/workbook/canarying-releases/): how to choose metrics, population and duration; free to read.
- [rollouts-demo](https://github.com/argoproj/rollouts-demo): the project's visual demo that shows each request's version as a coloured square.
