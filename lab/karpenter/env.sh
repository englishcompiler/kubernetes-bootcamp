# shellcheck shell=bash
# Source this in every terminal of the lab:  . ./env.sh
# It keeps the lab in one region, one cluster name and its own kubeconfig file.
export CLUSTER_NAME=karpenter-lab
export AWS_DEFAULT_REGION="${AWS_DEFAULT_REGION:-eu-west-1}"
export KARPENTER_VERSION=1.16.0
export K8S_VERSION=1.36
export KUBECONFIG="$HOME/.kube/karpenter-lab.conf"

# Refuse to work in an account you did not name on purpose.
#   export LAB_ACCOUNT_ID=<your sandbox account id>
if [ -z "${LAB_ACCOUNT_ID:-}" ]; then
  echo "Set LAB_ACCOUNT_ID to the id of your sandbox account first." >&2
  return 1 2>/dev/null || exit 1
fi
actual="$(aws sts get-caller-identity --query Account --output text)"
if [ "$actual" != "$LAB_ACCOUNT_ID" ]; then
  echo "Wrong account: signed in to $actual, expected $LAB_ACCOUNT_ID." >&2
  return 1 2>/dev/null || exit 1
fi
export AWS_ACCOUNT_ID="$actual"
