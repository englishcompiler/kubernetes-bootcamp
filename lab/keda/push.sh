#!/usr/bin/env bash
# Puts jobs into the list. Usage: ./push.sh [number]   (default 100)
set -euo pipefail
count="${1:-100}"
[[ "$count" =~ ^[0-9]+$ ]] || { echo "Usage: $0 [number]" >&2; exit 1; }
export KUBECONFIG="${KUBECONFIG:-$HOME/.kube/keda-lab.conf}"
# shellcheck disable=SC2016  # the script runs inside the pod, so it must not expand here
kubectl --context kind-keda-lab -n keda-demo exec deploy/queue -- \
  sh -c 'i=1; while [ "$i" -le "$1" ]; do valkey-cli LPUSH jobs "job-$i" >/dev/null; i=$((i+1)); done; valkey-cli LLEN jobs' sh "$count"
