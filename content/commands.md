---
summary: Find the command for a job, and know whether you can try it in the browser cluster.
time: 20 min
---

This page is for looking things up. Each row says what you want, the command, and whether it works in this site's browser cluster (column **Browser**). Words in capitals, such as `POD` or `NODE`, are placeholders: put your own name there. The alias `k` for `kubectl` works too.

A few commands that only read, to try now:

```setup
title: Start with a clean cluster
text: This deletes everything in the browser cluster. Skip it if you want to keep your objects, because the commands below only read.
reset: true
```

```sh run
kubectl config current-context
kubectl get nodes -o wide
kubectl get namespaces
kubectl get pods -A
kubectl api-resources | head -n 15
kubectl explain pod.spec.containers.resources
```

Rows marked **no** need a real cluster, your own machine, or a tool the browser terminal does not have.

## Look around

Read first, change later.

| What you want | Command | Note | Browser |
|---|---|---|---|
| See the nodes | `kubectl get nodes -o wide` | Addresses, versions, container runtime. | yes |
| See pods here | `kubectl get pods -o wide` | `-o wide` adds IP and node. | yes |
| See pods everywhere | `kubectl get pods -A` | `-A` means all namespaces. | yes |
| See the usual objects at once | `kubectl get all` | Not really all: no ConfigMaps, Secrets or Ingresses. | yes |
| See several kinds | `kubectl get deploy,svc,cm,secret` | Comma-separated kinds. | yes |
| Filter by label | `kubectl get pods -l app=web` | Also `-l 'app in (web,api)'`. | yes |
| Show labels | `kubectl get pods --show-labels` | Selectors match these. | yes |
| Filter by field | `kubectl get pods --field-selector=status.phase=Running` | Filtered by the API server. | yes |
| Full details and events | `kubectl describe pod POD` | Read the Events at the bottom. | yes |
| The object as YAML | `kubectl get deploy web -o yaml` | Look at `status.conditions`. | yes |
| Recent events | `kubectl get events --sort-by=.lastTimestamp` | Events are kept for about an hour. | yes |
| Only warnings | `kubectl get events -A --field-selector=type=Warning` |  | yes |
| Events of one object | `kubectl events --for=deployment/web` |  | yes |
| Which kinds exist | `kubectl api-resources` | Short names and whether namespaced. | yes |
| Which API versions exist | `kubectl api-versions` |  | yes |
| Learn a field | `kubectl explain deployment.spec.strategy` | The reference, offline. | yes |
| All fields below a path | `kubectl explain pod.spec --recursive` |  | yes |
| Client and server versions | `kubectl version` |  | yes |
| Where the API server is | `kubectl cluster-info` |  | yes |
| Is the API server healthy | `kubectl get --raw '/readyz?verbose'` | One line per check. | yes |
| Watch changes live | `kubectl get pods -w` | Stop with Ctrl-C. | yes |

## Create and change

Prefer files in Git for anything you keep. Imperative commands are for learning and emergencies.

| What you want | Command | Note | Browser |
|---|---|---|---|
| Create a Deployment | `kubectl create deployment web --image=nginx:1.30 --replicas=2` |  | yes |
| Run one pod | `kubectl run client --image=busybox:1.37 -- sleep 3600` | A handy client for tests. | yes |
| Write YAML without creating | `kubectl create deployment web3 --image=nginx:1.30 --dry-run=client -o yaml` | The fastest way to start a file. | yes |
| Check a file on the server, change nothing | `kubectl apply -f web.yaml --dry-run=server` | Runs validation and admission. | yes |
| Create or update from a file | `kubectl apply -f web.yaml` |  | yes |
| Apply a whole folder | `kubectl apply -f k8s/` | Add `-R` for sub-folders. | yes |
| See what apply would change | `kubectl diff -f web.yaml` | Real clusters only. | no |
| Change a few fields | `kubectl patch deploy web -p '{"spec":{"replicas":2}}'` | The next `apply` of your file may undo it. | yes |
| Edit the live object | `kubectl edit deploy web` | Opens vi: `:wq` saves, `:q!` leaves. | yes |
| Add or change a label | `kubectl label pod POD tier=front --overwrite` |  | yes |
| Remove a label | `kubectl label pod POD tier-` | A trailing minus removes. | yes |
| Add an annotation | `kubectl annotate deploy web owner=team-shop --overwrite` |  | yes |
| Replace the object entirely | `kubectl replace --force -f web.yaml` | Deletes and creates: downtime. | yes |
| Delete what a file describes | `kubectl delete -f web.yaml` |  | yes |
| Delete by name | `kubectl delete pod POD` | A Deployment's pod comes back. | yes |
| Delete by label | `kubectl delete pods -l app=old` |  | yes |
| Force-delete a stuck pod | `kubectl delete pod POD --grace-period=0 --force` | Last resort: the process may still run on a lost node. | yes |
| Wait for a condition | `kubectl wait --for=condition=Ready pod/POD --timeout=60s` | Better than sleeping. | yes |
| Wait for a deletion | `kubectl wait --for=delete pod/POD --timeout=60s` |  | yes |

## Debug a pod

The order that usually works: `get`, `describe`, events, `logs`, `exec`.

| What you want | Command | Note | Browser |
|---|---|---|---|
| Logs | `kubectl logs POD` |  | yes |
| Last lines only | `kubectl logs POD --tail=50` |  | yes |
| Recent logs | `kubectl logs deploy/web --since=10m` | Picks one pod of the Deployment. | yes |
| Follow logs | `kubectl logs -f deploy/web` | Stop with Ctrl-C. | yes |
| Logs of all matching pods | `kubectl logs -l app=web --prefix` | `--prefix` shows which pod. | yes |
| Logs of one container | `kubectl logs POD -c CONTAINER` | Needed with sidecars and init containers. | yes |
| Logs of the crashed run | `kubectl logs POD --previous` | The most useful flag for crash loops. | no |
| Run a command inside | `kubectl exec POD -- env` | The image must contain the command. | yes |
| Open a shell | `kubectl exec -it POD -- sh` | Leave with `exit`. | yes |
| Attach a debug container | `kubectl debug -it POD --image=busybox:1.37 --target=web` | For images with no shell. | no |
| Debug a node | `kubectl debug node/NODE -it --image=busybox:1.37` | Needs rights to create such pods. | no |
| Copy a file out | `kubectl cp POD:/tmp/x ./x` | The image needs `tar`. | no |
| Reach a pod from your machine | `kubectl port-forward deploy/web 8080:80 &` | Stop with `kill %1`. | yes |
| A throwaway client | `kubectl run tmp --rm -it --image=busybox:1.37 -- sh` | Removed when you `exit`. | yes |
| Why did it stop | `kubectl get pod POD -o jsonpath='{.status.containerStatuses[0].lastState.terminated.reason}'` | Also read `exitCode`. | yes |
| Restart counts | `kubectl get pods --sort-by=.status.containerStatuses[0].restartCount` |  | yes |
| CPU and memory now | `kubectl top pod --containers` | Needs metrics-server. | no |

## Rollouts and scaling

| What you want | Command | Note | Browser |
|---|---|---|---|
| Watch a rollout | `kubectl rollout status deploy/web` | Exit code tells a script if it worked. | yes |
| Change the image | `kubectl set image deploy/web nginx=nginx:1.31` | The left side is the container name. | yes |
| Set a variable | `kubectl set env deploy/web LOG_LEVEL=debug` | Starts a rollout. | yes |
| Set requests and limits | `kubectl set resources deploy/web --requests=cpu=50m,memory=32Mi --limits=memory=64Mi` |  | yes |
| History | `kubectl rollout history deploy/web` |  | yes |
| One revision | `kubectl rollout history deploy/web --revision=2` |  | yes |
| Roll back | `kubectl rollout undo deploy/web` | To the previous revision. | yes |
| Roll back to a revision | `kubectl rollout undo deploy/web --to-revision=2` |  | yes |
| Restart all pods | `kubectl rollout restart deploy/web` | Rolling: no downtime if set up well. | yes |
| Pause, change, resume | `kubectl rollout pause deploy/web` | Then `kubectl rollout resume deploy/web`. | yes |
| Resume a paused rollout | `kubectl rollout resume deploy/web` |  | yes |
| Scale | `kubectl scale deploy web --replicas=3` |  | yes |
| Autoscale | `kubectl autoscale deploy web --min=2 --max=6 --cpu=70%` | The object is created here but does not scale: no metrics. | yes |
| See autoscalers | `kubectl get hpa` | `<unknown>` means no metrics or no requests. | yes |
| Run a CronJob now | `kubectl create job manual-1 --from=cronjob/tick` |  | yes |
| Pause a CronJob | `kubectl patch cronjob tick -p '{"spec":{"suspend":true}}'` |  | yes |

## Configuration

| What you want | Command | Note | Browser |
|---|---|---|---|
| ConfigMap from values | `kubectl create configmap app --from-literal=LOG_LEVEL=info` |  | yes |
| ConfigMap from a file | `kubectl create configmap files --from-file=web.yaml` | The key is the file name. | yes |
| ConfigMap from an env file | `kubectl create configmap fromenv --from-env-file=app.env` | One `KEY=value` per line. | yes |
| Secret from values | `kubectl create secret generic db --from-literal=PASSWORD=change-me` | It will be in your shell history. | yes |
| TLS Secret | `kubectl create secret tls web-tls --cert=tls.crt --key=tls.key` | Needs certificate files. | yes |
| Registry login Secret | `kubectl create secret docker-registry regcred --docker-server=registry.example.com --docker-username=ci --docker-password=change-me` | Referenced by `imagePullSecrets`. | yes |
| Read one Secret value | `kubectl get secret db -o jsonpath='{.data.PASSWORD}' \| base64 -d` | base64 is encoding, not encryption. | yes |
| Read a ConfigMap | `kubectl get configmap app -o yaml` |  | yes |
| Update a ConfigMap from a file | `kubectl create configmap files --from-file=web.yaml --dry-run=client -o yaml \| kubectl apply -f -` | Create or replace in one line. | yes |
| Make pods re-read config | `kubectl rollout restart deploy/web` | Environment variables are read only at start. | yes |
| What a pod really sees | `kubectl exec POD -- env` |  | yes |

## Networking

| What you want | Command | Note | Browser |
|---|---|---|---|
| Expose a Deployment | `kubectl expose deploy web --port=80 --target-port=80` | Makes a ClusterIP Service. | yes |
| NodePort Service | `kubectl expose deploy web --type=NodePort --name=web-np --port=80` | The browser cluster creates it but opens no node port. | yes |
| List Services | `kubectl get svc -o wide` | The selector is in the last column. | yes |
| Who is behind a Service | `kubectl get endpointslices -l kubernetes.io/service-name=web` | Empty means: selector or readiness. | yes |
| Resolve a name from a pod | `kubectl exec client -- nslookup web` |  | yes |
| Call a Service from a pod | `kubectl exec client -- wget -qO- -T 3 http://web` | A timeout often means NetworkPolicy. | yes |
| Test a TCP port | `kubectl exec client -- nc -z -w 3 web 80` | Exit code 0 means open. | yes |
| Call a Service from your terminal | `kubectl port-forward svc/web 8081:80 &` | Then `wget -qO- localhost:8081`. | yes |
| Pod addresses | `kubectl get pods -o wide` |  | yes |
| Ingresses | `kubectl get ingress -A` | They need a controller to do anything. | yes |
| Create an Ingress | `kubectl create ingress web --rule='shop.example.com/*=web:80'` | Created here, but nothing serves it. | yes |
| Gateways and routes | `kubectl get gateway,httproute -A` | Needs the Gateway API definitions installed. | no |
| NetworkPolicies | `kubectl get networkpolicy -A` |  | yes |
| Explain a policy | `kubectl describe networkpolicy NAME` |  | yes |

## Storage

| What you want | Command | Note | Browser |
|---|---|---|---|
| Claims | `kubectl get pvc` | `Pending` may only mean: no pod uses it yet. | yes |
| Volumes | `kubectl get pv` |  | yes |
| Storage classes | `kubectl get storageclass` | Read the binding mode and reclaim policy. | yes |
| Why is a claim pending | `kubectl describe pvc NAME` |  | yes |
| StatefulSets | `kubectl get statefulset` |  | yes |
| Grow a volume | `kubectl patch pvc NAME -p '{"spec":{"resources":{"requests":{"storage":"2Gi"}}}}'` | Only if the class allows expansion. Never shrinks. | yes |
| Keep a disk when the claim goes | `kubectl patch pv NAME -p '{"spec":{"persistentVolumeReclaimPolicy":"Retain"}}'` | Do this before risky work. | yes |

## Scheduling and nodes

| What you want | Command | Note | Browser |
|---|---|---|---|
| Node details and usage by requests | `kubectl describe node NODE` | See `Allocated resources`. | yes |
| Node labels | `kubectl get nodes --show-labels` |  | yes |
| Label a node | `kubectl label node NODE disk=ssd` |  | yes |
| Taint a node | `kubectl taint nodes NODE team=db:NoSchedule` | Only pods that tolerate it land there. | yes |
| Remove a taint | `kubectl taint nodes NODE team=db:NoSchedule-` |  | yes |
| Stop new pods on a node | `kubectl cordon NODE` |  | yes |
| Empty a node | `kubectl drain NODE --ignore-daemonsets --delete-emptydir-data --force` | Respects PodDisruptionBudgets. `--force` also removes pods with no owner. | yes |
| Allow scheduling again | `kubectl uncordon NODE` |  | yes |
| Pods on one node | `kubectl get pods -A --field-selector=spec.nodeName=NODE` |  | yes |
| Disruption budgets | `kubectl get pdb -A` | `ALLOWED DISRUPTIONS 0` will block a drain. | yes |
| Create a budget | `kubectl create pdb web --selector=app=web --min-available=1` |  | yes |
| Priority classes | `kubectl get priorityclass` |  | yes |
| Quotas and limits | `kubectl describe quota,limitrange` |  | yes |
| Create a quota | `kubectl create quota small --hard=pods=10` |  | yes |

## Access control

| What you want | Command | Note | Browser |
|---|---|---|---|
| Who am I | `kubectl auth whoami` |  | yes |
| Everything I may do here | `kubectl auth can-i --list` |  | yes |
| May I do one thing | `kubectl auth can-i create deployments` | In the browser cluster it never returns when the answer is no. | no |
| What may a ServiceAccount do | `kubectl auth can-i --list --as=system:serviceaccount:default:ci` |  | yes |
| Try an action as someone else | `kubectl get pods --as=system:serviceaccount:default:ci` | `Forbidden` proves the limit. | yes |
| Create a ServiceAccount | `kubectl create serviceaccount ci` |  | yes |
| Create a Role | `kubectl create role reader --verb=get,list,watch --resource=pods` |  | yes |
| Bind it | `kubectl create rolebinding reader --role=reader --serviceaccount=default:ci` |  | yes |
| Cluster-wide role | `kubectl create clusterrole node-reader --verb=get,list --resource=nodes` |  | yes |
| Bind cluster-wide | `kubectl create clusterrolebinding node-reader --clusterrole=node-reader --serviceaccount=default:ci` |  | yes |
| Short-lived token | `kubectl create token ci --duration=10m` | Treat it like a password. | yes |
| List bindings | `kubectl get rolebindings,clusterrolebindings -A -o wide` |  | yes |
| Enforce pod security on a namespace | `kubectl label ns NS pod-security.kubernetes.io/enforce=restricted` |  | yes |

## Output: jsonpath and custom columns

For scripts, ask for exactly the field you need.

| What you want | Command | Note | Browser |
|---|---|---|---|
| Names only | `kubectl get pods -o name` | Gives `pod/NAME` lines. | yes |
| JSON | `kubectl get pod POD -o json` |  | yes |
| One field | `kubectl get deploy web -o jsonpath='{.status.readyReplicas}'` |  | yes |
| One line per pod | `kubectl get pods -o jsonpath='{range .items[*]}{.metadata.name}{"\n"}{end}'` | `range` loops over a list. | yes |
| Name and image | `kubectl get pods -o jsonpath='{range .items[*]}{.metadata.name}{"\t"}{.spec.containers[*].image}{"\n"}{end}'` |  | yes |
| All images in use | `kubectl get pods -A -o jsonpath='{range .items[*]}{.spec.containers[*].image}{"\n"}{end}' \| sort \| uniq -c` |  | yes |
| Ready condition | `kubectl get pod POD -o jsonpath='{.status.conditions[?(@.type=="Ready")].status}'` | A filter inside a list. | yes |
| A key that contains dots | `kubectl get node NODE -o jsonpath='{.metadata.labels.kubernetes\.io/arch}'` | Escape the dot with a backslash. | yes |
| Your own table | `kubectl get pods -o custom-columns=NAME:.metadata.name,NODE:.spec.nodeName,IP:.status.podIP` |  | yes |
| Quality-of-service class | `kubectl get pods -o custom-columns=NAME:.metadata.name,QOS:.status.qosClass` |  | yes |
| Requests per pod | `kubectl get pods -o custom-columns='NAME:.metadata.name,CPU:.spec.containers[*].resources.requests.cpu,MEM:.spec.containers[*].resources.requests.memory'` |  | yes |
| Oldest first | `kubectl get pods --sort-by=.metadata.creationTimestamp` |  | yes |
| No header line | `kubectl get pods --no-headers` | Easy to count with `wc -l`. | yes |

## Namespaces and contexts

A context is a cluster, a user and a default namespace. Check it before you change anything.

| What you want | Command | Note | Browser |
|---|---|---|---|
| Current context | `kubectl config current-context` | Make this a habit. | yes |
| All contexts | `kubectl config get-contexts` |  | yes |
| Switch context | `kubectl config use-context NAME` |  | yes |
| Set the default namespace | `kubectl config set-context --current --namespace=staging` |  | yes |
| The kubeconfig without secrets | `kubectl config view --minify` | Secrets are redacted. | yes |
| List namespaces | `kubectl get ns` |  | yes |
| Create a namespace | `kubectl create namespace staging` |  | yes |
| One command in a namespace | `kubectl get pods -n kube-system` |  | yes |
| Delete a namespace | `kubectl delete ns NAME` | Deletes everything inside it. | yes |
| Use another kubeconfig file | `export KUBECONFIG=$HOME/.kube/shop.conf` | Keeps one terminal on one cluster. | no |

## Helm

[[helm]]. None of these run in the browser cluster.

| What you want | Command | Note | Browser |
|---|---|---|---|
| Add a chart repository | `helm repo add NAME URL` | Then `helm repo update`. | no |
| See a chart's settings | `helm show values REPO/CHART` |  | no |
| Check a chart | `helm lint ./chart` |  | no |
| Render without installing | `helm template shop ./chart -f values.yaml` | Always look before you apply. | no |
| Install or upgrade | `helm upgrade --install shop ./chart -n shop --create-namespace` | One command for both. | no |
| Install safely | `helm upgrade --install shop ./chart --wait --timeout 5m --rollback-on-failure` | Helm 3 calls the last flag `--atomic`. | no |
| List releases | `helm list -A` |  | no |
| State and history | `helm status shop && helm history shop` |  | no |
| What you passed | `helm get values shop` | `-a` includes defaults. | no |
| What should be in the cluster | `helm get manifest shop` |  | no |
| Roll back | `helm rollback shop 3` | 3 is a revision from `history`. | no |
| Remove | `helm uninstall shop` | Some objects, such as claims, may stay. | no |

## Kustomize

[[kustomize]]. Built into kubectl.

| What you want | Command | Note | Browser |
|---|---|---|---|
| Render a folder | `kubectl kustomize overlay/` | Shows the result, changes nothing. | yes |
| Apply a folder | `kubectl apply -k overlay/` |  | yes |
| Diff an overlay | `kubectl diff -k overlay/` |  | no |
| Delete what an overlay made | `kubectl delete -k overlay/` |  | yes |
| The standalone tool | `kustomize build overlay/` | Newer than the built-in one. | no |
| Set an image in the file | `kustomize edit set image shop/api=shop/api:1.4.0` | Common in pipelines. | no |

## Docker

On your machine. See [[containers]].

| What you want | Command | Note | Browser |
|---|---|---|---|
| Build an image | `docker build -t shop/api:1.0 .` |  | no |
| Build for two processor types | `docker buildx build --platform linux/amd64,linux/arm64 -t REG/shop/api:1.0 --push .` |  | no |
| Run a container | `docker run --rm -p 8080:8080 shop/api:1.0` |  | no |
| List containers | `docker ps -a` |  | no |
| Logs | `docker logs -f NAME` |  | no |
| Shell in a running container | `docker exec -it NAME sh` |  | no |
| Image settings | `docker image inspect shop/api:1.0` | User, entrypoint, command. | no |
| Layer sizes | `docker history shop/api:1.0` |  | no |
| Push | `docker push REG/shop/api:1.0` | Log in to the registry first. | no |
| Disk used | `docker system df` | `docker system prune` frees it. | no |
| Several containers together | `docker compose up -d` | `docker compose down` removes them. | no |

## kind

Local clusters in Docker, on your machine.

| What you want | Command | Note | Browser |
|---|---|---|---|
| Create a cluster | `kind create cluster --name shop` |  | no |
| Create with a config | `kind create cluster --name shop --config kind.yaml` | For several nodes. | no |
| List clusters | `kind get clusters` |  | no |
| Load a local image | `kind load docker-image shop/api:1.0 --name shop` | No registry needed. | no |
| Get the kubeconfig | `kind export kubeconfig --name shop` |  | no |
| Collect logs | `kind export logs ./logs --name shop` |  | no |
| Delete | `kind delete cluster --name shop` | All data in it is gone. | no |

## AWS and eksctl

On your machine, against an AWS account. Some create billable resources. See [[eks-networking]], [[eks-identity]] and [[eks-production]].

| What you want | Command | Note | Browser |
|---|---|---|---|
| Who am I in AWS | `aws sts get-caller-identity` | Run first, every session. | no |
| Sign in with single sign-on | `aws sso login --profile sandbox` |  | no |
| Write a kubeconfig for EKS | `aws eks update-kubeconfig --name shop --region eu-west-1` |  | no |
| Cluster settings | `aws eks describe-cluster --name shop` |  | no |
| Who may enter | `aws eks list-access-entries --cluster-name shop` |  | no |
| Pod roles | `aws eks list-pod-identity-associations --cluster-name shop` |  | no |
| Upgrade warnings | `aws eks list-insights --cluster-name shop` |  | no |
| Node group health | `aws eks describe-nodegroup --cluster-name shop --nodegroup-name system` |  | no |
| Free addresses per subnet | `aws ec2 describe-subnets --query 'Subnets[].[SubnetId,CidrBlock,AvailableIpAddressCount]' --output table` |  | no |
| Rules of a security group | `aws ec2 describe-security-group-rules --filters Name=group-id,Values=SG_ID` |  | no |
| Why targets are unhealthy | `aws elbv2 describe-target-health --target-group-arn TG_ARN` |  | no |
| Log in to the registry | `aws ecr get-login-password \| docker login --username AWS --password-stdin ACCOUNT.dkr.ecr.REGION.amazonaws.com` |  | no |
| Who changed something | `aws cloudtrail lookup-events --max-results 20` |  | no |
| Create a cluster | `eksctl create cluster -f cluster.yaml` | Billed by the hour. | no |
| Delete a cluster | `eksctl delete cluster -f cluster.yaml` | Delete load balancers and claims first. | no |

## Habits that save you

- Check the context and the namespace before any command that changes or deletes.
- Use `--dry-run=server` before applying a file you did not write.
- Keep what you want to keep in files, and apply the files. A `patch` or `edit` is lost at the next apply.
- When something fails, read `describe` and the events before you change anything.

See [[troubleshooting]] for the order of work and [[failure-catalogue]] for symptoms.

## Go deeper

- [kubectl quick reference](https://kubernetes.io/docs/reference/kubectl/quick-reference/): the official cheat sheet, including shell completion.
- [kubectl reference](https://kubernetes.io/docs/reference/kubectl/generated/): every command and flag, generated from the program itself.
- [JSONPath support](https://kubernetes.io/docs/reference/kubectl/jsonpath/): the official rules and examples for picking fields out of an answer.
- [kind quick start](https://kind.sigs.k8s.io/docs/user/quick-start/): the project's guide to every way of creating and configuring a local cluster.
- [K9s](https://k9scli.io/) and [stern](https://github.com/stern/stern): two open-source tools, a full-screen view of a cluster and a log tail across many pods.
