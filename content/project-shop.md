---
summary: Build the whole shop system in an empty cluster, step by step, and explain every design choice you make.
time: 90 min
skills: deployments
---

Each chapter so far taught one part of Kubernetes. Real work is putting the parts together, in the right order, with a reason for each choice. In this project you start with an empty cluster and end with `shop` running: a public entry point, an API, a background job, a cache that keeps its data, a closed network and a way to release new versions safely.

## What you are building

Four parts make up `shop`. `edge` is the entry point that the outside world calls. `api` does the work and counts visits. `cache` is Valkey, an open store that speaks the Redis protocol. `worker` runs a short task on a schedule. Look at which arrows exist: everything that has no arrow must be impossible by the end.

```mermaid
flowchart LR
  client[client pod] -->|"port 80"| edge["edge: 2 pods"]
  edge -->|"port 80"| api["api: 2 pods"]
  api -->|"port 6379"| cache[("cache-0 + volume")]
  cron[CronJob worker] -->|starts| job[job pod]
```

| Part | Object | Image | Why that object |
|---|---|---|---|
| edge | Deployment + Service | `bootcamp/app:v1` | Keeps no data, so any copy is as good as another |
| api | Deployment + Service | `bootcamp/app:v1` | Also keeps no data: the state lives in the cache |
| cache | StatefulSet + headless Service | `valkey/valkey:9` | Has data, so it needs a stable name and its own volume |
| worker | CronJob | `bootcamp/app:v1` | Work that starts, finishes and ends |

### The decisions, before any YAML

Write down what you decide and what you turned down. When something breaks a year later, the reason matters more than the YAML.

| Decision | Why | Alternative, and when to pick it |
|---|---|---|
| One namespace, `shop`, with a quota | One team owns it, and a mistake cannot eat the whole cluster | A namespace per part, when different teams own the parts |
| Settings in a ConfigMap, the password in a Secret | Change settings without a new image; limit who reads the password | An external secret store ([[secrets-supply-chain]]) |
| `edge` in front of `api` | Only one thing is exposed, and the API can change behind it | Expose the API directly through [[ingress-gateway\|an Ingress]] |
| Cache with a volume and a password | A restart must not reset the counter; a network mistake must not expose the data | A managed cache outside the cluster, which is often the better choice |
| Default deny network | A stolen pod can reach only what that part needs | No policies: simpler, and everything can reach everything |
| Two copies of `edge` and `api`, spread over nodes | One node can go away | One copy, for a tool nobody misses |

The order of building matters too. Each step needs only what is above it, so you can test each one before going on.

```mermaid
flowchart TD
  a["1. namespace, quota, defaults"] --> b["2. ConfigMap and Secret"]
  b --> c["3. cache with its volume"]
  c --> d["4. api"]
  d --> e["5. edge and the worker"]
  e --> f["6. close the network"]
  f --> g["7. availability, identity, releases"]
```

```setup
title: Start with an empty cluster
text: This deletes everything in the browser cluster.
reset: true
```

Open the **Visualize** tab in the lab panel as you go. It shows what each command created and which component did it. When something does not work, look there first.

## The fence: namespace, quota and defaults

A **namespace** is a named section of the cluster. A **ResourceQuota** caps what the whole namespace may use. A **LimitRange** fills in requests and limits for any container that forgot them (see [[resources]]). You need both together: once a quota limits memory, a pod without memory settings is rejected.

```yaml file=fence.yaml apply
apiVersion: v1
kind: Namespace
metadata:
  name: shop
---
apiVersion: v1
kind: ResourceQuota
metadata:
  name: shop
  namespace: shop
spec:
  hard:
    pods: "12"
    requests.cpu: "2"
    requests.memory: 1Gi
    limits.memory: 1536Mi
---
apiVersion: v1
kind: LimitRange
metadata:
  name: defaults
  namespace: shop
spec:
  limits:
  - type: Container
    defaultRequest:
      cpu: 50m
      memory: 32Mi
    default:
      memory: 64Mi
```

Make `shop` the namespace of your terminal, so that you do not have to type `-n shop` each time.

```sh run
kubectl config set-context --current --namespace=shop
kubectl describe quota shop
```

## Settings and the password

A **ConfigMap** holds plain settings. A **Secret** holds sensitive values. A Secret is only base64-encoded, not encrypted by itself, so who may read it is what protects it ([[config]]).

```sh run
kubectl create configmap shop-config --from-literal=REDIS_ADDR=cache:6379 --from-literal=MESSAGE="welcome to shop"
kubectl create secret generic cache-auth --from-literal=password=practice-only-password
```

> [!WARNING]
> A password typed on a command line stays in your shell history. That is acceptable for a practice value and never for a real one.

## The cache

The cache has data, so it gets a **StatefulSet**: pods with fixed names (`cache-0`) and one PersistentVolumeClaim each, which follows the pod when it is replaced ([[storage]]). Its Service is **headless** (`clusterIP: None`): DNS answers with the pod's own address instead of a single virtual one.

Three lines in this file carry the design. `--requirepass` makes the server refuse anyone without the password. `--appendonly yes` writes every change to a file, so a restart loses nothing. The volume mounted at `/data` is where that file lives.

```yaml file=cache.yaml apply
apiVersion: v1
kind: Service
metadata:
  name: cache
  namespace: shop
spec:
  clusterIP: None
  selector:
    app: cache
  ports:
  - port: 6379
---
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: cache
  namespace: shop
spec:
  serviceName: cache
  replicas: 1
  selector:
    matchLabels:
      app: cache
  template:
    metadata:
      labels:
        app: cache
    spec:
      containers:
      - name: valkey
        image: valkey/valkey:9
        args: ["valkey-server", "--requirepass", "$(REDIS_PASSWORD)", "--appendonly", "yes"]
        env:
        - name: REDIS_PASSWORD
          valueFrom:
            secretKeyRef:
              name: cache-auth
              key: password
        ports:
        - containerPort: 6379
        readinessProbe:
          exec:
            command: ["sh", "-c", "valkey-cli -a \"$REDIS_PASSWORD\" --no-auth-warning ping | grep -q PONG"]
          periodSeconds: 3
        resources:
          requests:
            cpu: 50m
            memory: 64Mi
          limits:
            memory: 96Mi
        volumeMounts:
        - name: data
          mountPath: /data
  volumeClaimTemplates:
  - metadata:
      name: data
    spec:
      accessModes: ["ReadWriteOnce"]
      resources:
        requests:
          storage: 100Mi
```

```sh run
kubectl rollout status sts/cache --timeout=120s
kubectl get pods,pvc
```

```predict
You run `valkey-cli ping` inside `cache-0` without giving a password. What does the server answer?
---
`NOAUTH Authentication required.` The server is running and reachable, and it refuses to do anything until you prove you know the password.
```

```sh run
kubectl exec cache-0 -- valkey-cli ping
```

```task id=shop-cache-data
skill: storage
title: Prove that the cache keeps its data
text: |
  In the cache, set the key `owner` to the value `shop-team`. Then delete the pod `cache-0`, wait for the new one, and read the key again. You need the password for both commands: `valkey-cli -a <password> ...`.
test: |
  [ "$(kubectl -n shop exec cache-0 -- valkey-cli -a practice-only-password --no-auth-warning get owner)" = "shop-team" ] && [ "$(kubectl -n shop get pvc data-cache-0 -o jsonpath='{.status.phase}')" = "Bound" ] && kubectl -n shop exec cache-0 -- valkey-cli ping | grep -q NOAUTH
hint: |
  `kubectl exec cache-0 -- valkey-cli -a practice-only-password set owner shop-team`
solution: |
  kubectl -n shop exec cache-0 -- valkey-cli -a practice-only-password --no-auth-warning set owner shop-team
  kubectl -n shop delete pod cache-0
  kubectl -n shop rollout status sts/cache --timeout=120s
  kubectl -n shop wait --for=condition=Ready pod/cache-0 --timeout=90s
  kubectl -n shop exec cache-0 -- valkey-cli -a practice-only-password --no-auth-warning get owner
```

## The API

The API is a **Deployment**, which keeps a number of identical pods running and replaces them in a controlled way when you change them ([[deployments]]). Read the parts of this file that are decisions:

- **Readiness** (`/readyz`) says "send me traffic". **Liveness** (`/healthz`) says "restart me if this fails" ([[probes-and-lifecycle]]). Neither checks the cache. If readiness did, one cache problem would remove every API pod at once, and a liveness check would restart them all for a fault they cannot fix.
- **Requests** are what the scheduler reserves. The **memory limit** is where the container is killed. There is no CPU limit, because it would slow the app even when the node is idle.
- The settings arrive as environment variables from the ConfigMap and the Secret.

```yaml file=api.yaml apply
apiVersion: apps/v1
kind: Deployment
metadata:
  name: api
  namespace: shop
spec:
  replicas: 2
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
        ports:
        - containerPort: 8080
        env:
        - name: REDIS_ADDR
          valueFrom:
            configMapKeyRef:
              name: shop-config
              key: REDIS_ADDR
        - name: MESSAGE
          valueFrom:
            configMapKeyRef:
              name: shop-config
              key: MESSAGE
        - name: REDIS_PASSWORD
          valueFrom:
            secretKeyRef:
              name: cache-auth
              key: password
        readinessProbe:
          httpGet:
            path: /readyz
            port: 8080
          periodSeconds: 3
        livenessProbe:
          httpGet:
            path: /healthz
            port: 8080
          periodSeconds: 10
        resources:
          requests:
            cpu: 50m
            memory: 32Mi
          limits:
            memory: 48Mi
---
apiVersion: v1
kind: Service
metadata:
  name: api
  namespace: shop
spec:
  selector:
    app: api
  ports:
  - port: 80
    targetPort: 8080
```

The **Service** gives the API one stable name, `api`, and one address, however often its pods are replaced ([[services]]). Port 80 is what callers use; `targetPort` 8080 is where the program listens.

```sh run
kubectl rollout status deploy/api --timeout=90s
kubectl get endpointslices -l kubernetes.io/service-name=api
```

The EndpointSlice lists the addresses of the pods behind the Service. Two addresses means two ready pods. An empty list means the selector matches nothing or no pod is ready.

## The edge and the worker

`edge` is the same program with a different job: it has `BACKEND_URL=http://api/`, and its path `/call` fetches that URL and shows the answer. It lives in a folder called `base`, because later you will make two variants of it from these files.

```yaml file=base/edge.yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: edge
spec:
  replicas: 2
  selector:
    matchLabels:
      app: edge
  template:
    metadata:
      labels:
        app: edge
    spec:
      containers:
      - name: edge
        image: bootcamp/app:v1
        ports:
        - containerPort: 8080
        env:
        - name: BACKEND_URL
          value: http://api/
        readinessProbe:
          httpGet:
            path: /readyz
            port: 8080
          periodSeconds: 3
        livenessProbe:
          httpGet:
            path: /healthz
            port: 8080
          periodSeconds: 10
        resources:
          requests:
            cpu: 50m
            memory: 32Mi
          limits:
            memory: 48Mi
---
apiVersion: v1
kind: Service
metadata:
  name: edge
spec:
  selector:
    app: edge
  ports:
  - port: 80
    targetPort: 8080
```

The worker is a **CronJob**: an object that creates a Job on a schedule, and the Job runs a pod until it succeeds ([[jobs-daemonsets]]). The settings `concurrencyPolicy: Forbid` and the history limits stop slow or old runs from piling up against your quota.

```yaml file=worker.yaml apply
apiVersion: batch/v1
kind: CronJob
metadata:
  name: worker
  namespace: shop
spec:
  schedule: "*/10 * * * *"
  concurrencyPolicy: Forbid
  successfulJobsHistoryLimit: 1
  failedJobsHistoryLimit: 1
  jobTemplate:
    spec:
      backoffLimit: 2
      template:
        spec:
          restartPolicy: Never
          containers:
          - name: worker
            image: bootcamp/app:v1
            args: ["job"]
            env:
            - name: SECONDS
              value: "3"
```

The worker file sets no resources on purpose: the LimitRange fills them in. Apply the edge, and run the worker once now instead of waiting for the schedule.

```sh run
kubectl apply -f base/edge.yaml
kubectl rollout status deploy/edge --timeout=90s
kubectl create job --from=cronjob/worker worker-now
kubectl wait --for=condition=Complete job/worker-now --timeout=90s
kubectl logs job/worker-now
```

## Prove the path

Test from where a caller would be: a pod. The terminal is not a pod, and it cannot resolve cluster names. Create a long-running client with the label `app=client`, which the network rules will use later.

```sh run
kubectl run client --image=busybox:1.37 --labels=app=client -- sleep 3600
kubectl wait --for=condition=Ready pod/client --timeout=90s
```

```predict
The client asks `edge` for `/call`. Which parts of the system does that request cross, and which names must DNS resolve?
---
client, then `edge`, then `api`. The client resolves `edge`, and the edge resolves `api`. The cache is not involved until you ask for `/visits`.
```

```sh run
kubectl exec client -- wget -qO- http://edge/call
kubectl exec client -- wget -qO- "http://edge/call?url=http://api/visits"
kubectl exec client -- wget -qO- "http://edge/call?url=http://api/visits"
```

```output
edge-7d9c8b7f6-x2k4p called http://api/ and got 200 OK:
Hello from api-5f7d994f5f-w22rl | version v1 | color blue
message: welcome to shop
```

The names end in random characters, so yours differ. The second and third command show a visit number that goes up, whichever API pod answers. That is the point of keeping state in the cache: the API pods share it.

```task id=shop-path
title: Count at least three visits through the whole path
text: |
  Send requests from the `client` pod to `edge`, and through it to the API's `/visits`, until the counter in the cache is at least 3. Both Deployments must have two ready pods.
test: |
  n=$(kubectl -n shop exec cache-0 -- valkey-cli -a practice-only-password --no-auth-warning get visits) && [ "$n" -ge 3 ] && [ "$(kubectl -n shop get deploy api -o jsonpath='{.status.readyReplicas}')" = "2" ] && [ "$(kubectl -n shop get deploy edge -o jsonpath='{.status.readyReplicas}')" = "2" ]
hint: |
  The address is `http://edge/call?url=http://api/visits`. Put it in quotes.
solution: |
  kubectl -n shop exec client -- sh -c 'for i in 1 2 3; do wget -qO- "http://edge/call?url=http://api/visits"; done'
```

## Close the network

Right now every pod can reach every pod, including the cache. A **NetworkPolicy** is a rule about which pods may talk to which ([[network-policy]]). Three facts drive the design:

- A pod that no policy selects accepts and sends everything.
- Once a policy selects a pod for a direction, only what some policy allows gets through. Policies add up; none of them denies.
- A connection needs both sides: the sender's **egress** (outgoing) rule and the receiver's **ingress** (incoming) rule.

So you start with a rule that selects every pod and allows nothing, then add the paths back one at a time. The first path to add is DNS, or no name resolves.

```yaml file=deny.yaml apply
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: default-deny
  namespace: shop
spec:
  podSelector: {}
  policyTypes: ["Ingress", "Egress"]
---
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: allow-dns
  namespace: shop
spec:
  podSelector: {}
  policyTypes: ["Egress"]
  egress:
  - to:
    - namespaceSelector:
        matchLabels:
          kubernetes.io/metadata.name: kube-system
      podSelector:
        matchLabels:
          k8s-app: kube-dns
    ports:
    - protocol: UDP
      port: 53
    - protocol: TCP
      port: 53
```

```sh run fails
kubectl exec client -- wget -qO- -T 3 http://edge/call
```

```output
wget: download timed out
```

The name resolved, then the connection was silently dropped. A timeout is the usual sign of a policy. Now open the first hop, from the client to the edge. Note the port: policies see the **pod's** port, 8080, not the Service's port 80.

```yaml file=allow-edge.yaml apply
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: client
  namespace: shop
spec:
  podSelector:
    matchLabels:
      app: client
  policyTypes: ["Egress"]
  egress:
  - to:
    - podSelector:
        matchLabels:
          app: edge
    ports:
    - port: 8080
---
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: edge
  namespace: shop
spec:
  podSelector:
    matchLabels:
      app: edge
  policyTypes: ["Ingress", "Egress"]
  ingress:
  - from:
    - podSelector:
        matchLabels:
          app: client
    ports:
    - port: 8080
  egress:
  - to:
    - podSelector:
        matchLabels:
          app: api
    ports:
    - port: 8080
```

The edge called the API a moment ago and may still hold that connection open. A policy is checked when a connection is made, so restart the edge to make it start fresh, then try again.

```sh run
kubectl rollout restart deploy/edge
kubectl rollout status deploy/edge --timeout=90s
```

```sh run fails
kubectl exec client -- wget -qO- -T 5 http://edge/call
```

The edge now answers, with an error: it cannot reach the API. That is progress. The failure moved one hop to the right, which is how you work through any closed network.

```task id=shop-netpol
skill: netpol
title: Open the rest of the path, and nothing else
text: |
  Write the policies for the other two parts: `api` accepts from `edge` on 8080 and may call `cache` on 6379; `cache` accepts from `api` on 6379. When you are done, the client can count a visit through the edge, and cannot call the API or the cache directly.
test: |
  kubectl -n shop exec client -- wget -qO- -T 5 "http://edge/call?url=http://api/visits" | grep -q "visit number" && ! kubectl -n shop exec client -- wget -qO- -T 3 http://api/ && kubectl -n shop get netpol -o jsonpath='{range .items[*]}{.spec.podSelector}{" "}{.spec.policyTypes}{"\n"}{end}' | grep '^{} ' | grep Ingress | grep -q Egress
hint: |
  Copy the shape of the `edge` policy. `api` needs both `ingress` and `egress`. `cache` needs only `ingress`. DNS is already allowed for every pod.
solution: |
  printf 'apiVersion: networking.k8s.io/v1\nkind: NetworkPolicy\nmetadata: {name: api, namespace: shop}\nspec:\n  podSelector: {matchLabels: {app: api}}\n  policyTypes: [Ingress, Egress]\n  ingress:\n  - from: [{podSelector: {matchLabels: {app: edge}}}]\n    ports: [{port: 8080}]\n  egress:\n  - to: [{podSelector: {matchLabels: {app: cache}}}]\n    ports: [{port: 6379}]\n---\napiVersion: networking.k8s.io/v1\nkind: NetworkPolicy\nmetadata: {name: cache, namespace: shop}\nspec:\n  podSelector: {matchLabels: {app: cache}}\n  policyTypes: [Ingress]\n  ingress:\n  - from: [{podSelector: {matchLabels: {app: api}}}]\n    ports: [{port: 6379}]\n' > allow-rest.yaml
  kubectl apply -f allow-rest.yaml
```

## Survive a node, and get an identity

Two copies help only if they are on different nodes. A **topology spread constraint** tells the scheduler to keep the numbers per node even. A **PodDisruptionBudget** (PDB) limits how many pods a planned action, such as draining a node for an upgrade, may remove at once ([[scheduling]]). It does not protect against a crash.

```yaml file=spread-api.yaml
spec:
  template:
    spec:
      topologySpreadConstraints:
      - maxSkew: 1
        topologyKey: kubernetes.io/hostname
        whenUnsatisfiable: DoNotSchedule
        labelSelector:
          matchLabels:
            app: api
        matchLabelKeys: ["pod-template-hash"]
```

```yaml file=spread-edge.yaml
spec:
  template:
    spec:
      topologySpreadConstraints:
      - maxSkew: 1
        topologyKey: kubernetes.io/hostname
        whenUnsatisfiable: DoNotSchedule
        labelSelector:
          matchLabels:
            app: edge
        matchLabelKeys: ["pod-template-hash"]
```

`maxSkew: 1` means one node may hold at most one pod more than the other. `pod-template-hash` is a label that differs for each version of a Deployment, so the rule counts the new version on its own during a rollout.

```task id=shop-availability
skill: scheduling
title: Spread the pods and protect them from a drain
text: |
  Add the two spread constraints to the Deployments `api` and `edge` with `kubectl patch ... --patch-file`. Then create a PodDisruptionBudget for each, named `api` and `edge`, that keeps at least one pod available.
test: |
  for d in api edge; do [ "$(kubectl -n shop get pdb $d -o jsonpath='{.spec.minAvailable}')" = "1" ] && [ "$(kubectl -n shop get deploy $d -o jsonpath='{.spec.template.spec.topologySpreadConstraints[0].topologyKey}')" = "kubernetes.io/hostname" ] && [ "$(kubectl -n shop get deploy $d -o jsonpath='{.status.updatedReplicas}')" = "2" ] && [ "$(kubectl -n shop get deploy $d -o jsonpath='{.status.readyReplicas}')" = "2" ] && [ "$(kubectl -n shop get pods -l app=$d -o jsonpath='{range .items[*]}{.spec.nodeName}{"\n"}{end}' | sort -u | wc -l)" -eq 2 ] || exit 1; done
hint: |
  `kubectl patch deploy api --patch-file spread-api.yaml`, and `kubectl create pdb --help` shows `--selector` and `--min-available`.
solution: |
  kubectl -n shop patch deploy api --patch-file spread-api.yaml
  kubectl -n shop patch deploy edge --patch-file spread-edge.yaml
  kubectl -n shop create pdb api --selector=app=api --min-available=1
  kubectl -n shop create pdb edge --selector=app=edge --min-available=1
  kubectl -n shop rollout status deploy/api --timeout=90s
  kubectl -n shop rollout status deploy/edge --timeout=90s
```

A **ServiceAccount** is the identity of a pod. By default every pod runs as `default` and gets a token for the API server. Give each part its own identity, so that permissions can differ and logs name the right caller ([[rbac]]).

Our demo API never calls Kubernetes. In that case the best choice is no permission at all, with `automountServiceAccountToken: false` so that no token is even mounted. To practise the other case, suppose the API will read its settings from the ConfigMap `shop-config` while running. Then it needs `get` on that one object: not on all ConfigMaps, and not on Secrets.

```task id=shop-rbac
skill: rbac
title: Give the API its own identity with one permission
text: |
  Create the ServiceAccount `api`, and a Role and RoleBinding (both named `api-config`) that allow `get` on the ConfigMap `shop-config` only. Make the Deployment `api` use the ServiceAccount. Then check with `--as=system:serviceaccount:shop:api` that it can read the ConfigMap and cannot read the Secret.
test: |
  [ "$(kubectl -n shop get deploy api -o jsonpath='{.spec.template.spec.serviceAccountName}')" = "api" ] && kubectl -n shop get configmap shop-config --as=system:serviceaccount:shop:api && ! kubectl -n shop get secret cache-auth --as=system:serviceaccount:shop:api && ! kubectl -n shop get configmap kube-root-ca.crt --as=system:serviceaccount:shop:api && [ "$(kubectl -n shop get deploy api -o jsonpath='{.status.updatedReplicas}')" = "2" ] && [ "$(kubectl -n shop get deploy api -o jsonpath='{.status.readyReplicas}')" = "2" ]
hint: |
  `kubectl create role` has `--resource-name`. `kubectl set serviceaccount deploy/api api` changes the Deployment.
solution: |
  kubectl -n shop create serviceaccount api
  kubectl -n shop create role api-config --verb=get --resource=configmaps --resource-name=shop-config
  kubectl -n shop create rolebinding api-config --role=api-config --serviceaccount=shop:api
  kubectl -n shop set serviceaccount deploy/api api
  kubectl -n shop rollout status deploy/api --timeout=90s
```

## One base, two environments

**Kustomize** builds variants of the same YAML without templates ([[kustomize]]). The `base` folder holds what is common. An **overlay** folder states only what differs.

```mermaid
flowchart TD
  base["base: edge Deployment and Service"] --> dev["overlays/dev: 1 copy, image v2, namespace shop-dev"]
  base --> prod["overlays/prod: 2 copies, namespace shop"]
```

```yaml file=base/kustomization.yaml
resources:
- edge.yaml
```

```yaml file=overlays/dev/kustomization.yaml
resources:
- ../../base
namespace: shop-dev
replicas:
- name: edge
  count: 1
images:
- name: bootcamp/app
  newTag: v2
patches:
- target:
    kind: Deployment
    name: edge
  patch: |-
    - op: add
      path: /spec/template/spec/containers/0/env/-
      value: {name: MESSAGE, value: dev}
```

Render before you apply. `kubectl kustomize` prints the final YAML and changes nothing.

```sh run
kubectl kustomize overlays/dev
```

```task id=shop-overlays
skill: kustomize
title: Deploy dev, then write the prod overlay
text: |
  Create the namespace `shop-dev` and apply the dev overlay to it. Then write `overlays/prod/kustomization.yaml`: namespace `shop`, two copies of `edge`, image tag `v1`, and `MESSAGE` set to `prod`. Apply it with `kubectl apply -k overlays/prod`.
test: |
  [ "$(kubectl -n shop-dev get deploy edge -o jsonpath='{.status.readyReplicas}/{.spec.replicas}/{.spec.template.spec.containers[0].image}')" = "1/1/bootcamp/app:v2" ] && [ "$(kubectl -n shop get deploy edge -o jsonpath='{.status.readyReplicas}/{.status.updatedReplicas}/{.spec.template.spec.containers[0].image}')" = "2/2/bootcamp/app:v1" ] && kubectl -n shop exec client -- wget -qO- -T 3 http://edge/ | grep -q "message: prod"
hint: |
  Start from a copy of the dev file. `vi overlays/prod/kustomization.yaml` opens an editor; make the folder first with `mkdir -p overlays/prod`.
solution: |
  kubectl create namespace shop-dev
  kubectl apply -k overlays/dev
  mkdir -p overlays/prod
  printf 'resources:\n- ../../base\nnamespace: shop\nreplicas:\n- name: edge\n  count: 2\nimages:\n- name: bootcamp/app\n  newTag: v1\npatches:\n- target:\n    kind: Deployment\n    name: edge\n  patch: |-\n    - op: add\n      path: /spec/template/spec/containers/0/env/-\n      value: {name: MESSAGE, value: prod}\n' > overlays/prod/kustomization.yaml
  kubectl apply -k overlays/prod
  kubectl -n shop-dev rollout status deploy/edge --timeout=90s
  kubectl -n shop rollout status deploy/edge --timeout=90s
```

The spread constraint you patched into `shop`'s edge stays, because `apply` only manages the fields that your files mention. That also means your files no longer tell the whole truth. In a real project you would move the constraint into the base.

## Release, roll back, and a bad release

A change to the pod template starts a **rolling update**: the Deployment creates a new ReplicaSet and moves pods to it a few at a time. The old ReplicaSet is kept at zero pods, so that you can return to it.

Release version v2 of the API, and record why.

```sh run
kubectl set image deploy/api api=bootcamp/app:v2
kubectl annotate deploy api kubernetes.io/change-cause="release v2" --overwrite
kubectl rollout status deploy/api --timeout=90s
kubectl exec client -- wget -qO- http://edge/call
```

The answer now says `version v2`. Suppose v2 has a problem. Return to the previous version.

```sh run
kubectl rollout undo deploy/api
kubectl rollout status deploy/api --timeout=90s
kubectl rollout history deploy/api
kubectl get rs -l app=api
```

`kubectl` warns that you manage this Deployment with `apply`. A rollback changes the cluster and not your files, so correct the files too, or the next `apply` brings the bad version back.

Look at the last command: one ReplicaSet has the pods, the others are at 0. In the **Visualize** tab you can follow Deployment to ReplicaSet to pods.

### Break it: a version that cannot start

```predict
The image `bootcamp/app:v3` crashes as soon as it starts. You release it. What do callers see?
---
Nothing changes for them. The new pod never becomes ready, so the Deployment does not remove the old pods. The rollout stops half-way and waits.
```

```sh run fails
kubectl set image deploy/api api=bootcamp/app:v3
kubectl rollout status deploy/api --timeout=25s
```

```sh run
kubectl get pods -l app=api
kubectl logs -l app=api --tail=3
kubectl exec client -- wget -qO- http://edge/call
```

You should see old pods `Running` and at least one new pod in `Error` or `CrashLoopBackOff`, while the call still succeeds. Three things made this safe: a readiness probe, a rolling update that waits for readiness, and an old ReplicaSet that was still there.

```mermaid
flowchart LR
  dep[Deployment api] --> old["ReplicaSet v1: 2 ready pods"]
  dep --> new["ReplicaSet v3: pods crash"]
  svc[Service api] -->|"ready pods only"| old
```

```task id=shop-release
title: Leave the API healthy after the bad release
text: |
  Put the API back on version v1 with two ready pods. The history must show that you tried both v2 and v3.
test: |
  [ "$(kubectl -n shop get deploy api -o jsonpath='{.spec.template.spec.containers[0].image}/{.status.updatedReplicas}/{.status.readyReplicas}/{.status.replicas}')" = "bootcamp/app:v1/2/2/2" ] && kubectl -n shop get rs -l app=api -o jsonpath='{range .items[*]}{.spec.replicas} {.spec.template.spec.containers[0].image}{"\n"}{end}' | grep -q '^0 bootcamp/app:v2' && kubectl -n shop get rs -l app=api -o jsonpath='{range .items[*]}{.spec.replicas} {.spec.template.spec.containers[0].image}{"\n"}{end}' | grep -q '^0 bootcamp/app:v3'
hint: |
  The same command that took you from v2 back to v1 works here.
solution: |
  kubectl -n shop rollout undo deploy/api
  kubectl -n shop rollout status deploy/api --timeout=90s
```

## What production adds

Your `shop` has the structure of a real system. A production version adds what a browser cannot give you.

| Missing piece | What it does | Read |
|---|---|---|
| Ingress or Gateway | One public address with host and path rules, in front of `edge` | [[ingress-gateway]] |
| TLS certificates | Encrypts traffic, renewed automatically | [[tls-certificates]] |
| Autoscaling | Adds `api` pods under load, and nodes when pods do not fit | [[autoscaling]] |
| Metrics, logs, traces and alerts | Tells you something is wrong before a user does | [[observability]] |
| GitOps | The cluster follows a Git repository, so every change is reviewed and recorded | [[gitops]] |
| Secret management | Passwords come from a secret store, not from a command line | [[secrets-supply-chain]] |
| Backups with a tested restore | A volume is not a backup: a deleted key or a lost disk is gone | [[data-services]] |
| Pod security settings | No root, no extra privileges | [[pod-security]] |

> [!LOCAL]
> To build this on your own computer, create a cluster with `kind create cluster --name shop` (Docker Desktop must be running). The same files work there. Node ports, metrics and an Ingress controller then become real things to add.

## Review

These tasks use earlier chapters. There are no instructions on purpose: recall the commands yourself. You record your answers as annotations (notes stored on an object) on the namespace `shop`.

```task id=shop-review-linux
skill: linux
kind: review
title: Which process is PID 1 in the API, and as whom?
text: |
  Look inside a running `api` pod. Record the program path of process 1 as the annotation `shop/api-pid1`, and the numeric user id it runs as as `shop/api-uid`, both on the namespace `shop`.
test: |
  [ "$(kubectl get ns shop -o jsonpath='{.metadata.annotations.shop/api-pid1}')" = "/app" ] && [ "$(kubectl get ns shop -o jsonpath='{.metadata.annotations.shop/api-uid}')" = "65534" ]
hint: |
  Inside the pod, `ps` lists processes, and `id` shows the user.
solution: |
  kubectl -n shop exec deploy/api -- ps
  kubectl -n shop exec deploy/api -- id
  kubectl annotate ns shop shop/api-pid1=/app shop/api-uid=65534
```

```task id=shop-review-containers
skill: containers
kind: review
title: Which exact image is the API running?
text: |
  A tag such as `v1` can be moved to point at another image. The digest cannot. Find the digest of the image that the `api` containers run, and record it (starting with `sha256:`) as the annotation `shop/api-digest` on the namespace `shop`.
test: |
  a=$(kubectl get ns shop -o jsonpath='{.metadata.annotations.shop/api-digest}') && [ -n "$a" ] && [ "$a" = "$(kubectl -n shop get pods -l app=api -o jsonpath='{.items[0].status.containerStatuses[0].imageID}' | cut -d@ -f2)" ]
hint: |
  A pod's status has a field for the image that was really pulled.
solution: |
  d=$(kubectl -n shop get pods -l app=api -o jsonpath='{.items[0].status.containerStatuses[0].imageID}' | cut -d@ -f2)
  kubectl annotate ns shop shop/api-digest=$d
```

```task id=shop-review-architecture
skill: architecture
kind: review
title: Who owns these pods?
text: |
  Find the object that directly owns an `api` pod, and the one that directly owns `cache-0`. Record them as `Kind/name` in the annotations `shop/api-owner` and `shop/cache-owner` on the namespace `shop`. Then prove it: delete one `api` pod and watch which object creates the replacement.
test: |
  [ "$(kubectl get ns shop -o jsonpath='{.metadata.annotations.shop/cache-owner}')" = "StatefulSet/cache" ] && [ "$(kubectl get ns shop -o jsonpath='{.metadata.annotations.shop/api-owner}')" = "$(kubectl -n shop get pods -l app=api -o jsonpath='{.items[0].metadata.ownerReferences[0].kind}/{.items[0].metadata.ownerReferences[0].name}')" ]
hint: |
  Every pod that a controller made has `metadata.ownerReferences`.
solution: |
  o=$(kubectl -n shop get pods -l app=api -o jsonpath='{.items[0].metadata.ownerReferences[0].kind}/{.items[0].metadata.ownerReferences[0].name}')
  kubectl annotate ns shop shop/api-owner=$o shop/cache-owner=StatefulSet/cache
  kubectl -n shop delete pod $(kubectl -n shop get pods -l app=api -o jsonpath='{.items[0].metadata.name}')
  kubectl -n shop get events --sort-by=.lastTimestamp | tail -n 5
```

## What to remember

- Decide first and write the reason: the object, the alternative, and when you would choose it.
- Build in dependency order and test each step from a pod before adding the next.
- State lives in one place with a volume. Everything else must be safe to delete.
- Close the network with a default deny, then open DNS and each hop on both sides.
- Two replicas are only useful when they are spread and protected.
- A readiness probe plus a rolling update turns a broken release into a stalled one.
- A variant of the system should be a short overlay, never a copy.

## Go deeper

- [Kubernetes configuration good practices](https://kubernetes.io/blog/2025/11/25/configuration-good-practices/): the Kubernetes blog. Compare its advice on labels, workloads and Services with your manifests.
- [The Twelve-Factor App](https://12factor.net/): a short classic on how to write applications that are easy to configure, scale and replace. It explains why `shop` is shaped this way.
- [Kubernetes Patterns: examples](https://github.com/k8spatterns/examples): runnable examples from the book by Bilgin Ibryam and Roland Huss. The repository is free; the book is paid.
- [Kubernetes tutorials](https://kubernetes.io/docs/tutorials/): the Kubernetes documentation. Further builds, including stateful applications with replicas.
- [Kubernetes playground](https://killercoda.com/playgrounds/scenario/kubernetes): a Killercoda cluster in the browser, set up with kubeadm, to build `shop` again on a second kind of cluster; needs an account.
- [iximiuz Labs challenges](https://labs.iximiuz.com/challenges): practical Linux, container and Kubernetes tasks with automated checks; needs an account.
