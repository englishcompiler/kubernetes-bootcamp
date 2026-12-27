#!/usr/bin/env bash
# Installs Karpenter and applies the NodeClass and the default NodePool.
set -euo pipefail
cd "$(dirname "$0")"
# shellcheck source=env.sh
. ./env.sh

aws iam create-service-linked-role --aws-service-name spot.amazonaws.com || true # once per account

helm registry logout public.ecr.aws || true
helm upgrade --install karpenter oci://public.ecr.aws/karpenter/karpenter \
  --version "${KARPENTER_VERSION}" --namespace kube-system \
  --set "settings.clusterName=${CLUSTER_NAME}" \
  --set "settings.interruptionQueue=${CLUSTER_NAME}" \
  --set controller.resources.requests.cpu=1 \
  --set controller.resources.requests.memory=1Gi \
  --set controller.resources.limits.cpu=1 \
  --set controller.resources.limits.memory=1Gi \
  --wait

# Pin the image: take the version of today's recommended Amazon Linux 2023 AMI.
image_id="$(aws ssm get-parameter --name "/aws/service/eks/optimized-ami/${K8S_VERSION}/amazon-linux-2023/x86_64/standard/recommended/image_id" --query Parameter.Value --output text)"
ami_version="$(aws ec2 describe-images --image-ids "$image_id" --query 'Images[0].Name' --output text | sed -E 's/^.*(v[0-9]+).*$/\1/')"
echo "Using al2023@${ami_version}"
sed "s/al2023@v20260101/al2023@${ami_version}/" nodeclass.yaml | kubectl apply -f -
kubectl apply -f nodepool-default.yaml
