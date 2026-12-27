---
summary: Use the cluster in this page with confidence: the terminal, the Run buttons, the Visualize tab, and the limits of a cluster that lives in a browser.
time: 30 min
skills: kubectl
---

The whole course is practised on a Kubernetes cluster that runs inside this browser tab. This chapter shows what it is made of and how to work with it. You will start an application, kill it, reach it over the network and update it, and watch each step in the Visualize tab. You do not need to understand every word yet: every command here gets its own chapter later. The goal now is to know the tools.

## What runs where

Kubernetes is a set of programs. Normally they run on several servers. Here they are compiled to WebAssembly, a format that browsers can run at close to normal speed, and they run inside your tab. Look at the three groups in the picture: the control plane that decides, the nodes that run pods, and the files this site serves.

```mermaid
flowchart TD
  subgraph tab["Your browser"]
    term["Terminal<br/>kubectl"] --> api
    subgraph cp["Control plane (a background worker of the page)"]
      api["API server"] --> store[("etcd<br/>the cluster's memory")]
      ctrl["Controllers"] --> api
      sched["Scheduler"] --> api
    end
    subgraph n1["Node tab-1 (this page)"]
      k1["Kubelet"] --> p1["Pods"]
    end
    subgraph n2["Node tab-2 (a hidden session)"]
      k2["Kubelet"] --> p2["Pods"]
    end
    k1 --> api
    k2 --> api
  end
  site["This website<br/>static files"] -->|"container images"| k1
  site -->|"container images"| k2
```

| Part | What it is here | What it is on a real cluster |
|---|---|---|
| API server, etcd, controllers, scheduler | The real Kubernetes programs (version 1.38), compiled to WebAssembly, running in a background worker of the page | The same programs on control plane servers |
| Node | A session of the page. `tab-1` is the terminal you see. `tab-2` is a hidden second session. | A server or virtual machine |
| Pod | An unchanged Linux container image, running on a Linux kernel that is itself compiled to WebAssembly | The same image, on the server's kernel |
| Image registry | A folder of files on this website | A registry such as Docker Hub or a cloud registry |
| `kubectl` | The real `kubectl`, in the terminal of the page | The same, on your laptop |

The engine is an open-source project called [Tabernetes](https://github.com/jkroepke/tabernetes). What matters for you: the API, the objects and the behaviour of the controllers are those of real Kubernetes, because they *are* real Kubernetes. What differs is listed at the end of this chapter.

> [!WHY]
> A simulator that only imitates `kubectl` output would teach you its author's idea of Kubernetes. Here a rollout takes the steps it really takes, an error message is the real error message, and a mistake in your YAML is rejected by the real validation.

## Start it

```setup
title: Start with a clean cluster
text: This deletes everything in the browser cluster, so the commands below behave as shown.
reset: true
```

The panel on the right has three views: **Terminal**, **Visualize** and **Both**. Choose **Both** if your screen is tall enough. **Wider** gives the panel more room, and you can drag its left edge.

```sh run
kubectl get nodes
kubectl version
kubectl get namespaces
```

```output
NAME    STATUS   ROLES     AGE   VERSION
tab-1   Ready    browser   0s    v1.38.0
tab-2   Ready    browser   0s    v1.38.0
Client Version: v1.38.0
Kustomize Version: v5.8.3
Server Version: v1.38.0
NAME              STATUS   AGE
default           Active   1s
kube-flannel      Active   1s
kube-node-lease   Active   1s
kube-public       Active   1s
kube-system       Active   1s
```

Two nodes, and five namespaces. A namespace is a named area inside the cluster that keeps objects apart. Yours go into `default` unless you say otherwise. The other four belong to the cluster itself, and the Visualize tab hides them until you ask for them.

## The terminal

The terminal is small on purpose. It has `kubectl` and a handful of text tools, and nothing else.

| You can use | Notes |
|---|---|
| `kubectl`, or `k` for short | Everything the real one does, with the exceptions listed at the end. |
| `wget -qO- URL` | Fetches a URL and prints the answer. This replaces `curl`, which does not exist here. It reaches pod addresses and Service addresses. |
| `grep`, `head -n`, `tail -n`, `cut -d -f`, `sort`, `uniq`, `wc`, `tr`, `base64` | For filtering output. |
| `cat`, `ls`, `mkdir -p`, `rm`, `tee`, `touch`, `vi` | Files in the terminal's home folder. |
| `echo`, `printf`, `seq`, `sleep`, `xargs`, `test` | Small helpers. |
| Variables, `$(...)`, pipes, `for` and `while` loops | Normal shell behaviour. |

There is no `curl`, `jq`, `sed`, `awk`, `helm` or `docker`. Where a chapter needs one of them, the commands are marked *Your machine*.

Four buttons belong to the panel:

| Button | What it does | When to use it |
|---|---|---|
| **Run** (on a block) | Types the block into the terminal, one command after the other, and waits for each. | Any time. You can also type the commands yourself: the page notices both. |
| **Apply** (on a file) | Runs `kubectl apply -f` for that file. The file is already in the terminal: the page saves every file of a chapter for you. | When the text says so. |
| **Stop** | Sends Ctrl-C to the terminal. | A command does not come back. |
| **Reset** | Deletes everything in the cluster and every file in the terminal. It takes about one second. | You want a clean start, or the cluster is in a state you cannot explain. |

> [!TIP]
> Typing commands by hand is slower and better. Use **Run** when you want to see an effect quickly, and type when you want to remember the command. Tasks never have a Run button until you open their solution.

## Your first application

A Deployment is the object that says "keep this many copies of this program running". Each copy runs in a pod. The image `bootcamp/app:v1` is a small web server made for this course.

```predict
You are about to ask for two copies. The cluster has two nodes. Where do you expect the two pods to run?
---
One on each node. The scheduler spreads the pods of one Deployment over the nodes when it can, so that losing a node does not take down every copy.
```

```sh run
kubectl create deployment hello --image=bootcamp/app:v1 --replicas=2
kubectl rollout status deploy/hello --timeout=90s
kubectl get pods -o wide
```

```output
deployment.apps/hello created
Waiting for deployment "hello" rollout to finish: 0 of 2 updated replicas are available...
Waiting for deployment "hello" rollout to finish: 1 of 2 updated replicas are available...
deployment "hello" successfully rolled out
NAME                    READY   STATUS    RESTARTS   AGE   IP           NODE    NOMINATED NODE   READINESS GATES
hello-8d7b8d559-rqwmx   1/1     Running   0          1s    10.244.0.2   tab-1   <none>           <none>
hello-8d7b8d559-zp8ng   1/1     Running   0          1s    10.244.1.2   tab-2   <none>           <none>
```

The random endings of the pod names will be different for you. `kubectl rollout status` waits until the Deployment has what it asked for, which is why the course uses it in place of "wait a few seconds".

## The Visualize tab

You typed one line. Five programs then did the work, and none of that showed in the terminal. Open **Visualize** (or **Both**).

### What changed

The top card belongs to the last command that changed something. For `kubectl create deployment hello` it shows:

- **Who acted.** A row of five stations, lit when they took part: *You* sent the request, the *API server* checked and stored it, *Controllers* (here the deployment and the replicaset controller) made the objects that were missing, the *Scheduler* chose a node for each pod, and the *Kubelet* on that node pulled the image and started the container.
- **A list of objects**, each with a sign: `+` created, `~` changed, `−` deleted. You asked for one object and got four kinds: a Deployment, a ReplicaSet (the object that counts the copies) and two Pods.
- **A trail for each pod**, for example `Pending → ContainerCreating → Running on tab-1`. That is the pod's life so far.
- **Events**: the cluster's own log of who did what, in order.

This is the same chain as a picture. Read it from left to right: each program only talks to the API server, and each reacts to what the one before it stored.

```mermaid
sequenceDiagram
  participant you as You (kubectl)
  participant api as API server
  participant ctrl as Controllers
  participant sched as Scheduler
  participant kubelet as Kubelet on a node
  you->>api: create Deployment hello, 2 copies
  api-->>ctrl: a new Deployment exists
  ctrl->>api: create ReplicaSet, then 2 Pods
  api-->>sched: 2 Pods have no node
  sched->>api: pod 1 to tab-1, pod 2 to tab-2
  api-->>kubelet: a Pod is assigned to you
  kubelet->>api: image pulled, container started, Ready
```

Commands that only read, such as `kubectl get` and `kubectl describe`, change nothing. The tab says so in one grey line and keeps showing the last command that did change something, because the cluster may still be working on it.

A list at the top of the card lets you go back to earlier commands.

### The cluster now

Below that is a map of the current state. It refreshes about once a second.

| Section | What it shows | What to look for |
|---|---|---|
| Nodes | One card per node with its pods as chips, and a bar for how full it is (eight pods fit on a node here). | Where pods landed. Pods that found no node appear in their own red-edged card. |
| Workloads | Each Deployment with its ReplicaSets and their pods, and the same for StatefulSets, DaemonSets, Jobs and CronJobs. | During an update you see two ReplicaSets: the old one emptying while the new one fills. |
| Network | Each Service with the pods it sends traffic to. | A Service without pods says why: no pod has the labels, the pods are not ready, or the port is wrong. |
| Configuration and storage | ConfigMaps, Secrets (keys only, never values) and volume claims, with the pods that use them. | A claim that stays `Pending`. |
| Rules, access and extensions | Quotas, limits, autoscalers, roles and bindings, your own resource types. | Appears only when such objects exist. |
| Latest events | The newest events of your namespaces. | Lines in red are warnings. |

Pod chips use four colours: green is running and ready, amber and pulsing is on its way, red is failing (the reason is written on the chip), and a dashed outline is being deleted. A small `↻3` on a chip counts restarts.

Three more things the tab does:

- **Click any object** to see its `kubectl describe`, with a button that runs the same command in the terminal.
- **Hover** over an object to highlight it everywhere it appears, for example a pod on its node and under its ReplicaSet.
- **The namespace list** at the top right of the map switches between your namespaces, a single one, and everything including the cluster's own.

## Kill a pod and watch

```predict
You delete both pods of `hello`. Ten seconds later, how many pods are there, and are they the same pods?
---
Two, and they are new ones with new names and new IP addresses. The ReplicaSet controller compares "wanted: 2" with "found: 0" and creates two pods. Nobody restarted anything: the old pods are gone for good. This is the central idea of Kubernetes. You state what you want, and controllers keep making the cluster match.
```

Keep the Visualize tab open and run this.

```sh run
kubectl delete pod -l app=hello --wait=false
kubectl rollout status deploy/hello --timeout=90s
kubectl get pods
```

```output
pod "hello-8d7b8d559-rqwmx" deleted from default namespace
pod "hello-8d7b8d559-zp8ng" deleted from default namespace
deployment "hello" successfully rolled out
NAME                    READY   STATUS    RESTARTS   AGE
hello-8d7b8d559-6cvwf   1/1     Running   0          0s
hello-8d7b8d559-6p4gk   1/1     Running   0          0s
```

In **What changed** you see two pods with `−` and two with `+`, and the *Controllers* station names the replicaset controller. You deleted; it created.

## Reach the application

Pods come and go, and each new one has a new address. A Service is a fixed address in front of them.

```sh run
kubectl expose deployment hello --port=80 --target-port=8080
kubectl get service hello
IP=$(kubectl get service hello -o jsonpath={.spec.clusterIP})
wget -qO- $IP
```

```output
service/hello exposed
NAME    TYPE        CLUSTER-IP      EXTERNAL-IP   PORT(S)   AGE
hello   ClusterIP   10.96.120.235   <none>        80/TCP    0s
Hello from hello-8d7b8d559-6cvwf | version v1 | color blue
```

The application answered through the Service's address. In the **Network** section of the map the Service `hello` now lists the two pods it sends traffic to.

The third line stored the address in a shell variable, `IP`. The variable lives in the terminal until you reset it. Two more things the application can tell you:

```sh run
wget -qO- $IP/env | head -n 6
kubectl logs deploy/hello | tail -n 3
```

```output
COLOR=blue
HOME=/home
HOSTNAME=hello-8d7b8d559-6cvwf
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
VERSION=v1
19:54:34 starting app v1 (blue) on hello-8d7b8d559-6cvwf, pid 1, uid 65534
19:54:34 listening on :8080
```

> [!LAB]
> From this terminal, a Service address always reaches the same pod. To see a Service spread requests over its pods, call it from inside another pod. The [[services]] chapter does that. Names such as `hello.default.svc` also only work from inside pods, so the terminal uses addresses.

```task id=tour-scale
title: Run four copies of `hello`
text: |
  Change the Deployment `hello` so that four pods run and are ready. Watch the node cards fill while it happens.
test: |
  [ "$(kubectl get deploy hello -o jsonpath='{.status.readyReplicas}')" = "4" ]
hint: |
  `kubectl scale` changes the number of copies a Deployment asks for.
solution: |
  kubectl scale deployment hello --replicas=4
  kubectl rollout status deploy/hello --timeout=90s
```

## Change the version

`bootcamp/app:v2` is the same application in green. Replacing the image starts a rolling update: new pods are started and old ones removed a few at a time, so the Service always has pods to send traffic to.

```predict
While the update runs, how many ReplicaSets does the Deployment have?
---
Two. The old one, for version 1, is scaled down step by step while a new one, for version 2, is scaled up. Afterwards the old one stays with zero pods, which is what makes a rollback possible.
```

```sh run
kubectl set image deployment/hello app=bootcamp/app:v2
kubectl rollout status deploy/hello --timeout=90s
wget -qO- $IP
```

```output
deployment.apps/hello image updated
Waiting for deployment "hello" rollout to finish: 2 out of 4 new replicas have been updated...
Waiting for deployment "hello" rollout to finish: 1 old replicas are pending termination...
deployment "hello" successfully rolled out
Hello from hello-84687594c8-s97hh | version v2 | color green
```

In **Workloads**, the Deployment `hello` now shows one ReplicaSet with pods and a line "kept for rollback: revision 1". The [[deployments]] chapter explains every step of this.

```task id=tour-second-app
title: A second application behind its own Service
text: |
  Run a Deployment named `second` with two ready pods of the image `bootcamp/app:v2`, and a Service named `second` on port 80 that sends traffic to them (the application listens on port 8080).
test: |
  [ "$(kubectl get deploy second -o jsonpath='{.status.readyReplicas}')" = "2" ] && [ "$(kubectl get endpointslices -l kubernetes.io/service-name=second -o jsonpath='{.items[*].endpoints[*].addresses[0]}' | wc -w)" = "2" ]
hint: |
  The same two commands as for `hello`: `kubectl create deployment` and `kubectl expose`. The Visualize tab tells you when a Service has no pods, and why.
solution: |
  kubectl create deployment second --image=bootcamp/app:v2 --replicas=2
  kubectl rollout status deploy/second --timeout=90s
  kubectl expose deployment second --port=80 --target-port=8080
```

## The images you can use

Pods here cannot reach the internet, so they can only run images that this site serves. An image name that is not in this list ends in `ErrImagePull`, which some chapters use on purpose.

| Image | What it is | Used for |
|---|---|---|
| `bootcamp/app:v1`, `:v2` | The course's demo web server, blue and green | Almost everything |
| `bootcamp/app:v3` | The same, but it exits right after starting | Showing a failed release |
| `busybox:1.37` | A tiny Linux with a shell and basic tools | Helper pods, init containers, Jobs |
| `alpine:3.25` | A small Linux distribution | Helper pods that need more tools |
| `nginx:1.30`, `nginx:1.31` | The nginx web server | A second kind of workload, version updates |
| `valkey/valkey:9` | Valkey, an in-memory data store that speaks the Redis protocol | Storage, StatefulSets, a real backing service |

### The demo application

`bootcamp/app` listens on port 8080 and can be told to misbehave, which is what makes it useful for learning.

| Address | What it does |
|---|---|
| `/` | Says hello with the pod name, the version and the colour |
| `/healthz`, `/readyz` | Answer "ok" while the application is healthy and ready |
| `/env` | Prints its environment variables (values of passwords and tokens are hidden) |
| `/headers` | Prints the request headers it received |
| `/work?ms=200` | Uses the CPU for that long |
| `/slow?ms=2000` | Waits that long before answering |
| `/call?url=...` | Calls another address and returns the answer, to test connections between pods |
| `/visits` | Counts visits in a Valkey or Redis store, if one is configured |
| `/metrics` | Counters in the format that Prometheus reads |
| `/admin/crash` | Exits with an error |
| `/admin/hang` | Stops answering without exiting |
| `/admin/ready?on=false` | Reports "not ready" until switched back |
| `/admin/hog?mb=100` | Takes that much memory |

Settings are environment variables: `MESSAGE`, `STARTUP_DELAY`, `READY_AFTER`, `CRASH_ON_START`, `CRASH_AFTER`, `REQUIRE_ENV`, `BACKEND_URL`, `REDIS_ADDR` and a few more. Each chapter introduces the ones it uses.

## What is different from a real cluster

| Here | On a real cluster | How the course deals with it |
|---|---|---|
| Two to four nodes, eight pods each | Many nodes, about 110 pods each | Exercises are sized for it. The small limit makes "the node is full" easy to show. |
| Pods cannot reach the internet | They usually can | Only the images above are used. |
| No metrics | `kubectl top` works and autoscalers act on it | Autoscaling objects are created here, and their behaviour is practised on your machine. |
| `kubectl logs --previous` does not work | It shows the logs of the container that crashed | The chapters say where you would use it. |
| `kubectl auth can-i VERB RESOURCE` never returns when the answer is "no" | It prints `no` | Use `kubectl auth can-i --list`. If you typed the other form, press **Stop**. |
| A deleted pod is gone at once | The container gets a signal and time to finish its work | Graceful shutdown is explained with diagrams and practised on your machine. |
| CPU limits are not enforced. Memory limits are. | Both are enforced | Memory is used for the experiments. |
| Services of type NodePort and LoadBalancer get no outside address | The node or the cloud provides one | Port-forwarding is used here, and the real thing on your machine. |
| Ingress objects exist but nothing serves them | An ingress controller does | The same. |
| The terminal cannot resolve names like `hello.default.svc` | Your laptop cannot either. Pods can, here too. | Names are tested from inside pods. |
| Security settings of a container (read-only root file system, "must not run as root", dropped capabilities) are stored and checked on admission, but not enforced inside the pod | The container runtime enforces them | The [[pod-security]] chapter shows the admission part here and the enforcement on your machine. |
| A Service's session affinity is ignored | Requests of one client stick to one pod | Explained, not shown. |
| No `kubectl debug`, `cp`, `diff`, `top` | They exist | Shown as *Your machine* commands. |

## When something goes wrong

| What you see | What to do |
|---|---|
| A command does not come back | Press **Stop**. If the prompt still does not return, press **Reset**. |
| "Start the cluster" shows a warning about pods | The browser is too old to run pods. Update it, or use a current Chrome, Firefox or Safari. |
| The cluster does not start at all | Reload the page. In a private window some browsers block the storage the cluster needs: use a normal window. |
| Pods stay `Pending` with "Too many pods" | Each node takes eight pods. Delete what you do not need, or press **Reset**. |
| `ErrImagePull` | The image is not in the list above, or its name has a typing mistake. |
| The page says "Not yet" for a task you think is done | Open the Visualize tab and compare it with the task text: the name, the namespace and the number of ready pods must match exactly. |
| Everything is strange | **Reset**, then the "Start with a clean cluster" button of the chapter. Nothing of value is lost: every file is in the page. |

Closing the tab ends the cluster. Your progress is kept, the cluster's contents are not. That is intended: every chapter starts from an empty cluster.

## Your own machine

Some chapters have blocks marked *Your machine*. They need a real container runtime and a local cluster. This is the whole set-up, and you only need it when you reach such a block.

1. Install **Docker Desktop** from [docker.com](https://docs.docker.com/get-started/get-docker/) and start it. On Linux, install Docker Engine.
2. Install three command-line tools: `kind` (it runs a Kubernetes cluster inside Docker containers), `kubectl` and `helm`.

```sh local
# macOS, with Homebrew
brew install kind kubectl helm

# check
docker version
kind version
kubectl version --client
helm version
```

For Windows and Linux, the install pages of [kind](https://kind.sigs.k8s.io/docs/user/quick-start/#installation), [kubectl](https://kubernetes.io/docs/tasks/tools/) and [Helm](https://helm.sh/docs/intro/install/) have one command each.

3. Create a cluster with one control plane node and two workers.

```yaml file=kind.yaml local
kind: Cluster
apiVersion: kind.x-k8s.io/v1alpha4
nodes:
  - role: control-plane
  - role: worker
  - role: worker
```

```sh local
kind create cluster --name bootcamp --config kind.yaml
kubectl cluster-info --context kind-bootcamp
kubectl get nodes
```

4. To use the course's demo application there, build it from the site's repository and load it into the cluster. A kind cluster cannot see the images on your machine until you load them.

```sh local
git clone https://github.com/englishcompiler/kubernetes-bootcamp
cd kubernetes-bootcamp
docker build -t bootcamp/app:v1 images/app
kind load docker-image bootcamp/app:v1 --name bootcamp
kubectl create deployment hello --image=bootcamp/app:v1
```

When you are done for the day, `kind delete cluster --name bootcamp` removes it completely. Creating it again takes about a minute.

> [!WARNING]
> `kubectl` acts on whatever cluster its current context points at. Before any command that changes something on your machine, run `kubectl config current-context` and check that it says `kind-bootcamp`. The habit of checking protects real clusters later.

## What to remember

- The cluster in the page is real Kubernetes: API server, controllers, scheduler and `kubectl`, with pods that run real images. Two nodes, eight pods each.
- **Run** types a block for you. Typing it yourself counts the same and teaches more. **Stop** is Ctrl-C. **Reset** empties the cluster in a second.
- **Visualize** answers two questions after every command: what changed and who did it, and what the cluster looks like now.
- You state what you want (two copies). Controllers make it so, and keep making it so when pods disappear.
- A Service is the fixed address in front of pods that come and go.
- Only the images this site serves can run here, and pods have no internet access.
- Parts marked *Your machine* need Docker Desktop and a `kind` cluster. Check the current context before you change anything.

## Go deeper

- [Learn Kubernetes Basics](https://kubernetes.io/docs/tutorials/kubernetes-basics/): the official tutorial of the Kubernetes project. It goes through deploying, exposing, scaling and updating an app in short modules, a second pass over what you did here.
- [kubectl Quick Reference](https://kubernetes.io/docs/reference/kubectl/quick-reference/): the Kubernetes documentation's one-page list of everyday commands. Start with "Viewing and finding resources" and the autocomplete setup for your own shell.
- [kind: Quick Start](https://kind.sigs.k8s.io/docs/user/quick-start/): the kind project's guide to running a cluster on your own machine, for what the browser cluster cannot do. See "Loading an Image Into Your Cluster" and "Settings for Docker Desktop".
- [Introduction to Kubernetes (LFS158)](https://training.linuxfoundation.org/training/introduction-to-kubernetes/): a free online course from the Linux Foundation (needs an account). It covers the same ground from the start, with more on the history and the parts of a cluster.
- [Killercoda: Kubernetes scenarios and playground](https://killercoda.com/kubernetes): free guided exercises and a throwaway cluster on real Linux machines in the browser (sign-in needed). Useful when you want to see a server cluster without installing one.
- [iximiuz Labs playgrounds](https://labs.iximiuz.com/playgrounds): remote Linux, Docker and multi-node Kubernetes machines by iximiuz Labs (needs an account; some content is paid). The "Kubernetes Cluster" playground is built with kubeadm, so you can look at the nodes themselves.
