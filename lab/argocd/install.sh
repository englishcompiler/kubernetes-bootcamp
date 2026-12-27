#!/usr/bin/env bash
# Creates a kind cluster called "gitops" and installs Argo CD with the chart.
# Run from this folder. Safe to run again.
set -euo pipefail
cd "$(dirname "$0")"

CHART_VERSION="10.20.14"
export KUBECONFIG="$HOME/.kube/kind-gitops.conf"

if ! kind get clusters | grep -qx gitops; then
  kind create cluster --config kind.yaml --kubeconfig "$KUBECONFIG"
else
  kind export kubeconfig --name gitops --kubeconfig "$KUBECONFIG"
fi

helm repo add argo https://argoproj.github.io/argo-helm --force-update
helm upgrade --install argocd argo/argo-cd --version "$CHART_VERSION" \
  --namespace argocd --create-namespace -f values.yaml --wait

cat <<MSG

Use this cluster with:  export KUBECONFIG="$KUBECONFIG"
Initial password:       kubectl -n argocd get secret argocd-initial-admin-secret -o jsonpath='{.data.password}' | base64 -d; echo
Open the UI:            kubectl -n argocd port-forward svc/argocd-server 8080:80   then http://localhost:8080
MSG
