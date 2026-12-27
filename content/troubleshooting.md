---
summary: Find the cause of a fault in a cluster with a repeatable method, decision trees and a few commands.
time: 70 min
skills: troubleshooting, data
---

Something is broken and people are waiting. Guessing and changing things at random is slow, and it often adds a second fault to the first. This chapter gives you a method that works when you have never seen the problem before, decision trees for the four most common complaints, and three faults to repair.

## The method

```mermaid
flowchart TD
  o["1 Observe:<br/>what exactly is wrong?"] --> n["2 Narrow:<br/>which layer?"]
  n --> h["3 One hypothesis"]
  h --> t["4 Test it"]
  t -->|"wrong"| h
  t -->|"right"| c["5 Change one thing"]
  c --> v["6 Verify as a user"]
  v -->|"still broken"| n
  v -->|"fixed"| w["7 Write it down"]
```

1. **Observe.** State the symptom in the user's words with a time: "since 10:41, placing an order returns 502, browsing works". "Kubernetes is broken" is not a symptom. Ask: everyone or some? One version, one node, one region? What changed just before: a release, a setting, a certificate, traffic?
2. **Narrow by layer.** Find the lowest layer that still works and the first that fails.
3. **One hypothesis**, stated so that it could be proven wrong: "the Service has no endpoints".
4. **Test it** with a command that only reads.
5. **Change one thing.** Two changes at once and you cannot say which helped, or which broke something else.
6. **Verify** the way the user sees it, not only that the pod turned green.
7. **Write it down**: symptom, evidence, cause, fix.

If the fault started right after a change, **undo the change first** and investigate afterwards. Restoring service and finding the cause are different jobs.

### The layers

A request passes through layers. Testing the middle of the path halves the search each time.

```mermaid
flowchart LR
  dns["DNS name"] --> net["Network path"]
  net --> svc["Service and<br/>endpoints"]
  svc --> pod["Pod"]
  pod --> ctr["Container"]
  ctr --> app["Application"]
  app --> dep["Dependency<br/>(database, cache, API)"]
```

| Layer | Question | Command |
|---|---|---|
| DNS | does the name resolve? | `kubectl exec client -- nslookup web` |
| Network | does a packet get there, or is it blocked? | `kubectl exec client -- wget -T 3 -qO- http://web`, `kubectl get netpol` |
| Service | does it point at ready pods? | `kubectl get endpointslices -l kubernetes.io/service-name=web` |
| Pod | is it scheduled, running, ready? | `kubectl get pods -o wide` |
| Container | does it start, stay up? | `kubectl describe pod`, `kubectl logs` |
| Application | does it answer correctly? | request one pod directly by IP |
| Dependency | can the app reach what it needs? | logs, a request from inside the pod |

### The first five commands

```text
kubectl get pods -o wide                        what runs, where, how often restarted
kubectl get events --sort-by=.lastTimestamp     what the cluster tried to do, newest last
kubectl describe pod <name>                     state, reasons, events of one pod
kubectl logs <name> --previous                  what the run that died printed
kubectl get svc,endpointslices                  who points at whom
```

Add `-n <namespace>` to each, or all of them look in the wrong place. Before you restart anything, save what you see (`kubectl get pod <name> -o yaml`, the logs): a restart destroys the evidence.

## Reading the evidence

**Events** are short records of what controllers, the scheduler and the kubelet did. They are kept for about an hour. A `Warning` usually names the cause. An object that could not be created at all has no pod to describe, so look at the ReplicaSet (`kubectl describe rs`) for quota or admission errors.

**`describe pod`** shows, in this order of usefulness: the events at the bottom; `State` and `Last State` with `Reason` and `Exit Code`; `Restart Count`; the image; the probes; the conditions.

**Logs** are what your program printed. After a crash, `--previous` shows the run that died, not the one that has just started. (The browser cluster does not support `--previous`; `kubectl logs` there shows the latest run.)

**Exit codes** of a finished container:

| Code | Meaning | Typical cause |
|---|---|---|
| 0 | ended normally | a job finished, or a server that should not have exited |
| 1, 2 | the program reported an error | missing setting, cannot reach a dependency, bad argument |
| 126 | the command cannot be executed | wrong permissions |
| 127 | command not found | wrong `command` or image |
| 137 | killed with SIGKILL (128 + 9) | memory limit exceeded, or did not stop in time |
| 139 | segmentation fault (128 + 11) | a crash in native code, wrong architecture |
| 143 | SIGTERM (128 + 15) | asked to stop: deletion, or a failing liveness probe |

### What an error at each hop means

| What you see | Who produced it | Meaning |
|---|---|---|
| `bad address`, `no such host` | DNS | wrong name or namespace, or DNS is down or blocked |
| connection times out | the network | packets are dropped: NetworkPolicy, firewall, dead node |
| `connection refused` | the target machine | nothing listens on that port: wrong `targetPort`, app bound to 127.0.0.1, or a Service with no endpoints |
| certificate error | TLS | expired, wrong name, unknown authority, or a wrong clock |
| 401 / 403 | the app or a gateway | not identified / not allowed |
| 404 | ingress or app | no route for that host and path, or the app has no such page |
| 413, 431 | a proxy | body or headers too large |
| 429 | a rate limiter | too many requests |
| 499 | nginx's log | the client gave up before the answer (often because it was slow) |
| 500 | the application | it failed while handling the request: read its log |
| 502 | a proxy | it reached a backend and got a broken answer or a refused connection |
| 503 | a proxy or app | no healthy backend, or the app says it is not ready |
| 504 | a proxy | the backend did not answer in time |

A timeout that always lasts exactly 30 or 60 seconds is a configured limit at some hop. Find the hop with that number.

## Four decision trees

### A pod is not Running

```mermaid
flowchart TD
  a["kubectl get pods"] --> b{"STATUS?"}
  b -->|"no pod at all"| c["describe the ReplicaSet:<br/>quota or admission"]
  b -->|"Pending"| d["describe pod events:<br/>resources, taints, volume"]
  b -->|"ImagePullBackOff"| e["events: image name,<br/>tag, credentials"]
  b -->|"ContainerConfigError"| f["a missing ConfigMap,<br/>Secret or key"]
  b -->|"CrashLoopBackOff"| g["logs --previous<br/>and exit code"]
  b -->|"Running, 0/1"| h["readiness probe fails:<br/>describe pod"]
```

### A Service does not answer

```mermaid
flowchart TD
  a{"Name resolves?"} -->|no| b["name, namespace, DNS,<br/>egress policy"]
  a -->|yes| c{"Endpoints exist?"}
  c -->|no| d["selector does not match,<br/>or no pod is ready"]
  c -->|yes| e{"Pod IP answers?"}
  e -->|no| f["app not listening, or<br/>NetworkPolicy blocks"]
  e -->|yes| g["port or targetPort<br/>is wrong"]
```

### A rollout is stuck

```mermaid
flowchart TD
  a["rollout status hangs"] --> b["look at the NEW pods"]
  b --> c{"What do they show?"}
  c -->|"Pending"| d["no room or no volume"]
  c -->|"image error"| e["fix the tag, or undo"]
  c -->|"crash"| f["logs: config of the<br/>new version"]
  c -->|"not ready"| g["probe path, port,<br/>dependency"]
  d --> h["Old pods still serve:<br/>fix, or rollout undo"]
  e --> h
  f --> h
  g --> h
```

### It is slow

```mermaid
flowchart TD
  a["What is slow, since when,<br/>for whom?"] --> b{"One pod or node only?"}
  b -->|yes| c["that pod or node:<br/>remove it, inspect it"]
  b -->|no| d{"CPU throttled<br/>or at limit?"}
  d -->|yes| e["limits or replicas"]
  d -->|no| f{"Waiting on a<br/>dependency?"}
  f -->|yes| g["database, pool, locks,<br/>external API"]
  f -->|no| h["DNS, network,<br/>memory pressure"]
```

[[performance-capacity]] explains how to measure each branch, and [[failure-catalogue]] lists many more symptoms.

## Practice: three faults

For each drill, press the button, then try without the hint. Write your first guess before your first command.

### Drill 1: the Service that goes nowhere

Two `web` pods and a client pod. Users report that `web` does not answer.

```setup
title: Drill 1: web does not answer
button: Break it
reset: true
run: |
  kubectl create deployment web --image=bootcamp/app:v1 --replicas=2
  kubectl set resources deploy web --limits=memory=64Mi
  kubectl expose deploy web --port=80 --target-port=8080
  kubectl patch svc web -p '{"spec":{"selector":{"app":"wbe"}}}'
  kubectl run client --image=busybox:1.37 -- sleep 3600
  kubectl rollout status deploy/web --timeout=90s
  kubectl wait --for=condition=Ready pod/client --timeout=60s
```

```predict
The pods are `Running` and `1/1`. Will the client get an answer from `http://web`, and which layer would you check first?
---
No. The name resolves, so DNS is fine, and the pods are healthy. The layer between them is the Service: check its endpoints first.
```

```sh run fails
kubectl get pods
kubectl exec client -- wget -qO- -T 3 http://web
```

```output
wget: can't connect to remote host (10.96.3.24): Connection refused
command terminated with exit code 1
```

Refused, immediately. Now ask who stands behind the Service. The **Visualize** tab also shows a warning with the reason.

```sh run
kubectl get endpointslices -l kubernetes.io/service-name=web
kubectl get pods --show-labels
kubectl get svc web -o wide
```

```task id=ts-drill-service
title: Make `web` answer again
kind: drill
text: |
  Find why the Service has no endpoints and fix it, without recreating the pods.
test: |
  kubectl get endpointslices -l kubernetes.io/service-name=web -o jsonpath='{.items[*].endpoints[*].addresses[*]}' | grep -q .
hint: |
  Compare the `SELECTOR` column of the Service with the labels of the pods, letter by letter.
solution: |
  kubectl patch svc web -p '{"spec":{"selector":{"app":"web"}}}'
  kubectl exec client -- wget -qO- -T 3 http://web
```

### Drill 2: the pod that will not stay up

```setup
title: Drill 2: the api keeps restarting
button: Break it
reset: true
run: |
  kubectl create deployment api --image=bootcamp/app:v1
  kubectl set env deploy/api REQUIRE_ENV=DATABASE_URL
  kubectl set resources deploy api --limits=memory=64Mi
  sleep 15
```

Look at the pod:

```sh run
kubectl get pods
```

```predict
The status is `CrashLoopBackOff`. Where will the reason be: in the events or in the logs?
---
In the logs. The events only say that the container started and then backed off. What the program disliked is what it printed before it exited.
```

```sh run
kubectl logs deploy/api
kubectl get pod -l app=api -o jsonpath='{.items[0].status.containerStatuses[0].lastState.terminated.exitCode}'
```

```output
19:44:05 starting app v1 (blue) on api-697b4d5c79-4slpm, pid 1, uid 65534
19:44:05 FATAL: the required variable DATABASE_URL is not set
1
```

If the last command prints nothing, the first restart has not happened yet: run it again. `CrashLoopBackOff` is not the fault. It is the kubelet waiting longer and longer (up to 5 minutes) between restarts.

```task id=ts-drill-crash
title: Get the `api` pod ready
kind: drill
text: |
  Give the program what it is missing, so that the Deployment `api` has one ready pod.
test: |
  [ "$(kubectl get deploy api -o jsonpath='{.status.readyReplicas}')" = "1" ]
hint: |
  `kubectl set env` changes a Deployment's variables and starts a rollout.
solution: |
  kubectl set env deploy/api DATABASE_URL=postgres://shop-db:5432/shop
  kubectl rollout status deploy/api --timeout=90s
```

### Drill 3: the release that never finishes

```setup
title: Drill 3: a release hangs
button: Break it
reset: true
run: |
  kubectl create deployment shop --image=bootcamp/app:v1 --replicas=3
  kubectl set resources deploy shop --limits=memory=64Mi
  kubectl rollout status deploy/shop --timeout=90s
  kubectl set image deploy/shop app=bootcamp/app:v9
```

```predict
A new image was rolled out and the rollout does not finish. Is the shop down?
---
No. A rolling update keeps the old pods until new ones are ready. The new pod never becomes ready, so the old three keep serving. A stuck rollout is usually a safe failure.
```

```sh run fails
kubectl rollout status deploy/shop --timeout=10s
```

```sh run
kubectl get pods
kubectl get rs
kubectl get events --field-selector reason=Failed
```

```output
NAME                    READY   STATUS             RESTARTS   AGE
shop-5556d79659-p98vp   1/1     Running            0          11s
shop-5556d79659-qxj5x   1/1     Running            0          11s
shop-5556d79659-r25fz   1/1     Running            0          10s
shop-7c989bbc55-5284x   0/1     ImagePullBackOff   0          10s
```

The events name the image and say it was not found. Two ways out: **undo** (back to what worked, the fast choice when users may be affected) or **fix forward** (set the right tag).

```task id=ts-drill-rollout
title: Finish or undo the release
kind: drill
text: |
  Bring `shop` to a state where the rollout is complete: three pods, all of the newest ReplicaSet, all ready, and no missing image.
test: |
  [ "$(kubectl get deploy shop -o jsonpath='{.status.updatedReplicas} {.status.readyReplicas} {.status.replicas}')" = "3 3 3" ] && ! kubectl get deploy shop -o jsonpath='{.spec.template.spec.containers[0].image}' | grep -q v9
hint: |
  `kubectl rollout history` and `kubectl rollout undo`, or `kubectl set image` with a tag that exists (`v2`).
solution: |
  kubectl rollout undo deploy/shop
  kubectl rollout status deploy/shop --timeout=90s
```

## When there is no shell in the container

Production images often contain only the program: no shell, no `wget`. On a real cluster you add a temporary **ephemeral container** with tools to the running pod.

```sh local
# join the pod and see the processes of the container "api"
kubectl debug -it api-7d9f8-abcde -n shop --image=busybox:1.37 --target=api -- sh
# a copy of the pod with a different command, to study a crashing container
kubectl debug api-7d9f8-abcde -n shop -it --copy-to=api-debug --container=api -- sh
# a shell on a node, with the node's disk under /host
kubectl debug node/worker-1 -it --image=busybox:1.37
```

Ephemeral containers cannot be removed from a pod; delete the pod when you finish. They share the pod's network, so `wget localhost:8080` tests the application without any Service in between. Debugging rights are powerful, so they are usually restricted ([[rbac]]).

> [!LAB]
> `kubectl debug` does not work in the browser cluster. Its images have tools, so use `kubectl exec` there.

## Habits that save hours

- **Compare with something that works**: the other environment, the previous revision, a healthy pod.
- **Test from the same place** as the failing caller. A request from your terminal skips DNS and NetworkPolicy.
- **Say "I do not know yet"** instead of presenting a guess as a fact.
- **Time-box** a hypothesis. After fifteen minutes with no progress, go back to observing, or ask for a second person.
- **Check the dull causes**: disk full, expired certificate, wrong clock, a change made by hand.

## Review

```task id=ts-review-store
title: A store that survives
kind: review
skill: data
text: |
  Run Valkey as a StatefulSet named `store` with one replica and a 1Gi volume claim template named `data` mounted at `/data`, with persistence switched on. Set the key `status` to `ok`, delete the pod, and show that the key is still there.
test: |
  [ "$(kubectl get sts store -n default -o jsonpath='{.status.readyReplicas} {.spec.volumeClaimTemplates[0].metadata.name}')" = "1 data" ] && [ "$(kubectl exec store-0 -n default -- valkey-cli get status)" = "ok" ] && kubectl get sts store -n default -o jsonpath='{.spec.template.spec.containers[0].args}' | grep -q appendonly
hint: |
  A StatefulSet needs a headless Service name, a `volumeClaimTemplates` entry, and `args: ["--appendonly", "yes", "--dir", "/data"]`. Give it `limits.memory: 96Mi` and wait about ten seconds for it to start.
solution: |
  printf '%s\n' 'apiVersion: apps/v1' 'kind: StatefulSet' 'metadata:' '  name: store' 'spec:' '  serviceName: store' '  replicas: 1' '  selector:' '    matchLabels: {app: store}' '  template:' '    metadata:' '      labels: {app: store}' '    spec:' '      containers:' '        - name: valkey' '          image: valkey/valkey:9' '          args: ["--appendonly", "yes", "--dir", "/data"]' '          resources:' '            limits: {memory: 96Mi}' '          volumeMounts:' '            - {name: data, mountPath: /data}' '  volumeClaimTemplates:' '    - metadata: {name: data}' '      spec:' '        accessModes: ["ReadWriteOnce"]' '        resources: {requests: {storage: 1Gi}}' > store.yaml
  kubectl apply -f store.yaml
  kubectl rollout status statefulset/store --timeout=120s
  kubectl wait --for=condition=Ready pod/store-0 --timeout=120s
  sleep 10
  kubectl exec store-0 -- valkey-cli set status ok
  sleep 2
  kubectl delete pod store-0
  kubectl wait --for=condition=Ready pod/store-0 --timeout=120s
  sleep 10
```

## What to remember

- State the symptom precisely, then narrow by layer until something is proven broken.
- One hypothesis, one change, then verify as the user sees it.
- If a change caused it, undo first and understand later.
- Start with pods, events, describe, previous logs and endpoints.
- Refused means nothing listens; timeout means something drops the packets.
- Exit code 137 is a kill, 1 is the program's own error.
- A stuck rollout keeps the old pods serving. Use that time well.

## Go deeper

- [Debug Services](https://kubernetes.io/docs/tasks/debug/debug-application/debug-service/): the Kubernetes documentation walks the whole path from DNS to kube-proxy, one check at a time.
- [Debug running pods](https://kubernetes.io/docs/tasks/debug/debug-application/debug-running-pod/): the official page on `describe`, logs, ephemeral containers and node shells.
- [Debugging DNS resolution](https://kubernetes.io/docs/tasks/administer-cluster/dns-debugging-resolution/): the official steps when names do not resolve.
- [A visual guide on troubleshooting Kubernetes deployments](https://learnkube.com/troubleshooting-deployments): LearnKube's flow chart from a pending pod to a silent Ingress.
- [Effective troubleshooting](https://sre.google/sre-book/effective-troubleshooting/): from Google's free SRE book. The method behind the method, with a worked case.
- [netshoot](https://github.com/nicolaka/netshoot): a community-maintained image full of network tools, made for `kubectl debug`.
- [iximiuz Labs challenges](https://labs.iximiuz.com/challenges): faults to solve on real machines in the browser, by Ivan Velichko and other authors. Needs an account; part is free, part paid.
