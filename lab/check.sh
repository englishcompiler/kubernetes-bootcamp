#!/usr/bin/env bash
# Is shop healthy, seen from outside? Places one order and follows it until the worker is done.
# It tells you WHERE it stops, never why. Exit 0 = healthy.
set -uo pipefail
URL=${URL:-http://localhost:9088} HOST=${HOST:-shop.localhost} WAIT=${WAIT:-12}
ask() { curl -s -m 4 -H "Host: $HOST" -w '\n%{http_code}' "$@"; }
bad() { echo "FAIL  $*"; exit 1; }

r=$(ask "$URL/whoami");            code=${r##*$'\n'}
[ "$code" = 200 ] || bad "gateway -> edge: HTTP $code"
echo "ok    gateway -> edge"
r=$(ask -X POST "$URL/api/orders" -d '{"item":"check","qty":1}'); code=${r##*$'\n'}
[ "$code" = 201 ] || bad "edge -> api -> database: HTTP $code  $(head -1 <<<"$r" | cut -c1-120)"
id=$(sed -n 's/.*"id":\([0-9]*\).*/\1/p' <<<"$r")
echo "ok    edge -> api -> database (order $id)"
for _ in $(seq "$WAIT"); do
  case "$(ask "$URL/api/orders/$id")" in *'"status":"done"'*) echo "ok    queue -> worker -> database"; exit 0;; esac
  sleep 1
done
bad "queue -> worker: order $id still not done after ${WAIT}s"
