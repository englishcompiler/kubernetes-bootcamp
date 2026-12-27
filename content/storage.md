---
summary: Keep data when pods die, using volumes, claims and StatefulSets, and find out why a claim stays Pending.
time: 70 min
skills: storage
---

A container's files disappear with the container. That is fine for a web server and a disaster for a database. This chapter shows how to give a pod storage that outlives it, and how to run software that needs a stable name and its own disk.

## Why files get lost

A container starts from its image, which is read only. Everything the program writes goes into a thin layer on top that belongs to **that container**. When the container is restarted or replaced, the layer is thrown away and a new one starts from the image.

A **volume** is a folder with its own lifetime, mounted into containers. Different kinds of volume live for different lengths of time.

```mermaid
flowchart TD
  c["Container filesystem<br/>lost on every restart"] --> e["emptyDir<br/>lives as long as the pod"]
  e --> p["PersistentVolume<br/>lives beyond the pod"]
```

| Volume type | Lifetime | Use it for |
|---|---|---|
| `emptyDir` | the pod | scratch space, sharing files between containers |
| `configMap`, `secret`, `downwardAPI` | the pod, filled from the API | settings ([[config]]) |
| `persistentVolumeClaim` | independent of pods | data you must keep |
| `hostPath` | the node's own disk | almost never for applications |

> [!WARNING]
> `hostPath` mounts a folder of the node into the pod. The data stays on one node, so a pod that moves finds an empty folder. Worse, a pod that can mount `/` from the node can take over the node. Pod security rules usually forbid it ([[pod-security]]). Node agents are the main honest use.

## emptyDir: shared and temporary

```setup
title: Start with a clean cluster
text: This deletes everything in the browser cluster, so the commands below behave as shown.
reset: true
```

One container writes, the other reads the same folder, mounted under a different path.

```yaml file=shared.yaml apply
apiVersion: v1
kind: Pod
metadata:
  name: shared
spec:
  volumes:
  - name: scratch
    emptyDir: {}
  containers:
  - name: producer
    image: busybox:1.37
    command: ["sh", "-c", "i=0; while true; do i=$((i+1)); echo line $i >> /out/log.txt; sleep 2; done"]
    volumeMounts: [{name: scratch, mountPath: /out}]
    resources: {limits: {memory: 48Mi}}
  - name: consumer
    image: busybox:1.37
    command: ["sleep", "3600"]
    volumeMounts: [{name: scratch, mountPath: /in, readOnly: true}]
    resources: {limits: {memory: 48Mi}}
```

```sh run
kubectl wait --for=condition=Ready pod/shared --timeout=90s
sleep 5
kubectl exec shared -c consumer -- tail -n 3 /in/log.txt
```

```sh run fails
kubectl exec shared -c consumer -- touch /in/x
```

```output
line 1
line 2
line 3
touch: /in/x: Read-only file system
```

An `emptyDir` survives a container restart but not the pod. By default it uses the node's disk. With `medium: Memory` it lives in RAM, and then it counts against the container's memory limit.

Now watch plain container files vanish.

```predict
You write `/data.txt` inside a pod, delete the pod and create one with the same name. Is the file there?
---
No. A new pod is a new container from the image, with a new writable layer.
```

```sh run
kubectl delete pod shared
kubectl run plain --image=busybox:1.37 -- sleep 3600
kubectl wait --for=condition=Ready pod/plain --timeout=60s
kubectl exec plain -- sh -c 'echo precious > /data.txt; cat /data.txt'
kubectl delete pod plain
kubectl run plain --image=busybox:1.37 -- sleep 3600
kubectl wait --for=condition=Ready pod/plain --timeout=60s
```

```sh run fails
kubectl exec plain -- cat /data.txt
```

```sh run
kubectl delete pod plain
```

## Persistent volumes: claims and classes

Storage in Kubernetes is split in three, so that people who write applications do not need to know which disks the cluster has.

- A **PersistentVolume** (PV) is one real piece of storage: a cloud disk, a network share, a folder. It is cluster-wide.
- A **PersistentVolumeClaim** (PVC) is a request by a namespace: "I want 100 MiB that one node can read and write". Pods refer to the claim, never to the disk.
- A **StorageClass** describes a kind of storage and the **provisioner**, the program that creates a PV when a claim asks for one. This is **dynamic provisioning**.

Follow the path from a claim to a disk.

```mermaid
flowchart LR
  pod["Pod"] -->|uses| pvc["PVC: notes<br/>100Mi, RWO"]
  pvc -->|names| sc["StorageClass<br/>standard"]
  sc -->|provisioner creates| pv["PV<br/>the real disk"]
  pvc ---|"Bound"| pv
```

```sh run
kubectl get storageclass
```

```output
NAME                 PROVISIONER           RECLAIMPOLICY   VOLUMEBINDINGMODE      ALLOWVOLUMEEXPANSION   AGE
standard (default)   tabernetes.dev/opfs   Delete          WaitForFirstConsumer   false                  1s
```

A claim that names no class gets the default one.

| Setting | Meaning |
|---|---|
| `accessModes` | `ReadWriteOnce` (RWO): read and write from **one node**. `ReadOnlyMany`, `ReadWriteMany`: many nodes, only some storage can do it. `ReadWriteOncePod`: one pod only |
| `reclaimPolicy` | what happens to the PV when the claim is deleted. `Delete` removes the disk. `Retain` keeps it for you to handle |
| `volumeBindingMode` | `Immediate` creates the disk at once. `WaitForFirstConsumer` waits until a pod uses the claim |
| `allowVolumeExpansion` | whether you may make a claim bigger later |

> [!WHY]
> A cloud disk lives in one zone of a data centre and can only attach to nodes in that zone. If it were created before the pod was placed, it might land in a zone where the pod cannot run. So `WaitForFirstConsumer` lets the scheduler choose the node first.

### Claim, write, delete, read

```yaml file=pvc.yaml apply
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: notes
spec:
  accessModes: [ReadWriteOnce]
  resources:
    requests:
      storage: 100Mi
```

```predict
You created the claim but no pod uses it yet. What is its status?
---
`Pending`, and that is correct. The class waits for the first consumer before it creates a volume.
```

```sh run
kubectl get pvc,pv
kubectl describe pvc notes
```

```output
persistentvolumeclaim/notes   Pending
...
  Normal  WaitForFirstConsumer  waiting for first consumer to be created before binding
```

Now a pod that uses the claim. Because it is in its own file, you can create it again and again.

```yaml file=writer.yaml apply
apiVersion: v1
kind: Pod
metadata:
  name: writer
spec:
  volumes:
  - name: data
    persistentVolumeClaim:
      claimName: notes
  containers:
  - name: c
    image: busybox:1.37
    command: ["sleep", "3600"]
    volumeMounts: [{name: data, mountPath: /data}]
    resources: {limits: {memory: 48Mi}}
```

```sh run
kubectl wait --for=condition=Ready pod/writer --timeout=90s
kubectl get pvc,pv
kubectl exec writer -- sh -c 'echo kept on the volume > /data/note.txt'
kubectl delete pod writer
kubectl apply -f writer.yaml
kubectl wait --for=condition=Ready pod/writer --timeout=90s
kubectl exec writer -- cat /data/note.txt
```

```output
persistentvolumeclaim/notes   Bound    pvc-92d55214-...   100Mi   RWO   standard
persistentvolume/pvc-92d55214-...   100Mi   RWO   Delete   Bound   default/notes
...
kept on the volume
```

The claim bound to a new volume, the pod died, and the data is still there. Open **Visualize** to see the claim and the volume in the storage section.

Making a claim bigger works only if the class allows it. This one does not:

```sh run fails
kubectl patch pvc notes -p '{"spec":{"resources":{"requests":{"storage":"200Mi"}}}}'
```

On a cloud class with `allowVolumeExpansion: true` the same patch grows the disk, often without a restart. You can grow a volume but not shrink it.

```task id=storage-diary
title: A claim of your own
text: |
  Create a claim `diary` of 50Mi and a pod `scribe` (busybox) that mounts it at `/diary`. Write `day one` into `/diary/entry`.
test: |
  [ "$(kubectl get pvc diary -o jsonpath='{.status.phase}')" = "Bound" ] && [ "$(kubectl exec scribe -- cat /diary/entry)" = "day one" ]
hint: |
  Copy `pvc.yaml` and `writer.yaml`, or edit them with `vi`.
solution: |
  printf '%s\n' 'apiVersion: v1' 'kind: PersistentVolumeClaim' 'metadata: {name: diary}' 'spec:' '  accessModes: [ReadWriteOnce]' '  resources: {requests: {storage: 50Mi}}' > diary.yaml
  kubectl apply -f diary.yaml
  kubectl run scribe --image=busybox:1.37 --overrides='{"spec":{"volumes":[{"name":"d","persistentVolumeClaim":{"claimName":"diary"}}],"containers":[{"name":"scribe","image":"busybox:1.37","command":["sleep","3600"],"volumeMounts":[{"name":"d","mountPath":"/diary"}]}]}}'
  kubectl wait --for=condition=Ready pod/scribe --timeout=90s
  kubectl exec scribe -- sh -c 'echo day one > /diary/entry'
```

## StatefulSets

A Deployment treats pods as identical and replaceable: random names, one shared claim at most. Databases and queues need more. Each copy needs **a name that stays the same** and **its own disk**. A **StatefulSet** provides that.

| | Deployment | StatefulSet |
|---|---|---|
| Pod names | random suffix | `cache-0`, `cache-1`, ... |
| Storage | shared, or none | one claim per pod, from `volumeClaimTemplates` |
| Start and stop order | any | one at a time, `0` first; scale down from the highest |
| DNS | one name for all | also a name for **each pod** |

The per-pod DNS names come from a **headless Service**: a Service with `clusterIP: None`. It has no single address. Looking it up returns the pod addresses, and each pod gets its own name, `pod.service`.

```mermaid
flowchart TD
  sts["StatefulSet cache"] --> p0["cache-0"]
  sts --> p1["cache-1"]
  p0 --> v0[("claim data-cache-0")]
  p1 --> v1[("claim data-cache-1")]
  svc["Headless Service cache"] -.->|"cache-0.cache"| p0
  svc -.->|"cache-1.cache"| p1
```

Here is Valkey, a key and value store compatible with Redis. `--appendonly yes` makes it write every change to a file.

```yaml file=cache.yaml apply
apiVersion: v1
kind: Service
metadata:
  name: cache
spec:
  clusterIP: None              # headless
  selector: {app: cache}
  ports: [{port: 6379}]
---
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: cache
spec:
  serviceName: cache           # the headless Service
  replicas: 1
  selector:
    matchLabels: {app: cache}
  template:
    metadata:
      labels: {app: cache}
    spec:
      containers:
      - name: valkey
        image: valkey/valkey:9
        args: ["--appendonly", "yes", "--dir", "/data"]
        ports: [{containerPort: 6379}]
        readinessProbe:
          exec: {command: ["valkey-cli", "ping"]}
          periodSeconds: 3
        resources: {limits: {memory: 96Mi}}
        volumeMounts: [{name: data, mountPath: /data}]
  volumeClaimTemplates:        # one claim per pod, named data-cache-N
  - metadata: {name: data}
    spec:
      accessModes: [ReadWriteOnce]
      resources: {requests: {storage: 100Mi}}
```

```sh run
kubectl rollout status statefulset/cache --timeout=90s
kubectl get sts,pods,pvc,svc
kubectl exec cache-0 -- valkey-cli set colour teal
```

```output
pod/cache-0   1/1     Running
persistentvolumeclaim/data-cache-0   Bound   ...
service/cache   ClusterIP   None   <none>   6379/TCP
OK
```

```predict
You delete `cache-0`. What is the new pod called, and what does it answer to `get colour`?
---
It is called `cache-0` again, gets the same claim `data-cache-0`, and reads the data back. The key is still `teal`.
```

```sh run
kubectl delete pod cache-0
kubectl wait --for=condition=Ready pod/cache-0 --timeout=90s
kubectl exec cache-0 -- valkey-cli get colour
kubectl exec cache-0 -- ls /data/appendonlydir
```

```output
teal
appendonly.aof.1.base.rdb
appendonly.aof.1.incr.aof
appendonly.aof.manifest
```

### Use the stable name

The course app counts visits in Redis when `REDIS_ADDR` is set. It finds the pod by its DNS name `cache-0.cache`, which stays valid even though the pod's IP changes.

```sh run
kubectl run app --image=bootcamp/app:v1 --env=REDIS_ADDR=cache-0.cache:6379
kubectl wait --for=condition=Ready pod/app --timeout=60s
IP=$(kubectl get pod app -o jsonpath='{.status.podIP}'); wget -qO- http://$IP:8080/visits; wget -qO- http://$IP:8080/visits
kubectl delete pod cache-0
kubectl wait --for=condition=Ready pod/cache-0 --timeout=90s
wget -qO- http://$IP:8080/visits
```

```output
visit number 1 (counted in Redis at cache-0.cache:6379, answered by app)
visit number 2 (counted in Redis at cache-0.cache:6379, answered by app)
visit number 3 (counted in Redis at cache-0.cache:6379, answered by app)
```

Look the name up from inside the cluster:

```sh run
kubectl run client --image=busybox:1.37 -- sleep 3600
kubectl wait --for=condition=Ready pod/client --timeout=60s
kubectl exec client -- nslookup cache-0.cache.default.svc.cluster.local
```

```task id=storage-second-replica
title: Add a second copy
text: |
  Run two pods of the StatefulSet `cache`, each ready and each with its own bound claim.
test: |
  [ "$(kubectl get sts cache -o jsonpath='{.status.readyReplicas}')" = "2" ] && [ "$(kubectl get pvc data-cache-1 -o jsonpath='{.status.phase}')" = "Bound" ]
hint: |
  `kubectl scale` works on StatefulSets too.
solution: |
  kubectl scale statefulset cache --replicas=2
  kubectl rollout status statefulset/cache --timeout=90s
```

Now ask the new copy for your key:

```sh run
kubectl exec cache-1 -- valkey-cli get colour
```

The answer is empty. **A StatefulSet does not copy data.** It gives stable names and disks. Making the copies share data (replication), choosing a new leader when one dies, and taking **backups** are the database's job, or the job of an [[operators-crds|operator]] written for it. See [[data-services]].

Scale down and the claim stays:

```sh run
kubectl scale statefulset cache --replicas=1
sleep 5
kubectl get pvc
```

`data-cache-1` is still there, holding its data for the next scale up. Deleting the StatefulSet also keeps the claims by default. Delete them yourself when you are sure.

Updates go from the highest number down, one at a time, waiting for each to be ready. So a broken pod `cache-0` blocks everything after it at startup. `volumeClaimTemplates` cannot be edited after creation.

## Break it: a claim that stays Pending

This claim asks for a class that does not exist.

```yaml file=bad.yaml apply
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: stuck
spec:
  storageClassName: fast-missing
  accessModes: [ReadWriteOnce]
  resources:
    requests: {storage: 100Mi}
---
apiVersion: v1
kind: Pod
metadata:
  name: waiter
spec:
  volumes:
  - name: data
    persistentVolumeClaim: {claimName: stuck}
  containers:
  - name: c
    image: busybox:1.37
    command: ["sleep", "3600"]
    volumeMounts: [{name: data, mountPath: /data}]
    resources: {limits: {memory: 48Mi}}
```

```sh run
sleep 8
kubectl get pvc stuck
kubectl describe pvc stuck
kubectl describe pod waiter
```

```output
stuck   Pending   ...   fast-missing
  Warning  ProvisioningFailed  storageclass.storage.k8s.io "fast-missing" not found
...
  Warning  FailedScheduling    0/2 nodes are available: pod has unbound immediate PersistentVolumeClaims. ...
```

Read the **claim**, not only the pod. The pod only says it cannot be placed. The claim says why.

| Claim is Pending because | Message points to |
|---|---|
| no pod uses it yet | `WaitForFirstConsumer` (this is normal) |
| class name wrong or no default class | `storageclass not found` |
| the provisioner failed (quota, permissions, zone) | `ProvisioningFailed` with the cloud's error |
| no volume matches (size, mode) without dynamic provisioning | `no persistent volumes available` |

```task id=storage-unstick
title: Get `waiter` running
text: |
  Make the claim `stuck` become Bound and the pod `waiter` ready. Keep both names.
test: |
  [ "$(kubectl get pvc stuck -o jsonpath='{.status.phase}')" = "Bound" ] && [ "$(kubectl get pod waiter -o jsonpath='{.status.containerStatuses[0].ready}')" = "true" ]
hint: |
  Most of a claim cannot be edited. Delete the pod and the claim, then create them with the right class.
solution: |
  kubectl delete pod waiter
  kubectl delete pvc stuck
  printf '%s\n' 'apiVersion: v1' 'kind: PersistentVolumeClaim' 'metadata: {name: stuck}' 'spec:' '  accessModes: [ReadWriteOnce]' '  resources: {requests: {storage: 100Mi}}' > fixed.yaml
  kubectl apply -f fixed.yaml
  kubectl apply -f bad.yaml || true
  kubectl wait --for=condition=Ready pod/waiter --timeout=90s
```

The last `apply` of `bad.yaml` fails for the claim (it cannot be changed) and still creates the pod.

## In production

- **CSI** (Container Storage Interface) is the standard plug-in interface. Each storage vendor ships a CSI driver, and you choose it with a StorageClass.
- **Zones.** A cloud disk pins its pod to one zone. A StatefulSet with a disk cannot fail over to another zone without copying data.
- **Snapshots.** Many CSI drivers can take a `VolumeSnapshot` of a claim and create a new claim from it. A snapshot in the same system is not a full backup.
- **Reclaim policy.** For data you care about, use a class with `Retain`, so that deleting a claim does not delete the disk.
- **Databases.** Think about using a managed database, or an operator, before writing your own StatefulSet.

```sh local
kubectl get pv
kubectl get volumesnapshotclass
kubectl patch pv <pv-name> -p '{"spec":{"persistentVolumeReclaimPolicy":"Retain"}}'
```

## Review

```task id=storage-review-resources
title: A namespace with a cap
skill: resources
kind: review
text: |
  Create a namespace `tight` with a ResourceQuota named `cap` that allows 2 pods. In it, run a Deployment `app` with 2 ready pods, each with a memory limit of 48Mi.
test: |
  [ "$(kubectl get resourcequota cap -n tight -o jsonpath='{.spec.hard.pods}')" = "2" ] && [ "$(kubectl get deploy app -n tight -o jsonpath='{.status.readyReplicas}')" = "2" ] && [ "$(kubectl get deploy app -n tight -o jsonpath='{.spec.template.spec.containers[0].resources.limits.memory}')" = "48Mi" ]
hint: |
  A quota of 2 leaves no room for a surge pod, so set the resources before the pods exist.
solution: |
  kubectl create namespace tight
  kubectl create quota cap -n tight --hard=pods=2
  kubectl create deployment app -n tight --image=nginx:1.31 --replicas=0
  kubectl set resources deploy/app -n tight --limits=memory=48Mi
  kubectl scale deploy app -n tight --replicas=2
  kubectl rollout status deploy/app -n tight --timeout=90s
```

## What to remember

- Files written in a container are lost with it. A volume decides how long data lives.
- `emptyDir` lasts as long as the pod. A PVC lasts until you delete it.
- A pod uses a claim, the claim binds a volume, a StorageClass creates it.
- `WaitForFirstConsumer` means a Pending claim can be normal.
- StatefulSet pods have stable names, ordered start, one claim each and DNS names through a headless Service.
- A StatefulSet does not replicate or back up your data.
- For a Pending claim, read `describe pvc`.

## Go deeper

- [Persistent Volumes](https://kubernetes.io/docs/concepts/storage/persistent-volumes/): the reference for binding, access modes, reclaim policy and growing a claim. Read "Reclaiming" before you delete anything that matters.
- [Storage Classes](https://kubernetes.io/docs/concepts/storage/storage-classes/): how volumes are provisioned: provisioners, binding mode, expansion and parameters for common disk types.
- [StatefulSet Basics](https://kubernetes.io/docs/tutorials/stateful-application/basic-stateful-set/): an official tutorial that goes further than this chapter into update strategies, deletion and pod management policy.
- [Volume Snapshots](https://kubernetes.io/docs/concepts/storage/volume-snapshots/): point-in-time copies of a volume and how to create a new claim from one. It needs a storage driver that supports them.
- [Velero documentation](https://velero.io/docs/): the open source tool for backing up and restoring cluster objects and volume data. Read it for the restore as much as the backup.
- [CloudNativePG documentation](https://cloudnative-pg.io/docs/): an operator that runs PostgreSQL with replication, failover and backups, the work a StatefulSet alone does not do.
