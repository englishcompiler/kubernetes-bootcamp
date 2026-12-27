---
summary: Do the work of eight platform tools by hand with no instructions, then find and repair one fault in each.
time: 3 h
skills: troubleshooting
---

The chapters of the part "Platform tools" showed you each tool from the inside: you were Argo CD, KEDA, Karpenter and the rest. This chapter asks you to do it again without the steps on the page, and then to repair a system in which one of those jobs has gone wrong. Passing a review task shows that you can do a job from memory. Passing a drill shows that you can find out why it is not being done.

Every tool of this part has the same shape. Something states what it wants, a controller reads it and acts, and the result can be checked. A fault is always in one of the arrows.

```mermaid
flowchart LR
  want["What is asked for<br/>object or file"] -->|"is it read?"| ctl["Controller<br/>or you"]
  ctl -->|"is it allowed?"| api["API server"]
  api --> res["Result<br/>pods, Secrets, routes"]
  res -->|"does anyone check?"| want
```

> [!LAB]
> No real platform tool runs in the browser. Where a drill needs a controller, a small script in a pod stands in for it. Objects such as `Certificate` or `ScaledObject` come from stand-in definitions with no schema. The faults are the ones the real tools meet.

## Which task trains what

Do the review round first. If a review task stops you, read its chapter again before you start the drill of the same row.

| Chapter | Review task | Drill |
|---|---|---|
| [[platform-map]] | 1: deliver what was asked for | 1: the certificate that never comes |
| [[argo-cd]] | 2: make the cluster equal to the repository | 2: the shop says it is at lunch |
| [[argo-rollouts]] | 3: release blue-green | 3: the gate that always opens |
| [[karpenter]] | 4: make the node a pool would make | 4: room that cannot be used |
| [[keda]] | 5: be the autoscaler for two workers | 5: five, then one again |
| [[policy-as-code]] | 6: a rule for production | 6: half of the release is missing |
| [[platform-addons]] | 7: get a rotated key into an application | 7: the password that never arrives |
| [[service-mesh]] | 8: put a service behind a sidecar | 8: the job that never ends |

## How to work a drill

Press **Break it**. The cluster is wiped, a small system is built, and one fault is put into it. Some drills need half a minute before the symptom shows. Then follow the path below. It is the method of [[break-fix-drills]] with one question added: who was supposed to do this?

```mermaid
flowchart TD
  s["1. See the symptom yourself"] --> o["2. Find the object that states what is wanted"]
  o --> w["3. Who should act on it? Is that pod running?"]
  w --> e["4. Read status, events and its logs"]
  e --> c["5. Say the cause in one sentence"]
  c --> f["6. Change one thing"]
  f --> v["7. Prove the symptom is gone"]
```

Read before you change: a change made on a guess destroys evidence. These commands answer most questions.

```sh
kubectl get pods,deploy,svc,job -A
kubectl get events -A --sort-by=.lastTimestamp
kubectl get <kind> <name> -o yaml
kubectl logs <pod or deploy/name>
```

The **Visualize** tab shows which pods are behind each Service. Each drill has a hint with three lines: where to look, what to compare, and the cause. Read one line, then try again. Give yourself about ten minutes per drill. A drill that needed the third line is worth repeating in a few days.

## Review round

Eight results to reach, one for each chapter. There are no steps before them. Each button wipes the cluster and prepares its own starting state, so you can do them in any order and on different days.

```setup
title: Review 1: an order nobody took
text: This wipes the cluster and prepares the starting state.
button: Set it up
reset: true
run: |
  cat <<'EOF' | kubectl apply -f -
  apiVersion: apiextensions.k8s.io/v1
  kind: CustomResourceDefinition
  metadata:
    name: dnsendpoints.externaldns.k8s.io
    annotations: {api-approved.kubernetes.io: "unapproved, practice stand-in"}
  spec:
    group: externaldns.k8s.io
    scope: Namespaced
    names: {plural: dnsendpoints, singular: dnsendpoint, kind: DNSEndpoint}
    versions:
    - name: v1alpha1
      served: true
      storage: true
      subresources: {status: {}}
      schema: {openAPIV3Schema: {type: object, x-kubernetes-preserve-unknown-fields: true}}
  EOF
  kubectl wait --for=condition=Established crd/dnsendpoints.externaldns.k8s.io --timeout=60s
  kubectl create namespace dns
  kubectl -n dns create configmap zone --from-literal=www.example.com=192.0.2.10
  cat <<'EOF' | kubectl apply -f -
  apiVersion: externaldns.k8s.io/v1alpha1
  kind: DNSEndpoint
  metadata: {name: shop, namespace: dns}
  spec:
    endpoints:
    - dnsName: shop.example.com
      recordType: A
      targets: ["198.51.100.7"]
  EOF
```

```task id=pd-review-platform
title: Deliver what was asked for
skill: platform
kind: review
text: |
  In the namespace `dns`, an object asks for a DNS record, and no controller is installed to act on it. Do the controller's job. The ConfigMap `zone` plays the DNS server's table: one key for each host name, with the address as its value. Then report on the object with one condition of type `Ready` and status `"True"`.
test: |
  [ "$(kubectl -n dns get configmap zone -o jsonpath='{.data.shop\.example\.com}')" = "198.51.100.7" ] && [ "$(kubectl -n dns get configmap zone -o jsonpath='{.data.www\.example\.com}')" = "192.0.2.10" ] && [ "$(kubectl -n dns get dnsendpoint shop -o jsonpath='{.status.conditions[?(@.type=="Ready")].status}')" = "True" ]
hint: |
  Find the kind with `kubectl get crd`, then read the object with `-o yaml`. Status is written through its own subresource.
solution: |
  kubectl -n dns patch configmap zone --type=merge -p '{"data":{"shop.example.com":"198.51.100.7"}}'
  kubectl -n dns patch dnsendpoint shop --subresource=status --type=merge -p '{"status":{"conditions":[{"type":"Ready","status":"True","reason":"RecordedByHand"}]}}'
```

```setup
title: Review 2: a cluster that wandered off
text: This wipes the cluster and prepares the starting state.
button: Set it up
reset: true
run: |
  mkdir -p /root/billing-repo
  cat > /root/billing-repo/app.yaml <<'EOF'
  apiVersion: apps/v1
  kind: Deployment
  metadata: {name: billing, labels: {app.kubernetes.io/instance: billing}}
  spec:
    replicas: 2
    selector:
      matchLabels: {app: billing}
    template:
      metadata:
        labels: {app: billing}
      spec:
        containers:
        - name: app
          image: bootcamp/app:v1
          envFrom: [{configMapRef: {name: billing-config}}]
          resources: {limits: {memory: 48Mi}}
  EOF
  cat > /root/billing-repo/config.yaml <<'EOF'
  apiVersion: v1
  kind: ConfigMap
  metadata: {name: billing-config, labels: {app.kubernetes.io/instance: billing}}
  data: {MESSAGE: invoices-enabled}
  EOF
  kubectl apply -f /root/billing-repo/
  cat <<'EOF' | kubectl apply -f -
  apiVersion: v1
  kind: Service
  metadata: {name: billing-debug, labels: {app.kubernetes.io/instance: billing}}
  spec:
    selector: {app: billing}
    ports: [{port: 9000, targetPort: 8080}]
  EOF
  kubectl create configmap oncall-notes --from-literal=note=keep
  kubectl rollout status deploy/billing --timeout=90s
  kubectl scale deploy billing --replicas=4
  kubectl set image deploy/billing app=bootcamp/app:v2
  kubectl delete configmap billing-config
```

```task id=pd-review-argocd
title: Make the cluster equal to the repository
skill: argocd
kind: review
text: |
  The folder `billing-repo` is the only source of truth for the application `billing`, whose objects carry the label `app.kubernetes.io/instance=billing`. People have changed the cluster by hand. Bring it back to exactly what the repository says, and leave everything that is not part of the application alone.
test: |
  [ "$(kubectl get deploy billing -o jsonpath='{.spec.replicas} {.spec.template.spec.containers[0].image} {.status.updatedReplicas} {.status.readyReplicas}')" = "2 bootcamp/app:v1 2 2" ] && [ "$(kubectl get configmap billing-config -o jsonpath='{.data.MESSAGE}')" = "invoices-enabled" ] && [ -z "$(kubectl get svc billing-debug -o name --ignore-not-found)" ] && kubectl get configmap oncall-notes >/dev/null
hint: |
  A server-side dry run shows what differs. It does not show what should not be there at all: that needs pruning with a label selector.
solution: |
  kubectl apply -f billing-repo/ --prune -l app.kubernetes.io/instance=billing
  kubectl rollout status deploy/billing --timeout=90s
```

```setup
title: Review 3: a second colour
text: This wipes the cluster and prepares the starting state.
button: Set it up
reset: true
run: |
  cat <<'EOF' | kubectl apply -f -
  apiVersion: apps/v1
  kind: Deployment
  metadata: {name: site-blue}
  spec:
    replicas: 2
    selector:
      matchLabels: {app: site, track: blue}
    template:
      metadata:
        labels: {app: site, track: blue}
      spec:
        containers:
        - name: app
          image: bootcamp/app:v1
          resources: {limits: {memory: 48Mi}}
  ---
  apiVersion: apps/v1
  kind: Deployment
  metadata: {name: site-green}
  spec:
    replicas: 0
    selector:
      matchLabels: {app: site, track: green}
    template:
      metadata:
        labels: {app: site, track: green}
      spec:
        containers:
        - name: app
          image: bootcamp/app:v2
          resources: {limits: {memory: 48Mi}}
  ---
  apiVersion: v1
  kind: Service
  metadata: {name: site-live}
  spec:
    selector: {app: site, track: blue}
    ports: [{port: 80, targetPort: 8080}]
  ---
  apiVersion: v1
  kind: Service
  metadata: {name: site-preview}
  spec:
    selector: {app: site, track: blue}
    ports: [{port: 80, targetPort: 8080}]
  EOF
  kubectl rollout status deploy/site-blue --timeout=90s
  kubectl run client --image=busybox:1.37 -- sleep 36000
  kubectl wait --for=condition=Ready pod/client --timeout=90s
```

```task id=pd-review-rollouts
title: Release version 2 blue-green
skill: rollouts
kind: review
text: |
  `site-blue` runs version 1 behind the Services `site-live` (users) and `site-preview` (testers). `site-green` holds version 2 and runs no pods. Release version 2 the blue-green way. At the end: two green pods are ready, both Services reach only green pods, a Job named `smoke` has succeeded in calling `site-preview`, and blue is still running as the way back.
test: |
  [ "$(kubectl get deploy site-green -o jsonpath='{.status.readyReplicas}')" = "2" ] && want=$(kubectl get pods -l app=site,track=green -o jsonpath='{range .items[*]}{.status.podIP}{"\n"}{end}' | sort) && [ "$(kubectl get endpointslices -l kubernetes.io/service-name=site-live -o jsonpath='{range .items[*].endpoints[*]}{.addresses[0]}{"\n"}{end}' | sort)" = "$want" ] && [ "$(kubectl get endpointslices -l kubernetes.io/service-name=site-preview -o jsonpath='{range .items[*].endpoints[*]}{.addresses[0]}{"\n"}{end}' | sort)" = "$want" ] && [ "$(kubectl get deploy site-blue -o jsonpath='{.status.readyReplicas}')" = "2" ] && [ "$(kubectl get job smoke -o jsonpath='{.status.succeeded}')" = "1" ] && kubectl get job smoke -o jsonpath='{.spec.template.spec.containers[0]}' | grep -q site-preview
hint: |
  Order matters: new pods first, then preview, then the test, then live. A Service is switched by changing its selector. `kubectl create job NAME --image=busybox:1.37 -- wget ...` makes a test Job.
solution: |
  kubectl scale deploy site-green --replicas=2
  kubectl rollout status deploy/site-green --timeout=90s
  kubectl patch svc site-preview -p '{"spec":{"selector":{"track":"green"}}}'
  sleep 3
  kubectl create job smoke --image=busybox:1.37 -- wget -qO- -T 3 http://site-preview
  kubectl wait --for=condition=Complete job/smoke --timeout=90s
  kubectl patch svc site-live -p '{"spec":{"selector":{"track":"green"}}}'
```

```setup
title: Review 4: a machine for the GPU pool
text: This wipes the cluster and prepares the starting state.
button: Set it up
reset: true
nodes: 3
run: |
  cat <<'EOF' | kubectl apply -f -
  apiVersion: apiextensions.k8s.io/v1
  kind: CustomResourceDefinition
  metadata:
    name: nodepools.karpenter.sh
    annotations: {api-approved.kubernetes.io: "unapproved, practice stand-in"}
  spec:
    group: karpenter.sh
    scope: Cluster
    names: {plural: nodepools, singular: nodepool, kind: NodePool}
    versions:
    - name: v1
      served: true
      storage: true
      schema: {openAPIV3Schema: {type: object, x-kubernetes-preserve-unknown-fields: true}}
  EOF
  kubectl wait --for=condition=Established crd/nodepools.karpenter.sh --timeout=60s
  cat <<'EOF' | kubectl apply -f -
  apiVersion: karpenter.sh/v1
  kind: NodePool
  metadata: {name: gpu}
  spec:
    limits: {cpu: "64"}
    template:
      metadata:
        labels: {billing-team: research}
      spec:
        nodeClassRef: {group: karpenter.k8s.aws, kind: EC2NodeClass, name: default}
        taints:
        - {key: workload, value: gpu, effect: NoSchedule}
        requirements:
        - {key: karpenter.sh/capacity-type, operator: In, values: ["on-demand"]}
  ---
  apiVersion: v1
  kind: Pod
  metadata: {name: trainer}
  spec:
    nodeSelector: {karpenter.sh/nodepool: gpu}
    tolerations: [{key: workload, value: gpu, effect: NoSchedule}]
    containers:
    - name: app
      image: bootcamp/app:v1
      resources: {requests: {cpu: "8"}, limits: {memory: 48Mi}}
  EOF
```

```task id=pd-review-karpenter
title: Turn `tab-3` into the node the pool would make
skill: karpenter
kind: review
text: |
  The pod `trainer` is Pending. The node `tab-3` has just been launched and is blank. Make it look exactly like a node that the NodePool `gpu` would have created, so that `trainer` runs there and ordinary pods stay away.
test: |
  [ "$(kubectl get node tab-3 -o jsonpath='{.metadata.labels.karpenter\.sh/nodepool} {.metadata.labels.billing-team} {.metadata.labels.karpenter\.sh/capacity-type}')" = "gpu research on-demand" ] && [ "$(kubectl get node tab-3 -o jsonpath='{.spec.taints[?(@.key=="workload")].value} {.spec.taints[?(@.key=="workload")].effect}')" = "gpu NoSchedule" ] && [ "$(kubectl get pod trainer -o jsonpath='{.status.containerStatuses[0].ready}')" = "true" ]
hint: |
  Read `spec.template` of the NodePool: labels, taints, requirements. Add the one label that Karpenter puts on every node to name its pool.
solution: |
  kubectl label node tab-3 karpenter.sh/nodepool=gpu billing-team=research karpenter.sh/capacity-type=on-demand
  kubectl taint node tab-3 workload=gpu:NoSchedule
  kubectl wait --for=condition=Ready pod/trainer --timeout=90s
```

```setup
title: Review 5: two workers, two queues
text: This wipes the cluster and prepares the starting state.
button: Set it up
reset: true
run: |
  cat <<'EOF' | kubectl apply -f -
  apiVersion: apiextensions.k8s.io/v1
  kind: CustomResourceDefinition
  metadata:
    name: scaledobjects.keda.sh
    annotations: {api-approved.kubernetes.io: "unapproved, practice stand-in"}
  spec:
    group: keda.sh
    scope: Namespaced
    names: {plural: scaledobjects, singular: scaledobject, kind: ScaledObject}
    versions:
    - name: v1alpha1
      served: true
      storage: true
      schema: {openAPIV3Schema: {type: object, x-kubernetes-preserve-unknown-fields: true}}
  EOF
  kubectl wait --for=condition=Established crd/scaledobjects.keda.sh --timeout=60s
  cat <<'EOF' | kubectl apply -f -
  apiVersion: apps/v1
  kind: Deployment
  metadata: {name: queue}
  spec:
    replicas: 1
    selector:
      matchLabels: {app: queue}
    template:
      metadata:
        labels: {app: queue}
      spec:
        containers:
        - name: app
          image: valkey/valkey:9
          readinessProbe: {exec: {command: [valkey-cli, ping]}, periodSeconds: 3}
          resources: {limits: {memory: 96Mi}}
  ---
  apiVersion: v1
  kind: Service
  metadata: {name: queue}
  spec:
    selector: {app: queue}
    ports: [{port: 6379}]
  EOF
  kubectl rollout status deploy/queue --timeout=120s
  cat <<'EOF' | kubectl apply -f -
  apiVersion: apps/v1
  kind: Deployment
  metadata: {name: thumbnailer}
  spec:
    replicas: 0
    selector:
      matchLabels: {app: thumbnailer}
    template:
      metadata:
        labels: {app: thumbnailer}
      spec:
        containers:
        - name: app
          image: busybox:1.37
          command: ["sleep", "36000"]
          resources: {limits: {memory: 48Mi}}
  ---
  apiVersion: apps/v1
  kind: Deployment
  metadata: {name: reporter}
  spec:
    replicas: 2
    selector:
      matchLabels: {app: reporter}
    template:
      metadata:
        labels: {app: reporter}
      spec:
        containers:
        - name: app
          image: busybox:1.37
          command: ["sleep", "36000"]
          resources: {limits: {memory: 48Mi}}
  ---
  apiVersion: keda.sh/v1alpha1
  kind: ScaledObject
  metadata: {name: thumbnailer}
  spec:
    scaleTargetRef: {name: thumbnailer}
    minReplicaCount: 0
    maxReplicaCount: 6
    triggers:
    - type: redis
      metadata: {address: "queue.default.svc.cluster.local:6379", listName: images, listLength: "8", activationListLength: "0"}
  ---
  apiVersion: keda.sh/v1alpha1
  kind: ScaledObject
  metadata: {name: reporter}
  spec:
    scaleTargetRef: {name: reporter}
    minReplicaCount: 0
    maxReplicaCount: 5
    triggers:
    - type: redis
      metadata: {address: "queue.default.svc.cluster.local:6379", listName: reports, listLength: "10", activationListLength: "5"}
  EOF
  kubectl exec deploy/queue -- sh -c 'for i in $(seq 1 27); do valkey-cli LPUSH images m-$i >/dev/null; done'
  kubectl exec deploy/queue -- sh -c 'for i in $(seq 1 3); do valkey-cli LPUSH reports m-$i >/dev/null; done'
```

```task id=pd-review-keda
title: Be the autoscaler for both workers
skill: keda
kind: review
text: |
  Two `ScaledObject`s describe how `thumbnailer` and `reporter` should scale, and KEDA is not installed. Give each Deployment the number of replicas KEDA would give it right now (assume any cooldown is over). Do not touch the queues.
test: |
  [ "$(kubectl get deploy thumbnailer -o jsonpath='{.spec.replicas} {.status.readyReplicas}')" = "4 4" ] && [ "$(kubectl get deploy reporter -o jsonpath='{.spec.replicas}')" = "0" ] && [ "$(kubectl exec deploy/queue -- valkey-cli LLEN images)" = "27" ] && [ "$(kubectl exec deploy/queue -- valkey-cli LLEN reports)" = "3" ]
hint: |
  Read each trigger, then the length of its list. Activation comes first: is the length greater than the activation threshold? Only then divide by the target and round up.
solution: |
  kubectl exec deploy/queue -- valkey-cli LLEN images
  kubectl exec deploy/queue -- valkey-cli LLEN reports
  kubectl scale deploy thumbnailer --replicas=4
  kubectl scale deploy reporter --replicas=0
  kubectl rollout status deploy/thumbnailer --timeout=90s
```

```setup
title: Review 6: a rule for production
text: This wipes the cluster and prepares the starting state.
button: Set it up
reset: true
run: |
  kubectl create namespace live
  kubectl label namespace live env=prod
  kubectl -n live create deployment till --image=bootcamp/app:v1 --replicas=2
```

```task id=pd-review-policy
title: No single replicas in production
skill: policy
kind: review
text: |
  In every namespace labelled `env=prod`, the API server must refuse a Deployment with fewer than 2 replicas, whether someone creates it, edits it or runs `kubectl scale`. Other namespaces must stay free. Use nothing that has to be installed. Leave `till` as it is.
test: |
  [ "$(kubectl -n live get deploy till -o jsonpath='{.spec.replicas}')" = "2" ] && ! kubectl -n live create deployment probe --image=bootcamp/app:v1 --replicas=1 --dry-run=server >/dev/null 2>&1 && kubectl -n live create deployment probe --image=bootcamp/app:v1 --replicas=2 --dry-run=server >/dev/null 2>&1 && ! kubectl -n live scale deploy till --replicas=1 --dry-run=server >/dev/null 2>&1 && kubectl -n default create deployment probe --image=bootcamp/app:v1 --replicas=1 --dry-run=server >/dev/null 2>&1
hint: |
  A `ValidatingAdmissionPolicy` and its binding with a `namespaceSelector`. `kubectl scale` writes to a subresource.
solution: |
  printf '%s\n' 'apiVersion: admissionregistration.k8s.io/v1' 'kind: ValidatingAdmissionPolicy' 'metadata: {name: min-replicas}' 'spec:' '  matchConstraints:' '    resourceRules:' '    - {apiGroups: ["apps"], apiVersions: ["v1"], operations: ["CREATE","UPDATE"], resources: ["deployments","deployments/scale"]}' '  validations:' '  - expression: object.spec.replicas >= 2' '    message: production needs at least 2 replicas' '---' 'apiVersion: admissionregistration.k8s.io/v1' 'kind: ValidatingAdmissionPolicyBinding' 'metadata: {name: min-replicas}' 'spec:' '  policyName: min-replicas' '  validationActions: [Deny]' '  matchResources:' '    namespaceSelector:' '      matchLabels: {env: prod}' > min-replicas.yaml
  kubectl apply -f min-replicas.yaml
  sleep 8
```

```setup
title: Review 7: the key was rotated
text: This wipes the cluster and prepares the starting state.
button: Set it up
reset: true
run: |
  kubectl create namespace vault
  kubectl create namespace billing
  kubectl -n vault create secret generic api-key --from-literal=key=key-2026-b
  kubectl -n billing create secret generic api-key --from-literal=key=key-2026-a
  cat <<'EOF' | kubectl apply -f -
  apiVersion: apps/v1
  kind: Deployment
  metadata: {name: payer, namespace: billing}
  spec:
    replicas: 2
    selector:
      matchLabels: {app: payer}
    template:
      metadata:
        labels: {app: payer}
      spec:
        containers:
        - name: app
          image: bootcamp/app:v1
          env:
          - name: API_KEY
            valueFrom: {secretKeyRef: {name: api-key, key: key}}
          resources: {limits: {memory: 48Mi}}
  EOF
  kubectl -n billing rollout status deploy/payer --timeout=90s
```

```task id=pd-review-addons
title: Get the new key into the application
skill: addons
kind: review
text: |
  The key was rotated in the store, which is the Secret `api-key` in the namespace `vault`. The application `payer` in `billing` still uses the old one. Get every `payer` pod using the current key, through a rolling update.
test: |
  want=$(kubectl -n vault get secret api-key -o jsonpath='{.data.key}' | base64 -d) && [ "$want" = "key-2026-b" ] && [ "$(kubectl -n billing get secret api-key -o jsonpath='{.data.key}' | base64 -d)" = "$want" ] && [ "$(kubectl -n billing get deploy payer -o jsonpath='{.status.replicas} {.status.updatedReplicas} {.status.availableReplicas}')" = "2 2 2" ] && for p in $(kubectl -n billing get pods -l app=payer -o jsonpath='{.items[*].metadata.name}'); do kubectl -n billing exec $p -- env | grep -q "API_KEY=$want" || exit 1; done
hint: |
  Two copies are stale in turn: the Secret in `billing`, and the environment of running pods. Fix them in that order.
solution: |
  kubectl -n billing create secret generic api-key --from-literal=key=key-2026-b --dry-run=client -o yaml | kubectl apply -f -
  kubectl -n billing rollout restart deploy/payer
  kubectl -n billing rollout status deploy/payer --timeout=90s
```

```setup
title: Review 8: a service outside the mesh
text: This wipes the cluster and prepares the starting state.
button: Set it up
reset: true
run: |
  cat <<'EOF' | kubectl apply -f -
  apiVersion: v1
  kind: ConfigMap
  metadata: {name: proxy}
  data:
    nginx.conf: |
      worker_processes 1;
      events {}
      http {
        server {
          listen 9000;
          location / {
            proxy_pass http://127.0.0.1:8080;
            add_header x-mesh-proxy sidecar always;
          }
        }
      }
  ---
  apiVersion: apps/v1
  kind: Deployment
  metadata: {name: orders}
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
  metadata: {name: orders}
  spec:
    selector: {app: orders}
    ports: [{port: 80, targetPort: 8080}]
  EOF
  kubectl rollout status deploy/orders --timeout=90s
  kubectl run client --image=busybox:1.37 -- sleep 36000
  kubectl wait --for=condition=Ready pod/client --timeout=90s
```

```task id=pd-review-mesh
title: Put `orders` behind a sidecar
skill: mesh
kind: review
text: |
  Put the Deployment `orders` behind a mesh proxy built by hand. The proxy is `nginx:1.31` with the configuration in the ConfigMap `proxy`; it must start before the app and run beside it. Calls to the Service `orders` must pass through it, and no other pod may reach the app's port 8080 directly.
test: |
  [ "$(kubectl get deploy orders -o jsonpath='{.spec.template.spec.initContainers[0].restartPolicy} {.status.updatedReplicas} {.status.readyReplicas}')" = "Always 1 1" ] && kubectl exec client -- wget -S -qO- -T 3 http://orders 2>&1 | grep -qi 'x-mesh-proxy' && IP=$(kubectl get pod -l app=orders -o jsonpath='{.items[0].status.podIP}') && ! kubectl exec client -- wget -T 3 -qO- http://$IP:8080/
hint: |
  Three changes: a native sidecar (an init container with `restartPolicy: Always`, the ConfigMap mounted at `/etc/nginx/nginx.conf` with `subPath`), the Service's `targetPort`, and a NetworkPolicy.
solution: |
  kubectl patch deploy orders -p '{"spec":{"template":{"spec":{"initContainers":[{"name":"proxy","image":"nginx:1.31","restartPolicy":"Always","resources":{"limits":{"memory":"48Mi"}},"startupProbe":{"tcpSocket":{"port":9000},"periodSeconds":1,"failureThreshold":30},"volumeMounts":[{"name":"config","mountPath":"/etc/nginx/nginx.conf","subPath":"nginx.conf"}]}],"volumes":[{"name":"config","configMap":{"name":"proxy"}}]}}}}'
  kubectl rollout status deploy/orders --timeout=90s
  kubectl patch svc orders -p '{"spec":{"ports":[{"port":80,"targetPort":9000}]}}'
  printf '%s\n' 'apiVersion: networking.k8s.io/v1' 'kind: NetworkPolicy' 'metadata: {name: only-proxy}' 'spec:' '  podSelector: {matchLabels: {app: orders}}' '  ingress:' '  - ports: [{protocol: TCP, port: 9000}]' > only-proxy.yaml
  kubectl apply -f only-proxy.yaml
  sleep 3
```

## Drills

Each button wipes the cluster, so finish one drill before you start the next.

### Drill 1: The certificate that never comes

A colleague writes: "I applied the Certificate `shop-tls` this morning. The tool is installed, and its pod is Running. There is still no Secret, and the object shows no error at all."

```setup
title: Drill 1: The certificate that never comes
text: This wipes the cluster, builds the system and breaks it.
button: Break it
reset: true
run: |
  cat <<'EOF' | kubectl apply -f -
  apiVersion: apiextensions.k8s.io/v1
  kind: CustomResourceDefinition
  metadata:
    name: certificates.cert-manager.io
    annotations: {api-approved.kubernetes.io: "unapproved, practice stand-in"}
  spec:
    group: cert-manager.io
    scope: Namespaced
    names: {plural: certificates, singular: certificate, kind: Certificate}
    versions:
    - name: v1
      served: true
      storage: true
      subresources: {status: {}}
      schema: {openAPIV3Schema: {type: object, x-kubernetes-preserve-unknown-fields: true}}
  EOF
  kubectl wait --for=condition=Established crd/certificates.cert-manager.io --timeout=60s
  kubectl create namespace cert-system
  kubectl create namespace staging
  kubectl -n cert-system create serviceaccount certificate-controller
  kubectl create clusterrole certificate-controller --verb=get,list --resource=certificates.cert-manager.io
  kubectl create clusterrole secret-writer --verb=get,create --resource=secrets
  kubectl create clusterrolebinding certificate-controller --clusterrole=certificate-controller --serviceaccount=cert-system:certificate-controller
  kubectl create clusterrolebinding secret-writer --clusterrole=secret-writer --serviceaccount=cert-system:certificate-controller
  cat <<'EOF' | kubectl apply -f -
  apiVersion: v1
  kind: ConfigMap
  metadata: {name: certificate-controller, namespace: cert-system}
  data:
    run.sh: |
      token=$(cat /var/run/secrets/kubernetes.io/serviceaccount/token)
      api=https://kubernetes.default.svc
      call() { wget -qO- --no-check-certificate --header "Authorization: Bearer $token" "$@"; }
      while true; do
        list=$(call $api/apis/cert-manager.io/v1/namespaces/$WATCH_NAMESPACE/certificates)
        names=$(echo "$list" | grep -o '"secretName": *"[^"]*"' | cut -d'"' -f4)
        echo "watching namespace $WATCH_NAMESPACE: $(echo $names | wc -w) certificate(s)"
        for s in $names; do
          call $api/api/v1/namespaces/$WATCH_NAMESPACE/secrets/$s >/dev/null 2>&1 && continue
          body="{\"metadata\":{\"name\":\"$s\",\"labels\":{\"issued-by\":\"certificate-controller\"}},\"stringData\":{\"tls.crt\":\"placeholder\",\"tls.key\":\"placeholder\"}}"
          call --header "Content-Type: application/json" --post-data "$body" $api/api/v1/namespaces/$WATCH_NAMESPACE/secrets >/dev/null && echo "created secret $s"
        done
        sleep 5
      done
  ---
  apiVersion: apps/v1
  kind: Deployment
  metadata: {name: certificate-controller, namespace: cert-system}
  spec:
    selector:
      matchLabels: {app: certificate-controller}
    template:
      metadata:
        labels: {app: certificate-controller}
      spec:
        serviceAccountName: certificate-controller
        containers:
        - name: controller
          image: alpine:3.25
          command: ["sh", "/scripts/run.sh"]
          env: [{name: WATCH_NAMESPACE, value: staging}]
          resources: {limits: {memory: 48Mi}}
          volumeMounts: [{name: scripts, mountPath: /scripts}]
        volumes: [{name: scripts, configMap: {name: certificate-controller}}]
  ---
  apiVersion: cert-manager.io/v1
  kind: Certificate
  metadata: {name: shop-tls, namespace: default}
  spec:
    secretName: shop-tls
    dnsNames: [shop.example.com]
    issuerRef: {name: company-ca, kind: ClusterIssuer}
  EOF
  kubectl -n cert-system rollout status deploy/certificate-controller --timeout=90s
```

```task id=pd-drill-platform
title: Get the Secret `shop-tls` made by the controller
skill: platform
kind: drill
text: |
  The controller itself must create the Secret `shop-tls` in `default`. A Secret you write by hand does not count. The controller here is a small script that stands in for cert-manager: it writes placeholder values and no status.
test: |
  [ "$(kubectl get secret shop-tls -o jsonpath='{.metadata.labels.issued-by}')" = "certificate-controller" ]
hint: |
  1. Where to look: the controller's namespace and its log.
  2. What to compare: the namespace it says it watches, and the namespace of the Certificate.
  3. The cause: the controller watches `staging` only. Change the environment variable `WATCH_NAMESPACE` of its Deployment to `default`.
solution: |
  kubectl -n cert-system set env deploy/certificate-controller WATCH_NAMESPACE=default
  kubectl -n cert-system rollout status deploy/certificate-controller --timeout=90s
```

```predict
Done, or stuck? Open the diagnosis path. First say which command showed you the cause.
---
The object has no status and no events, so it cannot tell you anything. That silence points at the controller, not at the object. `kubectl get deploy -A` finds it, and `kubectl -n cert-system logs deploy/certificate-controller` says `watching namespace staging: 0 certificate(s)`. The pod is healthy and does exactly what it was told. "Running" says nothing about whether a controller can see your object.
```

### Drill 2: The shop says it is at lunch

The shop team reports: "Our page says `Kiosk closed for lunch`. Our folder says `Shop open`. We synced our folder and it was right, until the kiosk team synced theirs." The two applications are deployed from `repo/shop` and `repo/kiosk` into the same namespace, with the Services `web` and `kiosk`.

```setup
title: Drill 2: The shop says it is at lunch
text: This wipes the cluster, builds the system and breaks it.
button: Break it
reset: true
run: |
  mkdir -p /root/repo/shop /root/repo/kiosk
  cat > /root/repo/shop/config.yaml <<'EOF'
  apiVersion: v1
  kind: ConfigMap
  metadata: {name: settings, labels: {app.kubernetes.io/instance: web}}
  data: {MESSAGE: Shop open}
  EOF
  cat > /root/repo/shop/app.yaml <<'EOF'
  apiVersion: apps/v1
  kind: Deployment
  metadata: {name: web, labels: {app.kubernetes.io/instance: web}}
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
          envFrom: [{configMapRef: {name: settings}}]
          resources: {limits: {memory: 48Mi}}
  EOF
  cat > /root/repo/kiosk/config.yaml <<'EOF'
  apiVersion: v1
  kind: ConfigMap
  metadata: {name: settings, labels: {app.kubernetes.io/instance: kiosk}}
  data: {MESSAGE: Kiosk closed for lunch}
  EOF
  cat > /root/repo/kiosk/app.yaml <<'EOF'
  apiVersion: apps/v1
  kind: Deployment
  metadata: {name: kiosk, labels: {app.kubernetes.io/instance: kiosk}}
  spec:
    replicas: 1
    selector:
      matchLabels: {app: kiosk}
    template:
      metadata:
        labels: {app: kiosk}
      spec:
        containers:
        - name: app
          image: bootcamp/app:v1
          envFrom: [{configMapRef: {name: settings}}]
          resources: {limits: {memory: 48Mi}}
  EOF
  kubectl apply -f /root/repo/shop/
  kubectl apply -f /root/repo/kiosk/
  cat <<'EOF' | kubectl apply -f -
  apiVersion: v1
  kind: Service
  metadata: {name: web}
  spec:
    selector: {app: web}
    ports: [{port: 80, targetPort: 8080}]
  ---
  apiVersion: v1
  kind: Service
  metadata: {name: kiosk}
  spec:
    selector: {app: kiosk}
    ports: [{port: 80, targetPort: 8080}]
  EOF
  kubectl rollout status deploy/kiosk --timeout=90s
  kubectl rollout restart deploy/web
  kubectl rollout status deploy/web --timeout=90s
  sleep 2
```

```task id=pd-drill-argocd
title: Give each application its own objects
skill: argocd
kind: drill
text: |
  `web` must answer `message: Shop open` and `kiosk` must answer `message: Kiosk closed for lunch`, and syncing either folder again must not change the other application. Fix it in the repository folders, then apply them.
test: |
  W=$(kubectl get deploy web -o jsonpath='{.spec.template.spec.containers[0].envFrom[0].configMapRef.name}') && K=$(kubectl get deploy kiosk -o jsonpath='{.spec.template.spec.containers[0].envFrom[0].configMapRef.name}') && [ -n "$W" ] && [ -n "$K" ] && [ "$W" != "$K" ] && kubectl get configmap $W -o jsonpath='{.metadata.annotations.kubectl\.kubernetes\.io/last-applied-configuration}' | grep -q 'Shop open' && kubectl get configmap $K -o jsonpath='{.metadata.annotations.kubectl\.kubernetes\.io/last-applied-configuration}' | grep -q 'Kiosk closed' && wget -qO- http://$(kubectl get svc web -o jsonpath='{.spec.clusterIP}') | grep -q 'message: Shop open' && wget -qO- http://$(kubectl get svc kiosk -o jsonpath='{.spec.clusterIP}') | grep -q 'message: Kiosk closed'
hint: |
  1. Where to look: a server-side dry run of each folder, one after the other.
  2. What to compare: the object names in the two folders.
  3. The cause: both folders define a ConfigMap named `settings`, so each sync overwrites the other. Rename the kiosk's ConfigMap (and the reference to it), apply both folders, and restart `web`.
solution: |
  printf '%s\n' 'apiVersion: v1' 'kind: ConfigMap' 'metadata: {name: kiosk-settings, labels: {app.kubernetes.io/instance: kiosk}}' 'data: {MESSAGE: Kiosk closed for lunch}' > repo/kiosk/config.yaml
  printf '%s\n' 'apiVersion: apps/v1' 'kind: Deployment' 'metadata: {name: kiosk, labels: {app.kubernetes.io/instance: kiosk}}' 'spec:' '  replicas: 1' '  selector: {matchLabels: {app: kiosk}}' '  template:' '    metadata: {labels: {app: kiosk}}' '    spec:' '      containers:' '      - name: app' '        image: bootcamp/app:v1' '        envFrom: [{configMapRef: {name: kiosk-settings}}]' '        resources: {limits: {memory: 48Mi}}' > repo/kiosk/app.yaml
  kubectl apply -f repo/kiosk/
  kubectl apply -f repo/shop/
  kubectl rollout restart deploy/web
  kubectl rollout status deploy/web --timeout=90s
  kubectl rollout status deploy/kiosk --timeout=90s
```

```predict
Done, or stuck? Open the diagnosis path. First say which command showed you the cause.
---
`kubectl apply -f repo/shop/ --dry-run=server` says the ConfigMap would be `configured`, although nobody edited the shop. `kubectl get configmap settings -o yaml` carries the label of the kiosk. Two applications own one object, and the last sync wins. Argo CD reports this as a `SharedResourceWarning`; the option `FailOnSharedResource=true` makes the second sync fail instead. The restart was needed because environment variables are read only when a pod starts.
```

### Drill 3: The gate that always opens

The release lead writes: "We are canarying version 2 of `api`. The analysis Job passed with 30 of 30. At the same time users report that about one request in five to `http://api/call` fails." The release plan is the one from [[argo-rollouts]]: a failed gate means all five places go back to stable. The Job's file is `analysis.yaml`.

```setup
title: Drill 3: The gate that always opens
text: This wipes the cluster, builds the system and breaks it.
button: Break it
reset: true
run: |
  cat > /root/analysis.yaml <<'EOF'
  apiVersion: batch/v1
  kind: Job
  metadata: {name: analysis}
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
  EOF
  cat <<'EOF' | kubectl apply -f -
  apiVersion: apps/v1
  kind: Deployment
  metadata: {name: orders}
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
  metadata: {name: orders}
  spec:
    selector: {app: orders}
    ports: [{port: 80, targetPort: 8080}]
  ---
  apiVersion: apps/v1
  kind: Deployment
  metadata: {name: api-stable}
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
          env: [{name: BACKEND_URL, value: "http://orders"}]
          resources: {limits: {memory: 48Mi}}
  ---
  apiVersion: apps/v1
  kind: Deployment
  metadata: {name: api-canary}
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
          env: [{name: BACKEND_URL, value: "http://orders-v2"}]
          resources: {limits: {memory: 48Mi}}
  ---
  apiVersion: v1
  kind: Service
  metadata: {name: api}
  spec:
    selector: {app: api}
    ports: [{port: 80, targetPort: 8080}]
  ---
  apiVersion: v1
  kind: Service
  metadata: {name: api-canary}
  spec:
    selector: {app: api, track: stable}
    ports: [{port: 80, targetPort: 8080}]
  EOF
  kubectl rollout status deploy/orders --timeout=90s
  kubectl rollout status deploy/api-stable --timeout=90s
  kubectl rollout status deploy/api-canary --timeout=90s
  kubectl run client --image=busybox:1.37 -- sleep 36000
  kubectl wait --for=condition=Ready pod/client --timeout=90s
  kubectl apply -f /root/analysis.yaml
  kubectl wait --for=condition=Complete job/analysis --timeout=90s
```

```task id=pd-drill-rollouts
title: Repair the gate, then act on what it says
skill: rollouts
kind: drill
text: |
  Make the analysis measure what it is meant to measure, run it again, and carry out the decision. The Service `api-canary` must be correct for the next release.
test: |
  [ "$(kubectl get svc api-canary -o jsonpath='{.spec.selector.track}')" = "canary" ] && [ "$(kubectl get job analysis -o jsonpath='{.status.failed}')" = "1" ] && [ "$(kubectl get deploy api-canary -o jsonpath='{.spec.replicas}')" = "0" ] && [ "$(kubectl get deploy api-stable -o jsonpath='{.spec.replicas} {.status.readyReplicas}')" = "5 5" ]
hint: |
  1. Where to look: the pods behind the Service that the Job calls.
  2. What to compare: those addresses with the addresses of the canary pod.
  3. The cause: `api-canary` selects `track: stable`, so the gate measured the old version. Fix the selector, delete the Job, run it again, then abort.
solution: |
  kubectl patch svc api-canary -p '{"spec":{"selector":{"track":"canary"}}}'
  sleep 3
  kubectl delete job analysis
  kubectl apply -f analysis.yaml
  kubectl wait --for=condition=Failed job/analysis --timeout=90s
  kubectl logs job/analysis
  kubectl scale deploy api-canary --replicas=0
  kubectl scale deploy api-stable --replicas=5
  kubectl rollout status deploy/api-stable --timeout=90s
```

```predict
Done, or stuck? Open the diagnosis path. First say which command showed you the cause.
---
`kubectl get endpointslices -l kubernetes.io/service-name=api-canary` lists four addresses, and `kubectl get pods -o wide -L track` shows that none of them is the canary. The gate was green because it asked the wrong pods. With Argo Rollouts the controller writes the hash into the selector itself, but the same mistake appears as an analysis query without `rollouts_pod_template_hash`. A gate that has never failed deserves a test with a version you know is bad.
```

### Drill 4: Room that cannot be used

An alert says: "One `web` pod has been Pending for ten minutes." The team keeps a placeholder Deployment, `headroom`, so that a real pod never waits for a new machine. No node autoscaler is running here, so no node will be added.

```setup
title: Drill 4: Room that cannot be used
text: This wipes the cluster, builds the system and breaks it.
button: Break it
reset: true
run: |
  kubectl create priorityclass placeholder --value=1000
  cat <<'EOF' | kubectl apply -f -
  apiVersion: apps/v1
  kind: Deployment
  metadata: {name: headroom}
  spec:
    selector:
      matchLabels: {app: headroom}
    template:
      metadata:
        labels: {app: headroom}
      spec:
        priorityClassName: placeholder
        containers:
        - name: hold
          image: busybox:1.37
          command: ["sleep", "36000"]
          resources: {requests: {cpu: "4", memory: 16Mi}, limits: {memory: 48Mi}}
  EOF
  kubectl rollout status deploy/headroom --timeout=90s
  cat <<'EOF' | kubectl apply -f -
  apiVersion: apps/v1
  kind: Deployment
  metadata: {name: web}
  spec:
    replicas: 4
    selector:
      matchLabels: {app: web}
    template:
      metadata:
        labels: {app: web}
      spec:
        containers:
        - name: app
          image: bootcamp/app:v1
          resources: {requests: {cpu: "4", memory: 48Mi}, limits: {memory: 64Mi}}
  EOF
```

```task id=pd-drill-karpenter
title: Let the real pod have the room
skill: karpenter
kind: drill
text: |
  All four `web` pods must be ready. Keep the Deployment `headroom` with its one replica, and make it behave as a placeholder should: it gives way, then waits for a node.
test: |
  [ "$(kubectl get deploy web -o jsonpath='{.status.readyReplicas}')" = "4" ] && [ "$(kubectl get deploy headroom -o jsonpath='{.spec.replicas} {.spec.template.spec.containers[0].resources.requests.cpu}')" = "1 4" ] && kubectl get pods -l app=headroom -o jsonpath='{.items[*].spec.priority}' | grep -q '^-'
hint: |
  1. Where to look: the event of the Pending pod, then what else holds CPU on the nodes.
  2. What to compare: the priority of the placeholder's pod with the priority of a `web` pod.
  3. The cause: the PriorityClass `placeholder` has the value 1000, above ordinary pods (0). Its value cannot be changed: delete the class, create it with `-10`, and delete the placeholder pod so that the new one gets the new priority.
solution: |
  kubectl delete priorityclass placeholder
  kubectl create priorityclass placeholder --value=-10
  kubectl delete pod -l app=headroom
  kubectl rollout status deploy/web --timeout=90s
```

```predict
Done, or stuck? Open the diagnosis path. First say which command showed you the cause.
---
The event says `Insufficient cpu`. `kubectl get pods -o jsonpath='{range .items[*]}{.metadata.name} {.spec.priority}{"\n"}{end}'` shows the placeholder at 1000 and `web` at 0, so the scheduler may not push the placeholder out. A pod keeps the priority it got when it was created. In a real cluster the new placeholder is now Pending, and that Pending pod is what makes Karpenter add a node ahead of the next need. Karpenter would otherwise have bought a node for `web`, and you would have paid for headroom that never gave way.
```

### Drill 5: Five, then one again

The order team writes: "42 orders wait in the list `orders`. We moved `worker` under KEDA, with a maximum of 5. KEDA is down today, so we scale by hand, and a few seconds later the Deployment is back at 1."

```setup
title: Drill 5: Five, then one again
text: This wipes the cluster, builds the system and breaks it.
button: Break it
reset: true
run: |
  cat <<'EOF' | kubectl apply -f -
  apiVersion: apps/v1
  kind: Deployment
  metadata: {name: queue}
  spec:
    replicas: 1
    selector:
      matchLabels: {app: queue}
    template:
      metadata:
        labels: {app: queue}
      spec:
        containers:
        - name: app
          image: valkey/valkey:9
          readinessProbe: {exec: {command: [valkey-cli, ping]}, periodSeconds: 3}
          resources: {limits: {memory: 96Mi}}
  ---
  apiVersion: v1
  kind: Service
  metadata: {name: queue}
  spec:
    selector: {app: queue}
    ports: [{port: 6379}]
  EOF
  kubectl rollout status deploy/queue --timeout=120s
  cat <<'EOF' | kubectl apply -f -
  apiVersion: apps/v1
  kind: Deployment
  metadata: {name: worker}
  spec:
    replicas: 5
    selector:
      matchLabels: {app: worker}
    template:
      metadata:
        labels: {app: worker}
      spec:
        containers:
        - name: app
          image: busybox:1.37
          command: ["sleep", "36000"]
          resources: {limits: {memory: 48Mi}}
  EOF
  kubectl exec deploy/queue -- sh -c 'for i in $(seq 1 42); do valkey-cli LPUSH orders m-$i >/dev/null; done'
  kubectl rollout status deploy/worker --timeout=90s
  cat <<'EOF' | kubectl apply -f -
  apiVersion: autoscaling/v2
  kind: HorizontalPodAutoscaler
  metadata: {name: worker-old}
  spec:
    scaleTargetRef: {apiVersion: apps/v1, kind: Deployment, name: worker}
    minReplicas: 1
    maxReplicas: 1
  ---
  apiVersion: autoscaling/v2
  kind: HorizontalPodAutoscaler
  metadata: {name: keda-hpa-worker}
  spec:
    scaleTargetRef: {apiVersion: apps/v1, kind: Deployment, name: worker}
    minReplicas: 1
    maxReplicas: 5
    metrics:
    - type: External
      external:
        metric: {name: s0-redis-orders}
        target: {type: AverageValue, averageValue: "10"}
  EOF
  sleep 30
```

```task id=pd-drill-keda
title: Keep `worker` at the size the queue asks for
skill: keda
kind: drill
text: |
  Remove whatever pulls `worker` down, keep the HPA that belongs to KEDA, and set the number of replicas that its target of 10 per replica calls for. Nothing serves the external metric here, so that last step is yours.
test: |
  [ "$(kubectl get hpa -o jsonpath='{.items[*].metadata.name}')" = "keda-hpa-worker" ] && [ "$(kubectl get hpa keda-hpa-worker -o jsonpath='{.spec.maxReplicas}')" = "5" ] && [ "$(kubectl get deploy worker -o jsonpath='{.spec.replicas} {.status.readyReplicas}')" = "5 5" ]
hint: |
  1. Where to look: all HPAs, and the events sorted by time.
  2. What to compare: how many autoscalers point at `worker`, and their maximums.
  3. The cause: an old HPA, `worker-old`, is still there with a maximum of 1. Delete it, then scale to `ceil(42 / 10)`.
solution: |
  kubectl delete hpa worker-old
  kubectl scale deploy worker --replicas=5
  kubectl rollout status deploy/worker --timeout=90s
```

```predict
Done, or stuck? Open the diagnosis path. First say which command showed you the cause.
---
`kubectl get events --sort-by=.lastTimestamp` shows `SuccessfulRescale` by `worker-old`: `Current number of replicas above Spec.MaxReplicas`. Both HPAs also warn with `AmbiguousSelector`, which means two of them claim the same pods. A real KEDA rejects this with its admission webhook when you create the `ScaledObject`. To take over an existing HPA instead, KEDA has the annotation `scaledobject.keda.sh/transfer-hpa-ownership`.
```

### Drill 6: Half of the release is missing

The team writes: "We applied `web` and `cache` to the namespace `shop` in the same minute. Both applies succeeded. `cache` runs. `web` has no pod, not even a Pending one."

```setup
title: Drill 6: Half of the release is missing
text: This wipes the cluster, builds the system and breaks it.
button: Break it
reset: true
run: |
  cat <<'EOF' | kubectl apply -f -
  apiVersion: v1
  kind: Namespace
  metadata: {name: shop, labels: {policy: "on"}}
  ---
  apiVersion: admissionregistration.k8s.io/v1
  kind: ValidatingAdmissionPolicy
  metadata: {name: need-tag}
  spec:
    matchConstraints:
      resourceRules:
      - {apiGroups: [""], apiVersions: ["v1"], operations: ["CREATE","UPDATE"], resources: ["pods"]}
    validations:
    - expression: "object.spec.containers.all(c, c.image.matches('^[^/]+:[^/]+$'))"
      message: give every image a tag
  ---
  apiVersion: admissionregistration.k8s.io/v1
  kind: ValidatingAdmissionPolicyBinding
  metadata: {name: need-tag}
  spec:
    policyName: need-tag
    validationActions: [Deny]
    matchResources:
      namespaceSelector:
        matchLabels: {policy: "on"}
  EOF
  sleep 10
  cat <<'EOF' | kubectl apply -f -
  apiVersion: apps/v1
  kind: Deployment
  metadata: {name: web, namespace: shop}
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
  ---
  apiVersion: apps/v1
  kind: Deployment
  metadata: {name: cache, namespace: shop}
  spec:
    replicas: 1
    selector:
      matchLabels: {app: cache}
    template:
      metadata:
        labels: {app: cache}
      spec:
        containers:
        - name: app
          image: nginx:1.31
          resources: {limits: {memory: 48Mi}}
  EOF
```

```task id=pd-drill-policy
title: Fix the rule, not the workload
skill: policy
kind: drill
text: |
  `web` in `shop` must have its pod ready, with the image it has now. The rule must stay and still deny, and it must still refuse an image with no tag.
test: |
  [ "$(kubectl -n shop get deploy web -o jsonpath='{.status.readyReplicas} {.spec.template.spec.containers[0].image}')" = "1 bootcamp/app:v1" ] && kubectl get validatingadmissionpolicybinding need-tag -o jsonpath='{.spec.validationActions}' | grep -q Deny && ! kubectl -n shop run probe --image=nginx --dry-run=server >/dev/null 2>&1 && kubectl -n shop run probe --image=bootcamp/app:v2 --dry-run=server >/dev/null 2>&1
hint: |
  1. Where to look: the events of the ReplicaSet of `web`.
  2. What to compare: the image that was refused and the one that passed, against the expression of the policy.
  3. The cause: the pattern allows no `/` anywhere in the name, so every image from a repository with a path is refused. Ask only for a colon after the last slash, as in [[policy-as-code]]. Then restart `web`, because the controller waits longer after each failure.
solution: |
  kubectl patch validatingadmissionpolicy need-tag --type=json -p '[{"op":"replace","path":"/spec/validations/0/expression","value":"object.spec.containers.all(c, c.image.matches(\":[^/]+$\"))"}]'
  sleep 8
  kubectl -n shop rollout restart deploy/web
  kubectl -n shop rollout status deploy/web --timeout=90s
```

```predict
Done, or stuck? Open the diagnosis path. First say which command showed you the cause.
---
A Deployment with zero pods and no Pending pod means the create was refused: `kubectl -n shop describe replicaset` shows `FailedCreate` with the policy's name. The message asks for a tag, and the image has one, so the rule is wrong, not the workload. `nginx:1.31` passed only because its name has no slash. A rule needs test cases that must pass as well as cases that must fail.
```

### Drill 7: The password that never arrives

On call writes: "The new `api` in `shop` does not start. It waits for the Secret `shop-db`, which our sync controller copies from the store (the namespace `secret-store`)."

```setup
title: Drill 7: The password that never arrives
text: This wipes the cluster, builds the system and breaks it.
button: Break it
reset: true
run: |
  kubectl create namespace secret-store
  kubectl create namespace sync
  kubectl create namespace shop
  kubectl -n secret-store create secret generic shop-db --from-literal=password=example-only
  kubectl -n sync create serviceaccount syncer
  kubectl -n secret-store create role read-shop-db --verb=get --resource=secrets --resource-name=shop-db
  kubectl -n secret-store create rolebinding read-shop-db --role=read-shop-db --serviceaccount=sync:sync
  kubectl -n shop create role write-copies --verb=get,create --resource=secrets
  kubectl -n shop create rolebinding write-copies --role=write-copies --serviceaccount=sync:syncer
  cat <<'EOF' | kubectl apply -f -
  apiVersion: v1
  kind: ConfigMap
  metadata: {name: syncer, namespace: sync}
  data:
    run.sh: |
      token=$(cat /var/run/secrets/kubernetes.io/serviceaccount/token)
      api=https://kubernetes.default.svc
      call() { wget -qO- --no-check-certificate --header "Authorization: Bearer $token" "$@"; }
      while true; do
        if from=$(call $api/api/v1/namespaces/secret-store/secrets/shop-db 2>&1); then
          pass=$(echo "$from" | grep -o '"password": *"[^"]*"' | cut -d'"' -f4)
          if ! call $api/api/v1/namespaces/shop/secrets/shop-db >/dev/null 2>&1; then
            body="{\"metadata\":{\"name\":\"shop-db\",\"labels\":{\"synced-by\":\"syncer\"}},\"data\":{\"password\":\"$pass\"}}"
            call --header "Content-Type: application/json" --post-data "$body" $api/api/v1/namespaces/shop/secrets >/dev/null && echo "created shop/shop-db"
          fi
        else
          echo "cannot read secret-store/shop-db: $from"
        fi
        sleep 5
      done
  ---
  apiVersion: apps/v1
  kind: Deployment
  metadata: {name: syncer, namespace: sync}
  spec:
    selector:
      matchLabels: {app: syncer}
    template:
      metadata:
        labels: {app: syncer}
      spec:
        serviceAccountName: syncer
        containers:
        - name: controller
          image: alpine:3.25
          command: ["sh", "/scripts/run.sh"]
          resources: {limits: {memory: 48Mi}}
          volumeMounts: [{name: scripts, mountPath: /scripts}]
        volumes: [{name: scripts, configMap: {name: syncer}}]
  ---
  apiVersion: apps/v1
  kind: Deployment
  metadata: {name: api, namespace: shop}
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
          image: bootcamp/app:v1
          envFrom: [{secretRef: {name: shop-db}}]
          resources: {limits: {memory: 48Mi}}
  EOF
  kubectl -n sync rollout status deploy/syncer --timeout=90s
```

```task id=pd-drill-addons
title: Let the controller deliver the Secret
skill: addons
kind: drill
text: |
  `api` in `shop` must become ready with a Secret that the controller copied. Give the controller's account no more than it needs.
test: |
  [ "$(kubectl -n shop get secret shop-db -o jsonpath='{.metadata.labels.synced-by}')" = "syncer" ] && [ "$(kubectl -n shop get deploy api -o jsonpath='{.status.readyReplicas}')" = "1" ] && kubectl -n secret-store get secret shop-db --as=system:serviceaccount:sync:syncer >/dev/null 2>&1 && ! kubectl get secrets -A --as=system:serviceaccount:sync:syncer >/dev/null 2>&1
hint: |
  1. Where to look: the pod of `api`, then the log of the controller.
  2. What to compare: the ServiceAccount that the controller's pod uses, with the subject of the RoleBinding in `secret-store`.
  3. The cause: the binding names the account `sync`, but the pod runs as `syncer`, so the store answers 403. Correct the subject of the binding.
solution: |
  kubectl -n secret-store delete rolebinding read-shop-db
  kubectl -n secret-store create rolebinding read-shop-db --role=read-shop-db --serviceaccount=sync:syncer
  kubectl -n shop rollout status deploy/api --timeout=90s
```

```predict
Done, or stuck? Open the diagnosis path. First say which command showed you the cause.
---
The pod of `api` shows `CreateContainerConfigError`: the Secret is not there. The Secret is the controller's job, and `kubectl -n sync logs deploy/syncer` says `403 Forbidden`. `kubectl -n secret-store get rolebinding read-shop-db -o yaml` shows a subject that no pod uses. Kubernetes accepts a binding for an account that does not exist, without a word. With External Secrets the same fault shows as a `SecretStore` or `ExternalSecret` that is not Ready.
```

### Drill 8: The job that does its work and never ends

A colleague writes: "Since we added the proxy to the `export` Job, it never completes. The export itself is fine: I can see the answer in the log." The Job calls the Service `ledger` through an outgoing proxy, as in [[service-mesh]]. Its file is `export.yaml`.

```setup
title: Drill 8: The job that does its work and never ends
text: This wipes the cluster, builds the system and breaks it.
button: Break it
reset: true
run: |
  cat <<'EOF' | kubectl apply -f -
  apiVersion: v1
  kind: ConfigMap
  metadata: {name: outbound}
  data:
    default.conf: |
      server {
        listen 127.0.0.1:15001;
        location / { proxy_pass http://ledger; }
      }
  ---
  apiVersion: apps/v1
  kind: Deployment
  metadata: {name: ledger}
  spec:
    replicas: 1
    selector:
      matchLabels: {app: ledger}
    template:
      metadata:
        labels: {app: ledger}
      spec:
        containers:
        - name: app
          image: bootcamp/app:v1
          resources: {limits: {memory: 48Mi}}
  ---
  apiVersion: v1
  kind: Service
  metadata: {name: ledger}
  spec:
    selector: {app: ledger}
    ports: [{port: 80, targetPort: 8080}]
  EOF
  kubectl rollout status deploy/ledger --timeout=90s
  cat > /root/export.yaml <<'EOF'
  apiVersion: batch/v1
  kind: Job
  metadata: {name: export}
  spec:
    template:
      spec:
        restartPolicy: Never
        containers:
        - name: export
          image: busybox:1.37
          command: ["sh", "-c", "until wget -qO- http://127.0.0.1:15001/; do sleep 1; done"]
          resources: {limits: {memory: 48Mi}}
        - name: proxy
          image: nginx:1.31
          resources: {limits: {memory: 48Mi}}
          volumeMounts: [{name: config, mountPath: /etc/nginx/conf.d}]
        volumes: [{name: config, configMap: {name: outbound}}]
  EOF
  kubectl apply -f /root/export.yaml
```

```task id=pd-drill-mesh
title: Make the Job complete, still through the proxy
skill: mesh
kind: drill
text: |
  A Job named `export` must complete, its log must show the answer of `ledger`, and it must still call through the proxy container.
test: |
  [ "$(kubectl get job export -o jsonpath='{.status.succeeded}')" = "1" ] && [ "$(kubectl get job export -o jsonpath='{.spec.template.spec.initContainers[?(@.name=="proxy")].restartPolicy}')" = "Always" ] && kubectl logs job/export -c export | grep -q 'Hello from ledger'
hint: |
  1. Where to look: the READY and STATUS columns of the Job's pod, and the state of each container in `kubectl describe pod`.
  2. What to compare: which container has finished, and which is still running.
  3. The cause: the proxy is an ordinary container, and a Job waits for all of those. Make it a native sidecar. A Job's pod template cannot be changed, so delete the Job first.
solution: |
  kubectl delete job export
  printf '%s\n' 'apiVersion: batch/v1' 'kind: Job' 'metadata: {name: export}' 'spec:' '  template:' '    spec:' '      restartPolicy: Never' '      initContainers:' '      - name: proxy' '        image: nginx:1.31' '        restartPolicy: Always' '        resources: {limits: {memory: 48Mi}}' '        volumeMounts: [{name: config, mountPath: /etc/nginx/conf.d}]' '      containers:' '      - name: export' '        image: busybox:1.37' '        command: ["sh", "-c", "until wget -qO- http://127.0.0.1:15001/; do sleep 1; done"]' '        resources: {limits: {memory: 48Mi}}' '      volumes: [{name: config, configMap: {name: outbound}}]' > export.yaml
  kubectl apply -f export.yaml
  kubectl wait --for=condition=Complete job/export --timeout=90s
```

```predict
Done, or stuck? Open the diagnosis path. First say which command showed you the cause.
---
The pod shows `1/2` and `NotReady`: the `export` container ended with exit code 0, and `proxy` runs on for ever. A native sidecar (an init container with `restartPolicy: Always`) is stopped by Kubernetes when the ordinary containers have finished. Current Istio and Linkerd inject their proxies this way, so this fault tells you that something switched that off, or that someone added a sidecar by hand.
```

## What to remember

- A custom object that does nothing and says nothing points at its controller: is it running, what does it watch, and what may it do?
- A healthy controller pod proves only that the program runs. Its log says what it sees.
- One object, one owner. Two applications or two autoscalers on one thing undo each other.
- A check is only as good as what it measures. Make sure it can fail.
- A Deployment with no pods and no Pending pod was refused: read the events of the ReplicaSet.
- A rule can be wrong too. Test it with examples that must pass and examples that must fail.
- A placeholder or a sidecar must give way at the right moment: check priority and container type.
- After the repair, prove the symptom is gone, not only that the command succeeded.

## Go deeper

- [Argo CD: getting started](https://argo-cd.readthedocs.io/en/stable/getting_started/): the project's own walkthrough; install it on a local cluster and break its sample application.
- [Argo Rollouts: getting started](https://argo-rollouts.readthedocs.io/en/stable/getting-started/): the project's tutorial, where you promote and abort a real canary.
- [Karpenter: getting started](https://karpenter.sh/docs/getting-started/getting-started-with-karpenter/): the official guide to a real installation on AWS. It needs an account and costs money.
- [KEDA samples](https://github.com/kedacore/samples): the project's collection of community examples; pick one for an event source you use and run it on a local cluster.
- [Kyverno scenarios on Killercoda](https://killercoda.com/kyverno): free browser labs with a real policy engine.
- [Istio ambient mode: getting started](https://istio.io/latest/docs/ambient/getting-started/): the project's walkthrough from install to waypoints with a sample application.
