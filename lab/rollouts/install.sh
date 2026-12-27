#!/usr/bin/env bash
# Creates a kind cluster called "rollouts" with Envoy Gateway, Prometheus and
# Argo Rollouts with the Gateway API plugin. Safe to run again.
set -euo pipefail
cd "$(dirname "$0")"

ROLLOUTS_CHART="2.44.2"
PROMETHEUS_CHART="31.3.1"
ENVOY_GATEWAY="v1.10.1"
PLUGIN="v0.18.0"
export KUBECONFIG="$HOME/.kube/kind-rollouts.conf"

case "$(uname -m)" in
  arm64 | aarch64) arch=arm64 ;;
  *) arch=amd64 ;;
esac

if ! kind get clusters | grep -qx rollouts; then
  kind create cluster --config kind.yaml --kubeconfig "$KUBECONFIG"
else
  kind export kubeconfig --name rollouts --kubeconfig "$KUBECONFIG"
fi

helm upgrade --install eg oci://docker.io/envoyproxy/gateway-helm --version "$ENVOY_GATEWAY" \
  --namespace envoy-gateway-system --create-namespace --wait
kubectl apply -f platform/gateway.yaml

helm upgrade --install prometheus prometheus \
  --repo https://prometheus-community.github.io/helm-charts --version "$PROMETHEUS_CHART" \
  --namespace monitoring --create-namespace -f values-prometheus.yaml --wait

helm upgrade --install argo-rollouts argo-rollouts \
  --repo https://argoproj.github.io/argo-helm --version "$ROLLOUTS_CHART" \
  --namespace argo-rollouts --create-namespace -f values-rollouts.yaml \
  --set "controller.trafficRouterPlugins[0].location=https://github.com/argoproj-labs/rollouts-plugin-trafficrouter-gatewayapi/releases/download/$PLUGIN/gatewayapi-plugin-linux-$arch" \
  --set "controller.trafficRouterPlugins[0].name=argoproj-labs/gatewayAPI" \
  --wait

printf '\nUse this cluster with:  export KUBECONFIG="%s"\nThen:                   kubectl apply -f app/\n' "$KUBECONFIG"
