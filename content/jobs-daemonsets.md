---
summary: Run tasks that finish, run them on a schedule, and run one helper on every node.
time: 60 min
skills: batch
---

Not everything is a server that runs for ever. A database migration runs once. A report runs every night. A log collector runs on every machine. Kubernetes has a separate object for each shape: **Job**, **CronJob** and **DaemonSet**.

## Three shapes of work

A Deployment keeps N pods running and restarts them when they stop (see [[deployments]]). That is wrong for work that should stop. Compare the four.

```mermaid
flowchart TD
  dep["Deployment:<br/>keep N running"]
  job["Job:<br/>run until N succeed"]
  cron["CronJob:<br/>start a Job on a schedule"]
  ds["DaemonSet:<br/>one pod on every node"]
  cron --> job
```

| You want to | Use |
|---|---|
| serve requests all the time | Deployment |
| run a task once, to completion | Job |
| run a task at 02:00 every night | CronJob |
| run an agent on each node | DaemonSet |

A Job's pods have `restartPolicy` `Never` or `OnFailure`. `Always` is rejected, because a task that restarts for ever never completes.

## Jobs

```setup
title: Start with a clean cluster
text: This deletes everything in the browser cluster, so the commands below behave as shown.
reset: true
```

The course app has a task mode. With `args: ["job"]` it works for `SECONDS` seconds and ends with code 0, or with 1 if `FAIL=true` (or at random, with `FAIL_RATE` between 0 and 1).

A Job is told how many successful runs it needs (`completions`) and how many to run at once (`parallelism`).

```yaml file=report.yaml
apiVersion: batch/v1
kind: Job
metadata:
  name: report
spec:
  completions: 3        # three pods must succeed
  parallelism: 2        # at most two at a time
  backoffLimit: 2       # give up after this many failures
  template:
    spec:
      restartPolicy: Never
      containers:
      - name: job
        image: bootcamp/app:v1
        args: ["job"]
        env: [{name: SECONDS, value: "4"}]
        resources: {limits: {memory: 48Mi}}
```

```predict
Each pod takes about 4 seconds. How many pods are running right after you start, and how many pods exist at the end?
---
Two run at once, because `parallelism` is 2. Three pods succeed in total. The third starts when one of the first two finishes. All three stay, as `Completed`.
```

```sh run
kubectl apply -f report.yaml
sleep 2
kubectl get job,pods
kubectl wait --for=condition=Complete job/report --timeout=90s
kubectl get job,pods
```

```output
NAME               STATUS    COMPLETIONS   DURATION   AGE
job.batch/report   Running   0/3           2s         2s

NAME               READY   STATUS    RESTARTS   AGE
pod/report-fqsgg   1/1     Running   0          2s
pod/report-k6q6k   1/1     Running   0          2s
...
job.batch/report   Complete   3/3           10s        10s
pod/report-2cq4k   0/1     Completed   0          5s
```

Watch it in **Visualize** too: the job-controller creates the pods. Finished pods are kept so you can read their logs.

```sh run
kubectl logs job/report
kubectl describe job report
```

`logs job/report` picks one of the pods. `describe` shows how many pods succeeded or failed, and the events that created them.

```task id=batch-count
title: A job with four completions
text: |
  Create a Job `count` that needs 4 successful runs of `busybox:1.37`, two at a time, and let it complete. Any command that succeeds is fine.
test: |
  [ "$(kubectl get job count -o jsonpath='{.status.succeeded}')" = "4" ] && [ "$(kubectl get job count -o jsonpath='{.spec.parallelism}')" = "2" ]
hint: |
  `kubectl create job` cannot set completions, so write YAML from `report.yaml`.
solution: |
  printf '%s\n' 'apiVersion: batch/v1' 'kind: Job' 'metadata: {name: count}' 'spec:' '  completions: 4' '  parallelism: 2' '  template:' '    spec:' '      restartPolicy: Never' '      containers:' '      - name: c' '        image: busybox:1.37' '        command: ["sleep", "2"]' '        resources: {limits: {memory: 48Mi}}' > count.yaml
  kubectl apply -f count.yaml
  kubectl wait --for=condition=Complete job/count --timeout=90s
```

### When a Job fails

`backoffLimit` is the number of retries. The default is 6. The Job controller waits longer before each retry: about 10 s, 20 s, 40 s and so on.

```yaml file=broken.yaml
apiVersion: batch/v1
kind: Job
metadata:
  name: broken
spec:
  backoffLimit: 2
  template:
    spec:
      restartPolicy: Never
      containers:
      - name: job
        image: bootcamp/app:v1
        args: ["job"]
        env:
        - {name: SECONDS, value: "1"}
        - {name: FAIL, value: "true"}
        resources: {limits: {memory: 48Mi}}
```

```predict
`backoffLimit` is 2 and `restartPolicy` is `Never`. How many pods will there be when the Job gives up?
---
Three: the first try and two retries. Each failed try is a new pod, left in `Error` for you to inspect.
```

```sh run
kubectl apply -f broken.yaml
kubectl wait --for=condition=Failed job/broken --timeout=120s
kubectl get job broken
kubectl get pods -l job-name=broken
kubectl get job broken -o jsonpath='{range .status.conditions[*]}{.type} {.reason} {.message}{"\n"}{end}'
kubectl logs -l job-name=broken
```

```output
NAME     STATUS   COMPLETIONS   DURATION   AGE
broken   Failed   0/1           34s        34s
broken-9qcln   0/1     Error   0   23s
broken-dgqmt   0/1     Error   0   34s
broken-hpq82   0/1     Error   0   2s
Failed BackoffLimitExceeded Job has reached the specified backoff limit
... job failed, exit code 1
```

`-l job-name=broken` selects the pods of that Job by label. The condition `reason` tells why it failed.

### Never or OnFailure

The choice changes what you see after a failure.

| `restartPolicy` | On failure | Evidence left behind |
|---|---|---|
| `Never` | the Job creates a **new pod** | one failed pod per try: logs of each |
| `OnFailure` | the kubelet restarts the container **in the same pod** | only one pod; `RESTARTS` counts the tries. When the Job gives up, the pod is deleted |

Choose `Never` when you want to read the failures.

### A time limit and cleanup

- **`activeDeadlineSeconds`** ends the whole Job after that many seconds, retries included. It beats `backoffLimit`. Use it so that a hung task cannot run for ever.
- **`ttlSecondsAfterFinished`** deletes the Job and its pods this long after it ends. Without it, finished Jobs pile up.

```yaml file=retry.yaml apply
apiVersion: batch/v1
kind: Job
metadata:
  name: retry
spec:
  backoffLimit: 4
  activeDeadlineSeconds: 25
  template:
    spec:
      restartPolicy: OnFailure
      containers:
      - name: job
        image: bootcamp/app:v1
        args: ["job"]
        env:
        - {name: SECONDS, value: "1"}
        - {name: FAIL, value: "true"}
        resources: {limits: {memory: 48Mi}}
```

```sh run
sleep 12
kubectl get pods -l job-name=retry
kubectl wait --for=condition=Failed job/retry --timeout=60s
kubectl get pods -l job-name=retry
kubectl get job retry -o jsonpath='{range .status.conditions[*]}{.type} {.reason}{"\n"}{end}'
```

```output
retry-xqw4r   0/1     CrashLoopBackOff   2 (3s ago)   15s
...
No resources found in default namespace.
Failed DeadlineExceeded
```

The reason is `DeadlineExceeded`, and the pod is gone. With `OnFailure` you must collect logs before the Job gives up.

### Many parts, and running twice

With `completionMode: Indexed`, each pod gets a number in the variable `JOB_COMPLETION_INDEX`, from 0 up. Use it to split work: pod 0 handles part 0, and so on.

```yaml file=parts.yaml apply
apiVersion: batch/v1
kind: Job
metadata:
  name: parts
spec:
  completions: 3
  parallelism: 3
  completionMode: Indexed
  template:
    spec:
      restartPolicy: Never
      containers:
      - name: job
        image: busybox:1.37
        command: ["sh", "-c", "echo I handle part $JOB_COMPLETION_INDEX"]
        resources: {limits: {memory: 48Mi}}
```

```sh run
kubectl wait --for=condition=Complete job/parts --timeout=60s
kubectl logs -l job-name=parts --prefix
```

> [!TRAP]
> A Job can run your task **more than once**: a node dies, a pod is retried, a message is redelivered. Write tasks to be **idempotent**: running them twice gives the same result as once. For example "create the table if it does not exist", not "create the table".

Also note that a Job's pod template cannot be changed. To change a task, delete the Job and create a new one. Clean up before going on:

```sh run
kubectl delete job report count broken retry parts --ignore-not-found
```

## CronJobs

A **CronJob** creates a Job on a schedule. It does nothing else.

```mermaid
flowchart LR
  cj["CronJob<br/>schedule: 0 2 * * *"] -->|at 02:00| j1["Job"]
  cj -->|next night| j2["Job"]
  j1 --> p1["Pod"]
  j2 --> p2["Pod"]
```

The schedule has five fields: **minute, hour, day of month, month, day of week**. `*` means any value.

| Schedule | Runs |
|---|---|
| `*/5 * * * *` | every five minutes |
| `0 2 * * *` | every day at 02:00 |
| `30 8 * * 1-5` | 08:30, Monday to Friday |
| `0 0 1 * *` | midnight on the first of each month |

```yaml file=cron.yaml apply
apiVersion: batch/v1
kind: CronJob
metadata:
  name: nightly
spec:
  schedule: "0 2 * * *"
  timeZone: "UTC"                  # without it, the controller's own time zone is used
  concurrencyPolicy: Forbid        # do not start while the last run is still going
  startingDeadlineSeconds: 300     # skip a run that is more than 5 minutes late
  successfulJobsHistoryLimit: 3
  failedJobsHistoryLimit: 1
  jobTemplate:
    spec:
      ttlSecondsAfterFinished: 3600
      template:
        spec:
          restartPolicy: Never
          containers:
          - name: job
            image: bootcamp/app:v1
            args: ["job"]
            env: [{name: SECONDS, value: "2"}]
            resources: {limits: {memory: 48Mi}}
```

```sh run
kubectl get cronjob
```

```output
NAME      SCHEDULE    TIMEZONE   SUSPEND   ACTIVE   LAST SCHEDULE   AGE
nightly   0 2 * * *   UTC        False     0        <none>          0s
```

Do not wait for 02:00 to find out whether the task works. You can create a Job from a CronJob's template at any time:

```predict
You create a Job from the CronJob by hand. Does it change the schedule or count towards its history?
---
No. It is an ordinary Job that copies the template. The next scheduled run happens as planned.
```

```sh run
kubectl create job manual-1 --from=cronjob/nightly
kubectl wait --for=condition=Complete job/manual-1 --timeout=60s
kubectl logs job/manual-1
```

The settings that matter:

| Field | Meaning |
|---|---|
| `concurrencyPolicy` | `Allow` (default) runs side by side, `Forbid` skips the new run, `Replace` stops the old one first |
| `startingDeadlineSeconds` | how late a run may still start. If the controller was down, late runs are otherwise started when it returns |
| `successfulJobsHistoryLimit`, `failedJobsHistoryLimit` | how many finished Jobs to keep (3 and 1) |
| `suspend: true` | stop creating new Jobs. Running ones carry on |
| `timeZone` | a name such as `Europe/London`. Without it, schedules follow the cluster's clock, often UTC |

> [!LAB]
> The browser cluster only knows `UTC` as a time zone. A real cluster accepts names such as `Asia/Tokyo`.

To pause a CronJob, for a maintenance window:

```sh run
kubectl patch cronjob nightly -p '{"spec":{"suspend":true}}'
kubectl get cronjob
```

```task id=batch-manual-run
title: Run the schedule now
text: |
  Without waiting for the schedule, run the `nightly` task once as a Job named `report-now` and let it finish.
test: |
  [ "$(kubectl get job report-now -o jsonpath='{.status.succeeded}')" = "1" ]
hint: |
  `kubectl create job NAME --from=cronjob/NAME`
solution: |
  kubectl create job report-now --from=cronjob/nightly
  kubectl wait --for=condition=Complete job/report-now --timeout=90s
```

## DaemonSets

A **DaemonSet** keeps exactly one pod on every node that it matches. When a node joins, it gets a pod. When a node leaves, the pod goes with it. There is no `replicas` field: the number of nodes decides.

It is meant for things that belong to the **machine**: log and metrics agents, the network plug-in that connects pods (CNI), storage plug-ins, security scanners.

```mermaid
flowchart TD
  ds["DaemonSet agent"]
  subgraph n1["node tab-1"]
    a1["agent pod"]
  end
  subgraph n2["node tab-2"]
    a2["agent pod"]
  end
  ds --> a1
  ds --> a2
```

```yaml file=agent.yaml apply
apiVersion: apps/v1
kind: DaemonSet
metadata:
  name: agent
spec:
  selector:
    matchLabels: {app: agent}
  updateStrategy:
    type: RollingUpdate
    rollingUpdate: {maxUnavailable: 1}   # replace one node at a time
  template:
    metadata:
      labels: {app: agent}
    spec:
      containers:
      - name: agent
        image: busybox:1.37
        command: ["sh", "-c", "echo watching $NODE_NAME; sleep 3600"]
        env:
        - name: NODE_NAME
          valueFrom: {fieldRef: {fieldPath: spec.nodeName}}
        resources: {limits: {memory: 48Mi}}
```

```predict
The cluster has two nodes. How many pods does this DaemonSet create?
---
Two, one on each node.
```

```sh run
kubectl rollout status daemonset/agent --timeout=90s
kubectl get ds,pods -o wide
kubectl logs -l app=agent --prefix
```

```output
daemonset.apps/agent   2   2   2   2   2   ...
pod/agent-hmrqp   1/1   Running   ... tab-2
pod/agent-zvpbk   1/1   Running   ... tab-1
[pod/agent-zvpbk/agent] watching tab-1
[pod/agent-hmrqp/agent] watching tab-2
```

Updates work like Deployments, with `kubectl set image` and `rollout status`. The strategy `RollingUpdate` replaces pods node by node. `OnDelete` waits until you delete each pod yourself.

```sh run
kubectl set image daemonset/agent agent=alpine:3.25
kubectl rollout status daemonset/agent --timeout=90s
```

### Taints and tolerations

A **taint** is a mark on a node that keeps pods away. A **toleration** is a pod's permission to ignore a taint (see [[scheduling]]). Control-plane nodes usually carry a taint, so an agent that must run everywhere needs a matching toleration.

Taint one node and restart the DaemonSet:

```sh run
kubectl taint node tab-2 dedicated=db:NoSchedule
kubectl rollout restart daemonset/agent
sleep 20
kubectl get ds,pods -o wide
```

```output
NAME    DESIRED   CURRENT   READY ...
agent   1         1         1
```

`DESIRED` is now 1: the DaemonSet does not count a node it may not use. That is a quiet failure. A node without your log agent looks fine until you need its logs. Always compare `DESIRED` with the number of nodes.

```task id=batch-tolerate
title: Cover every node again
text: |
  `tab-2` is still tainted. Change the `agent` DaemonSet so that it runs on both nodes, keeping the taint.
test: |
  [ "$(kubectl get ds agent -o jsonpath='{.status.numberReady}')" = "2" ] && [ "$(kubectl get node tab-2 -o jsonpath='{.spec.taints[?(@.key=="dedicated")].value}')" = "db" ]
hint: |
  Add a `tolerations` entry to the pod template for the key `dedicated`.
solution: |
  kubectl patch daemonset agent -p '{"spec":{"template":{"spec":{"tolerations":[{"key":"dedicated","operator":"Exists","effect":"NoSchedule"}]}}}}'
  kubectl rollout status daemonset/agent --timeout=90s
```

DaemonSet pods also get some tolerations automatically, so that they keep running on a node with memory or disk pressure, or one that is not ready. `describe pod` lists them.

## How each one fails

| Symptom | Where to look | Common cause |
|---|---|---|
| Job stays `Running`, never completes | pod status and logs | the program hangs, or it is a server that never exits |
| Job `Failed`, `BackoffLimitExceeded` | logs of the failed pods | the task itself errors |
| Job `Failed`, `DeadlineExceeded` | `describe job` | too slow, or the deadline is too short |
| Job exists, no pods | `describe job` events | quota or admission refused the pod (see [[resources]]) |
| CronJob never runs | `get cronjob`: `SUSPEND`, `LAST SCHEDULE`; events | suspended, wrong schedule or time zone, or missed deadline |
| Runs overlap or are skipped | `concurrencyPolicy`, job duration | the task takes longer than the interval |
| DaemonSet `DESIRED` below node count | node taints and labels | missing toleration, `nodeSelector` |
| DaemonSet pod `Pending` | `describe pod` | the node has no room for it |

## In production

```sh local
# schema migration as part of a release: wait, and stop the release if it fails
kubectl apply -f migrate-job.yaml
kubectl wait --for=condition=Complete job/migrate --timeout=10m

# which CronJobs have not run lately
kubectl get cronjobs -A
kubectl get jobs -A --sort-by=.metadata.creationTimestamp
```

- Alert when a scheduled task has **not succeeded** for too long, not only when it fails. A task that never starts raises no error.
- Give DaemonSets small requests and a high priority, because they take room on every node.
- Keep backups and reports as CronJobs, and test restoring a backup.

## Review

```task id=batch-review-storage
title: Data that outlives its pod
skill: storage
kind: review
text: |
  Create a claim `ledger` of 50Mi, a pod `bookkeeper` (busybox) that mounts it at `/ledger`, and write `42` into `/ledger/total`. Then delete the pod and create it again. The value must still be there.
test: |
  [ "$(kubectl get pvc ledger -o jsonpath='{.status.phase}')" = "Bound" ] && [ "$(kubectl exec bookkeeper -- cat /ledger/total)" = "42" ]
hint: |
  A claim file, then a pod that refers to it.
solution: |
  printf '%s\n' 'apiVersion: v1' 'kind: PersistentVolumeClaim' 'metadata: {name: ledger}' 'spec:' '  accessModes: [ReadWriteOnce]' '  resources: {requests: {storage: 50Mi}}' > ledger.yaml
  printf '%s\n' 'apiVersion: v1' 'kind: Pod' 'metadata: {name: bookkeeper}' 'spec:' '  volumes: [{name: d, persistentVolumeClaim: {claimName: ledger}}]' '  containers:' '  - name: c' '    image: busybox:1.37' '    command: ["sleep", "3600"]' '    volumeMounts: [{name: d, mountPath: /ledger}]' > bookkeeper.yaml
  kubectl apply -f ledger.yaml -f bookkeeper.yaml
  kubectl wait --for=condition=Ready pod/bookkeeper --timeout=90s
  kubectl exec bookkeeper -- sh -c 'echo 42 > /ledger/total'
  kubectl delete pod bookkeeper
  kubectl apply -f bookkeeper.yaml
  kubectl wait --for=condition=Ready pod/bookkeeper --timeout=90s
```

## What to remember

- A Job runs pods until enough succeed. Its `restartPolicy` is `Never` or `OnFailure`.
- `backoffLimit` caps retries, `activeDeadlineSeconds` caps time, `ttlSecondsAfterFinished` cleans up.
- Make tasks safe to run twice.
- A CronJob only creates Jobs. Test it with `kubectl create job --from=cronjob/...`.
- `concurrencyPolicy` decides what happens when runs overlap.
- A DaemonSet runs one pod per matching node. Taints can silently leave a node out.

## Go deeper

- [Jobs](https://kubernetes.io/docs/concepts/workloads/controllers/job/): the reference page. Read "Handling Pod and container failures" and "Job termination and cleanup", then the indexed completion mode.
- [Handling retriable and non-retriable pod failures](https://kubernetes.io/docs/tasks/job/pod-failure-policy/): an official walk-through of a Pod failure policy, so that a Job stops early on a real bug and does not count disruptions against you.
- [CronJob](https://kubernetes.io/docs/concepts/workloads/controllers/cron-jobs/): schedule syntax, time zones, starting deadlines and the documented limitations.
- [Perform a Rolling Update on a DaemonSet](https://kubernetes.io/docs/tasks/manage-daemon/update-daemon-set/): how a change reaches every node, and what to check when the rollout is stuck.
- [crontab.guru](https://crontab.guru/): a small editor that says in words what a schedule means. Use it before you save one.
- [Argo Workflows](https://argo-workflows.readthedocs.io/en/latest/): the project's documentation for running steps that depend on each other, which a single Job cannot express.
- [Kueue: Overview](https://kueue.sigs.k8s.io/docs/overview/): a Kubernetes SIG project that queues Jobs and shares capacity between teams, for when batch work outgrows the cluster.
