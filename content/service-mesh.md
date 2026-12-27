---
summary: Explain what a service mesh adds, build its proxy by hand, choose between Istio, Linkerd, Cilium and no mesh, and debug the usual failures.
time: 100 min
skills: mesh
---

Your services call each other over the network. Who is calling? Is the connection encrypted? Should a failed call be tried again, and how often? Which route is slow? Plain Kubernetes answers none of these, so every team writes the same code again in every language. A **service mesh** moves that work out of the applications and into the platform.

In this chapter you build the core of a mesh by hand in the browser, see how retries can take a system down, and learn how Istio, Linkerd and Cilium each do it on a real cluster. You also learn when not to use one.

> [!NOTE]
> Checked in December 2026 against Istio 1.32, Linkerd edge-26.12.5 (the open-source build that follows Linkerd 2.20), Cilium 1.20 and Gateway API 1.6 and 1.7. Field names and defaults change between versions: compare with the documentation of yours.

## The model: what a mesh adds

A [[services|Service]] gives pods one address and spreads connections over them. A [[network-policy|NetworkPolicy]] says which pods may connect to which. Both work on addresses and ports (layer 4). Neither encrypts anything, and neither sees requests.

A mesh puts a **proxy** (a program that receives a connection and makes another one on your behalf) on the path of the traffic. Because both ends of a call pass through proxies, the platform can do four things without changing the application.

```mermaid
flowchart LR
  a["App A"] --> pa["Proxy"]
  pa -->|"encrypted, both sides<br/>prove who they are"| pb["Proxy"]
  pb --> b["App B"]
  cp["Mesh control plane"] -.->|"certificates, routes,<br/>rules"| pa
  cp -.-> pb
```

| What you gain | Plain Kubernetes | With a mesh |
|---|---|---|
| **Identity and encryption** | Pods are IP addresses; traffic is plain text unless the app does TLS | Every workload has a certificate; connections are encrypted and both ends are checked (**mutual TLS**, see [[tls-certificates]]) |
| **Authorization** | Allow by pod labels and ports | Allow by identity, and also by HTTP method and path |
| **Traffic control** | Split by pod count | Timeouts, retries, exact percentage splits, header-based routing, mirroring (sending a copy of requests to a second service) |
| **Uniform numbers** | Each app exports what it chose to | The same request rate, errors and latency for every service, plus a service graph |

None of this is free.

| What it costs | Why |
|---|---|
| **Latency** | Each call passes through one or two extra proxies. Usually small (around a millisecond or a few), but it adds up along a chain of calls and shows most in the slowest requests. |
| **Memory and CPU** | Proxies need resources. A proxy in every pod multiplies with your pod count. |
| **Upgrades** | A control plane, a data plane and new custom resources, with their own release calendar. |
| **A new failure domain** | If certificates expire or the proxy is misconfigured, healthy applications stop talking. |
| **Knowledge** | Someone must debug "is it the app or the mesh?" at night. |

## Control plane and data plane

Every mesh has two halves, like Kubernetes itself ([[architecture]]).

- The **data plane** is the set of proxies that carry your traffic.
- The **control plane** is the set of controllers that watch the API and tell the proxies what to do: which endpoints exist, which routes and rules apply, and which certificate they hold.

Your requests never pass through the control plane. If it stops, proxies keep working with their last configuration. But new pods may not start or join, changes stop taking effect, and certificates eventually expire.

The designs differ in **where the proxy sits**.

### A sidecar proxy in every pod

A **sidecar** is a helper container in the same pod as your app (see [[pods]]). Containers in a pod share one network, so the mesh can add rules inside the pod that push all incoming and outgoing traffic through the proxy. The app does not notice.

```mermaid
flowchart LR
  subgraph podA["Pod of service A"]
    appA["app"] <--> sA["sidecar proxy"]
  end
  subgraph podB["Pod of service B"]
    sB["sidecar proxy"] <--> appB["app"]
  end
  sA <-->|"mTLS"| sB
```

The mesh adds the sidecar with a **mutating admission webhook**: the API server asks the mesh to change each new pod before it is stored ([[operators-crds]]). Existing pods get a proxy only when they are restarted.

The strength is isolation: one proxy per workload, with full layer 7 features. The price is one proxy per pod, and an upgrade of the proxy means restarting every pod.

### Without sidecars: a proxy per node, and waypoints

Istio's **ambient mode** splits the work in two layers.

- **ztunnel** is one small proxy on each node (a DaemonSet, [[jobs-daemonsets]]). It handles layer 4 only: mutual TLS, identity, connection-level rules and counters.
- A **waypoint** is an optional Envoy proxy, run as its own Deployment, for a namespace or a service that needs layer 7 features: HTTP routing, retries, request-level rules.

```mermaid
flowchart LR
  a["App A<br/>(no sidecar)"] --> z1["ztunnel<br/>on node 1"]
  z1 -->|"mTLS tunnel"| w["waypoint<br/>(only if layer 7<br/>is needed)"]
  w -->|"mTLS tunnel"| z2["ztunnel<br/>on node 2"]
  z2 --> b["App B<br/>(no sidecar)"]
```

The tunnel is called **HBONE**: HTTP CONNECT over mutual TLS, on port 15008. Pods join the mesh without a restart. You pay for layer 7 only where you use it. The price: a node proxy is shared by all pods of its node, so a problem in it touches all of them.

### In the kernel: eBPF

**eBPF** lets a program load small, verified pieces of code into the Linux kernel, where they run at network events. **Cilium** is a network plugin (CNI) built on it. It can forward, filter and count packets in the kernel without a proxy, and it can replace kube-proxy. Layer 7 work still needs a proxy: Cilium runs an Envoy proxy on each node and sends only the traffic that needs it through there.

```mermaid
flowchart TD
  pkt["Packet from a pod"] --> ebpf["eBPF programs in the kernel:<br/>load balance, policy, counters"]
  ebpf -->|"layer 3 and 4:<br/>straight on"| dst["Destination pod"]
  ebpf -->|"layer 7 rule<br/>applies"| envoy["Envoy on this node"]
  envoy --> dst
```

| Design | Proxy lives | Layer 7 | To upgrade the data plane | Main trade-off |
|---|---|---|---|---|
| Sidecar | in every pod | always available | restart every pod | isolation against resource use |
| Ambient | per node, plus optional waypoints | where you add a waypoint | restart node proxies and waypoints | cheaper, shared node proxy |
| eBPF with node proxy | in the kernel, plus one proxy per node | through the node proxy | restart the Cilium agents | tied to one network plugin |

## Build a mesh proxy by hand

A sidecar is not magic. It is a proxy container in your pod. You will build one with nginx, so that later the real ones hold no mystery.

```setup
title: Start with a clean cluster
text: This deletes everything in the browser cluster, so the commands below behave as shown.
reset: true
```

The proxy's configuration lives in a ConfigMap ([[config]]). It listens on port 9000, passes every request to the app at `127.0.0.1:8080`, adds a response header and writes one log line per request. The Service points at the **proxy's** port.

```yaml file=proxy.yaml apply
apiVersion: v1
kind: ConfigMap
metadata: {name: proxy}
data:
  nginx.conf: |
    worker_processes 1;
    events {}
    http {
      log_format mesh 'proxy: from=$remote_addr "$request" status=$status time=$request_time';
      access_log /dev/stdout mesh;
      server {
        listen 9000;
        location / {
          proxy_pass http://127.0.0.1:8080;          # the app, in the same pod
          proxy_read_timeout 10s;
          add_header x-mesh-proxy sidecar always;    # proof that we were on the path
        }
      }
    }
---
apiVersion: v1
kind: Service
metadata: {name: web}
spec:
  selector: {app: web}
  ports:
  - {port: 80, targetPort: 9000}                     # the proxy, not the app
```

First the classic form: two ordinary containers.

```yaml file=web.yaml apply
apiVersion: apps/v1
kind: Deployment
metadata: {name: web}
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
        resources: {limits: {memory: 48Mi}}
      - name: proxy
        image: nginx:1.31
        resources: {limits: {memory: 48Mi}}
        readinessProbe: {tcpSocket: {port: 9000}, periodSeconds: 1}
        volumeMounts:
        - {name: config, mountPath: /etc/nginx/nginx.conf, subPath: nginx.conf}
      volumes:
      - name: config
        configMap: {name: proxy}
```

```predict
The pod has one app. What will `kubectl get pods` show in the READY column, and what does it mean?
---
`2/2`: two containers, both ready. A pod is only ready, and only receives Service traffic, when all of its containers are.
```

```sh run
kubectl rollout status deploy/web --timeout=90s
kubectl run client --image=busybox:1.37 -- sleep 36000
kubectl wait --for=condition=Ready pod/client --timeout=60s
kubectl get pods
kubectl exec client -- wget -S -qO- http://web/
kubectl logs deploy/web -c proxy | grep 'proxy:'
```

```output
NAME                  READY   STATUS    RESTARTS   AGE
client                1/1     Running   0          1s
web-ccd8b7c6c-8jq2m   2/2     Running   0          3s
  HTTP/1.1 200 OK
  Server: nginx/1.31
  x-mesh-proxy: sidecar
Hello from web-ccd8b7c6c-8jq2m | version v1 | color blue
proxy: from=10.244.0.2 "GET / HTTP/1.1" status=200 time=0.004
```

Names, addresses and times will differ for you. You did not touch the app, yet every response now carries a header and every request is logged. Replace "add a header" with "check a certificate, record a metric, retry on failure" and you have a mesh proxy.

### One network, two containers

The containers of a pod share a network namespace: the same IP address, the same ports, the same `localhost`. Try it from both sides.

```sh run
kubectl exec deploy/web -c proxy -- wget -qO- http://127.0.0.1:8080/
kubectl exec deploy/web -c app -- wget -qO- http://127.0.0.1:9000/headers
```

```output
Hello from web-ccd8b7c6c-8jq2m | version v1 | color blue
GET /headers from 127.0.0.1:34184
Host: 127.0.0.1:8080
User-Agent: Wget
```

The app sees the request arrive from `127.0.0.1`: from its point of view, the caller is the proxy. Real meshes pass the original caller's identity in a header for this reason.

### The native sidecar

Two ordinary containers have a problem: no order. The app may start before the proxy and fail its first outgoing calls. At the end of a [[jobs-daemonsets|Job]], the proxy keeps running and the Job never completes.

A **native sidecar** fixes both. It is an init container with `restartPolicy: Always`: it starts before the app containers, its `startupProbe` must pass before they start, it keeps running beside them, and it stops after them. Istio and Linkerd now inject their proxies this way.

```yaml file=web-native.yaml
apiVersion: apps/v1
kind: Deployment
metadata: {name: web}
spec:
  replicas: 1
  selector:
    matchLabels: {app: web}
  template:
    metadata:
      labels: {app: web}
    spec:
      initContainers:
      - name: proxy
        image: nginx:1.31
        restartPolicy: Always               # this makes it a sidecar
        resources: {limits: {memory: 48Mi}}
        startupProbe: {tcpSocket: {port: 9000}, periodSeconds: 1, failureThreshold: 30}
        volumeMounts:
        - {name: config, mountPath: /etc/nginx/nginx.conf, subPath: nginx.conf}
      containers:
      - name: app
        image: bootcamp/app:v1
        resources: {limits: {memory: 48Mi}}
      volumes:
      - name: config
        configMap: {name: proxy}
```

```sh run
kubectl apply -f web-native.yaml
kubectl rollout status deploy/web --timeout=90s
kubectl get pods -l app=web
kubectl get deploy web -o jsonpath='{.spec.template.spec.initContainers[0].name} {.spec.template.spec.initContainers[0].restartPolicy}'; echo
kubectl exec client -- wget -S -qO- http://web/
```

The pod still shows `2/2`, and the header is still there.

### Break it: traffic that goes around the proxy

A proxy only helps if traffic goes through it. Here someone "simplifies" the Service to point straight at the app.

```sh run
kubectl patch svc web -p '{"spec":{"ports":[{"port":80,"targetPort":8080}]}}'
sleep 2
kubectl exec client -- wget -S -qO- http://web/
```

```predict
The request succeeds. What is different, and would a health check notice?
---
The `x-mesh-proxy` header is gone and the proxy logs nothing. Health checks stay green. With a real mesh, the same kind of mistake means unencrypted, unauthorized and unmeasured traffic that looks fine.
```

```task id=mesh-route
title: Put the proxy back on the path
text: |
  Repair the Service `web` so that calls to it pass through the sidecar again. A response must carry the `x-mesh-proxy` header.
test: |
  kubectl exec client -- wget -S -qO- http://web/ 2>&1 | grep -qi 'x-mesh-proxy'
hint: |
  Compare the Service's `targetPort` with the port the proxy listens on. `kubectl get svc web -o yaml`.
solution: |
  kubectl patch svc web -p '{"spec":{"ports":[{"port":80,"targetPort":9000}]}}'
  sleep 2
```

### The side door

The Service is repaired, but anyone can still dial the pod's IP on the app's port.

```sh run
POD_IP=$(kubectl get pod -l app=web -o jsonpath='{.items[0].status.podIP}')
kubectl exec client -- wget -T 3 -qO- http://$POD_IP:8080/
```

That call skipped the proxy. Real meshes close this door with rules in the pod's network that redirect **all** incoming traffic to the proxy, whatever port it was sent to. Your hand-made proxy has no such rules, so close the door with a [[network-policy|NetworkPolicy]].

```task id=mesh-door
title: Close the side door
text: |
  Make the proxy's port the only way into the `web` pods from other pods. Calls to the Service `web` must keep working; calls to the pod IP on port 8080 must fail.
test: |
  IP=$(kubectl get pod -l app=web -o jsonpath='{.items[0].status.podIP}') && kubectl exec client -- wget -T 3 -qO- http://web/ | grep -q Hello && ! kubectl exec client -- wget -T 3 -qO- http://$IP:8080/
hint: |
  A policy that selects `app: web` and allows ingress on TCP port 9000 only. The proxy reaches the app over `localhost`, which policies do not filter.
solution: |
  printf '%s\n' 'apiVersion: networking.k8s.io/v1' 'kind: NetworkPolicy' 'metadata: {name: only-proxy}' 'spec:' '  podSelector: {matchLabels: {app: web}}' '  ingress:' '  - ports: [{protocol: TCP, port: 9000}]' > only-proxy.yaml
  kubectl apply -f only-proxy.yaml
  sleep 3
```

A mesh and NetworkPolicy are partners. The mesh decides by identity inside the proxy; the network plugin drops packets before any proxy sees them. Keep both.

## The calling side: splits, timeouts, retries

A mesh proxy also handles **outgoing** calls. The app talks to what it believes is the service; the proxy chooses where the request really goes. Real meshes capture the traffic transparently. By hand, the app calls `127.0.0.1:15001`.

First two versions to split between:

```sh run
kubectl delete deploy web
kubectl create deployment web-v1 --image=bootcamp/app:v1
kubectl create deployment web-v2 --image=bootcamp/app:v2
kubectl expose deployment web-v1 --port=80 --target-port=8080
kubectl expose deployment web-v2 --port=80 --target-port=8080
kubectl rollout status deploy/web-v1 --timeout=60s
kubectl rollout status deploy/web-v2 --timeout=60s
```

```yaml file=outbound.yaml apply
apiVersion: v1
kind: ConfigMap
metadata: {name: outbound}
data:
  default.conf: |
    upstream web {
      server web-v1:80 weight=3 max_fails=0;    # three requests in four
      server web-v2:80 weight=1 max_fails=0;
    }
    server {
      listen 127.0.0.1:15001;
      location / {
        proxy_pass http://web;
        proxy_read_timeout 1s;                  # the timeout
      }
    }
```

```yaml file=shopper.yaml
apiVersion: v1
kind: Pod
metadata: {name: shopper}
spec:
  initContainers:
  - name: proxy
    image: nginx:1.31
    restartPolicy: Always
    resources: {limits: {memory: 48Mi}}
    startupProbe: {exec: {command: [nc, -z, "127.0.0.1", "15001"]}, periodSeconds: 1, failureThreshold: 30}
    volumeMounts: [{name: config, mountPath: /etc/nginx/conf.d}]
  containers:
  - name: app
    image: busybox:1.37
    command: [sleep, "36000"]
    resources: {limits: {memory: 48Mi}}
  volumes:
  - name: config
    configMap: {name: outbound}
```

```sh run
kubectl apply -f shopper.yaml
kubectl wait --for=condition=Ready pod/shopper --timeout=60s
kubectl exec shopper -c app -- sh -c 'for i in 1 2 3 4 5 6 7 8; do wget -qO- http://127.0.0.1:15001/; done'
```

```output
Hello from web-v1-f4c99f8c9-65ntt | version v1 | color blue
Hello from web-v1-f4c99f8c9-65ntt | version v1 | color blue
Hello from web-v2-69bc4cf4c-j8lkc | version v2 | color green
...
```

Exactly two of the eight answers come from version 2, with **one pod for each version**. A plain Service could only give a 3 to 1 split with four pods ([[release-strategies]]). The proxy splits **requests**, not pods.

Now a slow request. The app can wait three seconds; the proxy allows one.

```predict
The timeout is 1 second. How long does the caller wait before the error arrives?
---
About 2 seconds. nginx by default tries the next upstream after a timeout, so there were two attempts of 1 second each. A timeout is per attempt, and retries multiply it.
```

```sh run fails
kubectl exec shopper -c app -- wget -T 10 -qO- 'http://127.0.0.1:15001/slow?ms=3000'
```

```output
wget: server returned error: HTTP/1.1 504 Gateway Time-out
```

```sh run
sleep 1
kubectl logs shopper -c proxy | grep -c 'upstream timed out'
```

```output
2
```

```task id=mesh-split
title: Widen the canary to half
text: |
  Change the outgoing proxy of `shopper` so that four of eight requests reach version 2.
test: |
  [ "$(kubectl exec shopper -c app -- sh -c 'for i in 1 2 3 4 5 6 7 8; do wget -qO- http://127.0.0.1:15001/; done' | grep -c 'version v2')" = "4" ]
hint: |
  The weights are in the ConfigMap `outbound`. nginx does not read a changed file by itself: delete the pod and apply `shopper.yaml` again.
solution: |
  printf '%s\n' 'upstream web {' '  server web-v1:80 weight=1 max_fails=0;' '  server web-v2:80 weight=1 max_fails=0;' '}' 'server {' '  listen 127.0.0.1:15001;' '  location / { proxy_pass http://web; proxy_read_timeout 1s; }' '}' > default.conf
  kubectl create configmap outbound --from-file=default.conf --dry-run=client -o yaml | kubectl apply -f -
  kubectl delete pod shopper
  kubectl apply -f shopper.yaml
  kubectl wait --for=condition=Ready pod/shopper --timeout=60s
```

A real mesh does not need the restart: the control plane pushes the new weights to running proxies.

## Reliability features and how they hurt

| Feature | What it does | The danger |
|---|---|---|
| **Timeout** | Gives up on a request after a limit | Too short: fails work that would have succeeded. Too long: callers pile up, waiting. |
| **Retry** | Sends a failed request again | Adds load exactly when a service is struggling. Repeats writes that are not safe to repeat. |
| **Circuit breaker** | Limits connections or pending requests to a service; extra ones fail at once | Limits set too low reject normal peaks. |
| **Outlier detection** | Stops sending to a pod that keeps returning errors | If all pods fail for a shared reason, ejecting them makes it worse. Cap the share that may be ejected. |

A request is **idempotent** if doing it twice has the same effect as doing it once. Reading a product is idempotent. "Charge the card" is not. Retry only idempotent requests.

### The retry storm

Retries multiply down a chain. You will measure it. `flaky` always answers 503. `middle` calls it and tries up to three times. `front` calls `middle` and also tries three times.

```mermaid
flowchart LR
  c["1 request"] --> f["front<br/>3 attempts"]
  f -->|"3 requests"| m["middle<br/>3 attempts each"]
  m -->|"9 requests"| x["flaky<br/>always 503"]
```

```yaml file=flaky.yaml apply
apiVersion: v1
kind: ConfigMap
metadata: {name: flaky}
data:
  default.conf: |
    server { listen 80; location / { return 503 "busy\n"; } }
---
apiVersion: v1
kind: Pod
metadata: {name: flaky, labels: {app: flaky}}
spec:
  containers:
  - name: nginx
    image: nginx:1.31
    resources: {limits: {memory: 48Mi}}
    readinessProbe: {tcpSocket: {port: 80}, periodSeconds: 1}
    volumeMounts: [{name: config, mountPath: /etc/nginx/conf.d}]
  volumes: [{name: config, configMap: {name: flaky}}]
---
apiVersion: v1
kind: Service
metadata: {name: flaky}
spec: {selector: {app: flaky}, ports: [{port: 80}]}
```

```yaml file=middle-config.yaml apply
apiVersion: v1
kind: ConfigMap
metadata: {name: middle}
data:
  default.conf: |
    upstream next {                      # the same target three times = three attempts
      server flaky:80 max_fails=0;
      server flaky:80 max_fails=0;
      server flaky:80 max_fails=0;
    }
    server { listen 80; location / {
      proxy_pass http://next;
      proxy_next_upstream error timeout http_503;
      proxy_next_upstream_tries 3; } }
```

```yaml file=middle.yaml apply
apiVersion: v1
kind: Pod
metadata: {name: middle, labels: {app: middle}}
spec:
  containers:
  - name: nginx
    image: nginx:1.31
    resources: {limits: {memory: 48Mi}}
    readinessProbe: {tcpSocket: {port: 80}, periodSeconds: 1}
    volumeMounts: [{name: config, mountPath: /etc/nginx/conf.d}]
  volumes: [{name: config, configMap: {name: middle}}]
---
apiVersion: v1
kind: Service
metadata: {name: middle}
spec: {selector: {app: middle}, ports: [{port: 80}]}
```

```sh run
kubectl wait --for=condition=Ready pod/flaky pod/middle --timeout=60s
```

```yaml file=front.yaml
apiVersion: v1
kind: ConfigMap
metadata: {name: front}
data:
  default.conf: |
    upstream next {
      server middle:80 max_fails=0;
      server middle:80 max_fails=0;
      server middle:80 max_fails=0;
    }
    server { listen 80; location / {
      proxy_pass http://next;
      proxy_next_upstream error timeout http_503;
      proxy_next_upstream_tries 3; } }
---
apiVersion: v1
kind: Pod
metadata: {name: front, labels: {app: front}}
spec:
  containers:
  - name: nginx
    image: nginx:1.31
    resources: {limits: {memory: 48Mi}}
    readinessProbe: {tcpSocket: {port: 80}, periodSeconds: 1}
    volumeMounts: [{name: config, mountPath: /etc/nginx/conf.d}]
  volumes: [{name: config, configMap: {name: front}}]
---
apiVersion: v1
kind: Service
metadata: {name: front}
spec: {selector: {app: front}, ports: [{port: 80}]}
```

```sh run
kubectl apply -f front.yaml
kubectl wait --for=condition=Ready pod/front --timeout=60s
```

```predict
You send one request to `front`. How many requests reach `flaky`?
---
Nine: three attempts by `front`, and `middle` makes three attempts for each of them. A third layer would make it 27.
```

```sh run fails
kubectl exec client -- wget -T 10 -qO- http://front/
```

```sh run
sleep 2
kubectl logs flaky | grep -c 'GET /'
```

```output
9
```

One user action, nine requests to a service that is already failing. This is a **retry storm**: the retries keep the broken service busy, so it cannot recover, so more requests fail and are retried.

```task id=mesh-storm
title: Calm the storm
text: |
  Change `middle` so that it does not retry, while `front` keeps its three attempts. One request to `front` must then reach `flaky` exactly three times.
test: |
  before=$(kubectl logs flaky | grep -c 'GET /'); kubectl exec client -- wget -T 10 -qO- http://front/; sleep 3; after=$(kubectl logs flaky | grep -c 'GET /'); [ "$((after - before))" = "3" ]
hint: |
  `proxy_next_upstream off;` turns retries off. Update the ConfigMap `middle`, then delete the pod and apply `middle.yaml` again.
solution: |
  printf '%s\n' 'upstream next { server flaky:80 max_fails=0; }' 'server { listen 80; location / { proxy_pass http://next; proxy_next_upstream off; } }' > default.conf
  kubectl create configmap middle --from-file=default.conf --dry-run=client -o yaml | kubectl apply -f -
  kubectl delete pod middle
  kubectl apply -f middle.yaml
  kubectl wait --for=condition=Ready pod/middle --timeout=60s
```

Rules that keep retries safe:

1. Retry at **one** layer of a chain, usually the closest to the failure or the outermost, not both.
2. Retry only idempotent requests and only errors that can pass (connection refused, 503), not 400 or 500 from a bug.
3. Limit attempts, and give the whole request a **total deadline** that includes all attempts.
4. Use a **retry budget** where the mesh offers one: retries may add only a set share (say 20%) on top of normal traffic.
5. Watch the retry rate as a metric. A rising rate is an early warning.

## Identity and mutual TLS

An IP address is a poor identity: pods get new ones all the time. A mesh gives each workload a **cryptographic identity**, derived from its ServiceAccount ([[rbac]]).

**SPIFFE** (Secure Production Identity Framework For Everyone) is the standard for such names. A SPIFFE ID is a URI. Istio's looks like this:

```
spiffe://cluster.local/ns/shop/sa/client
         └ trust domain  └ namespace  └ service account
```

A **trust domain** is everything that trusts the same root certificate. Linkerd writes the same idea as `client.shop.serviceaccount.identity.linkerd.cluster.local`.

Two consequences follow. Workloads that share a ServiceAccount are **the same identity**, so give each workload its own. And whoever may create pods in a namespace can run one with any of its ServiceAccounts, so identity rules are only as strong as your RBAC.

### Issue and rotation

```mermaid
sequenceDiagram
  participant P as Proxy of the pod
  participant CA as Mesh certificate authority
  participant K as API server
  P->>P: make a private key (never leaves the proxy)
  P->>CA: signing request + ServiceAccount token
  CA->>K: is this token valid, and whose is it?
  K-->>CA: ServiceAccount shop/client
  CA-->>P: certificate for that identity, short lived
  Note over P,CA: repeated automatically before it expires
```

(In ambient mode, ztunnel does this on behalf of the pods on its node.) Workload certificates live about a day and are renewed by themselves. The certificates **above** them do not all renew themselves:

| Certificate | Lifetime in a default install | Who renews it |
|---|---|---|
| Workload certificate (Istio, Linkerd) | 24 hours | the mesh |
| Istio's self-signed root | 10 years | you, if you ever need to |
| Linkerd's trust anchor and issuer, when made by the CLI | 1 year | **you** |

> [!WARNING]
> A Linkerd installation that uses the CLI's generated certificates stops working about a year later unless you rotate them. For anything that matters, create your own trust anchor, automate the issuer with [cert-manager](https://cert-manager.io/) ([[platform-addons]]), and alert on expiry dates.

### The handshake

```mermaid
sequenceDiagram
  participant A as Proxy of client
  participant B as Proxy of api
  A->>B: hello, list of ciphers
  B-->>A: my certificate (I am sa/api), show me yours
  A->>A: signed by our root? is it the identity I expect?
  A-->>B: my certificate (I am sa/client)
  B->>B: signed by our root? do the rules allow sa/client?
  A->>B: request, encrypted
  B-->>A: response, encrypted
```

Ordinary TLS checks only the server. **Mutual** TLS checks both, which is what lets the server's proxy apply rules such as "only `client` may call me".

### Permissive and strict

You cannot add every workload at the same moment. So meshes start **permissive**: a proxy accepts mutual TLS from meshed callers and plain text from everyone else. **Strict** mode refuses plain text.

Permissive is for migration. While it lasts, encryption is not guaranteed and identity rules can be bypassed by not being in the mesh. Plan the date you switch to strict.

## Istio

Istio is the largest of the three. It uses **Envoy** as its proxy (or ztunnel for layer 4 in ambient mode) and one control plane program, **istiod**, which configures the proxies and signs their certificates. It runs in **ambient** or **sidecar** mode. Both are fully supported, and a mesh can mix them.

### Install on kind

You need Docker Desktop with about 4 CPUs and 8 GB of memory, `kind`, `kubectl` and `istioctl`. The files are in the `lab/mesh` folder of the course repository. Run the commands from that folder; `./up.sh istio` does all of the install steps below.

```sh local
curl -L https://istio.io/downloadIstio | ISTIO_VERSION=1.32.2 sh -
export PATH="$PWD/istio-1.32.2/bin:$PATH"
kind create cluster --name mesh-istio --config kind-mesh.yaml
kubectl apply --server-side -f https://github.com/kubernetes-sigs/gateway-api/releases/download/v1.7.0/experimental-install.yaml
istioctl install --set profile=ambient --skip-confirmation
kubectl apply -f demo.yaml
kubectl label namespace shop istio.io/dataplane-mode=ambient
```

`demo.yaml` creates a namespace `shop` with two versions of an API (`api-v1`, `api-v2`, both behind the Service `api`) and two callers, `client` and `intruder`, each with its own ServiceAccount. The `label` line is all it takes to join ambient mode: no pod restarts.

```sh local
istioctl ztunnel-config workloads          # PROTOCOL shows HBONE for meshed pods
kubectl -n shop exec deploy/client -- curl -s http://api:9898/
kubectl -n istio-system logs ds/ztunnel | grep client    # source and destination identities
```

For sidecar mode, install with `istioctl install --set profile=minimal`, label the namespace `istio-injection=enabled`, and restart the workloads (`kubectl -n shop rollout restart deploy`). Pods then show one more container.

### A worked example: strict, then authorize

```yaml file=istio/peer-strict.yaml local
apiVersion: security.istio.io/v1
kind: PeerAuthentication
metadata:
  name: default          # a policy without selector covers the namespace
  namespace: shop
spec:
  mtls:
    mode: STRICT         # no more plain text to workloads here
```

```yaml file=istio/authz-l4.yaml local
apiVersion: security.istio.io/v1
kind: AuthorizationPolicy
metadata:
  name: api-callers
  namespace: shop
spec:
  selector:
    matchLabels: {app: api}     # enforced by ztunnel: layer 4
  action: ALLOW
  rules:
  - from:
    - source:
        principals:             # identities, written without spiffe://
        - cluster.local/ns/shop/sa/client
        - cluster.local/ns/shop/sa/waypoint
```

Apply both with `kubectl apply -f istio/peer-strict.yaml -f istio/authz-l4.yaml`. Once an `ALLOW` policy selects a workload, everything it does not list is refused. Now `client` gets an answer and `intruder` gets a closed connection.

To decide on HTTP methods you need layer 7, so add a waypoint, then a policy attached to the Service with `targetRefs`:

```sh local
istioctl waypoint apply -n shop --enroll-namespace --wait
kubectl apply -f istio/authz-l7.yaml
kubectl -n shop exec deploy/client -- curl -s -X DELETE http://api:9898/     # RBAC: access denied
```

```yaml file=istio/authz-l7.yaml local
apiVersion: security.istio.io/v1
kind: AuthorizationPolicy
metadata:
  name: api-read-only
  namespace: shop
spec:
  targetRefs:                   # enforced by the waypoint: layer 7
  - {group: "", kind: Service, name: api}
  action: ALLOW
  rules:
  - from:
    - source:
        principals: [cluster.local/ns/shop/sa/client]
    to:
    - operation:
        methods: ["GET"]
```

`istioctl waypoint apply` creates an ordinary Gateway API `Gateway` with `gatewayClassName: istio-waypoint`, and istiod deploys the proxy for it. `--enroll-namespace` adds the label `istio.io/use-waypoint: waypoint`.

> [!TRAP]
> In ambient mode, a layer 7 rule needs a waypoint that the traffic actually passes. If the waypoint is missing, or does not handle that kind of destination (by default it handles traffic to Services, not to pod IPs), ztunnel sends the request directly and the layer 7 rule is never applied. Keep a layer 4 policy that only allows the waypoint's identity where the rule is a security boundary.

### Routing

Istio accepts the standard Gateway API `HTTPRoute` (recommended, and the only fully supported choice for waypoints) and its own older pair:

| Object | Role |
|---|---|
| `VirtualService` | Rules for requests to a host: matches, weights, timeouts, retries, mirroring, fault injection |
| `DestinationRule` | What happens after routing: named **subsets** of pods, load balancing, connection limits, outlier detection |

Using `VirtualService` in ambient mode is still marked alpha, and mixing it with `HTTPRoute` for the same Service gives undefined results. In sidecar mode both are common, and most existing clusters use them:

```yaml file=istio/sidecar-resilience.yaml local
apiVersion: networking.istio.io/v1
kind: VirtualService
metadata: {name: api, namespace: shop}
spec:
  hosts: [api]
  http:
  - timeout: 3s                       # total, including retries
    retries:
      attempts: 2                     # retries after the first try
      perTryTimeout: 1s
      retryOn: connect-failure,refused-stream,unavailable,503
    route:
    - destination: {host: api, subset: v1}
      weight: 90
    - destination: {host: api, subset: v2}
      weight: 10
---
apiVersion: networking.istio.io/v1
kind: DestinationRule
metadata: {name: api, namespace: shop}
spec:
  host: api
  subsets:
  - {name: v1, labels: {version: v1}}
  - {name: v2, labels: {version: v2}}
  trafficPolicy:
    connectionPool:                   # circuit breaker: hard limits
      tcp: {maxConnections: 100}
      http: {http1MaxPendingRequests: 50, http2MaxRequests: 200}
    outlierDetection:                 # eject a failing pod for a while
      consecutive5xxErrors: 5
      interval: 10s
      baseEjectionTime: 30s
      maxEjectionPercent: 50
```

> [!NOTE]
> Istio retries failed HTTP requests **twice by default**, before you configure anything, and sets no request timeout by default. Check both against the retry rules above. Lua scripts, WebAssembly and `EnvoyFilter` let you change the proxy further; treat them as last resorts that upgrades may break.

## Linkerd

Linkerd aims to be the small, simple mesh. It uses its own proxy, **linkerd2-proxy**, written in Rust and built only for this job, always as a sidecar. The control plane has a few parts: **destination** (tells proxies where to send and which rules apply), **identity** (signs certificates) and **proxy injector** (the webhook). Meshed traffic is encrypted with mutual TLS as soon as you mesh it; there is nothing to switch on.

> [!WARNING]
> **Releases and licence.** Since February 2024 the open-source project publishes only **edge releases** (weekly or so, named `edge-year.month.number`). Version numbers such as Linkerd 2.20 (June 2026) mark a point in the code (edge-26.6.3 for 2.20). **Stable** builds come from vendors. Buoyant's distribution is free in production for companies with fewer than 50 employees; larger ones pay. The code stays Apache 2.0. Read the [current terms](https://linkerd.io/releases/) and decide before you adopt it: running edge releases in production means reading the release notes of each one.

### Install on kind

Linkerd needs the Gateway API CRDs first. Linkerd 2.20 lists Kubernetes up to 1.35, so the node image is pinned (`./up.sh linkerd` does all this).

```sh local
curl --proto '=https' --tlsv1.2 -sSfL https://run.linkerd.io/install-edge | LINKERD2_VERSION=edge-26.12.5 sh
export PATH="$HOME/.linkerd2/bin:$PATH"
kind create cluster --name mesh-linkerd --config kind-mesh.yaml --image kindest/node:v1.35.8
kubectl apply --server-side -f https://github.com/kubernetes-sigs/gateway-api/releases/download/v1.6.1/standard-install.yaml
linkerd check --pre
linkerd install --crds | kubectl apply -f -
linkerd install | kubectl apply -f -
linkerd check
kubectl create namespace shop
kubectl annotate namespace shop linkerd.io/inject=enabled
kubectl apply -f demo.yaml
linkerd check --proxy -n shop
linkerd viz install | kubectl apply -f -        # metrics and dashboard
linkerd viz edges deploy -n shop                # who talks to whom, and is it secured
```

For production use `linkerd install --ha` (several replicas with safer defaults) and your own certificates.

### Retries, timeouts and splits

Routing uses Gateway API types with the Service as parent. Retries and timeouts are **annotations** on the route or on the Service, and nothing is retried unless you ask.

```yaml file=linkerd/route.yaml local
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata:
  name: api
  namespace: shop
  annotations:
    retry.linkerd.io/http: 5xx           # which status codes to retry
    retry.linkerd.io/limit: "2"          # default is 1
    timeout.linkerd.io/request: 2s       # whole request
spec:
  parentRefs:
  - {group: core, kind: Service, name: api, port: 9898}
  rules:
  - backendRefs:
    - {name: api-v1, port: 9898, weight: 90}
    - {name: api-v2, port: 9898, weight: 10}
```

Retries happen at the **caller's** proxy, so the caller must be meshed. Requests with a body over 64 KiB are not retried. **Circuit breaking** is set on the Service with `balancer.linkerd.io/failure-accrual: consecutive`, which takes a pod out after a run of failures.

### Authorization

By default every connection is allowed (`all-unauthenticated`). You can change that for a cluster, namespace or pod with `config.linkerd.io/default-inbound-policy` (for example `cluster-authenticated`, or `deny`). For per-port rules you describe the server, then who may call it:

```yaml file=linkerd/policy.yaml local
apiVersion: policy.linkerd.io/v1beta3
kind: Server                          # "port 9898 of the api pods"
metadata: {name: api-http, namespace: shop}
spec:
  podSelector:
    matchLabels: {app: api}
  port: 9898
  proxyProtocol: HTTP/1
---
apiVersion: policy.linkerd.io/v1alpha1
kind: MeshTLSAuthentication           # "a caller with this identity"
metadata: {name: client-only, namespace: shop}
spec:
  identities: ["client.shop.serviceaccount.identity.linkerd.cluster.local"]
---
apiVersion: policy.linkerd.io/v1alpha1
kind: AuthorizationPolicy             # "that caller may use that server"
metadata: {name: api-callers, namespace: shop}
spec:
  targetRef: {group: policy.linkerd.io, kind: Server, name: api-http}
  requiredAuthenticationRefs:
  - {group: policy.linkerd.io, kind: MeshTLSAuthentication, name: client-only}
```

As soon as a `Server` exists for a port, callers that no policy lists are refused.

## Cilium

Cilium is first your **network plugin**: it gives pods their addresses and enforces NetworkPolicy, using eBPF instead of long lists of iptables rules. Mesh features are added on top: layer 7 policy and routing through a per-node Envoy, **Hubble** for seeing flows, transparent encryption, a Gateway API implementation, and **Cluster Mesh** to join clusters.

With `kubeProxyReplacement=true` Cilium also does the Service load balancing that kube-proxy does ([[services]]).

### Install on kind

A cluster for Cilium starts without a network plugin and without kube-proxy, so the nodes stay `NotReady` until Cilium runs (`./up.sh cilium`).

```yaml file=kind-cilium.yaml local
kind: Cluster
apiVersion: kind.x-k8s.io/v1alpha4
nodes:
- role: control-plane
- role: worker
- role: worker
networking:
  disableDefaultCNI: true
  kubeProxyMode: none
```

```sh local
brew install cilium-cli hubble
kind create cluster --name mesh-cilium --config kind-cilium.yaml --image kindest/node:v1.36.4
kubectl apply --server-side -f https://github.com/kubernetes-sigs/gateway-api/releases/download/v1.6.1/standard-install.yaml
cilium install --version 1.20.6 \
  --set ipam.mode=kubernetes \
  --set kubeProxyReplacement=true \
  --set k8sServiceHost=mesh-cilium-control-plane \
  --set k8sServicePort=6443 \
  --set gatewayAPI.enabled=true
cilium status --wait
cilium hubble enable
kubectl apply -f demo.yaml
```

Without kube-proxy, Cilium cannot find the API server through its Service address, which is why you give it the control plane's host and port.

### Layer 3 to 7 policy, and watching it

```yaml file=cilium/l7-policy.yaml local
apiVersion: cilium.io/v2
kind: CiliumNetworkPolicy
metadata: {name: api-read-only, namespace: shop}
spec:
  endpointSelector:
    matchLabels: {app: api}
  ingress:
  - fromEndpoints:
    - matchLabels: {app: client}       # identity comes from pod labels
    toPorts:
    - ports:
      - {port: "9898", protocol: TCP}
      rules:
        http:
        - method: GET                  # this part needs the proxy
```

```sh local
kubectl apply -f cilium/l7-policy.yaml
kubectl -n shop exec deploy/client -- curl -s http://api:9898/              # answers
kubectl -n shop exec deploy/client -- curl -s -X DELETE http://api:9898/    # Access denied
kubectl -n shop exec deploy/intruder -- curl -s -m 3 http://api:9898/       # times out
hubble observe -P -n shop --verdict DROPPED
```

Note the two different failures: a layer 7 refusal is an HTTP 403 from the proxy, a layer 4 refusal is a dropped packet and a timeout. Cilium's identity comes from **pod labels**, not ServiceAccounts, so anyone who can set labels can take an identity.

### Encryption and mutual authentication

Cilium can encrypt all pod traffic between nodes with **WireGuard**, a small VPN protocol in the kernel (or with IPsec):

```sh local
cilium upgrade --version 1.20.6 --reuse-values --set encryption.enabled=true --set encryption.type=wireguard
cilium encryption status
```

This encrypts **between nodes**, using one key per node. It hides traffic from the network, but it does not prove to the receiver which workload is calling.

For that, two options exist and both deserve care:

- The older **Mutual Authentication** feature (a handshake separate from the data, using SPIRE, the reference implementation of SPIFFE) is beta, **deprecated, and due to be removed in Cilium 1.21**. Do not start with it.
- **ztunnel encryption** (beta in 1.20) enrols namespaces and gives per-pod mutual TLS with the same ztunnel that Istio ambient uses. Its built-in certificate authority is meant for testing, and it does not work together with Cluster Mesh yet.

If per-workload mutual TLS is the requirement today, Istio or Linkerd are the mature choices.

## The Gateway API inside the mesh

In [[ingress-gateway]] an `HTTPRoute` attaches to a `Gateway` and steers traffic coming **into** the cluster. The **GAMMA** initiative (Gateway API for Mesh Management and Administration) reuses the same object for traffic **inside** the cluster: the route's parent is a **Service**.

```mermaid
flowchart TD
  r["HTTPRoute<br/>parent: Service api"] -.->|"read by<br/>the mesh"| px["Proxy that handles<br/>calls to api"]
  caller["client pod"] -->|"http://api"| px
  px -->|"90%"| v1["Service api-v1"]
  px -->|"10%"| v2["Service api-v2"]
```

```yaml file=route.yaml local
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata: {name: api, namespace: shop}
spec:
  parentRefs:
  - {group: "", kind: Service, name: api, port: 9898}   # not a Gateway
  rules:
  - timeouts:
      request: 2s
    backendRefs:
    - {name: api-v1, port: 9898, weight: 90}
    - {name: api-v2, port: 9898, weight: 10}
```

```sh local
kubectl apply -f route.yaml
./traffic.sh kind-mesh-cilium 200          # about 180 v1 and 20 v2
kubectl -n shop get httproute api -o jsonpath='{.status.parents[*].conditions}'
```

The same file works in all three meshes (in Istio ambient, once the namespace has a waypoint). A route in the same namespace as the Service, written by its owner, is a **producer** route and affects all callers. A route in the caller's namespace (a **consumer** route) affects only that caller; support differs, and Cilium supports producer routes only. Always read `status.parents`: a route that no mesh accepted is silently ignored.

Retry fields in `HTTPRoute` are still in the experimental channel of the Gateway API, which is why each mesh also has its own way to set them.

## Canaries with Argo Rollouts

Changing weights by hand is how you learn it. In production, a controller does it: [[argo-rollouts]] creates the new version, edits the weights in the `HTTPRoute` (through its Gateway API plugin) or the `VirtualService`, checks metrics from the mesh, and moves forward or back.

```mermaid
flowchart LR
  ro["Argo Rollouts"] -->|"sets weights"| route["HTTPRoute"]
  route --> mesh["Mesh proxies"]
  mesh -->|"success rate<br/>per version"| prom["Prometheus"]
  prom -->|"analysis"| ro
```

The mesh gives two things that pod counts cannot: any percentage you like, and error numbers for the new version without changing the app. Let only one owner write the weights; if Git also sets them, the GitOps controller and Rollouts will fight ([[gitops]]).

## What you can see

Because every request passes a proxy, the mesh can report the **golden signals** (traffic, errors, latency, and saturation from the proxy's resources, see [[observability]]) for every service in the same form, and draw the graph of who calls whom.

| Mesh | Live view | Metrics |
|---|---|---|
| Istio | `istioctl dashboard kiali` (with the Kiali and Prometheus add-ons) | `istio_requests_total`, `istio_tcp_sent_bytes_total`; HTTP metrics need a sidecar or waypoint |
| Linkerd | `linkerd viz dashboard`, `linkerd viz stat deploy -n shop`, `linkerd viz tap` | per-route request, latency and success metrics |
| Cilium | `hubble observe`, Hubble UI | flow and HTTP metrics exported to Prometheus |

A query for the share of failed requests per service in Istio:

```
sum by (destination_service) (rate(istio_requests_total{response_code=~"5.."}[5m]))
  / sum by (destination_service) (rate(istio_requests_total[5m]))
```

For **traces** the proxies can report spans, but your application must still copy the trace headers from the incoming request to its outgoing ones. Without that, each hop appears as a separate trace. Also mind **cardinality**: per-route, per-pod labels multiply the number of time series.

## Do you need a mesh?

Start from the requirement, not the product.

```mermaid
flowchart TD
  q1{"Need only to limit<br/>who connects?"} -->|yes| np["NetworkPolicy"]
  q1 -->|no| q2{"Need only encryption<br/>in transit?"}
  q2 -->|yes| enc["CNI encryption, or TLS<br/>in the app with cert-manager"]
  q2 -->|no| q3{"Need identity rules, per-route<br/>numbers or traffic control<br/>across many services?"}
  q3 -->|no| none["No mesh"]
  q3 -->|yes| q4{"Want a small feature set<br/>and little to configure?"}
  q4 -->|yes| lk["Linkerd"]
  q4 -->|no| is["Istio (or Cilium, if it<br/>is already your CNI)"]
```

| | No mesh | Linkerd | Istio sidecar | Istio ambient | Cilium |
|---|---|---|---|---|---|
| Per-workload mTLS | app code | automatic | yes | yes | beta options only |
| Layer 7 rules and routing | app or gateway | good, smaller set | widest | with waypoints | through node Envoy |
| Extra proxies | none | one per pod | one per pod | one per node, plus waypoints | one per node |
| Resource use | none | low per proxy | highest | low, grows with waypoints | low |
| Pods restart to join | no | yes | yes | no | no |
| Configuration surface | none | small | large | large | medium, plus networking |
| Watch out for | repeated code | edge-only open-source releases | upgrades restart pods | layer 7 needs a waypoint in the path | replaces your network layer |

Lighter alternatives are often enough:

- [[network-policy]] to say who may connect.
- TLS inside the application, with certificates from cert-manager ([[tls-certificates]]).
- Timeouts and retries in a shared client library, when you have one or two languages.
- A gateway for north-south routing and canaries ([[ingress-gateway]]).

A mesh pays off when you have many services in several languages, a requirement for identity and encryption you must prove, or releases that need request-level traffic control.

## Adopting a mesh

Do not turn it on everywhere on one day.

```mermaid
flowchart TD
  a["1 Define the goal and<br/>measure latency and memory today"] --> b["2 Install in a test cluster,<br/>rehearse an upgrade and removal"]
  b --> c["3 Mesh one low-risk namespace,<br/>permissive mTLS"]
  c --> d["4 Watch: errors, latency,<br/>who still sends plain text"]
  d --> e["5 More namespaces"]
  e --> f["6 Switch to strict,<br/>namespace by namespace"]
  f --> g["7 Add authorization,<br/>first in audit or dry run"]
```

Keep a way back: removing the namespace label (and restarting pods for sidecars) takes a workload out again. Decide who upgrades the mesh, and how often, before step 3.

### More than one cluster

Meshes can connect clusters so that a service in one calls a service in another with the same identity checks. All need a **shared root of trust**.

| Mesh | How |
|---|---|
| Istio | One or several control planes, with clusters on one flat network or joined through east-west gateways. Ambient multi-network multicluster is beta, with listed limitations. |
| Linkerd | A multicluster extension that **mirrors** chosen Services into the other cluster, through a gateway or directly pod to pod on a flat network; federated Services combine endpoints. |
| Cilium | Cluster Mesh: clusters need unique names and IDs and non-overlapping pod address ranges; Services marked global are balanced across clusters. |

Multi-cluster multiplies the failure cases. Use it for a clear need such as failover between regions, and test the failover.

## What goes wrong

| Symptom | Likely cause | How to confirm | Fix |
|---|---|---|---|
| A Job stays `1/2` and never completes | A classic sidecar keeps running | `kubectl get pod`: proxy still `Running` | Use native sidecars (default in current Istio and Linkerd) or a sidecar-less mode; check that nothing disabled them |
| App fails its first calls at start, then works | App started before the proxy was ready | logs show connection errors in the first seconds | Native sidecar with a startup probe |
| Calls fail right after switching to strict | A caller outside the mesh (a scraper, another namespace, a load balancer) | proxy or ztunnel logs show a plain-text source | Mesh the caller, or make a narrow exception for that port |
| Health probes fail after meshing | A rule refuses the kubelet, or a probe is not rewritten | `kubectl describe pod` events | Allow probes; Istio and Linkerd handle common HTTP probes themselves |
| Meshed traffic times out, unmeshed works | A NetworkPolicy blocks the mesh port | policy allows only the app port | With ambient, also allow TCP 15008 |
| First connection takes 10 seconds, or a database misbehaves | **Protocol detection**: the server speaks first, so the proxy waits to guess | Linkerd logs `protocol detection timed out` | Mark the port opaque (`config.linkerd.io/opaque-ports`); in Istio name the Service port's protocol (`appProtocol: tcp`) |
| HTTP rules are ignored | The proxy treats the port as plain TCP, or no waypoint is on the path, or the route was not accepted | route `status`, `appProtocol`, waypoint labels | Declare the protocol; add the waypoint; fix the parent reference |
| 503s during releases | Proxy and app stop at different times, or stale endpoints | proxy logs at the time of the rollout | Drain delay in the app ([[probes-and-lifecycle]]), safe retries |
| New pods are not injected | Namespace not labelled, pod predates the label, or webhook down | container count; webhook configuration | Label, restart, repair the control plane |
| Everything fails at once on one day | Root or issuer certificate expired | check expiry dates | Rotate; automate and alert |
| Trouble after a mesh upgrade | Old proxies and a new control plane too far apart, or CRD changes | version commands below | Follow the upgrade guide; one minor version at a time; canary the control plane |

### Debugging commands

| Question | Istio | Linkerd | Cilium |
|---|---|---|---|
| Is the installation healthy? | `istioctl analyze -A`, `istioctl version` | `linkerd check` | `cilium status`, `cilium connectivity test` |
| Are proxies in step with the control plane? | `istioctl proxy-status` | `linkerd check --proxy` | `cilium status` |
| What does this proxy think? | `istioctl proxy-config routes POD`, `istioctl ztunnel-config workloads` | `linkerd diagnostics proxy-metrics po/POD`, `linkerd diagnostics policy` | `cilium-dbg endpoint list` inside the agent pod |
| What is on the wire? | ztunnel and proxy logs | `linkerd viz tap deploy/api -n shop` | `hubble observe` |

A method that works everywhere: first call the service **without** the mesh (from a test pod in an unmeshed namespace, or pod to pod) to separate the app from the mesh. Then check that both ends are meshed, then identity and policy, then routing. See [[troubleshooting]].

## Review

```setup
title: A fresh system for the last task
text: This deletes everything in the browser cluster and creates a ledger service and two callers.
button: Set it up
reset: true
run: |
  kubectl create deployment ledger --image=bootcamp/app:v1
  kubectl expose deployment ledger --port=80 --target-port=8080
  kubectl run teller --image=busybox:1.37 --labels=role=teller -- sleep 36000
  kubectl run visitor --image=busybox:1.37 --labels=role=visitor -- sleep 36000
  kubectl rollout status deploy/ledger --timeout=90s
  kubectl wait --for=condition=Ready pod/teller pod/visitor --timeout=60s
```

```task id=mesh-review-netpol
title: Only the teller
skill: netpol
kind: review
text: |
  In `default`, make sure that of all pods only those labelled `role=teller` can open connections to the `ledger` pods, which listen on port 8080.
test: |
  kubectl exec teller -- wget -T 3 -qO- http://ledger | grep -q Hello && ! kubectl exec visitor -- wget -T 3 -qO- http://ledger
hint: |
  One ingress policy that selects the pods of the Deployment by their label `app: ledger`.
solution: |
  printf '%s\n' 'apiVersion: networking.k8s.io/v1' 'kind: NetworkPolicy' 'metadata: {name: ledger-callers}' 'spec:' '  podSelector: {matchLabels: {app: ledger}}' '  ingress:' '  - from:' '    - podSelector: {matchLabels: {role: teller}}' '    ports: [{protocol: TCP, port: 8080}]' > ledger-callers.yaml
  kubectl apply -f ledger-callers.yaml
  sleep 3
```

## What to remember

- A mesh is proxies on the path of your traffic plus a control plane that configures them.
- It gives identity, mutual TLS, request-level rules, traffic control and uniform numbers, and it costs latency, resources, upgrades and a new way to fail.
- Sidecar: a proxy per pod. Ambient: a node proxy, with waypoints for layer 7. Cilium: eBPF in the kernel with a node proxy.
- Retries multiply down a chain. Retry idempotent requests, at one layer, with a limit and a total deadline.
- Start permissive, move to strict, and watch certificate expiry.
- A rule only applies to traffic that passes the proxy which enforces it. Test that the forbidden call really fails.
- Choose from the requirement. NetworkPolicy and TLS are often enough.

## Go deeper

- [Istio ambient mode: getting started](https://istio.io/latest/docs/ambient/getting-started/): the project's walkthrough from install to waypoints, with a sample application.
- [Linkerd documentation: overview](https://linkerd.io/2-edge/overview/): a short, clear account of what the mesh does and how it is built.
- [Cilium: service mesh](https://docs.cilium.io/en/stable/network/servicemesh/): the reference for Gateway API, layer 7 and mesh features in Cilium.
- [Gateway API for service mesh](https://gateway-api.sigs.k8s.io/docs/mesh/): how routes attach to Services, from the API's own project.
- [Google SRE book: Addressing cascading failures](https://sre.google/sre-book/addressing-cascading-failures/): the best explanation of retry storms, budgets and deadlines, free to read.
- [SPIFFE overview](https://spiffe.io/docs/latest/spiffe-about/overview/): the identity standard behind mesh certificates.
- [Introduction to Service Mesh with Linkerd (LFS143)](https://training.linuxfoundation.org/training/introduction-to-service-mesh-with-linkerd-lfs143/): a free Linux Foundation course that needs an account; hands-on.
