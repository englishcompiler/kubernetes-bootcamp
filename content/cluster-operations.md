---
summary: Upgrade, back up, repair and secure a running cluster, and plan for the day something large is lost.
time: 75 min
skills: cluster-ops
---

Building a cluster takes a day. Keeping it healthy takes years. **Day-2 operations** is everything after the first install: upgrades, backups, certificates, broken nodes, and the disaster nobody wants to think about. This chapter shows how each is done, what goes wrong, and how you tell.

## The model: what you operate

A cluster has parts with different owners, lifetimes and failure modes. See [[architecture]] for what each does.

```mermaid
flowchart TD
  cp["Control plane<br/>API server, scheduler, controllers"] --- etcd[("etcd<br/>all objects")]
  cp --- nodes["Nodes<br/>kubelet, runtime, proxy"]
  nodes --- addons["Add-ons<br/>network, DNS, storage, ingress, monitoring"]
  addons --- work["Workloads<br/>your applications and their data"]
```

With a **managed** cluster (EKS, GKE, AKS) the provider runs the control plane and etcd. Nodes, add-ons and workloads are still mostly yours. Always find out exactly where that line is.

| Part | If it is lost | What brings it back |
|---|---|---|
| A node | its pods move elsewhere | a new node; automatic with a node group |
| Control plane | running pods keep serving, but nothing can change | restart it, or restore etcd |
| etcd data | the cluster forgets every object | a snapshot, or re-applying from git |
| A volume | the data is gone | only a backup |

## Upgrades

Kubernetes releases about three **minor** versions a year (1.36, 1.37, 1.38), and each gets fixes for about 14 months. Skipping upgrades does not save work: it makes a larger, riskier one later.

### Version skew

Components may differ in version only within limits, called the **version skew policy**. In short:

| Component | Compared with the API server |
|---|---|
| Other API servers in the same cluster | at most 1 minor apart |
| controller-manager, scheduler | same, or 1 minor older |
| kubelet, kube-proxy | same, or up to 3 minors older, never newer |
| kubectl | 1 minor older or newer |

Check the [current policy](https://kubernetes.io/releases/version-skew-policy/) before you plan. Because nothing below the API server may be newer than it, the order is fixed:

```mermaid
flowchart LR
  prep["1 Read notes,<br/>check APIs, back up"] --> cp["2 Control plane,<br/>one minor"]
  cp --> add["3 Add-ons"]
  add --> nodes["4 Nodes,<br/>a few at a time"]
  nodes --> check["5 Verify"]
```

1. **Read** the release notes, above all the *removed* APIs and changed defaults.
2. **Check add-ons.** The network plugin, storage driver, ingress controller and operators each support a range of Kubernetes versions. This is the usual blocker.
3. **Back up** etcd, or confirm that git can recreate every object.
4. **Rehearse** on a copy.
5. Upgrade the control plane one minor version at a time.
6. Upgrade nodes, watching your dashboards between batches.

> [!WARNING]
> On a self-built cluster you cannot downgrade a control plane. The way back is a new cluster, or restoring the backup you made in step 3.

### Nodes: replace, do not repair

The safest node upgrade is to **add new nodes** with the new version, move pods off the old ones, and delete them. The new machine comes from a known image, and the old one remains until you are satisfied. Updating a node in place is possible with `kubeadm`, but it leaves behind whatever was changed by hand over the years.

```sh local
# kubeadm, control plane node (version numbers are examples)
# first upgrade the kubeadm package itself to the target version
kubeadm upgrade plan
kubeadm upgrade apply v1.38.1
# then on each node
kubectl drain worker-1 --ignore-daemonsets --delete-emptydir-data --timeout=10m
# upgrade the kubeadm, kubelet and kubectl packages, then:
kubeadm upgrade node && systemctl restart kubelet
kubectl uncordon worker-1
```

### Deprecated APIs

An API version such as `policy/v1beta1` is **deprecated** first, then **removed** some releases later. Manifests that use a removed version fail to apply after the upgrade. Three ways to find them:

```sh local
# the API server counts requests to deprecated APIs
kubectl get --raw /metrics | grep apiserver_requested_deprecated_apis
# check what you are about to apply against a cluster of the NEW version
kubectl apply --dry-run=server -f manifests/
# scan Helm releases and files (a third-party tool)
pluto detect-files -d manifests/
```

Remember that Helm releases, CI scripts, operators and monitoring tools call APIs too, not only your YAML.

## Backups

Two different things need backups: the cluster's **objects** and the **data** in volumes and databases. An etcd snapshot covers only the first.

### etcd

**etcd** is the small database that holds every object. Several copies agree with each other using the *Raft* protocol: a change counts when a majority has written it. A snapshot is a copy of that data.

```sh local
# on a kubeadm control plane node
ETCD="etcdctl --endpoints=https://127.0.0.1:2379 --cacert=/etc/kubernetes/pki/etcd/ca.crt --cert=/etc/kubernetes/pki/etcd/server.crt --key=/etc/kubernetes/pki/etcd/server.key"
$ETCD snapshot save /var/backups/etcd-snap.db
etcdutl snapshot status /var/backups/etcd-snap.db -w table
```

Restoring is a planned outage of the control plane:

```sh local
# a single control plane node; with several etcd members, follow the etcd recovery guide
etcdutl snapshot restore /var/backups/etcd-snap.db --data-dir /var/lib/etcd-restored \
  --bump-revision 1000000000 --mark-compacted
mkdir -p /root/manifests-off
mv /etc/kubernetes/manifests/*.yaml /root/manifests-off/   # stops the control plane
# wait until crictl ps shows no etcd and no kube-apiserver
mv /var/lib/etcd /var/lib/etcd.old                         # your way back
mv /var/lib/etcd-restored /var/lib/etcd
mv /root/manifests-off/*.yaml /etc/kubernetes/manifests/   # starts it again
```

The extra flags matter. Controllers remember how far they have read etcd by a revision number. After a restore the numbers would go backwards and a controller could keep acting on old information, so the restore jumps far ahead.

```predict
You take a snapshot. Then someone deletes ConfigMap A and creates ConfigMap B. You restore the snapshot. Which exist?
---
A is back and B is gone. The cluster's memory returns to the moment of the snapshot. Containers that B's objects had created are cleaned up, because no object owns them any more.
```

A snapshot file contains every Secret. Store it encrypted and away from the cluster.

### Workloads and volumes: Velero

> [!NOTE]
> Velero is covered with the other cluster add-ons in [[platform-addons]]: schedules, restores, and what it does not back up.

**Velero** is a common tool that backs up Kubernetes objects to object storage and can snapshot volumes. You choose what to include by namespace or label, and you can restore into another cluster.

```yaml file=velero-schedule.yaml local
apiVersion: velero.io/v1
kind: Schedule
metadata:
  name: shop-daily
  namespace: velero
spec:
  schedule: "0 1 * * *"
  template:
    includedNamespaces: ["shop"]
    snapshotVolumes: true
    ttl: 720h            # keep for 30 days
```

```sh local
velero backup create before-upgrade --include-namespaces shop
velero backup describe before-upgrade --details
velero restore create --from-backup before-upgrade --namespace-mappings shop:shop-check
```

A volume snapshot of a running database may be inconsistent. For databases, use the database's own backup ([[data-services]]).

Ask of every system: **can we rebuild all objects from git, including the ones someone made by hand?** If yes (see [[gitops]]), the etcd backup is your second line, not your only one.

## Certificates

Every component proves its identity with a certificate. `kubeadm` issues them for **one year** (its certificate authority lasts ten). `kubeadm upgrade` renews them, so a cluster that is upgraded yearly never notices, and a neglected one stops on its birthday.

```sh local
kubeadm certs check-expiration
kubeadm certs renew all     # then restart the control plane pods
```

When the API server's certificate expires, running pods carry on serving, but `kubectl` reports `x509: certificate has expired`, kubelets cannot report, and nothing new is scheduled. The repair happens **on the node**, so node access is part of your recovery plan. Put every expiry date (cluster certificates, public TLS, domains, tokens, licences) in one list and one alert. See [[tls-certificates]].

## Node life and node problems

### Cordon, drain, replace

- **Cordon**: mark a node so that no new pod is placed there.
- **Drain**: cordon, then ask each pod to leave through the **eviction API**.
- **Uncordon**: allow pods again.

The eviction API respects a **PodDisruptionBudget** (PDB), which says how many pods of a set must stay available. A budget protects against planned disruption by people and tools. It does nothing against a crash.

```mermaid
sequenceDiagram
  participant You
  participant API as API server
  participant Pod
  You->>API: drain node
  API->>API: cordon
  You->>API: evict pod
  API->>API: would the budget be broken?
  alt yes
    API-->>You: 429, try again later
  else no
    API->>Pod: delete (graceful)
  end
```

### When a node goes bad

The **kubelet** on each node reports **conditions**. You see them with `kubectl describe node`.

| Condition or symptom | Means | What happens | First checks |
|---|---|---|---|
| `Ready: False` or `Unknown` (NotReady) | kubelet, runtime or network down, or the machine is gone | taints are added; after about 5 minutes pods are evicted and replaced | `describe node`, then on the node `systemctl status kubelet containerd`, `journalctl -u kubelet` |
| `DiskPressure` | little disk left for images, logs, `emptyDir` | kubelet deletes unused images, then evicts pods | `df -h`, `df -i` (inodes), large logs |
| `MemoryPressure` | the node is running out of memory | kubelet evicts pods | pods using far more than requested |
| `PIDPressure` | too many processes | kubelet evicts pods | a process leak or fork bomb |

With the default settings the kubelet starts **evicting** when free memory falls below 100 MiB, free node disk below 10%, image disk below 15%, or free inodes below 5%. It picks pods that use more than their request first, and considers priority. So pods with honest requests are the last to go. This is **node-pressure eviction**, and unlike a drain it **ignores PodDisruptionBudgets**. The evicted pod shows status `Failed`, reason `Evicted`.

> [!TRAP]
> A StatefulSet pod on an unreachable node is not replaced automatically, because the old one might still be running and writing. Confirm the machine is really off before you delete the pod or node object.

## Predict, then do: maintenance on a node

```setup
title: Start with a clean cluster
text: This deletes everything in the browser cluster, so the commands below behave as shown.
reset: true
```

```sh run
kubectl create deployment web --image=bootcamp/app:v1 --replicas=3
kubectl set resources deploy web --limits=memory=64Mi
kubectl rollout status deploy/web --timeout=90s
kubectl create pdb web --selector=app=web --min-available=3
kubectl get pdb
kubectl get pods -o wide
```

```output
NAME   MIN AVAILABLE   MAX UNAVAILABLE   ALLOWED DISRUPTIONS   AGE
web    3               N/A               0                     0s
```

```predict
The budget demands 3 available pods and there are 3. You drain `tab-2`. What happens?
---
The node is cordoned, then every eviction is refused, because removing any pod would break the budget. The drain retries until the timeout and gives up. The node stays cordoned.
```

```sh run fails
kubectl drain tab-2 --ignore-daemonsets --timeout=15s
```

```output
node/tab-2 cordoned
evicting pod default/web-f546dc9f7-v9rhl
error when evicting pods/"web-f546dc9f7-v9rhl" -n "default" (will retry after 5s): Cannot evict pod as it would violate the pod's disruption budget.
...
error: unable to drain node "tab-2" due to error: error when evicting pods/"web-f546dc9f7-v9rhl" -n "default": global timeout reached: 15s, continuing command...
```

```sh run
kubectl get nodes
```

`SchedulingDisabled`: a failed drain does not undo the cordon. Always look, and uncordon when you give up. Now loosen the budget so that one pod may be away, and drain again:

```sh run
kubectl patch pdb web -p '{"spec":{"minAvailable":2}}'
kubectl get pdb
kubectl drain tab-2 --ignore-daemonsets --timeout=60s
kubectl get pods -o wide
```

The evicted pod was replaced on `tab-1`. Watch this in the **Visualize** tab. Now return the node:

```sh run
kubectl uncordon tab-2
kubectl get pods -o wide
```

All three pods are **still on `tab-1`**. Uncordon moves nothing back; the scheduler acts only on pods that need a place. A `kubectl rollout restart` would spread them again, and topology spread constraints ([[scheduling]]) help keep them spread.

> [!TIP]
> A drain that hangs on a real cluster usually has one of three causes: a budget with `ALLOWED DISRUPTIONS 0` (`kubectl get pdb -A`), a replacement pod that cannot start (no room, or a volume tied to this node), or a very long grace period. Fix the replacement and the drain finishes by itself. `--force` and `--disable-eviction` skip the protection somebody put there.

## Control plane availability and zones

A **high-availability** control plane has several copies of each part.

- **API servers** are identical and sit behind a load balancer.
- The **scheduler** and **controller manager** run several copies, but only the elected **leader** works.
- **etcd** needs a majority (**quorum**). With 3 members it survives the loss of 1, with 5 the loss of 2. An even number adds no tolerance. Without quorum, nothing can change.

A **zone** is one or more data centres with separate power and network inside a region. Spread across three:

```mermaid
flowchart TD
  lb["Load balancer"] --> a["Zone A<br/>control plane, nodes, DB primary"]
  lb --> b["Zone B<br/>control plane, nodes, DB standby"]
  lb --> c["Zone C<br/>control plane, nodes, DB standby"]
```

Spreading needs all of these: nodes in each zone, `topologySpreadConstraints` on workloads, capacity so that two zones can carry the load ([[performance-capacity]]), and data that is replicated, because a block volume usually exists in **one** zone only. A pod with such a volume cannot move to another zone. Traffic between zones also costs money and adds latency.

## Disaster recovery

A **disaster** is losing something that normal self-healing cannot replace: a region, a cluster, a database, or an account. A plan states, for each system:

| Item | Example for `shop` |
|---|---|
| **RPO** (data you may lose) | 5 minutes for orders, 24 hours for reports |
| **RTO** (time to be back) | 2 hours |
| Where the backups are | object storage in another region and account |
| Order of rebuild | network, cluster, add-ons, database restore, applications, DNS |
| Who decides to fail over | the incident commander |
| What is outside the cluster | DNS, container registry, secrets, certificates, the CI system |

The common surprises: the backups were in the same place that was lost; the secrets needed to restore were stored only inside the cluster; the images could not be pulled because the registry was down too.

A **game day** is a planned exercise where you break something (in a safe place, with a stop button) and follow the plan. It finds the missing password and the outdated step while it is cheap. See [[incidents]].

## Sharing the cluster: capacity and quotas

When several teams share a cluster, give each a namespace with limits, so that one mistake cannot take all the room. A **ResourceQuota** caps the total; a **LimitRange** gives defaults to containers that declare nothing (see [[resources]]).

```yaml file=team-limits.yaml local
apiVersion: v1
kind: ResourceQuota
metadata:
  name: team
  namespace: team-a
spec:
  hard:
    requests.cpu: "8"
    requests.memory: 16Gi
    limits.memory: 24Gi
    pods: "60"
    persistentvolumeclaims: "10"
---
apiVersion: v1
kind: LimitRange
metadata:
  name: defaults
  namespace: team-a
spec:
  limits:
    - type: Container
      defaultRequest: {cpu: 100m, memory: 128Mi}
      default: {memory: 256Mi}
```

Quotas are promises, so their sum can exceed the cluster. Review requested against allocatable every month, and keep room for one node or zone to fail.

## Add-ons, ownership and hygiene

Keep one list of everything installed in the cluster. An add-on nobody owns is the one that blocks the upgrade.

| Add-on | Version | Owner | Supports up to | If it fails |
|---|---|---|---|---|
| network plugin | ... | platform team | 1.38 | pods cannot talk |
| CoreDNS | ... | platform team | | name lookups fail |
| storage driver | ... | platform team | | volumes do not attach |
| ingress or gateway | ... | platform team | | no traffic from outside |
| cert-manager | ... | platform team | | certificates stop renewing |
| monitoring | ... | platform team | | you are blind |

Routine hygiene, on a calendar:

- **Audit logs**: the API server can record who did what and when. Keep them outside the cluster and be able to answer "who deleted this?".
- **Images**: rebuild and redeploy often so that fixed libraries reach production; scan for known holes ([[secrets-supply-chain]]).
- **API deprecations**: check before each upgrade, not during it.
- **Access**: remove people who left and unused ServiceAccount tokens ([[rbac]]).
- **Cost**: find unattached disks, idle load balancers and forgotten namespaces.

```yaml file=audit-policy.yaml local
apiVersion: audit.k8s.io/v1
kind: Policy
rules:
  - level: Metadata                 # who, what, when; no request bodies
    resources:
      - group: ""
        resources: ["secrets", "configmaps"]
  - level: RequestResponse          # full detail for changes to access rules
    verbs: ["create", "update", "patch", "delete"]
    resources:
      - group: rbac.authorization.k8s.io
  - level: None
    verbs: ["get", "list", "watch"]
  - level: Metadata
```

## Tasks

```task id=clops-drain-tab1
title: Take `tab-1` out for maintenance and bring it back
text: |
  All three `web` pods are on `tab-1`. Move them off it safely, then make `tab-1` schedulable again. At the end, no `web` pod runs on `tab-1`, three are ready, and no node is cordoned.
test: |
  [ "$(kubectl get deploy web -o jsonpath='{.status.readyReplicas}')" = "3" ] && [ -z "$(kubectl get pods -l app=web -o jsonpath='{.items[?(@.spec.nodeName=="tab-1")].metadata.name}')" ] && [ -z "$(kubectl get nodes -o jsonpath='{.items[*].spec.unschedulable}')" ]
hint: |
  Drain with `--ignore-daemonsets` and a `--timeout`, then uncordon. With `minAvailable: 2` the pods move one at a time.
solution: |
  kubectl drain tab-1 --ignore-daemonsets --timeout=90s
  kubectl uncordon tab-1
  kubectl rollout status deploy/web --timeout=90s
```

```task id=clops-quota
title: Give a team a quota
text: |
  Create a namespace `team-a` with a ResourceQuota named `team` that allows at most 5 pods and `1` CPU of requests.
test: |
  [ "$(kubectl get resourcequota team -n team-a -o jsonpath='{.spec.hard.pods} {.spec.hard.requests\.cpu}')" = "5 1" ]
hint: |
  `kubectl create quota team --hard=...` takes a comma-separated list.
solution: |
  kubectl create namespace team-a
  kubectl create quota team -n team-a --hard=pods=5,requests.cpu=1
```

```task id=clops-upgrade-plan
title: Write an upgrade plan
manual: true
text: |
  For a cluster three minor versions behind, write the plan: how many control plane upgrades, what you check before each, how nodes are replaced, how you know it worked, and how you get back. (A good plan does the control plane one minor at a time, checks removed APIs and add-on support each time, and has a backup it has tested.)
```

```task id=clops-dr-questions
title: Test your recovery plan on paper
manual: true
text: |
  Imagine the cluster and everything in it disappears tonight. List what you would need to rebuild it, and mark where each item is stored. Any item whose only copy was inside the cluster is your first fix.
```

## What to remember

- Upgrade the control plane first, one minor version at a time, then add-ons, then nodes.
- Removed APIs and unsupported add-ons are what break upgrades.
- etcd snapshots restore objects, not data. Volumes and databases need their own backups.
- Certificates expire on a known date: track and alert.
- Drain respects PodDisruptionBudgets; node-pressure eviction does not; uncordon moves nothing back.
- etcd needs a majority, so run 3 or 5 members, spread over zones.
- A recovery plan names RPO, RTO, order and owner, and is practised.

## Go deeper

- [Upgrading kubeadm clusters](https://kubernetes.io/docs/tasks/administer-cluster/kubeadm/kubeadm-upgrade/): the official procedure, command by command, for the version you are moving to.
- [Deprecated API migration guide](https://kubernetes.io/docs/reference/using-api/deprecation-guide/): the official list of APIs removed in each release. Read it before every upgrade.
- [Operating etcd clusters](https://kubernetes.io/docs/tasks/administer-cluster/configure-upgrade-etcd/): the Kubernetes page on running, backing up and restoring etcd; the [etcd project's recovery guide](https://etcd.io/docs/v3.6/op-guide/recovery/) covers several members.
- [Certificate management with kubeadm](https://kubernetes.io/docs/tasks/administer-cluster/kubeadm/kubeadm-certs/): how to check, renew and replace cluster certificates.
- [Amazon EKS: best practices for cluster upgrades](https://docs.aws.amazon.com/eks/latest/best-practices/cluster-upgrades.html): AWS's checklist, useful for any managed cluster.
- [GKE cluster upgrades](https://docs.cloud.google.com/kubernetes-engine/docs/concepts/cluster-upgrades) and [AKS upgrade options](https://learn.microsoft.com/en-us/azure/aks/upgrade-options): Google's and Microsoft's own guides for their managed services.
- [Velero documentation](https://velero.io/docs/): the project's guide to backing up and restoring objects and volumes.
- [Kubernetes The Hard Way](https://github.com/kelseyhightower/kubernetes-the-hard-way): Kelsey Hightower's free tutorial that builds a cluster by hand, so that each certificate and component stops being a mystery.
