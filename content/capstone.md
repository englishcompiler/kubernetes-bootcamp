---
summary: Show what you can do without notes, by repairing a broken system and building one from a written specification.
time: 2 h
skills: troubleshooting
---

This is the final assessment. It uses the whole course: one system with several faults at once, and one system that you build from a description. Nothing here teaches. It shows you what you can do on your own.

## The rules

- No notes, no earlier chapters, no hints. `kubectl explain` and `kubectl <command> --help` are allowed: they are part of the job.
- Each hint and solution is folded under its task. A task you solved after opening one does not count: repeat it on another day.
- Part A and Part B each have their own button that prepares the cluster. It wipes the cluster, so finish and check Part A before you start Part B.
- Every task is checked against your cluster. Press **Check my cluster** after each one.
- Take about 90 minutes for Part A and 25 for Part B. Stopping and coming back is allowed; the cluster does not survive a page reload.

```mermaid
flowchart LR
  a["Part A: 12 faults and requests in one system"] --> b["Part B: build from a specification"] --> p["Read your skill map"]
```

## Part A: the system you inherit

You are handed the namespace `final`. Some things in it are broken, and some things are missing. The faults are independent: fix them in any order.

```mermaid
flowchart TD
  ns["namespace final"] --> w["web and its Service"]
  ns --> t["thumbs, mailer"]
  ns --> s["shop: blue and green"]
  ns --> o["report, audit: single pods"]
  ns --> m["six ConfigMaps"]
  ns --> l["ledger: not built yet"]
```

First look around, with `kubectl get all,configmaps -n final` and the **Visualize** tab. The pod `client` is yours for calling things from inside the cluster.

```setup
title: "Part A: build the system"
text: This wipes the cluster, creates the namespace final and saves the folder base in your terminal.
button: Prepare Part A
reset: true
run: |
  kubectl create namespace final
  kubectl apply -f - <<'EOF'
  apiVersion: v1
  kind: ConfigMap
  metadata:
    name: mailer-manifest
    namespace: final
  data:
    mailer.yaml: |
      apiVersion: apps/v1
      kind: Deployment
      metadata:
        name: mailer
        namespace: final
      spec:
        replica: 2
        selector:
          matchLabels:
            app: mailer
        template:
          metadata:
            labels:
              app: mailer
          spec:
            containers:
            - name: app
              image: bootcamp/app:v1
              port:
              - containerPort: 8080
              readinessProbe:
                httpget:
                  path: /readyz
                  port: 8080
              resources:
                limit:
                  memory: 48Mi
  ---
  apiVersion: apps/v1
  kind: Deployment
  metadata:
    name: web
    namespace: final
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
              memory: 48Mi
  ---
  apiVersion: v1
  kind: Service
  metadata:
    name: web
    namespace: final
  spec:
    selector:
      app: web
    ports:
    - port: 8000
      targetPort: 8080
  ---
  apiVersion: apps/v1
  kind: Deployment
  metadata:
    name: thumbs
    namespace: final
  spec:
    replicas: 1
    selector:
      matchLabels: {app: thumbs}
    template:
      metadata:
        labels: {app: thumbs}
      spec:
        containers:
        - name: app
          image: bootcamp/app:v1-typo
          resources:
            limits:
              memory: 32Mi
  ---
  apiVersion: v1
  kind: ConfigMap
  metadata:
    name: report-script
    namespace: final
  data:
    report.sh: |
      #!/bin/sh
      echo "running as uid $(id -u)"
      echo "report done"
  ---
  apiVersion: v1
  kind: Pod
  metadata:
    name: report
    namespace: final
  spec:
    restartPolicy: Never
    containers:
    - name: report
      image: busybox:1.37
      command: ["sh", "-c", "/scripts/report.sh"]
      resources:
        limits:
          memory: 48Mi
      volumeMounts:
      - name: scripts
        mountPath: /scripts
    volumes:
    - name: scripts
      configMap:
        name: report-script
  ---
  apiVersion: v1
  kind: Pod
  metadata:
    name: audit
    namespace: final
    labels:
      app: audit
  spec:
    schedulerName: reporting-scheduler
    containers:
    - name: audit
      image: busybox:1.37
      command: ["sleep", "86400"]
      resources:
        limits:
          memory: 48Mi
  ---
  apiVersion: v1
  kind: ConfigMap
  metadata:
    name: billing
    namespace: final
    labels:
      tier: backend
      env: prod
  ---
  apiVersion: v1
  kind: ConfigMap
  metadata:
    name: orders
    namespace: final
    labels:
      tier: backend
      env: prod
  ---
  apiVersion: v1
  kind: ConfigMap
  metadata:
    name: search
    namespace: final
    labels:
      tier: backend
      env: prod
  ---
  apiVersion: v1
  kind: ConfigMap
  metadata:
    name: sandbox
    namespace: final
    labels:
      tier: backend
      env: dev
  ---
  apiVersion: v1
  kind: ConfigMap
  metadata:
    name: landing
    namespace: final
    labels:
      tier: frontend
      env: prod
  ---
  apiVersion: v1
  kind: ConfigMap
  metadata:
    name: docs
    namespace: final
    labels:
      tier: frontend
      env: prod
  ---
  apiVersion: apps/v1
  kind: Deployment
  metadata:
    name: shop-blue
    namespace: final
  spec:
    replicas: 1
    selector:
      matchLabels: {app: shop, version: blue}
    template:
      metadata:
        labels: {app: shop, version: blue}
      spec:
        containers:
        - name: app
          image: bootcamp/app:v1
          resources:
            limits:
              memory: 48Mi
  ---
  apiVersion: apps/v1
  kind: Deployment
  metadata:
    name: shop-green
    namespace: final
  spec:
    replicas: 1
    selector:
      matchLabels: {app: shop, version: green}
    template:
      metadata:
        labels: {app: shop, version: green}
      spec:
        containers:
        - name: app
          image: bootcamp/app:v2
          resources:
            limits:
              memory: 48Mi
  ---
  apiVersion: v1
  kind: Service
  metadata:
    name: shop
    namespace: final
  spec:
    selector:
      app: shop
      version: blue
    ports:
    - port: 80
      targetPort: 8080
  EOF
  kubectl -n final run client --image=busybox:1.37 -- sleep 86400
  kubectl -n final wait --for=condition=Ready pod/client --timeout=90s
```

The three files below are saved in your terminal for one of the tasks. Leave them as they are.

```yaml file=base/status.yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: status
  labels:
    part: status-page
spec:
  selector:
    matchLabels:
      app: status
  template:
    metadata:
      labels:
        app: status
    spec:
      containers:
      - name: app
        image: bootcamp/app:v1
        resources:
          limits:
            memory: 48Mi
```

```yaml file=base/service.yaml
apiVersion: v1
kind: Service
metadata:
  name: status
spec:
  selector:
    app: status
  ports:
  - port: 80
    targetPort: 8080
```

```yaml file=base/kustomization.yaml
resources:
- status.yaml
- service.yaml
```

```task id=final-network
title: Callers cannot reach `web` on port 80
skill: network-basics
kind: drill
text: |
  Other programs call `http://web`, with no port in the address. Make that work from the pod `client` in `final`.
test: |
  kubectl -n final exec client -- wget -qO- -T 3 http://web | grep -q "Hello from web-" 
hint: |
  Which port does an `http://` address use, and which port does the Service listen on?
solution: |
  kubectl -n final patch svc web --type=json -p '[{"op":"replace","path":"/spec/ports/0/port","value":80}]'
```

```task id=final-containers
title: `thumbs` does not run
skill: containers
kind: drill
text: |
  The Deployment `thumbs` must run the image `bootcamp/app:v1`. While it works it holds 120 MiB of memory, so give it a suitable memory limit. Then prove it: inside the new pod, request `http://127.0.0.1:8080/admin/hog?mb=120`.
test: |
  [ "$(kubectl -n final get deploy thumbs -o jsonpath='{.spec.template.spec.containers[0].image}/{.status.readyReplicas}/{.status.updatedReplicas}/{.status.replicas}')" = "bootcamp/app:v1/1/1/1" ] && [ -n "$(kubectl -n final get deploy thumbs -o jsonpath='{.spec.template.spec.containers[0].resources.limits.memory}')" ] && kubectl -n final logs deploy/thumbs | grep -q "holding 120 MiB now" 
hint: |
  `kubectl set image` and `kubectl set resources`. `kubectl exec` runs `wget` inside the pod.
solution: |
  kubectl -n final set image deploy/thumbs app=bootcamp/app:v1
  kubectl -n final set resources deploy thumbs --limits=memory=256Mi
  kubectl -n final rollout status deploy/thumbs --timeout=90s
  kubectl -n final exec deploy/thumbs -- wget -qO- 'http://127.0.0.1:8080/admin/hog?mb=120' 
```

```task id=final-linux
title: The report pod fails
skill: linux
kind: drill
text: |
  The pod `report` must finish successfully (exit code 0), and its script must run as user id `10001`. Keep the script in the ConfigMap `report-script`, mounted into the pod. Keep the pod's name.
test: |
  [ "$(kubectl -n final get pod report -o jsonpath='{.status.phase}/{.spec.volumes[0].configMap.name}')" = "Succeeded/report-script" ] && kubectl -n final logs report | grep -q "running as uid 10001" && kubectl -n final logs report | grep -q "report done" 
hint: |
  Read the exit code. Then ask what permissions a file from a ConfigMap has, and how a script can run without permission to execute.
solution: |
  kubectl -n final delete pod report
  printf 'apiVersion: v1\nkind: Pod\nmetadata: {name: report, namespace: final}\nspec:\n  restartPolicy: Never\n  securityContext: {runAsUser: 10001}\n  containers:\n  - name: report\n    image: busybox:1.37\n    command: [sh, /scripts/report.sh]\n    resources: {limits: {memory: 48Mi}}\n    volumeMounts: [{name: scripts, mountPath: /scripts}]\n  volumes:\n  - name: scripts\n    configMap: {name: report-script}\n' | kubectl apply -f -
```

```task id=final-api
title: The manifest that the API server rejects
skill: api
kind: drill
text: |
  The ConfigMap `mailer-manifest` holds a Deployment manifest in its key `mailer.yaml`. It contains mistakes. Save it to a file, correct it, and apply it. The result must be what its author meant.
test: |
  [ "$(kubectl -n final get deploy mailer -o jsonpath='{.spec.replicas}/{.status.readyReplicas}')" = "2/2" ] && [ "$(kubectl -n final get deploy mailer -o jsonpath='{.spec.template.spec.containers[0].ports[0].containerPort}/{.spec.template.spec.containers[0].readinessProbe.httpGet.path}/{.spec.template.spec.containers[0].resources.limits.memory}')" = "8080//readyz/48Mi" ]
hint: |
  `kubectl get configmap mailer-manifest -n final -o jsonpath='{.data.mailer\\.yaml}' > mailer.yaml`. The error from `apply` names each unknown field, and `kubectl explain deployment.spec` lists the real ones.
solution: |
  printf 'apiVersion: apps/v1\nkind: Deployment\nmetadata: {name: mailer, namespace: final}\nspec:\n  replicas: 2\n  selector: {matchLabels: {app: mailer}}\n  template:\n    metadata: {labels: {app: mailer}}\n    spec:\n      containers:\n      - name: app\n        image: bootcamp/app:v1\n        ports: [{containerPort: 8080}]\n        readinessProbe: {httpGet: {path: /readyz, port: 8080}}\n        resources: {limits: {memory: 48Mi}}\n' > mailer.yaml
  kubectl apply -f mailer.yaml
```

```task id=final-architecture
title: A pod that nothing picks up
skill: architecture
kind: drill
text: |
  The pod `audit` has been waiting since the start, with no events at all. Make it run. Keep its name and image.
test: |
  [ "$(kubectl -n final get pod audit -o jsonpath='{.status.phase}/{.spec.schedulerName}/{.spec.containers[0].image}')" = "Running/default-scheduler/busybox:1.37" ]
hint: |
  Which component gives a pod its node, and how does it know that a pod is its job?
solution: |
  kubectl -n final delete pod audit
  kubectl -n final run audit --image=busybox:1.37 --labels=app=audit -- sleep 86400
  kubectl -n final wait --for=condition=Ready pod/audit --timeout=90s
```

```task id=final-kubectl
title: Mark the production back end
skill: kubectl
kind: drill
text: |
  Add the annotation `owner=platform` to every ConfigMap in `final` that has both labels `tier=backend` and `env=prod`, and to no other ConfigMap. Use one command.
test: |
  [ "$(kubectl -n final get configmaps -l tier=backend,env=prod -o jsonpath='{range .items[*]}{.metadata.annotations.owner}{"\n"}{end}' | grep -c '^platform$')" = "3" ] && [ "$(kubectl -n final get configmaps -o jsonpath='{range .items[*]}{.metadata.annotations.owner}{"\n"}{end}' | grep -c .)" = "3" ]
hint: |
  `-l` takes several labels, separated by commas. `kubectl annotate` accepts `-l` too.
solution: |
  kubectl -n final annotate configmaps -l tier=backend,env=prod owner=platform
```

```task id=final-autoscaling
title: Let `web` scale with load
skill: autoscaling
kind: drill
text: |
  Create a HorizontalPodAutoscaler called `web` that keeps between 2 and 5 pods of the Deployment `web`, aiming at an average CPU use of 60%. Make sure the autoscaler has what it needs to calculate that percentage. (The browser cluster has no metrics, so the current value stays unknown.)
test: |
  [ "$(kubectl -n final get hpa web -o jsonpath='{.spec.scaleTargetRef.kind}/{.spec.scaleTargetRef.name}/{.spec.minReplicas}/{.spec.maxReplicas}/{.spec.metrics[0].resource.name}/{.spec.metrics[0].resource.target.averageUtilization}')" = "Deployment/web/2/5/cpu/60" ] && [ -n "$(kubectl -n final get deploy web -o jsonpath='{.spec.template.spec.containers[0].resources.requests.cpu}')" ] && [ "$(kubectl -n final get deploy web -o jsonpath='{.status.readyReplicas}/{.status.updatedReplicas}')" = "2/2" ]
hint: |
  A percentage of what? Look at [[autoscaling]].
solution: |
  kubectl -n final set resources deploy web --requests=cpu=100m
  kubectl -n final autoscale deploy web --name=web --min=2 --max=5 --cpu=60%
  kubectl -n final rollout status deploy/web --timeout=90s
```

```task id=final-ingress
title: Publish `web` under a host name
skill: ingress
kind: drill
text: |
  Create an Ingress called `web` that sends requests for the host `shop.example.com`, any path starting with `/`, to the Service `web` on port 80. (No Ingress controller runs here, so only the object is checked.)
test: |
  [ "$(kubectl -n final get ingress web -o jsonpath='{.spec.rules[0].host} {.spec.rules[0].http.paths[0].path} {.spec.rules[0].http.paths[0].pathType} {.spec.rules[0].http.paths[0].backend.service.name} {.spec.rules[0].http.paths[0].backend.service.port.number}')" = "shop.example.com / Prefix web 80" ]
hint: |
  `kubectl create ingress --help`. A `*` at the end of a rule's path means a prefix.
solution: |
  kubectl -n final create ingress web --rule='shop.example.com/*=web:80'
```

```task id=final-kustomize
title: Deploy the base through an overlay
skill: kustomize
kind: drill
text: |
  The folder `base` in your terminal holds a small application, `status`. Without changing any file in `base`, deploy it into `final` with the name prefix `public-` and two replicas, using an overlay you write.
test: |
  [ "$(kubectl -n final get deploy public-status -o jsonpath='{.spec.replicas}/{.status.readyReplicas}/{.metadata.labels.part}')" = "2/2/status-page" ] && kubectl -n final get svc public-status && ! kubectl -n final get deploy status
hint: |
  An overlay is a `kustomization.yaml` with `resources: [../base]`, plus `namespace`, `namePrefix` and `replicas`.
solution: |
  mkdir -p overlay
  printf 'resources:\n- ../base\nnamespace: final\nnamePrefix: public-\nreplicas:\n- name: status\n  count: 2\n' > overlay/kustomization.yaml
  kubectl apply -k overlay
  kubectl -n final rollout status deploy/public-status --timeout=90s
```

```task id=final-releases
title: Switch `shop` to the new version
skill: releases
kind: drill
text: |
  `shop-blue` serves version v1 through the Service `shop`. `shop-green` runs v2 and waits. Do a blue-green switch: all traffic of `shop` goes to green, and blue stays running so that you can switch back at once.
test: |
  [ "$(kubectl -n final get svc shop -o jsonpath='{.spec.selector.version}/{.spec.selector.app}')" = "green/shop" ] && [ "$(kubectl -n final get deploy shop-blue -o jsonpath='{.status.readyReplicas}')" = "1" ] && [ "$(kubectl -n final get deploy shop-green -o jsonpath='{.status.readyReplicas}')" = "1" ] && kubectl -n final exec client -- wget -qO- -T 3 http://shop | grep -q "version v2" 
hint: |
  What decides which pods a Service sends to?
solution: |
  kubectl -n final patch svc shop -p '{"spec":{"selector":{"version":"green"}}}'
```

```task id=final-operators
title: Teach the API a new kind
skill: operators
kind: drill
text: |
  Create a CustomResourceDefinition for the kind `Backup` in the group `ops.example.com`, version `v1`, plural `backups`, namespaced. Its `spec.schedule` is a required string: the API server must reject a Backup without it. Then create one valid Backup called `nightly` in `final`.
test: |
  [ -n "$(kubectl -n final get backups.ops.example.com nightly -o jsonpath='{.spec.schedule}')" ] && printf 'apiVersion: ops.example.com/v1\nkind: Backup\nmetadata: {name: probe-empty, namespace: final}\nspec: {}\n' | kubectl create --dry-run=server -f - 2>&1 | grep -q "spec.schedule" && printf 'apiVersion: ops.example.com/v1\nkind: Backup\nmetadata: {name: probe-nospec, namespace: final}\n' | kubectl create --dry-run=server -f - 2>&1 | grep -q "Required value" 
hint: |
  [[operators-crds]] shows the shape. `required:` appears at two levels: `spec` at the top, and `schedule` inside `spec`.
solution: |
  printf 'apiVersion: apiextensions.k8s.io/v1\nkind: CustomResourceDefinition\nmetadata: {name: backups.ops.example.com}\nspec:\n  group: ops.example.com\n  scope: Namespaced\n  names: {kind: Backup, plural: backups, singular: backup}\n  versions:\n  - name: v1\n    served: true\n    storage: true\n    schema:\n      openAPIV3Schema:\n        type: object\n        required: [spec]\n        properties:\n          spec:\n            type: object\n            required: [schedule]\n            properties:\n              schedule: {type: string}\n' | kubectl apply -f -
  kubectl wait --for=condition=Established crd/backups.ops.example.com --timeout=60s
  printf 'apiVersion: ops.example.com/v1\nkind: Backup\nmetadata: {name: nightly, namespace: final}\nspec: {schedule: "0 2 * * *"}\n' | kubectl apply -f -
```

```task id=final-data
title: A ledger that does not forget
skill: data
kind: drill
text: |
  Run Valkey as a StatefulSet called `ledger` in `final`, one replica, with a volume claim template called `data` mounted at `/data`. It must not lose a write when its pod is deleted. Then:

  1. set the key `balance` to `42`;
  2. record the pod's UID in the annotation `first-uid` on the StatefulSet;
  3. delete the pod, and check that the key is still there in the new one.
test: |
  u=$(kubectl -n final get sts ledger -o jsonpath='{.metadata.annotations.first-uid}') && [ -n "$u" ] && [ "$u" != "$(kubectl -n final get pod ledger-0 -o jsonpath='{.metadata.uid}')" ] && [ "$(kubectl -n final get pvc data-ledger-0 -o jsonpath='{.status.phase}')" = "Bound" ] && [ "$(kubectl -n final exec ledger-0 -- valkey-cli get balance)" = "42" ]
hint: |
  Valkey keeps data in memory. Without a setting, a pod that disappears at once takes recent writes with it. See [[data-services]]. The UID is `.metadata.uid` of the pod.
solution: |
  printf 'apiVersion: apps/v1\nkind: StatefulSet\nmetadata: {name: ledger, namespace: final}\nspec:\n  serviceName: ledger\n  replicas: 1\n  selector: {matchLabels: {app: ledger}}\n  template:\n    metadata: {labels: {app: ledger}}\n    spec:\n      containers:\n      - name: valkey\n        image: valkey/valkey:9\n        args: [valkey-server, --appendonly, "yes", --appendfsync, always]\n        resources: {limits: {memory: 96Mi}}\n        volumeMounts: [{name: data, mountPath: /data}]\n  volumeClaimTemplates:\n  - metadata: {name: data}\n    spec: {accessModes: [ReadWriteOnce], resources: {requests: {storage: 100Mi}}}\n' | kubectl apply -f -
  kubectl -n final rollout status sts/ledger --timeout=120s
  kubectl -n final exec ledger-0 -- valkey-cli set balance 42
  kubectl -n final annotate sts ledger first-uid=$(kubectl -n final get pod ledger-0 -o jsonpath='{.metadata.uid}')
  kubectl -n final delete pod ledger-0
  kubectl -n final rollout status sts/ledger --timeout=120s
  kubectl -n final wait --for=condition=Ready pod/ledger-0 --timeout=90s
```

## Part B: build from a specification

Start from an empty cluster and build this. The specification says what must be true, not which commands to type.

```setup
title: "Part B: start empty"
text: This wipes the cluster, including your work of Part A.
button: Prepare Part B
reset: true
```

| # | Requirement |
|---|---|
| 1 | A namespace `launch` holds everything below. |
| 2 | A ConfigMap `site` has the key `message` with the value `open for business`. |
| 3 | A Deployment `front` runs two ready copies of `bootcamp/app:v1`, and takes its `MESSAGE` variable from that key. |
| 4 | Traffic only goes to a copy that says it is ready (`/readyz`), and a stuck copy is restarted (`/healthz`). The app listens on 8080. |
| 5 | The scheduler reserves CPU for it, and a memory limit protects the node. |
| 6 | It runs as its own ServiceAccount `front`, and no API token is mounted through that account. |
| 7 | A Service `front` offers it on port 80. |
| 8 | A planned node drain can never take down both copies: a PodDisruptionBudget `front` keeps one available. |
| 9 | Only pods with the label `role=caller` can reach it. Create a long-running busybox pod `caller` with that label, and one called `stranger` without it, to prove both sides. |

```mermaid
flowchart LR
  caller["pod caller"] -->|allowed| svc[Service front]
  stranger["pod stranger"] -.->|blocked| svc
  svc --> pods["front: 2 pods"]
  cm[ConfigMap site] --> pods
```

```task id=final-build
title: Build the system to the specification
skill: troubleshooting
kind: drill
text: |
  Everything in the specification above, in the namespace `launch`. One check tests all of it. If it fails, find the unmet line yourself: test each point the way a user or an auditor would.
test: |
  [ "$(kubectl -n launch get deploy front -o jsonpath='{.spec.replicas}/{.status.readyReplicas}/{.status.updatedReplicas}/{.spec.template.spec.containers[0].image}')" = "2/2/2/bootcamp/app:v1" ] &&
  [ "$(kubectl -n launch get deploy front -o jsonpath='{.spec.template.spec.containers[0].readinessProbe.httpGet.path}{.spec.template.spec.containers[0].livenessProbe.httpGet.path}')" = "/readyz/healthz" ] &&
  [ -n "$(kubectl -n launch get deploy front -o jsonpath='{.spec.template.spec.containers[0].resources.requests.cpu}')" ] &&
  [ -n "$(kubectl -n launch get deploy front -o jsonpath='{.spec.template.spec.containers[0].resources.limits.memory}')" ] &&
  [ "$(kubectl -n launch get deploy front -o jsonpath='{.spec.template.spec.serviceAccountName}')" = "front" ] &&
  [ "$(kubectl -n launch get serviceaccount front -o jsonpath='{.automountServiceAccountToken}')" = "false" ] &&
  [ "$(kubectl -n launch get pdb front -o jsonpath='{.spec.minAvailable}/{.status.currentHealthy}')" = "1/2" ] &&
  [ "$(kubectl -n launch get configmap site -o jsonpath='{.data.message}')" = "open for business" ] &&
  kubectl -n launch get deploy front -o jsonpath='{.spec.template.spec.containers[0].env[?(@.name=="MESSAGE")].valueFrom.configMapKeyRef.name}' | grep -q site &&
  kubectl -n launch exec caller -- wget -qO- -T 3 http://front | grep -q "message: open for business" &&
  kubectl -n launch get pod stranger &&
  ! kubectl -n launch exec stranger -- wget -qO- -T 3 http://front
hint: |
  Work down the list, one object per line. For the last lines: create the two pods first, then the policy, and test from both.
solution: |
  kubectl create namespace launch
  kubectl -n launch create configmap site --from-literal=message='open for business'
  printf 'apiVersion: v1\nkind: ServiceAccount\nmetadata: {name: front, namespace: launch}\nautomountServiceAccountToken: false\n---\napiVersion: apps/v1\nkind: Deployment\nmetadata: {name: front, namespace: launch}\nspec:\n  replicas: 2\n  selector: {matchLabels: {app: front}}\n  template:\n    metadata: {labels: {app: front}}\n    spec:\n      serviceAccountName: front\n      containers:\n      - name: app\n        image: bootcamp/app:v1\n        env: [{name: MESSAGE, valueFrom: {configMapKeyRef: {name: site, key: message}}}]\n        readinessProbe: {httpGet: {path: /readyz, port: 8080}}\n        livenessProbe: {httpGet: {path: /healthz, port: 8080}}\n        resources: {requests: {cpu: 50m, memory: 32Mi}, limits: {memory: 48Mi}}\n---\napiVersion: v1\nkind: Service\nmetadata: {name: front, namespace: launch}\nspec:\n  selector: {app: front}\n  ports: [{port: 80, targetPort: 8080}]\n---\napiVersion: networking.k8s.io/v1\nkind: NetworkPolicy\nmetadata: {name: front, namespace: launch}\nspec:\n  podSelector: {matchLabels: {app: front}}\n  policyTypes: [Ingress]\n  ingress:\n  - from: [{podSelector: {matchLabels: {role: caller}}}]\n    ports: [{port: 8080}]\n' | kubectl apply -f -
  kubectl -n launch create pdb front --selector=app=front --min-available=1
  kubectl -n launch run caller --image=busybox:1.37 --labels=role=caller -- sleep 86400
  kubectl -n launch run stranger --image=busybox:1.37 -- sleep 86400
  kubectl -n launch rollout status deploy/front --timeout=90s
  kubectl -n launch wait --for=condition=Ready pod/caller pod/stranger --timeout=90s
```

## Reading your result

Open the [[progress|skill map]]. A drill task you passed raises its skill to the highest level, 5. That level means: you did it from the symptom or the requirement, with no instructions.

Be strict with yourself where the page cannot be:

| How you solved it | What it means | What to do |
|---|---|---|
| No hint, no notes | You own this skill | Repeat the task in a few weeks |
| With `--help` or `explain` | Also good: that is how the job is done | Nothing |
| After a hint | You recognise it but cannot yet recall it | Repeat in two days |
| After the solution | Not yet | Reread the chapter, then redo the task from an empty cluster |

A skill that is not on this assessment list shows only the level it reached in its own chapters and in the [[break-fix-drills]].

## What to study next

- Repeat on a real cluster. Create one with `kind create cluster` on Docker Desktop, and build the [[project-shop|shop project]] again with an Ingress controller and metrics.
- Practise the weakest row of your skill map first, not the chapter you like most.
- Learn the delivery tools on a real repository: [[helm]], [[gitops]], [[ci-pipelines]].
- Run an imaginary incident: break something for a friend, and write the report afterwards ([[incidents]]).
- Take over a system you did not build, using [[taking-over]].
- If you want a certificate, the official exams are described on [kubernetes.io](https://kubernetes.io/training/).

## Go deeper

- [CNCF exam curricula](https://github.com/cncf/curriculum): the official domains and weights of CKA, CKAD, CKS and the other exams. Use it to find gaps.
- [Certified Kubernetes Administrator](https://training.linuxfoundation.org/training/certification/certified-kubernetes-administrator-cka/): the Linux Foundation's page for the CKA exam; paid.
- [Certified Kubernetes Application Developer](https://training.linuxfoundation.org/training/certification/certified-kubernetes-application-developer-ckad/): the page for the CKAD exam; paid.
- [Killer Shell exam simulators](https://killer.sh/): timed practice exams with solutions; paid, and two sessions come with a Linux Foundation exam purchase.
- [kubectl quick reference](https://kubernetes.io/docs/reference/kubectl/quick-reference/): the Kubernetes documentation. Practise until these commands need no looking up.
- [Kubernetes The Hard Way](https://github.com/kelseyhightower/kubernetes-the-hard-way): Kelsey Hightower's free lab that builds a cluster by hand, a good next project after this assessment.
