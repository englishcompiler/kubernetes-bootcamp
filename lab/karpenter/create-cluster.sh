#!/usr/bin/env bash
# COSTS MONEY. Creates the IAM roles and the interruption queue (CloudFormation)
# and an EKS cluster with two small nodes for Karpenter itself (eksctl).
# Follows the "Getting Started" guide of Karpenter.
set -euo pipefail
cd "$(dirname "$0")"
# shellcheck source=env.sh
. ./env.sh

curl -fsSL "https://raw.githubusercontent.com/aws/karpenter-provider-aws/v${KARPENTER_VERSION}/website/content/en/preview/getting-started/getting-started-with-karpenter/cloudformation.yaml" -o cloudformation.yaml
aws cloudformation deploy \
  --stack-name "Karpenter-${CLUSTER_NAME}" \
  --template-file cloudformation.yaml \
  --capabilities CAPABILITY_NAMED_IAM \
  --parameter-overrides "ClusterName=${CLUSTER_NAME}"

policy() { echo "    - arn:aws:iam::${AWS_ACCOUNT_ID}:policy/KarpenterController$1-${CLUSTER_NAME}"; }

eksctl create cluster -f - <<YAML
apiVersion: eksctl.io/v1alpha5
kind: ClusterConfig
metadata:
  name: ${CLUSTER_NAME}
  region: ${AWS_DEFAULT_REGION}
  version: "${K8S_VERSION}"
  tags:
    karpenter.sh/discovery: ${CLUSTER_NAME}
iam:
  withOIDC: true
  podIdentityAssociations:
  - namespace: kube-system
    serviceAccountName: karpenter
    roleName: ${CLUSTER_NAME}-karpenter
    permissionPolicyARNs:
$(policy NodeLifecyclePolicy)
$(policy IAMIntegrationPolicy)
$(policy EKSIntegrationPolicy)
$(policy InterruptionPolicy)
$(policy ResourceDiscoveryPolicy)
$(policy ZonalShiftPolicy)
iamIdentityMappings:
- arn: "arn:aws:iam::${AWS_ACCOUNT_ID}:role/KarpenterNodeRole-${CLUSTER_NAME}"
  username: system:node:{{EC2PrivateDNSName}}
  groups:
  - system:bootstrappers
  - system:nodes
managedNodeGroups:
- name: ${CLUSTER_NAME}-ng
  instanceType: m5.large
  amiFamily: AmazonLinux2023
  desiredCapacity: 2
  minSize: 1
  maxSize: 3
addons:
- name: eks-pod-identity-agent
YAML
