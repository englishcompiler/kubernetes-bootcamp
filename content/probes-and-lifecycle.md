---
summary: Set up liveness, readiness and startup probes, and explain what happens between deleting a pod and its program ending.
time: 60 min
skills: health
---

A container can be running and still be useless: stuck, still loading, or about to be switched off. Kubernetes cannot guess which. **Probes** are the questions it asks your program, and the **shutdown sequence** is how it says goodbye. Get both right and your users do not notice restarts and releases.

## Three questions

A **probe** is a check that the kubelet (the agent on each node) runs against a container again and again. There are three, and they differ in what happens when the answer is "no".

| Probe | The question | When it fails |
|---|---|---|
| **startup** | Has the program finished starting? | The container is restarted. While it has not succeeded yet, the other two probes wait |
| **readiness** | Can this pod take requests right now? | The pod is taken out of its Services. No restart |
| **liveness** | Is the program broken beyond repair? | The container is killed and restarted |

A **Service** is a stable address in front of a group of pods (see [[services]]). Its list of pod addresses is kept in objects called **EndpointSlices**. Readiness controls who is on that list.

Follow one container's life: startup comes first, then the other two run side by side.

```mermaid
flowchart TD
  start["Container starts"] --> sp{"startup probe<br/>succeeds?"}
  sp -->|not yet| sp
  sp -->|"too many failures"| restart["Kill and restart"]
  sp -->|yes| both["Both run for the rest of its life"]
  both --> r{"readiness"}
  both --> l{"liveness"}
  r -->|ok| in["In the Service"]
  r -->|fails| out["Out of the Service"]
  l -->|"fails repeatedly"| restart
  restart --> start
```

> [!WHY]
> Readiness and liveness are separate because the cures are different. A pod that is busy or waiting for something needs to be left alone and given no new work. A pod that is deadlocked needs to be restarted. Restarting a busy pod only makes a busy system worse.

## How a probe asks

A probe uses one of these **handlers**:

| Handler | Success means | Use it for |
|---|---|---|
| `httpGet` | a status code from 200 to 399 | web servers: the normal choice |
| `tcpSocket` | the port accepts a connection | databases and other non-HTTP servers |
| `exec` | a command in the container exits with 0 | anything else: check a file, run a client tool |
| `grpc` | the gRPC health service answers `SERVING` | gRPC servers |

A `tcpSocket` check is weak: a program can accept connections and still answer nothing. An `exec` check starts a new process each time, so keep it cheap.

## The timing fields

| Field | Default | Meaning |
|---|---|---|
| `initialDelaySeconds` | 0 | wait this long after the container starts before the first check |
| `periodSeconds` | 10 | how often to check |
| `timeoutSeconds` | 1 | how long to wait for one answer. Slower counts as a failure |
| `failureThreshold` | 3 | how many failures in a row before acting |
| `successThreshold` | 1 | how many successes in a row to count as healthy again (more than 1 only for readiness) |

Two sums are worth doing for every probe you write.

- **Time to react** is about `periodSeconds × failureThreshold`. With period 10 and threshold 3, a dead program is noticed after about 30 seconds.
- **Time allowed to start** is `initialDelaySeconds + periodSeconds × failureThreshold` of the *startup* probe. With period 2 and threshold 15, the program has about 30 seconds.

Set the startup budget well above the slowest start you have seen, not the average. A generous budget costs nothing when the start is fast, because the first success ends the startup phase.

## Watch the probes work

```setup
title: Start with a clean cluster
text: This deletes everything in the browser cluster, so the commands below behave as shown.
reset: true
```

The demo app can be told to be slow. `STARTUP_DELAY` makes it wait before it even listens on its port. `READY_AFTER` makes it listen but answer "not ready" for a while.

```yaml file=web.yaml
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
        ports: [{containerPort: 8080}]
        env:
        - {name: STARTUP_DELAY, value: "10s"}
        - {name: READY_AFTER, value: "5s"}
        resources: {limits: {memory: 64Mi}}
        startupProbe:
          httpGet: {path: /healthz, port: 8080}
          periodSeconds: 2
          failureThreshold: 15
        readinessProbe:
          httpGet: {path: /readyz, port: 8080}
          periodSeconds: 3
          failureThreshold: 2
        livenessProbe:
          httpGet: {path: /healthz, port: 8080}
          periodSeconds: 3
          failureThreshold: 3
---
apiVersion: v1
kind: Service
metadata:
  name: web
spec:
  selector: {app: web}
  ports: [{port: 80, targetPort: 8080}]
```

A Deployment keeps two identical pods for us ([[deployments]] explains it). The Service `web` puts one address in front of them.

```predict
Six seconds after you apply this, what do the pods show under READY and STATUS?
---
`0/1` and `Running`. The container is running, but the app is still in its 10 second start. Until the probes pass, the pod is not ready.
```

```sh run
kubectl apply -f web.yaml
sleep 6
kubectl get pods
kubectl rollout status deploy/web --timeout=90s
kubectl get pods
```

```output
NAME                   READY   STATUS    RESTARTS   AGE
web-6c77c69ff5-f74gf   0/1     Running   0          6s
web-6c77c69ff5-mdvxg   0/1     Running   0          6s
Waiting for deployment "web" rollout to finish: 0 of 2 updated replicas are available...
deployment "web" successfully rolled out
NAME                   READY   STATUS    RESTARTS   AGE
web-6c77c69ff5-f74gf   1/1     Running   0          17s
web-6c77c69ff5-mdvxg   1/1     Running   0          17s
```

`Running` and ready are different things. Your pod names will differ, so the next commands look one up and keep it in the variable `P`. Then they read the app's own log.

```sh run
P=$(kubectl get pods -l app=web -o jsonpath='{.items[0].metadata.name}'); echo $P
kubectl logs $P
kubectl describe pod $P
```

```output
19:34:23 warming up for 10s before listening (STARTUP_DELAY)
19:34:33 not ready for 5s (READY_AFTER)
19:34:33 listening on :8080
19:34:38 ready now
...
    Liveness:   http-get http://:8080/healthz delay=0s timeout=1s period=3s successThreshold=1 failureThreshold=3
    Readiness:  http-get http://:8080/readyz delay=0s timeout=1s period=3s successThreshold=1 failureThreshold=2
    Startup:    http-get http://:8080/healthz delay=0s timeout=1s period=2s successThreshold=1 failureThreshold=15
...
  Warning  Unhealthy  Startup probe failed: Get "http://10.244.0.2:8080/healthz": ... connection refused
```

The `Unhealthy` events during startup are normal here: the app was not listening yet. The startup probe tolerated them, and the liveness probe did not run at all.

### Take a pod out of traffic

The app has a switch that makes `/readyz` fail while everything else keeps working.

```predict
You switch one pod to "not ready". Is it restarted? What happens to its address in the Service?
---
It is not restarted. Readiness never restarts anything. The pod shows `0/1 Running` and its address is marked not ready, so the Service stops sending it new connections.
```

```sh run
IP=$(kubectl get pod $P -o jsonpath='{.status.podIP}'); wget -qO- "http://$IP:8080/admin/ready?on=false"
sleep 10
kubectl get pods
kubectl get endpointslices -l kubernetes.io/service-name=web
kubectl get endpointslices -l kubernetes.io/service-name=web -o jsonpath='{range .items[*].endpoints[*]}{.targetRef.name} ready={.conditions.ready}{"\n"}{end}'
```

```output
NAME                   READY   STATUS    RESTARTS   AGE
web-6c77c69ff5-f74gf   0/1     Running   0          27s
web-6c77c69ff5-mdvxg   1/1     Running   0          27s
NAME        ADDRESSTYPE   PORTS   ENDPOINTS               AGE
web-s776h   IPv4          8080    10.244.0.2,10.244.1.2   27s
web-6c77c69ff5-f74gf ready=false
web-6c77c69ff5-mdvxg ready=true
```

> [!TRAP]
> The short table still lists both addresses. The `ENDPOINTS` column shows every address, ready or not. Ask for `.conditions.ready`, as above, to see which ones receive traffic.

Open **Visualize** and look at the Service: it shows its endpoints and which pods are ready. Now switch it back.

```sh run
wget -qO- "http://$IP:8080/admin/ready?on=true"
kubectl wait --for=condition=Ready pod/$P --timeout=30s
```

### Break a pod for good

`/admin/hang` makes `/healthz` fail for as long as the program lives, like a deadlock.

```predict
The liveness probe checks every 3 seconds and acts after 3 failures. What will RESTARTS show in 15 seconds, and does the pod get a new name or IP?
---
RESTARTS becomes 1. The kubelet restarts the **container** inside the same pod, so the name and IP stay. The new process starts clean and is healthy again.
```

```sh run
wget -qO- http://$IP:8080/admin/hang
sleep 15
kubectl get pods
kubectl describe pod $P
```

```output
web-6c77c69ff5-f74gf   0/1     CrashLoopBackOff   1 (6s ago)   43s
...
  Warning  Unhealthy  Liveness probe failed: HTTP probe failed with statuscode: 500
  Normal   Killing    Container app failed liveness probe, will be restarted
```

The events name the cause. That is how you tell a liveness restart from a crash: look for `Killing` and `failed liveness probe`. Depending on the moment, you may see `Running` or `CrashLoopBackOff` in the status.

```sh run
kubectl wait --for=condition=Ready pod/$P --timeout=90s
kubectl get pods
```

```task id=health-probes
title: Add probes to a bare deployment
text: |
  Create a Deployment `probed` with one replica of `bootcamp/app:v1`. Give it a readiness probe on `/readyz` and a liveness probe on `/healthz`, both on port 8080. It must become ready.
test: |
  [ "$(kubectl get deploy probed -o jsonpath='{.spec.template.spec.containers[0].readinessProbe.httpGet.path}')" = "/readyz" ] && [ "$(kubectl get deploy probed -o jsonpath='{.spec.template.spec.containers[0].livenessProbe.httpGet.path}')" = "/healthz" ] && [ "$(kubectl get deploy probed -o jsonpath='{.status.readyReplicas}')" = "1" ]
hint: |
  `kubectl create deployment` cannot set probes. Write YAML, or add them afterwards with `kubectl patch`.
solution: |
  kubectl create deployment probed --image=bootcamp/app:v1
  kubectl patch deploy probed --type=json -p '[{"op":"add","path":"/spec/template/spec/containers/0/readinessProbe","value":{"httpGet":{"path":"/readyz","port":8080}}},{"op":"add","path":"/spec/template/spec/containers/0/livenessProbe","value":{"httpGet":{"path":"/healthz","port":8080}}}]'
  kubectl rollout status deploy/probed --timeout=90s
```

```task id=health-unready
title: Leave exactly one pod of `web` out of the Service
text: |
  Without deleting or changing the Deployment, make exactly one of the two `web` pods stop receiving traffic, while its container keeps running.
test: |
  [ "$(kubectl get endpointslices -l kubernetes.io/service-name=web -o jsonpath='{range .items[*].endpoints[*]}{.conditions.ready}{"\n"}{end}' | grep -c false)" = "1" ] && [ "$(kubectl get deploy web -o jsonpath='{.status.readyReplicas}')" = "1" ]
hint: |
  The app has a switch for its readiness check. Call it on one pod's IP.
solution: |
  P2=$(kubectl get pods -l app=web -o jsonpath='{.items[1].metadata.name}')
  IP2=$(kubectl get pod $P2 -o jsonpath='{.status.podIP}'); wget -qO- "http://$IP2:8080/admin/ready?on=false"
```

## Other handlers

This pod uses an `exec` liveness probe. The program creates a file, then removes it after 20 seconds. The probe checks that the file exists.

```yaml file=filecheck.yaml
apiVersion: v1
kind: Pod
metadata:
  name: filecheck
spec:
  containers:
  - name: c
    image: busybox:1.37
    command: ["sh", "-c", "touch /tmp/alive; sleep 20; rm /tmp/alive; sleep 600"]
    resources: {limits: {memory: 48Mi}}
    livenessProbe:
      exec:
        command: ["cat", "/tmp/alive"]
      periodSeconds: 3
      failureThreshold: 2
```

```sh run
kubectl apply -f filecheck.yaml
sleep 30
kubectl describe pod filecheck
```

```output
  Warning  Unhealthy  Liveness probe failed: cat: can't open '/tmp/alive': No such file or directory
  Normal   Killing    Container c failed liveness probe, will be restarted
```

A `tcpSocket` probe looks like `tcpSocket: {port: 6379}`. Use it when there is no HTTP endpoint and no good command.

## The classic mistakes

| Mistake | What happens | Fix |
|---|---|---|
| Liveness checks the database or another service | The database hiccups, and every pod restarts at once. A small problem becomes an outage | Liveness checks only the process itself |
| Slow start, liveness but no startup probe | The kubelet kills the program before it has started, forever | Add a `startupProbe` with a generous budget |
| No readiness probe | A pod counts as ready as soon as it starts, so requests arrive before it listens. Errors on every release | Add a readiness probe |
| Readiness checks a shared dependency | One dependency blips and *all* pods leave the Service | Think hard before including dependencies. Prefer to answer with a clear error |
| `timeoutSeconds: 1` on a loaded pod | Healthy but busy pods fail and are restarted exactly at peak traffic | Raise the timeout and threshold for liveness |
| Probing a heavy page | The probe itself adds load | A tiny dedicated path such as `/healthz` |

If in doubt, leave the liveness probe out. A missing liveness probe means a hung pod stays hung. A wrong one restarts healthy pods.

## When a container ends

### Restart policy and backoff

A pod's `restartPolicy` decides what happens when a container exits, for any reason:

| `restartPolicy` | exit 0 | exit non-zero |
|---|---|---|
| `Always` (default) | restart | restart |
| `OnFailure` | stay `Completed` | restart |
| `Never` | stay `Completed` | stay `Error` |

Restarting immediately, again and again, would burn CPU and flood logs. So the kubelet waits longer before each new try. By default the delays are about 10 s, 20 s, 40 s and then doubling, up to 5 minutes. A container that runs well for 10 minutes starts from 10 s again. While it waits, the status is **`CrashLoopBackOff`**.

```mermaid
flowchart LR
  run["Running"] --> exit["Exits"]
  exit --> wait["CrashLoopBackOff<br/>10s, 20s, 40s ... 5 min"]
  wait --> run
```

> [!NOTE]
> `CrashLoopBackOff` is not a cause. It only says "it ended, and I am waiting". The cause is in the exit code, `Last State`, events and logs.

```predict
A program ends with status 0, "success", and the pod's restart policy is `Always`. Is it restarted?
---
Yes, and it ends up in `CrashLoopBackOff` too. A server is not supposed to end. One-off tasks belong in a Job ([[jobs-daemonsets]]).
```

```sh run
kubectl run finishes --image=busybox:1.37 -- sh -c 'sleep 1'
kubectl run fails --image=bootcamp/app:v1 --env=CRASH_AFTER=2s
sleep 40
kubectl get pods finishes fails
kubectl describe pod fails
```

```output
NAME       READY   STATUS             RESTARTS      AGE
finishes   0/1     CrashLoopBackOff   3 (15s ago)   40s
fails      0/1     CrashLoopBackOff   3 (13s ago)   40s
...
    Last State:     Terminated
      Reason:       Error
      Exit Code:    1
```

### Exit codes

A program ends with a number. When it is ended by a **signal** (a short message from the operating system, see [[linux-processes]]), the number is 128 plus the signal number.

| Code | Meaning | First thought |
|---|---|---|
| 0 | finished by itself | for a server: why did it think it was done? |
| 1, 2 | the program gave up | read its last log lines |
| 126 / 127 | cannot execute / not found | wrong command or wrong image |
| 137 | 128 + 9, `SIGKILL`: forced to stop | out of memory, or it did not stop in time |
| 139 | 128 + 11, crashed on a memory error | a bug in native code |
| 143 | 128 + 15, `SIGTERM`: asked to stop | a normal stop, if the program does not turn it into 0 |

```sh run
kubectl delete pod finishes fails filecheck
```

## Shutting down

A pod ends often: every release, every scale-down, every node upgrade. The order of events decides whether users see errors.

When you delete a pod, the API server marks it `Terminating`. Then **two things happen at the same time**, and neither waits for the other:

1. The pod is removed from the Service's endpoints, and that news has to reach every node's traffic rules.
2. The kubelet runs the `preStop` hook (if there is one), then sends `SIGTERM` to the program.

```mermaid
sequenceDiagram
  participant you as You
  participant api as API server
  participant net as Service routing
  participant k as kubelet
  participant app as Your program
  you->>api: delete pod
  par
    api->>net: endpoint not ready
    Note over net: takes a moment<br/>to reach all nodes
  and
    api->>k: pod is terminating
    k->>app: preStop hook
    k->>app: SIGTERM
    Note over app: finish open requests
    app-->>k: exit
  end
  Note over k,app: still running when the grace<br/>period ends: SIGKILL
```

- The **grace period** (`terminationGracePeriodSeconds`, 30 by default) starts when termination begins. It **includes** the `preStop` time.
- **SIGTERM** means "please finish". A good server stops accepting new connections, finishes the requests it has, closes its database connections and exits. This is called **draining**.
- **SIGKILL** means "stop now". No program can catch it. Unfinished requests are cut.

### Why a preStop sleep helps

Step 1 takes time. For a second or two, some clients and proxies still send new requests to a pod that already received SIGTERM. If the program closes its door at once, those requests fail.

A short sleep in `preStop` holds back SIGTERM until the routing has caught up.

```yaml
spec:
  terminationGracePeriodSeconds: 30
  containers:
  - name: api
    lifecycle:
      preStop:
        sleep:
          seconds: 5
```

```mermaid
flowchart TD
  d["Delete"] --> s["preStop sleep 5s<br/>still serving"]
  d --> r["Endpoint removed everywhere<br/>within those 5s"]
  s --> t["SIGTERM: drain open requests<br/>up to 25s left"]
  t --> e["Exit before 30s"]
```

Budget the whole line: `preStop` sleep + longest request you want to finish + a margin must be less than the grace period.

### Traps

- A program that ignores SIGTERM always waits the full grace period and then gets SIGKILL (exit 137).
- A shell script that starts your program as a child often does not pass SIGTERM on. Start the program with `exec`, or use `command: ["/app"]` instead of `["sh", "-c", "/app"]`.
- Long connections such as WebSockets need a longer grace period, or clients that reconnect.

> [!LAB]
> The browser cluster removes a deleted pod at once, so you cannot watch a graceful shutdown here. Try it on your own machine.

```sh local
kind create cluster --name lifecycle
docker pull nginx:1.31 && kind load docker-image nginx:1.31 --name lifecycle
kubectl create deployment web --image=nginx:1.31 --replicas=2
kubectl patch deploy web -p '{"spec":{"template":{"spec":{"terminationGracePeriodSeconds":20,"containers":[{"name":"nginx","lifecycle":{"preStop":{"sleep":{"seconds":10}}}}]}}}}'
kubectl rollout status deploy/web

# in a second terminal: kubectl get pods -w
time kubectl delete pod -l app=web --wait=true
kind delete cluster --name lifecycle
```

You will see `Terminating` for about ten seconds: the sleep, then nginx stops quickly.

A liveness restart follows the same rules: SIGTERM first, SIGKILL after the grace period. A program that ignores SIGTERM ends with 137 even though nothing ran out of memory.

```task id=health-fix-loop
title: Stop a restart loop
text: |
  Create a Deployment named `slow` with one replica of `bootcamp/app:v1` and the environment variable `STARTUP_DELAY=15s`. It has a liveness probe on `/healthz` (period 2, failureThreshold 2). Run it, watch it restart, then make it stable without removing the liveness probe.
test: |
  [ "$(kubectl get deploy slow -o jsonpath='{.spec.template.spec.containers[0].startupProbe.httpGet.path}')" = "/healthz" ] && [ "$(kubectl get deploy slow -o jsonpath='{.spec.template.spec.containers[0].livenessProbe.httpGet.path}')" = "/healthz" ] && [ "$(kubectl get deploy slow -o jsonpath='{.status.updatedReplicas}')" = "1" ] && [ "$(kubectl get deploy slow -o jsonpath='{.status.readyReplicas}')" = "1" ]
hint: |
  The program needs 15 seconds before it listens. The liveness probe gives it about 4. Which probe holds the others back?
solution: |
  kubectl create deployment slow --image=bootcamp/app:v1
  kubectl patch deploy slow -p '{"spec":{"template":{"spec":{"containers":[{"name":"app","env":[{"name":"STARTUP_DELAY","value":"15s"}],"livenessProbe":{"httpGet":{"path":"/healthz","port":8080},"periodSeconds":2,"failureThreshold":2},"startupProbe":{"httpGet":{"path":"/healthz","port":8080},"periodSeconds":2,"failureThreshold":30}}]}}}}'
  kubectl rollout status deploy/slow --timeout=90s
```

## Review

```task id=health-review-pods
title: Two containers, one folder
skill: pods
kind: review
text: |
  Create a pod `handover` with an init container that writes `hello` into a file `/data/greeting` on a shared `emptyDir`, and a main container named `reader` (busybox) that keeps running with the same volume at `/data`.
test: |
  [ "$(kubectl exec handover -c reader -- cat /data/greeting)" = "hello" ] && [ "$(kubectl get pod handover -o jsonpath='{.spec.initContainers[0].image}')" != "" ]
hint: |
  `volumes`, `volumeMounts`, `initContainers`, `containers`.
solution: |
  kubectl run handover --image=busybox:1.37 --overrides='{"spec":{"volumes":[{"name":"d","emptyDir":{}}],"initContainers":[{"name":"write","image":"busybox:1.37","command":["sh","-c","echo hello > /data/greeting"],"volumeMounts":[{"name":"d","mountPath":"/data"}]}],"containers":[{"name":"reader","image":"busybox:1.37","command":["sleep","3600"],"volumeMounts":[{"name":"d","mountPath":"/data"}]}]}}'
  kubectl wait --for=condition=Ready pod/handover --timeout=90s
```

## What to remember

- Startup answers "has it started?", readiness "may it take traffic?", liveness "is it broken for good?".
- Only liveness and startup restart a container. Readiness only removes the pod from Services.
- Time to react is about `periodSeconds × failureThreshold`.
- Liveness must never depend on a database or another service.
- `CrashLoopBackOff` means "waiting before the next try". The cause is in the exit code, events and logs.
- Exit 137 is SIGKILL, 143 is SIGTERM.
- On delete, endpoint removal and SIGTERM happen in parallel. A short `preStop` sleep covers the gap, inside the grace period.

## Go deeper

- [Configure Liveness, Readiness and Startup Probes](https://kubernetes.io/docs/tasks/configure-pod-container/configure-liveness-readiness-startup-probes/): the official how-to with a manifest for every handler, including gRPC probes and named ports.
- [Container Lifecycle Hooks](https://kubernetes.io/docs/concepts/containers/container-lifecycle-hooks/): what `postStart` and `preStop` guarantee and what they do not, and how to debug a hook that fails.
- [Liveness and Readiness Probes: How to Avoid Shooting Yourself in the Foot](https://blog.colinbreck.com/kubernetes-liveness-and-readiness-probes-how-to-avoid-shooting-yourself-in-the-foot/): an article by Colin Breck on how probes turn a slow service into an outage, and how to design them so they do not.
- [Graceful shutdown in Kubernetes](https://learnkube.com/graceful-shutdown): LearnKube's illustrated account of what happens when a pod is deleted, with `preStop`, long-running tasks and long-lived connections.
- [Kubernetes best practices: terminating with grace](https://cloud.google.com/blog/products/containers-kubernetes/kubernetes-best-practices-terminating-with-grace): a short Google Cloud article that lists the termination steps in order.
- [Killercoda: CKAD practice](https://killercoda.com/ckad): free, automatically checked tasks on a real cluster (sign-in needed), where you can watch a real grace period.
