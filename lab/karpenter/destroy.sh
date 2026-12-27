#!/usr/bin/env bash
# Deletes the lab: Karpenter's nodes first (while Karpenter still runs), then
# the cluster, then the IAM roles and the queue.
set -euo pipefail
cd "$(dirname "$0")"
# shellcheck source=env.sh
. ./env.sh

printf 'This deletes the cluster %s in account %s. Type its name to go on: ' "$CLUSTER_NAME" "$AWS_ACCOUNT_ID"
read -r answer
[ "$answer" = "$CLUSTER_NAME" ] || { echo "Nothing deleted."; exit 1; }

kubectl delete deployment --all -n default --ignore-not-found
kubectl delete nodepools --all --ignore-not-found --timeout=15m
kubectl delete ec2nodeclasses --all --ignore-not-found --timeout=5m
helm uninstall karpenter -n kube-system
eksctl delete cluster --name "$CLUSTER_NAME" --wait
aws cloudformation delete-stack --stack-name "Karpenter-${CLUSTER_NAME}"
aws ec2 describe-launch-templates --filters "Name=tag:karpenter.k8s.aws/cluster,Values=${CLUSTER_NAME}" \
  --query 'LaunchTemplates[].LaunchTemplateName' --output text | tr '\t' '\n' |
  while read -r name; do
    [ -n "$name" ] && aws ec2 delete-launch-template --launch-template-name "$name"
  done

echo "Instances still tagged for this cluster (should be none):"
aws ec2 describe-instances \
  --filters "Name=tag:kubernetes.io/cluster/${CLUSTER_NAME},Values=owned" "Name=instance-state-name,Values=pending,running,stopping,stopped" \
  --query 'Reservations[].Instances[].InstanceId' --output text
