---
summary: What this course is, how one page works, and the order to read it in.
time: 10 min
---

## What this is

A complete Kubernetes course, written as notes. It starts at "what is a process" and ends with releasing, scaling, securing and repairing applications on production clusters, including the scripts, pipelines and infrastructure code that do the work for you.

Three things are different from a book or a video:

1. **There is a real cluster in the page.** The Kubernetes API server, its controllers, the scheduler and `kubectl` run inside this browser tab, and pods run real container images. Nothing is installed and nothing is sent anywhere.
2. **You see what every command changes.** Next to the terminal there is a **Visualize** tab. After each command it lists what was created, changed and deleted, which part of Kubernetes did it, and what the cluster looks like now.
3. **Progress is earned.** A task is done when your cluster is in the state the task asks for. The page checks the cluster, not your description of it.

The explanations are direct. You are never asked to guess what a word means: each idea is explained once, with a picture, and then you try it.

## How one chapter works

Every chapter follows the same loop. Look at the order: you think before you run, and you break things on purpose before you are tested.

```mermaid
flowchart LR
  model["1 Model<br/>the idea, with a picture"] --> predict["2 Predict<br/>say what will happen"]
  predict --> run["3 Run<br/>one command"]
  run --> look["4 Look<br/>Visualize tab"]
  look --> break["5 Break it<br/>on purpose"]
  break --> task["6 Task<br/>checked on your cluster"]
  task --> review["7 Review<br/>later, without help"]
```

| Step | What happens | Why |
|---|---|---|
| Model | The idea in plain words and a diagram: what the part is, why it exists, who talks to whom. | A command means nothing until you know what it acts on. |
| Predict | A folded question: "what will happen if…". Answer it in your head, then unfold. | A wrong guess that gets corrected is remembered far longer than a fact that was only read. |
| Run | You press **Run**. The command is typed into the terminal of your cluster. | You see the real output, not a screenshot of someone else's. |
| Look | The Visualize tab shows what changed and who did it. | Kubernetes works in the background. This makes the background visible. |
| Break it | You cause the typical failure and read the evidence. | In real work you mostly meet Kubernetes when something is broken. |
| Task | You reach a stated result on your own. The page checks your cluster. | Following along is not the same as being able to do it. |
| Review | A task about this topic turns up in a later chapter, with no instructions. | Recalling something after a pause is what makes it stay. |

## The parts of a page

Each kind of block has one job. This is the whole list.

| Block | What it is | What you do |
|---|---|---|
| **Cluster terminal** | Commands for the cluster in this page. | Press **Run**. Or type them yourself: both count. |
| **File** | A file such as `web.yaml`, shown in full. | Nothing. The page saves it into the terminal's home folder for you. **Apply** sends it to the cluster. |
| **Example output** | What the command printed when the chapter was written. | Compare. Names with random endings and ages will differ. |
| **Your machine** | Commands that need a real machine, for example building an image. | Copy them when you have a local cluster. They are never run for you. |
| **Predict** | A question with its answer folded away. | Decide on your answer first, then open it. |
| **Task** | A result to reach. | Do it, then press **Check my cluster**. |
| **Prepare** | A button that puts the cluster into a known state. | Press it at the start of a chapter, and before each drill. |

Try the first three now. This button empties the cluster. It also starts it, if it is not running yet (the first start downloads about 28 MB and the browser keeps it afterwards).

```setup
title: Start with a clean cluster
text: This deletes everything in the browser cluster, so the commands below behave as shown.
reset: true
```

```predict
A cluster is a group of machines. This one runs inside a browser tab. How many machines (nodes) do you expect it to have?
---
Two. The tab you are looking at is one node. A second, hidden session of the page is the other one, so that you can see pods being spread over nodes. Some chapters add a third and a fourth.
```

```sh run
kubectl get nodes
```

```output
NAME    STATUS   ROLES     AGE   VERSION
tab-1   Ready    browser   0s    v1.38.0
tab-2   Ready    browser   0s    v1.38.0
```

That was a real answer from a real Kubernetes API server. The next chapter, [[lab-tour]], walks through the terminal and the Visualize tab properly.

The small coloured notes have fixed meanings too:

> [!WHY]
> The reason for a design. Kubernetes has many parts, and each exists because of a specific problem.

> [!TRAP]
> A mistake almost everyone makes once, and how to recognise it.

> [!LOCAL]
> What is different on a real cluster, or what only works there.

> [!LAB]
> What is special about the cluster in this page.

Every section starts with a thick coloured band and a counter such as `3 / 9`. The colour tells you what kind of section it is before you read a word, so you can scan a long chapter and jump to what you need. The same four colours are used for the boxes inside a section.

| Colour | A section in this colour | A box in this colour |
|---|---|---|
| Blue | explains how something works | a command you can run here, with its **Run** button |
| Green | is your turn: tasks and reviews | a task that is checked against your cluster |
| Red | shows what goes wrong | a common mistake, or a drill with a fault to find |
| Amber | leads outside this page | something for your own machine, a question to predict, a reading list |
| Black | is the summary: "What to remember" | the list to keep |

Under each chapter title you see how long it takes and how many tasks, command blocks and diagrams it has, followed by the list of its sections in their colours.

## The course map

Eleven parts. Each one needs the ones above it. Read the diagram from the top.

```mermaid
flowchart TD
  start["Start<br/>this page, the lab, your skill map"] --> found["Foundations<br/>processes, containers, networks, the API"]
  found --> core["Core objects<br/>pods to autoscaling"]
  core --> net["Networking<br/>Services, Ingress, policies, TLS"]
  core --> sec["Security<br/>identity, RBAC, pod security, secrets"]
  net --> deliver["Delivery and automation<br/>Helm, Kustomize, CI, GitOps, IaC, operators"]
  sec --> deliver
  deliver --> platform["Platform tools<br/>Argo CD, Rollouts, Karpenter, KEDA, policy, add-ons, mesh"]
  platform --> ops["Operations<br/>observe, tune, upgrade, repair"]
  ops --> cloud["Cloud<br/>AWS and EKS"]
  ops --> projects["Projects<br/>build, break, final assessment"]
```

| Part | Chapters | After it you can |
|---|---|---|
| Start | [[index]], [[lab-tour]], [[progress]] | use the cluster in the page and read your skill map |
| Foundations | [[why-kubernetes]], [[linux-processes]], [[containers]], [[networking-basics]], [[yaml-and-api]] | say what a container really is, follow a packet, and read any Kubernetes object |
| Core objects | [[architecture]], [[kubectl]], [[pods]], [[probes-and-lifecycle]], [[deployments]], [[config]], [[resources]], [[storage]], [[jobs-daemonsets]], [[scheduling]], [[autoscaling]] | run, configure, update, place and scale an application, and say why a pod is not running |
| Networking | [[services]], [[ingress-gateway]], [[network-policy]], [[tls-certificates]] | get a request from the internet to a pod, and block the ones that should not arrive |
| Security | [[rbac]], [[pod-security]], [[secrets-supply-chain]] | give people and programs exactly the access they need, and trust the images you run |
| Delivery and automation | [[helm]], [[kustomize]], [[ci-pipelines]], [[gitops]], [[release-strategies]], [[infrastructure-as-code]], [[operators-crds]] | take a commit to production without typing commands by hand, and undo it |
| Platform tools | [[platform-map]], [[argo-cd]], [[argo-rollouts]], [[karpenter]], [[keda]], [[policy-as-code]], [[platform-addons]], [[service-mesh]] | choose, install and run the tools that production clusters add: GitOps, progressive delivery, node and event autoscaling, policy, the usual add-ons and a mesh |
| Operations | [[observability]], [[performance-capacity]], [[data-services]], [[cluster-operations]], [[troubleshooting]], [[failure-catalogue]], [[incidents]], [[taking-over]] | watch a system, size it, upgrade it, find a fault in minutes, and take over one you have never seen |
| Cloud | [[eks-networking]], [[eks-identity]], [[eks-production]] | design the network, the access and a safe release for a cluster on AWS |
| Projects | [[project-shop]], [[break-fix-drills]], [[platform-drills]], [[capstone]] | build a whole system from nothing, repair twelve broken ones, do by hand what the platform tools do, and pass the final assessment |
| Reference | [[commands]], [[yaml-reference]], [[decisions]], [[glossary]], [[further-learning]], [[automation-index]], [[site-design]] | look things up quickly, and find the best guides, courses and practice for what comes next |

## If you are in a hurry

The whole course is long. These fourteen chapters carry most of daily work. Do their tasks, skip the "In production" sections the first time, and come back for the rest.

1. [[lab-tour]]: how to use the cluster in the page.
2. [[containers]]: what actually runs.
3. [[yaml-and-api]]: every object has the same shape.
4. [[architecture]]: who does what when you run a command.
5. [[kubectl]]: how to ask the cluster anything.
6. [[pods]] and [[probes-and-lifecycle]]: the unit that runs, and how it reports its health.
7. [[deployments]]: updates and rollbacks.
8. [[config]] and [[resources]]: settings, memory and CPU.
9. [[services]]: how pods find each other.
10. [[ingress-gateway]]: how traffic comes in.
11. [[rbac]]: who may do what.
12. [[helm]]: how real applications are packaged.
13. [[troubleshooting]]: a method that works on any fault.
14. [[break-fix-drills]]: prove it.

When those are done and you work on a cluster that others depend on, the next step is the part "Platform tools". Start with [[platform-map]], which shows which tool fills which gap, then read the chapter of the tool your team uses first: [[argo-cd]] for delivery, [[karpenter]] and [[keda]] for scaling, [[policy-as-code]] for rules.

When something is broken at work and you need an answer now, go straight to the [[failure-catalogue]] or the [[commands|command cheatsheet]]. The search box at the top looks through every chapter.

## What you need

- **A current browser.** Chrome or Edge 137, Firefox 153 or Safari 27, or newer. Older browsers can run `kubectl` but pods stay pending.
- **Nothing installed** for everything marked *Cluster terminal*.
- **A local cluster, later.** Some things cannot happen inside a browser: building images, Helm, an ingress controller, metrics, cloud resources. Those parts are marked *Your machine* and use Docker Desktop with `kind`. The set-up is four commands and is described in [[lab-tour#your-own-machine|the lab tour]]. You can read the whole course without it.

## How progress is measured

Each topic has a level from 0 to 5. Levels go up only when a check passes on your cluster.

| Level | Meaning | How you get it here |
|---|---|---|
| 0 | not seen | |
| 1 | seen | you opened the chapter |
| 2 | can follow along | one task of the chapter passed |
| 3 | can do it with the notes open | all tasks of the chapter passed |
| 4 | can do it without help | a review task for it passed in a later chapter |
| 5 | can repair it | a break-fix drill for it passed |

The numbers in the chapter list on the left show tasks done per chapter. The full picture is on [[progress|your skill map]], where you can also save your progress and carry it to another browser.

## What the browser cluster cannot do

It is real Kubernetes, but it lives in a tab. The honest list:

- Two nodes (up to four), eight pods each.
- Pods have no internet access, and the terminal has `wget` but no `curl`.
- No metrics, so `kubectl top` and automatic scaling are explained and then practised on your own machine.
- No Helm, no Docker and no cloud inside the terminal.

Each chapter says where the browser stops and gives the same exercise for a local cluster. The details are in [[lab-tour#what-is-different-from-a-real-cluster|the lab tour]].
