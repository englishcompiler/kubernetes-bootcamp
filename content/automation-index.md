---
summary: Explain what every script and automation of the course does, why it is built that way, and how it reports failure.
time: 60 min
---

This chapter is the reference for every automation in the course. For each one you get its purpose, how to run it, what it does, why it was designed that way, and what you see when it fails. Read the part you need. You do not have to read it in order.

It has two parts. **Part A** is the local lab: the `shop` system that you run on your own machine, in the `lab/` folder of the course repository. **Part B** is the machinery behind this website. The blocks marked "Your machine" are excerpts or commands for your own computer. None of them runs in the browser cluster.

## The two sets of automation

Look at which side each script belongs to. The left group builds and tests the lab on your machine. The right group builds and checks the website.

```mermaid
flowchart TD
  repo[Course repository] --> lab["lab/ (your machine)"]
  repo --> site["scripts/ (the website)"]
  lab --> up["up.sh: build"]
  lab --> check["check.sh: prove"]
  lab --> brk["break.sh: damage"]
  lab --> load["load.js: stress"]
  site --> reg["registry.mjs: images"]
  site --> build["build.mjs: pages"]
  site --> test["test.mjs: proof"]
```

Both sides follow habits worth copying into your own work:

| Habit | Why |
|---|---|
| Safe to run again | After a failure you fix the cause and rerun. You do not clean up by hand first |
| Check where you are before you change anything | The worst script accident is the right command on the wrong cluster or account |
| Fail loudly and early | A script that continues after an error produces a second, confusing error |
| Prove the result from outside | "The command ran" and "the system works" are different claims |

## Part A: the local lab

`shop` has three services you write and two you run from public images. `edge` receives requests from outside, `api` stores orders, and `worker` processes them. PostgreSQL holds the orders. Redis holds the queue between `api` and `worker`.

Follow one order through the diagram.

```mermaid
flowchart TD
  you[You: curl] -->|"port 9088"| gw[Gateway]
  gw --> edge[shop-edge]
  edge -->|HTTP| api[shop-api]
  api -->|store| pg[(PostgreSQL)]
  api -->|add to stream| redis[(Redis)]
  redis -->|read| worker[shop-worker]
  worker -->|mark done| pg
```

To start it:

```sh local
cd lab
./up.sh
./check.sh
```

You need Docker Desktop, `kind`, `kubectl`, Helm 4, `curl` and `openssl`. The file `lab/README.md` lists the details. Everything in `lab/` is for a local lab only.

### up.sh: from nothing to a running system

**What it is for.** It builds the whole system, so that after any accident you are minutes away from a working lab. Do the steps by hand once before you rely on it. [[project-shop]] is the chapter for that.

**How to run it.** `./up.sh` with Docker Desktop. On Docker Engine for Linux, run `DOCKER_CONTEXT=default ./up.sh`.

**What it does.** The order matters, because each step needs the one before it.

```mermaid
flowchart TD
  img["1 build three images (in the background)"] --> cl[2 create the kind cluster]
  cl --> crd[3 install Gateway API kinds]
  crd --> net[4 install Cilium: the network]
  net --> plat["5 metrics-server, Gateway, namespace, Secret"]
  plat --> data[6 PostgreSQL and Redis]
  data --> load[7 load images into the node]
  load --> svc["8 helm: api, worker, edge"]
```

The first lines decide how the rest behaves:

```sh local
set -euo pipefail
cd "$(dirname "$0")"
export DOCKER_CONTEXT="${DOCKER_CONTEXT:-desktop-linux}" KUBECONFIG="$HOME/.kube/kind-shop.conf"
CILIUM=1.20.1 GWAPI=v1.6.1 METRICS=3.14.0
step() { printf '\n[%3ss] %s\n' "$SECONDS" "$*"; }
```

- `set -euo pipefail` stops the script at the first failed command, at the first use of an unset variable, and when any part of a pipe fails.
- A separate `KUBECONFIG` file means this cluster never appears in your default configuration. Your other clusters cannot be changed by accident.
- Versions are pinned at the top. A lab that worked yesterday must work today.
- `step` prints the seconds since the start, so you see which step is slow.

Images build in the background while the cluster is created, because neither needs the other:

```sh local
builds=()
for s in edge api worker; do docker build -q --build-arg CMD=$s -t shop/$s:v1 app >/dev/null & builds+=($!); done
kind get clusters 2>/dev/null | grep -qx shop || kind create cluster --config cluster/kind-shop.yaml --kubeconfig "$KUBECONFIG"
[ "$(kubectl config current-context)" = kind-shop ] || { echo "wrong cluster: $(kubectl config current-context)"; exit 1; }
```

The `||` makes cluster creation happen only when no cluster named `shop` exists. The next line is a guard: if the current context is anything but `kind-shop`, the script stops.

Later, `for p in "${builds[@]}"; do wait "$p"; done` collects each background build. `wait` returns the exit status of that build, so a failed build stops the script there and not earlier.

The Gateway API is a set of extra object kinds (see [[ingress-gateway]]). They are installed **before** Cilium, so that Cilium finds them when its Gateway controller starts:

```sh local
node_ip=$(docker inspect shop-control-plane -f '{{(index .NetworkSettings.Networks "kind").IPAddress}}')
helm upgrade --install cilium cilium --repo https://helm.cilium.io --version $CILIUM -n kube-system \
  -f cluster/cilium-values.yaml --set k8sServiceHost="$node_ip" --wait --timeout 8m >/dev/null
kubectl wait node --all --for=condition=Ready --timeout=3m
```

> [!WHY]
> This cluster has no `kube-proxy`. `kube-proxy` is what normally makes Service addresses work, including the address of the API server. So Cilium cannot use that address to reach the API server before Cilium itself is running. It gets the node's real address instead. That address exists only after the cluster is created, which is why it is passed on the command line.

`helm upgrade --install` means "install it, or upgrade it if it is there". This one form is what makes the script safe to run again.

The database password is generated once and never written into a file of the repository:

```sh local
if ! kubectl -n shop get secret shop-db >/dev/null 2>&1; then
  pw=$(openssl rand -hex 16)
  kubectl -n shop create secret generic shop-db --from-literal=POSTGRES_PASSWORD="$pw" \
    --from-literal=DATABASE_URL="postgres://shop:$pw@postgres:5432/shop?sslmode=disable"
fi
```

The `if` is essential. PostgreSQL reads `POSTGRES_PASSWORD` only when it creates an empty data folder. A new password on the second run would update the Secret but not the database, and every login would fail.

`sslmode=disable` is acceptable only because both ends are pods of a one-node lab. A real database connection is encrypted.

Last, `kind load docker-image` copies your three images into the node. A kind node has its own image store and cannot see the images of your Docker. The chart uses `imagePullPolicy: IfNotPresent`, so the kubelet uses the loaded copy and never looks for `shop/api` in a public registry. Then the script waits for the database and the queue, and installs the services with `helm ... --wait`.

**What can fail, and how you see it.**

| Symptom | Likely cause |
|---|---|
| `wrong cluster: ...` | your kubeconfig file for `shop` points elsewhere. Delete the cluster and run again |
| Stops at the Cilium step after 8 minutes | the machine is short of memory, or the chart could not be downloaded |
| `ImagePullBackOff` on a shop service | the image was not loaded into the node |
| `port is already allocated` | something else uses port 9088 or 9448 |
| A service step times out | run `kubectl -n shop get pods` and `describe` the pod that is not ready: see [[troubleshooting]] |

### The kind cluster

`cluster/kind-shop.yaml` describes the cluster as a file, which is the first step of [[infrastructure-as-code]].

```yaml local
networking:
  disableDefaultCNI: true
  kubeProxyMode: none
  podSubnet: 10.20.0.0/16
  serviceSubnet: 10.30.0.0/16
nodes:
  - role: control-plane
    labels:
      shop.local/gateway: "true"
    extraPortMappings:
      - { containerPort: 80, hostPort: 9088, listenAddress: 127.0.0.1, protocol: TCP }
      - { containerPort: 443, hostPort: 9448, listenAddress: 127.0.0.1, protocol: TCP }
```

The first two lines stop kind from installing its own pod network, because Cilium does both jobs. Until it does, the node stays `NotReady`. The label marks the node on which the Gateway listens. The two port mappings replace a cloud load balancer, and `127.0.0.1` keeps the lab reachable from your machine only.

The matching choice in `cluster/cilium-values.yaml` is `gatewayAPI.hostNetwork.enabled: true`. The Gateway's proxy listens directly on the node's port 80, because there is no load balancer to give it an address. Binding a port below 1024 needs an extra Linux capability, which the `envoy.securityContext` lines grant. Only port 80 has a listener. Port 443 is mapped and ready for a TLS exercise ([[tls-certificates]]).

### The platform manifests, in order

`platform/` holds what every service needs and no single service owns. The numbers in the names give the order.

`00-gateway.yaml` creates the way in. `01-namespace.yaml` creates the fence before anything runs inside it. `02-postgres.yaml` and `03-redis.yaml` then add the database and the queue, each with its own two network policies.

The namespace file is the most instructive. It sets four limits on a whole environment:

```yaml local
labels:
  shop.local/routes: "true"
  pod-security.kubernetes.io/enforce: restricted
```

The first label lets this namespace attach routes to the Gateway. The second refuses any pod that does not meet the strict security profile ([[pod-security]]). That is why every workload in the lab runs as a non-root user with all capabilities dropped.

A **ResourceQuota** caps what the namespace may request in total, including 25 pods. A **LimitRange** gives defaults to containers that state none ([[resources]]). Then `default-deny` blocks all traffic to and from every pod, and `allow-dns` opens the one path everybody needs: port 53 to the cluster DNS.

> [!WHY]
> Access is granted **by capability**, not by service name. The database accepts any pod that carries the label `shop.local/uses-db: "true"`, and a second policy lets those pods send to it. A new service gets database access by setting one value in its file. Nobody edits the database's policy. [[network-policy]] explains how the two directions combine.

PostgreSQL and Redis are StatefulSets with a volume claim each, so their data survives a pod restart ([[storage]], [[data-services]]). Two settings are deliberate:

- PostgreSQL runs with `max_connections=30`. The limit is low so that you can reach it in a load test and see what it looks like.
- Redis runs with `--maxmemory-policy noeviction`. A queue must never drop entries silently to save memory. When Redis is full it refuses new writes, and the error is visible.

Each also has `readOnlyRootFilesystem: true`. The places that must be writable are separate volumes: the data folder, and for PostgreSQL also `/tmp` and its socket folder.

### One chart, many services

`chart/` is a single Helm chart. Each service is one release of that chart with its own values file in `env/`. [[helm]] teaches the mechanism. Here is the design.

```mermaid
flowchart LR
  chart["chart/ (templates and defaults)"] --> a[release shop-api]
  chart --> w[release shop-worker]
  chart --> e[release shop-edge]
  va[env/shop-api.yaml] --> a
  vw[env/shop-worker.yaml] --> w
  ve[env/shop-edge.yaml] --> e
```

The alternative is three charts that are copies of each other. Then a security fix must be made three times, and one copy is forgotten. With one chart, a service states only how it differs:

`shop-edge` has two replicas, a public route and a disruption budget. `shop-api` turns on the migration and uses the database and the queue. `shop-worker` uses both too, and has no port.

Here is one whole values file:

```yaml local
image: { repository: shop/edge, tag: v1 }
replicas: 2
probes: { ready: /healthz }
calls: [{ app: shop-api, port: 8080 }]
route: { enabled: true, host: shop.localhost }
pdb: { enabled: true }
config: { API_URL: "http://shop-api", TRUSTED_PROXIES: 1, RATE_PER_MINUTE: 60 }
```

The service's name is the release name, so it appears nowhere in the file. `port: 0` turns off the Service, the ports and the probes in one step. A queue worker has no one to call it.

**What the templates do, and why.**

The image must be given. `required` makes a missing value an error at render time, with a message that names it:

```yaml local
{{ required "image.repository is required" .Values.image.repository }}
```

A change of settings must restart pods. A ConfigMap change alone does not: environment variables are read once, at start ([[config]]). So the pod template carries a fingerprint of the settings:

```yaml local
annotations:
  checksum/config: {{ .Values.config | toJson | sha256sum }}
```

> [!TRAP]
> The fingerprint covers `config` only. If you change the Secret `shop-db`, no pod restarts, and the old password stays in use until something else restarts them. Run `kubectl -n shop rollout restart deploy/shop-api` after you change a Secret.

Rollouts never reduce capacity, and pods leave politely:

```yaml local
strategy: { rollingUpdate: { maxSurge: 1, maxUnavailable: 0 } }
lifecycle: { preStop: { sleep: { seconds: {{ .Values.preStopSeconds }} } } }
```

The `preStop` sleep gives the cluster a few seconds to stop sending traffic before the process is told to end ([[probes-and-lifecycle]]). It uses the built-in `sleep` action because the image has no shell.

The schema migration is a **hook**: a Job that Helm runs before an install or upgrade, and waits for. If it fails, the new version is not rolled out. Because it runs before the release's own objects exist, it uses none of them: no ServiceAccount of the chart and no ConfigMap. It reads the Secret, which `up.sh` made earlier, and it carries the `uses-db` label so that the database admits it.

The network template writes a NetworkPolicy from `calls` and `calledBy`. The port it names is the **pod's** port, 8080, not the Service's port 80, because a policy sees the real destination. For the public route it also writes a `CiliumNetworkPolicy`. The Gateway's proxy is not a pod with labels, so the standard policy kind cannot name it.

`helm template shop-api chart -n shop -f env/shop-api.yaml` prints the manifests without a cluster. Read them before you apply a chart you changed.

### check.sh: what a health check should prove

**What it is for.** It answers one question: can a user place an order and have it completed? Pods that show `Running` do not answer that.

**How to run it.** `./check.sh`. You can set `URL`, `HOST` and `WAIT` (seconds to wait for the worker, 12 by default).

**What it does.** Three checks, each one hop deeper:

```sh local
r=$(ask "$URL/whoami");            code=${r##*$'\n'}
[ "$code" = 200 ] || bad "gateway -> edge: HTTP $code"

r=$(ask -X POST "$URL/api/orders" -d '{"item":"check","qty":1}'); code=${r##*$'\n'}
[ "$code" = 201 ] || bad "edge -> api -> database: HTTP $code  $(head -1 <<<"$r" | cut -c1-120)"

for _ in $(seq "$WAIT"); do
  case "$(ask "$URL/api/orders/$id")" in *'"status":"done"'*) echo "ok    queue -> worker -> database"; exit 0;; esac
  sleep 1
done
bad "queue -> worker: order $id still not done after ${WAIT}s"
```

`ask` is `curl` with a 4 second timeout that adds the status code as a last line. `${r##*$'\n'}` keeps only that line.

**Why it is built this way.**

- It tests from **outside**, on the same path a user takes: Gateway, Service, pod, database.
- It does a real write and follows it to the end. A system can accept orders and never process them.
- It says **where** it stops, never why. The "why" is your job, and the place narrows the search.
- The exit code is 0 or 1, so another script or a pipeline can use it ([[ci-pipelines]]).

**How to read a failure.**

| `FAIL` line | Look at |
|---|---|
| `gateway -> edge: HTTP 000` | nothing answered: the cluster, the port mapping, the Gateway, the policy that admits its proxy |
| `gateway -> edge: HTTP 404` | the route: is it accepted by the Gateway? |
| `edge -> api -> database: HTTP 502` | `shop-api`: its Service, endpoints and pods |
| `edge -> api -> database: HTTP 429` | the edge's rate limit |
| `queue -> worker: ...` | the worker, Redis, and the API's log line `order stored but not queued` |

The check writes a real order each time, which is acceptable only in a lab.

### break.sh and the drills: fault injection

**What it is for.** To practise finding faults that you did not cause knowingly. **Fault injection** means breaking a system on purpose in a controlled place.

**How to run it.**

```sh local
./break.sh          # a random fault
./break.sh 7        # that fault
./break.sh reveal   # what was done
./break.sh fix      # put everything back
```

**What it does.** It refuses to run unless the context is `kind-shop`. It applies one of twelve faults, writes its number to `~/.kube/shop-drill`, and tells you to start the clock. It does not tell you what it did. `reveal` reads the number back.

```sh local
[ "$(kubectl config current-context)" = kind-shop ] || { echo "not kind-shop, stopping"; exit 1; }
...
random) n=$((RANDOM % COUNT + 1)); fault $n; echo $n >"$STATE"
```

Each fault is one small change of the kind that happens by mistake. Try to find a fault before you read its row.

| # | The change | What it teaches |
|---|---|---|
| 1 | Service selector has a typo | a Service with no endpoints: [[services]] |
| 2 | Service `targetPort` is wrong | endpoints exist, connections fail |
| 3 | egress policy to Redis removed | a hang, not an error, and possible duplicate orders |
| 4 | wrong database password, API pods deleted | running but never ready |
| 5 | namespace label for routes removed | the Gateway rejects the route |
| 6 | policy that admits the Gateway proxy removed | blocked before the first pod |
| 7 | `DB_MAX_CONNS` set to the word `five` | a crash at start whose last log line names the cause |
| 8 | worker scaled to zero | nothing is broken and nothing works |
| 9 | DNS policy removed, edge pods deleted | names stop resolving |
| 10 | quota allows 1 pod, API pods deleted | the reason is in the ReplicaSet's events |
| 11 | Redis memory limit set to 1 kB | `201` to the caller, work lost in silence |
| 12 | rate limit set to 0 | every API call gets `429` |

Several faults delete pods after the change. A running process keeps its old settings and often its old connections, so without a restart the fault might not show for hours. Real incidents are like that: the change and the symptom are far apart in time.

`fix` shows what "put it back" takes:

```sh local
kubectl apply -f platform/01-namespace.yaml -f platform/02-postgres.yaml -f platform/03-redis.yaml >/dev/null
...
for s in api worker edge; do
  helm upgrade --install shop-$s chart -n shop -f env/shop-$s.yaml --server-side=true --force-conflicts >/dev/null
done
```

It reapplies the files, which restores deleted policies. It rebuilds the Secret and resets the Redis limit. Helm 4 will not overwrite a field that `kubectl patch` changed unless you say `--force-conflicts`, because that field now has another owner. The API goes first, because its migration Job needs a free place in the quota.

This is the idea behind [[gitops]].

**The drill target.** `drills/base.yaml` is a smaller playground: two web pods, their Service and a `client` pod with `curl`. Apply it to an empty namespace, break one field by hand, and find it from the client. [[break-fix-drills]] gives you more of this practice.

### load.js: a load test with a verdict

**What it is for.** To see how the system behaves when requests arrive faster than it can serve them ([[performance-capacity]]). It uses k6, an open source load tool.

**How to run it.** The edge allows each client 60 requests a minute. Lift that limit first, or you only test the limiter:

```sh local
export KUBECONFIG="$HOME/.kube/kind-shop.conf"
helm upgrade shop-edge chart -n shop -f env/shop-edge.yaml --set config.RATE_PER_MINUTE=10000000 --wait
k6 run load.js
RATE=35 FOR=30s PATH_='/api/debug/hold?ms=200' k6 run load.js
```

Run `helm upgrade` once more without `--set` to restore the limit.

**What it does.**

```js local
export const options = {
  scenarios: { steady: { executor: 'constant-arrival-rate', rate, timeUnit: '1s', duration: __ENV.FOR || '40s',
    preAllocatedVUs: 50, maxVUs: 300 } },
  thresholds: { http_req_failed: ['rate<0.01'], http_req_duration: ['p(95)<300'] },
};
```

There is one **stage**: a steady rate, 20 requests a second for 40 seconds by default. A **VU** (virtual user) is one worker inside k6 that sends a request and waits for the answer. k6 starts more of them when answers get slow, up to 300.

> [!WHY]
> `constant-arrival-rate` is an **open model**: new requests arrive on schedule whether or not the old ones finished. Real users behave like that. A closed model, where a fixed number of users each wait for an answer, sends less when the system slows down, and so hides the problem you are looking for.

A **threshold** is a pass or fail rule: fewer than 1% failed requests, and 95% of requests faster than 300 ms. When a rule is broken, k6 exits with a non-zero code, so a pipeline can stop a release on it.

The two debug paths exist to create two different kinds of pressure. `/debug/burn` uses CPU. `/debug/hold` keeps a database connection busy without using CPU. With a pool of 5 connections and 200 ms per request, one API pod can serve about 25 such requests a second. Above that, requests queue, latency climbs, and CPU stays low. An autoscaler that watches CPU would not react ([[autoscaling]]).

**What can fail.** Many `429` answers mean the limit was not lifted. `dropped_iterations` in the summary means k6 itself could not keep the rate, so the numbers describe the test tool as much as the system. Numbers from a laptop are not capacity figures. The shape of the curve is what carries over.

## Part A: the Go services

The three programs are small on purpose. Each shows a few production habits you can recognise in any language.

One order passes through them like this. Watch where the caller gets its answer: before the work is done.

```mermaid
sequenceDiagram
  participant C as Caller
  participant E as edge
  participant A as api
  participant D as PostgreSQL
  participant R as Redis
  participant W as worker
  C->>E: POST /api/orders
  E->>A: POST /orders
  A->>D: insert, status new
  A->>R: add order id
  A-->>E: 201
  E-->>C: 201
  W->>R: read
  W->>D: status done
  W->>R: acknowledge
```

### The shared kit package

`app/internal/kit` holds what all three share: reading settings, JSON logs, request metrics and clean shutdown. A fix made there reaches every service.

```go local
// Must reads a setting that has no sensible default and names it when it is missing.
func Must(key string) string {
	v := os.Getenv(key)
	if v == "" {
		slog.Error("required setting is missing", "key", key)
		os.Exit(1)
	}
	return v
}
```

A missing setting stops the program at start, with the name in the last log line. That is far better than a failure an hour later on the first request.

`Measure` records a histogram of response times. Its label is the route (`GET /orders/{id}`), never the real path, because one time series per order number would fill the metrics store ([[observability]]). `Stop` turns `SIGTERM`, the signal the kubelet sends, into a cancelled context, and `Serve` then gives requests in progress 20 seconds to finish. That fits inside the pod's 30 second grace period, with the 5 second `preStop` sleep.

### edge

The edge is the only service reachable from outside. It limits each client and passes `/api/...` on to the API, without the `/api` prefix.

To limit a client it must know who the client is. Behind a proxy, the connection comes from the proxy. The proxy adds the caller's address to the end of the `X-Forwarded-For` header:

```go local
hops := strings.Split(strings.Join(r.Header.Values("X-Forwarded-For"), ","), ",")
if len(hops) >= trusted {
	if ip := strings.TrimSpace(hops[len(hops)-trusted]); ip != "" {
		return ip
	}
}
```

With one trusted proxy, only the last entry counts. Everything before it was written by the caller and can be a lie. `main_test.go` proves this with a caller who sends a false address: run it with `go test ./...` in `lab/app`.

The limit is counted in each pod's memory. With two edge pods a client can get up to twice the limit. A shared counter would fix that and would add a dependency to every request. The open endpoint `/whoami` shows what a pod believes about you.

### api

The API owns the database schema. The same program has a second mode, `api migrate`, which the chart's hook runs. So the code and the schema it expects are always the same version.

It has two health endpoints, and the difference between them matters:

| Path | Checks | On failure |
|---|---|---|
| `/healthz` | the process answers | the container is restarted |
| `/readyz` | the database answers | the pod gets no traffic |

If liveness depended on the database, a database outage would restart every API pod and make the outage worse ([[probes-and-lifecycle]]).

The API has one weakness, left in on purpose:

```go local
if err := queue.XAdd(r.Context(), &redis.XAddArgs{Stream: "orders", ...}).Err(); err != nil {
	slog.Error("order stored but not queued", "id", o.ID, "err", err)
}
reply(w, http.StatusCreated, o)
```

The order is in the database, the queue write failed, and the caller still gets `201`. That order is never processed. The usual cure is an **outbox table**: write the order and a "to be sent" row in one database transaction, and let a separate loop send the rows to the queue. Drill 11 makes you meet this.

### worker

The worker has no port. It reads order numbers from a Redis stream with a **consumer group**: each entry goes to one consumer and stays "pending" until that consumer acknowledges it. So a crash loses nothing:

```go local
left, _, err := queue.XAutoClaim(ctx, &redis.XAutoClaimArgs{Stream: stream, Group: group,
	Consumer: me, MinIdle: 30 * time.Second, Start: "0", Count: 10}).Result()
```

Each round, it first takes over entries that another worker held for more than 30 seconds. This means an order can be handled twice, so the work must be safe to repeat:

```sql local
UPDATE orders SET status = 'done' WHERE id = $1::bigint AND status <> 'done'
```

The word for this is **idempotent**: doing it again changes nothing. An order that was started is also finished during shutdown, because the handler does not use the shutdown context.

### The Dockerfile

```dockerfile file=Dockerfile local
FROM golang:1.25-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
ARG CMD
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/app ./cmd/${CMD}

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /out/app /app
USER 65532:65532
ENTRYPOINT ["/app"]
```

One file builds three images, chosen by `--build-arg CMD=api`. The module files are copied first, so the download layer is reused until a dependency changes ([[containers]]). The final image holds the program and almost nothing else: no shell and no package manager. That is safer and smaller. The price is that `kubectl exec ... sh` does not work in these pods.

## Part A: the AWS files

> [!WARNING]
> The `aws/` folder is for a real AWS account and costs money by the hour. Use a separate sandbox account, set a budget alert first, and delete everything the same day.

The folder has the files you apply while you build `shop` on EKS by hand, plus a script that removes it all. It has **no script that creates** the AWS resources: creating them yourself is the lesson of [[eks-networking]], [[eks-identity]] and [[eks-production]].

### env.sh: the guard

Source it in every terminal, from the `lab` folder: `. aws/env.sh`. It sets the profile and region, and defines three helpers.

```sh local
guard() {
  local a; a=$(aws sts get-caller-identity --query Account --output text) || return 1
  if [ "$a" = "${LAB_ACCOUNT:-unset}" ]; then echo "account $a, region $AWS_REGION: ok"; else echo "WRONG ACCOUNT $a (expected ${LAB_ACCOUNT:-unset}). Stop." >&2; return 1; fi
}
```

A profile is only a name. Keys in environment variables silently win over it. The account number comes from AWS itself, so `guard` compares that. You set the expected number once with `save LAB_ACCOUNT 123456789012`, using your own number.

`save NAME value` stores an ID in `~/.aws-shop-lab.env`, so that a new terminal still knows it. It refuses an empty value, `None` or `null`, which are what a failed command leaves behind. `tags` produces the `Name` and `project=shop-lab` tags, which is how the cleanup finds things.

### destroy.sh: cleanup in the right order

It asks you to type `shop-lab`, then removes things in the order in which AWS allows it.

```mermaid
flowchart TD
  k["1 inside the cluster: Gateway, namespace, disks"] --> n[2 node group, then cluster]
  n --> d[3 database]
  d --> net[4 network, only if tagged]
  net --> r["5 image repositories, bucket, roles"]
  r --> c[6 search for leftovers]
```

Step 1 is the one people get wrong. The load balancer and the disks were not made by you. Controllers inside the cluster made them. If you delete the cluster first, nothing is left to remove them, and you keep paying. So the script deletes the Kubernetes objects and then waits until the things are really gone:

```sh local
try kubectl delete gateway --all -n gateway-system --wait=false
gone "the load balancer" kubectl --request-timeout=5s -n gateway-system get svc -o 'jsonpath={.items[?(@.spec.type=="LoadBalancer")].metadata.name}'
```

- `try` runs a command. "Does not exist" counts as success, so the script is safe to run again. Any other error is printed and counted.
- `gone` asks every 5 seconds until the answer is empty, for at most 5 minutes.
- The network is deleted only if the VPC carries the tag `project=shop-lab`.
- At the end it looks for volumes, NAT gateways, addresses, VPCs, databases and clusters that are left. It prints `clean` or `NOT clean` and exits with 1 in the second case.

> [!WARNING]
> Step 5 deletes the image repositories `shop/edge`, `shop/api` and `shop/worker`. Those names do not start with `shop-lab`. Never run the script in an account where they hold something else.

### Policies: who may do what

`aws/policies/` holds IAM documents. A **trust policy** says who may wear a role. A **permission policy** says what the wearer may do.

| File | Kind | Gives |
|---|---|---|
| `trust-eks.json` | trust | the EKS service may wear the cluster role |
| `trust-ec2.json` | trust | a node may wear the node role |
| `trust-pod-identity.json` | trust | a pod may wear a role, through EKS Pod Identity |
| `cilium-operator.json` | permission | create network interfaces and assign pod addresses |
| `app-s3.json` | permission | list one bucket, read, write and delete its objects |
| `ci.json` | permission | push images to `shop/*` and find the cluster. Nothing else |

Replace the words `ACCOUNT` and `BUCKET` with your own values before use. Note how narrow `ci.json` is: the pipeline gets no AWS right to change infrastructure. Its rights inside the cluster come from Kubernetes RBAC.

### The manifests

| File | What it does | Read |
|---|---|---|
| `cilium-values.yaml` | pods get real VPC addresses, in blocks, so a node holds more of them | [[eks-networking]] |
| `storageclass.yaml` | encrypted `gp3` disks, created in the zone where the pod lands | [[storage]] |
| `rbac.yaml` | a deployer Role for `shop:deployer`, and view rights on routes for `shop:viewers` | [[rbac]], [[eks-identity]] |
| `gateway.yaml` | the Gateway behind a network load balancer, target type `instance` because no pod stands behind it | [[eks-networking]] |
| `rds-policy.yaml` | egress to the database subnets. The ranges are examples: use yours | [[network-policy]] |
| `db-setup.yaml` | a one-time Job that creates the application's own database login from a short-lived Secret `db-admin` | [[eks-production]] |
| `files-check.yaml` | a throwaway pod that shows which IAM role a pod gets | [[eks-identity]] |

`rbac.yaml` binds rights to **group names**. AWS puts the group on the request; these bindings give it a meaning. `db-setup.yaml` exists so that the application never uses the database administrator's password. Delete the `db-admin` Secret and the Job as soon as the Job has completed.

## Part A: the platform tool labs

The part "Platform tools" has one folder per tool under `lab/`. Each folder is small and stands alone: a `README.md` that lists the files and the order to apply them, a script that creates the cluster, and the manifests the chapter shows.

| Folder | What it sets up | Runs on | Chapter |
|---|---|---|---|
| `lab/argocd/` | Argo CD from its Helm chart, a project, Applications, an ApplicationSet, a Kustomize base with overlays, and sync hooks | kind on Docker Desktop | [[argo-cd]] |
| `lab/rollouts/` | Argo Rollouts with a Gateway, Prometheus, an AnalysisTemplate, a canary Rollout with a good and a bad release, and a blue-green Rollout | kind on Docker Desktop | [[argo-rollouts]] |
| `lab/karpenter/` | An EKS cluster with Karpenter, an EC2NodeClass, a NodePool, a workload that forces new nodes, and headroom pods | AWS: costs money | [[karpenter]] |
| `lab/keda/` | KEDA, a queue, a worker, a ScaledObject, a ScaledJob, the HTTP add-on, and one example per common scaler | kind on Docker Desktop | [[keda]] |
| `lab/policy/` | Admission policies, Kyverno and Gatekeeper with a starter set of rules and their tests | kind on Docker Desktop | [[policy-as-code]] |
| `lab/addons/` | cert-manager, the External Secrets Operator, Reloader and metrics-server with a small example of each | kind on Docker Desktop | [[platform-addons]] |
| `lab/mesh/` | Istio, Linkerd or Cilium, each on its own cluster, with a demo app, a route and a traffic generator | kind on Docker Desktop | [[service-mesh]] |

Three habits are the same in every folder, and they are worth copying into your own scripts:

1. **A cluster of its own, with a kubeconfig file of its own.** Each script creates a named kind cluster and writes its access file to a separate path, so a command can never land on another cluster by accident.
2. **Pinned versions.** Every chart and every tool has an exact version in the script, and the README says which versions the files were checked against.
3. **A guard before anything that costs money.** `lab/karpenter/env.sh` refuses to continue until you name your sandbox account and are signed in to exactly that account, and `destroy.sh` removes Karpenter's nodes before it deletes the cluster.

> [!WARNING]
> None of these folders is run by the course's checks: the scripts and manifests were checked for syntax only. Read a script before you run it, as you would with any script from the internet.

## Part B: the automations of this site

The website is a set of static files. There is no server program behind it, and yet its pages run a real cluster. These scripts make that possible and keep the chapters honest.

Read this diagram from the top. Text and image lists go in, checks stand in the middle, and a folder of plain files comes out. `npm run images`, `npm run build`, `npm run serve` and `npm test` run the four main scripts.

```mermaid
flowchart TD
  md["content/*.md and course.json"] --> build[build.mjs]
  list[images.json and images/app] --> reg[registry.mjs]
  reg --> folder["registry/ (static files)"]
  build --> dist["dist/ (the site)"]
  folder --> dist
  dist --> test["test.mjs: headless cluster"]
  md --> diag["diagrams.mjs: parse check"]
  test --> pub[Published site]
  diag --> pub
```

The page shell and the **Visualize** tab are described in [[site-design]]. Two more scripts stand at the end of the line: `ui.mjs` tests the finished site in a browser, and `deploy.mjs` publishes it.

### registry.mjs: a container registry made of files

**What it is for.** Pods in the browser cluster have to pull images from somewhere. The reading side of a registry is only `GET` requests, so a folder with the right file names on any static host is a registry. See [[containers]] for manifests, layers and digests.

```text
/v2/<repository>/manifests/<tag or digest>   the list of an image's parts
/v2/<repository>/blobs/<digest>              one part: the config or a layer
```

**How to run it.** `npm run images`. It needs the internet, and Go for the demo app. It does not need Docker.

**Mirroring an existing image.** For each entry of `images.json` it does this:

1. Ask the upstream registry for the manifest. A `401` answer names a token service. An anonymous token is enough for public images.
2. If the answer is an index (one entry per processor type), pick `linux/arm64`, because that is what the cluster in the page runs.
3. Fetch the config and every layer, and **verify each digest**:

```js local
const data = await blob(part.digest);
if (sha256(data) !== part.digest) throw new Error(`${part.digest}: the bytes do not match the digest`);
```

4. Write the blobs, and write the manifest twice: under its tag and under its digest, because a client may ask either way.

The manifest is stored as the exact bytes that arrived. Its digest is a hash of those bytes, so reformatting the JSON would break it.

**Building the demo app without Docker.** An image is a list of compressed tar archives plus a config file. So the script cross-compiles the Go program for `linux/arm64`, puts that one file into a tar archive that it writes itself, compresses it, and adds it as a layer on top of `busybox`.

```js local
header.write("00000000000\0", 136); // time 0, so the archive is the same on every build
...
const layer = gzipSync(tar, { level: 9 });
rootfs: { type: "layers", diff_ids: [...baseConfig.rootfs.diff_ids, sha256(tar)] },
layers: [...baseManifest.layers, { mediaType: "application/vnd.oci.image.layer.v1.tar+gzip", digest: sha256(layer), size: layer.length }],
```

Notice the two different hashes. The **config** lists the hash of the uncompressed tar (`diff_ids`). The **manifest** lists the hash of the compressed bytes that travel over the network. Mixing them up gives an image that downloads and then fails to unpack.

The file times are zero, the creation date is fixed in `images.json`, and the Go build ID is removed. So the same source and tools give the same digest. Three tags (`v1`, `v2`, `v3`) share the same program and differ only in environment variables. `v3` sets `CRASH_ON_START=true`.

**Why the file names contain `sha256:`.** The registry protocol puts the digest, including that prefix, into the URL. A static host maps a URL path to a file name, so the file must be named exactly like that.

> [!TRAP]
> Windows does not allow `:` in file names. A checkout of the `registry/` folder fails there. Use Linux, macOS or WSL.

**What can fail.** An upstream answer other than success stops the run and prints the URL and status. An image without an `arm64` variant is refused. A single part over 95 MiB is refused, because GitHub does not accept files of 100 MiB or more. Downloads are cached in `.cache/blobs` by digest, so a second run fetches only what is new. Old files are not deleted from `registry/`. After you remove an image from the list, delete the folder and build again.

### images/app/main.go: the demo app with failure switches

**What it is for.** Most lessons need an application that can be healthy, slow or broken on demand. It uses only Go's standard library, so it is small and builds anywhere.

| Switch | Effect | Teaches |
|---|---|---|
| `CRASH_ON_START`, `CRASH_AFTER` | exit with code 1 | CrashLoopBackOff |
| `STARTUP_DELAY` | listen late | startup probes |
| `READY_AFTER`, `/admin/ready?on=false` | `/readyz` fails | readiness |
| `/admin/hang` | `/healthz` fails | liveness restarts |
| `/admin/hog?mb=100` | take memory | memory limits |
| `IGNORE_SIGTERM` | do not stop | forced kill, exit code 137 |
| `REQUIRE_ENV` | exit if a variable is missing | configuration errors |
| `app job` with `FAIL_RATE` | end with 0 or 1 | Jobs and retries |

Two details show care. The memory hog writes into every block it allocates:

```go local
block[j] = byte(j) // touch every page, or the kernel hands out nothing
```

And the program speaks just enough of the Redis protocol for `/visits` by hand, so that it needs no library. Values of environment variables whose names contain `password`, `secret` or `token` are hidden in `/env`.

On a bad value, such as `DRAIN=abc`, it stops and names the variable. Its log lines say what it is doing and why, because reading logs is what the lessons practise.

### build.mjs: the site generator

**What it is for.** It turns the Markdown chapters into complete HTML pages, which can be read without JavaScript.

```sh local
node scripts/build.mjs                        # build dist/
node scripts/build.mjs --lint automation-index   # check one chapter, write nothing
node scripts/build.mjs --strict               # also fail on a missing chapter
```

**What it does.** It reads `course.json`, checks every chapter's front matter, renders the Markdown and writes the pages, a search index, the cluster's files and the image registry. If there is any problem, nothing is written.

**Custom blocks.** The word after the three backticks decides what a block becomes:

| Block | Becomes |
|---|---|
| `sh run` | a command with a Run button |
| `file=name.yaml` | a file saved into the terminal, optionally with an Apply button |
| `local` | text for your own machine, with a Copy button only |
| `task`, `predict`, `setup` | a checked task, a folded question, a cluster preparation |
| `mermaid`, `output` | a diagram, an example output |

While it renders, it also records a list of **steps** for each chapter: every file, command, setup and checked task, in page order. That list is what the checker replays. One source produces both the page and the test, so they cannot drift apart.

**The command lint.** The terminal in the browser is a small shell with a short list of tools. A chapter that says `curl` would fail only when a reader presses Run. So the build reads every runnable command first:

```js local
const TOOLS = new Set(("kubectl k wget grep head tail cut sort uniq wc tr base64 cat ls mkdir ...").split(" "));
...
if (!TOOLS.has(words[0])) found.push(`"${words[0]}" does not exist in the browser terminal ...`);
```

It takes quoted strings out, looks inside every `$(...)`, and checks the first word of each command. It also knows the limits of the cluster: here-documents, `kubectl logs --previous`, `kubectl top`, commands that never return, and images that are not in the registry. Text inside quotes is not checked, so a command you run inside a pod with `sh -c '...'` is only tested by running it.

The lint also reports unknown `[[links]]`, duplicate task IDs, unknown skills and tasks without a solution. A link to a chapter that exists in `course.json` but is not written yet is a warning, not an error.

### lab-runner.mjs and lab.mjs: a cluster without a person

**What it is for.** The cluster exists only inside a browser. To test commands from a terminal, a script has to drive a browser.

**How to run it.**

```sh local
npm run build
node scripts/lab.mjs -c 'kubectl get nodes'
```

`lab.mjs` splits your text into statements, runs each one, and prints the output, the exit code and the time. It exits with 0 only if every statement did.

**What the runner does.** It serves `dist/` on a free local port, starts Chrome without a window, and opens `probe.html`, a hidden page that holds one cluster session. Each lab gets a private browser context, so nothing is left from the last one. Every extra hidden frame is one more node.

A command that never returns cannot be cancelled. After the timeout the runner marks the session as stuck and refuses further commands, instead of reporting nonsense for them.

**The slot lock.** Each cluster takes several hundred megabytes, so at most three run at once on a machine (`LAB_SLOTS` changes this). The lock is a folder, because creating a folder either succeeds or fails, with nothing in between:

```js local
mkdirSync(dir);                 // throws if another process has this slot
writeFileSync(path.join(dir, "pid"), String(process.pid));
```

A crashed process leaves its folder behind. The next one reads the process ID and asks whether that process still exists, with `process.kill(pid, 0)`, which sends no signal. If it is gone, the slot is taken over. A folder without a process ID is left alone for 20 seconds, because its owner may be writing it now. This is a lock for one developer's machine, not a distributed lock. After 45 minutes of waiting it gives up.

### test.mjs: the chapter checker

**What it is for.** To prove that every command in the course works and that every task can be done.

**How to run it.** `npm run build`, then `node scripts/test.mjs pods`. Add `--verbose` to see each step.

The order for one task is what gives the check its value. Watch for the two test runs.

```mermaid
sequenceDiagram
  participant T as test.mjs
  participant C as Fresh cluster
  T->>C: files and commands, in page order
  T->>C: task test (should fail)
  T->>C: task solution
  loop up to 40 tries
    T->>C: task test
  end
  C-->>T: exit 0 means the task works
```

**What it does.**

- It stops at once if the lint finds a problem.
- It opens a fresh cluster for each chapter and replays the steps.
- A command must exit with 0, or must fail if its block says `fails`.
- Blocks marked `interactive` are skipped and listed in the notes.
- If a test already passes before the solution, you get a note: the reader would have nothing to do.

**What it does not do.** It does not compare your `output` blocks with real output, and it cannot judge self-check tasks. A `setup` block with `reset: true` wipes the cluster before its hidden script runs, as the button does, and the chapter's files are saved again afterwards. That is what keeps the drills of one chapter apart.

A failure names the chapter, the step, the command and the last lines of output. The exit code is 1.

### diagrams.mjs: the diagram checker

A Mermaid diagram with a mistake shows up only in the browser, as an error box. This script finds every `mermaid` block, renders it in a headless Chrome with the same Mermaid version the site ships, and reports the file and line of any that do not parse.

```sh local
node scripts/diagrams.mjs automation-index
```

It also warns when a diagram is wider than 1500 pixels, because it would be shrunk until the labels are hard to read. A parse error makes it exit with 1. The width warning does not.

### serve.mjs: the local web server

`npm run serve` serves `dist/` on `127.0.0.1` under the same path prefix the published site uses. A link that works here works there. It listens on your machine only, and it refuses paths that lead outside the folder. The lab runner uses the same function, so tests load the site the way a reader does.

### links.mjs: every link to another site answers

The chapters end with reading lists, and a dead link there wastes the reader's time. This script collects every link to another site from the text (not from code blocks), asks each address once, and fails on anything that does not answer.

```sh local
node scripts/links.mjs                 # all chapters
node scripts/links.mjs argo-cd keda    # only these
node scripts/links.mjs --list          # print the links, ask nothing
```

| Result | Meaning |
|---|---|
| answers | The site returned the page. |
| could not check | The site refuses automated requests (it answered 401, 403 or 429). Open these by hand once; they do not fail the run. |
| broken | Not found, gone, a server error or no answer after a second try. The run fails and names the chapter and line. |

Good answers are remembered for a day in `.cache/links.json`, so a second run only asks for what failed or is new.

### ui.mjs: the site, tested as a reader uses it

The chapter checker proves the commands. This script proves the page. It builds the site into a folder of its own, serves it, and drives a headless Chrome through what a reader does:

```sh local
node scripts/ui.mjs
```

| Step | What must be true |
|---|---|
| Open the first page | No script error, no failed request, the diagrams are drawn |
| Start the cluster | Two nodes are ready |
| Press **Run**, then run three commands in a row | Each is typed into the terminal and waits for the one before |
| Open **Visualize** | The changes are filed under the command that caused them, and the read-only commands are named as such |
| Type a command by hand | The page notices it and shows its changes |
| Go to another chapter | The cluster and its objects are still there |
| Search, then **Reset** | Results appear; the cluster is empty again |
| Click through a whole chapter and solve its first task | The check passes and the chapter list shows 1 of 2 |
| Open a chapter that needs three nodes | Three nodes are ready and drawn |
| Open a chapter and look at its layout | Every section has its coloured band, the facts and the contents are there, the typeface is loaded, the open chapter is visible in the chapter list, and a contents link jumps to its section |
| Phone-sized window | The page is not wider than the screen |

Each step either passes or adds a line to a list of problems, with a screenshot in `.cache/ui/`. Any problem makes the script exit with 1.

### deploy.mjs: publishing

```sh local
npm run deploy
node scripts/deploy.mjs --dry-run     # build and commit locally, push nothing
```

It builds the site in strict mode (a missing chapter or any lint problem stops it), then makes one commit that holds only `dist/` and pushes it, forced, to the branch `gh-pages`. GitHub Pages serves that branch. Three choices are worth copying:

- **It refuses to publish a site that does not build cleanly.** The check sits in the path to production, not beside it.
- **The published branch has no history.** It is about 100 MB of generated files, and each release replaces the last. The history that matters is on `main`, and the commit message names the source commit.
- **It says what it did**: how many files, to which repository.

## What to remember

- A good automation is safe to run again, checks which cluster or account it is in, and stops at the first error.
- Order is part of the design: CRDs before controllers, network before pods, namespace rules before workloads, in-cluster objects before the cluster.
- One chart with one values file per service keeps a fix in one place.
- A health check follows a real request to its last effect and says where it stopped.
- Fault injection is practice: change one thing, find it from the evidence, and repair from the files.
- A load test needs an arrival rate and pass or fail thresholds, and you must know which limit you are really testing.
- This site is static files: the registry, the pages and the cluster. Its checks replay each chapter against a real cluster.

## Go deeper

- [Shell Style Guide](https://google.github.io/styleguide/shellguide.html): Google's rules for shell scripts, including quoting, error handling and when to use another language.
- [ShellCheck](https://www.shellcheck.net/): a free tool that finds bugs in shell scripts. Run it on scripts like `up.sh` before you change them.
- [kind configuration](https://kind.sigs.k8s.io/docs/user/configuration/): the kind documentation. Every setting of the cluster file, such as nodes, port mappings and versions.
- [Docker building best practices](https://docs.docker.com/build/building/best-practices/): the Docker documentation. Multi-stage builds, base images, cache and pinning, to compare with the lab's Dockerfile.
- [k6 thresholds](https://grafana.com/docs/k6/latest/using-k6/thresholds/): the Grafana k6 documentation. How a load test decides pass or fail, as `load.js` does.
