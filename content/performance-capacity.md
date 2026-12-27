---
summary: Load-test a service, find what limits it, set requests from measurements and work out how many pods and nodes you need.
time: 60 min
skills: capacity
---

"Will it survive Monday morning?" and "Why does this cost so much?" are the same question: how much work can each part of the system do, and how much have you bought? This chapter gives you the words for it, a load test you can run, and the arithmetic to turn measurements into pods, nodes and money.

## Latency: why averages lie

**Latency** is the time from sending a request to receiving the answer. A system serves thousands of requests, so you need one number that describes them. The obvious one, the average, is the wrong one.

Take 100 requests: 90 take 100 ms and 10 take 3,000 ms.

| Number | Value | What it tells you |
|---|---|---|
| Average | 390 ms | a time that **no request** took |
| p50 (median) | 100 ms | half of the requests are at least this fast |
| p95 | 3,000 ms | 5 in 100 are slower than this |

A **percentile** `p95 = 3,000 ms` means that 95% of requests finished within 3,000 ms. The slow end of the distribution is called the **tail**, and users meet it more often than you expect. If one page makes 20 calls and each call is slow 1% of the time, then about 18% of page loads hit at least one slow call (1 - 0.99^20).

Two rules follow. Report p50, p95 and p99, never only the average. And never average percentiles from several pods: add the histogram buckets first, then compute (see [[observability]]).

## Throughput, saturation and the knee

**Throughput** is the work completed per second (requests per second, or rps). **Saturation** is how full a resource is, shown by work waiting for it.

A request spends its time either being **served** or **waiting** in a queue. When a resource is mostly idle, there is no queue. As it fills, requests arrive while others are being served, and they wait. The growth is not a straight line. For a simple queue with a service time of 20 ms:

| How busy | Typical response time |
|---|---|
| 50% | 40 ms |
| 80% | 100 ms |
| 90% | 200 ms |
| 95% | 400 ms |
| 100% | grows without end |

The formula behind the table is `service time / (1 - busy)`. Real systems differ in detail, but the shape is the same everywhere. The point where latency bends upward is the **knee**.

```mermaid
flowchart TD
  low["Low load<br/>latency flat,<br/>throughput follows demand"] --> knee["The knee<br/>queues start to grow"]
  knee --> over["Past the knee<br/>latency climbs,<br/>throughput stops rising"]
  over --> collapse["Overload<br/>timeouts and retries add load,<br/>useful throughput falls"]
```

> [!WHY]
> This is why you never plan to run at 100%. A service run at 60 to 70% of its knee has room for a traffic bump, for the loss of one pod, and for the minutes that a new pod needs to start.

One more formula is worth keeping, **Little's law**: requests in flight = rate x time each takes. At 200 rps and 50 ms, 10 requests are in progress at any moment. If the database slows and each request takes 1 s, then 200 are in progress, and each holds memory, a thread and perhaps a connection. That is how a slow dependency takes down a healthy service.

The last box of the diagram is made worse by **retries**. Clients that retry at once multiply the load exactly when the system can least take it. Use timeouts, a small retry count and growing pauses between tries (exponential backoff).

## Load testing

A **load test** sends traffic on purpose and measures what happens. [k6](https://grafana.com/docs/k6/latest/) is a widely used tool: you write the test in JavaScript.

| Test | Shape | What it answers |
|---|---|---|
| **Smoke** | 1 to 2 rps for a minute | does the script work at all? |
| **Load** | the expected peak, held for 15 minutes or more | does it meet the target at normal peak? |
| **Stress** | keep raising until it breaks | where is the limit, *how* does it fail, does it recover? |
| **Spike** | 1x to 5x in seconds | does headroom cover the time new pods need? |
| **Soak** | normal load for hours | memory leaks, connection leaks, full disks |

### Open and closed models

A tool that runs 50 "virtual users", each waiting for an answer before sending the next request, is a **closed model**. When your system slows down, the test sends less, so the graphs look calm while real users suffer. Real visitors keep arriving. Use an **arrival-rate** (open) model, where the tool starts a fixed number of requests per second whatever the system does.

```javascript file=load-test.js local
import http from 'k6/http';
import { check, sleep } from 'k6';

const BASE = __ENV.BASE || 'http://localhost:8080';

export const options = {
  scenarios: {
    shop: {
      executor: 'ramping-arrival-rate',   // open model
      startRate: 5,
      timeUnit: '1s',
      preAllocatedVUs: 50,
      maxVUs: 500,
      stages: [
        { target: 50, duration: '2m' },   // ramp up
        { target: 50, duration: '10m' },  // hold: expected peak
        { target: 150, duration: '2m' },  // step to 3x
        { target: 150, duration: '10m' },
        { target: 0, duration: '1m' },    // ramp down
      ],
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],                 // fewer than 1% errors
    http_req_duration: ['p(95)<300', 'p(99)<1000'], // milliseconds
    dropped_iterations: ['count<1'],                // the generator kept up
  },
};

export default function () {
  const res = http.get(`${BASE}/`, { tags: { name: 'home' }, timeout: '5s' });
  check(res, { 'status is 200': (r) => r.status === 200 });
  sleep(Math.random());   // "think time"
}
```

```sh local
# run it from a machine close to the system, not over home Wi-Fi
k6 run -e BASE=https://shop.example.com load-test.js
```

A **threshold** is a pass or fail rule. If one fails, k6 exits with a non-zero code, so a CI pipeline can stop a release. A summary looks roughly like this (numbers are illustrative):

```text
  ✗ http_req_duration..: avg=142ms  p(50)=61ms  p(95)=612ms  p(99)=2.1s
  ✓ http_req_failed....: 0.21%
    http_reqs..........: 118342   84.5/s
  ✓ dropped_iterations.: 0
```

Read it in this order: did the generator keep up (`dropped_iterations`)? Were there errors, since fast errors make latency look good? Then the tail: here p95 is 612 ms against a limit of 300, while the average of 142 ms looks fine.

> [!TRAP]
> Tests that lie: one test user (every request hits the same cache), an empty database (every query is fast on 100 rows), only the health endpoint, a load generator that is itself at 100% CPU, or three changes between two runs.

### A sequence that teaches you something

1. Smoke test.
2. **One pod**, no autoscaling. Raise the rate until p95 bends. Write down the rps: that is the capacity of one pod.
3. Two and four pods. Is throughput twice and four times as high? If not, something shared is the limit, very often the database.
4. Autoscaler on, a slow ramp to three times the expected peak.
5. A spike.
6. At normal load, delete a pod, drain a node, roll out a new version. Count the errors.

Test against an environment that looks like production and that nobody else is using.

## Finding the bottleneck

A system is as fast as its slowest part. Adding capacity anywhere else changes nothing. The most useful single rule: **when latency rises and CPU does not, requests are waiting** for a connection, a lock, another service or DNS. More pods make that worse.

```mermaid
flowchart TD
  slow["p95 is high"] --> q1{"CPU near the limit,<br/>or throttled?"}
  q1 -->|yes| cpu["Raise or remove the CPU limit,<br/>add pods, profile the code"]
  q1 -->|no| q2{"Memory near the limit,<br/>restarts?"}
  q2 -->|yes| mem["Raise the limit, look for a leak"]
  q2 -->|no| q3{"Waiting for a database<br/>connection or query?"}
  q3 -->|yes| db["Look at pool size,<br/>slow queries and locks"]
  q3 -->|no| net["Check calls to other services,<br/>DNS and the node"]
```

| What you see | Likely cause | How to confirm |
|---|---|---|
| p95 high, CPU low on the node, container still slow | **CPU throttling** by a limit | share of throttled periods, from cAdvisor |
| restarts with exit code 137 | memory limit too low, or a leak | `kubectl describe pod`, memory graph |
| slow requests, idle CPU, "timeout acquiring connection" in logs | **connection pool** too small for the time queries take | pool wait metric |
| everything slow at once, database CPU high | slow queries or locks | `pg_stat_activity`, see [[data-services]] |
| delays of about 5 s, "no such host" now and then | **DNS** | DNS server latency and errors |
| only pods on one node are slow | a noisy neighbour, or a sick node | group the latency by node |
| pods `Pending` during a ramp | no room on the nodes | `kubectl describe pod`, events |

**CPU throttling** deserves a note. A CPU limit of `500m` means 50 ms of CPU time in every 100 ms period. A request that needs 80 ms of CPU uses 50, waits for the next period, and finishes late, even if the node is idle. The average CPU graph can look low while this happens. Many teams set a CPU request for every container and leave the CPU limit off for latency-sensitive services; memory limits they always set.

## Requests from measurements

[[resources]] explains requests and limits. The request is what the scheduler reserves. You pay for reservations, not for use.

| Setting | Starting point from measurements |
|---|---|
| CPU request | what one pod uses at its planned load (not at peak of the test) |
| Memory request | the steady memory in use, plus a margin |
| Memory limit | above the highest value seen in a soak test; equal to the request for critical services |
| CPU limit | none, or generous; if you set one, watch throttling |

On a real cluster the measurements come from Prometheus or `kubectl top pod`. The **Vertical Pod Autoscaler** in recommendation-only mode will also propose values without changing anything.

## Predict, then do: what requests do to packing

The browser cluster does not run real load or show CPU use, but the scheduler behaves like the real one, and it only looks at requests.

```setup
title: Start with a clean cluster
text: This deletes everything in the browser cluster, so the commands below behave as shown.
reset: true
```

See what one node offers:

```sh run
kubectl get node tab-1 -o jsonpath='cpu={.status.allocatable.cpu} memory={.status.allocatable.memory} pods={.status.allocatable.pods}'
```

```output
cpu=10 memory=16Gi pods=8
```

**Allocatable** is what is left for pods. Now deploy six copies that each reserve 4 CPUs:

```yaml file=api.yaml apply
apiVersion: apps/v1
kind: Deployment
metadata:
  name: api
spec:
  replicas: 6
  selector:
    matchLabels:
      app: api
  template:
    metadata:
      labels:
        app: api
    spec:
      containers:
        - name: api
          image: bootcamp/app:v1
          resources:
            requests:
              cpu: "4"
              memory: 48Mi
            limits:
              memory: 64Mi
```

```predict
There are two nodes with 10 CPUs each, 20 in total. Six pods ask for 24. The app is idle and uses almost no CPU. How many pods run?
---
Four. Each node holds two pods (8 CPUs). The 2 CPUs left on each node are too few for another pod, so 4 CPUs stay empty and two pods are `Pending`. Real use does not matter to the scheduler.
```

```sh run
kubectl get pods -o wide
kubectl get events --field-selector reason=FailedScheduling
```

The event says why: `Insufficient cpu`. In the **Visualize** tab you can see two pods per node and the pods that have no node. Now suppose you measured the app and found that half a CPU is enough:

```sh run
kubectl set resources deploy/api --requests=cpu=500m,memory=48Mi --limits=memory=64Mi
kubectl rollout status deploy/api --timeout=90s
kubectl get pods -o wide
```

All six run on the same two nodes. Nothing was bought; only the reservation changed. This is **bin packing**: fitting pods onto nodes with as little empty space as possible.

## Capacity planning arithmetic

Do it on paper, with numbers from your load test. Here is a worked example for the `shop` API.

**Inputs**

| Quantity | Value |
|---|---|
| Expected peak | 900 rps |
| One pod at the knee (load test) | 100 rps |
| Planned utilisation | 60% |
| Zones | 3, and the loss of one must be survived |
| CPU request per pod | 500m |
| Node | 4 vCPU, about 3.6 CPU left after system pods and DaemonSets |

**Step 1: pods for the load.** 900 / (100 x 0.6) = **15 pods**.

**Step 2: survive one zone.** The 15 pods must still exist when one of three zones is gone, so two zones carry them: 15 / 2 = 7.5, round up to 8 per zone, **24 pods**.

**Step 3: nodes.** One node holds 3.6 / 0.5 = 7 pods (round down). Eight pods per zone need 2 nodes per zone, **6 nodes**.

```mermaid
flowchart LR
  peak["900 rps at peak"] --> pods["15 pods<br/>at 60 rps each"]
  pods --> zones["24 pods<br/>8 per zone"]
  zones --> nodes["6 nodes<br/>2 per zone"]
```

**Step 4: check the shared parts.** Can the database take what 24 pods send? That is the next section.

**Step 5: how fast can you grow?** A new pod takes seconds if a node has room and several minutes if a node must be added first. Headroom has to cover the growth in traffic during that time. The [[autoscaling|autoscaler]] helps with the daily curve, not with a jump that lasts 30 seconds. Some teams run low-priority placeholder pods that real pods can push out, so that spare room is always ready.

> [!NOTE]
> Spread the replicas on purpose with topology spread constraints (see [[scheduling]]). Without them, "8 per zone" is a hope.

## Connection pool maths

A database connection is expensive. PostgreSQL starts one operating system process per connection, and `max_connections` is often 100 to 500. Applications keep a **pool** of open connections and reuse them. The limit that matters is the total:

```text
connections = pods x pool size per pod  (+ jobs, migrations, admin tools)

24 pods x 20 = 480        but max_connections = 200
```

The failure appears exactly when you scale up to handle load: new pods get `FATAL: sorry, too many clients already`. Choose one or more:

1. **Smaller pools.** By Little's law, a pod doing 60 rps with 20 ms database time per request needs 60 x 0.02 = 1.2 connections on average. A pool of 5 to 8 is plenty.
2. **Cap the replicas** so that pods x pool stays under the limit. Set the autoscaler's maximum from the database, not from the node capacity.
3. **A pooler** such as **PgBouncer** between the two: hundreds of client connections share a few dozen server connections.

```mermaid
flowchart LR
  p1["api pod<br/>pool 10"] --> pgb["PgBouncer<br/>30 server connections"]
  p2["api pod<br/>pool 10"] --> pgb
  p3["api pods ...<br/>pool 10"] --> pgb
  pgb --> pg[("PostgreSQL<br/>max 100")]
```

```ini file=pgbouncer.ini local
[databases]
shop = host=postgres-rw port=5432 dbname=shop

[pgbouncer]
listen_addr = 0.0.0.0
listen_port = 6432
pool_mode = transaction
max_client_conn = 1000
default_pool_size = 30
auth_type = scram-sha-256
auth_file = /etc/pgbouncer/userlist.txt
```

In **transaction** mode a server connection is yours only for one transaction. Anything that lives in a session breaks or behaves oddly: `SET` commands, advisory locks, `LISTEN`, and in older versions prepared statements. Test your application against the pooler.

## Cost

Cloud bills have four parts: compute that is **reserved**, storage that is **kept**, traffic that **crosses a boundary** (between zones, out to the internet), and things that nobody remembers.

| Lever | Why it works | Watch out |
|---|---|---|
| Right-size requests | most clusters reserve two to three times what they use | do it from measurements, keep a margin |
| Better bin packing | fewer, fuller nodes | very full nodes leave no room for failover |
| Autoscale down at night | stop paying for idle capacity | minimum replicas still cover failures |
| **Spot** (preemptible) nodes | large discount for spare capacity | the node can be taken back at short notice: only for work that tolerates it, with several instance types |
| Commitments (reserved plans) | discount for promising steady use | only after right-sizing |
| Delete leftovers | unattached disks, old snapshots, idle load balancers | check the owner first |
| Retention | logs and metrics are priced per gigabyte | keep what someone reads |

A small-looking node also loses a fixed part to the kubelet, the operating system and DaemonSets, so many tiny nodes waste more. A few very large nodes pack well but one failure removes much more.

**Cost per request** turns the bill into something a product owner understands. With made-up prices: 6 nodes at $0.20 per hour for 730 hours is $876 a month. At an average of 300 rps that month is about 788 million requests, so **$1.11 per million requests**. Track this over time. If it rises while traffic is flat, something became wasteful.

## Tasks

The `api` Deployment is still running. You have measured it with a load test:

- one pod reaches its knee at **40 rps**, and you plan to use **60%** of that;
- the peak is **96 rps**;
- you want **one spare pod** so that losing one does not hurt;
- at planned load a pod uses **150m CPU** and about **40Mi** of memory.

```task id=cap-size-api
title: Size the `api` Deployment
text: |
  Compute the number of replicas from the numbers above. Set the `api` Deployment to that number, with a CPU request of `150m`, a memory request of `48Mi` and a memory limit of `64Mi`. All pods must be ready.
test: |
  [ "$(kubectl get deploy api -o jsonpath='{.spec.replicas} {.status.readyReplicas} {.spec.template.spec.containers[0].resources.requests.cpu} {.spec.template.spec.containers[0].resources.requests.memory}')" = "5 5 150m 48Mi" ]
hint: |
  Pods for the load = peak / (knee x 0.6), rounded up, plus the spare.
solution: |
  kubectl scale deploy api --replicas=5
  kubectl set resources deploy/api --requests=cpu=150m,memory=48Mi --limits=memory=64Mi
  kubectl rollout status deploy/api --timeout=90s
```

```task id=cap-connections
title: Do the connection arithmetic
manual: true
text: |
  The autoscaler may run up to 30 `api` pods, each with a pool of 15. PostgreSQL allows 200 connections, and you keep 20 for jobs and administration. Is it safe? What is the largest pool that is? (Answer: 450 is far over; 180 / 30 = 6.)
```

```task id=cap-plan-load-test
title: Write a load-test plan
manual: true
text: |
  For a service you know, write down: the target (rps, p95, error rate), the mix of requests, the data size, which test types you would run in which order, what you will watch during the run, and who may stop it. If you cannot fill in the target, that is the first thing to find out.
```

## What to remember

- Use percentiles; the average hides the slow requests that users notice.
- Latency rises sharply near full use, so plan for about 60 to 70% of the knee.
- Test with an arrival-rate model, with thresholds, and change one thing between runs.
- Rising latency with low CPU means waiting. Adding pods does not help.
- Set requests from measurements. The scheduler counts requests, not use.
- Pods needed = peak / (per-pod capacity x utilisation), then add room for a lost zone.
- Pods x pool size must stay below the database's connection limit.
- Cost follows reservations: right-size first, discounts last.

## Go deeper

- [The USE method](https://www.brendangregg.com/usemethod.html): Brendan Gregg's own description of checking utilisation, saturation and errors for every resource, with a [Linux checklist](https://www.brendangregg.com/USEmethod/use-linux.html) to run on a node.
- [Addressing cascading failures](https://sre.google/sre-book/addressing-cascading-failures/): from Google's free SRE book. What happens past the knee, and how retries, timeouts and load shedding change it.
- [k6: load test types](https://grafana.com/docs/k6/latest/testing-guides/test-types/): the k6 project on smoke, load, stress, spike and soak tests, with a script shape for each.
- [k6: open and closed models](https://grafana.com/docs/k6/latest/using-k6/scenarios/concepts/open-vs-closed/): why a test that waits for answers hides a slow system.
- [Setting the right requests and limits](https://learnkube.com/setting-cpu-memory-limits-requests): a guide by LearnKube that follows a request down to Linux cgroups, throttling and OOM kills.
- [Vertical Pod Autoscaler](https://github.com/kubernetes/autoscaler/tree/master/vertical-pod-autoscaler): the Kubernetes project's component that proposes requests from real use.
- [OpenCost](https://opencost.io/docs/): the documentation of an open-source tool that splits a cluster's bill by namespace and workload.
- [FinOps framework](https://www.finops.org/framework/): the FinOps Foundation's model of who does what to keep cloud spending under control.
