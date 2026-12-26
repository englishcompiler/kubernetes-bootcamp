#!/usr/bin/env bash
# Deletes everything the AWS lab created, in the order AWS allows. Touches ids you saved with
# `save`, things inside that VPC, names that start with shop-lab, and the ECR repositories
# shop/edge, shop/api and shop/worker. Run it only in a sandbox account. Safe to run again.
set -uo pipefail
cd "$(dirname "$0")" || exit 1
. ./env.sh; guard || exit 1
echo "Deletes ALL of $LAB in this account: cluster, DATABASE, BUCKET with its files, images, network."
read -rp "Type $LAB to go on: " answer; [ "$answer" = "$LAB" ] || { echo "nothing deleted"; exit 1; }
step() { printf '\n[%4ss] %s\n' "$SECONDS" "$*"; }
# try: run it; "does not exist" is fine, anything else is shown and counted
FAILED=0
try() { local e; e=$("$@" 2>&1 >/dev/null) && return 0
  case "$e" in *NotFound*|*"not found"*|*"have a resource type"*|*NoSuch*|*"does not exist"*) return 0;; esac
  echo "  FAILED: ${*:1:5}: $(tail -1 <<<"$e" | cut -c1-200)"; FAILED=$((FAILED+1)); return 1; }
# gone: ask until the answer is empty, 5 minutes at most. The controllers need the nodes, so never go on too early
gone() { local what=$1 x end=$((SECONDS + ${GONE_LIMIT:-300})); shift
  while [ $SECONDS -lt $end ]; do
    if x=$("$@" 2>&1); then [ -z "$x" ] && return 0; else case "$x" in *"(NotFound)"*) return 0;; esac; fi
    sleep 5; done
  echo "  NOT GONE: $what: $(tail -1 <<<"$x" | cut -c1-160)"; FAILED=$((FAILED+1)); return 1; }
ids() { aws ec2 "$1" --filters "Name=vpc-id,Values=$VPC" "${@:3}" --query "$2" --output text; }

step "1 in the cluster: load balancer and disks are made by controllers, so let the controllers remove them"
K="$HOME/.kube/eks-shop.conf"
if aws eks describe-cluster --name $LAB >/dev/null 2>&1 && [ -f "$K" ]; then
  export KUBECONFIG="$K"
  case "$(kubectl config view --minify -o jsonpath='{.clusters[0].name}')" in
    *":cluster/$LAB")
      try kubectl delete gateway --all -n gateway-system --wait=false
      gone "the load balancer" kubectl --request-timeout=5s -n gateway-system get svc -o 'jsonpath={.items[?(@.spec.type=="LoadBalancer")].metadata.name}'
      try kubectl delete namespace shop --wait=false                         # its volume claims, and so the EBS disks
      gone "the namespace" kubectl --request-timeout=5s get namespace shop --ignore-not-found -o name
      gone "the disks" kubectl --request-timeout=5s get pv -o 'jsonpath={.items[*].metadata.name}' ;;
    *) echo "  $K does not point at $LAB. Fix that first."; exit 1 ;;
  esac
fi

step "2 nodes, then the control plane (10 to 20 minutes)"
if aws eks describe-nodegroup --cluster-name $LAB --nodegroup-name app >/dev/null 2>&1; then
  try aws eks delete-nodegroup --cluster-name $LAB --nodegroup-name app; try aws eks wait nodegroup-deleted --cluster-name $LAB --nodegroup-name app; fi
if aws eks describe-cluster --name $LAB >/dev/null 2>&1; then
  try aws eks delete-cluster --name $LAB; try aws eks wait cluster-deleted --name $LAB; fi

step "3 database, without a last snapshot"
for db in $LAB-restore $LAB; do                                              # a restored copy ($LAB-restore) bills as well
  aws rds describe-db-instances --db-instance-identifier $db >/dev/null 2>&1 || continue
  try aws rds delete-db-instance --db-instance-identifier $db --skip-final-snapshot --delete-automated-backups
  try aws rds wait db-instance-deleted --db-instance-identifier $db; done
try aws rds delete-db-subnet-group --db-subnet-group-name $LAB

if [ -n "${VPC:-}" ]; then
  owner=$(aws ec2 describe-vpcs --vpc-ids "$VPC" --query 'Vpcs[0].Tags[?Key==`project`]|[0].Value' --output text 2>/dev/null)
  if [ "$owner" = "$LAB" ]; then
    step "4 what is left in the network"
    for lb in $(aws elbv2 describe-load-balancers --query "LoadBalancers[?VpcId=='$VPC'].LoadBalancerArn" --output text); do try aws elbv2 delete-load-balancer --load-balancer-arn "$lb"; done
    for tg in $(aws elbv2 describe-target-groups --query "TargetGroups[?VpcId=='$VPC'].TargetGroupArn" --output text); do try aws elbv2 delete-target-group --target-group-arn "$tg"; done
    for n in $(aws ec2 describe-nat-gateways --filter "Name=vpc-id,Values=$VPC" "Name=state,Values=available,pending" --query 'NatGateways[].NatGatewayId' --output text); do
      try aws ec2 delete-nat-gateway --nat-gateway-id "$n"; try aws ec2 wait nat-gateway-deleted --nat-gateway-ids "$n"; done
    [ -n "${EIP:-}" ] && try aws ec2 release-address --allocation-id "$EIP"
    for e in $(ids describe-vpc-endpoints 'VpcEndpoints[].VpcEndpointId'); do try aws ec2 delete-vpc-endpoints --vpc-endpoint-ids "$e"; done
    for e in $(ids describe-network-interfaces 'NetworkInterfaces[?Status==`available`].NetworkInterfaceId'); do try aws ec2 delete-network-interface --network-interface-id "$e"; done
    # groups may name each other: first empty them all, then delete
    groups=$(ids describe-security-groups 'SecurityGroups[?GroupName!=`default`].GroupId')
    for g in $groups; do for r in $(aws ec2 describe-security-group-rules --filters "Name=group-id,Values=$g" --query 'SecurityGroupRules[?!IsEgress].SecurityGroupRuleId' --output text); do
      try aws ec2 revoke-security-group-ingress --group-id "$g" --security-group-rule-ids "$r"; done; done
    for g in $groups; do try aws ec2 delete-security-group --group-id "$g"; done
    for s in $(ids describe-subnets 'Subnets[].SubnetId'); do try aws ec2 delete-subnet --subnet-id "$s"; done
    for t in ${RT_public:-} ${RT_private:-} ${RT_db:-}; do
      for x in $(aws ec2 describe-route-tables --route-table-ids "$t" --query 'RouteTables[].Associations[?!Main].RouteTableAssociationId' --output text 2>/dev/null); do try aws ec2 disassociate-route-table --association-id "$x"; done
      try aws ec2 delete-route-table --route-table-id "$t"; done
    [ -n "${IGW:-}" ] && { try aws ec2 detach-internet-gateway --internet-gateway-id "$IGW" --vpc-id "$VPC"; try aws ec2 delete-internet-gateway --internet-gateway-id "$IGW"; }
    try aws ec2 delete-vpc --vpc-id "$VPC"
  else echo "  VPC $VPC is gone or not tagged project=$LAB (tag: $owner): left alone"; fi
fi

step "5 images, bucket, roles"
for s in edge api worker; do try aws ecr delete-repository --repository-name shop/$s --force; done
if [ -n "${BUCKET:-}" ] && aws s3api head-bucket --bucket "$BUCKET" >/dev/null 2>&1; then try aws s3 rb "s3://$BUCKET" --force; fi
for r in cluster node lbc ebs api ops dev ci; do
  aws iam get-role --role-name $LAB-$r >/dev/null 2>&1 || continue
  for p in $(aws iam list-attached-role-policies --role-name $LAB-$r --query 'AttachedPolicies[].PolicyArn' --output text); do try aws iam detach-role-policy --role-name $LAB-$r --policy-arn "$p"; done
  for p in $(aws iam list-role-policies --role-name $LAB-$r --query 'PolicyNames[]' --output text); do try aws iam delete-role-policy --role-name $LAB-$r --policy-name "$p"; done
  try aws iam delete-role --role-name $LAB-$r
done
[ -n "${POL_LBC:-}" ] && try aws iam delete-policy --policy-arn "$POL_LBC"
try aws logs delete-log-group --log-group-name /aws/eks/$LAB/cluster

step "6 is anything left that costs money?"
left=$(aws ec2 describe-volumes --filters "Name=tag:kubernetes.io/cluster/$LAB,Values=owned" --query 'Volumes[].VolumeId' --output text
       aws ec2 describe-nat-gateways --filter "Name=tag:project,Values=$LAB" "Name=state,Values=available" --query 'NatGateways[].NatGatewayId' --output text
       aws ec2 describe-addresses --filters "Name=tag:project,Values=$LAB" --query 'Addresses[].AllocationId' --output text
       aws ec2 describe-vpcs --filters "Name=tag:project,Values=$LAB" --query 'Vpcs[].VpcId' --output text
       aws rds describe-db-instances --query "DBInstances[?starts_with(DBInstanceIdentifier,'$LAB')].DBInstanceIdentifier" --output text
       aws eks list-clusters --query "clusters[?@=='$LAB']" --output text)
left=$(tr -s ' \t\n' ' ' <<<"$left" | sed 's/^ *//; s/ *$//')
if [ -z "$left" ] && [ "$FAILED" = 0 ]; then
  echo "export LAB_ACCOUNT='$LAB_ACCOUNT'" > "$LAB_STATE"; echo "clean. Look at Billing tomorrow all the same."
else echo "NOT clean. Failed steps: $FAILED. Left: ${left:-nothing found}. Run me again; if it stays, look in the Console."; exit 1; fi
