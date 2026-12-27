#!/usr/bin/env bash
# Builds one practice cluster with one mesh and the demo system.
#   ./up.sh istio | istio-sidecar | linkerd | cilium
set -euo pipefail
cd "$(dirname "$0")"

mesh=${1:?usage: ./up.sh istio|istio-sidecar|linkerd|cilium}
cluster="mesh-$mesh"
ctx="kind-$cluster"
k() { kubectl --context "$ctx" "$@"; }

gw_url=https://github.com/kubernetes-sigs/gateway-api/releases/download

case "$mesh" in
istio | istio-sidecar)
  kind create cluster --name "$cluster" --config kind-mesh.yaml
  k apply --server-side -f "$gw_url/v1.7.0/experimental-install.yaml"
  if [ "$mesh" = istio ]; then
    istioctl --context "$ctx" install --set profile=ambient --skip-confirmation
    k apply -f demo.yaml
    k label namespace shop istio.io/dataplane-mode=ambient
  else
    istioctl --context "$ctx" install --set profile=minimal --skip-confirmation
    k create namespace shop
    k label namespace shop istio-injection=enabled
    k apply -f demo.yaml
  fi
  ;;
linkerd)
  # Linkerd 2.20 lists Kubernetes up to 1.35, so pin the node image.
  kind create cluster --name "$cluster" --config kind-mesh.yaml --image kindest/node:v1.35.8
  k apply --server-side -f "$gw_url/v1.6.1/standard-install.yaml"
  linkerd --context "$ctx" check --pre
  linkerd --context "$ctx" install --crds | k apply -f -
  linkerd --context "$ctx" install | k apply -f -
  linkerd --context "$ctx" check
  k create namespace shop
  k annotate namespace shop linkerd.io/inject=enabled
  k apply -f demo.yaml
  ;;
cilium)
  # Cilium 1.20 is tested up to Kubernetes 1.36, so pin the node image.
  kind create cluster --name "$cluster" --config kind-cilium.yaml --image kindest/node:v1.36.4
  k apply --server-side -f "$gw_url/v1.6.1/standard-install.yaml"
  cilium install --context "$ctx" --version 1.20.6 \
    --set ipam.mode=kubernetes \
    --set kubeProxyReplacement=true \
    --set k8sServiceHost="$cluster-control-plane" \
    --set k8sServicePort=6443 \
    --set gatewayAPI.enabled=true
  cilium status --context "$ctx" --wait
  cilium hubble enable --context "$ctx"
  cilium status --context "$ctx" --wait
  k apply -f demo.yaml
  ;;
*)
  echo "unknown mesh: $mesh" >&2
  exit 2
  ;;
esac

k -n shop rollout status deploy/api-v1 --timeout=300s
k -n shop rollout status deploy/api-v2 --timeout=300s
k -n shop rollout status deploy/client --timeout=300s
echo "Ready. Context: $ctx"
