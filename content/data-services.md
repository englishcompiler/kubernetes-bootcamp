---
summary: Decide where a database should run, operate PostgreSQL and Valkey with backups you can restore, and recognise how data services fail.
time: 80 min
skills: data, operators
---

Stateless pods are easy: delete one and another takes its place. Data is different. A database has one copy of the truth that must survive restarts, upgrades, mistakes and dead disks. This chapter shows how that is built, what fails, and how you tell. You run Valkey (the open, Redis-compatible store) in the browser cluster, and study PostgreSQL with configuration for your own machine.

## In the cluster or managed?

A **managed service** is a database that a cloud provider runs for you. You connect to it; they handle the servers, patches, backups and failover.

| Question | Run it in the cluster | Use a managed service |
|---|---|---|
| Who gets up at night? | you, so someone needs real database skill | the provider, for the server (your queries are still yours) |
| Cost | cheaper in raw resources | a markup, but less staff time |
| Backups and point-in-time recovery | you set them up and test them | built in; you still test restores |
| Portability | same everywhere, also on your own hardware | tied to the provider |
| Special needs (extensions, versions) | anything | only what is offered |
| Good fit | development and test, many small databases, no managed option | the main production data of a small team |

A useful default: **managed for the data you cannot lose, in the cluster for data you can rebuild** (caches, queues with replayable input, test databases). Run a primary database in the cluster when you have an operator, tested restores and someone who understands the database.

## StatefulSet recap

A [[storage|StatefulSet]] gives each pod a stable name (`db-0`, `db-1`), its own PersistentVolumeClaim from a template, and a DNS name through a headless Service. A new `db-0` gets the same disk back. That is all it does.

```mermaid
flowchart LR
  svc["Headless Service<br/>cache"] --> p0["Pod cache-0"]
  p0 --> pvc0[("PVC data-cache-0")]
  p0 -.->|"deleted and recreated"| p1["New pod cache-0"]
  p1 --> pvc0
```

> [!TRAP]
> A StatefulSet does not know what a database is. Two replicas of a database image are two separate, empty databases, not a primary and a replica. Replication has to be configured by you or by an operator.

## Lab: a cache with a password and a disk

```setup
title: Start with a clean cluster
text: This deletes everything in the browser cluster, so the commands below behave as shown.
reset: true
```

First the password, in a [[config|Secret]] rather than in the manifest:

```sh run
kubectl create secret generic cache-auth --from-literal=password=change-me-please
```

Then the store. Read the comments before you apply it:

```yaml file=cache.yaml apply
apiVersion: v1
kind: Service
metadata:
  name: cache
spec:
  clusterIP: None          # headless: DNS gives the pod's own address
  selector:
    app: cache
  ports:
    - port: 6379
---
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: cache
spec:
  serviceName: cache
  replicas: 1
  selector:
    matchLabels:
      app: cache
  template:
    metadata:
      labels:
        app: cache
    spec:
      containers:
        - name: valkey
          image: valkey/valkey:9
          args: ["--requirepass", "$(VALKEY_PASSWORD)", "--appendonly", "yes", "--dir", "/data"]
          env:
            - name: VALKEY_PASSWORD
              valueFrom: {secretKeyRef: {name: cache-auth, key: password}}
            - name: REDISCLI_AUTH      # lets valkey-cli log in by itself
              valueFrom: {secretKeyRef: {name: cache-auth, key: password}}
          ports:
            - containerPort: 6379
          readinessProbe:
            exec: {command: ["valkey-cli", "ping"]}
            periodSeconds: 3
          resources:
            limits: {memory: 96Mi}
          volumeMounts:
            - {name: data, mountPath: /data}
  volumeClaimTemplates:
    - metadata:
        name: data
      spec:
        accessModes: ["ReadWriteOnce"]
        resources: {requests: {storage: 1Gi}}
```

```sh run
kubectl rollout status statefulset/cache --timeout=120s
kubectl get pods,pvc
```

The store takes about ten seconds to start. The claim `data-cache-0` is `Bound` to a new volume. Now write a value and read it back:

```sh run
kubectl exec cache-0 -- valkey-cli set greeting hello
kubectl exec cache-0 -- valkey-cli get greeting
kubectl exec cache-0 -- sh -c 'REDISCLI_AUTH= valkey-cli get greeting'
```

```output
OK
hello
AUTH failed: WRONGPASS invalid username-password pair or user is disabled.
NOAUTH Authentication required.
```

The last command cleared the password on purpose: without it, the store refuses.

### Connect an application

The demo app counts visits in the store. It needs `REDIS_ADDR` and `REDIS_PASSWORD`:

```yaml file=web.yaml apply
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
spec:
  replicas: 1
  selector:
    matchLabels:
      app: web
  template:
    metadata:
      labels:
        app: web
    spec:
      containers:
        - name: web
          image: bootcamp/app:v1
          env:
            - name: REDIS_ADDR
              value: cache:6379
            - name: REDIS_PASSWORD
              valueFrom: {secretKeyRef: {name: cache-auth, key: password}}
          resources:
            limits: {memory: 64Mi}
---
apiVersion: v1
kind: Service
metadata:
  name: web
spec:
  selector:
    app: web
  ports:
    - port: 80
      targetPort: 8080
```

```sh run
kubectl rollout status deploy/web --timeout=90s
IP=$(kubectl get svc web -o jsonpath='{.spec.clusterIP}')
wget -qO- http://$IP/visits
wget -qO- http://$IP/visits
kubectl exec cache-0 -- valkey-cli --scan
```

```output
visit number 1 (counted in Redis at cache:6379, answered by web-58b485fd97-drjtr)
visit number 2 (counted in Redis at cache:6379, answered by web-58b485fd97-drjtr)
greeting
visits
```

The app keeps nothing itself. The number lives in the store.

### Delete the pod

```predict
You delete `cache-0`. Do `greeting` and the visit counter come back, and from where?
---
Yes. The StatefulSet creates a pod with the same name, it mounts the same claim `data-cache-0`, and the store reads its append-only file from `/data`. Without the volume (or without persistence switched on) you would get an empty store.
```

```sh run
kubectl delete pod cache-0
kubectl wait --for=condition=Ready pod/cache-0 --timeout=120s
kubectl exec cache-0 -- valkey-cli get greeting
wget -qO- http://$IP/visits
kubectl exec cache-0 -- ls -R /data
```

```output
pod/cache-0 condition met
hello
visit number 3 (counted in Redis at cache:6379, answered by web-58b485fd97-drjtr)
/data:
appendonlydir

/data/appendonlydir:
appendonly.aof.1.base.rdb
appendonly.aof.1.incr.aof
appendonly.aof.manifest
```

Watch the **Visualize** tab while you run it: the pod goes, the claim and volume stay.

## How Valkey and Redis behave

Everything is held **in memory**. Commands run one at a time on one main thread, so one slow command (`KEYS *` on millions of keys, a huge range read) stalls everyone. Use `SCAN` instead of `KEYS`.

### Persistence: RDB and AOF

| | RDB snapshot | AOF (append-only file) |
|---|---|---|
| What is written | the whole dataset, now and then | every write command |
| You can lose | everything since the last snapshot | about one second with `appendfsync everysec` |
| Restart speed | fast | slower (the file is replayed; it is rewritten to keep it small) |
| Cost | a `fork` that can need much extra memory | more disk writes |

Use both for data that matters, neither for a pure cache.

### Memory: maxmemory and eviction

`maxmemory` is the store's own ceiling. When it is reached, the **eviction policy** decides:

| Policy | What happens when full | Use for |
|---|---|---|
| `noeviction` (default) | writes are refused with an `OOM` error | queues, anything that must not vanish |
| `allkeys-lru` / `allkeys-lfu` | drop the least recently / frequently used keys | a cache |
| `volatile-lru`, `volatile-ttl` | only keys with an expiry are dropped | mixed use (risky to reason about) |

> [!TRAP]
> Without `maxmemory`, the store grows until the container's memory limit and is killed (exit code 137). With a fork for a snapshot it can need much more than the data itself. Set `maxmemory` to roughly half to three quarters of the limit.

Break it. Set a ceiling below what is already used:

```predict
The policy is `noeviction`. You lower `maxmemory` to 1 MB, less than the store uses now. What happens to a write, and to a read?
---
The write is refused with `OOM command not allowed`. Reads still work. The application sees errors on writes only, so a health check that only reads stays green.
```

```sh run fails
kubectl exec cache-0 -- valkey-cli config set maxmemory 1mb
kubectl exec cache-0 -- valkey-cli -e set big value
kubectl exec cache-0 -- valkey-cli get greeting
```

```sh run fails
wget -qO- http://$IP/visits
```

(`-e` makes `valkey-cli` exit with an error code when the command fails.) The app cannot count any more, while the pod is `Running` and `Ready`. To tell, look at memory and policy:

```sh run
kubectl exec cache-0 -- valkey-cli info memory | grep -E '^used_memory_human|^maxmemory'
kubectl exec cache-0 -- valkey-cli config set maxmemory 0
```

`0` means no limit, which puts things back for now. `config set` lasts only until the next restart. A real change belongs in the manifest.

### Replication, Sentinel and Cluster

A **replica** receives a copy of every write from the primary, **asynchronously**: the primary answers before the replica has it, so a failover can lose the newest writes.

```mermaid
flowchart TD
  app["Application"] -->|"1 who is primary?"| s["Sentinels (3)"]
  app -->|"2 writes"| p["Primary"]
  p -->|"async copy"| r["Replica"]
  s -.->|"watch, and promote the replica<br/>if the primary dies"| p
```

| Setup | Gives you | Does not give you |
|---|---|---|
| One pod with a volume | simplicity | availability while the pod moves |
| Primary, replica, **Sentinel** (3 of them) | automatic failover | more memory than one node holds |
| **Cluster** (sharded) | data split over many primaries | multi-key operations across shards; simple clients |

Sentinel needs a majority to agree, so run three, on different nodes. A client must ask Sentinel for the current primary. A client that remembers an old address keeps writing to a node that is now a replica and gets `READONLY` errors.

### Cache, queue or lock

| Use | Settings | Failure to design for |
|---|---|---|
| **Cache** | eviction on, persistence off, a TTL on every key | cold cache: all requests hit the database at once. Expiring many keys together causes the same |
| **Queue** | `noeviction`, persistence, streams with acknowledgement | a lost write or a crashed consumer loses or repeats messages: make consumers safe to run twice |
| **Lock** | `SET key id NX PX 30000`, release only your own id | the lock expires while the holder still works, or a failover forgets it: never the only protection for money |

## PostgreSQL in depth

**PostgreSQL** writes every change first to an append-only journal, the **write-ahead log** (WAL), and only later into the table files. Three things follow. After a crash it replays the journal. A replica is another server replaying your journal. And an old copy plus the journal gives you any moment in between.

### Settings that matter

```ini file=postgresql.conf local
max_connections = 100
shared_buffers = 2GB                 # about 25% of the memory given to PostgreSQL
effective_cache_size = 6GB           # what the planner may assume is cached
work_mem = 16MB                      # PER sort or hash, per query: multiplies quickly
maintenance_work_mem = 512MB
wal_level = replica
max_wal_size = 4GB
idle_in_transaction_session_timeout = 60s
statement_timeout = 30s              # set lower per application role
log_min_duration_statement = 500ms   # log slow queries
shared_preload_libraries = 'pg_stat_statements'
```

The memory trap: `work_mem` x sorts per query x connections can exceed the pod's limit, and the kernel kills the server.

### Connections

Each connection is a process. Count them before you scale: pods x pool size must stay under `max_connections` ([[performance-capacity]] has the arithmetic and a PgBouncer example). To see who is connected and what they do:

```sql
SELECT usename, state, count(*) FROM pg_stat_activity GROUP BY 1, 2 ORDER BY 3 DESC;

SELECT pid, now() - query_start AS age, state, wait_event_type, left(query, 60)
FROM pg_stat_activity WHERE state <> 'idle' ORDER BY age DESC;

SELECT calls, round(mean_exec_time) AS ms, left(query, 60)
FROM pg_stat_statements ORDER BY total_exec_time DESC LIMIT 5;
```

`EXPLAIN (ANALYZE, BUFFERS)` in front of a query shows how it really ran. A sequential scan of a large table usually means a missing index.

### Replication

With **streaming replication** a standby receives WAL as it is written.

```mermaid
sequenceDiagram
  participant App
  participant P as Primary
  participant S as Standby
  App->>P: COMMIT
  P->>P: write WAL to disk
  P->>S: stream WAL
  Note over P,App: asynchronous: answer now
  S-->>P: WAL written
  Note over P,App: synchronous: answer only now
  P-->>App: committed
```

| | Asynchronous | Synchronous |
|---|---|---|
| Commit waits for a standby | no | yes |
| Data lost if the primary dies | the last moments | none that was confirmed |
| Cost | none | slower commits; if no standby can confirm, writes **stop** |

Synchronous replication therefore needs at least two standbys, so that one can fail.

### Failover and operators

**Failover** means a standby becomes the primary. The hard part is being sure the old primary is really gone. If both accept writes, you have **split brain**: two histories that cannot be merged automatically.

A database **operator** is a controller that knows these steps (see [[operators-crds]]). You declare a cluster as one object; it creates pods and volumes, sets up replication, fails over, and fences the old primary. **CloudNativePG** is a widely used one for PostgreSQL. These files are examples for your own cluster; check the documentation of the version you install.

```yaml file=shop-db.yaml local
apiVersion: postgresql.cnpg.io/v1
kind: Cluster
metadata:
  name: shop-db
spec:
  instances: 3
  imageName: ghcr.io/cloudnative-pg/postgresql:17
  storage:
    size: 20Gi
  walStorage:
    size: 5Gi
  resources:
    requests: {cpu: "1", memory: 4Gi}
    limits: {memory: 4Gi}
  postgresql:
    synchronous:
      method: any
      number: 1
    parameters:
      shared_buffers: 1GB
      max_connections: "200"
  affinity:
    enablePodAntiAffinity: true
    topologyKey: topology.kubernetes.io/zone
  plugins:
    - name: barman-cloud.cloudnative-pg.io
      isWALArchiver: true
      parameters:
        barmanObjectName: shop-backups
```

The operator creates Services with clear roles: `shop-db-rw` always points at the primary, `shop-db-ro` at standbys. Applications connect to the Service, not to a pod.

### Backups

A replica is **not** a backup: `DROP TABLE` reaches it within milliseconds. You need copies that are separate from the database, outside the cluster.

| Backup | Gives you | Does not give you |
|---|---|---|
| `pg_dump` | one database as a portable file | anything newer than the dump; slow to restore when large |
| Base backup + **WAL archive** | any moment since the backup (**point-in-time recovery**) | a single table on its own |
| Volume snapshot | speed | proof of consistency, unless the tool guarantees it |

```mermaid
flowchart LR
  db["Primary"] -->|"base backup, nightly"| store[("Object storage")]
  db -->|"every finished WAL file"| store
  store -->|"1 restore base backup"| new["New cluster"]
  store -->|"2 replay WAL up to 10:41"| new
```

Two numbers to agree with the owner of the product *before* a disaster:

- **RPO** (recovery point objective): how much data may we lose? A nightly dump means up to 24 hours. WAL archiving means minutes or less.
- **RTO** (recovery time objective): how long may we be down? Only a timed restore can tell you what yours is.

```yaml file=shop-db-backup.yaml local
apiVersion: barmancloud.cnpg.io/v1
kind: ObjectStore
metadata:
  name: shop-backups
spec:
  retentionPolicy: 30d
  configuration:
    destinationPath: s3://example-shop-backups/db
    s3Credentials:
      accessKeyId: {name: backup-creds, key: id}
      secretAccessKey: {name: backup-creds, key: secret}
    wal:
      compression: gzip
---
apiVersion: postgresql.cnpg.io/v1
kind: ScheduledBackup
metadata:
  name: shop-nightly
spec:
  schedule: "0 0 2 * * *"      # seconds first: 02:00 every day
  cluster: {name: shop-db}
  method: plugin
  pluginConfiguration:
    name: barman-cloud.cloudnative-pg.io
```

Point-in-time recovery creates a **new** cluster from the archive. You never restore over the broken one.

```yaml file=shop-db-restore.yaml local
apiVersion: postgresql.cnpg.io/v1
kind: Cluster
metadata:
  name: shop-db-restored
spec:
  instances: 1
  storage: {size: 20Gi}
  bootstrap:
    recovery:
      source: origin
      recoveryTarget:
        targetTime: "2030-05-04 10:41:00+00"
  externalClusters:
    - name: origin
      plugin:
        name: barman-cloud.cloudnative-pg.io
        parameters:
          barmanObjectName: shop-backups
          serverName: shop-db
```

A **restore drill** is doing exactly this on a schedule: restore into a new cluster, run a few checks (row counts, newest timestamp), write down the minutes, delete it. A backup that was never restored is a hope.

### Schema migrations

A migration changes tables. Run it as a [[jobs-daemonsets|Job]] before the new version of the application rolls out, not from every pod at startup, where ten pods race each other.

```yaml file=migrate-job.yaml local
apiVersion: batch/v1
kind: Job
metadata:
  name: shop-migrate-42
spec:
  backoffLimit: 0            # a half-applied migration needs a human, not a retry
  activeDeadlineSeconds: 600
  template:
    spec:
      restartPolicy: Never
      containers:
        - name: migrate
          image: shop/api:1.4.0
          args: ["migrate"]
          env:
            - name: PGOPTIONS
              value: "-c lock_timeout=5s"
            - name: DATABASE_URL
              valueFrom: {secretKeyRef: {name: shop-db-app, key: uri}}
```

Old and new code run side by side during a rollout, so change schemas in steps: **expand** (add the column), deploy code that writes both, backfill, deploy code that reads the new one, **contract** (drop the old column) later. An `ALTER TABLE` waiting for a lock blocks every query behind it, which is why you set `lock_timeout`. Build indexes with `CREATE INDEX CONCURRENTLY`.

### Upgrades

A **minor** upgrade (17.2 to 17.4) replaces the image; an operator does the standbys first, then switches over. A **major** upgrade (16 to 17) changes the file format: use `pg_upgrade`, or replicate logically into a new cluster and switch. Rehearse it on a restored copy, and take a backup first.

## What breaks

| Symptom | Likely cause | How to tell | Fix |
|---|---|---|---|
| writes stop, `No space left on device` | disk full: WAL kept by a dead replica's **replication slot**, table bloat, logs | disk metrics; `SELECT slot_name, active FROM pg_replication_slots;` | grow the volume, drop the unused slot; alert at 70% |
| `too many clients already` | pods x pools too large | count in `pg_stat_activity` | smaller pools, a pooler, fewer replicas |
| everything slow, high database CPU | slow query or missing index | `pg_stat_statements`, `EXPLAIN` | add the index, fix the query |
| queries hang, CPU low | a lock held by a long transaction or migration | `wait_event_type = 'Lock'` | end the blocking session, set timeouts |
| two primaries, diverging data | split brain after a bad failover | both accept writes | fence one, keep one history; let an operator manage failover |
| pod `Pending` after a node dies | the volume is tied to that node or zone | `kubectl describe pod` events | a replica elsewhere, or restore from backup |
| empty database after a restart | no volume, or data written outside it | check `volumeMounts` | restore from backup |
| Valkey `OOM command not allowed` | `maxmemory` with `noeviction` | `info memory` | more memory, expiry on keys, or the right policy |

## Back up the lab store

The same idea in small: a Job asks the store for a snapshot and writes it to a **different** volume. This file is saved in your terminal and not yet applied.

```yaml file=cache-backup.yaml
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: backup
spec:
  accessModes: ["ReadWriteOnce"]
  resources: {requests: {storage: 1Gi}}
---
apiVersion: batch/v1
kind: Job
metadata:
  name: cache-backup
spec:
  backoffLimit: 2
  template:
    spec:
      restartPolicy: Never
      containers:
        - name: backup
          image: valkey/valkey:9
          command: ["sh", "-c", "valkey-cli -h cache --rdb /backup/dump.rdb && ls -l /backup"]
          env:
            - name: REDISCLI_AUTH
              valueFrom: {secretKeyRef: {name: cache-auth, key: password}}
          resources:
            limits: {memory: 96Mi}
          volumeMounts:
            - {name: backup, mountPath: /backup}
      volumes:
        - name: backup
          persistentVolumeClaim: {claimName: backup}
```

In production the Job would be a CronJob, the target would be object storage outside the cluster, and someone would restore the file regularly.

## Tasks

```task id=data-cache-policy
title: Make the memory rules permanent
text: |
  This store is a cache. Change the StatefulSet `cache` so that it always starts with a `maxmemory` of `64mb` and the policy `allkeys-lru`. `config set` is not enough: it is forgotten at the next restart.
test: |
  kubectl get sts cache -o jsonpath='{.spec.template.spec.containers[0].args}' | grep -q maxmemory && kubectl exec cache-0 -- valkey-cli config get maxmemory-policy | grep -q allkeys-lru && kubectl exec cache-0 -- valkey-cli config get maxmemory | grep -q 67108864
hint: |
  Add `"--maxmemory", "64mb", "--maxmemory-policy", "allkeys-lru"` to `args`, then apply the file again. You can edit `cache.yaml` with `vi`, or use `kubectl patch`.
solution: |
  kubectl patch sts cache --type=json -p '[{"op":"add","path":"/spec/template/spec/containers/0/args/-","value":"--maxmemory"},{"op":"add","path":"/spec/template/spec/containers/0/args/-","value":"64mb"},{"op":"add","path":"/spec/template/spec/containers/0/args/-","value":"--maxmemory-policy"},{"op":"add","path":"/spec/template/spec/containers/0/args/-","value":"allkeys-lru"}]'
  kubectl rollout status statefulset/cache --timeout=120s
  kubectl wait --for=condition=Ready pod/cache-0 --timeout=120s
```

```task id=data-rotate-password
title: Change the password without losing the counter
text: |
  The password `change-me-please` must go. Put a new one in the Secret `cache-auth` and make both the store and the app use it. `/visits` must work again, and the old password must be refused.
test: |
  [ "$(kubectl get secret cache-auth -o jsonpath='{.data.password}' | base64 -d)" != "change-me-please" ] && ! kubectl exec cache-0 -- sh -c 'REDISCLI_AUTH=change-me-please valkey-cli ping' | grep -q PONG && IP=$(kubectl get svc web -o jsonpath='{.spec.clusterIP}') && wget -qO- http://$IP/visits | grep -q "visit number"
hint: |
  Pods read a Secret used in environment variables only when they start. Change the Secret, then restart the StatefulSet and the Deployment.
solution: |
  kubectl create secret generic cache-auth --from-literal=password=a-new-long-password --dry-run=client -o yaml | kubectl apply -f -
  kubectl rollout restart statefulset/cache
  kubectl rollout status statefulset/cache --timeout=120s
  kubectl wait --for=condition=Ready pod/cache-0 --timeout=120s
  kubectl rollout restart deploy/web
  kubectl rollout status deploy/web --timeout=90s
```

Between the two restarts, the app and the store disagree and requests fail. Real systems avoid this by allowing two passwords for a while (Valkey's ACL users can have several).

```task id=data-backup-job
title: Back up the store with a Job
text: |
  Apply `cache-backup.yaml`, wait for the Job to finish, and read its log: it lists the snapshot file on the `backup` volume.
test: |
  [ "$(kubectl get job cache-backup -o jsonpath='{.status.succeeded}')" = "1" ]
hint: |
  `kubectl apply`, `kubectl wait --for=condition=Complete job/...`, `kubectl logs job/...`.
solution: |
  kubectl apply -f cache-backup.yaml
  kubectl wait --for=condition=Complete job/cache-backup --timeout=120s
  kubectl logs job/cache-backup
```

## Review

```task id=data-review-crd
title: Add your own object type
kind: review
skill: operators
text: |
  Create a CustomResourceDefinition for objects of kind `BackupPlan` (group `shop.example.com`, plural `backupplans`, namespaced, version `v1`) with a string field `spec.schedule`. Then create a `BackupPlan` named `nightly` in `default` with the schedule `0 2 * * *`.
test: |
  [ "$(kubectl get backupplans.shop.example.com nightly -n default -o jsonpath='{.spec.schedule}')" = "0 2 * * *" ]
hint: |
  The CRD's name is `<plural>.<group>`. Each version needs `served`, `storage` and an `openAPIV3Schema`. Write the YAML with `vi`.
solution: |
  printf '%s\n' 'apiVersion: apiextensions.k8s.io/v1' 'kind: CustomResourceDefinition' 'metadata:' '  name: backupplans.shop.example.com' 'spec:' '  group: shop.example.com' '  scope: Namespaced' '  names: {kind: BackupPlan, plural: backupplans, singular: backupplan}' '  versions:' '    - name: v1' '      served: true' '      storage: true' '      schema:' '        openAPIV3Schema:' '          type: object' '          properties:' '            spec:' '              type: object' '              properties:' '                schedule: {type: string}' > crd.yaml
  kubectl apply -f crd.yaml
  kubectl wait --for=condition=Established crd/backupplans.shop.example.com --timeout=60s
  printf '%s\n' 'apiVersion: shop.example.com/v1' 'kind: BackupPlan' 'metadata:' '  name: nightly' 'spec:' '  schedule: "0 2 * * *"' > plan.yaml
  kubectl apply -f plan.yaml
```

Nothing happens after you create it. A custom object is only data until a controller acts on it.

## What to remember

- A StatefulSet gives stable names and disks. It does not replicate data; a database or an operator does.
- Set `maxmemory` and an eviction policy that matches the use: cache, queue and lock fail differently.
- PostgreSQL's WAL gives crash safety, replication and point-in-time recovery.
- Synchronous replication loses nothing confirmed but can stop writes; asynchronous can lose the newest.
- A replica is not a backup. Only a restore that you timed proves a backup.
- Run migrations as a Job, with lock timeouts, in expand and contract steps.
- Alert on disk space, connections, replication lag and the age of the last good backup.

## Go deeper

- [CloudNativePG documentation](https://cloudnative-pg.io/docs/current/quickstart): the operator's own quickstart for a PostgreSQL cluster on a local machine. Continue with [automated failover](https://cloudnative-pg.io/docs/current/failover) and [recovery](https://cloudnative-pg.io/docs/current/recovery).
- [PostgreSQL: continuous archiving and point-in-time recovery](https://www.postgresql.org/docs/current/continuous-archiving.html): the PostgreSQL manual on what a WAL archive really does, worth knowing even if an operator runs it for you.
- [PostgreSQL: using EXPLAIN](https://www.postgresql.org/docs/current/using-explain.html): the manual's guide to reading a query plan.
- [Zero-downtime migrations: lock_timeout and retries](https://postgres.ai/blog/20210923-zero-downtime-postgres-schema-migrations-lock-timeout-and-retries): an article by PostgresAI that shows how one waiting `ALTER TABLE` blocks a whole table, and how to prevent it.
- [Valkey persistence](https://valkey.io/topics/persistence/): the Valkey project on RDB and AOF, what each can lose and how to combine them.
- [Valkey Sentinel](https://valkey.io/topics/sentinel/): how failover is decided, and what a client must do to follow it.
- [Data integrity](https://sre.google/sre-book/data-integrity/): from Google's free SRE book. Why the goal is restoring, not backing up.
