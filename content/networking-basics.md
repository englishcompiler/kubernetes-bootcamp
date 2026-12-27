---
summary: Follow a request from name to answer, and read refused, timed out, name not found and HTTP errors as clues to where the fault is.
time: 50 min
skills: network-basics
---

Most "the application is down" reports are a broken step somewhere between a client and a server. If you know the steps, the error message tells you which one broke. This chapter walks through them and lets you cause each failure yourself.

You will finish able to say what each common network error proves, and what it does not.

## The path of one request

When a program asks for `http://web/`, several things happen in order. Each can fail on its own.

```mermaid
flowchart LR
  n["1 Look up the name"] --> c["2 Open a TCP connection"]
  c --> t["3 TLS handshake (if https)"]
  t --> r["4 Send the HTTP request"]
  r --> a["5 Read the answer"]
```

## Addresses, ranges and ports

An **IP address** identifies a network interface. An IPv4 address is four numbers from 0 to 255, such as `10.244.0.2`.

A **CIDR block** (Classless Inter-Domain Routing) writes a range of addresses as a starting address and a count of fixed bits: `10.244.0.0/24` means the first 24 bits are fixed, so the last number is free. That is 256 addresses.

| Block | Fixed bits | Addresses |
|---|---|---|
| `10.0.0.0/8` | 8 | 16,777,216 |
| `10.244.0.0/16` | 16 | 65,536 |
| `10.244.1.0/24` | 24 | 256 |
| `192.0.2.10/32` | 32 | 1 |

Every bit more halves the range. Clusters give each node a small block for its pods, taken from a bigger one. The private ranges `10.0.0.0/8`, `172.16.0.0/12` and `192.168.0.0/16` are not routed on the public internet.

A **port** is a number from 1 to 65535 that picks one service on a machine. An address plus a port, such as `10.244.0.2:8080`, names one listening program. Common ones: 53 DNS, 80 HTTP, 443 HTTPS, 5432 PostgreSQL, 6379 Redis.

## TCP and UDP

These are the two usual ways to send data between programs.

| | TCP | UDP |
|---|---|---|
| Connection | set up first, then used | none, just send |
| Delivery | guaranteed, in order, resent if lost | may be lost or reordered |
| Used by | HTTP, databases, almost everything | DNS lookups, video, voice |

Before TCP carries data, client and server exchange three packets, the **three-way handshake**.

```mermaid
sequenceDiagram
  participant c as Client
  participant s as Server
  c->>s: SYN (may I connect?)
  s-->>c: SYN-ACK (yes, and may I?)
  c->>s: ACK (yes)
  Note over c,s: connection open, data can flow
  c->>s: GET / HTTP/1.1
  s-->>c: HTTP/1.1 200 OK
```

What happens to that first packet decides your error message:

- The server answers with SYN-ACK: connected.
- The server answers with **RST** (reset): nothing listens on that port. You see **connection refused**, at once.
- Nothing answers: the packet was dropped by a firewall, a policy or a wrong route. The client waits and gives up: **timed out**.

## Names: DNS

People and programs use names. **DNS** (Domain Name System) turns a name into an address. The part of your system that asks is the **resolver**; it sends the question to a **DNS server**. Common **records**:

| Record | Gives |
|---|---|
| `A` / `AAAA` | an IPv4 / IPv6 address for a name |
| `CNAME` | another name (an alias) |
| `SRV` | a name and a port for a service |

A cluster runs its own DNS server. Every Service gets a name of the form `<service>.<namespace>.svc.cluster.local`.

### Search domains and `ndots`

You can write `web` instead of the full name because the resolver tries endings from a list called the **search domains**. The file `/etc/resolv.conf` in each pod says which. The line `options ndots:5` means: if the name has fewer than five dots, try it with each search ending **first**, and only then as written.

```mermaid
flowchart TD
  q["Ask for: web"] --> a["web.default.svc.cluster.local ?"]
  a -->|"found"| done["Done"]
  a -->|"no"| b["web.svc.cluster.local ?"]
  b -->|"no"| c["web.cluster.local ?"]
  c -->|"no"| d["web ?"]
```

The effect: inside a cluster, a lookup of an outside name such as `api.example.com` (two dots) first tries all the cluster endings and fails each time, before the real lookup. It is usually harmless, but on a busy service it multiplies DNS traffic. Writing a full name with a trailing dot (`api.example.com.`) skips the search.

## HTTP

**HTTP** is the request-and-response language of the web. A request has a **method**, a path, **headers** (extra lines of information) and sometimes a body. The answer has a **status code**, headers and a body.

| Method | Meaning | Safe to repeat? |
|---|---|---|
| `GET` | read | yes |
| `POST` | create or do something | **no** |
| `PUT` | replace | yes |
| `DELETE` | remove | yes |
| `PATCH` | change part | not necessarily |

"Safe to repeat" (the word is **idempotent**) means doing it twice has the same effect as once. It matters for retries.

| Status family | Meaning | Examples |
|---|---|---|
| 2xx | success | 200 OK, 201 Created |
| 3xx | look elsewhere | 301, 302 redirects |
| 4xx | the request is wrong | 401 not logged in, 403 not allowed, 404 not found, 429 too many |
| 5xx | the server side failed | 500 program error, 502 bad gateway, 503 unavailable, 504 gateway timeout |

A 502 or 504 comes from a proxy in the middle: it reached you but had trouble with whatever is behind it.

**Keep-alive**: HTTP/1.1 keeps a connection open and sends several requests over it, avoiding a new handshake each time. Remember this for load balancing below.

## TLS in brief

**TLS** (Transport Layer Security) encrypts a connection and lets the client check who the server is, using a **certificate** signed by an authority the client trusts. HTTPS is HTTP over TLS. Typical failures: the certificate expired, the name does not match, or the authority is unknown. [[tls-certificates]] covers certificates in the cluster.

## NAT and load balancing

**NAT** (Network Address Translation) rewrites addresses in packets as they pass. Your home router does it so that many devices share one public address. In a cluster a Service works the same way: you send to a stable virtual address, and the network rewrites it to the address of one pod.

A **load balancer** spreads work over several servers. It can work at two levels:

| | Layer 4 (TCP/UDP) | Layer 7 (HTTP) |
|---|---|---|
| Sees | addresses and ports | paths, headers, hostnames |
| Balances | **connections** | each **request** |
| Can route `/api` and `/img` differently | no | yes |
| Examples in Kubernetes | a Service | an Ingress or Gateway |

```mermaid
flowchart TD
  c1["Client"] -->|"one long connection"| l4["Layer 4: Service"]
  l4 --> p1["Pod A gets all requests"]
  c2["Client"] -->|"many requests"| l7["Layer 7: proxy"]
  l7 --> p2["Pod A"]
  l7 --> p3["Pod B"]
```

Because a Service picks a pod when the **connection** starts, a client that keeps one connection open talks to one pod for as long as it lasts, even after you scale up.

## Try it

```setup
title: Start with a clean cluster
text: This deletes everything in the browser cluster, so the commands below behave as shown.
reset: true
```

Create a web application with two pods and a Service in front of it, and a client pod to send requests from. A **Service** is a stable name and address for a set of pods, chosen by their labels. [[services]] covers it fully.

```yaml file=web.yaml apply
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
spec:
  replicas: 2
  selector:
    matchLabels: {app: web}
  template:
    metadata:
      labels: {app: web}
    spec:
      containers:
        - name: app
          image: bootcamp/app:v1
          resources:
            limits:
              memory: 64Mi
---
apiVersion: v1
kind: Service
metadata:
  name: web
spec:
  selector: {app: web}
  ports:
    - port: 80
      targetPort: 8080
```

`port` is what clients connect to. `targetPort` is where the application listens in the pod.

```sh run
kubectl run client --image=busybox:1.37 -- sleep 3600
kubectl rollout status deploy/web --timeout=90s
kubectl wait --for=condition=Ready pod/client --timeout=60s
kubectl get pods -o wide
kubectl get service web
```

Note the pod IPs (`10.244.x.x`) and the Service's address (`10.96.x.x`). Your numbers will differ.

### Look at the resolver

```sh run
kubectl exec client -- cat /etc/resolv.conf
```

```output
search default.svc.cluster.local svc.cluster.local cluster.local
nameserver 10.96.0.10
options ndots:5
```

The DNS server is at `10.96.0.10`. Ask it for the Service's full name:

```sh run
kubectl exec client -- nslookup web.default.svc.cluster.local
```

```output
Name:	web.default.svc.cluster.local
Address: 10.96.158.135
```

The answer is the Service's address, not a pod's.

```predict
You ask for a name that does not exist, `nosuchthing`. How many different full names will the resolver try?
---
Three search endings, each asked for IPv4 and IPv6 addresses, and every answer is "no such name". The output lists `NXDOMAIN` for each.
```

```sh run fails
kubectl exec client -- nslookup nosuchthing
```

`NXDOMAIN` means "that name does not exist". Note the endings in the messages: they are the search domains from `resolv.conf`.

### Request by name and by IP

```sh run
kubectl exec client -- wget -qO- http://web/
kubectl exec client -- sh -c 'for i in 1 2 3 4 5 6; do wget -qO- http://web/; done'
```

```output
Hello from web-f546dc9f7-8h9lw | version v1 | color blue
Hello from web-f546dc9f7-52sqb | version v1 | color blue
...
```

Each `wget` opens a new connection, so the Service picks a pod each time, and both pods appear. Now use a pod's address directly, on the port the application listens on.

```sh run
POD=$(kubectl get pod -l app=web -o jsonpath='{.items[0].status.podIP}')
kubectl exec client -- wget -qO- http://$POD:8080/
```

This skips DNS and the Service. Comparing the two is a classic way to narrow down a fault: if the pod IP works and the name does not, the problem is above the pod.

### See what the server saw

```sh run
kubectl exec client -- wget -qO- http://web/headers
kubectl exec client -- wget -S -qO- http://web/
```

```output
GET /headers from 10.244.0.2:32772
Host: web
Connection: close
User-Agent: Wget
  HTTP/1.1 200 OK
  Date: ...
  Content-Length: 57
  Content-Type: text/plain; charset=utf-8
  Connection: close
```

The first request shows the method, the client's address and the headers as the server received them. The server saw the **pod IP of the client**: inside the cluster the source address is kept. `wget -S` prints the status line and headers of the answer.

## Break it

Cause each failure and read the message. Use `-T 3`, a three-second timeout, so nothing hangs.

### Wrong port: refused

```predict
You connect to the Service on port 8080 instead of 80. Refused, timed out or not found?
---
Refused, almost at once. The name resolves, the packet arrives, and nothing is set up on that port.
```

```sh run fails
kubectl exec client -- wget -T 3 -qO- http://web:8080/
```

```output
wget: can't connect to remote host (10.96.158.135): Connection refused
```

The same happens with a pod IP on port 80, where the application does not listen.

### Wrong name

```sh run fails
kubectl exec client -- wget -T 3 -qO- http://webb/
```

```output
wget: bad address 'webb'
```

"Bad address" is this tool's way of saying the name did not resolve. Nothing was ever sent to any server.

### A silent drop: timed out

A **NetworkPolicy** is a rule about which pods may talk to which. This one forbids all incoming connections to the `web` pods ([[network-policy]] explains it).

```yaml file=deny.yaml
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: deny-web
spec:
  podSelector:
    matchLabels: {app: web}
  policyTypes: [Ingress]
```

```sh run
kubectl apply -f deny.yaml
sleep 3
```

```sh run fails
kubectl exec client -- wget -T 3 -qO- http://web/
```

```output
wget: download timed out
```

Three seconds of silence: the packets are dropped, so no refusal comes back. Remove the policy:

```sh run
kubectl delete networkpolicy deny-web
sleep 3
kubectl exec client -- wget -T 3 -qO- http://web/
```

### The application answers with an error

```sh run fails
kubectl exec client -- wget -T 3 -qO- http://web/nothing
```

```sh run fails
kubectl exec client -- wget -T 3 -qO- "http://web/call?url=http://nosuchbackend/"
```

```output
wget: server returned error: HTTP/1.1 404 Not Found
wget: server returned error: HTTP/1.1 502 Bad Gateway
```

Both prove that DNS, TCP and the application all work. A 404 means the path is wrong. The second URL asks the application to call another server that does not exist, so it answers **502**: the fault is behind it.

### A slow answer

```sh run fails
kubectl exec client -- wget -T 3 -qO- "http://web/slow?ms=5000"
```

The connection opens, but the answer takes five seconds and the client gave up after three. The message is the same "timed out" as for a dropped packet. To tell them apart, test whether the port opens at all:

```sh run
kubectl exec client -- nc -zv -w 3 web 80
```

`nc -z` only opens a connection. If it reports `open`, the network is fine and the application is slow.

## The table to keep

| What you see | What it proves | Look at |
|---|---|---|
| **Name not found** (`bad address`, `NXDOMAIN`) | DNS answered "no", or could not be reached. No connection was tried | spelling, namespace, whether the Service exists, DNS |
| **Connection refused** | the name resolved and something answered, but nothing accepts that port | port numbers, is the app listening, `0.0.0.0` vs `127.0.0.1`, does the Service have pods |
| **Timed out** while connecting | packets vanish | NetworkPolicy, firewall, routing, a node that is down |
| **Timed out** after connecting | the server accepted and is slow or stuck | the application and what it waits for |
| **4xx** | the server is up and rejects the request | path, login, permissions, rate limit |
| **5xx** | the server side failed | the application's log, its dependencies |

> [!NOTE]
> A Service with no pods behind it gives "refused" on some clusters (including this one) and "timed out" on others. Never guess from the message alone: check `kubectl get endpointslices`, which lists the pod addresses behind a Service.

```mermaid
flowchart TD
  e["Request fails"] --> d{"Did the name resolve?"}
  d -->|"no"| dns["DNS or the name"]
  d -->|"yes"| con{"Did TCP connect?"}
  con -->|"refused"| port["Port or listener"]
  con -->|"silence"| drop["Something drops packets"]
  con -->|"yes"| app["Read the status code and logs"]
```

## Timeouts and retries

Every call across a network needs a **timeout**. Without one, a stuck server makes its callers stick too, and the trouble spreads. Set the caller's timeout a bit longer than the slowest normal answer.

A **retry** can hide a brief failure, but it multiplies traffic exactly when the server is struggling. Rules that work:

- Retry only **idempotent** requests (or make them idempotent with a request ID).
- Wait longer between each try (**backoff**) and add randomness (**jitter**) so that clients do not all retry together.
- Limit the number of tries, and retry in one layer only: three layers that each retry three times make 27 requests.

## In a real cluster

- Traffic from the internet enters through a cloud load balancer and an Ingress or Gateway ([[ingress-gateway]]).
- Packets usually show the true problem when messages do not. On a Linux node or a debugging container, `tcpdump -nni any port 8080` shows SYN packets with no reply (dropped) or with RST (refused).
- Tools for your own machine:

```sh local
curl -v http://example.com/
curl --resolve shop.example.com:443:203.0.113.5 https://shop.example.com/
dig example.com
```

`curl -v` shows each step. `--resolve` sends a request to a chosen address with the right name, useful before DNS is changed.

## Tasks

```task id=net-front
title: Put a second Service in front of `web`
text: |
  Create a Service named `front` in `default` that forwards port `8000` to the `web` pods. `http://front:8000/` from the client pod must answer.
test: |
  kubectl exec client -- wget -T 3 -qO- http://front:8000/ | grep -q Hello
hint: |
  `kubectl expose deploy web --name=... --port=... --target-port=...`
solution: |
  kubectl expose deploy web --name=front --port=8000 --target-port=8080
```

```task id=net-wrong-port
title: Repair a Service that refuses connections
text: |
  Run `kubectl expose deploy web --name=shop --port=80`, then call `http://shop/` from the client. It is refused. Fix the Service `shop` so that it answers.
test: |
  kubectl exec client -- wget -T 3 -qO- http://shop/ | grep -q Hello
hint: |
  Without `--target-port`, the target port equals the port. The application listens on 8080.
solution: |
  kubectl expose deploy web --name=shop --port=80
  kubectl delete service shop
  kubectl expose deploy web --name=shop --port=80 --target-port=8080
```

```task id=net-namespace
title: Call a Service in another namespace by name
text: |
  In a new namespace `backend`, run a Deployment `api` from `bootcamp/app:v1` with a Service `api` on port 80. The `client` pod in `default` must reach it as `http://api.backend/`.
test: |
  kubectl exec client -- wget -T 3 -qO- http://api.backend/ | grep -q Hello
hint: |
  `kubectl create namespace`, then use `-n backend`. The name `api.backend` is completed by the search domains.
solution: |
  kubectl create namespace backend
  kubectl -n backend create deployment api --image=bootcamp/app:v1
  kubectl -n backend expose deploy api --port=80 --target-port=8080
  kubectl -n backend rollout status deploy/api --timeout=90s
```

## What to remember

- A request is: name lookup, TCP connection, maybe TLS, request, answer. Find which step failed.
- "Refused" means something answered but nothing listens there. "Timed out" means silence or a slow answer.
- Cluster names are `<service>.<namespace>.svc.cluster.local`; search domains and `ndots:5` let you write less.
- 4xx blames the request, 5xx the server side, 502 and 504 the thing behind a proxy.
- A Service balances connections, not requests.
- Every network call needs a timeout; retry carefully and only what is safe to repeat.

## Go deeper

- [DNS for Services and Pods](https://kubernetes.io/docs/concepts/services-networking/dns-pod-service/): the official rules for cluster names, search domains and each pod's DNS policy.
- [Debugging DNS Resolution](https://kubernetes.io/docs/tasks/administer-cluster/dns-debugging-resolution/): the Kubernetes documentation's step by step checks for "name not found" in a cluster, from the resolver file to the DNS pods.
- [Overview of HTTP](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Overview): MDN's introduction to requests, responses, headers and proxies. Its HTTP section is also the place to look up status codes.
- [High Performance Browser Networking](https://hpbn.co/): a free online book by Ilya Grigorik. "Networking 101" explains latency, TCP and TLS, and why a new connection costs time.
- [Computer Networking Fundamentals](https://labs.iximiuz.com/courses/computer-networking-fundamentals): an illustrated course by Ivan Velichko on Ethernet and IP, the layers under this chapter (needs an account; some content may be paid).
- [Addressing Cascading Failures](https://sre.google/sre-book/addressing-cascading-failures/): a chapter of Google's free SRE book. Read "Retries" and "Latency and Deadlines" for why careless retries make an outage worse.
- [Kubernetes pods, ndots:5 and application performance](https://pracucci.com/kubernetes-dns-resolution-ndots-options-and-why-it-may-affect-application-performances.html): an article by Marco Pracucci (2018) that traces the extra DNS queries caused by search domains and shows two ways to avoid them.
