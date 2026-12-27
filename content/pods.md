---
summary: Write a Pod by hand, read every part of its description, and find out why a pod is not running.
time: 60 min
skills: pods
---

Everything you run on Kubernetes runs inside a pod. Deployments, StatefulSets and Jobs are all ways of saying "make pods for me". When something breaks, the pod is where the evidence is.

In this chapter you write a pod by hand, put more than one container in it, break it on purpose and read what Kubernetes tells you.

## What a pod is

A **container** is one program running in its own isolated view of a machine, with its own files (see [[containers]]). A **pod** is a small group of containers that always live together. Kubernetes places the whole group on one **node** (one machine of the cluster) and starts and stops it as one unit.

Look at what the containers in one pod share, and what they keep to themselves.

```mermaid
flowchart TD
  subgraph pod["Pod: one IP address, one node"]
    direction LR
    c1["Container: app<br/>own filesystem<br/>listens on 8080"]
    c2["Container: helper<br/>own filesystem"]
    vol[("Shared volume")]
    c1 --- vol
    c2 --- vol
    c2 -->|"localhost:8080"| c1
  end
  other["Another pod"] -->|"pod IP:8080"| c1
```

Containers in the same pod share:

- **The network.** The pod has one IP address. Its containers reach each other on `localhost`. Two of them cannot listen on the same port.
- **Volumes you give them.** A **volume** is a folder that exists outside a container's own files. A container only sees it if it mounts it.
- **Their fate.** They are scheduled together and deleted together.

They do **not** share their files or their process list. Each container has its own image.

> [!WHY]
> Why not just run containers? Some programs only make sense next to each other: a web server and the agent that ships its log files, or an app and a proxy that encrypts its traffic. They need to share `localhost` or a folder, and they must be on the same machine. A pod is that "same machine" promise. Putting both programs into one image would tie their releases together and hide one crash behind the other.

The usual pod has **one** application container. Add a second one only when it is a helper for the first. A web app and its database belong in different pods, because you scale, update and restart them at different times.

## The pod spec

You describe a pod in YAML (see [[yaml-and-api]]). The part called `spec` is the wish: which containers to run and how.

```yaml
apiVersion: v1
kind: Pod
metadata:
  name: example
  labels:
    app: example            # labels are how other objects find this pod
spec:
  restartPolicy: Always     # Always (default), OnFailure or Never
  volumes:                  # folders the pod offers to its containers
  - name: scratch
    emptyDir: {}
  initContainers: []        # run first, one after another, to completion
  containers:
  - name: app
    image: bootcamp/app:v1  # what to run
    imagePullPolicy: IfNotPresent
    command: []             # replaces the image's ENTRYPOINT
    args: []                # replaces the image's CMD
    env:                    # environment variables
    - name: MESSAGE
      value: "hello"
    ports:
    - containerPort: 8080   # documentation; opens and closes nothing
    volumeMounts:           # where a volume appears inside this container
    - name: scratch
      mountPath: /tmp/scratch
    resources:              # see the chapter on requests and limits
      limits:
        memory: 64Mi
```

### command, args, ENTRYPOINT, CMD

An image can say what to run when it starts. In a Dockerfile these are `ENTRYPOINT` (the program) and `CMD` (its default arguments). The pod spec can replace them.

| You set in the pod | What runs |
|---|---|
| nothing | the image's ENTRYPOINT + the image's CMD |
| `args` only | the image's ENTRYPOINT + your `args` |
| `command` only | your `command` (the image's CMD is dropped too) |
| `command` and `args` | your `command` + your `args` |

The names are confusing: `command` is Docker's ENTRYPOINT, and `args` is Docker's CMD. Neither runs through a shell. If you need pipes, `;` or `$VARIABLES`, ask for a shell yourself: `command: ["sh", "-c", "echo $HOME"]`.

### The other fields

- **`env`** sets environment variables. Values are strings: write `"8080"` and `"true"` with quotes, or the API rejects them. A program reads its environment once, when it starts.
- **`ports`** is only information. A program that listens on 9000 is reachable on 9000 whether or not you list it.
- **`imagePullPolicy`** says when the node downloads the image. `IfNotPresent` uses a copy the node already has. `Always` asks the registry every time which image the tag means now. `Never` only uses the local copy. If you leave it out, it is `Always` for the tag `latest` (or no tag) and `IfNotPresent` for any other tag.
- **`restartPolicy`** applies to every container in the pod. `Always` restarts a container whenever it exits, even with success. `OnFailure` restarts only after an error. `Never` leaves it. Servers use `Always`, one-off tasks use the other two (see [[jobs-daemonsets]]).

## Run your first pod

```setup
title: Start with a clean cluster
text: This deletes everything in the browser cluster, so the commands below behave as shown.
reset: true
```

This file is one pod with the course's demo web app. The page saves it in the terminal's home folder.

```yaml file=web.yaml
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
    ports:
    - containerPort: 8080
    env:
    - name: MESSAGE
      value: "from the pod spec"
    resources:
      limits:
        memory: 64Mi
```

```predict
You send this file to the cluster and ask for the pod at once. What STATUS do you expect, and is the program already running?
---
Usually `Pending` or `ContainerCreating`, for a moment. The API server has only stored your wish. The scheduler still has to choose a node, and the kubelet (the agent on that node) still has to fetch the image and start the container.
```

```sh run
kubectl apply -f web.yaml
kubectl get pod web
kubectl wait --for=condition=Ready pod/web --timeout=90s
kubectl get pod web -o wide
```

```output
NAME   READY   STATUS    RESTARTS   AGE
web    0/1     Pending   0          0s
pod/web condition met
NAME   READY   STATUS    RESTARTS   AGE   IP           NODE    NOMINATED NODE   READINESS GATES
web    1/1     Running   0          0s    10.244.0.2   tab-1   <none>           <none>
```

`READY 1/1` means one of one containers is ready. The pod has its own IP and sits on a node. Your IP, node and ages will differ, here and in every output below.

Open **Visualize** and look at what the last command changed: the pod went from Pending to Running, and you can see which component did each step.

Now talk to it, and read what it printed. The first line stores the pod's IP in a shell variable.

```sh run
IP=$(kubectl get pod web -o jsonpath='{.status.podIP}'); wget -qO- http://$IP:8080/
kubectl logs web
```

```output
Hello from web | version v1 | color blue
message: from the pod spec
19:32:19 starting app v1 (blue) on web, pid 1, uid 65534
19:32:19 listening on :8080
```

`kubectl logs` shows what the program wrote to its standard output. Programs in containers should log there and not into files, so that the cluster can collect the lines.

You can also run a command inside the container:

```sh run
kubectl exec web -- ps
kubectl exec web -- env
```

## Read `kubectl describe pod`

`describe` is the most useful command for one pod. It puts the spec, the current state and the recent events on one page.

```sh run
kubectl describe pod web
```

A shortened copy of the output:

```output
Name:             web
Namespace:        default
Node:             tab-1/10.0.1.1
Labels:           app=web
Status:           Running
IP:               10.244.0.2
Containers:
  app:
    Image:          bootcamp/app:v1
    Port:           8080/TCP
    State:          Running
      Started:      Sun, 27 Dec 2026 01:02:19 +0530
    Ready:          True
    Restart Count:  0
    Limits:
      memory:  64Mi
    Environment:
      MESSAGE:  from the pod spec
    Mounts:
      /var/run/secrets/kubernetes.io/serviceaccount from kube-api-access-gpwzh (ro)
Conditions:
  Type                        Status
  PodScheduled                True
  Initialized                 True
  ContainersReady             True
  Ready                       True
QoS Class:                   Burstable
Events:
  Type    Reason     From               Message
  Normal  Scheduled  default-scheduler  Successfully assigned default/web to tab-1
  Normal  Pulled     kubelet            Successfully pulled image "bootcamp/app:v1"
  Normal  Created    kubelet            Created container: app
  Normal  Started    kubelet            Started container app
```

Read it from the top:

| Block | What to check |
|---|---|
| `Node`, `Status`, `IP` | Was it placed? Does it have an address? |
| `Containers` → `State` | What each container is doing now, with a reason if it is not running |
| `Last State` | Why the previous run ended (only after a restart) |
| `Restart Count` | A number that keeps growing means a crash loop |
| `Limits`, `Environment`, `Mounts` | What the container really got. Compare with what you meant |
| `Conditions` | How far the pod came: scheduled, initialized, ready |
| `Events` | What the scheduler and kubelet did, and what failed. **Read this first when something is wrong** |

The `Mounts` line you did not write is the pod's identity: a token for talking to the API, covered in [[rbac]]. Events are kept for about an hour, then they disappear.

```task id=pods-hello
title: Run a pod of your own
text: |
  Run a pod named `hello` from the image `bootcamp/app:v2`, with the environment variable `MESSAGE` set to `hi there`. Get it Ready.
test: |
  [ "$(kubectl get pod hello -o jsonpath='{.spec.containers[0].image}')" = "bootcamp/app:v2" ] && [ "$(kubectl get pod hello -o jsonpath='{.spec.containers[0].env[0].value}')" = "hi there" ] && [ "$(kubectl get pod hello -o jsonpath='{.status.containerStatuses[0].ready}')" = "true" ]
hint: |
  `kubectl run NAME --image=IMAGE --env=KEY=VALUE`. Quote the whole `--env` value if it has a space.
solution: |
  kubectl run hello --image=bootcamp/app:v2 --env="MESSAGE=hi there"
  kubectl wait --for=condition=Ready pod/hello --timeout=90s
```

## Phases, states and the STATUS column

There are three different things that sound alike.

The **phase** is one rough word for the whole pod:

```mermaid
stateDiagram-v2
  [*] --> Pending: accepted by the API
  Pending --> Running: placed, at least one container runs
  Running --> Succeeded: all containers ended with 0
  Running --> Failed: all containers ended, one with an error
  Succeeded --> [*]
  Failed --> [*]
```

There is also `Unknown`, when the cluster has lost contact with the node.

Each **container** has its own state: `Waiting` (with a reason), `Running`, or `Terminated` (with a reason and an exit code). An **exit code** is the number a program returns when it ends: 0 means success.

The **STATUS column** of `kubectl get pods` is neither of these. kubectl picks the most telling word it can find, often the reason of a waiting or terminated container:

| STATUS | What it means | Look at |
|---|---|---|
| `Pending` | Not running anywhere yet. Often no node fits, or a volume is missing | `describe`, Events |
| `ContainerCreating` | Placed on a node. Image and volumes are being prepared | Events, if it stays |
| `Running` | At least one container runs. Check `READY` too: `0/1 Running` is not working yet | probes, logs |
| `Completed` | All containers ended with exit code 0 | normal for a one-off task |
| `Error` | A container ended with a non-zero code and will not be restarted (or not yet) | logs, exit code |
| `CrashLoopBackOff` | The container keeps ending. Kubernetes waits longer before each new try | logs, `Last State` |
| `ErrImagePull`, `ImagePullBackOff` | The image cannot be downloaded. The second word means "waiting before the next try" | the image name in Events |
| `Init:0/2`, `Init:Error` | Init containers have not finished | `logs -c <init name>` |
| `Terminating` | Deletion was asked for. The containers are being stopped | [[probes-and-lifecycle]] |

> [!LAB]
> In the browser cluster a deleted pod disappears at once, so you will not catch `Terminating` here. On a real cluster it lasts up to the grace period, 30 seconds by default.

See the two finished states yourself. These pods are told never to restart.

```sh run
kubectl run done1 --image=busybox:1.37 --restart=Never -- echo finished
kubectl run err1 --image=busybox:1.37 --restart=Never -- sh -c 'echo oh no; exit 3'
sleep 10
kubectl get pods done1 err1
kubectl logs err1
kubectl get pod err1 -o jsonpath='{.status.phase} {.status.containerStatuses[0].state.terminated.exitCode}{"\n"}'
```

```output
NAME    READY   STATUS      RESTARTS   AGE
done1   0/1     Completed   0          10s
err1    0/1     Error       0          10s
oh no
Failed 3
```

The logs of a finished pod are still there. The pod stays until someone deletes it. Clean up, so the cluster keeps room:

```sh run
kubectl delete pod done1 err1 hello --ignore-not-found
```

## More than one container

### Init containers

An **init container** runs to completion *before* the application containers start. If there are several, they run one at a time, in order. If one fails, the pod does not go on.

Use them for preparation: wait for something, download a file, set up a folder. The preparation tools stay out of the application image.

### Sidecars

A **sidecar** is a helper that runs *beside* the application for the whole life of the pod: a log shipper, a proxy, a metrics agent. In current Kubernetes you declare it as an init container with `restartPolicy: Always`. That gives you three things a plain second container does not:

1. It starts **before** the application containers.
2. It does not stop a Job from finishing.
3. It is stopped **after** the application containers.

Follow the start order, from top to bottom.

```mermaid
sequenceDiagram
  participant k as kubelet
  participant i as prepare (init)
  participant s as logger (sidecar)
  participant a as app containers
  k->>i: start
  i-->>k: exit 0
  k->>s: start, keeps running
  k->>a: start
```

Other patterns have names too. An **adapter** changes the app's output into another format. An **ambassador** is a local proxy, so the app talks to `localhost` and the helper finds the real server. They are all sidecars with different jobs.

### Try it

This pod has one init container, one sidecar and two app containers. `writer` asks `web` for a page every five seconds over `localhost` and writes the answer into a shared file. `logger` prints that file.

```yaml file=two.yaml
apiVersion: v1
kind: Pod
metadata:
  name: two
spec:
  volumes:
  - name: shared
    emptyDir: {}            # an empty folder that lives as long as the pod
  initContainers:
  - name: prepare
    image: busybox:1.37
    command: ["sh", "-c", "echo 'written by the init container' > /data/start.txt"]
    volumeMounts: [{name: shared, mountPath: /data}]
    resources: {limits: {memory: 48Mi}}
  - name: logger
    image: busybox:1.37
    restartPolicy: Always   # this makes it a sidecar
    command: ["sh", "-c", "touch /data/app.log; tail -F /data/app.log"]
    volumeMounts: [{name: shared, mountPath: /data}]
    resources: {limits: {memory: 48Mi}}
  containers:
  - name: writer
    image: busybox:1.37
    command: ["sh", "-c", "while true; do wget -qO- http://localhost:8080/ >> /data/app.log 2>&1; sleep 5; done"]
    volumeMounts: [{name: shared, mountPath: /data}]
    resources: {limits: {memory: 48Mi}}
  - name: web
    image: bootcamp/app:v2
    resources: {limits: {memory: 64Mi}}
```

```predict
The `writer` container has no web server. What happens when it calls `http://localhost:8080/`?
---
It gets the answer from the `web` container. Both use the pod's network, so `localhost` is the same for them.
```

```sh run
kubectl apply -f two.yaml
kubectl get pod two
kubectl wait --for=condition=Ready pod/two --timeout=90s
sleep 8
kubectl get pod two
kubectl logs two -c logger --tail=4
kubectl exec two -c writer -- cat /data/start.txt
kubectl exec two -c writer -- ps
```

```output
NAME   READY   STATUS     RESTARTS   AGE
two    0/3     Init:0/2   0          0s
pod/two condition met
NAME   READY   STATUS    RESTARTS   AGE
two    3/3     Running   0          8s
wget: can't connect to remote host (127.0.0.1): Connection refused
Hello from two | version v2 | color green
written by the init container
PID   USER     TIME  COMMAND
    1 root      0:00 sh -c while true; do wget -qO- http://localhost:8080/ >> /data/app.log 2>&1; sleep 5; done
    5 root      0:00 sleep 5
    7 root      0:00 ps
```

Four things to notice:

- `READY` counts 3: `writer`, `web` and the sidecar. The finished init container is not counted.
- The first line in the log may be `Connection refused`. App containers in a pod start at about the same time, so `writer` can be faster than `web`. Containers must cope with a helper or a partner that is not ready yet.
- `ps` in `writer` shows only `writer`'s own processes. The web server is not in the list.
- With several containers, say which one you mean: `-c <name>`.

```task id=pods-sidecar
title: Share a folder between two containers
text: |
  Create a pod named `relay` with two containers called `maker` and `reader`, both `busybox:1.37`, and one `emptyDir` volume mounted at `/shared` in both. `maker` writes the word `ready` into `/shared/status` and then sleeps. `reader` just sleeps. Get the pod to `2/2`.
test: |
  [ "$(kubectl exec relay -c reader -- cat /shared/status)" = "ready" ]
hint: |
  Copy the `volumes` and `volumeMounts` parts of `two.yaml` into a new file (`vi relay.yaml`), keep two containers, and apply it.
solution: |
  kubectl run relay --image=busybox:1.37 --overrides='{"spec":{"volumes":[{"name":"s","emptyDir":{}}],"containers":[{"name":"maker","image":"busybox:1.37","command":["sh","-c","echo ready > /shared/status; sleep 3600"],"volumeMounts":[{"name":"s","mountPath":"/shared"}],"resources":{"limits":{"memory":"48Mi"}}},{"name":"reader","image":"busybox:1.37","command":["sleep","3600"],"volumeMounts":[{"name":"s","mountPath":"/shared"}],"resources":{"limits":{"memory":"48Mi"}}}]}}'
  kubectl wait --for=condition=Ready pod/relay --timeout=90s
```

## Why you rarely create bare pods

A pod that you create yourself is called a **bare pod**. Nothing watches over it.

```predict
You delete the pod `web`. Does the cluster make a new one?
---
No. You asked for one pod object, you removed it, and nothing else wants it to exist.
```

```sh run
kubectl delete pod web relay two --ignore-not-found
kubectl get pods
```

A bare pod is not recreated if you delete it, if its node fails, or if it is evicted. It cannot be updated to a new image with a rolling change, and there is only one of it. A **controller** solves this: a program in the cluster that keeps comparing what you asked for with what exists. A Deployment keeps a number of identical pods alive ([[deployments]]). A StatefulSet, a Job and a DaemonSet do the same with other rules.

```mermaid
flowchart TD
  bare["Bare pod"] -->|deleted| gone["Gone"]
  dep["Deployment: 'I want 3'"] --> rs["ReplicaSet"]
  rs --> p1["Pod"]
  rs --> p2["Pod"]
  rs --> p3["Pod (deleted)"]
  rs -->|makes a new one| p4["Pod"]
```

Bare pods are still useful for learning and for a quick test client.

> [!NOTE]
> A container that crashes is restarted **in the same pod**. A pod is never "restarted" or moved: when one is replaced, the new pod has a new name and a new IP. This is why nothing should depend on a pod's IP (see [[services]]).

## Break it

Now cause the common failures and read the evidence. Three pods, three different mistakes:

1. An image that does not exist (`v9`).
2. A command that is not in the image.
3. An app that needs a setting it did not get. The demo app exits if the variable named in `REQUIRE_ENV` is missing.

```sh run
kubectl run badimage --image=bootcamp/app:v9
kubectl run badcommand --image=bootcamp/app:v1 --command -- /no/such/binary
kubectl run noenv --image=bootcamp/app:v1 --env=REQUIRE_ENV=DATABASE_URL
sleep 20
kubectl get pods
```

```output
NAME         READY   STATUS             RESTARTS     AGE
badcommand   0/1     CrashLoopBackOff   2 (3s ago)   20s
badimage     0/1     ErrImagePull       0            20s
noenv        0/1     CrashLoopBackOff   2 (4s ago)   20s
```

`STATUS` tells you where to look next. Work in this order.

```mermaid
flowchart TD
  s["1. kubectl get pods<br/>what is the STATUS?"] --> d["2. kubectl describe pod<br/>State, Last State, Events"]
  d --> q{"Did the container ever start?"}
  q -->|no| ev["The answer is in Events:<br/>image, volume, config, scheduling"]
  q -->|yes| l["3. kubectl logs<br/>what did the program say?"]
  l --> e["4. kubectl exec<br/>only if it is still running"]
```

### The image cannot be pulled

The container never started, so there are no logs. Read the events.

```sh run
kubectl describe pod badimage
```

```output
Events:
  Type     Reason     From     Message
  Warning  Failed     kubelet  Failed to pull image "bootcamp/app:v9": ... docker.io/bootcamp/app:v9: not found
  Warning  Failed     kubelet  Error: ErrImagePull
  Normal   BackOff    kubelet  Back-off pulling image "bootcamp/app:v9"
```

`not found` means the name or tag is wrong. On a real cluster you may also see `unauthorized` (no credentials for a private registry) or a timeout (the node cannot reach the registry).

### The command does not exist

```sh run
kubectl describe pod badcommand
```

```output
Events:
  Warning  Failed   kubelet  Error: failed to create containerd task: ... exec: "/no/such/binary": no such file or directory
  Warning  BackOff  kubelet  Back-off restarting failed container badcommand in pod badcommand_default(...)
```

The image is fine, but the program could not be started. Again there is nothing to read in the logs, because no program ran:

```sh run fails
kubectl logs badcommand
```

### The program starts and gives up

```sh run
kubectl logs noenv
kubectl get pod noenv -o jsonpath='{.status.containerStatuses[0].lastState.terminated.exitCode}{"\n"}'
```

```output
19:33:55 starting app v1 (blue) on noenv, pid 1, uid 65534
19:33:55 FATAL: the required variable DATABASE_URL is not set
1
```

Here the events only say "back-off restarting". The reason is in the program's own words, in the logs. This is the most common crash in real life: a missing variable, a wrong password, an address that does not answer.

> [!TRAP]
> People read the logs of a crash-looping pod, see nothing, and stop. The current container may have only just started. Use `kubectl logs <pod> --previous` to read the run that died. The browser cluster does not support `--previous`.

You cannot edit most fields of a running pod. To repair it, delete it and create a correct one.

```task id=pods-repair
title: Repair the crashing pod
text: |
  Make the pod `noenv` run. Keep the image `bootcamp/app:v1` and keep `REQUIRE_ENV=DATABASE_URL`. Give the app what it asks for (any value will do).
test: |
  [ "$(kubectl get pod noenv -o jsonpath='{.status.containerStatuses[0].ready}')" = "true" ] && [ "$(kubectl get pod noenv -o jsonpath='{.spec.containers[0].env[?(@.name=="REQUIRE_ENV")].value}')" = "DATABASE_URL" ]
hint: |
  Delete the pod, then run it again with a second `--env`.
solution: |
  kubectl delete pod noenv
  kubectl run noenv --image=bootcamp/app:v1 --env=REQUIRE_ENV=DATABASE_URL --env=DATABASE_URL=db.example.com
  kubectl wait --for=condition=Ready pod/noenv --timeout=90s
```

Remove the broken pods:

```sh run
kubectl delete pod badimage badcommand noenv
```

## In production

A real cluster gives you more tools for the same steps.

```sh local
# the logs of the run that died
kubectl logs web --previous

# events of one namespace, newest last
kubectl get events -n shop --sort-by=.lastTimestamp

# add a temporary debug container to a running pod that has no shell
kubectl debug -it web --image=busybox:1.37 --target=app
```

Things that are usually different there:

- **Images have no shell.** Small production images often contain only the program, so `kubectl exec ... -- sh` fails. That is what `kubectl debug` is for.
- **Logs are collected.** `kubectl logs` only reads what the node still has. A log system keeps them after the pod is gone (see [[observability]]).
- **Tags never move.** Teams give every build its own tag, or use the image digest (a fingerprint such as `@sha256:...`). Then every node runs the same bytes.
- **Pods have requests, limits, probes and a security context.** See [[resources]], [[probes-and-lifecycle]] and [[pod-security]].

## Review

```task id=pods-review-kubectl
title: Make, label and annotate without a file
skill: kubectl
kind: review
text: |
  In a new namespace named `review`, run a pod named `probe` from `busybox:1.37` that sleeps for an hour. Give it the label `team=blue` and the annotation `owner=shop`.
test: |
  [ "$(kubectl get pods -n review -l team=blue -o jsonpath='{.items[0].metadata.name}')" = "probe" ] && [ "$(kubectl get pod probe -n review -o jsonpath='{.metadata.annotations.owner}')" = "shop" ]
hint: |
  `create namespace`, `run ... -n`, `label`, `annotate`.
solution: |
  kubectl create namespace review
  kubectl run probe -n review --image=busybox:1.37 -- sleep 3600
  kubectl label pod probe -n review team=blue
  kubectl annotate pod probe -n review owner=shop
```

## What to remember

- A pod is one or more containers that share one IP, `localhost` and chosen volumes, on one node.
- `command` replaces ENTRYPOINT, `args` replaces CMD. There is no shell unless you ask for one.
- Init containers run first and must finish. A sidecar is an init container with `restartPolicy: Always`.
- The STATUS column is a summary. The real story is in `describe`: container state, last state, events.
- Debug in order: status, describe and events, logs, exec.
- No container started means read the events. A program that exits means read its logs.
- A bare pod is never replaced. Let a controller such as a Deployment own your pods.

## Go deeper

- [Pod Lifecycle](https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/): the official page on phases, container states, conditions and restart behaviour. It is the reference behind the STATUS column.
- [Sidecar Containers](https://kubernetes.io/docs/concepts/workloads/pods/sidecar-containers/): how sidecars start, stop and count against resources, and how they differ from init containers.
- [Debug Running Pods](https://kubernetes.io/docs/tasks/debug/debug-application/debug-running-pod/): the next step after this chapter: ephemeral debug containers for images with no shell, copies of a pod, and a shell on the node.
- [A visual guide on troubleshooting Kubernetes deployments](https://learnkube.com/troubleshooting-deployments): LearnKube's flowchart and article that walk from a pending or crashing pod on to Services and Ingress.
- [Killercoda: CKAD practice](https://killercoda.com/ckad): free tasks on a real cluster, checked automatically (sign-in needed), in the style of the application developer exam.
- [Kubernetes for the Absolute Beginners](https://kodekloud.com/courses/kubernetes-for-the-absolute-beginners-hands-on-tutorial): a video course by KodeKloud with browser labs on pods, YAML and Deployments (paid).
