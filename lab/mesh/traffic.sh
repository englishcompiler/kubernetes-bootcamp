#!/usr/bin/env bash
# Sends requests from a caller to the api Service and counts the answers.
#   ./traffic.sh <context> [count] [caller]
set -euo pipefail

ctx=${1:?usage: ./traffic.sh <context> [count] [caller]}
count=${2:-100}
caller=${3:-client}

kubectl --context "$ctx" -n shop exec "deploy/$caller" -- sh -c "
  i=0
  while [ \$i -lt $count ]; do
    curl -s -m 5 -o /tmp/body -w '%{http_code} ' http://api:9898/ || true
    grep -o 'api v[0-9]' /tmp/body || echo '-'
    rm -f /tmp/body
    i=\$((i+1))
  done" | sort | uniq -c
