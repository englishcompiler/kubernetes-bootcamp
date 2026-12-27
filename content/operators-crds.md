---
summary: Add your own object types to Kubernetes, validate them, and understand the controllers that act on them.
time: 75 min
skills: operators
---

Kubernetes knows about Pods and Services. It does not know what a "database backup" or a "certificate" is. You can teach it: define a new kind of object, and run a program that does the work when such an object appears. This is how much of the software installed on real clusters works.

After this chapter you can write a CustomResourceDefinition with validation, read its errors, explain the operator pattern and finalizers, and say when writing an operator is a bad idea.

## The model

A **CustomResourceDefinition** (CRD) adds a new kind to the API. An object of that kind is a **custom resource**. The API server stores and validates it like any other object. On its own, nothing happens. A **controller** watches those objects and makes the world match them. CRD plus controller is called an **operator**.

```mermaid
flowchart LR
  you["You: kubectl apply"] --> api["API server"]
  crd["CRD<br/>defines the kind"] -.-> api
  api --> etcd[("etcd")]
  ctl["Your controller"] -->|"watch"| api
  ctl -->|"create Jobs, call services"| world["Real work"]
  ctl -->|"write status"| api
```

Why do it this way, instead of a script or your own web service? You get storage, authentication, [[rbac|RBAC]], validation, `kubectl`, watching and GitOps for free. Users describe **what** they want in YAML, and the controller knows **how**.

## Define a new kind

```setup
title: Start with a clean cluster
text: This deletes everything in the browser cluster, so the commands below behave as shown.
reset: true
```

This CRD adds the kind `Backup` in the group `bootcamp.dev`.

```yaml file=backup-crd.yaml
apiVersion: apiextensions.k8s.io/v1
kind: CustomResourceDefinition
metadata:
  name: backups.bootcamp.dev          # must be <plural>.<group>
spec:
  group: bootcamp.dev
  scope: Namespaced
  names:
    plural: backups
    singular: backup
    kind: Backup
    shortNames: [bk]
  versions:
  - name: v1
    served: true                      # the API answers for this version
    storage: true                     # objects are saved in this version
    additionalPrinterColumns:
    - {name: Database, type: string, jsonPath: .spec.database}
    - {name: Schedule, type: string, jsonPath: .spec.schedule}
    - {name: Phase, type: string, jsonPath: .status.phase}
    schema:
      openAPIV3Schema:
        type: object
        required: [spec]
        properties:
          spec:
            type: object
            required: [database, schedule]
            properties:
              database:
                type: string
                minLength: 1
              schedule:
                type: string
                description: Five cron fields, such as "0 2 * * *".
                pattern: '^[^ ]+( [^ ]+){4}$'
              retentionDays:
                type: integer
                minimum: 1
                maximum: 365
                default: 7
              target:
                type: string
                enum: [local, object-store]
                default: local
            x-kubernetes-validations:
            - rule: "self.target != 'object-store' || self.retentionDays >= 30"
              message: object-store backups must be kept for at least 30 days
          status:
            type: object
            properties:
              phase: {type: string}
              lastBackup: {type: string}
```

| Part | Meaning |
|---|---|
| `group`, `names`, `versions` | together they form `apiVersion: bootcamp.dev/v1`, `kind: Backup` |
| `scope` | `Namespaced`, or `Cluster` for objects that belong to no namespace |
| `schema` | which fields exist, their types and limits. Required in `apiextensions.k8s.io/v1` |
| `default` | filled in by the API server when you leave the field out |
| `x-kubernetes-validations` | a rule in the CEL language, for conditions across several fields |
| `additionalPrinterColumns` | what `kubectl get` shows |

```sh run
kubectl apply -f backup-crd.yaml
kubectl wait --for=condition=Established crd/backups.bootcamp.dev --timeout=30s
kubectl api-resources --api-group=bootcamp.dev
```

```output
NAME      SHORTNAMES   APIVERSION        NAMESPACED   KIND
backups   bk           bootcamp.dev/v1   true         Backup
```

The API server now has a new endpoint. `kubectl explain` reads it from your schema. The published description can lag a few seconds behind, hence the wait:

```sh run
sleep 10
kubectl explain backup.spec
```

## Create objects

```yaml file=backup-ok.yaml
apiVersion: bootcamp.dev/v1
kind: Backup
metadata:
  name: orders
spec:
  database: orders
  schedule: "0 2 * * *"
```

```predict
The file leaves out `retentionDays` and `target`. What will the stored object contain? And will a backup run at 2 o'clock?
---
It contains `retentionDays: 7` and `target: local`, filled in from the schema. No backup runs: the object is only data, because no controller watches Backups.
```

```sh run
kubectl apply -f backup-ok.yaml
kubectl get backups
kubectl get bk orders -o jsonpath='{.spec}'; echo
kubectl get events
```

```output
NAME     DATABASE   SCHEDULE    PHASE
orders   orders     0 2 * * *
```

No events about the Backup, no Jobs, an empty Phase column. You created a record that nobody has read. The **Visualize** tab shows the same: the object is stored, and no component reacts.

## Break it: invalid objects

The schema is your first line of defence. Errors reach the person at `kubectl apply`, not an hour later in a controller's log.

```yaml file=backup-bad.yaml
apiVersion: bootcamp.dev/v1
kind: Backup
metadata:
  name: bad
spec:
  database: orders
  schedule: nightly
  retentionDays: 1000
  target: tape
```

```yaml file=backup-typo.yaml
apiVersion: bootcamp.dev/v1
kind: Backup
metadata:
  name: typo
spec:
  database: orders
  schedule: "0 2 * * *"
  retention: 3
```

```predict
`backup-typo.yaml` has a misspelled field, `retention`. Is it silently ignored, so that you believe you keep 3 days and really keep 7?
---
No. `kubectl` asks for strict field checking, so the request is refused as an unknown field. (A client that does not ask would have the field dropped with at most a warning.)
```

```sh run fails
kubectl apply -f backup-bad.yaml
kubectl apply -f backup-typo.yaml
```

```output
The Backup "bad" is invalid: 
* spec.retentionDays: Invalid value: 1000: spec.retentionDays in body should be less than or equal to 365
* spec.schedule: Invalid value: "nightly": spec.schedule in body should match '^[^ ]+( [^ ]+){4}$'
* spec.target: Unsupported value: "tape": supported values: "local", "object-store"
* <nil>: Invalid value: null: some validation rules were not checked because the object was invalid; correct the existing errors to complete validation
Error from server (BadRequest): error when creating "backup-typo.yaml": Backup in version "v1" cannot be handled as a Backup: strict decoding error: unknown field "spec.retention"
```

Now the cross-field rule:

```yaml file=backup-short.yaml
apiVersion: bootcamp.dev/v1
kind: Backup
metadata:
  name: short
spec:
  database: orders
  schedule: "0 2 * * *"
  target: object-store
```

```sh run fails
kubectl apply -f backup-short.yaml
```

The default `retentionDays: 7` is applied first, then the rule rejects it.

```task id=crd-create
title: Create a valid Backup
text: |
  Create a Backup named `nightly-payments` in `default`, for the database `payments`, at 01:00 every day, sent to the object store.
test: |
  [ "$(kubectl get backup nightly-payments -o jsonpath='{.spec.database}')" = "payments" ] &&
  [ "$(kubectl get backup nightly-payments -o jsonpath='{.spec.target}')" = "object-store" ] &&
  [ "$(kubectl get backup nightly-payments -o jsonpath='{.spec.schedule}')" = "0 1 * * *" ]
hint: |
  Copy `backup-ok.yaml` with `vi`. Remember the rule about object-store backups.
solution: |
  printf '%s\n' 'apiVersion: bootcamp.dev/v1' 'kind: Backup' 'metadata:' '  name: nightly-payments' 'spec:' '  database: payments' '  schedule: "0 1 * * *"' '  target: object-store' '  retentionDays: 30' > payments.yaml
  kubectl apply -f payments.yaml
```

## Status and subresources

By convention `spec` is what the user wants, and `status` is what the controller observed. A **subresource** is a separate door on an object. With the **status subresource** turned on:

- writes to the object **ignore** `status`
- writes to `/status` **ignore** everything else
- `metadata.generation` increases only when the spec changes

So RBAC can let users edit `backups` while only the controller may edit `backups/status`. Turn it on:

```sh run
kubectl patch crd backups.bootcamp.dev --type=json -p '[{"op":"add","path":"/spec/versions/0/subresources","value":{"status":{}}}]'
sleep 3
```

```predict
You patch `status.phase` with a normal patch, then with `--subresource=status`. Which one changes the object?
---
Only the second. The normal patch reports "no change" because its status part is thrown away.
```

```sh run
kubectl patch backup orders --type=merge -p '{"status":{"phase":"Done by hand"}}'
kubectl patch backup orders --type=merge --subresource=status -p '{"status":{"phase":"Pending"}}'
kubectl get bk
```

The other subresource is **scale**. It tells Kubernetes which fields hold the replica count, so that `kubectl scale` and the HorizontalPodAutoscaler work on your kind:

```yaml file=scale-subresource.yaml local
subresources:
  status: {}
  scale:
    specReplicasPath: .spec.replicas
    statusReplicasPath: .status.replicas
    labelSelectorPath: .status.selector
```

```task id=crd-status
title: Play the controller
text: |
  Pretend you are the controller and report that the backup `orders` finished: set its status phase to `Completed`.
test: |
  [ "$(kubectl get backup orders -o jsonpath='{.status.phase}')" = "Completed" ]
hint: |
  Status is written through its subresource.
solution: |
  kubectl patch backup orders --type=merge --subresource=status -p '{"status":{"phase":"Completed"}}'
```

## The reconcile loop

A controller repeats one question for each object: **does reality match the spec?** If not, it makes one step towards it. This is called **reconciling**.

```mermaid
stateDiagram-v2
  [*] --> read: object changed or timer
  read --> cleanup: being deleted
  read --> compare: exists
  compare --> act: something missing
  compare --> report: matches
  act --> report
  cleanup --> [*]: remove finalizer
  report --> [*]: wait for the next event
```

In pseudocode:

```
reconcile(name):
    backup = get Backup name          # gone? nothing to do
    if backup is being deleted:
        remove outside things, then remove our finalizer
        return
    want = a CronJob built from backup.spec
    have = get CronJob name
    if have is missing:  create want (owned by backup)
    else if differs:     update have
    update backup.status from the CronJob's last run
```

Good controllers follow these rules:

- **Level based, not edge based.** Do not react to "a create happened". Look at the current state and fix it. Events can be missed or repeated.
- **Idempotent.** Running it twice changes nothing the second time.
- **Set owner references** on what you create, so deleting the Backup deletes the CronJob.
- **Return errors** and let the library retry with growing delays. Never sleep and loop inside.
- **Report in status**, with conditions a person can read.

Here is the same loop in Go with [controller-runtime](https://pkg.go.dev/sigs.k8s.io/controller-runtime), the library behind the usual tools (Kubebuilder and Operator SDK generate the project around it). It assumes a generated `Backup` type in `api/v1`.

```go file=backup_controller.go local
package controller

import (
	"context"

	batchv1 "k8s.io/api/batch/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/controller/controllerutil"

	backupv1 "example.com/backup-operator/api/v1"
)

type BackupReconciler struct {
	client.Client
	Scheme *runtime.Scheme
}

func (r *BackupReconciler) Reconcile(ctx context.Context, req ctrl.Request) (ctrl.Result, error) {
	var backup backupv1.Backup
	if err := r.Get(ctx, req.NamespacedName, &backup); err != nil {
		return ctrl.Result{}, client.IgnoreNotFound(err) // deleted: done
	}

	cron := &batchv1.CronJob{
		ObjectMeta: metav1.ObjectMeta{Name: backup.Name, Namespace: backup.Namespace},
	}
	// create it if missing, update it if different
	_, err := controllerutil.CreateOrUpdate(ctx, r.Client, cron, func() error {
		cron.Spec.Schedule = backup.Spec.Schedule
		cron.Spec.ConcurrencyPolicy = batchv1.ForbidConcurrent
		pod := &cron.Spec.JobTemplate.Spec.Template.Spec
		pod.RestartPolicy = corev1.RestartPolicyNever
		if len(pod.Containers) == 0 {
			pod.Containers = []corev1.Container{{Name: "backup"}}
		}
		pod.Containers[0].Image = "registry.example.com/shop/backup:1.0"
		pod.Containers[0].Args = []string{"--database", backup.Spec.Database}
		return controllerutil.SetControllerReference(&backup, cron, r.Scheme)
	})
	if err != nil {
		return ctrl.Result{}, err // retried with backoff
	}

	phase := "Scheduled"
	if cron.Status.LastSuccessfulTime != nil {
		phase = "Completed"
		backup.Status.LastBackup = cron.Status.LastSuccessfulTime.UTC().Format("2006-01-02T15:04:05Z")
	}
	backup.Status.Phase = phase
	return ctrl.Result{}, r.Status().Update(ctx, &backup)
}

func (r *BackupReconciler) SetupWithManager(mgr ctrl.Manager) error {
	return ctrl.NewControllerManagedBy(mgr).
		For(&backupv1.Backup{}).   // reconcile when a Backup changes
		Owns(&batchv1.CronJob{}). // and when a CronJob it owns changes
		Complete(r)
}
```

The controller runs as an ordinary Deployment with a ServiceAccount, and RBAC that allows exactly these objects. With several replicas, **leader election** makes only one act at a time.

## Finalizers, and why deletion hangs

Deleting a Backup in the cluster does not delete the files in an object store. A **finalizer** is a name in `metadata.finalizers` that means "do not remove me yet". Deleting such an object only sets `deletionTimestamp`. The controller cleans up and then removes its finalizer, and only then does the object disappear.

```mermaid
sequenceDiagram
  participant U as You
  participant A as API server
  participant C as Controller
  U->>A: delete backup
  A->>A: set deletionTimestamp, keep object
  A-->>C: object changed
  C->>C: delete files outside the cluster
  C->>A: remove finalizer
  A->>A: delete the object
```

If the controller is not running, nobody removes the finalizer, and the object stays `Terminating` for ever. So does the namespace around it, and so does the CRD. This creates exactly that state:

```yaml file=held.yaml
apiVersion: bootcamp.dev/v1
kind: Backup
metadata:
  name: held
  namespace: stuck
  finalizers: [bootcamp.dev/cleanup]
spec:
  database: orders
  schedule: "0 2 * * *"
```

```sh run
kubectl create namespace stuck
kubectl apply -f held.yaml
kubectl delete namespace stuck --wait=false
sleep 5
kubectl get namespace stuck -o jsonpath='{.status.phase} {.status.conditions[?(@.type=="NamespaceFinalizersRemaining")].message}'; echo
```

```output
Terminating Some content in the namespace has finalizers remaining: bootcamp.dev/cleanup in 1 resource instances
```

The message names the finalizer, which tells you **which controller** should be doing the work. The right repair is to get that controller running again. Removing the finalizer by hand is the last resort: the cleanup never happens, and you may leave disks or files behind.

```task id=crd-unstick
title: Free the stuck namespace
text: |
  No controller will ever handle `bootcamp.dev/cleanup` here. Make the namespace `stuck` finish deleting.
test: |
  ! kubectl get namespace stuck
hint: |
  Find the object that carries the finalizer (`kubectl -n stuck get backups`) and clear its `metadata.finalizers`.
solution: |
  kubectl -n stuck patch backup held --type=merge -p '{"metadata":{"finalizers":null}}'
```

> [!TRAP]
> Uninstalling an operator before deleting its custom resources leaves their finalizers with no owner. Delete the resources first, wait until they are gone, then remove the operator, then the CRDs. **Deleting a CRD deletes every object of that kind**, which for a database operator can mean the databases.

## Versions, conversion and admission webhooks

Your API will change. A CRD can list several versions. Exactly one is the **storage** version, and others can be **served** next to it.

```yaml file=two-versions.yaml local
spec:
  conversion:
    strategy: Webhook            # "None" only changes apiVersion, fields must be identical
    webhook:
      conversionReviewVersions: ["v1"]
      clientConfig:
        service: {name: backup-webhook, namespace: backup-system, path: /convert}
        caBundle: <base64 CA certificate>
  versions:
    - name: v1
      served: true
      storage: false
      deprecated: true
      schema: {openAPIV3Schema: {type: object, x-kubernetes-preserve-unknown-fields: true}}
    - name: v2
      served: true
      storage: true
      schema: {openAPIV3Schema: {type: object, x-kubernetes-preserve-unknown-fields: true}}
```

(Real versions have full schemas.) A **conversion webhook** translates between versions, for example when `schedule` becomes an object. Old objects stay in the old form in etcd until something writes them again, so migrate them before you stop serving a version.

An **admission webhook** is your own check inside the API server's request path: a **mutating** one may change the object (add defaults, inject a sidecar), a **validating** one may refuse it, using information a schema cannot see. Try the schema and CEL first. A webhook that is down can block every write it covers, and it needs a certificate that will expire ([[tls-certificates]]).

## Operators you will meet

> [!NOTE]
> The part "Platform tools" is built on operators like these. [[platform-map]] shows which tool fills which gap and in what order to add them.

| Operator | Custom resources | What the controller does |
|---|---|---|
| [cert-manager](https://cert-manager.io/) | `Certificate`, `Issuer` | obtains certificates, stores them in Secrets, renews them |
| [Prometheus Operator](https://prometheus-operator.dev/) | `ServiceMonitor`, `PrometheusRule` | writes Prometheus configuration and runs the servers ([[observability]]) |
| [CloudNativePG](https://cloudnative-pg.io/) | `Cluster`, `Backup` | runs PostgreSQL with replicas, failover and backups |
| [Strimzi](https://strimzi.io/) | `Kafka`, `KafkaTopic` | runs Kafka brokers and manages topics |

The **Operator Lifecycle Manager** (OLM) installs and upgrades operators from a catalogue, and tracks which versions and permissions they need. It is built into OpenShift. Elsewhere most operators are installed with [[helm]] or plain manifests through [[gitops]]. Helm does not upgrade CRDs in its `crds/` folder, so check each operator's upgrade notes.

Before installing one, ask: which cluster-wide permissions does it want, is it maintained, how is it upgraded, and what happens to my data if it is down or removed?

## Should you write one?

```mermaid
flowchart TD
  a{"Can a chart, a Job or a<br/>CronJob do it?"} -->|yes| no1["do that"]
  a -->|no| b{"Does it need continuous<br/>watching and repair?"}
  b -->|no| no2["a pipeline step"]
  b -->|yes| c{"Does a maintained<br/>operator exist?"}
  c -->|yes| use["use it"]
  c -->|no| d{"Can your team own it<br/>for years?"}
  d -->|no| no3["use a managed service<br/>or simplify"]
  d -->|yes| write["write one"]
```

An operator is production software with broad permissions. It needs tests, upgrades, monitoring and someone on call. It pays off when operating something takes repeated expert steps, such as database failover, and you do them often.

## Review

```task id=crd-review-canary
title: A canary by pod ratio
skill: releases
kind: review
text: |
  In `default`, serve `pay` so that about one request in four reaches the new version: a Deployment with `bootcamp/app:v1`, another with `bootcamp/app:v2`, and one Service named `pay` on port 80 that reaches both. All four pods must carry the label `service=pay` and be ready.
test: |
  list=$(kubectl get pods -l service=pay -o jsonpath='{range .items[*]}{.spec.containers[0].image} {.status.containerStatuses[0].ready}{"\n"}{end}') &&
  [ "$(echo "$list" | grep -c 'app:v1 true')" = "3" ] &&
  [ "$(echo "$list" | grep -c 'app:v2 true')" = "1" ] &&
  [ "$(kubectl get svc pay -o jsonpath='{.spec.selector.service}')" = "pay" ]
hint: |
  The share of traffic follows the number of pods. Give both pod templates the same extra label and select it in the Service.
solution: |
  kubectl create deployment pay --image=bootcamp/app:v1 --replicas=3
  kubectl create deployment pay-canary --image=bootcamp/app:v2
  kubectl patch deployment pay -p '{"spec":{"template":{"metadata":{"labels":{"service":"pay"}}}}}'
  kubectl patch deployment pay-canary -p '{"spec":{"template":{"metadata":{"labels":{"service":"pay"}}}}}'
  kubectl expose deployment pay --name=pay --selector=service=pay --port=80 --target-port=8080
  kubectl rollout status deployment/pay --timeout=90s
  kubectl rollout status deployment/pay-canary --timeout=90s
```

## What to remember

- A CRD adds a kind to the API. It stores and validates. It does nothing by itself.
- An operator is a CRD plus a controller that reconciles: compare wanted with real, act, report in status.
- Put limits, defaults and cross-field rules in the schema, so errors appear at apply time.
- The status subresource separates what users write from what the controller writes.
- A finalizer keeps an object until cleanup is done. A missing controller means stuck `Terminating`.
- Deleting a CRD deletes all its objects. Write an operator only when nothing simpler will do.

## Go deeper

- [Operator pattern](https://kubernetes.io/docs/concepts/extend-kubernetes/operator/): the Kubernetes documentation. The idea in one page, with a list of frameworks.
- [Extend the API with CustomResourceDefinitions](https://kubernetes.io/docs/tasks/extend-kubernetes/custom-resources/custom-resource-definitions/): the Kubernetes documentation. Every feature of a CRD: validation rules, defaulting, subresources and versions.
- [The Kubebuilder Book: building CronJob](https://book.kubebuilder.io/cronjob-tutorial/cronjob-tutorial): a free tutorial that writes a real controller in Go, step by step.
- [The Kubebuilder Book: good practices](https://book.kubebuilder.io/reference/good-practices): why reconciliation must be idempotent, how to report status conditions and how to split controllers.
- [Operator SDK overview](https://sdk.operatorframework.io/docs/overview/): the other common toolkit, including operators built from Helm charts or Ansible, and the capability levels.
- [CNCF Operator White Paper](https://github.com/cncf/tag-app-delivery/blob/main/operator-wg/whitepaper/Operator-WhitePaper_v1-0.md): a vendor-neutral paper from the CNCF on operator design, capabilities and security.
- [sample-controller](https://github.com/kubernetes/sample-controller): the Kubernetes project's small controller written without a framework, to see what Kubebuilder hides.
