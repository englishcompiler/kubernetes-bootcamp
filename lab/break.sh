#!/usr/bin/env bash
# Breaks shop on purpose and does not say how.
#   ./break.sh            a random fault        ./break.sh 7       that fault
#   ./break.sh reveal     what was done         ./break.sh fix     put everything back
set -euo pipefail
cd "$(dirname "$0")"
export KUBECONFIG="$HOME/.kube/kind-shop.conf"
[ "$(kubectl config current-context)" = kind-shop ] || { echo "not kind-shop, stopping"; exit 1; }
STATE="$HOME/.kube/shop-drill"
k() { kubectl -n shop "$@" >/dev/null; }
COUNT=12

fault() {
  case $1 in
  1) k patch svc shop-api --type merge -p '{"spec":{"selector":{"app.kubernetes.io/name":"shop-apl"}}}' ;;
  2) k patch svc shop-api --type json -p '[{"op":"replace","path":"/spec/ports/0/targetPort","value":9090}]' ;;
  3) k delete netpol uses-queue-out; k rollout restart deploy/shop-worker ;;
  4) k patch secret shop-db --type merge -p '{"stringData":{"DATABASE_URL":"postgres://shop:wrong@postgres:5432/shop?sslmode=disable"}}'
     k delete pod -l app.kubernetes.io/name=shop-api --wait=false ;;
  5) kubectl label ns shop shop.local/routes- >/dev/null ;;
  6) k delete cnp shop-edge-gateway ;;
  7) k patch cm shop-api --type merge -p '{"data":{"DB_MAX_CONNS":"five"}}'; k delete pod -l app.kubernetes.io/name=shop-api --wait=false ;;
  8) k scale deploy/shop-worker --replicas=0 ;;
  9) k delete netpol allow-dns; k delete pod -l app.kubernetes.io/name=shop-edge --wait=false ;;
  10) k patch quota quota --type merge -p '{"spec":{"hard":{"pods":"1"}}}'; k delete pod -l app.kubernetes.io/name=shop-api --wait=false ;;
  11) kubectl -n shop exec redis-0 -- redis-cli config set maxmemory 1kb >/dev/null ;;
  12) k patch cm shop-edge --type merge -p '{"data":{"RATE_PER_MINUTE":"0"}}'; k rollout restart deploy/shop-edge ;;
  *) echo "there are $COUNT faults"; exit 2 ;;
  esac
}
answer() {
  case $1 in
  1) echo "The shop-api Service selects a label no pod has. It has no endpoints." ;;
  2) echo "The shop-api Service sends to port 9090. The container listens on 8080." ;;
  3) echo "The policy that lets pods reach Redis is gone. The API stores the order, then hangs while queueing it. The caller gives up and may try again: now there are two orders." ;;
  4) echo "The database password in Secret shop-db is wrong, and the API pods were restarted onto it." ;;
  5) echo "The namespace lost the label the Gateway asks for, so its route is no longer accepted." ;;
  6) echo "The Cilium policy that admits the Gateway's proxy to shop-edge is gone." ;;
  7) echo "The setting DB_MAX_CONNS is the word 'five'. The API stops at start; its last log line names the setting." ;;
  8) echo "The worker runs zero copies. Nothing is broken, nothing is working." ;;
  9) echo "The policy that allows DNS is gone. Names no longer resolve in the namespace." ;;
  10) echo "The quota allows 1 pod. Deleted pods cannot be created again; the ReplicaSet's events say so." ;;
  11) echo "Redis is over its memory limit and refuses writes. The API answers 201 and logs 'order stored but not queued'." ;;
  12) echo "The edge's limit is 0 requests a minute. Every caller gets 429." ;;
  esac
}

case "${1:-random}" in
fix)
  kubectl apply -f platform/01-namespace.yaml -f platform/02-postgres.yaml -f platform/03-redis.yaml >/dev/null
  pw=$(kubectl -n shop get secret shop-db -o jsonpath='{.data.POSTGRES_PASSWORD}' | base64 -d)
  k patch secret shop-db --type merge -p "{\"stringData\":{\"DATABASE_URL\":\"postgres://shop:$pw@postgres:5432/shop?sslmode=disable\"}}"
  kubectl -n shop exec redis-0 -- redis-cli config set maxmemory 64mb >/dev/null
  # Helm 4 will not overwrite fields kubectl changed unless told to take them back.
  # The API goes first and alone because its migrate hook needs a free quota slot.
  for s in api worker edge; do
    helm upgrade --install shop-$s chart -n shop -f env/shop-$s.yaml --server-side=true --force-conflicts >/dev/null
  done
  for s in api worker edge; do k rollout restart deploy/shop-$s; done
  for s in api worker edge; do k rollout status deploy/shop-$s --timeout=90s; done
  rm -f "$STATE"; echo "everything put back" ;;
reveal) [ -f "$STATE" ] && answer "$(cat "$STATE")" || echo "nothing is broken by this script" ;;
random) n=$((RANDOM % COUNT + 1)); fault $n; echo $n >"$STATE"; echo "Something is broken. Start the clock: 8 minutes. ./check.sh shows where it stops." ;;
*) fault "$1"; echo "$1" >"$STATE"; echo "Fault $1 is in. ./check.sh shows where it stops." ;;
esac
