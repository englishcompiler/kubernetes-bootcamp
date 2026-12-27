---
summary: Look up a symptom, see its likely causes, prove which one it is and fix it.
time: 30 min
---

This is a reference page. Do not read it from top to bottom: find the message you see, run the command that proves the cause, then fix it. The method behind it is in [[troubleshooting]].

## How to use it

```mermaid
flowchart LR
  s["Find your symptom"] --> p["Run the proving command"]
  p -->|"confirms a cause"| f["Apply the fix"]
  p -->|"does not"| n["Try the next cause"]
  n --> p
  f --> v["Verify as a user would"]
```

In the commands, `X` is the name of the object. Add `-n <namespace>` where needed. "Events" means the lines at the end of `kubectl describe`, which are kept for about an hour.

## Pod start

See [[pods]] and [[probes-and-lifecycle]].

| Symptom as seen | Likely causes | Command that proves it | Fix |
|---|---|---|---|
| `Pending`, no node assigned | not enough room, a taint, affinity, or an unbound volume | `kubectl describe pod X` (read `FailedScheduling`) | see the Scheduling and Storage tables |
| no pod at all, Deployment shows `0/3` | quota, Pod Security or a webhook refused it | `kubectl describe rs` | free quota or make the pod comply |
| `ContainerCreating` for minutes | volume cannot mount, missing ConfigMap volume, node network not ready | `kubectl describe pod X` | fix the volume or object; check the network plugin |
| `Init:0/1` or `Init:CrashLoopBackOff` | an init container waits or fails | `kubectl logs X -c <init-name>` | fix what it waits for |
| `CrashLoopBackOff` | the program exits: bad config, missing variable, unreachable dependency | `kubectl logs X --previous` | fix the configuration or dependency |
| `CrashLoopBackOff` with a clean log, exit 143 | a failing liveness probe restarts a healthy app | `kubectl describe pod X` (`Liveness probe failed`) | correct the probe; add a startup probe |
| `Completed` over and over | a server whose process ends with code 0 | `kubectl get pod X -o yaml` (`lastState`) | keep the process in the foreground, or use a Job |
| `RunContainerError`, `StartError` | the command does not exist or is not executable | events: `executable file not found` | fix `command`, `args` or the image |
| `Running` but `0/1` ready | readiness probe fails or app waits for a dependency | `kubectl describe pod X` (`Readiness probe failed`) | fix path, port or dependency |
| `Terminating` for ever | a finalizer is not removed, or the node is gone | `kubectl get pod X -o jsonpath='{.metadata.finalizers}'` | repair the controller that owns the finalizer; remove it only as a last step |
| `Unknown` | the node stopped reporting | `kubectl get nodes` | see Nodes |

## Images

See [[containers]] and [[secrets-supply-chain]].

| Symptom as seen | Likely causes | Command that proves it | Fix |
|---|---|---|---|
| `ErrImagePull`, `ImagePullBackOff`, `not found` | wrong name or tag, tag deleted | events of `kubectl describe pod X` | use an existing tag, better a digest |
| `401 Unauthorized`, `denied` in pull events | no or wrong registry credentials | `kubectl get sa default -o yaml` (`imagePullSecrets`) | add a pull secret or node permission |
| `toomanyrequests` | registry rate limit | events | authenticate, or mirror the image |
| `i/o timeout` while pulling | node cannot reach the registry | test from the node | fix routing, proxy or firewall |
| `ErrImageNeverPull` | `imagePullPolicy: Never` and the node lacks the image | events | load the image or change the policy |
| `exec format error` in the log | image built for another CPU architecture | `kubectl get node -o wide`, inspect the image | build for the node's architecture |
| new code does not appear | the same tag was pushed again and the node has the old one | compare `imageID` in `kubectl get pod X -o yaml` | never reuse tags |

## Configuration

See [[config]].

| Symptom as seen | Likely causes | Command that proves it | Fix |
|---|---|---|---|
| `CreateContainerConfigError` | Secret, ConfigMap or key is missing | `kubectl describe pod X` | create it; the pod then starts by itself |
| changed a ConfigMap, app behaves the same | environment variables are read at start only | `kubectl exec X -- env` | `kubectl rollout restart deploy/X` |
| mounted file did not change | updates take a minute; `subPath` mounts never update | `kubectl exec X -- cat <path>` | avoid `subPath`, or restart |
| `password authentication failed` with the "right" password | trailing newline in the Secret value | `kubectl get secret X -o jsonpath='{.data.password}'` then decode | create it with `--from-literal` |
| `read-only file system` in the log | `readOnlyRootFilesystem`, or writing into a ConfigMap mount | `kubectl get pod X -o yaml` | mount an `emptyDir` for writable paths |
| a manual change disappeared | GitOps or the next release put the old value back | `kubectl get deploy X -o yaml --show-managed-fields` | change it at the source |
| `permission denied` on a file | the container user may not read it | `kubectl exec X -- id` | set `fsGroup` or file mode |

## Resources

See [[resources]] and [[performance-capacity]].

| Symptom as seen | Likely causes | Command that proves it | Fix |
|---|---|---|---|
| `OOMKilled`, exit code 137 | memory limit too low, or a leak | `kubectl describe pod X` (`Last State`) | raise the limit; find the leak |
| exit 137 with reason `Error` | killed by memory limit (some setups) or by the end of the grace period | events and memory graph | limit or shutdown handling |
| latency spikes, low average CPU | CPU limit throttling | throttled periods metric | raise or remove the CPU limit |
| `Evicted`, `The node was low on resource` | node ran short; this pod used more than it requested | `kubectl describe pod X` | set honest requests; free the node |
| `exceeded quota` | namespace ResourceQuota is full | `kubectl describe quota` | free or raise the quota |
| `must specify limits.memory` | a quota requires it and the pod declares none | `kubectl describe quota` | declare it, or add a LimitRange |
| `maximum memory usage per Container is ...` | a LimitRange forbids the size | `kubectl describe limitrange` | lower the value |

## Scheduling

See [[scheduling]] and [[autoscaling]].

| Symptom as seen | Likely causes | Command that proves it | Fix |
|---|---|---|---|
| `Insufficient cpu` / `Insufficient memory` | requests exceed free allocatable | `kubectl describe node` (`Allocated resources`) | lower requests, add nodes |
| `Too many pods` | node's pod limit reached | `kubectl describe node` | more nodes, or a higher limit |
| `had untolerated taint` | node reserved or unhealthy | `kubectl describe node` (`Taints`) | add a toleration or fix the node |
| `didn't match Pod's node affinity/selector` | no node has the label | `kubectl get nodes --show-labels` | label a node or relax the rule |
| `didn't match pod anti-affinity rules` | more replicas than separate nodes | `kubectl get pods -o wide` | make the rule preferred, or add nodes |
| `didn't match pod topology spread constraints` | a zone is full or missing | `kubectl get nodes -L topology.kubernetes.io/zone` | add capacity there, or `ScheduleAnyway` |
| `node(s) were unschedulable` | cordoned and forgotten | `kubectl get nodes` | `kubectl uncordon` |
| lower-priority pods vanish | preemption by a higher PriorityClass | events `Preempted` | add capacity or review priorities |

## Storage

See [[storage]] and [[data-services]].

| Symptom as seen | Likely causes | Command that proves it | Fix |
|---|---|---|---|
| PVC `Pending` | no default StorageClass, wrong class name, or waiting for the first pod | `kubectl describe pvc X` | set the class; `WaitForFirstConsumer` is normal until a pod exists |
| `pod has unbound immediate PersistentVolumeClaims` | the claim above | `kubectl get pvc` | fix the claim |
| `Multi-Attach error` | a single-node volume is still attached to the old node | events | wait, or confirm the old node is off and remove its attachment |
| `volume node affinity conflict` | volume lives in a zone with no usable node | `kubectl get pv -o yaml` (`nodeAffinity`) | add a node in that zone, or restore elsewhere |
| `No space left on device` | volume full | `kubectl exec X -- df -h` | expand the claim (if the class allows), clean up |
| data gone after a restart | written outside the volume, or `emptyDir` | check `volumeMounts` | mount a PVC at the real data path; restore |
| StatefulSet update stuck on one pod | that pod is not ready, and updates go one at a time | `kubectl rollout status sts/X` | fix the template, then delete the broken pod |
| `Forbidden: updates to statefulset spec` | `volumeClaimTemplates` cannot be changed | the error text | recreate the StatefulSet with `--cascade=orphan`, resize claims directly |

## Networking and DNS

See [[networking-basics]], [[network-policy]] and [[services|Services and DNS]].

| Symptom as seen | Likely causes | Command that proves it | Fix |
|---|---|---|---|
| `bad address` / `no such host` | wrong name or namespace | `kubectl exec X -- nslookup <name>` | use `name.namespace` |
| every lookup fails in one namespace | egress policy blocks DNS | `kubectl get netpol` | allow UDP and TCP 53 to cluster DNS |
| lookups fail now and then, delays of 5 s | DNS overloaded, or packet loss | DNS server metrics and logs | more DNS replicas, a node-local cache |
| connection times out | NetworkPolicy, firewall, or dead node | `kubectl get netpol`, then test pod to pod | allow both directions that are needed |
| a policy seems to do nothing | the network plugin does not enforce NetworkPolicy | test a connection that should fail | use a plugin that enforces it |
| `connection refused` to a pod IP | app not listening there or bound to `127.0.0.1` | `kubectl exec X -- netstat -tln` | listen on `0.0.0.0` |
| pods on one node cannot reach others | network plugin agent broken on that node | `kubectl get pods -n kube-system -o wide` | restart or repair the agent |
| long connections drop at fixed intervals | idle timeout at a load balancer or proxy | note the exact interval | send keepalives, raise the timeout |

## Services and ingress

See [[services]], [[ingress-gateway]] and [[tls-certificates]].

| Symptom as seen | Likely causes | Command that proves it | Fix |
|---|---|---|---|
| Service refuses or times out, pods healthy | selector matches nothing | `kubectl get endpointslices -l kubernetes.io/service-name=X` | match the labels |
| endpoints empty, selector correct | no pod is ready | `kubectl get pods` | fix readiness |
| `connection refused` with endpoints present | wrong `targetPort` | `kubectl get endpointslices -o yaml` (`ports`) | use the container's port, by name |
| `LoadBalancer` stuck `<pending>` | no load balancer controller, or cloud quota | `kubectl describe svc X` | install or fix the controller |
| ingress returns 404 | no rule for this host or path, or wrong class | `kubectl describe ingress X` | fix host, path or `ingressClassName` |
| ingress returns 502 during releases | pods stop before they leave rotation | errors line up with rollouts | a short `preStop` pause and graceful shutdown |
| ingress returns 503 | backend Service has no ready endpoint | `kubectl get endpointslices` | fix the backend |
| 504 after exactly 60 s | proxy timeout shorter than the request | proxy logs | make it faster, or raise that timeout |
| `certificate has expired` or wrong name | renewal failed, wrong Secret or host | `kubectl describe certificate X` or check the served certificate | renew, fix the Secret, alert earlier |

## Rollouts

See [[deployments]], [[release-strategies]] and [[helm]].

| Symptom as seen | Likely causes | Command that proves it | Fix |
|---|---|---|---|
| `rollout status` hangs | new pods not ready | `kubectl get pods`, describe a new one | fix, or `kubectl rollout undo` |
| `ProgressDeadlineExceeded` | no progress for 10 minutes | `kubectl describe deploy X` | find why the new pods fail |
| `field is immutable` | changed a selector or Job template | the message names the field | delete and recreate that object |
| `another operation is in progress` (Helm) | an interrupted release | `helm history X` | roll back to the last good revision |
| applied, but nothing changed | wrong context, namespace or values key | `kubectl config current-context`, `helm get manifest X` | apply to the right place |
| errors on every release | no readiness probe, or no graceful shutdown | error rate next to rollout times | add both, keep `maxUnavailable: 0` |
| rollback did not help | the database schema or configuration changed too | compare what else changed | roll those back, or fix forward |

## RBAC and admission

See [[rbac]] and [[pod-security]].

| Symptom as seen | Likely causes | Command that proves it | Fix |
|---|---|---|---|
| `Unauthorized` (401) | token expired or wrong cluster | `kubectl config current-context` | get new credentials |
| `forbidden: User "..." cannot list resource` (403) | no role grants it | `kubectl auth can-i --list --as=<user>` | bind the smallest role; check the API group |
| `violates PodSecurity "restricted"` | pod asks for more than the namespace allows | the message lists each field | set the `securityContext` |
| `admission webhook "..." denied the request` | a policy engine refused it | the message | comply with the policy |
| `failed calling webhook` | the webhook service is down, so all creates fail | `kubectl get validatingwebhookconfigurations` | restore the webhook service; review its failure policy |
| `container has runAsNonRoot and image will run as root` | image user is root | events | set `runAsUser` or rebuild the image |

## Nodes

See [[cluster-operations]].

| Symptom as seen | Likely causes | Command that proves it | Fix |
|---|---|---|---|
| `NotReady` | kubelet or runtime stopped, network lost, machine dead | `kubectl describe node X`, then `journalctl -u kubelet` | restart the service or replace the node |
| `DiskPressure` | images, logs or `emptyDir` fill the disk | `df -h` and `df -i` on the node | clean up, set ephemeral storage limits, bigger disk |
| `MemoryPressure` | requests far below real use | `kubectl top pod -A` | raise requests, add nodes |
| `PIDPressure` | a process leak | `ps` on the node | restart the leaking pod, set a PID limit |
| drain never finishes | a budget allows no disruption | `kubectl get pdb -A` | add replicas or loosen the budget |

## Control plane

See [[architecture]] and [[cluster-operations]].

| Symptom as seen | Likely causes | Command that proves it | Fix |
|---|---|---|---|
| `connection to the server ... was refused` | API server down or wrong address | `kubectl config view --minify` | check the control plane pods on the node |
| `x509: certificate has expired` from kubectl | cluster certificates expired | `kubeadm certs check-expiration` | renew and restart the components |
| `x509: certificate signed by unknown authority` | cluster was rebuilt, old kubeconfig | compare the cluster entry | fetch a new kubeconfig |
| `etcdserver: request timed out` | slow disk or lost quorum | etcd logs and member list | faster disk; restore quorum |
| `etcdserver: mvcc: database space exceeded` | etcd is full and read-only | `etcdctl alarm list` | compact, defragment, disarm; find the object spammer |
| Deployments do not create pods, no errors | controller manager not running | `kubectl get pods -n kube-system` | restart it |
| new pods stay `Pending` with no events | scheduler not running | same | restart it |

## Autoscaling

See [[autoscaling]].

| Symptom as seen | Likely causes | Command that proves it | Fix |
|---|---|---|---|
| HPA target `<unknown>` | no metrics server, or no CPU request | `kubectl describe hpa X` | install metrics-server, set requests |
| replicas go up and down repeatedly | target too close to normal load | HPA events | lower the target, longer scale-down window |
| HPA at maximum, still slow | the bottleneck is elsewhere | dependency graphs | fix the dependency; do not raise the maximum blindly |
| scale-up helps only after minutes | new nodes and image pulls take time | event timestamps | more minimum replicas or spare capacity |
| node autoscaler adds nothing | the pod fits no node type, or the group is at its maximum | autoscaler logs | change the request or the group |

## Data stores

See [[data-services]].

| Symptom as seen | Likely causes | Command that proves it | Fix |
|---|---|---|---|
| `too many clients already` | pods x pool exceeds `max_connections` | count rows in `pg_stat_activity` | smaller pools, a pooler |
| `no pg_hba.conf entry for host` | the client's address or database is not allowed | the server log | add the right rule |
| queries hang, database CPU low | waiting on a lock | `pg_stat_activity` with `wait_event_type = 'Lock'` | end the blocker; set lock timeouts |
| `cannot execute INSERT in a read-only transaction` | connected to a standby | `SELECT pg_is_in_recovery();` | connect through the primary's Service |
| disk of the primary keeps growing | unused replication slot or failed WAL archiving | `pg_replication_slots`, `pg_stat_archiver` | drop the slot or repair archiving |
| `OOM command not allowed` (Valkey/Redis) | `maxmemory` reached with `noeviction` | `valkey-cli info memory` | more memory, expiry, or eviction |
| `READONLY You can't write against a read only replica` | client still uses the old primary | `valkey-cli info replication` | ask Sentinel for the primary; reconnect |
| keys disappear | eviction or an expiry | `valkey-cli info stats` (`evicted_keys`) | do not keep must-have data in a cache |

## When nothing matches

```mermaid
flowchart TD
  a["Symptom is not listed"] --> b["What changed just before?"]
  b --> c["Compare with a working copy:<br/>environment, revision, pod"]
  c --> d["Test layer by layer"]
  d --> e["Write down what you ruled out,<br/>then ask for help"]
```

Also check the causes that are not Kubernetes: a full disk, an expired certificate or token, a wrong clock, DNS, and a change somebody made by hand.

## Go deeper

- [Kubernetes failure stories](https://k8s.af/): a public collection, started by Henning Jacobs, of real outages told by the people who had them. Read a few and add the missing symptoms to your own list.
- [Post-mortems](https://github.com/danluu/post-mortems): Dan Luu's list of published incident reports, grouped by cause. Not only Kubernetes.
- [Pod lifecycle](https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/): the official meaning of every phase, state and restart rule behind the pod symptoms above.
- [Node-pressure eviction](https://kubernetes.io/docs/concepts/scheduling-eviction/node-pressure-eviction/): the official thresholds and the order in which pods are evicted.
- [Troubleshooting clusters](https://kubernetes.io/docs/tasks/debug/debug-cluster/): the official page for node and control plane faults and where their logs are.
- [Debugging nodes with crictl](https://kubernetes.io/docs/tasks/debug/debug-cluster/crictl/): how to look at containers on a node when the API cannot tell you enough.
