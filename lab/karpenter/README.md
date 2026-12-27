# Karpenter on EKS

> **Warning: this costs money.** An EKS control plane, two EC2 machines, a NAT
> gateway and every node Karpenter launches are billed by the hour. Use a
> sandbox account, set a budget alert first, and run `destroy.sh` the same day.
> The course's checks never run these files.

Follows the official guide:
<https://karpenter.sh/docs/getting-started/getting-started-with-karpenter/>.
Written for Karpenter 1.16.0 and Kubernetes 1.36.

## You need

AWS CLI (signed in), `eksctl`, `kubectl`, Helm, `bash`, `curl`.

## Order

```sh
export LAB_ACCOUNT_ID=<your sandbox account id>
./create-cluster.sh                  # roles, queue, cluster (about 20 minutes)
./install.sh                         # Karpenter, NodeClass, default NodePool
. ./env.sh                           # for your own kubectl commands
kubectl apply -f inflate.yaml
kubectl scale deployment inflate --replicas=5
kubectl get nodeclaims -w
./destroy.sh                         # when you finish
```

## Files

| File | What it is |
|---|---|
| `env.sh` | region, names, a separate kubeconfig, and a check of the AWS account |
| `create-cluster.sh` | CloudFormation stack and `eksctl` cluster with Pod Identity |
| `install.sh` | Helm install; pins the current AMI version into the NodeClass |
| `nodeclass.yaml` | the `EC2NodeClass` of the chapter |
| `nodepool-default.yaml` | the `NodePool` of the chapter; change the zones to your region |
| `nodepools-extra.yaml` | optional GPU and team pools |
| `inflate.yaml` | test pods that ask for CPU |
| `headroom.yaml` | optional placeholder pods (cost money while they run) |
| `destroy.sh` | removes everything, Karpenter's nodes first |

If `destroy.sh` stops half way, check the EC2 console, the CloudFormation
console and the EKS console for leftovers before you walk away.
