# The shop lab

`shop` is a small sample system that you run on your own machine, on a one-node
`kind` cluster: three Go services (`edge`, `api`, `worker`), PostgreSQL and
Redis, behind a Gateway, fenced by NetworkPolicies and a quota, installed with
one Helm chart. You build it, check it, load it and break it.

**For a local lab only.** The settings favour a small machine and easy
inspection. Do not copy them into production.

```
client -> Gateway -> shop-edge -> shop-api -> PostgreSQL
                                     |            ^
                                     v            |
                                   Redis ----> shop-worker
```

## What you need

| Tool | Why |
|---|---|
| Docker Desktop (or Docker Engine on Linux), with about 4 GB of memory or more | runs the kind node |
| `kind`, `kubectl`, Helm 4 | cluster, client, installs (`break.sh fix` uses a Helm 4 option) |
| `curl`, `openssl`, `bash` | used by the scripts |
| Go 1.25 or newer (optional) | to run the tests of the services; the images build inside Docker |
| `k6` (optional) | for `load.js` |

The first run downloads images and charts, so it needs the internet.

## Quick start

```sh
./up.sh                 # Docker Desktop
DOCKER_CONTEXT=default ./up.sh    # Docker Engine on Linux
./check.sh              # three "ok" lines mean healthy
```

The scripts keep this cluster's access file in `~/.kube/kind-shop.conf`, so your
other clusters are not touched. To use `kubectl` yourself:

```sh
export KUBECONFIG="$HOME/.kube/kind-shop.conf"
kubectl -n shop get pods
```

The Gateway listens on `127.0.0.1:9088`:

```sh
curl -H 'Host: shop.localhost' http://localhost:9088/api/orders/1
```

## What each file is

| Path | What it is |
|---|---|
| `up.sh` | builds everything; safe to run again |
| `check.sh` | places an order and follows it; says where it stops |
| `break.sh` | puts one fault into the system, reveals it, repairs it |
| `load.js` | a k6 load test with a fixed arrival rate |
| `cluster/kind-shop.yaml` | the kind cluster: one node, no default network, two mapped ports |
| `cluster/cilium-values.yaml` | the network plugin and Gateway controller |
| `platform/00-gateway.yaml` | the Gateway, the way in |
| `platform/01-namespace.yaml` | namespace, quota, default limits, base network policies |
| `platform/02-postgres.yaml`, `03-redis.yaml` | database and queue, each with its own policies |
| `chart/` | one Helm chart that every service uses |
| `env/shop-*.yaml` | one values file per service |
| `app/` | the Go source and the Dockerfile |
| `drills/base.yaml` | a small web Deployment, Service and client pod for practising by hand |
| `aws/` | supporting files for the AWS part (read the warning below) |

## check.sh

```sh
./check.sh
URL=http://localhost:9088 HOST=shop.localhost WAIT=30 ./check.sh
```

It exits with 0 when an order is stored and the worker finishes it, and 1 with a
`FAIL` line that names the step where it stopped.

## break.sh

```sh
./break.sh          # a random fault
./break.sh 7        # fault number 7 (there are 12)
./break.sh reveal   # what was done
./break.sh fix      # put everything back
```

Find the cause with `check.sh` and `kubectl` before you use `reveal`.

## load.js

The edge allows each client 60 requests a minute, so lift that limit first.
Otherwise you only test the limiter and the thresholds fail with 429 answers.

```sh
export KUBECONFIG="$HOME/.kube/kind-shop.conf"
helm upgrade shop-edge chart -n shop -f env/shop-edge.yaml --set config.RATE_PER_MINUTE=10000000 --wait
k6 run load.js
RATE=35 FOR=30s PATH_='/api/debug/hold?ms=200' k6 run load.js
helm upgrade shop-edge chart -n shop -f env/shop-edge.yaml --wait    # the limit comes back
```

## Delete the cluster

```sh
kind delete cluster --name shop
rm -f "$HOME/.kube/kind-shop.conf" "$HOME/.kube/shop-drill"
```

## The aws/ folder

> **Warning: this costs money.** An EKS cluster, nodes, a NAT gateway, a load
> balancer and a database are billed by the hour, whether you use them or not.
> Use a separate sandbox account, set a budget alert first, and delete
> everything the same day.

The folder holds the files you apply while you build the system on EKS by hand.
It has no script that creates the AWS resources.

| File | What it is |
|---|---|
| `aws/env.sh` | source it in each terminal; pins profile and region, refuses the wrong account |
| `aws/destroy.sh` | deletes what the lab created, then looks for leftovers |
| `aws/policies/` | IAM trust and permission documents; replace `ACCOUNT` and `BUCKET` |
| `aws/cilium-values.yaml` | Cilium with VPC addresses for pods |
| `aws/storageclass.yaml` | encrypted gp3 disks |
| `aws/rbac.yaml` | what each group of people may do in the namespace |
| `aws/gateway.yaml` | the Gateway behind a network load balancer |
| `aws/rds-policy.yaml`, `aws/db-setup.yaml` | lets pods reach RDS; creates the application's login |
| `aws/files-check.yaml` | a throwaway pod that shows which IAM role a pod gets |

Run `aws/destroy.sh` when you finish. It asks you to type `shop-lab` first. It
also deletes the ECR repositories `shop/edge`, `shop/api` and `shop/worker`, so
never run it in an account where those names are used for anything else.
