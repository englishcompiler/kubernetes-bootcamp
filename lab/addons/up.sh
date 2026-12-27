#!/usr/bin/env bash
# Installs a small set of add-ons on a kind cluster named "addons".
# Needs Docker Desktop, kind, kubectl and Helm 4. Downloads charts and images.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
export KUBECONFIG="$HOME/.kube/kind-addons.conf"   # your other clusters stay untouched

kind get clusters | grep -qx addons || kind create cluster --name addons --kubeconfig "$KUBECONFIG"

helm upgrade --install cert-manager oci://quay.io/jetstack/charts/cert-manager --version v1.22.0 \
  -n cert-manager --create-namespace --set crds.enabled=true --wait

helm upgrade --install external-secrets external-secrets --repo https://charts.external-secrets.io \
  --version 3.0.0 -n external-secrets --create-namespace --wait

helm upgrade --install reloader reloader --repo https://stakater.github.io/stakater-charts \
  --version 2.2.21 -n reloader --create-namespace -f "$here/values/reloader.yaml" --wait

helm upgrade --install metrics-server metrics-server --repo https://kubernetes-sigs.github.io/metrics-server \
  --version 3.14.0 -n kube-system -f "$here/values/metrics-server.yaml" --wait

kubectl apply -f "$here/certs/local-ca.yaml"
kubectl apply -f "$here/secrets/fake-store.yaml"
kubectl apply -f "$here/examples/web.yaml"

echo "Ready. Use: export KUBECONFIG=$KUBECONFIG"
