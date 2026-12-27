#!/usr/bin/env bash
# Creates a kind cluster (in Docker Desktop) for the KEDA lab and installs KEDA.
set -euo pipefail
cd "$(dirname "$0")"
export KUBECONFIG="$HOME/.kube/keda-lab.conf"

kind create cluster --name keda-lab \
  --image kindest/node:v1.36.4@sha256:099e049362a1526b2db71494e1947aae99bd16290d7c895f2b7ea312e3cbfaed

helm repo add kedacore https://kedacore.github.io/charts
helm repo update kedacore
helm install keda kedacore/keda --namespace keda --create-namespace \
  --version 2.21.2 -f values.yaml --wait

echo "Now run:  export KUBECONFIG=$KUBECONFIG"
