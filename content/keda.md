---
summary: Scale workers on the length of a queue and other events, down to zero and back, and know what KEDA does behind your Deployment.
time: 100 min
skills: keda
---

A worker that reads messages from a queue hardly uses CPU while it waits for a database. Its CPU stays low while ten thousand messages pile up, so an autoscaler that watches CPU does nothing. At night the queue is empty, and the worker still runs and still costs money. **KEDA** (Kubernetes Event-Driven Autoscaling) scales on the number you care about, such as the length of the queue, and can take a workload to **zero** pods and back.

[[autoscaling]] explains the HorizontalPodAutoscaler (HPA) and mentions KEDA in one paragraph. This chapter goes through all of it: how it is built, every field you write, the scalers you are likely to need, and how it fails.

> [!NOTE]
> Checked against KEDA 2.21 (release 2.21.2) and the KEDA HTTP add-on 0.16 in December 2026. The objects are `keda.sh/v1alpha1`. KEDA 2.21 is tested with Kubernetes 1.34 to 1.36. Compare with the documentation of your version.

## What the plain HPA cannot do

The HPA reads numbers through three **metrics APIs** inside Kubernetes: resource metrics (CPU and memory, from metrics-server), custom metrics, and external metrics. An **external metric** is a number about something outside the cluster, such as a queue at your cloud provider. Kubernetes defines the API but ships nothing that answers it. You need an **adapter**, a server that fetches the number and offers it in the shape the HPA understands.

| You want | Plain HPA | With KEDA |
|---|---|---|
| Scale on a queue length | only with an adapter that you install and configure | built in, with many sources |
| Credentials for the source | the adapter's configuration | per workload, through `TriggerAuthentication` |
| Scale to zero | Kubernetes 1.37 and later, for external or object metrics only. Older clusters: no | on any supported version |
| Separate rule for "wake up" | no | activation threshold |
| Run one Job per message | no | `ScaledJob` |
| Scale on a timetable | no | `cron` trigger |

> [!NOTE]
> Since Kubernetes 1.37 the HPA accepts `minReplicas: 0` by default (the `HPAScaleToZero` feature, now beta), when at least one metric is external or object. It still needs something to serve that metric. KEDA remains the usual way, and it works on clusters where the feature is absent.

KEDA does **not** replace the HPA. It feeds it, and handles the step between zero and one itself.

## How KEDA is built

KEDA installs three programs and a few new object types. Look at who talks to whom.

```mermaid
flowchart LR
  src["Event source<br/>queue, database, Prometheus"]
  op["KEDA operator"] -->|polls| src
  ms["KEDA metrics API server"] -->|asks for values| op
  hpa["HPA controller"] -->|external metrics API| ms
  op -->|"creates and updates"| hpaobj["HPA object"]
  op -->|"0 to 1 and back"| dep["Deployment"]
  hpa -->|"1 to N"| dep
  wh["Admission webhooks"] -->|"check new objects"| api["API server"]
```

| Part | Deployment name | Job |
|---|---|---|
| **Operator** | `keda-operator` | reads your `ScaledObject`s, connects to the sources, creates the HPAs, scales between 0 and 1, creates Jobs |
| **Metrics API server** | `keda-operator-metrics-apiserver` | answers the HPA's questions on the external metrics API |
| **Admission webhooks** | `keda-admission-webhooks` | reject mistakes when you apply, for example two autoscalers on one workload |

An **admission webhook** is a check that the API server calls before it stores an object (see [[operators-crds]]).

Only one server in a cluster can own the external metrics API. If another adapter already does, the two clash. The KEDA operator can run with two replicas, of which one is active; a second replica shortens a failover and adds no speed.

### From ScaledObject to HPA

You write a `ScaledObject`: "scale this workload, on these events, between these bounds". KEDA creates an HPA named `keda-hpa-<name>` and **owns** it: if you edit the HPA, KEDA puts it back.

```mermaid
sequenceDiagram
  participant You
  participant A as API server
  participant K as KEDA operator
  participant H as HPA controller
  participant Q as Queue
  You->>A: apply ScaledObject
  A->>K: watch: new ScaledObject
  K->>A: create HPA keda-hpa-worker
  loop every pollingInterval
    K->>Q: how many messages?
  end
  H->>K: external metric value (through the metrics server)
  H->>A: set replicas on the Deployment
```

## Two phases: activation and scaling

This is the idea to keep. KEDA splits autoscaling in two.

- **Activation**: between 0 and 1 replica. The operator decides. It asks each source "is there anything to do?"
- **Scaling**: between 1 and many. The HPA decides, with its usual formula, from the metric that KEDA serves.

```mermaid
stateDiagram-v2
  [*] --> Zero
  Zero --> Active: value above activation threshold<br/>(KEDA sets 1)
  Active --> Active: HPA moves between 1 and max
  Active --> Zero: inactive for cooldownPeriod<br/>(KEDA sets 0)
```

Two different numbers belong to the two phases. The **target** (also called threshold) says how much work one replica should have. The **activation threshold** says above which value it is worth running anything at all. It defaults to 0, so a single message wakes the workload. Activation happens when the value is **greater than** the threshold, not equal to it.

While the Deployment has 0 replicas, the HPA is inactive: Kubernetes switches an HPA off when its target has zero replicas. That is exactly what allows KEDA to hold a workload at zero with an HPA whose minimum is 1.

For `AverageValue` metrics, the normal type, the HPA computes:

```text
desired replicas = ceil( total value / target per replica )
```

45 messages with a target of 10 per replica gives `ceil(45 / 10)` = 5.

## Be KEDA

The browser cluster cannot run KEDA itself, but it can run a real queue and a real worker. You will do KEDA's job by hand: read the queue, decide, scale.

```setup
title: Start with a clean cluster
text: This deletes everything in the browser cluster, so the commands below behave as shown.
reset: true
```

The queue is a **list** in Valkey (the open store that speaks the Redis protocol). `LPUSH` adds to a list, `RPOP` takes from the other end, `LLEN` says how long it is. The worker takes one job, works 4 seconds, counts it in `done`, and takes the next.

```yaml file=queue.yaml apply
apiVersion: apps/v1
kind: Deployment
metadata:
  name: queue
spec:
  replicas: 1
  selector:
    matchLabels: {app: queue}
  template:
    metadata:
      labels: {app: queue}
    spec:
      containers:
      - name: valkey
        image: valkey/valkey:9
        ports: [{containerPort: 6379}]
        readinessProbe:
          exec: {command: ["valkey-cli", "ping"]}
          periodSeconds: 3
        resources: {limits: {memory: 96Mi}}
---
apiVersion: v1
kind: Service
metadata:
  name: queue
spec:
  selector: {app: queue}
  ports: [{port: 6379}]
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: worker
spec:
  replicas: 0                    # nothing to do yet
  selector:
    matchLabels: {app: worker}
  template:
    metadata:
      labels: {app: worker}
    spec:
      containers:
      - name: worker
        image: valkey/valkey:9
        command: ["sh", "-c"]
        args:
        - |
          trap 'stop=1' TERM
          while [ -z "$stop" ]; do
            job=$(valkey-cli -h queue RPOP jobs)
            if [ -n "$job" ]; then
              echo "working on $job"; sleep 4; valkey-cli -h queue INCR done >/dev/null
            else
              sleep 1
            fi
          done
        resources: {limits: {memory: 64Mi}}
```

```sh run
kubectl rollout status deploy/queue --timeout=120s
kubectl get deploy queue worker
```

The worker has 0 replicas. Now send 45 jobs.

```predict
Nobody is consuming. After you push 45 jobs, how long is the list, and what would a CPU autoscaler do?
---
The list stays at 45. There are no worker pods, so there is no CPU to measure. A CPU autoscaler has nothing to work with.
```

```sh run
kubectl exec deploy/queue -- sh -c 'for i in $(seq 1 45); do valkey-cli LPUSH jobs job-$i >/dev/null; done; valkey-cli LLEN jobs'
```

### Phase 1: activation

The operator's check is: is the length greater than the activation threshold (0 here)? It is 45, so set one replica.

```sh run
kubectl scale deploy worker --replicas=1
kubectl rollout status deploy/worker --timeout=90s
kubectl logs deploy/worker --tail=3
```

### Phase 2: scaling

Now the HPA's part. Read the length, divide by the target of 10 per replica, round up.

```sh run
LEN=$(kubectl exec deploy/queue -- valkey-cli LLEN jobs); echo "waiting=$LEN replicas=$(( (LEN + 9) / 10 ))"
kubectl scale deploy worker --replicas=5
kubectl rollout status deploy/worker --timeout=90s
kubectl get pods -l app=worker -o wide
```

Your length may be a little below 45, because the first worker has already taken some. Watch the queue drain. The loop prints until it is empty:

```sh run
while [ "$(kubectl exec deploy/queue -- valkey-cli LLEN jobs)" != "0" ]; do kubectl exec deploy/queue -- valkey-cli LLEN jobs; sleep 4; done; echo empty
```

### Back to zero

KEDA would wait for the `cooldownPeriod` (5 minutes by default) after the last time it saw work, then set 0.

```sh run
kubectl scale deploy worker --replicas=0
kubectl get deploy worker
kubectl exec deploy/queue -- valkey-cli GET done
```

`READY` may still show pods for a moment: each one finishes its current job first. `done` counts finished jobs. Note a trap: the list was empty **before** the last jobs were finished. `LLEN` counts waiting jobs, not jobs being worked on. More about that below.

### The HPA that KEDA would create

KEDA's HPA uses an **External** metric. Create one like it. The name of the metric is made by KEDA from the position of the trigger and its type, such as `s0-redis-jobs`.

```yaml file=hpa.yaml
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: keda-hpa-worker
spec:
  scaleTargetRef: {apiVersion: apps/v1, kind: Deployment, name: worker}
  minReplicas: 1
  maxReplicas: 5
  metrics:
  - type: External
    external:
      metric:
        name: s0-redis-jobs
        selector:
          matchLabels: {scaledobject.keda.sh/name: worker}
      target: {type: AverageValue, averageValue: "10"}
```

```predict
The worker has 0 replicas and the HPA has a minimum of 1. Does the HPA start a pod?
---
No. A target with 0 replicas switches the HPA off. Its condition `ScalingActive` says `ScalingDisabled`. Only something else, here KEDA's activation, can raise the number to 1.
```

```sh run
kubectl apply -f hpa.yaml
sleep 20
kubectl get hpa
kubectl get hpa keda-hpa-worker -o jsonpath='{range .status.conditions[*]}{.type}={.status} {.reason}{"\n"}{end}'
```

```output
AbleToScale=True SucceededGetScale
ScalingActive=False ScalingDisabled
```

Now activate by hand again. The HPA wakes, and then finds that nobody answers its question:

```sh run
kubectl scale deploy worker --replicas=1
sleep 20
kubectl describe hpa keda-hpa-worker
```

The events say `unable to fetch metrics from external metrics API`. This is what a real cluster shows when KEDA's metrics server is down or was never installed: `TARGETS` is `<unknown>` and the replica count stays where it is.

```sh run
kubectl delete hpa keda-hpa-worker
kubectl scale deploy worker --replicas=0
```

And the rule behind the table at the top: the API refuses a minimum of 0 when the only metric is CPU, because with no pods there is no CPU to measure.

```yaml file=hpa-cpu-zero.yaml
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: cpu-zero
spec:
  scaleTargetRef: {apiVersion: apps/v1, kind: Deployment, name: worker}
  minReplicas: 0
  maxReplicas: 5
  metrics:
  - type: Resource
    resource:
      name: cpu
      target: {type: Utilization, averageUtilization: 70}
```

```sh run fails
kubectl apply -f hpa-cpu-zero.yaml
```

### Your turn: a second queue

```task id=kd-size
title: Size a mail worker from its queue
text: |
  Create a Deployment `mailer` (image `busybox:1.37`, command `sleep 1000000`). It sends nothing, so the queue stays as it is. Push 34 messages into the list `mails` on the queue. The target is 10 messages per replica and the maximum is 5: give `mailer` the number of replicas KEDA's HPA would choose, all ready.
test: |
  [ "$(kubectl exec deploy/queue -- valkey-cli LLEN mails)" = "34" ] && [ "$(kubectl get deploy mailer -o jsonpath='{.spec.replicas} {.status.readyReplicas}')" = "4 4" ]
hint: |
  `ceil(34 / 10)`. Push with a `for` loop inside `kubectl exec deploy/queue -- sh -c '...'`.
solution: |
  kubectl create deployment mailer --image=busybox:1.37 -- sleep 1000000
  kubectl exec deploy/queue -- sh -c 'for i in $(seq 1 34); do valkey-cli LPUSH mails m-$i >/dev/null; done'
  kubectl scale deploy mailer --replicas=4
  kubectl rollout status deploy/mailer --timeout=90s
```

```task id=kd-zero
title: Deactivate the mailer
text: |
  All mail has been sent. Empty the list `mails` (delete it), and do what KEDA would do after the cooldown.
test: |
  [ "$(kubectl exec deploy/queue -- valkey-cli LLEN mails)" = "0" ] && [ "$(kubectl get deploy mailer -o jsonpath='{.spec.replicas}')" = "0" ]
hint: |
  `valkey-cli DEL mails`, then `kubectl scale`.
solution: |
  kubectl exec deploy/queue -- valkey-cli DEL mails
  kubectl scale deploy mailer --replicas=0
```

### Break it: watch the wrong list

The most common KEDA mistake gives no error at all.

```predict
The producer writes to `jobs`, but the scaler was configured with `job`. What does KEDA see?
---
A list that does not exist has length 0. KEDA reports the source as healthy and inactive, and keeps the worker at zero while `jobs` grows.
```

```sh run
kubectl exec deploy/queue -- valkey-cli LPUSH jobs a b c
kubectl exec deploy/queue -- valkey-cli LLEN job
kubectl exec deploy/queue -- valkey-cli LLEN jobs
kubectl exec deploy/queue -- valkey-cli DEL jobs
```

No error, only a 0. The same happens with a wrong database index, a wrong virtual host or a wrong consumer group name. Test a new scaler by putting work in the source and watching the workload wake.

## ScaledObject field by field

As for Karpenter in [[karpenter]], teach the browser cluster the name with a small CRD. It checks nothing and nothing acts on it.

```yaml file=scaledobject-crd.yaml apply
apiVersion: apiextensions.k8s.io/v1
kind: CustomResourceDefinition
metadata:
  name: scaledobjects.keda.sh
spec:
  group: keda.sh
  scope: Namespaced
  names: {plural: scaledobjects, singular: scaledobject, kind: ScaledObject, shortNames: [so]}
  versions:
  - name: v1alpha1
    served: true
    storage: true
    schema:
      openAPIV3Schema:
        type: object
        x-kubernetes-preserve-unknown-fields: true
    additionalPrinterColumns:
    - {name: Target, type: string, jsonPath: .spec.scaleTargetRef.name}
    - {name: Min, type: integer, jsonPath: .spec.minReplicaCount}
    - {name: Max, type: integer, jsonPath: .spec.maxReplicaCount}
```

```yaml file=worker-so.yaml
apiVersion: keda.sh/v1alpha1
kind: ScaledObject
metadata:
  name: worker
spec:
  scaleTargetRef:
    name: worker                  # a Deployment in the same namespace
  pollingInterval: 15             # seconds between checks while at zero
  cooldownPeriod: 120             # seconds without work before going to 0
  minReplicaCount: 0
  maxReplicaCount: 20
  fallback:                       # if the source cannot be read
    failureThreshold: 3
    replicas: 4
  advanced:
    horizontalPodAutoscalerConfig:
      behavior:
        scaleDown:
          stabilizationWindowSeconds: 300
  triggers:
  - type: redis
    metadata:
      address: queue.default.svc.cluster.local:6379
      listName: jobs
      listLength: "10"            # target per replica
      activationListLength: "0"   # wake above this
```

```sh run
kubectl wait --for=condition=Established crd/scaledobjects.keda.sh --timeout=60s
kubectl apply -f worker-so.yaml
kubectl get scaledobjects
```

Metadata values are always strings: write `"10"`, with quotes. The address uses the full DNS name, because the KEDA operator runs in another namespace (`keda`) and resolves names from there.

| Field | Default | Meaning |
|---|---|---|
| `scaleTargetRef.name` | required | the workload. Also `kind` and `apiVersion` for a StatefulSet or anything with a `/scale` subresource; `envSourceContainerName` for where to read `...FromEnv` values |
| `pollingInterval` | 30 | seconds between checks. It decides how fast a workload at zero wakes. From 1 upward the HPA also asks on its own, about every 15 s |
| `cooldownPeriod` | 300 | seconds after the last activity before going to 0. It does not affect scaling between 1 and N |
| `initialCooldownPeriod` | 0 | grace time right after the object is created |
| `minReplicaCount` | 0 | lowest count. The default is zero |
| `maxReplicaCount` | 100 | highest count, passed to the HPA |
| `idleReplicaCount` | unset | see below |
| `fallback` | unset | replicas to use when a source keeps failing |
| `advanced` | unset | HPA name and behaviour, formulas, restore on delete |
| `triggers` | required | one or more sources |

With **several triggers**, the HPA takes the largest answer, and the workload is active if any one of them is.

**idleReplicaCount.** It gives a third level: idle at this number, and jump to `minReplicaCount` when work arrives. Only the value `0` works, because of a limit of the HPA. Example: `idleReplicaCount: 0` with `minReplicaCount: 4` means nothing when quiet and at least four as soon as anything happens.

```task id=kd-scaledobject
title: Write the ScaledObject for the mailer
text: |
  Create a ScaledObject named `mailer` for the Deployment `mailer`: 0 to 5 replicas, a cooldown of 60 seconds, one `redis` trigger on the list `mails` with a target of 10 per replica. Use the full DNS name of the queue Service as the address.
test: |
  [ "$(kubectl get scaledobject mailer -o jsonpath='{.spec.scaleTargetRef.name} {.spec.minReplicaCount} {.spec.maxReplicaCount} {.spec.cooldownPeriod} {.spec.triggers[0].type} {.spec.triggers[0].metadata.listName} {.spec.triggers[0].metadata.listLength}')" = "mailer 0 5 60 redis mails 10" ] && kubectl get scaledobject mailer -o jsonpath='{.spec.triggers[0].metadata.address}' | grep -q 'queue.default.svc'
hint: |
  Copy `worker-so.yaml` in `vi` and change the names and numbers.
solution: |
  printf '%s\n' 'apiVersion: keda.sh/v1alpha1' 'kind: ScaledObject' 'metadata: {name: mailer}' 'spec:' '  scaleTargetRef: {name: mailer}' '  minReplicaCount: 0' '  maxReplicaCount: 5' '  cooldownPeriod: 60' '  triggers:' '  - type: redis' '    metadata: {address: "queue.default.svc.cluster.local:6379", listName: mails, listLength: "10"}' > mailer-so.yaml
  kubectl apply -f mailer-so.yaml
```

And the HPA that KEDA would build from it:

```task id=kd-hpa
title: Create the HPA that KEDA would create
text: |
  Create the HPA `keda-hpa-mailer` for the Deployment `mailer`: 1 to 5 replicas, one External metric with a target `AverageValue` of 10.
test: |
  [ "$(kubectl get hpa keda-hpa-mailer -o jsonpath='{.spec.scaleTargetRef.name} {.spec.minReplicas} {.spec.maxReplicas} {.spec.metrics[0].type} {.spec.metrics[0].external.target.averageValue}')" = "mailer 1 5 External 10" ]
hint: |
  Adapt `hpa.yaml`. The metric name can be `s0-redis-mails`.
solution: |
  printf '%s\n' 'apiVersion: autoscaling/v2' 'kind: HorizontalPodAutoscaler' 'metadata: {name: keda-hpa-mailer}' 'spec:' '  scaleTargetRef: {apiVersion: apps/v1, kind: Deployment, name: mailer}' '  minReplicas: 1' '  maxReplicas: 5' '  metrics:' '  - type: External' '    external:' '      metric: {name: s0-redis-mails}' '      target: {type: AverageValue, averageValue: "10"}' > mailer-hpa.yaml
  kubectl apply -f mailer-hpa.yaml
```

### Behaviour, formulas and fallback

**HPA behaviour.** `advanced.horizontalPodAutoscalerConfig.behavior` is copied into the HPA. It governs only 1 to N. The usual shape is fast up, slow down (see [[autoscaling]]). To slow the trip to zero, use `cooldownPeriod`.

**Scaling modifiers** combine several triggers into one number with a formula. Each trigger in the formula needs a `name`:

```yaml
advanced:
  scalingModifiers:
    formula: "backlog + 5 * retries"
    target: "10"
    activationTarget: "0"
triggers:
- type: redis
  name: backlog
  metadata: {address: "queue.default.svc:6379", listName: jobs, listLength: "10"}
- type: redis
  name: retries
  metadata: {address: "queue.default.svc:6379", listName: retry, listLength: "10"}
```

**Fallback.** After `failureThreshold` failed checks in a row, KEDA serves a made-up value that makes the HPA go to `replicas`. Choose a number that can carry normal load: your source being unreachable does not mean there is no work. Fallback works only with `AverageValue` metrics and not with CPU or memory, and only for `ScaledObject`. `behavior: currentReplicasIfHigher` avoids scaling *down* during the failure. Without fallback the HPA simply holds its last size, and a workload at zero stays at zero.

### Pausing

Annotations stop autoscaling without deleting anything, which is what you want during maintenance:

| Annotation on the ScaledObject | Effect |
|---|---|
| `autoscaling.keda.sh/paused: "true"` | stop, keep the current count |
| `autoscaling.keda.sh/paused-replicas: "0"` | scale to this number, then stop |
| `autoscaling.keda.sh/paused-scale-in: "true"` | may grow, never shrink |
| `autoscaling.keda.sh/paused-scale-out: "true"` | may shrink, never grow |

```sh local
kubectl annotate scaledobject worker autoscaling.keda.sh/paused-replicas="0" --overwrite
kubectl annotate scaledobject worker autoscaling.keda.sh/paused-replicas-     # resume
```

## ScaledJob: one Job per piece of work

A Deployment is wrong for long work. When the HPA scales down, it cannot know which pod is three hours into a three hour message, and may kill that one. A **ScaledJob** creates a Kubernetes **Job** (see [[jobs-daemonsets]]) for work that is waiting. Each Job takes one item, finishes it, and exits. Nothing scales "down": Jobs end by themselves.

```mermaid
flowchart TD
  q["12 messages waiting"] --> k["KEDA: how many Jobs are<br/>already running?"]
  k --> n["Create the missing Jobs,<br/>up to maxReplicaCount"]
  n --> j["Each Job: take one,<br/>process, exit"]
  j --> h["Keep a few finished Jobs,<br/>delete older ones"]
```

Try the pattern with a plain Job: four items, two at a time, each pod takes exactly one.

```yaml file=drain-job.yaml
apiVersion: batch/v1
kind: Job
metadata:
  name: one-each
spec:
  completions: 4
  parallelism: 2
  template:
    spec:
      restartPolicy: Never
      containers:
      - name: worker
        image: valkey/valkey:9
        command: ["sh", "-c"]
        args: ["job=$(valkey-cli -h queue RPOP jobs); echo \"handled: $job\"; sleep 2"]
        resources: {limits: {memory: 64Mi}}
```

```sh run
kubectl exec deploy/queue -- valkey-cli LPUSH jobs a b c d
kubectl apply -f drain-job.yaml
kubectl wait --for=condition=Complete job/one-each --timeout=90s
kubectl logs -l job-name=one-each
kubectl delete job one-each
```

```output
handled: b
handled: d
handled: c
handled: a
```

The ScaledJob does the same, but decides how many Jobs exist:

```yaml file=scaledjob.yaml local
apiVersion: keda.sh/v1alpha1
kind: ScaledJob
metadata:
  name: transcode
spec:
  pollingInterval: 10
  maxReplicaCount: 20               # most Jobs at once
  successfulJobsHistoryLimit: 3     # default is 100 of each
  failedJobsHistoryLimit: 5
  rollout:
    strategy: gradual               # a changed template does not kill running Jobs
  jobTargetRef:
    backoffLimit: 2
    activeDeadlineSeconds: 14400
    template:
      spec:
        restartPolicy: Never
        containers:
        - name: worker
          image: example.com/shop/transcode:1.0
          resources:
            requests: {cpu: "1", memory: 1Gi}
  triggers:
  - type: rabbitmq
    metadata:
      queueName: videos
      mode: QueueLength
      value: "1"                    # one Job per message
    authenticationRef:
      name: rabbitmq
```

The default rollout strategy **terminates running Jobs** when you change the ScaledJob. Set `gradual` for long work. The number of new Jobs is about `ceil(queue / value)`, limited by `maxReplicaCount`, minus Jobs already running; `scalingStrategy` changes that sum (`default`, `custom`, `accurate`, `eager`). If your broker's count excludes messages being processed, read the strategy documentation, or KEDA may create fewer Jobs than you expect.

| | `ScaledObject` (Deployment) | `ScaledJob` |
|---|---|---|
| Suits | many short messages | few long messages |
| Cost of starting a pod | paid once | paid for every item |
| Scale-down | pods may be killed mid-work | a Job runs to the end |
| Retries | your code and the broker | Job `backoffLimit` as well |

## Credentials: TriggerAuthentication

KEDA must log in to the source. Do not write passwords into the `ScaledObject`. A **TriggerAuthentication** says where to find them, and a trigger points to it with `authenticationRef`. A **ClusterTriggerAuthentication** is the same for the whole cluster; its Secrets are read from KEDA's namespace.

```mermaid
flowchart LR
  so["ScaledObject trigger"] -->|authenticationRef| ta["TriggerAuthentication"]
  ta -->|secretTargetRef| sec["Secret"]
  ta -->|podIdentity| iam["Cloud identity<br/>(no stored secret)"]
  so --> src["Event source"]
```

```yaml file=trigger-auth.yaml local
apiVersion: v1
kind: Secret
metadata:
  name: queue-auth
type: Opaque
stringData:
  password: change-me-in-the-lab
---
apiVersion: keda.sh/v1alpha1
kind: TriggerAuthentication
metadata:
  name: queue-auth
spec:
  secretTargetRef:
  - parameter: password      # the name the scaler expects
    name: queue-auth         # Secret
    key: password            # key inside the Secret
```

Other sources for the values are environment variables of the target container (`env`), HashiCorp Vault, cloud secret managers, and workload identity of Azure, AWS and Google.

**On AWS**, use an IAM role instead of access keys. Install KEDA with IRSA (IAM Roles for Service Accounts, see [[eks-identity]]) and refer to it:

```sh local
helm upgrade keda kedacore/keda -n keda --reuse-values \
  --set podIdentity.aws.irsa.enabled=true \
  --set podIdentity.aws.irsa.roleArn=arn:aws:iam::123456789012:role/keda-operator
```

```yaml
apiVersion: keda.sh/v1alpha1
kind: TriggerAuthentication
metadata:
  name: aws-keda
spec:
  podIdentity:
    provider: aws            # use KEDA's own role
```

With `identityOwner: workload`, KEDA instead uses the role of the workload's ServiceAccount, and `roleArn` names a specific role to assume. Give the role only the right to read the queue's attributes. The older `aws-eks` provider is deprecated.

> [!WARNING]
> Anyone who may create a `ScaledObject` or `TriggerAuthentication` can make the KEDA operator, which can read Secrets, connect to an address they choose. Limit who has that right with RBAC ([[rbac]]), consider the Helm option that restricts which Secrets the operator may read, and keep KEDA updated: 2.21.2 is a security release.

## The scalers you will use

A **scaler** is the part of KEDA that knows one kind of source. There are many dozens. Each takes `metadata` fields; all have a target and most an activation value. These are the common ones.

| Scaler `type` | Measures | Target field | Activation field |
|---|---|---|---|
| `redis` | length of a list | `listLength` (5) | `activationListLength` |
| `kafka` | consumer lag | `lagThreshold` (10) | `activationLagThreshold` |
| `rabbitmq` | queue length or message rate | `value` | `activationValue` |
| `aws-sqs-queue` | messages in an SQS queue | `queueLength` (5) | `activationQueueLength` |
| `prometheus` | result of a query | `threshold` | `activationThreshold` |
| `postgresql` | result of an SQL query | `targetQueryValue` | `activationTargetQueryValue` |
| `cron` | time of day | `desiredReplicas` | - |
| `cpu`, `memory` | pod resource use | `value` | - |

Each example below is a `triggers` entry.

### Kafka lag

**Kafka** stores messages in a **topic** split into **partitions**. A **consumer group** shares the partitions among its members, and the **lag** is how many messages the group has not processed yet. One partition is read by one consumer of the group, so **more replicas than partitions do nothing**, and KEDA caps the count at the number of partitions.

```yaml file=kafka.yaml local
- type: kafka
  metadata:
    bootstrapServers: kafka.shop.svc.cluster.local:9092
    consumerGroup: order-workers     # the same group your consumers use
    topic: orders
    lagThreshold: "50"
    activationLagThreshold: "5"
    offsetResetPolicy: latest
    excludePersistentLag: "true"     # ignore a partition stuck on one bad message
  authenticationRef:
    name: kafka-auth                 # sasl, username, password, tls, ca
```

With `latest` and a group that has never committed an offset, KEDA keeps one replica so that the consumer can commit. Scale-ups cause a **rebalance** (partitions are handed out again and consumption pauses), so use a slow scale-down.

### RabbitMQ

```yaml file=rabbitmq.yaml local
- type: rabbitmq
  metadata:
    protocol: http                   # counts unacknowledged messages too
    queueName: emails
    vhostName: /
    mode: QueueLength                # or MessageRate
    value: "20"
  authenticationRef:
    name: rabbitmq                   # host: http://user:password@rabbitmq:15672/
```

`QueueLength` keeps the backlog near the target. `MessageRate` follows the rate of incoming messages and needs the HTTP (management) API. With `amqp`, messages that consumers hold but have not acknowledged are not counted.

### AWS SQS

```yaml file=aws-sqs.yaml local
- type: aws-sqs-queue
  authenticationRef:
    name: aws-keda
  metadata:
    queueURL: https://sqs.eu-west-1.amazonaws.com/123456789012/orders
    awsRegion: eu-west-1
    queueLength: "10"
    scaleOnInFlight: "true"          # default: count messages being processed
```

By default the count includes messages in flight, so a busy worker is not scaled to zero.

### Prometheus

```yaml file=prometheus.yaml local
- type: prometheus
  metadata:
    serverAddress: http://prometheus.monitoring.svc.cluster.local:9090
    query: sum(rate(http_requests_total{app="api"}[2m]))
    threshold: "100"                 # requests per second for each replica
    activationThreshold: "1"
    ignoreNullValues: "false"        # an empty answer is an error, not zero
```

The query must return **one** number. By default an empty result counts as "nothing", which scales to the minimum when your monitoring breaks. Setting `ignoreNullValues: "false"` turns that into an error, so that fallback applies. Never scale on a metric that only exists while pods run if you want zero replicas: with no pods there are no requests counted, and nothing wakes. Measure at the load balancer or the proxy instead.

### Cron

```yaml file=cron.yaml local
- type: cron
  metadata:
    timezone: Europe/London
    start: 0 8 * * mon-fri
    end: 0 19 * * mon-fri
    desiredReplicas: "4"
```

Inside the window the trigger asks for at least that many. Outside, it says nothing. With `minReplicaCount: 0` this gives a test environment that sleeps at night. It is not a job scheduler: for "run this at 02:00" use a CronJob. Combine it with another trigger to warm up before the morning rush.

### PostgreSQL

```yaml file=postgresql.yaml local
- type: postgresql
  authenticationRef:
    name: pg-reporting               # parameter: connection
  metadata:
    query: "SELECT count(*) FROM outbox WHERE sent_at IS NULL"
    targetQueryValue: "100"
    activationTargetQueryValue: "0"
```

The query runs every polling interval, so it must be cheap: put an index on the condition. Use a login that can only read that table. Remember that every new replica opens database connections ([[performance-capacity]]).

### CPU and memory

```yaml file=cpu-memory.yaml local
- type: cpu
  metricType: Utilization
  metadata:
    value: "70"
```

These become ordinary resource metrics in the HPA, so you need metrics-server and requests on the pods. Alone they cannot go to zero, because with no pods there is nothing to measure. They are useful as a second trigger beside an event source. Memory is a poor signal, since many programs do not give memory back.

### HTTP traffic: the HTTP add-on

HTTP has no queue to read: a request arrives and someone must answer it. The **KEDA HTTP add-on** (a separate install, in beta) puts a proxy called the **interceptor** in front of your Service. It counts requests, and when the app is at zero, it **holds** the request while KEDA starts a pod.

```mermaid
sequenceDiagram
  participant U as Client
  participant I as Interceptor
  participant K as KEDA
  participant P as App pod
  U->>I: request (app has 0 pods)
  I->>K: one request is waiting
  K->>P: scale to 1
  Note over I: request held until a pod is Ready
  I->>P: forward
  P-->>U: response
```

```yaml file=http.yaml local
apiVersion: http.keda.sh/v1beta1
kind: InterceptorRoute
metadata:
  name: preview
spec:
  target: {service: preview, port: 80}
  rules:
  - hosts: [preview.example.com]
  scalingMetric:
    concurrency: {targetValue: 50}
---
apiVersion: keda.sh/v1alpha1
kind: ScaledObject
metadata:
  name: preview
spec:
  scaleTargetRef: {name: preview}
  minReplicaCount: 0
  maxReplicaCount: 10
  triggers:
  - type: external-push
    metadata:
      scalerAddress: keda-add-ons-http-external-scaler.keda:9090
      interceptorRoute: preview
```

Install it with `helm install http-add-on kedacore/keda-add-ons-http --namespace keda`. Create the `InterceptorRoute` before the `ScaledObject`. Traffic must go to the Service `keda-add-ons-http-interceptor-proxy` in the `keda` namespace (from your Ingress or Gateway), not straight to the app. The older `HTTPScaledObject` is deprecated.

The price is the **cold start**: the first request waits for scheduling, image pull, start-up and readiness, plus a node if none has room. That can be seconds or minutes. You may return a placeholder page or a fallback service meanwhile. The interceptor is now on the path of every request, so run several replicas and watch it.

## Choosing the numbers

The target is **work per replica** that still meets your deadline.

1. Measure how long one message takes, say 0.5 s, so one replica handles 2 per second.
2. Decide how long a backlog may take to clear, say 60 s.
3. One replica clears 120 messages in that time: `listLength: "120"`.

Then check the bounds. `maxReplicaCount` must respect what the next system can take: database connections, partner rate limits, partitions. A queue of a million messages must not create a thousand pods.

Set the **activation threshold** above 0 when a few stray messages are not worth starting a pod, but only if they may wait.

**Flapping** is the count jumping up and down. Causes and cures:

| Cause | Cure |
|---|---|
| bursty queue that empties between bursts | longer `cooldownPeriod` |
| metric noisy between 1 and N | scale-down `stabilizationWindowSeconds` |
| target so small that one message changes the count | raise the target |
| rate query over a very short window | a longer window such as `[5m]` |

Never let the target of scaling down to zero kill work: use a processing list or acknowledgements (the message returns if the worker dies), handle `SIGTERM` (see [[probes-and-lifecycle]]), set `terminationGracePeriodSeconds` longer than one job, or use a ScaledJob.

## KEDA on your machine

This runs the whole thing with the real KEDA on a **kind** cluster inside Docker Desktop. The files are in `lab/keda/` of the course repository.

```sh local
export KUBECONFIG="$HOME/.kube/keda-lab.conf"     # keep your other clusters out of reach
kind create cluster --name keda-lab \
  --image kindest/node:v1.36.4@sha256:099e049362a1526b2db71494e1947aae99bd16290d7c895f2b7ea312e3cbfaed

helm repo add kedacore https://kedacore.github.io/charts
helm repo update
helm install keda kedacore/keda --namespace keda --create-namespace \
  --version 2.21.2 -f values.yaml --wait
kubectl get pods -n keda
```

The node image is pinned to 1.36, the newest version KEDA 2.21 is tested with. Then the queue (with a password), the worker, and the `ScaledObject`:

```yaml file=scaledobject.yaml local
apiVersion: keda.sh/v1alpha1
kind: ScaledObject
metadata:
  name: worker
  namespace: keda-demo
spec:
  scaleTargetRef:
    name: worker
  pollingInterval: 5
  cooldownPeriod: 30
  minReplicaCount: 0
  maxReplicaCount: 8
  triggers:
  - type: redis
    metadata:
      address: queue.keda-demo.svc.cluster.local:6379
      listName: jobs
      listLength: "10"
    authenticationRef:
      name: queue-auth
```

```sh local
kubectl apply -f queue.yaml -f worker.yaml
kubectl apply -f scaledobject.yaml
kubectl -n keda-demo get scaledobject,hpa
./push.sh 100                      # put 100 jobs in the list
kubectl -n keda-demo get deploy worker -w     # Ctrl-C to leave
```

You should see the Deployment go from 0 to 1 within a few seconds, then up to 8, and back to 0 about 30 seconds after the list is empty.

### Observing it

```sh local
kubectl -n keda-demo get scaledobject
```

```text
NAME     SCALETARGETKIND      SCALETARGETNAME   MIN   MAX   READY   ACTIVE   FALLBACK   PAUSED
worker   apps/v1.Deployment   worker            0     8     True    True     False      False
```

`READY` says KEDA could build the scalers. `ACTIVE` says there is work now. The output of your version may have more columns.

```sh local
kubectl -n keda-demo describe scaledobject worker        # conditions and events
kubectl -n keda-demo get hpa keda-hpa-worker             # the generated HPA
kubectl -n keda-demo get events --sort-by=.lastTimestamp
kubectl get --raw "/apis/external.metrics.k8s.io/v1beta1/namespaces/keda-demo/s0-redis-jobs?labelSelector=scaledobject.keda.sh%2Fname%3Dworker"
kubectl -n keda logs deploy/keda-operator --tail=50
kind delete cluster --name keda-lab                       # when you finish
```

| Event | Meaning |
|---|---|
| `ScaledObjectReady` | the object is accepted and working |
| `KEDAScaleTargetActivated` / `Deactivated` | 0 to 1, and back to 0 |
| `KEDAScalerFailed` | the source cannot be reached or queried |
| `ScaledObjectFallbackActivated` | fallback is in use |
| `ScaledObjectCheckFailed` | something in the object is wrong |

With `prometheus.operator.enabled: true`, KEDA serves metrics about itself. Alert on `keda_scaler_detail_errors_total` and `keda_scaled_object_errors_total` rising, and graph `keda_scaler_metrics_value` beside the replica count.

## With the rest of the platform

### Karpenter

KEDA decides how many pods; [[karpenter]] finds them machines. Together they can take a quiet system down to very little and grow it again.

```mermaid
flowchart LR
  q["Queue grows"] --> keda["KEDA and HPA<br/>add worker pods"]
  keda --> pend["Pods Pending"]
  pend --> kp["Karpenter adds<br/>a Spot node"]
  kp --> drain["Queue drains,<br/>pods go to zero"]
  drain --> cons["Karpenter removes<br/>the empty node"]
```

Queue workers are good Spot candidates if a message returns to the queue when a worker disappears. Scale-from-zero now includes node start-up, so the first message can wait minutes. Give workers accurate requests, and limit the NodePool so that a flood of messages cannot buy unlimited machines.

### Argo CD and replica counts

With [[gitops]] and [[argo-cd]], Git holds the desired state. If your Deployment in Git says `replicas: 3`, Argo CD keeps putting 3 back while KEDA wants 0 or 12. **Leave `replicas` out** of the manifest. If you cannot (a chart you do not own), tell Argo CD to ignore the field:

```yaml
spec:
  ignoreDifferences:
  - group: apps
    kind: Deployment
    jsonPointers: [/spec/replicas]
  syncPolicy:
    syncOptions: [RespectIgnoreDifferences=true]
```

Put the `ScaledObject` itself in Git. Do not commit the generated `keda-hpa-*`.

### Argo Rollouts

A [[argo-rollouts]] `Rollout` has a `/scale` subresource, so KEDA can target it:

```yaml
scaleTargetRef:
  apiVersion: argoproj.io/v1alpha1
  kind: Rollout
  name: api
```

The HPA changes the total, and the Rollout splits it between stable and canary by its weights.

## Operating KEDA

**When the source is down.** The operator cannot read the queue. A running workload keeps its size, or goes to the fallback count. A workload at zero stays at zero: work waits. Alert on the errors.

**When KEDA is down.** Nothing wakes from zero. Existing HPAs cannot read external metrics and hold their size. So monitor KEDA like any critical controller, and do not use zero for a workload that must respond even when an add-on fails.

**One autoscaler per workload.** Two HPAs on one Deployment fight, and the webhook rejects a second `ScaledObject` or a `ScaledObject` beside a hand-made HPA. To move an existing HPA under KEDA, add the annotation `scaledobject.keda.sh/transfer-hpa-ownership: "true"` and give its name under `advanced.horizontalPodAutoscalerConfig.name`.

**Names.** A `ScaledObject` name may be at most 54 characters, so that `keda-hpa-` plus the name fits.

**Upgrades.** Read the migration notes for each minor version: scalers gain and lose fields. Check the supported Kubernetes versions before you upgrade the cluster. Helm manages KEDA's CRDs. Deleting a CRD deletes all its objects, so never uninstall casually. If you remove KEDA while `ScaledObject`s exist, their finalizers can leave them stuck in deletion; delete them first.

**Deleting a ScaledObject** leaves the workload at its current count, which may be 0. Set `advanced.restoreToOriginalReplicaCount: true` if it should return to what it was.

### KEDA or Knative

**Knative** is another project that can scale to zero.

| | KEDA | Knative Serving |
|---|---|---|
| What you give it | your existing Deployment or Job | a Knative `Service`, its own model |
| Signal | many event sources | HTTP requests and concurrency |
| Extras | jobs, schedules | revisions, traffic splitting, request routing |
| Cost to adopt | low | a platform with its own networking layer |

Use KEDA to scale queue consumers and existing apps. Consider Knative when you want a serverless style platform for HTTP services.

## What goes wrong

| Symptom | Cause | How to confirm | Fix |
|---|---|---|---|
| Never leaves zero | wrong list, topic, group or database index; value not above activation | read the source yourself, `ACTIVE` column | correct the name or threshold |
| `READY False` | cannot connect or authenticate; address without namespace | `describe scaledobject`, `KEDAScalerFailed`, operator log | full DNS name, Secret key, NetworkPolicy |
| HPA shows `<unknown>` | metrics server down, or another adapter owns the API | `kubectl get apiservice v1beta1.external.metrics.k8s.io` | restore it, remove the clash |
| Apply is rejected | a second autoscaler on the same workload, or CPU trigger without requests | the webhook's message | remove one, add requests |
| Scales to zero while working | the source counts only waiting items | compare the count with work in progress | count in-flight, longer cooldown, ScaledJob |
| Stops at a number below max | Kafka partitions, or the HPA behaviour | `describe hpa` | add partitions, change the policy |
| Jumps up and down | short cooldown or window, small target | events over time | see "Choosing the numbers" |
| Argo CD shows drift forever | `replicas` in Git | the diff in Argo CD | remove it or ignore it |
| First request times out | cold start longer than the client waits | time from request to Ready | smaller image, keep 1 replica |
| Too many Jobs | the count includes running work | number of Jobs against queue | read `scalingStrategy` |
| Scaled down when monitoring broke | empty Prometheus result counted as 0 | scaler value metric | `ignoreNullValues: "false"` and fallback |

## Review

```task id=kd-review-maintenance
title: Take a node out of service safely
skill: cluster-ops
kind: review
text: |
  The node `tab-2` needs a kernel update. First create a Deployment `portal` (image `bootcamp/app:v1`, 3 replicas) and a PodDisruptionBudget `portal` that keeps at least 2 of its pods available. Then take `tab-2` out of service without breaking the budget: no `portal` pod may remain on it, it must not accept new pods, and all 3 replicas must be ready.
test: |
  [ "$(kubectl get pdb portal -o jsonpath='{.spec.minAvailable}')" = "2" ] && [ "$(kubectl get node tab-2 -o jsonpath='{.spec.unschedulable}')" = "true" ] && [ "$(kubectl get pods -l app=portal -o jsonpath='{range .items[*]}{.spec.nodeName}{"\n"}{end}' | grep -c tab-2)" = "0" ] && [ "$(kubectl get deploy portal -o jsonpath='{.status.readyReplicas}')" = "3" ]
hint: |
  Cordon and drain are one command. Delete or scale down other pods first if `tab-1` has no room.
solution: |
  kubectl delete deploy mailer
  kubectl create deployment portal --image=bootcamp/app:v1 --replicas=3
  kubectl set resources deploy/portal --limits=memory=48Mi
  kubectl rollout status deploy/portal --timeout=90s
  kubectl create poddisruptionbudget portal --selector=app=portal --min-available=2
  kubectl drain tab-2 --ignore-daemonsets --delete-emptydir-data --timeout=90s
  kubectl rollout status deploy/portal --timeout=90s
```

## What to remember

- KEDA serves event numbers to an HPA that it creates and owns; it moves between 0 and 1 itself.
- Activation decides whether anything runs; the target decides how many.
- `pollingInterval` sets how fast you wake, `cooldownPeriod` how soon you sleep. HPA behaviour governs only 1 to N.
- A wrong queue name reads as "empty". Test by putting work in.
- Count work in progress, or use a ScaledJob, so scale-down does not kill it.
- Keep credentials in a `TriggerAuthentication`, prefer cloud identity, and restrict who may create these objects.
- Leave `replicas` out of Git, and use one autoscaler per workload.
- Zero saves money and costs a cold start, plus a dependency on KEDA to wake up.

## Go deeper

- [KEDA concepts](https://keda.sh/docs/2.21/concepts/): the project's explanation of scaling, activation, authentication and Jobs.
- [ScaledObject specification](https://keda.sh/docs/2.21/reference/scaledobject-spec/): every field with its default. Keep it open while you write one.
- [Scalers](https://keda.sh/docs/2.21/scalers/): the full catalogue, one page per source with its parameters.
- [KEDA HTTP add-on](https://keda.sh/http-add-on/latest/): install, architecture, routing and cold start behaviour.
- [HorizontalPodAutoscaler](https://kubernetes.io/docs/concepts/workloads/autoscaling/horizontal-pod-autoscale/): the Kubernetes reference for the part KEDA builds on, including scale to zero.
- [KEDA samples](https://github.com/kedacore/samples): the project's collection of runnable examples.
- [EKS Workshop: KEDA](https://www.eksworkshop.com/docs/fundamentals/workloads/keda/): AWS's hands-on lab. It needs an AWS account and costs money.
- [Knative autoscaling](https://knative.dev/docs/serving/autoscaling/): the other way to scale to zero, to compare the design.
