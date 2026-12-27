---
summary: Run several copies of an app, release a new version without downtime, and roll back a bad one.
time: 60 min
skills: deployments
---

One pod is fragile: nothing replaces it, and updating it means a gap in service. A **Deployment** keeps a number of identical pods running and changes them to a new version a few at a time. It is the object you will use most.

In this chapter you release three versions of an app, one of them broken, and get out of trouble safely.

## Three objects, one chain

You write a Deployment. It does not create pods itself. It creates a **ReplicaSet**, an object whose only job is "keep N pods that match this template alive". The ReplicaSet creates the pods.

A **controller** is a program in the cluster that compares what you asked for with what exists, and acts until they match. Follow who creates what.

```mermaid
flowchart TD
  you["You: kubectl apply"] --> d["Deployment<br/>web, replicas 4"]
  d -->|"deployment-controller"| rs["ReplicaSet<br/>web-6c9cb64b5f"]
  rs -->|"replicaset-controller"| p1["Pod"]
  rs --> p2["Pod"]
  rs --> p3["Pod"]
  rs --> p4["Pod"]
```

The strange suffix in the ReplicaSet's name is the **pod-template-hash**. It is a short fingerprint of the pod template (the `spec.template` part of your YAML). The controller puts it in the ReplicaSet's name and as a label on its pods. The hash answers one question: "do I already have a ReplicaSet for exactly this template?" A new template means a new ReplicaSet. An old template that returns means the old ReplicaSet is used again.

That is why a Deployment can roll out and roll back: each version of the template has its own ReplicaSet, and a release just moves replicas from one to another.

## A first Deployment

```setup
title: Start with a clean cluster
text: This deletes everything in the browser cluster, so the commands below behave as shown.
reset: true
```

```yaml file=web.yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
  annotations:
    kubernetes.io/change-cause: "first release, v1"
spec:
  replicas: 4
  revisionHistoryLimit: 5         # how many old ReplicaSets to keep for rollback
  progressDeadlineSeconds: 40     # report failure after 40s without progress
  minReadySeconds: 5              # a new pod must stay ready 5s to count
  strategy:
    type: RollingUpdate
    rollingUpdate:
      maxSurge: 1                 # at most 1 pod above 4 during a rollout
      maxUnavailable: 0           # never fewer than 4 available
  selector:
    matchLabels: {app: web}       # which pods are mine
  template:                       # the pod to stamp out
    metadata:
      labels: {app: web}          # must match the selector
    spec:
      containers:
      - name: app
        image: bootcamp/app:v1
        ports: [{containerPort: 8080}]
        resources: {limits: {memory: 64Mi}}
        readinessProbe:
          httpGet: {path: /readyz, port: 8080}
          periodSeconds: 2
---
apiVersion: v1
kind: Service
metadata:
  name: web
spec:
  selector: {app: web}
  ports: [{port: 80, targetPort: 8080}]
```

The Service gives the pods one stable address (see [[services]]). The readiness probe says when a pod can take requests (see [[probes-and-lifecycle]]).

```predict
You apply this file. How many ReplicaSets and how many pods exist a few seconds later?
---
One ReplicaSet and four pods. The pods all carry the same `pod-template-hash` label.
```

```sh run
kubectl apply -f web.yaml
kubectl rollout status deploy/web --timeout=90s
kubectl get deploy,rs,pods --show-labels
```

```output
NAME                  READY   UP-TO-DATE   AVAILABLE   AGE
deployment.apps/web   4/4     4            4           6s

NAME                             DESIRED   CURRENT   READY   AGE
replicaset.apps/web-6c9cb64b5f   4         4         4       6s

NAME                       READY   STATUS    RESTARTS   AGE   LABELS
pod/web-6c9cb64b5f-9gdns   1/1     Running   0          6s    app=web,pod-template-hash=6c9cb64b5f
pod/web-6c9cb64b5f-kgl8j   1/1     Running   0          6s    app=web,pod-template-hash=6c9cb64b5f
...
```

Your hashes and pod suffixes may differ. The columns of a Deployment:

- `READY 4/4`: pods that are ready, out of the number you asked for.
- `UP-TO-DATE`: pods made from the newest template.
- `AVAILABLE`: ready for at least `minReadySeconds`.

Open **Visualize** and look at the workload tree: Deployment, ReplicaSet, four pods, spread over the two nodes.

### Self-healing and scaling

If a pod disappears, the ReplicaSet makes another. To change the number of copies you edit `replicas`, or use `scale`. Scaling does not create a new version, so no new ReplicaSet appears.

```sh run
kubectl delete pod -l app=web
kubectl rollout status deploy/web --timeout=90s
kubectl get pods
```

You deleted all four, and four new ones with new names took their place.

## Releasing a new version

Changing the template starts a **rollout**. Change the image to `v2` (green).

The controller grows the new ReplicaSet and shrinks the old one in steps. Two numbers set the speed.

| Field | Meaning | Default |
|---|---|---|
| `maxSurge` | how many pods may exist above `replicas` | 25%, rounded up |
| `maxUnavailable` | how many may be unavailable | 25%, rounded down |

With four replicas, surge 1 and unavailable 0, one step looks like this.

```mermaid
sequenceDiagram
  participant c as deployment-controller
  participant n as New ReplicaSet (v2)
  participant o as Old ReplicaSet (v1)
  c->>n: scale to 1 (5 pods in total)
  Note over n: wait until ready for minReadySeconds
  c->>o: scale to 3
  c->>n: scale to 2
  Note over n: wait again
  c->>o: scale to 2
  Note over c: repeat until new = 4, old = 0
```

The rule to remember: **the old pods are only removed after new pods prove they are ready.** Readiness is the gate of a rollout.

```predict
After the rollout, what happens to the old ReplicaSet `web-6c9cb64b5f`?
---
It stays, scaled to 0. It holds the old template, so you can go back to it.
```

Open **Visualize**, then run this and watch the two ReplicaSets trade pods.

```sh run
kubectl set image deploy/web app=bootcamp/app:v2
kubectl annotate deploy web kubernetes.io/change-cause="v2: green" --overwrite
kubectl rollout status deploy/web --timeout=90s
kubectl get rs
kubectl rollout history deploy/web
```

```output
deployment.apps/web image updated
...
Waiting for deployment "web" rollout to finish: 1 old replicas are pending termination...
deployment "web" successfully rolled out
NAME             DESIRED   CURRENT   READY   AGE
web-6c9cb64b5f   0         0         0       26s
web-c45dfc784    4         4         4       20s
REVISION  CHANGE-CAUSE
1         first release, v1
2         v2: green
```

`set image` changes one field of the template; `app` is the container's name. The annotation `kubernetes.io/change-cause` is the note that appears in the history. Write it on each release, or the column says `<none>`.

A client inside the cluster shows the answers from the new version:

```sh run
kubectl run client --image=busybox:1.37 -- sleep 3600
kubectl wait --for=condition=Ready pod/client --timeout=60s
kubectl exec client -- sh -c 'for i in 1 2 3 4; do wget -qO- http://web; done'
```

```output
Hello from web-c45dfc784-5vblb | version v2 | color green
Hello from web-c45dfc784-pqd4l | version v2 | color green
...
```

> [!NOTE]
> During a rollout both versions serve at the same time. A new version must work beside the old one: the same database schema, compatible messages and URLs.

### What starts a rollout

Only a change to `spec.template`: image, environment, resources, probes, labels, volumes and so on. Changing `replicas`, the strategy or an annotation on the Deployment itself starts nothing. Editing a ConfigMap does not either (see [[config]]).

`kubectl rollout restart` is a trick on this rule. It adds a timestamp annotation to the template, so a new rollout replaces every pod with the same image.

## A broken release

Now ship `v3`, which crashes as soon as it starts.

```predict
`maxUnavailable` is 0 and `v3` never becomes ready. How many old pods will the controller remove? Do users notice?
---
None. The new pod never passes readiness, so the controller never shrinks the old ReplicaSet. All four v2 pods keep serving. The rollout stalls.
```

```sh run
kubectl set image deploy/web app=bootcamp/app:v3
kubectl annotate deploy web kubernetes.io/change-cause="v3: broken" --overwrite
```

`rollout status` waits, then gives up, so this command fails:

```sh run fails
kubectl rollout status deploy/web --timeout=90s
```

```output
Waiting for deployment "web" rollout to finish: 1 out of 4 new replicas have been updated...
error: deployment "web" exceeded its progress deadline
```

Look at all three levels.

```sh run
kubectl get deploy,rs,pods
kubectl get deploy web -o jsonpath='{range .status.conditions[*]}{.type}={.status} {.reason}{"\n"}{end}'
kubectl logs -l app=web --tail=3
kubectl exec client -- sh -c 'for i in 1 2 3 4; do wget -qO- http://web; done'
```

```output
deployment.apps/web   4/4     1            4           67s
replicaset.apps/web-66c758855c   1         1         0       41s
replicaset.apps/web-c45dfc784    4         4         4       61s
pod/web-66c758855c-574nd   0/1     CrashLoopBackOff   3 (11s ago)   41s
...
Available=True MinimumReplicasAvailable
Progressing=False ProgressDeadlineExceeded
19:38:14 FATAL: cannot start: CRASH_ON_START is true (this version is broken on purpose)
...
```

Read it: `READY 4/4` and `UP-TO-DATE 1`. Users are fine, but the release is not finished.

```mermaid
flowchart LR
  svc["Service web"] --> old["4 old pods (v2)<br/>ready"]
  svc -.->|"not ready,<br/>gets no traffic"| new["1 new pod (v3)<br/>crash loop"]
```

`progressDeadlineSeconds` only **reports**. It does not roll back. A pipeline should check `rollout status` and act on the failure.

> [!TRAP]
> A rollout without a readiness probe does not stall. A pod counts as ready as soon as its program starts, so a broken version that crashes after a few seconds can replace every good pod. Set a readiness probe, and use `minReadySeconds` so that an early crash is caught.

### Roll back

```sh run
kubectl rollout history deploy/web
kubectl rollout history deploy/web --revision=2
kubectl rollout undo deploy/web
kubectl rollout status deploy/web --timeout=90s
kubectl get rs
kubectl rollout history deploy/web
```

```output
REVISION  CHANGE-CAUSE
1         first release, v1
3         v3: broken
4         v2: green
```

`undo` copies the template of the previous revision back into the Deployment. The controller recognises the hash and scales the old ReplicaSet up again. Revision 2 became revision 4: history moves forward, never back. `--to-revision=1` picks a specific one.

`kubectl` warns that undo does not update what `kubectl apply` remembers. In real life, after a rollback, **also revert the change in your files**, or the next apply brings the broken version back.

```task id=deploy-undo
title: Go back to version 1
text: |
  Without typing an image name, return `web` to the template it had in the first release, and wait until all four pods are ready.
test: |
  [ "$(kubectl get deploy web -o jsonpath='{.spec.template.spec.containers[0].image}')" = "bootcamp/app:v1" ] && [ "$(kubectl get deploy web -o jsonpath='{.status.updatedReplicas}')" = "4" ] && [ "$(kubectl get deploy web -o jsonpath='{.status.availableReplicas}')" = "4" ]
hint: |
  Look at `kubectl rollout history` and the `--to-revision` flag.
solution: |
  kubectl rollout undo deploy/web --to-revision=1
  kubectl rollout status deploy/web --timeout=90s
```

## Pause, resume, restart

If you change three things one after another, you get three rollouts. **Pause** the Deployment, make all the changes, then **resume** for a single rollout.

```sh run
kubectl rollout pause deploy/web
kubectl set env deploy/web MESSAGE=hello
kubectl set resources deploy/web -c app --limits=memory=72Mi
kubectl get rs
```

No new ReplicaSet has appeared. Now let it go.

```sh run
kubectl rollout resume deploy/web
kubectl rollout status deploy/web --timeout=90s
kubectl get rs
```

`kubectl rollout restart deploy/web` replaces all pods with fresh ones, following the same rolling rules. Use it after changing a ConfigMap or Secret.

```task id=deploy-pause
title: Ship two changes as one release
text: |
  Change `web` so that it runs `bootcamp/app:v2` and has `MESSAGE=release-two`, with a single rollout. It must end with four available pods and not paused.
test: |
  [ "$(kubectl get deploy web -o jsonpath='{.spec.template.spec.containers[0].image}')" = "bootcamp/app:v2" ] && [ "$(kubectl get deploy web -o jsonpath='{.spec.template.spec.containers[0].env[?(@.name=="MESSAGE")].value}')" = "release-two" ] && [ "$(kubectl get deploy web -o jsonpath='{.spec.paused}')" != "true" ] && [ "$(kubectl get deploy web -o jsonpath='{.status.updatedReplicas}')" = "4" ] && [ "$(kubectl get deploy web -o jsonpath='{.status.availableReplicas}')" = "4" ]
hint: |
  Pause, change twice, resume.
solution: |
  kubectl rollout pause deploy/web
  kubectl set image deploy/web app=bootcamp/app:v2
  kubectl set env deploy/web MESSAGE=release-two
  kubectl rollout resume deploy/web
  kubectl rollout status deploy/web --timeout=90s
```

## Selectors cannot change

The selector decides which pods belong to a Deployment. If it could change, the Deployment would abandon its pods or grab someone else's. So the API refuses:

```sh run fails
kubectl patch deploy web -p '{"spec":{"selector":{"matchLabels":{"app":"other"}},"template":{"metadata":{"labels":{"app":"other"}}}}}'
```

```output
The Deployment "web" is invalid: spec.selector: ... field is immutable
```

Choose labels you will not want to change. To change them you delete the Deployment and create a new one. Also make sure two Deployments never select the same pods.

## Recreate: all at once

The other strategy, `Recreate`, removes **all** old pods first and only then creates new ones. There is a gap with nothing running.

```mermaid
flowchart TD
  subgraph rolling["RollingUpdate"]
    a1["old and new<br/>serve together"] --> a2["no gap"]
  end
  subgraph recreate["Recreate"]
    b1["all old stopped"] --> b2["gap: nothing serves"] --> b3["all new start"]
  end
```

Use it when two versions must never run together: a schema change that breaks the old code, or a volume that only one node can attach (see [[storage]]).

```sh run
kubectl delete deploy web
```

```yaml file=solo.yaml apply
apiVersion: apps/v1
kind: Deployment
metadata:
  name: solo
spec:
  replicas: 2
  strategy: {type: Recreate}
  selector:
    matchLabels: {app: solo}
  template:
    metadata:
      labels: {app: solo}
    spec:
      containers:
      - name: app
        image: bootcamp/app:v1
        resources: {limits: {memory: 64Mi}}
```

```sh run
kubectl rollout status deploy/solo --timeout=90s
kubectl set image deploy/solo app=bootcamp/app:v2
kubectl rollout status deploy/solo --timeout=90s
kubectl describe deploy solo
```

The events at the bottom show the old ReplicaSet scaled from 2 to 0 before the new one is scaled from 0 to 2.

```sh run
kubectl delete deploy solo
kubectl delete pod client
```

## In production

A release usually looks like this:

```sh local
kubectl apply -f deploy.yaml
kubectl rollout status deploy/api --timeout=5m || kubectl rollout undo deploy/api
```

Settings that are common and why:

| Setting | Usual value | Reason |
|---|---|---|
| `replicas` | 2 or more | one pod means an outage on every node problem |
| `maxUnavailable` / `maxSurge` | `0` / `25%` | never lose capacity during a release |
| `minReadySeconds` | 5 to 30 | catch a version that dies shortly after starting |
| `progressDeadlineSeconds` | 600 (default) | long enough for slow image pulls |
| image tag | unique per build | a tag that moves cannot be rolled back to |

Surge needs spare room in the cluster. With `maxSurge: 1` and full nodes, the new pod stays `Pending` and the rollout waits. Also think about running only one Deployment that owns each set of pods, and about [[autoscaling]], which changes `replicas` for you: then leave `replicas` out of your file.

Rolling updates shift traffic by pod count, not by percentage of requests. Canary and blue-green releases are covered in [[release-strategies]].

## Review

```task id=deploy-review-health
title: A Deployment that knows when it is ready
skill: health
kind: review
text: |
  Create a Deployment `checkout` with two replicas of `bootcamp/app:v1`. It takes time to start: set `STARTUP_DELAY=8s`. Give it a startup probe on `/healthz` and a readiness probe on `/readyz` (port 8080), and get both pods ready with no restarts.
test: |
  [ "$(kubectl get deploy checkout -o jsonpath='{.spec.template.spec.containers[0].startupProbe.httpGet.path}')" = "/healthz" ] && [ "$(kubectl get deploy checkout -o jsonpath='{.spec.template.spec.containers[0].readinessProbe.httpGet.path}')" = "/readyz" ] && [ "$(kubectl get deploy checkout -o jsonpath='{.status.readyReplicas}')" = "2" ]
hint: |
  The startup budget is `periodSeconds × failureThreshold`.
solution: |
  kubectl create deployment checkout --image=bootcamp/app:v1 --replicas=2
  kubectl patch deploy checkout -p '{"spec":{"template":{"spec":{"containers":[{"name":"app","env":[{"name":"STARTUP_DELAY","value":"8s"}],"startupProbe":{"httpGet":{"path":"/healthz","port":8080},"periodSeconds":2,"failureThreshold":20},"readinessProbe":{"httpGet":{"path":"/readyz","port":8080},"periodSeconds":3}}]}}}}'
  kubectl rollout status deploy/checkout --timeout=90s
```

## What to remember

- Deployment → ReplicaSet → Pods. Each template version has its own ReplicaSet, named by the pod-template-hash.
- A rollout starts only when `spec.template` changes.
- `maxSurge` and `maxUnavailable` set the pace. Readiness decides whether it continues.
- A bad release with a good readiness probe stalls and leaves the old pods serving.
- `rollout undo` goes back. Fix your files too.
- The selector cannot be changed.
- `Recreate` means downtime, and is for versions that cannot run side by side.

## Go deeper

- [Deployments](https://kubernetes.io/docs/concepts/workloads/controllers/deployment/): the reference page. Read "Updating a Deployment" for `maxSurge` and `maxUnavailable`, and "Deployment status" for how a stuck rollout is reported.
- [Disruptions](https://kubernetes.io/docs/concepts/workloads/pods/disruptions/): the next thing that threatens availability: node drains and upgrades, and how a PodDisruptionBudget limits them.
- [Performing a Rolling Update](https://kubernetes.io/docs/tutorials/kubernetes-basics/update/update-intro/): a short official tutorial that repeats update and rollback on a cluster of your own.
- [Argo Rollouts: Concepts](https://argo-rollouts.readthedocs.io/en/stable/concepts/): the Argo project's explanation of canary and blue-green releases, which a plain Deployment does not do for you, and when to choose each.
- [Blue Green Deployment](https://martinfowler.com/bliki/BlueGreenDeployment.html): Martin Fowler's short article on the idea behind releasing into a second environment, including the database question.
- [Kubernetes production readiness checklist](https://learnkube.com/production-best-practices): LearnKube's checklist for an application about to go live. Use the parts on your application and your manifests.
