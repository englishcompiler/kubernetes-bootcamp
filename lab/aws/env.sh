# shellcheck shell=bash
# Source this in every AWS lab terminal, from the lab folder:   . aws/env.sh
# This costs real money. Use a sandbox account that holds nothing else.
# It pins the profile and region, remembers the ids you create, and refuses the wrong account.
export AWS_PROFILE="${LAB_PROFILE-sandbox}" AWS_REGION=ap-south-1 AWS_DEFAULT_REGION=ap-south-1 AWS_PAGER=""
[ -n "$AWS_PROFILE" ] || unset AWS_PROFILE
export LAB=shop-lab
LAB_STATE="${LAB_STATE:-$HOME/.aws-shop-lab.env}"          # ids only, never a secret
touch "$LAB_STATE"; . "$LAB_STATE"

# save NAME value: remember an id for this and later terminals. Stops you when the value is empty.
save() {
  if [ -z "$2" ] || [ "$2" = None ] || [ "$2" = null ]; then echo "EMPTY $1: the command before failed. Stop and read its error." >&2; return 1; fi
  export "$1=$2"; { grep -v "^export $1=" "$LAB_STATE" || true; echo "export $1='$2'"; } > "$LAB_STATE.new"; mv "$LAB_STATE.new" "$LAB_STATE"; echo "$1=$2"
}
# tags TYPE NAME: every resource gets a Name and project=shop-lab, which is how destroy.sh finds it.
tags() { echo "ResourceType=$1,Tags=[{Key=Name,Value=$LAB-$2},{Key=project,Value=$LAB}]"; }
# guard: run before anything that creates or deletes. Set the number once: save LAB_ACCOUNT 123456789012
guard() {
  local a; a=$(aws sts get-caller-identity --query Account --output text) || return 1
  if [ "$a" = "${LAB_ACCOUNT:-unset}" ]; then echo "account $a, region $AWS_REGION: ok"; else echo "WRONG ACCOUNT $a (expected ${LAB_ACCOUNT:-unset}). Stop." >&2; return 1; fi
}
