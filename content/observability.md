---
summary: Read metrics, logs and traces, write the main PromQL queries, and design alerts that wake people only when users are hurt.
time: 70 min
skills: observability
---

A system in production fails while you are not watching it. **Observability** means that you can find out what is happening inside a system from the data it sends out, without logging in and poking around. In this chapter you learn the three kinds of data, how Prometheus collects numbers, how to decide what is worth an alert, and how a complete monitoring stack fits into a cluster.

## The model: three signals, three questions

A program can tell you about itself in three ways.

| Signal | What it is | Question it answers | Cost |
|---|---|---|---|
| **Metric** | a number measured again and again | *Is something wrong, how much, since when?* | low: size does not grow with traffic |
| **Log** | a line of text about one event | *What exactly did this process see?* | grows with traffic |
| **Trace** | the timed path of one request through many services | *Where did the time go, and which service failed?* | high, so you keep only a sample |

The usual path through an incident goes from the cheap signal to the detailed one: a metric tells you that errors rose at 10:41, a trace shows that the slow step is a call to the database, and a log line says why that call failed.

```mermaid
flowchart TD
  alert["Alert: errors high"] -->|"1 where and since when"| metrics["Metrics dashboard"]
  metrics -->|"2 which step is slow"| traces["Traces"]
  traces -->|"3 what happened there"| logs["Logs"]
  logs -->|"4 cause"| fix["Fix"]
```

> [!WHY]
> Why not log everything and count the lines? You can, but then every question costs a search through gigabytes. A metric is counted once, inside the program, and costs the same whether it served ten requests or ten million.

### What to measure

You could measure thousands of things. Three short lists tell you which few matter.

The **four golden signals** (from Google's site reliability work) describe any service that answers requests:

1. **Latency**: how long a request takes. Count failed requests separately, because a fast error makes the average look good.
2. **Traffic**: how much demand there is, usually requests per second.
3. **Errors**: the share of requests that fail.
4. **Saturation**: how full the service is, for example how many requests are waiting in a queue.

**RED** is the same idea in three words for a *service*: **R**ate, **E**rrors, **D**uration.

**USE** is for a *resource* such as a CPU, a disk or a connection pool: **U**tilisation (how busy it is), **S**aturation (how much work is waiting for it), **E**rrors. Saturation usually warns you earlier than utilisation. A disk that is 70% busy can be fine, while a queue that keeps growing is not.

Use RED for your services and USE for what they run on.

## Metrics with Prometheus

**Prometheus** is the most common metrics system around Kubernetes. It is a server that stores numbers over time and answers queries about them.

### The scrape model

Prometheus **pulls**. Every program offers its current numbers on an HTTP page, usually `/metrics`, and Prometheus reads that page every 15 to 60 seconds. One such read is a **scrape**.

```mermaid
flowchart LR
  app["api pods<br/>/metrics"] -->|"scrape"| prom["Prometheus"]
  exp["Exporter next to<br/>the database"] -->|"scrape"| prom
  k8s["API server"] -.->|"which targets exist"| prom
  prom -->|"firing alerts"| am["Alertmanager"]
  graf["Grafana"] -->|"PromQL"| prom
```

Look at the dotted line: Prometheus asks the Kubernetes API which pods exist, so a new pod is scraped without any change of configuration.

Pulling has a useful side effect. If Prometheus cannot read a target, it records the metric `up` as `0`. A dead program is visible, not merely quiet.

A program you cannot change (a database, a Linux node) gets an **exporter**: a small program that reads the system's own statistics and offers them as `/metrics`.

### What a metric looks like

```text
# TYPE app_requests_total counter
app_requests_total{version="v1"} 1274
```

`app_requests_total` is the name. `version="v1"` is a **label**. One name with one set of label values is a **series**, and Prometheus stores a list of (time, value) pairs for it.

| Type | Behaviour | How you read it |
|---|---|---|
| **Counter** | only goes up, starts at 0 after a restart | how fast it grows: `rate()` |
| **Gauge** | goes up and down | the value itself (memory in use, queue length) |
| **Histogram** | counters of "how many took at most X" | `histogram_quantile()` for percentiles |

### Labels and cardinality

Every new combination of label values is a new series, held in memory. The number of series is the **cardinality**. It multiplies:

```text
10 routes x 5 status codes x 20 pods x 12 histogram buckets = 12,000 series
```

That is fine. Now add a `user_id` label with 100,000 users and the same metric becomes more than a billion series. Prometheus runs out of memory, or your hosted metrics bill explodes.

> [!TRAP]
> Never put a user id, an order id, an e-mail address or a raw URL path (`/orders/8812`) in a label. Use the route pattern (`/orders/:id`) as the label, and put the id in a log line.

### PromQL in five steps

**PromQL** is the query language. The demo app of this course has counters only, so the latency query below uses the kind of histogram a real `shop` API would offer.

**1. Pick series.** Labels filter them.

```promql
http_requests_total{namespace="shop", service="api"}
```

**2. Turn a counter into a speed.** `rate()` looks at a time window and gives the average increase per second.

```promql
rate(http_requests_total{namespace="shop"}[5m])
```

**3. Add series together.** `sum by` keeps only the labels you name and adds the rest.

```promql
sum by (service) (rate(http_requests_total{namespace="shop"}[5m]))
```

**4. Error rate.** Failing requests divided by all requests. `=~` matches a regular expression.

```promql
sum by (service) (rate(http_requests_total{namespace="shop", code=~"5.."}[5m]))
/
sum by (service) (rate(http_requests_total{namespace="shop"}[5m]))
```

The answer `0.02` means 2% of requests fail.

**5. The 95th percentile (p95) of latency.** p95 is the time that 95% of requests stay under. A histogram counts requests in buckets; the label `le` ("less than or equal") is the upper edge of a bucket.

```promql
histogram_quantile(
  0.95,
  sum by (le, service) (rate(http_request_duration_seconds_bucket{namespace="shop"}[5m]))
)
```

Read it from the inside out: the speed of every bucket counter, added across pods while keeping `le`, then the value below which 95% fall.

| Mistake | Why the result is wrong |
|---|---|
| graph a counter without `rate()` | a line that only goes up and says nothing |
| a `rate()` window shorter than four scrapes | gaps and jumps; with 15 s scrapes use at least `[1m]` |
| `avg()` of each pod's p95 | percentiles cannot be averaged; add the buckets first, then take the quantile |
| forget `le` in `sum by` | `histogram_quantile` has no buckets to work with and returns nothing |
| no traffic | 0 divided by 0 is "no data", which is not the same as healthy |

## Predict, then do: metrics by hand

The browser cluster has no Prometheus. That is useful here: you do by hand what Prometheus does, and `rate()` stops being magic.

```setup
title: Start with a clean cluster
text: This deletes everything in the browser cluster, so the commands below behave as shown.
reset: true
```

Two copies of the demo app behind a Service:

```yaml file=web.yaml apply
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
spec:
  replicas: 2
  selector:
    matchLabels:
      app: web
  template:
    metadata:
      labels:
        app: web
    spec:
      containers:
        - name: web
          image: bootcamp/app:v1
          ports:
            - containerPort: 8080
          resources:
            limits:
              memory: 64Mi
---
apiVersion: v1
kind: Service
metadata:
  name: web
spec:
  selector:
    app: web
  ports:
    - port: 80
      targetPort: 8080
```

```sh run
kubectl rollout status deploy/web --timeout=90s
kubectl get pods -o wide
```

```predict
The app counts requests in a counter. Two pods run. If you send ten requests to the Service from this terminal, will each pod count five?
---
No. Each pod keeps its own counter, and from this terminal a ClusterIP always reaches the same pod. One pod counts everything. From other pods the Service spreads requests. Either way, one reading tells you about one pod only, and this is why Prometheus scrapes every pod itself and you add them with `sum`.
```

```sh run
IP=$(kubectl get svc web -o jsonpath='{.spec.clusterIP}')
for i in 1 2 3 4 5 6 7 8 9 10; do wget -qO- http://$IP/ >/dev/null; done
for p in $(kubectl get pods -l app=web -o jsonpath='{.items[*].status.podIP}'); do echo "--- $p"; wget -qO- http://$p:8080/metrics | grep -v '#'; done
```

```output
--- 10.244.0.2
app_requests_total{version="v1"} 12
app_errors_total{version="v1"} 0
app_uptime_seconds 3
--- 10.244.1.2
app_requests_total{version="v1"} 1
app_errors_total{version="v1"} 0
app_uptime_seconds 3
```

Your numbers will differ. Reading `/metrics` is a request too, so it is counted.

### Compute a rate

A counter value alone ("12") says nothing. Take two readings and divide the difference by the time between them. The app's own `app_uptime_seconds` serves as the clock. Pick one pod and read it, send 30 requests, wait, and read it again:

```sh run
POD=$(kubectl get pods -l app=web -o jsonpath='{.items[0].status.podIP}')
wget -qO- http://$POD:8080/metrics | grep -E '^app_(requests|uptime)'
for i in $(seq 1 30); do wget -qO- http://$POD:8080/ >/dev/null; done
sleep 10
wget -qO- http://$POD:8080/metrics | grep -E '^app_(requests|uptime)'
```

Now do the sum with your own numbers:

```text
rate = (requests at the second reading - requests at the first)
       / (uptime at the second reading - uptime at the first)

example: (43 - 12) / (12 - 2) = 31 / 10 = 3.1 requests per second
```

That is all `rate()` does. It also handles the one case you must think about: when a pod restarts, its counter goes back to 0. `rate()` sees the drop and treats it as a restart, not as negative traffic.

### Make errors

The path `/call?url=...` makes the app call another address. Point it at a Service that does not exist:

```predict
The app tries to call `http://payments/`, and no Service of that name exists. What do you get back, and which counter moves?
---
The app cannot resolve the name, so it answers with `502 Bad Gateway` and adds one to `app_errors_total`. `app_requests_total` also grows, because a failed request is still a request.
```

```sh run fails
wget -qO- http://$POD:8080/call?url=http://payments/
```

```output
wget: http://10.244.0.2:8080/call?url=http://payments/: 502 Bad Gateway
```

```sh run
for i in 1 2 3 4 5; do wget -qO- http://$POD:8080/call?url=http://payments/ >/dev/null 2>&1; done; echo sent
wget -qO- http://$POD:8080/metrics | grep -E '^app_(requests|errors)'
```

Divide errors by requests and you have the error ratio since the pod started. A real alert uses the ratio over the last few minutes, because one bad hour last week should not stay in the number.

## Logs

A container should write its log to **standard output** and standard error, not to a file inside the container. The container runtime saves those streams to files on the node, and `kubectl logs` reads them.

```sh run
kubectl logs -l app=web --prefix --tail=4
```

`-l` selects all pods with a label and `--prefix` shows which pod wrote each line.

`kubectl logs` is enough to look at a few pods now. It is not enough in production: logs vanish when a pod is deleted, and you cannot search fifty pods at once. So a **node agent** (Grafana Alloy, Fluent Bit or Vector), run as a [[jobs-daemonsets|DaemonSet]] with one copy per node, reads the files and sends the lines to a central store.

```mermaid
flowchart LR
  app["Containers<br/>write to stdout"] --> files["Log files<br/>on the node"]
  files --> agent["Log agent<br/>(one per node)"]
  agent --> store["Loki or<br/>Elasticsearch"]
  store --> ui["Grafana or Kibana"]
```

| Store | What it indexes | Good at | Price you pay |
|---|---|---|---|
| **Loki** | only the labels (namespace, pod, app) | cheap storage, searching a known app and time range | a search without good labels reads a lot |
| **Elasticsearch / OpenSearch** | the content of every line | fast free-text search and analytics | much more memory and disk |

### Structured logs

A **structured log** is one JSON object per line. A program can filter it without guessing.

```json
{"time":"2030-05-04T10:41:07Z","level":"error","msg":"payment call failed","route":"/orders","status":502,"duration_ms":3004,"trace_id":"4bf92f3577b34da6a3ce929d0e0e4736","order_id":"8812"}
```

In Loki you then ask for one service's errors, and count them:

```logql
{namespace="shop", app="api"} | json | level="error"
sum by (app) (count_over_time({namespace="shop"} |= "panic" [5m]))
```

The cardinality rule applies here too. In Loki, **labels** must be few and stable (namespace, app, level). Ids such as `order_id` stay inside the line, where the query can still filter on them.

> [!WARNING]
> Logs are copied to many places and kept for weeks. Never log passwords, tokens, full card numbers or whole request bodies. A connection string printed at startup often carries the database password.

## Traces

One click in a shop may pass through `edge`, then `api`, then the database. A **trace** follows that one request. Each step is a **span**: a name, a start time, a duration, a status and a link to its parent span.

```mermaid
sequenceDiagram
  participant E as edge
  participant A as api
  participant D as database
  participant W as worker
  E->>A: POST /orders (trace id T, parent span 1)
  A->>D: INSERT order (span 3)
  A-->>W: queue message carries trace id T
  A-->>E: 201 after 180 ms
  W->>D: process order (span 4, same trace)
```

The spans join up only if each service passes the trace id on. This is **context propagation**. For HTTP the standard is the W3C header `traceparent`:

```text
traceparent: 00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01
             version - trace id - parent span id - flags (01 = sampled)
```

One service that drops the header cuts the trace in two. Work that goes through a queue is the usual place where this happens: the message has to carry the id.

**OpenTelemetry** (often written OTel) is the vendor-neutral standard for producing this data. Your code uses an OpenTelemetry library, which sends spans to a **Collector**, a small server that receives, filters and forwards them to a trace store such as Tempo or Jaeger.

Storing every trace is expensive, so you **sample**:

| Kind | Decision made | Good | Bad |
|---|---|---|---|
| **Head sampling** | when the request starts, for example keep 5% | cheap and simple | the one failed request is probably among the 95% thrown away |
| **Tail sampling** | after the trace is complete | keep all errors and slow requests | the Collector must hold spans in memory, and all spans of a trace must reach the same Collector |

## Kubernetes metrics: who produces what

Four components with similar names. Mixing them up is very common.

| Component | What it reports | Where from | Who reads it |
|---|---|---|---|
| **cAdvisor** (built into the kubelet) | CPU, memory, network used by each container | the node's kernel | Prometheus |
| **node-exporter** (DaemonSet) | the node itself: disk, memory, load, network cards | Linux | Prometheus |
| **kube-state-metrics** | the state of *objects*: desired and ready replicas, restarts, Pending pods, requests and limits | the API server | Prometheus |
| **metrics-server** | only current CPU and memory, not stored | the kubelets | `kubectl top` and the [[autoscaling\|autoscaler]] |

> [!NOTE]
> metrics-server is not a monitoring system. It keeps no history, and removing Prometheus does not break `kubectl top`. The browser cluster has neither.

## SLIs, SLOs and error budgets

"Is the system reliable?" has no answer until you say what reliable means.

- An **SLI** (service level indicator) is a measurement that users would agree with. Usually *good events divided by all events*: requests answered without a 5xx error and in under 500 ms.
- An **SLO** (objective) is the target for it: 99.9% over 30 days.
- The **error budget** is what is left: 0.1% may fail.

| SLO over 30 days | Time you may be completely down |
|---|---|
| 99% | 7 hours 12 minutes |
| 99.9% | 43 minutes |
| 99.95% | 22 minutes |
| 99.99% | 4 minutes. No human reacts that fast, so recovery must be automatic |

The budget turns an argument ("may we release on Friday?") into a number. While budget remains, ship. When it is used up, do only work that makes the system more reliable until it recovers.

Pick the indicator that matches what the user wants. If `shop` answers `201` and then the worker never processes the order, an SLI built from HTTP answers says 100% good. You need a second indicator, such as the share of orders completed within one minute.

### Burn-rate alerts

The **burn rate** is how fast you use the budget compared with "exactly on target". With a 99.9% SLO, the budget is an error ratio of 0.001. An error ratio of 0.0144 is a burn rate of 14.4: at that speed you spend 2% of the month's budget in one hour.

```mermaid
flowchart TD
  r["Error ratio now"] --> q1{"over 14.4 x budget<br/>for 1h and 5m?"}
  q1 -->|yes| page["Page someone"]
  q1 -->|no| q2{"over 6 x budget<br/>for 6h and 30m?"}
  q2 -->|yes| page
  q2 -->|no| q3{"over 1 x budget<br/>for 3d and 6h?"}
  q3 -->|yes| ticket["Open a ticket"]
  q3 -->|no| fine["Nothing to do"]
```

Each rule checks two windows. The long one proves the problem is big enough to matter. The short one proves it is still happening, so the alert stops soon after the fix.

## Alert design

An alert interrupts a person. Each one must pass four tests.

1. **Symptom, not cause.** Alert on what users feel: errors, latency, "no pod is ready", orders not processed. High CPU is a cause that may hurt nobody. Put causes on dashboards.
2. **Actionable.** If the reader of the alert can do nothing, it is not an alert.
3. **Urgent enough for its channel.** A page means "now, even at night". Everything else is a ticket.
4. **Has a runbook link** that says what it means and what to check first. See [[incidents]].

Two exceptions to "symptoms only" are worth having: things that will certainly fail later (a disk that will be full in a day, a certificate that expires next week), and the monitoring itself (`up == 0`, or a metric that disappeared). A rule that looks at a missing series never fires, and that silence looks like health.

### Alertmanager

Prometheus evaluates alert rules. **Alertmanager** decides who hears about them.

| Feature | What it does | Example |
|---|---|---|
| **Routing** | chooses a receiver by labels | `severity=page` goes to the on-call phone, `severity=ticket` to a chat channel |
| **Grouping** | merges related alerts into one message | 30 pods failing is one message listing 30 pods |
| **Inhibition** | mutes some alerts while another fires | while "database down" fires, mute "API error rate" |
| **Silence** | mutes matching alerts for a set time | during planned maintenance, with a comment and an end time |

> [!TRAP]
> A silence with no real end, or one that matches more than you think (`namespace=shop`), hides the next outage. Always set an end time and a reason.

## Dashboards

A good service dashboard answers three questions, top to bottom: **Is it broken?** (error ratio and p95 against the SLO), **Where?** (the same split by service, route and version), **Since when?** (a time axis with deploys marked on it). Then saturation: CPU against request, memory against limit, restarts, queue length, database connections.

A wall of forty graphs answers none of them. One row for the user's experience, one row per dependency, and links to the logs for the same time range are enough.

Queries that belong on almost every Kubernetes dashboard:

```promql
# restarts in the last hour
increase(kube_pod_container_status_restarts_total{namespace="shop"}[1h]) > 0
# memory against the limit (close to 1 means a kill is near)
max by (pod) (container_memory_working_set_bytes{namespace="shop", container!=""})
  / max by (pod) (kube_pod_container_resource_limits{namespace="shop", resource="memory"})
# share of CPU periods in which the container was throttled
sum by (pod) (rate(container_cpu_cfs_throttled_periods_total{namespace="shop"}[5m]))
  / sum by (pod) (rate(container_cpu_cfs_periods_total{namespace="shop"}[5m]))
```

## In production: a complete stack

The common starting point is the Helm chart `kube-prometheus-stack`. It installs the **Prometheus Operator**, Prometheus, Alertmanager, Grafana, node-exporter and kube-state-metrics. You add a log store, a log agent and a tracing backend.

```mermaid
flowchart TD
  apps["shop pods"] -->|metrics| prom["Prometheus"]
  apps -->|"spans (OTLP)"| col["OTel Collector"]
  apps -->|stdout| alloy["Log agent"]
  alloy --> loki["Loki"]
  col --> tempo["Tempo"]
  prom --> am["Alertmanager"]
  am --> people["On-call and chat"]
  prom --> graf["Grafana"]
  loki --> graf
  tempo --> graf
```

[[helm]] explains charts and values files. These values are examples; check the chart's own documentation for the version you install.

```yaml file=monitoring-values.yaml local
prometheus:
  prometheusSpec:
    retention: 15d
    scrapeInterval: 30s
    serviceMonitorSelectorNilUsesHelmValues: false   # pick up every ServiceMonitor
    ruleSelectorNilUsesHelmValues: false
    resources:
      requests: { cpu: 500m, memory: 2Gi }
      limits: { memory: 3Gi }
    storageSpec:
      volumeClaimTemplate:
        spec:
          accessModes: ["ReadWriteOnce"]
          resources: { requests: { storage: 50Gi } }
alertmanager:
  config:
    route:
      receiver: tickets
      group_by: ["alertname", "namespace", "service"]
      group_wait: 30s
      group_interval: 5m
      repeat_interval: 4h
      routes:
        - matchers: ['severity="page"']
          receiver: oncall
    inhibit_rules:
      - source_matchers: ['alertname="ShopApiNoReadyPods"']
        target_matchers: ['alertname="ShopApiHighErrorBurn"']
        equal: ["namespace"]
    receivers:
      - name: oncall
        webhook_configs:
          - url: https://paging.example.com/hook/<your-token>
      - name: tickets
        webhook_configs:
          - url: https://chat.example.com/hook/<your-token>
grafana:
  adminPassword: <your-password>
```

```sh local
helm repo add prometheus-community https://prometheus-community.github.io/helm-charts
helm install monitoring prometheus-community/kube-prometheus-stack \
  -n monitoring --create-namespace -f monitoring-values.yaml
```

The Operator adds its own object types (see [[operators-crds]]). A **ServiceMonitor** says which Services to scrape. It selects a Service by label and a port by **name**, so your Service must name its port `http`.

```yaml file=api-servicemonitor.yaml local
apiVersion: monitoring.coreos.com/v1
kind: ServiceMonitor
metadata:
  name: api
  namespace: shop
spec:
  selector:
    matchLabels:
      app: api
  endpoints:
    - port: http
      path: /metrics
      interval: 30s
```

> [!TRAP]
> A ServiceMonitor that matches nothing raises no error. Check the **Targets** page of Prometheus: if your service is not listed, compare the Service's labels and port name with the monitor.

A **PrometheusRule** holds alert rules. Here are two: a fast burn of a 99.9% budget, and a service with no ready pod.

```yaml file=api-alerts.yaml local
apiVersion: monitoring.coreos.com/v1
kind: PrometheusRule
metadata:
  name: api-alerts
  namespace: shop
spec:
  groups:
    - name: shop-api
      rules:
        - alert: ShopApiHighErrorBurn
          expr: |
            (
              sum(rate(http_requests_total{namespace="shop",service="api",code=~"5.."}[1h]))
              / sum(rate(http_requests_total{namespace="shop",service="api"}[1h]))
              > 14.4 * 0.001
            )
            and
            (
              sum(rate(http_requests_total{namespace="shop",service="api",code=~"5.."}[5m]))
              / sum(rate(http_requests_total{namespace="shop",service="api"}[5m]))
              > 14.4 * 0.001
            )
          for: 2m
          labels:
            severity: page
            namespace: shop
          annotations:
            summary: "shop api is spending its error budget 14x too fast"
            runbook_url: "https://wiki.example.com/runbooks/shop-api-errors"
        - alert: ShopApiNoReadyPods
          expr: |
            kube_deployment_status_replicas_available{namespace="shop",deployment="api"} == 0
            or absent(kube_deployment_status_replicas_available{namespace="shop",deployment="api"})
          for: 2m
          labels:
            severity: page
            namespace: shop
          annotations:
            summary: "shop api has no available pod"
            runbook_url: "https://wiki.example.com/runbooks/shop-api-down"
```

`for: 2m` means the condition must hold for two minutes before the alert fires, so a single bad scrape does not wake anybody.

And an OpenTelemetry Collector that keeps every error and slow trace, plus 5% of the rest:

```yaml file=otel-collector.yaml local
receivers:
  otlp:
    protocols:
      grpc:
        endpoint: 0.0.0.0:4317
      http:
        endpoint: 0.0.0.0:4318
processors:
  memory_limiter:
    check_interval: 1s
    limit_mib: 400
  tail_sampling:            # in the "contrib" build of the Collector
    decision_wait: 10s
    policies:
      - name: errors
        type: status_code
        status_code: { status_codes: [ERROR] }
      - name: slow
        type: latency
        latency: { threshold_ms: 1000 }
      - name: baseline
        type: probabilistic
        probabilistic: { sampling_percentage: 5 }
  batch: {}
exporters:
  otlp:
    endpoint: tempo.monitoring.svc.cluster.local:4317
    tls:
      insecure: true        # inside the cluster only; use TLS across networks
service:
  pipelines:
    traces:
      receivers: [otlp]
      processors: [memory_limiter, tail_sampling, batch]
      exporters: [otlp]
```

Your applications send to it by setting `OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector.monitoring:4318`.

Size and protect the stack like any production system. Prometheus is one pod with a disk by default, so for long history or high availability you run two copies and send data to a long-term store (Thanos, Mimir or a hosted service). Watch the watcher: an always-firing "watchdog" alert sent to an outside service tells you when the whole pipeline has stopped.

## Tasks

```task id=obs-errors
title: Make both pods show errors
text: |
  So far only one pod has errors. Make the **other** pod fail at least five times too (use `/call?url=` with a name that does not exist), so that both pods report `app_errors_total` of 5 or more.
test: |
  n=0; for p in $(kubectl get pods -l app=web -o jsonpath='{.items[*].status.podIP}'); do wget -qO- http://$p:8080/metrics | grep -qE '^app_errors_total[{].*[}] ([5-9]|[1-9][0-9]+)$' && n=$((n+1)); done; [ $n -ge 2 ]
hint: |
  `kubectl get pods -o wide` shows both IPs. Call the second pod directly in a loop.
solution: |
  OTHER=$(kubectl get pods -l app=web -o jsonpath='{.items[1].status.podIP}')
  for i in 1 2 3 4 5 6; do wget -qO- http://$OTHER:8080/call?url=http://payments/ >/dev/null 2>&1; done; echo sent
  wget -qO- http://$OTHER:8080/metrics | grep '^app_errors'
```

```task id=obs-fix-dependency
title: Fix the cause of the errors
text: |
  The errors come from a dependency that is missing. Create it: a Deployment `payments` (image `bootcamp/app:v1`, with a memory limit) and a Service `payments` on port 80, so that calling `/call?url=http://payments/` on `web` succeeds.
test: |
  IP=$(kubectl get svc web -o jsonpath='{.spec.clusterIP}') && wget -qO- "http://$IP/call?url=http://payments/" | grep -q payments
hint: |
  `kubectl create deployment`, `kubectl set resources`, then `kubectl expose` with `--port=80 --target-port=8080`.
solution: |
  kubectl create deployment payments --image=bootcamp/app:v1
  kubectl set resources deploy payments --limits=memory=64Mi
  kubectl expose deploy payments --port=80 --target-port=8080
  kubectl rollout status deploy/payments --timeout=90s
```

After the fix, look at the **Visualize** tab: the `payments` Service now has an endpoint. Then notice that `app_errors_total` does **not** go back down. A counter remembers. Only its rate returns to zero, and that is why alerts use `rate()`.

```task id=obs-slo-math
title: Work out an error budget
manual: true
text: |
  A service has an SLO of 99.5% over 30 days and gets 2 million requests in that time. On paper: how many requests may fail? If errors run at 4% right now, what is the burn rate, and in how many days would the whole budget be gone? (Answers: 10,000 requests; burn rate 8; 3.75 days.)
```

```task id=obs-alert-review
title: Judge three alerts
manual: true
text: |
  For each, decide page, ticket or delete, and say why: (1) "CPU of an api pod above 80% for 5 minutes"; (2) "share of orders not completed within 60 s above 5% for 10 minutes"; (3) "certificate of shop.example.com expires in 14 days". A good answer: (1) delete or dashboard only, it is a cause; (2) page, users feel it; (3) ticket, it is certain but not urgent.
```

## What to remember

- Metrics say *that* something is wrong, traces say *where*, logs say *why*.
- Use RED for services, USE for resources, and watch saturation as well as utilisation.
- Prometheus scrapes `/metrics`; a counter is read with `rate()`, added with `sum by`, and percentiles come from histogram buckets.
- Every label value is a new series: never label with ids.
- Logs go to stdout; a node agent ships them; keep labels few and secrets out.
- Traces join only if every service passes the `traceparent` context on.
- An SLO gives you an error budget, and burn-rate alerts page only when it drains too fast.
- Page on symptoms, with a runbook link, and also alert when the monitoring itself goes silent.

## Go deeper

- [Monitoring Distributed Systems](https://sre.google/sre-book/monitoring-distributed-systems/): a chapter of Google's Site Reliability Engineering book, free to read online. The source of the four golden signals, with the reasoning for alerting on symptoms.
- [Alerting on SLOs](https://sre.google/workbook/alerting-on-slos/): from Google's free Site Reliability Workbook. It builds burn-rate alerts step by step and shows what each simpler design gets wrong.
- [Histograms and summaries](https://prometheus.io/docs/practices/histograms/): the Prometheus project's guide to buckets and percentiles. Read it before you choose bucket edges for your own latency metric.
- [PromQL cheat sheet](https://promlabs.com/promql-cheat-sheet/): by PromLabs, the company of a Prometheus co-founder. Short, correct examples to copy; the same company sells [training courses](https://training.promlabs.com/) (paid).
- [Loki: understand labels](https://grafana.com/docs/loki/latest/get-started/labels/): Grafana Labs on which labels to use in Loki and why high cardinality hurts.
- [OpenTelemetry: sampling](https://opentelemetry.io/docs/concepts/sampling/): the OpenTelemetry project's explanation of head and tail sampling and when you need neither.
- [OpenTelemetry demo](https://opentelemetry.io/docs/demo/): a small online shop made of many services, already instrumented. Run it on your own cluster to see metrics, logs and traces working together.
