---
summary: Give a set of pods one stable name and address, and prove why a Service is not answering.
time: 55 min
skills: services
---

Pods come and go. Each new pod gets a new IP address. If one part of your system stored another pod's IP, it would break at the next update. A **Service** is the stable front: one name and one address that always lead to the pods that are alive now.

After this chapter you can expose an application, call it by name, and find out in a few commands why a Service returns errors.

## The model

A Service does not contain pods. It has a **selector**, a set of labels. Kubernetes keeps a list of the pods that match, with their IP addresses. That list is stored in **EndpointSlice** objects. Each address in the list is an **endpoint**.

The diagram shows the chain from the name to the pods. Look at how the pods are found: by label, not by name.

```mermaid
flowchart LR
  client["Client pod"] -->|"name web"| dns["Cluster DNS"]
  client -->|"ClusterIP port 80"| svc["Service web<br/>selector app=web"]
  svc --> slice["EndpointSlice<br/>pod IPs and port 8080"]
  slice --> p1["Pod app=web"]
  slice --> p2["Pod app=web"]
  slice --> p3["Pod app=web"]
```

A controller updates the EndpointSlices all the time. A new ready pod is added. A deleted or unready pod is removed.

### The Service types

| Type | Reachable from | How |
|---|---|---|
| `ClusterIP` (default) | inside the cluster | a virtual IP address |
| `NodePort` | outside, through any node | opens a port (30000 to 32767) on every node |
| `LoadBalancer` | outside, through a load balancer | asks the cloud provider for one; builds on NodePort |
| `ExternalName` | inside | a DNS alias to an outside name; no proxying |
| Headless (`clusterIP: None`) | inside | no virtual IP; DNS returns the pod IPs |

### Four port names that are easy to mix up

| Field | Where | Meaning |
|---|---|---|
| `containerPort` | pod | the port the container listens on. Mostly documentation |
| `targetPort` | Service | the port on the pod that traffic is sent to |
| `port` | Service | the port clients use on the Service |
| `nodePort` | Service | the port opened on each node |

`targetPort` can be a **name** instead of a number. It then refers to a port with that name in the pod. You can change the number in the pod later without touching the Service.

## Set it up

```setup
title: Start with a clean cluster
text: This deletes everything in the browser cluster.
reset: true
```

```yaml file=web.yaml apply
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
spec:
  replicas: 3
  selector:
    matchLabels: {app: web}
  template:
    metadata:
      labels: {app: web}
    spec:
      containers:
      - name: app
        image: bootcamp/app:v1
        ports:
        - {name: http, containerPort: 8080}
        readinessProbe:
          httpGet: {path: /readyz, port: http}
          periodSeconds: 2
          failureThreshold: 1
        resources:
          limits: {memory: 48Mi}
```

```yaml file=client.yaml apply
apiVersion: v1
kind: Pod
metadata:
  name: client
spec:
  containers:
  - name: client
    image: busybox:1.37
    command: ["sleep", "3600"]
    resources:
      limits: {memory: 48Mi}
```

```yaml file=svc.yaml apply
apiVersion: v1
kind: Service
metadata:
  name: web
spec:
  selector:
    app: web
  ports:
  - port: 80
    targetPort: http
```

```sh run
kubectl rollout status deploy/web --timeout=90s
kubectl wait --for=condition=Ready pod/client --timeout=60s
kubectl get svc web -o wide
kubectl get endpointslices -l kubernetes.io/service-name=web
kubectl describe svc web
```

```output
NAME   TYPE        CLUSTER-IP      EXTERNAL-IP   PORT(S)   AGE   SELECTOR
web    ClusterIP   10.96.166.132   <none>        80/TCP    0s    app=web

NAME        ADDRESSTYPE   PORTS   ENDPOINTS                          AGE
web-pzsg5   IPv4          8080    10.244.0.2,10.244.1.2,10.244.0.3   0s
```

Your addresses and suffixes will differ. The **ClusterIP** is the stable address. The EndpointSlice holds the three pod IPs, on port `8080`, which is what the name `http` stands for. In the **Visualize** tab, the Service is drawn with its endpoints.

## Call it by name

```predict
The client calls `http://web` six times. Do all answers come from the same pod?
---
No. Each new connection is sent to one of the ready pods, chosen more or less at random.
```

```sh run
kubectl exec client -- sh -c 'for i in 1 2 3 4 5 6; do wget -qO- http://web; done'
```

```output
Hello from web-669f578c5b-f6vw5 | version v1 | color blue
Hello from web-669f578c5b-ttd9r | version v1 | color blue
Hello from web-669f578c5b-f6vw5 | version v1 | color blue
...
```

> [!LAB]
> Call Services from a pod. The terminal is outside the pod network: it cannot resolve cluster names, and from there a ClusterIP always reaches the same pod.

Load is balanced per **connection**, not per request. A client that keeps one connection open (HTTP/2, gRPC, a database pool) stays on one pod, however many pods you add.

### How the name works

Every cluster runs a DNS server, usually CoreDNS. Each Service gets the name:

```text
<service>.<namespace>.svc.cluster.local
```

Look at the DNS settings the client pod was given:

```sh run
kubectl exec client -- cat /etc/resolv.conf
kubectl exec client -- nslookup web.default.svc.cluster.local
```

```output
search default.svc.cluster.local svc.cluster.local cluster.local
nameserver 10.96.0.10
options ndots:5
```

The `search` line lists endings that are tried for short names. That gives you three useful forms:

| You write | Works from |
|---|---|
| `web` | pods in the same namespace |
| `web.default` | any namespace |
| `web.default.svc.cluster.local` | anywhere in the cluster; the full name |

`ndots:5` means: a name with fewer than five dots is tried with the search endings first. So a lookup of `api.example.com` from a pod costs a few failed queries before the real one.

## Where the virtual IP lives

A ClusterIP is not on any network card. No process listens on it. Every node holds rules that say: "a packet for this address and port goes to one of these pod IPs". The component that writes those rules is **kube-proxy**, or a network plugin that replaces it.

```mermaid
flowchart TD
  api["API server:<br/>Services and EndpointSlices"] -->|watch| proxy["kube-proxy on each node"]
  proxy -->|writes rules| kernel["Node kernel:<br/>iptables, IPVS or nftables"]
  pod["Client pod"] -->|"to ClusterIP"| kernel
  kernel -->|"rewrite destination"| target["One ready pod"]
```

The rules may be `iptables` (the classic default), `IPVS` or `nftables` (better with thousands of Services). Some network plugins, such as Cilium, do the job with **eBPF** programs inside the kernel and need no kube-proxy. The idea is the same in all of them.

## Headless Services

Sometimes the client needs to see every pod: a database that must find its replicas, or a client that balances by itself. Set `clusterIP: None`. There is no virtual IP, and DNS answers with all the pod IPs.

```yaml file=headless.yaml
apiVersion: v1
kind: Service
metadata:
  name: web-headless
spec:
  clusterIP: None
  selector:
    app: web
  ports:
  - port: 8080
```

```predict
You look up `web-headless`. How many addresses come back?
---
Three: one for each ready pod. A normal Service returns only one, its ClusterIP.
```

```task id=svc-headless
title: Create the headless Service
text: |
  Create the Service from `headless.yaml`, then look up its full name from the `client` pod.
test: |
  [ "$(kubectl get svc web-headless -o jsonpath='{.spec.clusterIP}')" = "None" ] && [ "$(kubectl get endpointslices -l kubernetes.io/service-name=web-headless -o jsonpath='{.items[0].endpoints[*].addresses[0]}' | wc -w)" -eq 3 ]
hint: |
  Apply the file, then `kubectl exec client -- nslookup web-headless.default.svc.cluster.local`.
solution: |
  kubectl apply -f headless.yaml
  sleep 3
  kubectl exec client -- nslookup web-headless.default.svc.cluster.local
```

With a StatefulSet (see [[storage]]), a headless Service also gives each pod its own stable name, such as `db-0.db`.

## Readiness decides who gets traffic

A pod is only used while it is **ready**. A failing readiness probe (see [[probes-and-lifecycle]]) takes the pod out of the Service without restarting it. Make one pod report "not ready":

```sh run
POD=$(kubectl get pod -l app=web -o jsonpath='{.items[0].metadata.name}')
kubectl exec $POD -- wget -qO- 'http://localhost:8080/admin/ready?on=false'
kubectl wait --for=condition=Ready=false pod/$POD --timeout=60s
kubectl get pods -l app=web
kubectl describe svc web
```

The pod shows `0/1`, and `Endpoints` now has two addresses.

> [!TRAP]
> The short table of `kubectl get endpointslices` lists **all** addresses, including pods that are not ready. To see readiness, look at `kubectl describe svc`, or at `.endpoints[*].conditions.ready` in the slice.

Put the pod back:

```sh run
kubectl exec $POD -- wget -qO- 'http://localhost:8080/admin/ready?on=true'
kubectl wait --for=condition=Ready pod/$POD --timeout=60s
```

## Break it: a Service with no endpoints

This is the most common Service failure. The Service exists, the pods run, and nothing answers. Change the selector to a typo:

```sh run
kubectl patch svc web -p '{"spec":{"selector":{"app":"wbe"}}}'
```

```predict
The pods are healthy and the Service still has its ClusterIP. What does a call from the client show?
---
`Connection refused`. The address exists, but there is no pod behind it.
```

```sh run fails
kubectl exec client -- wget -T 3 -qO- http://web
```

Now collect evidence. These three commands separate the causes:

```sh run
kubectl describe svc web
kubectl get pods --show-labels
kubectl get pods -l app=wbe
```

`Endpoints:` is empty. The Service selects `app=wbe`, and the pods are labelled `app=web`. Running the selector yourself returns nothing. The **Visualize** tab warns about the empty Service and says why.

```sh run
kubectl patch svc web -p '{"spec":{"selector":{"app":"web"}}}'
```

### The other fault: the wrong target port

```sh run
kubectl patch svc web -p '{"spec":{"ports":[{"port":80,"targetPort":9999}]}}'
kubectl get endpointslices -l kubernetes.io/service-name=web
```

```predict
There are three endpoints now. Will the call work?
---
No. The endpoints point at port 9999, where nothing listens. You get `Connection refused` again, so only the port number gives it away.
```

```sh run fails
kubectl exec client -- wget -T 3 -qO- http://web
```

Skip the Service and call a pod directly, on the port you believe in:

```sh run
POD_IP=$(kubectl get pod -l app=web -o jsonpath='{.items[0].status.podIP}')
kubectl exec client -- wget -T 3 -qO- http://$POD_IP:8080
kubectl patch svc web -p '{"spec":{"ports":[{"port":80,"targetPort":"http"}]}}'
```

The pod answers. So the application is fine and the Service is pointing it wrong.

The diagnosis, in order:

```mermaid
flowchart TD
  start["Service does not answer"] --> eps{"Any ready endpoints?"}
  eps -->|no| sel{"Do the selector's labels<br/>match any pod?"}
  sel -->|no| fix1["Fix selector or labels"]
  sel -->|yes| fix2["Pods not ready:<br/>check the probe"]
  eps -->|yes| direct{"Does pod IP and targetPort<br/>answer?"}
  direct -->|no| fix3["Wrong targetPort, or app<br/>not listening"]
  direct -->|yes| fix4["Check DNS name,<br/>namespace, NetworkPolicy"]
```

| Symptom | Likely cause | Command that proves it |
|---|---|---|
| name does not resolve | wrong name or namespace | `nslookup` from the client pod |
| refused, no endpoints | selector typo | `kubectl get pods -l <selector>` |
| refused, pods `0/1` | readiness probe failing | `kubectl describe pod` |
| refused, endpoints present | wrong `targetPort`, or app listens on `127.0.0.1` only | call pod IP and port |
| times out | a network policy drops the packets (see [[network-policy]]) | `kubectl get networkpolicy` |

Now a fault to repair yourself. This file has a Deployment and a Service named `shop`.

```yaml file=broken-shop.yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: shop
spec:
  replicas: 2
  selector:
    matchLabels: {app: shop}
  template:
    metadata:
      labels: {app: shop}
    spec:
      containers:
      - name: app
        image: bootcamp/app:v1
        resources:
          limits: {memory: 48Mi}
---
apiVersion: v1
kind: Service
metadata:
  name: shop
spec:
  selector:
    app: shopp
  ports:
  - port: 80
    targetPort: 80
```

```sh run
kubectl apply -f broken-shop.yaml
```

```task id=svc-fix
title: Repair the Service `shop`
text: |
  The Deployment and Service from `broken-shop.yaml` are in the cluster, and `http://shop` does not answer. Find the faults and fix them so that the `client` pod gets a reply.
test: |
  kubectl exec client -- wget -T 3 -qO- http://shop | grep -q 'Hello from shop'
hint: |
  There are two faults. Look at the endpoints first. After fixing that, test the pod IP directly to find the second one.
solution: |
  kubectl patch svc shop -p '{"spec":{"selector":{"app":"shop"},"ports":[{"port":80,"targetPort":8080}]}}'
  kubectl rollout status deploy/shop --timeout=90s
```

## Reach it from your terminal: port-forward

`kubectl port-forward` opens a tunnel through the API server from your machine to one pod. It is for debugging, not for real traffic.

```sh run
kubectl port-forward svc/web 8081:80 &
sleep 2
wget -qO- localhost:8081
kill %1
```

It picks one pod and stays with it. It does not load balance, and it works even when NetworkPolicies would block other traffic.

## Traffic from outside

```sh run
kubectl expose deploy web --name=web-np --type=NodePort --port=80 --target-port=8080
kubectl expose deploy web --name=web-lb --type=LoadBalancer --port=80 --target-port=8080
kubectl create service externalname ext --external-name=api.example.com
kubectl get svc
```

> [!LAB]
> Here `web-lb` stays `<pending>` and there are no node ports: no cloud is behind this cluster. The ClusterIPs still work. On your own machine, the tool `cloud-provider-kind` can give a `kind` cluster load balancer addresses.

Two settings matter for outside traffic:

- **`externalTrafficPolicy`**. With `Cluster` (default), a node may pass the request to a pod on another node. It spreads evenly, but the pod sees a node's address instead of the client's. With `Local`, a node only uses its own pods: the client address is kept and there is no extra hop, but nodes without a pod must be skipped by the load balancer.
- **`sessionAffinity: ClientIP`**. The same client address keeps going to the same pod. It is a blunt tool: many users behind one proxy look like one client. Prefer keeping session data in a shared store.

For HTTP traffic with host names, paths and TLS, you put one layer in front of your Services (see [[ingress-gateway]]).

```task id=svc-expose
title: Expose a new application
text: |
  Create a Deployment named `api` with 2 replicas (image `bootcamp/app:v1`) and a ClusterIP Service named `api` that listens on port 80.
test: |
  [ "$(kubectl get svc api -o jsonpath='{.spec.type}')" = "ClusterIP" ] && kubectl exec client -- wget -T 3 -qO- http://api | grep -q 'Hello from api'
hint: |
  `kubectl create deployment`, then `kubectl expose` with `--port` and `--target-port`. Which port does the app listen on?
solution: |
  kubectl create deployment api --image=bootcamp/app:v1 --replicas=2
  kubectl expose deployment api --port=80 --target-port=8080
  kubectl rollout status deploy/api --timeout=90s
```

## Review

```task id=svc-review-autoscaling
title: Keep `web` between 3 and 6
skill: autoscaling
kind: review
text: |
  Make the number of `web` pods follow CPU load: never fewer than 3, never more than 6, aiming at 60% CPU.
test: |
  [ "$(kubectl get hpa -o jsonpath='{range .items[?(@.spec.scaleTargetRef.name=="web")]}{.spec.minReplicas} {.spec.maxReplicas} {.spec.metrics[0].resource.name} {.spec.metrics[0].resource.target.averageUtilization}{end}')" = "3 6 cpu 60" ]
hint: |
  A HorizontalPodAutoscaler. `kubectl autoscale` can create it.
solution: |
  kubectl autoscale deployment web --min=3 --max=6 --cpu=60%
```

## What to remember

- A Service is a stable name and address in front of pods chosen by **labels**.
- EndpointSlices hold the pod IPs. Only ready pods receive traffic.
- `port` is the Service's, `targetPort` is the pod's. A named `targetPort` is safer.
- Inside the cluster use `name` or `name.namespace`. A headless Service returns pod IPs.
- A ClusterIP is a set of rules on every node, not a machine.
- No answer? Check endpoints, then selector and readiness, then call the pod IP directly.
- Load is balanced per connection, so long-lived connections can be uneven.

## Go deeper

- [Service](https://kubernetes.io/docs/concepts/services-networking/service/): the Kubernetes documentation. Read "Services without selectors", "Traffic policies" and "Traffic distribution control", which go beyond this chapter.
- [Virtual IPs and Service Proxies](https://kubernetes.io/docs/reference/networking/virtual-ips/): the Kubernetes reference. How the iptables, IPVS and nftables modes of kube-proxy work, and how ClusterIPs are allocated.
- [Debug Services](https://kubernetes.io/docs/tasks/debug/debug-application/debug-service/): the Kubernetes documentation. A longer checklist than the one here, down to whether kube-proxy wrote its rules.
- [Load balancing and scaling long-lived connections](https://learnkube.com/kubernetes-long-lived-connections): LearnKube. Why HTTP/2, gRPC and database connections stick to one pod, and what to do about it.
- [Kubernetes 101: exposing the application with a Service](https://labs.iximiuz.com/courses/kubernetes-101-975b3f87/red/service): a free lab by Javier Vela Aylón on iximiuz Labs (needs a free account to run). ClusterIP, DNS from a client pod and a NodePort, which the browser cluster cannot show.
- [kube-proxy](https://labs.iximiuz.com/courses/kubernetes-the-very-hard-way-0cbfd997/cluster/kube-proxy): a lesson of "Kubernetes the (Very) Hard Way" by Márk Sági-Kazár on iximiuz Labs (needs a free account to run). You install kube-proxy yourself and see what changes for Services.
- [Life of a Packet](https://www.youtube.com/watch?v=0Omvgd7Hg1I): a talk by Michael Rubin of Google on the CNCF channel. It traces network traffic in Kubernetes, shows how API objects map to what really runs, and covers common problems. It is an older talk, so read the proxy modes above for what has changed.
