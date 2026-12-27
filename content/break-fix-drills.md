---
summary: Repair twelve broken systems, one fault each, using evidence from the cluster.
time: 2 h
skills: troubleshooting
---

Reading about faults is not the same as finding one. In this chapter the cluster is broken for you, twelve times, and you only get what a user would tell you. You work from the symptom to the cause with the tools of the earlier chapters.

## How to work a drill

Press **Break it**. The cluster is wiped, a small system is built, and one fault is put into it. Then work in this order (the full method is in [[troubleshooting]]):

```mermaid
flowchart TD
  s["1. Reproduce the symptom"] --> g["2. get: which object is not as it should be?"]
  g --> d["3. describe and events: what was tried, and why did it fail?"]
  d --> l["4. logs: what does the program say?"]
  l --> c["5. Say the cause in one sentence"]
  c --> f["6. Change one thing"]
  f --> v["7. Prove the symptom is gone"]
```

The one rule: **read before you change**. A change made on a guess destroys evidence, and may add a second fault. If you cannot say what is wrong, you are not ready to fix it.

Which command shows the cause depends on how far the pod got. Look at the diagram before each drill until you no longer need it.

```mermaid
flowchart LR
  q{"Is there a pod?"} -->|no| rs["events of the ReplicaSet or Job"]
  q -->|"yes, Pending"| sch["pod events: scheduler, volumes"]
  q -->|"yes, not starting"| kub["pod events: image, config"]
  q -->|"yes, restarting"| log["exit code and logs"]
  q -->|"yes, but no answer"| net["probes, endpoints, policies"]
```

```sh
kubectl get pods,deploy,svc,pvc,job
kubectl describe pod <name>
kubectl get events --sort-by=.lastTimestamp
kubectl logs <name>
```

The **Visualize** tab in the lab panel is made for this. It shows each object's state, which pods are behind each Service, and, when a Service has none, the reason. Use it to find where to look, then confirm with a command.

Each drill has one hint with three lines: where to look, what to compare, and the cause. Read one line, then try again. Give yourself about eight minutes per drill. A drill that needed the third line is worth repeating in a few days. Some drills take half a minute after **Break it** before the symptom shows.

## Drill 1: The web page is down

A colleague writes: "I started the `web` pod to serve our status page. It never comes up. It shows as running for a split second, then it is gone again, over and over. Other pods can call it at `http://web` when it works."

```setup
title: Drill 1: The web page is down
text: This wipes the cluster, builds the system and breaks it.
button: Break it
reset: true
run: |
  kubectl apply -f - <<'EOF'
  apiVersion: v1
  kind: Pod
  metadata:
    name: web
    labels:
      app: web
  spec:
    containers:
    - name: app
      image: bootcamp/app:v1
      command: ["sh", "-c", "exce /app"]
      resources:
        limits:
          memory: 48Mi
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
  EOF
  kubectl run client --image=busybox:1.37 -- sleep 3600
  kubectl wait --for=condition=Ready pod/client --timeout=90s
```

```task id=drill-pods
title: Make the pod `web` run and answer
skill: pods
kind: drill
text: |
  The pod must be called `web`, run the image `bootcamp/app:v1`, and answer the pod `client` at `http://web`.
test: |
  kubectl exec client -- wget -qO- -T 3 http://web | grep -q "Hello from web | version v1" && [ "$(kubectl get pod web -o jsonpath='{.status.containerStatuses[0].ready}')" = "true" ]
hint: |
  1. Where to look: the container's last state and its logs.
  2. What to compare: the exit code with the meaning of that code, and the command in the pod with the program in the image (`/app`).
  3. The cause: the command has a typo, so the shell finds no such program and exits with code 127. A pod's command cannot be changed: replace the pod.
solution: |
  kubectl delete pod web
  kubectl run web --image=bootcamp/app:v1 --labels=app=web
  kubectl wait --for=condition=Ready pod/web --timeout=90s
```

```predict
Done, or stuck? Open the diagnosis path. First say which command showed you the cause.
---
`kubectl get pod web` shows `CrashLoopBackOff`. `kubectl describe pod web` shows `Exit Code: 127`, and `kubectl logs web` shows `sh: exce: not found`. Exit code 127 means "command not found": the container started, but the thing it was told to run does not exist. 126 would mean found but not allowed to run. Most fields of a running pod are fixed, so you delete it and create a correct one. A Deployment does that for you, which is why real services are not bare pods.
```

## Drill 2: Everything runs, nothing answers

The on-call person reports: "`web` has two pods and both say Running, with no restarts. But every caller of `http://web` gets an error. Nothing in the application log looks wrong."

```setup
title: Drill 2: Everything runs, nothing answers
text: This wipes the cluster, builds the system and breaks it.
button: Break it
reset: true
run: |
  kubectl apply -f - <<'EOF'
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
        - name: app
          image: bootcamp/app:v1
          resources:
            limits:
              memory: 48Mi
          readinessProbe:
            httpGet:
              path: /readyz
              port: 8081
            periodSeconds: 3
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
  EOF
  kubectl run client --image=busybox:1.37 -- sleep 3600
  kubectl wait --for=condition=Ready pod/client --timeout=90s
```

```task id=drill-health
title: Make both pods of `web` ready, with the probe still in place
skill: health
kind: drill
text: |
  `http://web` must answer the pod `client`. Keep a readiness probe on the Deployment: removing it hides the fault and removes the protection.
test: |
  [ "$(kubectl get deploy web -o jsonpath='{.status.readyReplicas}/{.status.updatedReplicas}')" = "2/2" ] && [ "$(kubectl get deploy web -o jsonpath='{.spec.template.spec.containers[0].readinessProbe.httpGet.path}:{.spec.template.spec.containers[0].readinessProbe.httpGet.port}')" = "/readyz:8080" ] && kubectl exec client -- wget -qO- -T 3 http://web | grep -q "Hello from web-" 
hint: |
  1. Where to look: the READY column, then the events of one pod.
  2. What to compare: the port the probe asks, and the port the program listens on (its log says it).
  3. The cause: the readiness probe asks port 8081. The app listens on 8080, so no pod is ever ready and the Service has no endpoints.
solution: |
  kubectl patch deploy web --type=json -p '[{"op":"replace","path":"/spec/template/spec/containers/0/readinessProbe/httpGet/port","value":8080}]'
  kubectl rollout status deploy/web --timeout=90s
```

```predict
Done, or stuck? Open the diagnosis path. First say which command showed you the cause.
---
`Running` only means the process exists. `READY 0/1` is the clue. `kubectl describe pod` shows `Readiness probe failed: ... connection refused`, and `kubectl get endpointslices -l kubernetes.io/service-name=web` shows that no address is ready. The pod log says `listening on :8080`. A failing readiness probe never restarts a pod, so there are no restarts to notice. A failing liveness probe would restart it.
```

## Drill 3: The release that never arrives

The team says: "We released version v2 of `web` a while ago. The command succeeded. Users still see version v1, and our pipeline is still waiting."

```setup
title: Drill 3: The release that never arrives
text: This wipes the cluster, builds the system and breaks it.
button: Break it
reset: true
run: |
  kubectl apply -f - <<'EOF'
  apiVersion: apps/v1
  kind: Deployment
  metadata:
    name: web
  spec:
    replicas: 3
    selector:
      matchLabels:
        app: web
    template:
      metadata:
        labels:
          app: web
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
  spec:
    selector:
      app: web
    ports:
    - port: 80
      targetPort: 8080
  EOF
  kubectl rollout status deploy/web --timeout=90s
  kubectl run client --image=busybox:1.37 -- sleep 3600
  kubectl wait --for=condition=Ready pod/client --timeout=90s
  kubectl set image deploy/web app=bootcamp/app:v9
  kubectl annotate deploy web kubernetes.io/change-cause="release v2" --overwrite
```

```task id=drill-deployments
title: Get version v2 running on all three pods
skill: deployments
kind: drill
text: |
  The team wants `bootcamp/app:v2` on all three replicas of `web`, and no leftover pods from a failed attempt.
test: |
  [ "$(kubectl get deploy web -o jsonpath='{.spec.template.spec.containers[0].image}/{.status.updatedReplicas}/{.status.readyReplicas}/{.status.replicas}')" = "bootcamp/app:v2/3/3/3" ] && kubectl exec client -- wget -qO- -T 3 http://web | grep -q "version v2" 
hint: |
  1. Where to look: the pods of `web`, and the one that is not like the others.
  2. What to compare: the image in the Deployment with the version the team meant.
  3. The cause: the image tag is `v9`, which does not exist. The new pod cannot pull it, so the rollout stops while the old pods keep serving.
solution: |
  kubectl set image deploy/web app=bootcamp/app:v2
  kubectl rollout status deploy/web --timeout=90s
```

```predict
Done, or stuck? Open the diagnosis path. First say which command showed you the cause.
---
`kubectl rollout status deploy/web` hangs, and `kubectl get pods` shows one new pod in `ErrImagePull` or `ImagePullBackOff` next to old pods that are fine. `kubectl describe pod` names the image that could not be pulled. "The command succeeded" only meant that the API server stored the new spec. It says nothing about the result. A rollback (`kubectl rollout undo`) would make the service consistent again, but it would not deliver v2.
```

## Drill 4: The API pods never start

A developer reports: "We added password protection to the cache today. Since then the `api` pods never start. They are not crashing: the program does not even run."

```setup
title: Drill 4: The API pods never start
text: This wipes the cluster, builds the system and breaks it.
button: Break it
reset: true
run: |
  kubectl create secret generic cache-auth --from-literal=redis-password=drill-only-password
  kubectl apply -f - <<'EOF'
  apiVersion: apps/v1
  kind: Deployment
  metadata:
    name: cache
  spec:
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
          args: ["valkey-server", "--requirepass", "drill-only-password"]
          resources:
            limits:
              memory: 96Mi
  ---
  apiVersion: v1
  kind: Service
  metadata:
    name: cache
  spec:
    selector:
      app: cache
    ports:
    - port: 6379
      targetPort: 6379
  ---
  apiVersion: apps/v1
  kind: Deployment
  metadata:
    name: api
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
        - name: app
          image: bootcamp/app:v1
          resources:
            limits:
              memory: 48Mi
          env:
          - name: REDIS_ADDR
            value: cache:6379
          - name: REDIS_PASSWORD
            valueFrom:
              secretKeyRef:
                name: cache-auth
                key: password
  ---
  apiVersion: v1
  kind: Service
  metadata:
    name: api
  spec:
    selector:
      app: api
    ports:
    - port: 80
      targetPort: 8080
  EOF
  kubectl rollout status deploy/cache --timeout=120s
  kubectl run client --image=busybox:1.37 -- sleep 3600
  kubectl wait --for=condition=Ready pod/client --timeout=90s
```

```task id=drill-config
title: Make the API start and count visits
skill: config
kind: drill
text: |
  Both `api` pods must be ready and `http://api/visits` must count, from the pod `client`. The password must still come from the Secret `cache-auth`.
test: |
  [ "$(kubectl get deploy api -o jsonpath='{.status.readyReplicas}/{.status.updatedReplicas}')" = "2/2" ] && [ "$(kubectl get deploy api -o jsonpath='{.spec.template.spec.containers[0].env[?(@.name=="REDIS_PASSWORD")].valueFrom.secretKeyRef.name}')" = "cache-auth" ] && kubectl exec client -- wget -qO- -T 5 http://api/visits | grep -q "visit number" 
hint: |
  1. Where to look: the pod's status column, then its events.
  2. What to compare: the key the Deployment asks for, and the keys the Secret really has.
  3. The cause: the Deployment asks for the key `password`, but the Secret holds the key `redis-password`.
solution: |
  kubectl patch secret cache-auth -p '{"stringData":{"password":"drill-only-password"}}'
  kubectl rollout status deploy/api --timeout=120s
```

```predict
Done, or stuck? Open the diagnosis path. First say which command showed you the cause.
---
The status is `CreateContainerConfigError`: the kubelet could not assemble the container's settings, so there are no logs to read. `kubectl describe pod` says `couldn't find key password in Secret default/cache-auth`. `kubectl describe secret cache-auth` lists the key names without printing the values. You can fix either side. Adding the key to the Secret needs no new pods, because the kubelet keeps retrying.
```

## Drill 5: The report kills the server

An analyst complains: "Every time I run the monthly report, the connection drops, and `web` restarts. The report is one request from the `client` pod: `wget -qO- 'http://web/admin/hog?mb=150'`. The app really does need that much memory for it."

```setup
title: Drill 5: The report kills the server
text: This wipes the cluster, builds the system and breaks it.
button: Break it
reset: true
run: |
  kubectl apply -f - <<'EOF'
  apiVersion: apps/v1
  kind: Deployment
  metadata:
    name: web
  spec:
    replicas: 1
    selector:
      matchLabels:
        app: web
    template:
      metadata:
        labels:
          app: web
      spec:
        containers:
        - name: app
          image: bootcamp/app:v1
          resources:
            limits:
              memory: 32Mi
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
  EOF
  kubectl rollout status deploy/web --timeout=90s
  kubectl run client --image=busybox:1.37 -- sleep 3600
  kubectl wait --for=condition=Ready pod/client --timeout=90s
  kubectl exec client -- wget -qO- -T 20 'http://web/admin/hog?mb=150' || true
```

```task id=drill-resources
title: Make the report succeed
skill: resources
kind: drill
text: |
  Change `web` so that the report runs to the end, then run it once. The pod must still have a memory limit.
test: |
  kubectl logs deploy/web | grep -q "holding 150 MiB now" && [ -n "$(kubectl get deploy web -o jsonpath='{.spec.template.spec.containers[0].resources.limits.memory}')" ] && [ "$(kubectl get deploy web -o jsonpath='{.status.readyReplicas}/{.status.updatedReplicas}/{.status.replicas}')" = "1/1/1" ]
hint: |
  1. Where to look: the last state of the container after a restart.
  2. What to compare: what the report needs with what the container is allowed.
  3. The cause: the memory limit is 32Mi and the report holds 150 MiB. The kernel kills the container (exit code 137).
solution: |
  kubectl set resources deploy web --limits=memory=256Mi
  kubectl rollout status deploy/web --timeout=90s
  kubectl exec client -- wget -qO- -T 20 'http://web/admin/hog?mb=150'
```

```predict
Done, or stuck? Open the diagnosis path. First say which command showed you the cause.
---
`kubectl get pods` shows restarts. `kubectl describe pod` shows `Last State: Terminated` with `Exit Code: 137`: 128 + 9, so the process was killed with SIGKILL. A real cluster also writes the reason `OOMKilled`; the browser cluster writes `Error`. `kubectl logs` shows only the freshly started container, with no error: a killed program cannot write a last line. Raise the limit when the need is real, as here. If memory grows without end, the program has a leak, and a bigger limit only delays the crash.
```

## Drill 6: The new cache stays Pending

A teammate says: "I deployed a `cache` with a disk, so it keeps its data. The pod has been Pending since I created it. The cluster has free capacity."

```setup
title: Drill 6: The new cache stays Pending
text: This wipes the cluster, builds the system and breaks it.
button: Break it
reset: true
run: |
  kubectl apply -f - <<'EOF'
  apiVersion: v1
  kind: PersistentVolumeClaim
  metadata:
    name: cache-data
  spec:
    storageClassName: fast-ssd
    accessModes: ["ReadWriteOnce"]
    resources:
      requests:
        storage: 100Mi
  ---
  apiVersion: apps/v1
  kind: Deployment
  metadata:
    name: cache
  spec:
    strategy:
      type: Recreate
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
          args: ["valkey-server", "--appendonly", "yes"]
          resources:
            limits:
              memory: 96Mi
          volumeMounts:
          - name: data
            mountPath: /data
        volumes:
        - name: data
          persistentVolumeClaim:
            claimName: cache-data
  EOF
```

```task id=drill-storage
title: Get the cache running on a real volume
skill: storage
kind: drill
text: |
  The Deployment `cache` must be ready and still use a claim called `cache-data` that is `Bound`. Replacing the volume with an `emptyDir` does not count: its data would be lost with the pod.
test: |
  [ "$(kubectl get pvc cache-data -o jsonpath='{.status.phase}')" = "Bound" ] && [ "$(kubectl get deploy cache -o jsonpath='{.spec.template.spec.volumes[0].persistentVolumeClaim.claimName}')" = "cache-data" ] && [ "$(kubectl get deploy cache -o jsonpath='{.status.readyReplicas}')" = "1" ] && kubectl exec deploy/cache -- valkey-cli ping | grep -q PONG
hint: |
  1. Where to look: the claim, not only the pod.
  2. What to compare: the StorageClass the claim asks for, and the ones the cluster has (`kubectl get storageclass`).
  3. The cause: the claim asks for `fast-ssd`, which does not exist. A claim's class cannot be edited: delete the claim and create it again.
solution: |
  kubectl scale deploy cache --replicas=0
  kubectl delete pvc cache-data
  printf 'apiVersion: v1\nkind: PersistentVolumeClaim\nmetadata: {name: cache-data}\nspec:\n  accessModes: [ReadWriteOnce]\n  resources: {requests: {storage: 100Mi}}\n' | kubectl apply -f -
  kubectl scale deploy cache --replicas=1
  kubectl rollout status deploy/cache --timeout=120s
```

```predict
Done, or stuck? Open the diagnosis path. First say which command showed you the cause.
---
The pod event says only that a claim is unbound. Follow it: `kubectl describe pvc cache-data` says `storageclass.storage.k8s.io "fast-ssd" not found`. A claim without `storageClassName` gets the default class. Scale the Deployment to 0 before you delete the claim: a claim that a pod uses is not removed until the pod is gone. On a real system, check first that the claim holds no data you need.
```

## Drill 7: The nightly export failed

Monitoring reports: "The Job `export`, which saves the request counter of `web`, has failed. `web` itself works."

```setup
title: Drill 7: The nightly export failed
text: This wipes the cluster, builds the system and breaks it.
button: Break it
reset: true
run: |
  kubectl apply -f - <<'EOF'
  apiVersion: apps/v1
  kind: Deployment
  metadata:
    name: web
  spec:
    replicas: 1
    selector:
      matchLabels:
        app: web
    template:
      metadata:
        labels:
          app: web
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
  spec:
    selector:
      app: web
    ports:
    - port: 80
      targetPort: 8080
  EOF
  kubectl rollout status deploy/web --timeout=90s
  kubectl apply -f - <<'EOF'
  apiVersion: batch/v1
  kind: Job
  metadata:
    name: export
  spec:
    backoffLimit: 1
    template:
      spec:
        restartPolicy: Never
        containers:
        - name: export
          image: busybox:1.37
          command: ["sh", "-c", "wget -qO- -T 3 http://web/metric | grep app_requests_total"]
          resources:
            limits:
              memory: 48Mi
  EOF
```

```task id=drill-batch
title: Run the export successfully
skill: batch
kind: drill
text: |
  A Job called `export` must complete, and its log must contain the line `app_requests_total` from `web`.
test: |
  [ "$(kubectl get job export -o jsonpath='{.status.succeeded}')" = "1" ] && kubectl logs job/export | grep -q app_requests_total
hint: |
  1. Where to look: the logs of the failed pods.
  2. What to compare: the address the Job calls with the paths the app serves (see [[jobs-daemonsets]] for Jobs; the app serves `/metrics`).
  3. The cause: the Job asks for `/metric`, gets 404, fails, and after its retries the Job gives up. Delete it and create it again with the right path.
solution: |
  kubectl delete job export
  kubectl create job export --image=busybox:1.37 -- sh -c 'wget -qO- -T 3 http://web/metrics | grep app_requests_total'
  kubectl wait --for=condition=Complete job/export --timeout=90s
```

```predict
Done, or stuck? Open the diagnosis path. First say which command showed you the cause.
---
`kubectl describe job export` ends with `BackoffLimitExceeded`: the Job used up its retries. That is the result, not the cause. `kubectl logs job/export` shows `404 Not Found`. A Job's pod template cannot be changed, so you replace the Job. With a CronJob you would correct the CronJob and then create a Job from it to test.
```

## Drill 8: No pod gets a node

After moving a manifest from an old cluster, someone reports: "Both `web` pods stay Pending forever. The nodes look healthy and almost empty."

```setup
title: Drill 8: No pod gets a node
text: This wipes the cluster, builds the system and breaks it.
button: Break it
reset: true
run: |
  kubectl apply -f - <<'EOF'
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
        nodeSelector:
          kubernetes.io/arch: amd64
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
  spec:
    selector:
      app: web
    ports:
    - port: 80
      targetPort: 8080
  EOF
  kubectl run client --image=busybox:1.37 -- sleep 3600
  kubectl wait --for=condition=Ready pod/client --timeout=90s
```

```task id=drill-scheduling
title: Get both pods of `web` running
skill: scheduling
kind: drill
text: |
  Two ready replicas, answering the pod `client` at `http://web`.
test: |
  [ "$(kubectl get deploy web -o jsonpath='{.status.readyReplicas}/{.status.updatedReplicas}')" = "2/2" ] && kubectl exec client -- wget -qO- -T 3 http://web | grep -q "Hello from web-" 
hint: |
  1. Where to look: the events of a Pending pod. The scheduler says why.
  2. What to compare: what the pod demands of a node with the labels the nodes have (`kubectl get nodes --show-labels`).
  3. The cause: the pod has `nodeSelector: kubernetes.io/arch: amd64`, and these nodes are `arm64`.
solution: |
  kubectl patch deploy web --type=json -p '[{"op":"remove","path":"/spec/template/spec/nodeSelector"}]'
  kubectl rollout status deploy/web --timeout=90s
```

```predict
Done, or stuck? Open the diagnosis path. First say which command showed you the cause.
---
`Pending` means no node was chosen, so there is nothing to see in logs. `kubectl describe pod` shows `FailedScheduling: 0/2 nodes are available: 2 node(s) didn't match Pod's node affinity/selector`. Each reason in that message counts nodes. On a real mixed cluster the better fix may be to keep the selector and publish an image built for both processor types ([[containers]]).
```

## Drill 9: Connection refused

A caller reports: "`http://web` answers `connection refused` at once. The `web` pods are Running and ready."

```setup
title: Drill 9: Connection refused
text: This wipes the cluster, builds the system and breaks it.
button: Break it
reset: true
run: |
  kubectl apply -f - <<'EOF'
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
  spec:
    selector:
      app: web
    ports:
    - port: 80
      targetPort: 80
  EOF
  kubectl rollout status deploy/web --timeout=90s
  kubectl run client --image=busybox:1.37 -- sleep 3600
  kubectl wait --for=condition=Ready pod/client --timeout=90s
```

```task id=drill-services
title: Make `http://web` answer on port 80
skill: services
kind: drill
text: |
  The pod `client` must get an answer from `http://web`, on the usual port 80 of the Service.
test: |
  kubectl exec client -- wget -qO- -T 3 http://web | grep -q "Hello from web-" && [ "$(kubectl get svc web -o jsonpath='{.spec.ports[0].port}')" = "80" ]
hint: |
  1. Where to look: the EndpointSlice of the Service: which addresses, and which port?
  2. What to compare: the Service's `targetPort` with the port the program listens on.
  3. The cause: `targetPort` is 80, but the app listens on 8080.
solution: |
  kubectl patch svc web --type=json -p '[{"op":"replace","path":"/spec/ports/0/targetPort","value":8080}]'
```

```predict
Done, or stuck? Open the diagnosis path. First say which command showed you the cause.
---
`kubectl get endpointslices -l kubernetes.io/service-name=web` shows two addresses, so the selector works. Its port column says 80. The pod log says `listening on :8080`. "Refused" means the packet reached a machine where nothing listens on that port. A timeout would instead point at something dropping packets, such as a NetworkPolicy.
```

## Drill 10: Broken after the security change

The report reads: "Since the network was locked down, the `client` pod cannot reach `http://web`. It worked before. The security team says they allowed everything it needs."

```setup
title: Drill 10: Broken after the security change
text: This wipes the cluster, builds the system and breaks it.
button: Break it
reset: true
run: |
  kubectl apply -f - <<'EOF'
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
  spec:
    selector:
      app: web
    ports:
    - port: 80
      targetPort: 8080
  EOF
  kubectl rollout status deploy/web --timeout=90s
  kubectl run client --labels=app=client --image=busybox:1.37 -- sleep 3600
  kubectl wait --for=condition=Ready pod/client --timeout=90s
  kubectl run stranger --image=busybox:1.37 -- sleep 3600
  kubectl wait --for=condition=Ready pod/stranger --timeout=90s
  kubectl apply -f - <<'EOF'
  apiVersion: networking.k8s.io/v1
  kind: NetworkPolicy
  metadata:
    name: default-deny
  spec:
    podSelector: {}
    policyTypes: ["Ingress", "Egress"]
  ---
  apiVersion: networking.k8s.io/v1
  kind: NetworkPolicy
  metadata:
    name: allow-dns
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
            k8s-app: coredns
      ports:
      - protocol: UDP
        port: 53
      - protocol: TCP
        port: 53
  ---
  apiVersion: networking.k8s.io/v1
  kind: NetworkPolicy
  metadata:
    name: client-to-web
  spec:
    podSelector:
      matchLabels:
        app: client
    policyTypes: ["Egress"]
    egress:
    - to:
      - podSelector:
          matchLabels:
            app: web
      ports:
      - port: 8080
  ---
  apiVersion: networking.k8s.io/v1
  kind: NetworkPolicy
  metadata:
    name: web-from-client
  spec:
    podSelector:
      matchLabels:
        app: web
    policyTypes: ["Ingress"]
    ingress:
    - from:
      - podSelector:
          matchLabels:
            app: client
      ports:
      - port: 8080
  EOF
```

```task id=drill-netpol
title: Let the client reach `web` again, and keep the network closed
skill: netpol
kind: drill
text: |
  `client` must reach `http://web` by name. Keep the policy `default-deny`. The pod `stranger` must still be unable to reach `web`.
test: |
  kubectl exec client -- wget -qO- -T 3 http://web | grep -q "Hello from web-" && [ "$(kubectl get netpol default-deny -o jsonpath='{.spec.podSelector}{.spec.policyTypes}')" = '{}["Ingress","Egress"]' ] && ! kubectl exec stranger -- wget -qO- -T 3 http://web
hint: |
  1. Where to look: the exact error. Does the name resolve? Try `nslookup web` in the client pod.
  2. What to compare: the labels each policy selects with the labels that exist, including in `kube-system`.
  3. The cause: the DNS rule allows pods labelled `k8s-app: coredns`. The DNS pods are labelled `k8s-app: kube-dns`.
solution: |
  kubectl patch netpol allow-dns --type=json -p '[{"op":"replace","path":"/spec/egress/0/to/0/podSelector/matchLabels/k8s-app","value":"kube-dns"}]'
```

```predict
Done, or stuck? Open the diagnosis path. First say which command showed you the cause.
---
The error is `bad address`: the client never got as far as connecting. `kubectl exec client -- nslookup web.default.svc.cluster.local` times out, so DNS is blocked. `kubectl get pods -n kube-system --show-labels` shows `k8s-app=kube-dns`. A policy with a wrong label raises no error: it allows traffic to pods that do not exist. To tell the two cases apart, call the Service's IP: if the IP works and the name does not, the problem is DNS.
```

## Drill 11: 403 Forbidden

The owner of `inventory`, a program that lists the pods of its namespace every few seconds, says: "It runs, but each round it prints `inventory: FAILED`."

```setup
title: Drill 11: 403 Forbidden
text: This wipes the cluster, builds the system and breaks it.
button: Break it
reset: true
run: |
  kubectl create serviceaccount inventory
  kubectl create role inventory --verb=get,watch --resource=pods
  kubectl create rolebinding inventory --role=inventory --serviceaccount=default:inventory
  kubectl apply -f - <<'EOF'
  apiVersion: apps/v1
  kind: Deployment
  metadata:
    name: inventory
  spec:
    selector:
      matchLabels:
        app: inventory
    template:
      metadata:
        labels:
          app: inventory
      spec:
        serviceAccountName: inventory
        containers:
        - name: inventory
          image: alpine:3.25
          command: ["sh", "-c"]
          args:
          - |
            URL=https://kubernetes.default.svc/api/v1/namespaces/default/pods
            while true; do
              TOKEN=$(cat /var/run/secrets/kubernetes.io/serviceaccount/token)
              if wget -q -O /tmp/pods --no-check-certificate --header "Authorization: Bearer $TOKEN" $URL; then
                echo "inventory: OK"
              else
                echo "inventory: FAILED"
              fi
              sleep 5
            done
          resources:
            limits:
              memory: 48Mi
  EOF
```

```task id=drill-rbac
title: Give `inventory` the permission it needs, and no more
skill: rbac
kind: drill
text: |
  The log must show `inventory: OK`. The program still runs as the ServiceAccount `inventory`, and that account must not be able to read Secrets.
test: |
  kubectl get pods --as=system:serviceaccount:default:inventory && ! kubectl get secrets --as=system:serviceaccount:default:inventory && [ "$(kubectl get deploy inventory -o jsonpath='{.spec.template.spec.serviceAccountName}')" = "inventory" ] && kubectl logs deploy/inventory --tail=1 | grep -q "inventory: OK" 
hint: |
  1. Where to look: the lines before `FAILED` in the log. Then repeat the action yourself with `--as=system:serviceaccount:default:inventory`.
  2. What to compare: the verb in the error message with the verbs in the Role (`kubectl describe role inventory`).
  3. The cause: the Role grants `get` and `watch`, but listing all pods is the verb `list`.
solution: |
  kubectl patch role inventory --type=json -p '[{"op":"add","path":"/rules/0/verbs/-","value":"list"}]'
```

```predict
Done, or stuck? Open the diagnosis path. First say which command showed you the cause.
---
The log shows `403 Forbidden`: the API server knows who is calling and refuses. (401 would mean it does not know.) `kubectl get pods --as=system:serviceaccount:default:inventory` prints the full sentence: cannot **list** resource **pods** in API group "" in the namespace "default". That sentence names the verb, the resource, the group and the namespace you need. `kubectl auth can-i --list --as=...` shows what the account has now. Binding `cluster-admin` would also silence the error, and would give a stolen token the whole cluster.
```

## Drill 12: Deployed, but no pods

A team reports: "We deployed `web` into the new `payments` namespace. The Deployment exists and shows 0 of 2. There are no pods at all, not even failing ones."

```setup
title: Drill 12: Deployed, but no pods
text: This wipes the cluster, builds the system and breaks it.
button: Break it
reset: true
run: |
  kubectl create namespace payments
  kubectl label namespace payments pod-security.kubernetes.io/enforce=restricted
  kubectl run client --image=busybox:1.37 -- sleep 3600
  kubectl wait --for=condition=Ready pod/client --timeout=90s
  kubectl apply -f - <<'EOF'
  apiVersion: apps/v1
  kind: Deployment
  metadata:
    name: web
    namespace: payments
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
    namespace: payments
  spec:
    selector:
      app: web
    ports:
    - port: 80
      targetPort: 8080
  EOF
```

```task id=drill-podsec
title: Run `web` in `payments` without weakening the namespace
skill: podsec
kind: drill
text: |
  Two ready pods that answer at `http://web.payments` from the pod `client`. The namespace keeps enforcing the `restricted` level.
test: |
  [ "$(kubectl get ns payments -o jsonpath='{.metadata.labels.pod-security\.kubernetes\.io/enforce}')" = "restricted" ] && [ "$(kubectl -n payments get deploy web -o jsonpath='{.status.readyReplicas}/{.status.updatedReplicas}')" = "2/2" ] && kubectl exec client -- wget -qO- -T 3 http://web.payments | grep -q "Hello from web-" 
hint: |
  1. Where to look: there is no pod to describe, so look one level up: the ReplicaSet, or `kubectl -n payments get events`.
  2. What to compare: the list of settings in the refusal with the `securityContext` of the Deployment.
  3. The cause: the namespace enforces `restricted`, and the pod template sets none of the four settings it requires.
solution: |
  kubectl -n payments patch deploy web -p '{"spec":{"template":{"spec":{"securityContext":{"runAsNonRoot":true,"seccompProfile":{"type":"RuntimeDefault"}},"containers":[{"name":"app","securityContext":{"allowPrivilegeEscalation":false,"capabilities":{"drop":["ALL"]}}}]}}}}'
  kubectl -n payments rollout status deploy/web --timeout=90s
```

```predict
Done, or stuck? Open the diagnosis path. First say which command showed you the cause.
---
The Deployment made a ReplicaSet, and the ReplicaSet tried to create pods, and the API server refused each one. So the evidence is on the ReplicaSet: `kubectl -n payments describe rs` shows `FailedCreate ... violates PodSecurity "restricted:latest"` and lists what to set: `allowPrivilegeEscalation=false`, drop `ALL` capabilities, `runAsNonRoot=true` and a `seccompProfile`. The same place shows exceeded quotas. Removing the namespace label would also start the pods, and would remove the protection for everything in it.
```

## After the twelve

Write one line for each drill: symptom, the command that showed the cause, the cause. That list is your own failure catalogue. Compare it with the [[failure-catalogue]].

Redo a drill that needed a hint after a few days, without looking at your line. When all twelve go quickly, take the [[capstone|final assessment]], where several faults are present at once.

## What to remember

- Start from the symptom and reproduce it before you touch anything.
- Where the evidence is depends on how far the pod got: no pod, Pending, not starting, restarting, or running but unreachable.
- `describe` and events say what the cluster tried. Logs say what the program did.
- "Refused" means nothing listens there. A timeout means something drops the traffic. 403 means identified and not allowed.
- Fix the cause, not the check: do not remove a probe, a limit, a policy or a security level to make an error go away.
- After the fix, prove the original symptom is gone.

## Go deeper

- [Debug pods](https://kubernetes.io/docs/tasks/debug/debug-application/debug-pods/): the Kubernetes documentation. What to check for a pod that is pending, waiting or crashing.
- [Debug Services](https://kubernetes.io/docs/tasks/debug/debug-application/debug-service/): the Kubernetes documentation. A step-by-step path from DNS to endpoints for a Service that does not answer.
- [A visual guide on troubleshooting Kubernetes deployments](https://learnkube.com/troubleshooting-deployments): a LearnKube flowchart from pod to Service to Ingress. Good to keep open during a drill.
- [Kubernetes failure stories](https://k8s.af/): a public list of real incident reports and talks. Read one and name the drill it resembles.
- [Killer Shell CKS scenarios](https://killercoda.com/killer-shell-cks): security tasks on real clusters in the browser; needs an account.
- [SadServers](https://sadservers.com/): broken Linux and DevOps servers to repair, for the skills below Kubernetes. Some are free, others paid.
- [iximiuz Labs challenges](https://labs.iximiuz.com/challenges): hands-on problems with automated checks, filtered by Kubernetes, networking or containers; needs an account.
