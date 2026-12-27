#!/usr/bin/env bash
# Checks the policies and the manifests before anything reaches a cluster.
# Usage: ./ci.sh <folder with rendered Kubernetes manifests>
# Needs: kubeconform, conftest, kyverno, gator.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
manifests="${1:?give the folder with the rendered manifests}"

echo "== 1. are the files valid Kubernetes?"
kubeconform -strict -ignore-missing-schemas -summary "$manifests"

echo "== 2. do the policies behave as intended?"
kyverno test "$here/tests"
gator verify "$here/gatekeeper/suite.yaml"

echo "== 3. do the manifests follow the rules?"
conftest test --policy "$here/conftest/policy" "$manifests"
kyverno apply "$here/kyverno/require-team-label.yaml" "$here/kyverno/disallow-latest.yaml" \
  --resource "$manifests"
