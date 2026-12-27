---
summary: Explain what Kubernetes does for you, when it is worth it, and watch it repair and scale a small application.
time: 35 min
skills: architecture
---

Running a program on one server is easy. Keeping it running when it crashes, when the server dies, when you release a new version and when ten times more people arrive is not. This chapter shows where the difficulty comes from, what Kubernetes does about it, and gives you a first look at it doing the work.

At the end you can say what problem Kubernetes solves, what "desired state" means, and when you should use something simpler.

## One server, then many

Suppose you have a web shop. It is one program, the **shop API**, listening on port 8080. A small virtual machine (a computer that you rent, which is really a slice of a bigger one) is enough for it.

You copy the program to the machine, start it, and it works. Then real life starts.

```mermaid
flowchart TD
  one["One server, one program"] --> crash["The program crashes"]
  one --> dead["The server dies"]
  one --> deploy["You release a new version"]
  one --> load["Traffic grows"]
  crash --> who["Who restarts it?"]
  dead --> where["Where does it run now?"]
  deploy --> down["How do users not notice?"]
  load --> more["How do you add copies?"]
```

Each question has an answer on one server. A process manager such as `systemd` restarts the program. A second server covers a dead one. A script copies the new version. A load balancer (a program that shares requests between several copies) spreads the traffic.

The trouble starts when you do all of that at once, on several servers, for several programs. You now have a list of things to keep in your head:

| Problem | On one server you... | With many servers and programs... |
|---|---|---|
| **Crashes** | restart it | need something to notice on every machine |
| **Dead machine** | restore a backup | need to move the program somewhere with room |
| **Deploys** | stop, copy, start | must replace copies one at a time, and stop if the new one is broken |
| **Scaling** | buy a bigger machine | must start and stop copies, on whichever machine has space |
| **Placement** | there is no choice | must decide which copy goes where, without overloading any machine |
| **Finding each other** | use `localhost` | addresses change every time something moves |
| **Configuration** | edit a file by hand | must give the right settings and passwords to every copy, everywhere |

None of these is hard alone. Together they are a full-time job, and the job is mostly repeating the same reactions to the same events. That is exactly the kind of work a program can do. A program that does it is called an **orchestrator**, and Kubernetes is the most widely used one.

## Containers and virtual machines, in short

Kubernetes does not run your program directly. It runs **containers**. A container is a program packaged with all the files it needs, and run with walls around it so that it cannot see the rest of the machine.

The walls are provided by the operating system's core, the **kernel**. All containers on a machine share that one kernel. A **virtual machine** (VM) is different: it imitates a whole computer, so it boots its own kernel.

```mermaid
flowchart LR
  subgraph vm["Virtual machines"]
    hw1["Hardware"] --> hv["Hypervisor"]
    hv --> g1["Guest kernel + app A"]
    hv --> g2["Guest kernel + app B"]
  end
  subgraph ct["Containers"]
    hw2["Hardware"] --> k["One shared kernel"]
    k --> c1["App A and its files"]
    k --> c2["App B and its files"]
  end
```

| | Virtual machine | Container |
|---|---|---|
| Contains | a whole operating system | your program and its files |
| Starts in | tens of seconds or minutes | usually under a second |
| Size | gigabytes | often tens of megabytes |
| Isolation | strong: separate kernels | weaker: one shared kernel |

Containers solve the packaging problem: the same package runs on your laptop and on a server. They do not solve the list above. Something still has to start them, restart them and place them. The [[containers]] chapter looks inside a container.

## Desired state: the one idea to keep

Almost everything in Kubernetes follows from one idea. You do not tell it what to **do**. You tell it what you **want**.

An instruction sounds like "start three copies". A wish sounds like "there should be three copies". The difference matters when something goes wrong. An instruction is finished once it has run. A wish stays true, so it can be checked again and again.

The wish is called the **desired state**. What is really there is the **actual state**. A **controller** is a program that compares the two in a loop and takes a step to make them match. This is called a **reconcile loop** (to reconcile means to bring two things into agreement).

```mermaid
flowchart LR
  you["You write: 3 copies"] --> store["Desired state (stored)"]
  store --> compare{"Compare"}
  world["Actual state: 2 running"] --> compare
  compare -->|"differs"| act["Act: start 1 more"]
  compare -->|"same"| wait["Do nothing"]
  act --> world
```

Look at what this gives you without any extra code:

- A copy crashes. Actual is 2, desired is 3, the controller starts one.
- A machine dies. Its copies disappear from the actual state, so new ones are started elsewhere.
- You change the wish to 5. The controller starts two.
- A controller was restarted and missed an event. It does not matter: it compares the current numbers, not a history of events.

That last point is important. A controller looks at the situation as it is now, not at what changed. This is called **level-triggered** behaviour, and it makes the system hard to confuse. The [[architecture]] chapter shows the loops one by one.

> [!TRAP]
> People new to Kubernetes delete a broken copy and expect it to stay gone. A controller puts it back, because your wish still says it should exist. To remove it, change the wish: scale down, or delete the thing that declares it.

## What Kubernetes is, and is not

Kubernetes is a system that stores your wishes and runs controllers that make them come true on a group of machines. The group is called a **cluster** and each machine in it is a **node**.

It is **not** any of these:

- **Not a build tool.** It runs container images that already exist. Turning your source code into an image is a separate step, done by a CI pipeline (see [[ci-pipelines]]).
- **Not a platform that writes your app's logic.** It restarts a crashed program, but it cannot fix the bug.
- **Not a database service.** It can run databases, but backups, upgrades and recovery are still your work (see [[data-services]]).
- **Not automatically secure.** It gives you tools. You have to use them.
- **Not free of effort.** A cluster is itself software that needs upgrades, monitoring and someone who understands it.

## When it is too much, and what else there is

Kubernetes is worth its weight when you have several services, several copies of each, frequent releases, or a need to survive a machine failing. For smaller things, it costs more than it gives.

| You have | Consider | What you get |
|---|---|---|
| One program, one server, short downtime is fine | A VM with `systemd` | Restart on crash, logs, start at boot |
| A few containers on one server | **Docker Compose** (one file that describes several containers) | Easy to start them together, no cluster |
| Containers, no wish to run servers | A **managed container service** from a cloud provider (for example AWS ECS or Google Cloud Run) | The provider places and restarts them |
| Many workloads, some not containers | **HashiCorp Nomad** | A smaller orchestrator |
| Many services, teams and releases, a need for one standard way | **Kubernetes**, usually managed by a cloud provider | Everything in this course, at the cost of learning it |

Ask these questions before you choose it: How many services? How often do you release? What happens if one machine dies at night? Who will keep the cluster up to date? If the answers are "one", "monthly", "we fix it in the morning" and "nobody", use a single server.

> [!WHY]
> Kubernetes feels large because it is a general machine: the same small set of ideas (store a wish, run a loop) is reused for dozens of kinds of things. You learn the ideas once, and each new kind of object is mostly new field names.

## Your first cluster

The panel on this page holds a real Kubernetes cluster with two nodes. It runs inside your browser. The **Terminal** tab is its shell, where `kubectl` (the command line tool for Kubernetes) talks to it. The **Visualize** tab shows what each command changed and which part of the cluster did it. The [[lab-tour]] chapter explains both.

```setup
title: Start with a clean cluster
text: This deletes everything in the browser cluster, so the commands below behave as shown.
reset: true
```

First, state a wish: run two copies of the course's demo web application. A **pod** is the smallest thing Kubernetes runs: one or more containers that live together on one node. A **Deployment** is the object that says "keep this many identical pods of this image running".

```sh run
kubectl create deployment web --image=bootcamp/app:v1 --replicas=2
kubectl rollout status deploy/web --timeout=90s
kubectl get pods -o wide
```

```output
NAME                   READY   STATUS    RESTARTS   AGE   IP           NODE
web-69d488c465-b2nlt   1/1     Running   0          1s    10.244.0.2   tab-1
web-69d488c465-qrl8z   1/1     Running   0          1s    10.244.1.2   tab-2
```

The names end in random letters, so yours will differ. Notice two things. You never said which node to use, yet the two pods went to different nodes. And each pod has its own IP address.

Open **Visualize**. You see the Deployment, under it a **ReplicaSet** (the object that keeps the right number of pods), and under that the two pods. You asked for a Deployment, and the cluster made the rest.

```mermaid
flowchart TD
  d["Deployment web: wants 2 pods"] --> rs["ReplicaSet web-69d488c465"]
  rs --> p1["Pod on tab-1"]
  rs --> p2["Pod on tab-2"]
```

## Delete a pod

Now break something. You will delete one of the two pods.

```predict
You delete one of the two pods. How many pods exist a few seconds later, and is the new one the old one brought back?
---
Two. The ReplicaSet controller sees one pod where the wish says two and creates a new one. It is a different pod with a different name and usually a different IP address. Nothing is "repaired"; it is replaced.
```

```sh run
kubectl delete $(kubectl get pods -l app=web -o name | head -n 1)
kubectl get pods -o wide
```

```output
pod "web-69d488c465-b2nlt" deleted from default namespace
NAME                   READY   STATUS    RESTARTS   AGE   IP           NODE
web-69d488c465-6m6th   1/1     Running   0          0s    10.244.0.3   tab-1
web-69d488c465-qrl8z   1/1     Running   0          1s    10.244.1.2   tab-2
```

The first command picks one pod with the label `app=web` (a **label** is a key and value stuck on an object) and deletes it. The new pod has a fresh name, a new IP address and an age of a few seconds. In **Visualize**, look for the event from `replicaset-controller` that says it created a pod.

This is why you never depend on one pod's name or address. Something stable has to sit in front of the pods. That is a **Service**, covered in [[services]].

## Scale it

Change the wish from two copies to four.

```predict
After you scale from 2 to 4, does the Deployment controller create the two new pods itself?
---
No. The Deployment controller only changes the number on the ReplicaSet. The ReplicaSet controller creates the pods, the scheduler picks a node for each, and the kubelet on that node starts them. Each part does one small job.
```

```sh run
kubectl scale deploy web --replicas=4
kubectl rollout status deploy/web --timeout=90s
kubectl get deploy,rs,pods
```

```output
NAME                  READY   UP-TO-DATE   AVAILABLE   AGE
deployment.apps/web   4/4     4            4           1s

NAME                             DESIRED   CURRENT   READY   AGE
replicaset.apps/web-69d488c465   4         4         4       1s
```

`READY 4/4` means four pods are ready out of four wished for. Now ask what the cluster did:

```sh run
kubectl get events --sort-by=.lastTimestamp | grep -E "ScalingReplicaSet|SuccessfulCreate|Scheduled"
```

An **event** is a short note a component writes about an object. You will see `ScalingReplicaSet` from the Deployment, `SuccessfulCreate` from the ReplicaSet and `Scheduled` from the scheduler. Events are the first place to look when something does not work.

## What the course will teach

Kubernetes has many kinds of objects, but each one answers a question from the list at the top of this chapter.

```mermaid
flowchart TD
  run["Run programs"] --> pods["Pod, Deployment, StatefulSet, Job, DaemonSet"]
  reach["Find and reach them"] --> svc["Service, Ingress, Gateway, NetworkPolicy"]
  conf["Configure them"] --> cfg["ConfigMap, Secret"]
  keep["Keep data"] --> vol["PersistentVolumeClaim, StorageClass"]
  share["Share the cluster safely"] --> ns["Namespace, Quota, RBAC"]
```

| Object | The question it answers | Chapter |
|---|---|---|
| Pod | What runs? | [[pods]] |
| Deployment | How many copies, and how are they updated? | [[deployments]] |
| Service | How do others find them? | [[services]] |
| ConfigMap, Secret | Where do settings and passwords come from? | [[config]] |
| PersistentVolumeClaim | Where does data live when a pod dies? | [[storage]] |
| Job, CronJob | How do you run a task that ends? | [[jobs-daemonsets]] |
| Ingress, Gateway | How does traffic get in from outside? | [[ingress-gateway]] |
| ResourceQuota, RBAC | How do several teams share one cluster? | [[resources]], [[rbac]] |

Before the objects, the next chapters cover what lies underneath: [[linux-processes|processes]], [[containers]], [[networking-basics|networking]] and [[yaml-and-api|YAML]].

## In a real cluster

A real cluster differs from the one on this page in ways you should know now:

- The nodes are servers, not parts of a web page. A cloud provider usually runs the control plane (the part that stores wishes and runs the loops) for you: Amazon EKS, Google GKE and Azure AKS are examples.
- A load balancer from the cloud brings traffic in from the internet.
- You would not type `create deployment`. You would write files that describe your wishes, keep them in version control, and apply them. See [[yaml-and-api]] and [[gitops]].

To try a cluster on your own computer, install Docker Desktop, then use `kind`, a tool that runs a cluster inside containers.

```sh local
kind create cluster --name shop
kubectl get nodes
kind delete cluster --name shop
```

## Tasks

```task id=why-second-app
title: Run a second application
text: |
  Create a Deployment called `api` from the image `bootcamp/app:v2` with two ready pods.
test: |
  [ "$(kubectl get deploy api -o jsonpath='{.status.readyReplicas}')" = "2" ] && kubectl get deploy api -o jsonpath='{.spec.template.spec.containers[0].image}' | grep -q 'bootcamp/app:v2'
hint: |
  You used `kubectl create deployment` with `--image` and `--replicas` above.
solution: |
  kubectl create deployment api --image=bootcamp/app:v2 --replicas=2
  kubectl rollout status deploy/api --timeout=90s
```

```task id=why-scale-down
title: Change the wish for `web` to one pod
text: |
  Make the Deployment `web` run exactly one pod. Deleting pods is not enough: change what you want.
test: |
  [ "$(kubectl get deploy web -o jsonpath='{.spec.replicas}')" = "1" ] && [ "$(kubectl get deploy web -o jsonpath='{.status.readyReplicas}')" = "1" ]
hint: |
  `kubectl scale` edits `spec.replicas`.
solution: |
  kubectl scale deploy web --replicas=1
  kubectl rollout status deploy/web --timeout=90s
```

## What to remember

- The hard part of running software is reacting to crashes, deploys, load and dead machines, over and over.
- A container packages a program and its files; it shares the machine's kernel. A VM has its own.
- You declare the desired state. Controllers compare it with the actual state and act, forever.
- A deleted pod is replaced by a new one with a new name and address, never brought back.
- A Deployment makes a ReplicaSet, which makes pods. Each controller does one small job.
- Kubernetes is not a build tool, not a fix for bugs and not free to operate. A single server is often enough.
- When something does not happen, look at events.

## Go deeper

- [Kubernetes: Overview](https://kubernetes.io/docs/concepts/overview/): the project's own answer to "why". Read "What Kubernetes is not", which marks the edges of what it will do for you, and "Historical context".
- [Controllers](https://kubernetes.io/docs/concepts/architecture/controller/): the official page on the control loop, the one idea behind self-healing. It explains desired and current state with a thermostat.
- [The Twelve-Factor App](https://12factor.net/): a short, free method for writing applications that run well on platforms like this, first written by developers at Heroku. "Config", "Processes" and "Disposability" matter most here.
- [10 Years of Kubernetes](https://kubernetes.io/blog/2024/06/06/10-years-of-kubernetes/): the project's blog on where Kubernetes came from and how it grew, for the background to the design.
- [Phippy & Friends: The Illustrated Children's Guide to Kubernetes](https://www.cncf.io/phippy/): picture books from the Cloud Native Computing Foundation. The guide tells the problem as a story, handy when you have to explain it to someone else.
- [Introduction to Kubernetes (LFS158)](https://training.linuxfoundation.org/training/introduction-to-kubernetes/): a free Linux Foundation course (needs an account) that places Kubernetes next to the older ways of running software.
