---
summary: Route HTTP traffic by host name and path to the right Service, and work out which hop produced an error page.
time: 50 min
skills: ingress
---

A Service of type `LoadBalancer` gives one application one address. A real system has many: a website, an API, a documentation site. You do not want a separate load balancer, certificate and address for each. You want **one front door** that reads each HTTP request and sends it to the right Service.

After this chapter you can write routing rules with Ingress and the Gateway API, and read a 404, 502, 503 or 504 as a clue.

## The model

A Service works at **layer 4**: it forwards connections and knows only addresses and ports. A front door works at **layer 7**, the level of HTTP. It can see the host name, the path and the headers, and decide on them. (See [[networking-basics]] for the layers.)

The front door is a **reverse proxy**: a program that receives requests and passes them on to another server. In Kubernetes it runs as ordinary pods. You do not edit its configuration file. You create Kubernetes objects that describe the routing, and a **controller** turns them into proxy configuration.

The diagram follows one request from a browser to a pod.

```mermaid
flowchart LR
  user["Browser"] -->|1 DNS lookup| dns["DNS: shop.example.com"]
  user -->|2 HTTPS| lb["Cloud load balancer"]
  lb -->|3| proxy["Proxy pods<br/>(controller or gateway)"]
  proxy -->|4 pick by host and path| svc["Service"]
  svc --> pod["Pod"]
  rules["Ingress or HTTPRoute objects"] -.->|configure| proxy
```

In most setups the proxy does not send traffic to the Service's virtual IP. It reads the Service's EndpointSlices and talks to the pods directly. The Service still decides **which** pods those are.

### TLS termination

The front door usually **terminates TLS**: it holds the certificate, decrypts HTTPS, and forwards to the pods. That puts certificates in one place. [[tls-certificates]] explains certificates, and when to encrypt the second hop too.

## Ingress

An **Ingress** is an object with routing rules. It has an `ingressClassName`, which says which controller should act on it. An **IngressClass** object registers that controller.

> [!TRAP]
> An Ingress does **nothing** on its own. Without an ingress controller installed, the API server stores it, no error appears, and no traffic moves. The `ADDRESS` column stays empty.

Common controllers are Traefik, the NGINX Ingress Controller from F5, HAProxy, and cloud controllers that create a cloud load balancer for each Ingress (such as the AWS Load Balancer Controller). The widely used community project `ingress-nginx` was retired in 2026, so do not choose it for new work.

## Predict, then do

```setup
title: Start with a clean cluster
text: This deletes everything in the browser cluster.
reset: true
```

> [!LAB]
> The browser cluster has **no ingress controller**. You can create Ingress objects, inspect them and check that they say what you mean. No traffic flows through them here. The working flow is further down, for your own machine.

Start with two small applications, `web` and `api`.

```yaml file=apps.yaml apply
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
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
        resources:
          limits: {memory: 48Mi}
---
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
        image: bootcamp/app:v2
        resources:
          limits: {memory: 48Mi}
---
apiVersion: v1
kind: Service
metadata:
  name: web
spec:
  selector: {app: web}
  ports:
  - {port: 80, targetPort: 8080}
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

Now an Ingress that routes by **path** on one host name:

```yaml file=ingress.yaml
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: docs
spec:
  ingressClassName: traefik
  rules:
  - host: docs.example.com
    http:
      paths:
      - path: /api
        pathType: Prefix
        backend:
          service:
            name: api
            port: {number: 80}
      - path: /
        pathType: Prefix
        backend:
          service:
            name: web
            port: {number: 80}
```

Read it as a table: for host `docs.example.com`, paths starting with `/api` go to Service `api`, everything else to Service `web`. When two rules match, the **longest path** wins.

```predict
No controller is installed. You apply this file. Does the API server reject it, and does it get an address?
---
It is accepted, because it is a valid object. It gets no address, because nothing acts on it.
```

```sh run
kubectl apply -f ingress.yaml
kubectl get ingress
kubectl get ingressclass
kubectl describe ingress docs
```

```output
NAME   CLASS     HOSTS              ADDRESS   PORTS   AGE
docs   traefik   docs.example.com             80      0s
```

`ADDRESS` is empty and there is no IngressClass. `describe` still helps: it resolves each backend to the pods behind it.

### pathType

| `pathType` | `/api` matches | Does not match |
|---|---|---|
| `Exact` | `/api` | `/api/`, `/api/users` |
| `Prefix` | `/api`, `/api/`, `/api/users` | `/apiv2` (whole path segments only) |
| `ImplementationSpecific` | whatever the controller decides | |

### Break it: a backend that does not exist

```sh run
kubectl create ingress broken --class=traefik --rule="x.example.com/*=paymnts:80"
```

```predict
The Service `paymnts` does not exist (a typo). Will you get an error when creating the Ingress?
---
No. Ingress does not check that the backend exists. You find out in `describe`, or when users get an error.
```

```sh run
kubectl describe ingress broken
```

```output
  x.example.com
                 /   paymnts:80 (<error: services "paymnts" not found>)
```

With a running controller, users of this host would see a 503 or a 404, depending on the controller.

```sh run
kubectl delete ingress broken
```

`kubectl create ingress` is a quick way to write rules. In its `--rule`, a `*` after the path means `Prefix`, and no `*` means `Exact`. Add `--dry-run=client -o yaml` to get a file to keep.

```task id=ing-hosts
title: Route by host name
text: |
  Create an Ingress named `shop` with class `traefik`. Requests for `shop.example.com` go to Service `web`, and requests for `api.example.com` go to Service `api`. Both on port 80, every path.
test: |
  [ "$(kubectl get ingress shop -o jsonpath='{.spec.ingressClassName}')" = "traefik" ] && [ "$(kubectl get ingress shop -o jsonpath='{.spec.rules[?(@.host=="shop.example.com")].http.paths[0].backend.service.name}{" "}{.spec.rules[?(@.host=="api.example.com")].http.paths[0].backend.service.name}')" = "web api" ] && [ "$(kubectl get ingress shop -o jsonpath='{.spec.rules[*].http.paths[*].pathType}')" = "Prefix Prefix" ]
hint: |
  Two `--rule` flags, each like `host/*=service:port`.
solution: |
  kubectl create ingress shop --class=traefik --rule="shop.example.com/*=web:80" --rule="api.example.com/*=api:80"
```

```task id=ing-paths
title: Add an exact path
text: |
  Create an Ingress named `status` (class `traefik`) for host `status.example.com`: exactly the path `/healthz` goes to Service `api`, and all other paths go to Service `web`.
test: |
  [ "$(kubectl get ingress status -o jsonpath='{.spec.rules[0].host} {.spec.rules[0].http.paths[?(@.path=="/healthz")].pathType} {.spec.rules[0].http.paths[?(@.path=="/healthz")].backend.service.name} {.spec.rules[0].http.paths[?(@.path=="/")].pathType} {.spec.rules[0].http.paths[?(@.path=="/")].backend.service.name}')" = "status.example.com Exact api Prefix web" ]
hint: |
  A rule without `*` is `Exact`. A rule with `/*` is `Prefix` on `/`.
solution: |
  kubectl create ingress status --class=traefik --rule="status.example.com/healthz=api:80" --rule="status.example.com/*=web:80"
```

### TLS on an Ingress

The certificate and key live in a Secret of type `kubernetes.io/tls`. The Ingress names it:

```yaml
spec:
  tls:
  - hosts: [shop.example.com]
    secretName: shop-tls
```

The Secret must be in the **same namespace** as the Ingress.

```task id=ing-tls
title: Turn on TLS for the shop
text: |
  Make the Ingress `shop` use the TLS Secret `shop-tls` for the host `shop.example.com`. (The Secret does not need to exist yet: here nothing reads it.)
test: |
  [ "$(kubectl get ingress shop -o jsonpath='{.spec.tls[0].secretName} {.spec.tls[0].hosts[0]}')" = "shop-tls shop.example.com" ]
hint: |
  Add a `tls` list under `spec` with `kubectl patch`, or export the YAML, edit it and apply.
solution: |
  kubectl patch ingress shop -p '{"spec":{"tls":[{"hosts":["shop.example.com"],"secretName":"shop-tls"}]}}'
```

## Why the Gateway API replaces Ingress

Ingress can only say host, path and backend. Everything else (redirects, header matching, traffic splitting, timeouts) went into **annotations**: free-text settings that differ for every controller. Moving to another controller meant rewriting them.

The **Gateway API** is the newer standard. It puts those features into real fields, and it splits the work among three roles.

| Object | Owned by | Says |
|---|---|---|
| `GatewayClass` | the platform provider | which controller implements gateways |
| `Gateway` | the cluster operator | where to listen: ports, host names, certificates, and who may attach |
| `HTTPRoute` | the application team | which requests go to which Service |

In the diagram, a route attaches **upwards** to a Gateway.

```mermaid
flowchart TD
  gc["GatewayClass<br/>which controller"] --> gw["Gateway<br/>listeners: port 443, certificate"]
  r1["HTTPRoute shop<br/>namespace shop"] -->|parentRefs| gw
  r2["HTTPRoute docs<br/>namespace docs"] -->|parentRefs| gw
  r1 --> s1["Service web"]
  r2 --> s2["Service docs"]
```

New features arrive in the Gateway API. Ingress is stable but frozen: it still works and will not be removed soon.

A Gateway and a route look like this:

```yaml
apiVersion: gateway.networking.k8s.io/v1
kind: Gateway
metadata:
  name: front
  namespace: infra
spec:
  gatewayClassName: example
  listeners:
  - name: http
    port: 80
    protocol: HTTP
    allowedRoutes:
      namespaces: {from: All}
---
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata:
  name: shop
  namespace: shop
spec:
  parentRefs:
  - {name: front, namespace: infra}
  hostnames: [shop.example.com]
  rules:
  - matches:
    - path: {type: PathPrefix, value: /api}
    backendRefs:
    - {name: api, port: 80}
```

`allowedRoutes` is the Gateway owner's lock: it decides which namespaces may attach routes.

### Traffic splitting

`backendRefs` accepts weights. That gives you a **canary release** (send a small share to the new version first, see [[release-strategies]]) without extra tools:

```yaml
    backendRefs:
    - {name: web-v1, port: 80, weight: 90}
    - {name: web-v2, port: 80, weight: 10}
```

### ReferenceGrant

A route may not point at a Service in **another** namespace just by naming it. The owner of the target namespace must allow it with a `ReferenceGrant` there:

```yaml
apiVersion: gateway.networking.k8s.io/v1
kind: ReferenceGrant
metadata:
  name: allow-shop-routes
  namespace: billing        # where the Service is
spec:
  from:
  - {group: gateway.networking.k8s.io, kind: HTTPRoute, namespace: shop}
  to:
  - {group: "", kind: Service}
```

Older clusters use `apiVersion: gateway.networking.k8s.io/v1beta1` for this object. Without the grant, one team could send its users into another team's service.

### The Gateway API is an add-on

Its object types are **CustomResourceDefinitions** (new types added to the API, see [[operators-crds]]) that you install. See what this cluster has:

```sh run
kubectl api-resources --api-group=gateway.networking.k8s.io
```

The list is empty: the browser cluster does not have them.

## Try it on your machine

These steps need Docker Desktop, `kind` and Helm (see [[helm]]). `traefik/whoami` is a tiny web server that prints which pod answered.

```sh local
kind create cluster --name front
kubectl create deployment web --image=traefik/whoami
kubectl expose deployment web --port=80
helm repo add traefik https://traefik.github.io/charts
helm install traefik traefik/traefik -n traefik --create-namespace --wait
kubectl create ingress shop --class=traefik --rule="shop.example.com/*=web:80"
kubectl -n traefik port-forward svc/traefik 8000:80
```

In a second terminal. `-H` sets the host name, so you need no real DNS:

```sh local
curl -i -H "Host: shop.example.com" http://localhost:8000/    # 200 from a web pod
curl -i -H "Host: other.example.com" http://localhost:8000/   # 404: no rule for this host
kubectl scale deployment web --replicas=0
curl -i -H "Host: shop.example.com" http://localhost:8000/    # an error: no pods behind the Service
```

And the Gateway API, with Envoy Gateway as the implementation:

```sh local
kind create cluster --name gw
helm install eg oci://docker.io/envoyproxy/gateway-helm -n envoy-gateway-system --create-namespace --wait
kubectl create deployment web --image=traefik/whoami
kubectl expose deployment web --port=80
```

```yaml file=gateway.yaml local
apiVersion: gateway.networking.k8s.io/v1
kind: GatewayClass
metadata:
  name: eg
spec:
  controllerName: gateway.envoyproxy.io/gatewayclass-controller
---
apiVersion: gateway.networking.k8s.io/v1
kind: Gateway
metadata:
  name: front
spec:
  gatewayClassName: eg
  listeners:
  - {name: http, port: 80, protocol: HTTP}
---
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata:
  name: shop
spec:
  parentRefs:
  - {name: front}
  hostnames: [shop.example.com]
  rules:
  - backendRefs:
    - {name: web, port: 80}
```

```sh local
kubectl apply -f gateway.yaml
kubectl get gateway front
kubectl get httproute shop -o yaml        # look at status.parents[].conditions
SVC=$(kubectl -n envoy-gateway-system get svc -l gateway.envoyproxy.io/owning-gateway-name=front -o name)
kubectl -n envoy-gateway-system port-forward $SVC 8000:80
# second terminal:
curl -i -H "Host: shop.example.com" http://localhost:8000/
# afterwards
kind delete cluster --name front
kind delete cluster --name gw
```

A route reports its own health in `status`: `Accepted` (the Gateway took it) and `ResolvedRefs` (the backends exist and are allowed). A Gateway may stay without an address on `kind`, because there is no load balancer. The port-forward still works.

## Which hop failed?

An error page is a message from one of the hops. Find out which one spoke.

```mermaid
flowchart TD
  a["Name does not resolve"] --> a2["DNS record"]
  b["Cannot connect or timeout"] --> b2["Load balancer, firewall,<br/>proxy not running"]
  c["404"] --> c2["Proxy: no rule for this host or path"]
  d["502, 503, 504"] --> d2["Proxy found a rule,<br/>the backend failed"]
```

| Code | Usually means | Check |
|---|---|---|
| 404 | no rule matches the host or path (or your application itself has no such page) | host spelling, `pathType`, `ingressClassName`, the route's `status` |
| 502 bad gateway | the pod refused the connection or sent nonsense: wrong port, crash mid-request, HTTP sent to an HTTPS port | `kubectl logs`, `targetPort` |
| 503 service unavailable | no ready endpoint behind the Service | `kubectl get endpointslices`, readiness |
| 504 gateway timeout | the pod was reached, or was being reached, but no answer came in time | slow application, slow database, a NetworkPolicy dropping packets |

Exact codes differ a little between proxies. Two habits help. Look at the proxy's access log: it records which backend it chose and how long it waited. And call each hop on its own, from the inside out: the pod IP, then the Service, then the proxy, then the public name.

## Review

```task id=ing-review-services
title: A Service on another port
skill: services
kind: review
text: |
  Create a Deployment named `billing` with 2 replicas (image `bootcamp/app:v1`). Other pods must reach it at `http://billing:8000`.
test: |
  [ "$(kubectl get svc billing -o jsonpath='{.spec.ports[0].port}')" = "8000" ] && [ "$(kubectl get endpointslices -l kubernetes.io/service-name=billing -o jsonpath='{.items[0].ports[0].port}')" = "8080" ] && [ "$(kubectl get endpointslices -l kubernetes.io/service-name=billing -o jsonpath='{.items[0].endpoints[*].addresses[0]}' | wc -w)" -eq 2 ]
hint: |
  `port` is what clients use. `targetPort` is what the application listens on.
solution: |
  kubectl create deployment billing --image=bootcamp/app:v1 --replicas=2
  kubectl expose deployment billing --port=8000 --target-port=8080
  kubectl rollout status deploy/billing --timeout=90s
```

## What to remember

- Ingress and Gateway API route HTTP by host and path, in front of Services.
- The objects are only rules. A controller must be installed to carry them out.
- The Gateway API splits the work into GatewayClass, Gateway and HTTPRoute, and adds splitting and cross-namespace permission.
- Nothing checks a backend name when you create an Ingress. Read `describe` or the route's `status`.
- 404: no rule. 502: the backend broke the connection. 503: no ready backend. 504: no answer in time.
- Debug from the pod outwards, one hop at a time.

## Go deeper

- [Ingress](https://kubernetes.io/docs/concepts/services-networking/ingress/): the Kubernetes documentation. The reference for host wildcards, default backends and the default IngressClass.
- [HTTP routing](https://gateway-api.sigs.k8s.io/guides/user-guides/http-routing/): the Gateway API project. A worked example of matching on host, header and path.
- [Migrating from Ingress](https://gateway-api.sigs.k8s.io/guides/getting-started/migrating-from-ingress/): the Gateway API project. Maps each Ingress feature to its Gateway API counterpart. Read it if you have existing Ingress objects.
- [ingress2gateway](https://github.com/kubernetes-sigs/ingress2gateway): a Kubernetes SIG tool that converts Ingress resources, including some controller annotations, into Gateway API objects. Review what it produces before you apply it.
- [Envoy Gateway quickstart](https://gateway.envoyproxy.io/docs/tasks/quickstart/): the Envoy Gateway project, the implementation used in this chapter. Start here, then follow its task pages for TLS, timeouts and rate limits.
- [Ingress NGINX retirement: what you need to know](https://kubernetes.io/blog/2025/11/11/ingress-nginx-retirement/): the Kubernetes blog. The official announcement behind the warning above, with the reasons and the advice for people who still run it.
- [A visual guide on troubleshooting Kubernetes deployments](https://learnkube.com/troubleshooting-deployments): LearnKube. Checks the chain pod, Service, Ingress in order, with the port names that must match at each step.
