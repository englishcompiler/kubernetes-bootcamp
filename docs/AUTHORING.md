# Writing a chapter

This is the contract for every file in `content/`. Read all of it before you write.

## Who reads the course

A beginner who has used a terminal but has never run a container. They read the chapters in order. Each chapter must stand alone: explain every term the first time it appears, or link to the chapter that does (`[[slug]]`).

Write plainly and directly:

- Short sentences. Common words. Say what a thing is, then why it exists, then how to use it.
- Explain, do not quiz. Give the model first, with a diagram, then let the reader try it.
- Second person ("you"). No filler ("simply", "just", "as you can see"), no jokes that need context.
- Depth matters: say *why* the design is the way it is, what goes wrong, and how to tell. A chapter is 1,800 to 3,500 words (reference chapters may be longer).
- Every claim about the browser cluster must be something you ran (see "Check your work").

## Privacy: hard rules

The site is public. Never write:

- The names of any real company, team, person, internal project or private repository. (Open-source projects and public products are fine: Kubernetes, Helm, Argo CD, AWS.)
- Internal host names, URLs or IP addresses. Use `example.com`, `shop.example.com`, `192.0.2.10`, `198.51.100.7`, `203.0.113.5`, and cluster addresses such as `10.96.0.10`.
- Real account IDs, keys, tokens, passwords or e-mail addresses. Use `123456789012` for an AWS account and obvious placeholders (`<your-token>`).
- Dates, ticket numbers or commit ids from a real system.

The sample system of the course is called **shop** (services `edge`, `api`, `worker`, plus a database and a cache). Use it for examples.

## File format

`content/<slug>.md`, where the slug and the title are in `content/course.json`. Start with front matter:

```markdown
---
summary: One sentence that says what the reader can do after this chapter.
time: 40 min
skills: deployments
---
```

- `skills` is the id of the chapter's skill from `course.json` (comma-separated if two). Required if the chapter has tasks.
- Do not write a `#` title: it comes from `course.json`. Use `##` for sections and `###` inside them. No deeper headings.
- Links to other chapters: `[[pods]]`, `[[pods|the Pods chapter]]`, `[[services#headless-services|headless Services]]`.
- External links: inside the text only to primary documentation, where it helps at that point. The reading list goes into the last section, `## Go deeper` (see below).

## Blocks

### A command for the browser cluster

````markdown
```sh run
kubectl get pods -o wide
```
````

The reader presses **Run** and the command is typed into the terminal of the cluster. Rules:

- One command per line. Several lines run one after the other.
- No here-documents (`<<EOF`). Put YAML in a file block and use the file.
- A loop goes on one line: `for i in 1 2 3; do wget -qO- $IP; done`.
- Wait for things instead of sleeping: `kubectl rollout status deploy/web --timeout=90s`, `kubectl wait --for=condition=Ready pod/x --timeout=60s`.
- ` ```sh run fails ` marks a block where a command is expected to fail (you are showing the error).
- ` ```sh run interactive ` marks a block that needs the keyboard or never ends (`kubectl get pods -w`, `kubectl exec -it`, `kubectl edit`, `kubectl logs -f`). The checker skips it; say in the text how to leave (Ctrl-C, `exit`, `:q`).

After a run block, show what the reader should see when it teaches something:

````markdown
```output
NAME                   READY   STATUS    RESTARTS   AGE
web-6c9cb64b5f-55s6b   1/1     Running   0          8s
```
````

Paste real output from `node scripts/lab.mjs` (shorten it if long). Names with random suffixes and ages will differ for the reader: say so once.

### A file

````markdown
```yaml file=web.yaml apply
apiVersion: apps/v1
kind: Deployment
...
```
````

The page saves the file into the terminal's home folder before any command of the page runs. With `apply`, the block gets an **Apply** button that runs `kubectl apply -f web.yaml`, and the checker applies it at that point of the page. Without `apply`, apply it in a run block yourself. Use folders for kustomize (`file=base/kustomization.yaml`).

### Something for the reader's own machine

````markdown
```sh local
docker build -t shop/api:1.0 .
kind create cluster --name shop
```
```dockerfile file=Dockerfile local
FROM golang:1.24 AS build
```
````

Shown with the label "Your machine" and a Copy button, never run. Use it for everything the browser cluster cannot do (see below). The only container runtime the course names is Docker Desktop (Docker Engine on Linux). Local clusters are made with `kind`.

### A diagram

````markdown
```mermaid
flowchart LR
  you[You: kubectl] -->|1 HTTPS| api[API server]
  api -->|2 store| etcd[(etcd)]
```
````

Mermaid 13. Use `flowchart LR`/`TD`, `sequenceDiagram`, `stateDiagram-v2`. Rules that avoid broken diagrams:

- At most about 12 nodes; at most 5 in a row. Prefer `TD` when there are many steps.
- Node ids are plain words (`api`, `rs1`). Put any label that contains punctuation in quotes: `api["API server (kube-apiserver)"]`, `a -->|"port 80"| b`.
- No HTML except `<br/>`. No `style`, `classDef`, colours or themes: the site sets them.
- Every chapter has at least two diagrams; a model chapter usually has three or four. A diagram comes with a sentence before it that says what to look at.

### Predict, then look

````markdown
```predict
You delete one of the three pods. How many pods exist ten seconds later, and who made that so?
---
Three. The ReplicaSet controller saw two pods where the spec says three and created one.
```
````

A folded question with the answer inside. Use two to four per chapter, placed *before* the command that shows the answer. This is the "predict, then do" step of the course design.

### A task, checked against the cluster

````markdown
```task id=deploy-scale
title: Scale `web` to three ready pods
text: |
  Change the Deployment `web` so that three pods run and are ready.
test: |
  [ "$(kubectl get deploy web -o jsonpath='{.status.readyReplicas}')" = "3" ]
hint: |
  `kubectl scale` changes `spec.replicas`.
solution: |
  kubectl scale deploy web --replicas=3
  kubectl rollout status deploy/web --timeout=90s
```
````

- `id` is unique in the whole course: start it with a short form of the chapter slug.
- `test` is shell that exits 0 only when the task is done. It runs in a hidden second session, so it can only look at the **cluster** (not at files in the terminal, not at the terminal's current namespace: write `-n` whenever the namespace is not `default`). Keep it robust: compare a jsonpath value, count lines, `grep -q`.
- `solution` is the commands that do the task, same rules as a run block. The checker runs the test (it should fail), runs the solution, then waits up to 60 s for the test to pass.
- Optional `skill:` (default: the chapter's skill) and `kind:`:
  - no kind: an ordinary task, right after the material it practises.
  - `kind: review`: a task about an **earlier** chapter's skill, with `skill:` set to that skill, placed in a last section `## Review`. No instructions before it: this is the unprompted recall that the skill levels need. Each chapter's brief names the skill to review.
  - `kind: drill`: a fault to find and repair (used by the drills and the final assessment).
- A task that cannot be checked by the cluster (something done on the reader's machine) is a self-check:

````markdown
```task id=helm-local-install
title: Install the chart on a kind cluster
manual: true
text: |
  On your machine: `helm install shop ./chart -n shop --create-namespace`, then `helm list -n shop` shows `deployed`.
```
````

Give every chapter two to four tasks. Lab chapters: checked tasks. Chapters without the browser cluster: self-checks.

### Preparing the cluster

````markdown
```setup
title: Start with a clean cluster
text: This deletes everything in the browser cluster, so the commands below behave as shown.
reset: true
```
````

- Put exactly this block near the top of every chapter that uses the cluster (after the introduction, before the first command). `reset: true` wipes the cluster: each chapter starts from an empty one, so never rely on things made in another chapter.
- `nodes: 3` gives three nodes instead of the usual two (allowed: 2, 3, 4). Use it only where the lesson needs it.
- `run: |` is a hidden script that runs after the reset, for a starting state the reader should not have to type (and, in drills, should not see). It may use here-documents. `button:` changes the button text.

A drill is a setup block that breaks something, followed by a `kind: drill` task:

````markdown
```setup
title: Drill 3: the shop answers nothing
button: Break it
reset: true
run: |
  kubectl create deployment web --image=bootcamp/app:v1 --replicas=2
  kubectl expose deploy web --port=80 --target-port=8080
  kubectl patch svc web -p '{"spec":{"selector":{"app":"wbe"}}}'
```
````

### Callouts

```markdown
> [!NOTE]
> Extra context.

> [!TIP]
> A faster way.

> [!WARNING]
> Something that loses data or money.

> [!TRAP]
> A mistake almost everyone makes once, and how to recognise it.

> [!WHY]
> The reason for a design.

> [!LOCAL]
> What is different on a real cluster, or what only works there.

> [!LAB]
> What is special about the browser cluster here.
```

Tables are welcome for comparisons and for symptom → cause → fix lists.

### Adding a node without wiping the cluster

A `setup` block without `reset: true` keeps everything and only changes the number of nodes. Use it to let the reader "be the autoscaler":

````markdown
```setup
title: A third node joins
text: This adds the node tab-3 to the running cluster. Nothing is deleted.
button: Add a node
nodes: 3
```
````

A later setup block without `nodes:` goes back to two nodes (the extra node disappears, and its pods with it).

## Go deeper: the reading list

Every chapter ends with a section `## Go deeper`, after "What to remember". It holds four to eight links to the best material for the next step, each with one line that says who wrote it and what it is good for:

```markdown
## Go deeper

- [Deployments](https://kubernetes.io/docs/concepts/workloads/controllers/deployment/): the reference page of the Kubernetes documentation. Read "Rolling Update Deployment" for every field of the strategy.
- [Argo CD: sync waves and hooks](https://argo-cd.readthedocs.io/en/stable/user-guide/sync-waves/): the project's own guide, with the ordering rules in full.
```

- Order: official documentation first, then a guide or book that explains it better than the documentation, then a hands-on course or lab, then one talk or deep dive if an excellent one exists.
- Only pages you opened and can describe. Prefer stable addresses (documentation pages, project guides, books) over blog posts that may vanish.
- Say when something costs money ("paid") or needs an account. No affiliate or tracking parameters in the address.
- Every link must pass `node scripts/links.mjs <slug>`. A link listed as "could not check" may stay only if you opened it another way and it works.

## Tools that change fast

Chapters about a tool (Argo CD, Karpenter, KEDA, Kyverno and so on) must match the tool **as it is today**:

- Read the tool's official documentation before you write, and take API versions, kinds, field names and install commands from there, not from memory.
- Get the current release with `gh api repos/OWNER/REPO/releases/latest --jq .tag_name` and put a note near the top: `> [!NOTE]` "Checked against Argo CD 3.2 in December 2026. Field names change between major versions: compare with the documentation of your version."
- When two generations of an API exist (for example `v1beta1` and `v1`), teach the current one and name the old one in one sentence, because readers meet it in old clusters.
- Requests to outside services carry nothing about this project or its author.

Files that a chapter needs on the reader's machine (manifests, values files, scripts) also go into `lab/<tool>/`, with a short `lab/<tool>/README.md` that lists them and the order to apply them in. Show the important ones in the chapter as `local` file blocks.

## Section colours

Every `##` section gets a coloured band. The generator chooses the colour from the title, so name sections for what they are:

| Title contains | Colour | Meaning |
|---|---|---|
| "Tasks", "Review", "Practice", "Drill", "Exercise" | green | the reader's turn |
| "goes wrong", "broken", "fails", "trap", "pitfall", "mistake", "anti-pattern" | red | failure modes |
| "your machine", "on kind", "real cluster", and "Go deeper" | amber | outside this page |
| "What to remember" | black | the summary, shown as a boxed list |
| anything else | blue | how it works |

Give a section with failure modes a title such as "What goes wrong" so it can be found by its colour.

## The shape of a chapter

1. Two or three sentences: the problem this chapter solves and what the reader will be able to do.
2. **The model**: the idea in general terms, with a diagram. Why it exists. The parts and how they talk.
3. **Predict, then do**: the setup block, then a sequence of small steps on the cluster. Before each step that shows something new, a predict block. After it, the output and what it means. Point at the **Visualize** tab where it shows the effect (for example "watch the ReplicaSet make the new pod").
4. **Break it**: cause the typical failure on purpose, read the evidence (`kubectl describe`, events, logs), repair it.
5. **In production**: what a real cluster adds or does differently, the usual settings and why, with `local` blocks.
6. **Tasks** in place, then `## Review` with the review task, then `## What to remember`: five to eight bullet points.
7. `## Go deeper`: the reading list.

Reference chapters (cheatsheet, glossary, catalogue, decision guide) are tables and short entries instead.

## The browser cluster: what it is

A real Kubernetes 1.38 control plane (API server, controller manager, scheduler) compiled to WebAssembly, in the reader's browser. Pods are real `linux/arm64` containers, each in its own small Linux VM in the page. It is not a simulator, but it differs from a server cluster in ways you must respect.

**Always true**

- Two nodes: `tab-1` and `tab-2` (roles `browser`). Each runs at most **8 pods** ("Too many pods" after that). Keep a chapter under about 10 running pods in total.
- Namespaces at start: `default`, `kube-system`, `kube-public`, `kube-node-lease`, `kube-flannel`. No system pods to look at (one `coredns` pod stays Pending in `kube-system`; DNS works anyway).
- StorageClass `standard` (default), dynamic provisioning, `WaitForFirstConsumer`.
- The terminal's home is `/root`. Context `tabernetes`, user `admin` (cluster-admin).

**Images** (nothing else can be pulled; pods have no internet)

| Image | What it is |
|---|---|
| `bootcamp/app:v1`, `:v2`, `:v3` | The course's demo web app (below). v1 blue, v2 green, v3 crashes at start. Port 8080, runs as user 65534. Has busybox tools (`sh`, `wget`, `ps`, `nslookup`). |
| `nginx:1.30`, `nginx:1.31` (`nginx:alpine`, `nginx:latest` are 1.31) | nginx on Alpine. Port 80, runs as root. |
| `busybox:1.37` (`busybox`, `busybox:latest`) | Small shell tools. For a client pod: `kubectl run client --image=busybox:1.37 -- sleep 3600`. |
| `alpine:3.25` (`alpine`, `alpine:latest`) | Alpine Linux. Its `wget` can do HTTPS (use it to call the API server from a pod). |
| `valkey/valkey:9` | Valkey (the open Redis-compatible store), port 6379, `valkey-cli` inside. Needs about 10 s to start; give it `limits.memory: 96Mi`. |

Always set `resources.limits.memory` (48Mi to 64Mi is enough for the app, busybox, nginx): the pod's VM gets that much memory, and the page stays light. An image name that is not in the table fails lint; for a lesson about a failed pull use `bootcamp/app:v9` or a name that contains `missing` or `typo`.

**The demo app** `bootcamp/app` answers on port 8080:

| Path | Answer |
|---|---|
| `/` | `Hello from <pod> \| version v1 \| color blue`, plus `MESSAGE` and the content of `MESSAGE_FILE` if set |
| `/healthz`, `/readyz` | 200, or 500/503 after `/admin/hang` or `/admin/ready?on=false` |
| `/env` | its environment (values of names with password, secret or token hidden) |
| `/headers` | the request as the app saw it |
| `/work?ms=200` | burns CPU for that long. `/slow?ms=500` waits that long |
| `/call?url=http://other/` | fetches another URL (or `BACKEND_URL`) and shows the answer: for calls between Services |
| `/visits` | counts in the store at `REDIS_ADDR` (`host:port`), optional `REDIS_PASSWORD` |
| `/metrics` | Prometheus text: `app_requests_total`, `app_errors_total`, `app_uptime_seconds` |
| `/admin/crash` | exits with code 1. `/admin/hang` makes `/healthz` fail. `/admin/ready?on=false` makes `/readyz` fail. `/admin/hog?mb=100` takes memory |

Environment: `PORT`, `VERSION`, `COLOR`, `MESSAGE`, `MESSAGE_FILE`, `STARTUP_DELAY=10s`, `READY_AFTER=5s`, `CRASH_ON_START=true`, `CRASH_AFTER=20s`, `REQUIRE_ENV=NAME` (exits if that variable is missing), `IGNORE_SIGTERM=true`, `DRAIN=5s`, `REDIS_ADDR`, `REDIS_PASSWORD`, `BACKEND_URL`. `app job` (as `args: ["job"]`) is a task that works `SECONDS` seconds and ends with 0, or 1 if `FAIL=true` or with chance `FAIL_RATE`.

**Works (tested)**

- Pods, init containers, sidecars, `emptyDir`, restart policies, exit codes; liveness, readiness and startup probes; CrashLoopBackOff; `kubectl logs`, `kubectl exec` (without `-it` in run blocks), `kubectl describe`, events.
- Deployments, ReplicaSets, rolling updates, `rollout status/history/undo/pause/resume/restart`, `set image`, `set env`, `scale`.
- ConfigMaps and Secrets as environment and as files; the downward API; `kubectl create token`.
- Memory limits: a container that takes more is killed, exit code **137** (the reason shows as `Error`, not `OOMKilled`). ResourceQuota, LimitRange, QoS classes.
- PersistentVolumeClaims, StatefulSets with `volumeClaimTemplates`, data that survives a pod delete, headless Services and `pod-0.service` names.
- Jobs (completions, parallelism, backoffLimit), CronJobs (the shortest schedule is one minute: do not make the reader wait for it), DaemonSets.
- Scheduling: node labels, `nodeSelector`, affinity, taints and tolerations, topology spread, `cordon`, `drain`, PodDisruptionBudgets, the 8-pods-per-node limit (Pending, `FailedScheduling: Too many pods`), PriorityClasses.
- Services (ClusterIP, headless), EndpointSlices, cluster DNS from pods (`web`, `web.default.svc.cluster.local`). A `NodePort` or `LoadBalancer` Service can be created and its ClusterIP works, but there is no node port and no external IP (`<pending>`).
- NetworkPolicy is enforced between pods: a blocked connection times out (use `wget -T 3`). Traffic from the terminal is not filtered.
- RBAC: ServiceAccounts, Roles, bindings, `--as=system:serviceaccount:ns:name`, `kubectl auth can-i --list --as=...`. A pod can call the API server with its token (`alpine`: `wget --no-check-certificate --header "Authorization: Bearer $(cat /var/run/secrets/kubernetes.io/serviceaccount/token)" https://kubernetes.default.svc/api/...`), and RBAC answers 403 or 200.
- Pod Security Admission by namespace label (pods that break the level are rejected). `securityContext.runAsUser` takes effect. The other container settings (`runAsNonRoot`, `readOnlyRootFilesystem`, `capabilities`, `allowPrivilegeEscalation`, seccomp) are stored and checked by admission but **not enforced inside the pod**: show the admission part here and the enforcement on the reader's machine.
- ValidatingAdmissionPolicy works. An HPA without metrics still enforces its minimum and maximum replica count.
- Kustomize: `kubectl kustomize dir`, `kubectl apply -k dir`. CustomResourceDefinitions with schema validation and printer columns, and custom objects (no controller acts on them).
- Objects without a controller behind them can still be created and inspected: Ingress, HorizontalPodAutoscaler (targets stay `<unknown>`).
- From the terminal: `wget -qO- http://<pod IP>:8080/` and `wget -qO- http://<ClusterIP>/` reach pods; `kubectl port-forward deploy/web 8080:8080 &` then `wget -qO- localhost:8080`; `jobs`; `kill %1`.
- `kubectl get -o wide|yaml|json|jsonpath|custom-columns`, `-l`, `--field-selector`, `--sort-by`, `kubectl explain`, `api-resources`, `kubectl get --raw /readyz`, `--dry-run=client|server -o yaml`, `kubectl patch`, `label`, `annotate`, `kubectl config set-context --current --namespace=...`.

**Does not work: never put these in a run block**

- `kubectl auth can-i <verb> <resource>` hangs when the answer is "no". Use `--list`, or try the action with `--as`.
- `kubectl logs --previous`, `kubectl top` (no metrics-server), `kubectl diff`, `kubectl debug`, `kubectl cp`.
- Graceful shutdown cannot be observed: a deleted pod is gone at once. The grace period, SIGTERM handling and `preStop` hooks are real-cluster topics: explain them with a diagram and `local` blocks.
- CPU limits and requests are stored and counted by quotas and the scheduler, but nothing is throttled, and there is one CPU per pod.
- A Service's `sessionAffinity: ClientIP` is ignored. A new NetworkPolicy does not cut a connection that is already open. Memory limits are loose (a pod is killed only well above its limit). A command that does not exist gives `StartError` with exit code 128; `kubectl explain` on a new CRD needs about ten seconds; `kubectl logs` can be empty right after a restart.
- Pods cannot reach the internet. No images beyond the table. No Helm, no Docker, no Ingress or Gateway controller, no cert-manager, no metrics, no HPA scaling, no real load balancers, no node ports.
- The terminal resolves no cluster DNS names: from the terminal use IPs (`IP=$(kubectl get svc web -o jsonpath='{.spec.clusterIP}')`), from pods use names. From the terminal a ClusterIP always reaches the same pod: to show load balancing, call the Service from a pod (`kubectl exec client -- sh -c 'for i in 1 2 3 4 5 6; do wget -qO- http://web; done'`).
- `kubectl run tmp --rm -i ...` works but prints noise. Prefer a long-running client pod and `kubectl exec`.

**The terminal's shell** is a POSIX shell with these tools only: `kubectl` (alias `k`), `wget [-q] [-O file]`, `grep [-ivcnoqwFE]` (no `-x`, `-A`, `-e`), `head -n`, `tail -n`, `cut -d -f`, `sort [-rnu] [-k] [-t]`, `uniq [-cd]`, `wc [-lwc]`, `tr [-d]`, `base64 [-d]`, `cat`, `ls`, `mkdir -p`, `rm -rf`, `tee`, `xargs [-n] [-I]`, `seq`, `sleep`, `echo`, `printf`, `test`/`[`, `env`, `touch`, `vi`. There is no `curl`, `jq`, `sed`, `awk`, `date`, `diff`, `find`, `helm` or `docker`. Variables, `$(...)`, pipes, `&&`, `for`, `while`, `if` and `$((1+2))` work. Inside a pod you have that image's own tools (busybox: `ps`, `nslookup`, `wget`, `nc`, `id`, `env`, `cat /proc/...`).

## Check your work

From the project folder (`~/kubernetes-bootcamp`):

```sh
node scripts/lab.mjs -c 'kubectl get nodes'     # try commands in a fresh cluster (a file of commands, or - for stdin, also work)
node scripts/build.mjs --lint <slug>            # structure, links, tools, images: fast, no browser
node scripts/diagrams.mjs <slug>                # every Mermaid diagram parses
node scripts/test.mjs <slug>                    # runs the whole chapter against a real cluster
```

- `lab.mjs` and `test.mjs` each start a headless Chrome with a cluster. At most three run at once on the machine; a fourth waits its turn. Do not start more than one yourself at a time.
- Write a chapter, lint it, try its commands with `lab.mjs` while you write, then run `test.mjs` until it passes. A chapter is done when lint, diagrams and test all pass.
- `test.mjs --verbose <slug>` prints the output of every step.
- Do not change anything outside the files you were asked to write. If a tool in `scripts/` seems wrong, say so in your report instead of changing it.
