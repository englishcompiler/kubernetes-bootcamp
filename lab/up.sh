#!/usr/bin/env bash
# Builds the whole shop system from nothing on a local kind cluster. Safe to run again.
# For a local lab only. Read it and understand each step before you lean on it:
# it is for getting back to a working lab quickly.
set -euo pipefail
cd "$(dirname "$0")"
# Docker Desktop by default. On Docker Engine for Linux: DOCKER_CONTEXT=default ./up.sh
export DOCKER_CONTEXT="${DOCKER_CONTEXT:-desktop-linux}" KUBECONFIG="$HOME/.kube/kind-shop.conf"
CILIUM=1.20.1 GWAPI=v1.6.1 METRICS=3.14.0
step() { printf '\n[%3ss] %s\n' "$SECONDS" "$*"; }

step "images (in the background) and the cluster"
builds=()
for s in edge api worker; do docker build -q --build-arg CMD=$s -t shop/$s:v1 app >/dev/null & builds+=($!); done
kind get clusters 2>/dev/null | grep -qx shop || kind create cluster --config cluster/kind-shop.yaml --kubeconfig "$KUBECONFIG"
[ "$(kubectl config current-context)" = kind-shop ] || { echo "wrong cluster: $(kubectl config current-context)"; exit 1; }

step "Gateway API kinds, then Cilium"
base=https://raw.githubusercontent.com/kubernetes-sigs/gateway-api/$GWAPI/config/crd
for f in standard/gateway.networking.k8s.io_{gatewayclasses,gateways,httproutes,grpcroutes,referencegrants} \
         experimental/gateway.networking.k8s.io_{tlsroutes,backendtlspolicies}; do
  kubectl apply --server-side --force-conflicts -f "$base/$f.yaml" >/dev/null
done
node_ip=$(docker inspect shop-control-plane -f '{{(index .NetworkSettings.Networks "kind").IPAddress}}')
helm upgrade --install cilium cilium --repo https://helm.cilium.io --version $CILIUM -n kube-system \
  -f cluster/cilium-values.yaml --set k8sServiceHost="$node_ip" --wait --timeout 8m >/dev/null
kubectl wait node --all --for=condition=Ready --timeout=3m

step "metrics-server, Gateway, the namespace and its fence"
helm upgrade --install metrics-server metrics-server --repo https://kubernetes-sigs.github.io/metrics-server \
  --version $METRICS -n kube-system --set 'args={--kubelet-insecure-tls}' >/dev/null
kubectl apply -f platform/00-gateway.yaml -f platform/01-namespace.yaml
if ! kubectl -n shop get secret shop-db >/dev/null 2>&1; then
  pw=$(openssl rand -hex 16)
  kubectl -n shop create secret generic shop-db --from-literal=POSTGRES_PASSWORD="$pw" \
    --from-literal=DATABASE_URL="postgres://shop:$pw@postgres:5432/shop?sslmode=disable"
fi
kubectl apply -f platform/02-postgres.yaml -f platform/03-redis.yaml

step "images into the node"
for p in "${builds[@]}"; do wait "$p"; done
kind load docker-image shop/edge:v1 shop/api:v1 shop/worker:v1 --name shop

step "database and queue ready, then the three services"
kubectl -n shop rollout status sts/postgres --timeout=4m
kubectl -n shop rollout status sts/redis --timeout=2m
for s in api worker edge; do
  helm upgrade --install shop-$s chart -n shop -f env/shop-$s.yaml --wait --timeout 3m >/dev/null && echo "shop-$s ok"
done
step "done: curl -H 'Host: shop.localhost' http://localhost:9088/api/orders/1"
