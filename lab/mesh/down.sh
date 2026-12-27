#!/usr/bin/env bash
# Deletes one practice cluster made by up.sh. It only ever deletes names that start with "mesh-".
#   ./down.sh istio | istio-sidecar | linkerd | cilium
set -euo pipefail
mesh=${1:?usage: ./down.sh istio|istio-sidecar|linkerd|cilium}
kind delete cluster --name "mesh-$mesh"
