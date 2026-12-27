# Policy lab

Files for the chapter "Policy as code". They run on your own machine, on a
`kind` cluster under Docker Desktop. Use a throwaway cluster: several of these
policies refuse ordinary objects on purpose.

Checked against Kyverno v1.20.0 (chart 3.10.0) and Gatekeeper v3.24.0.

## Order (Kyverno)

```sh
kind create cluster --name policy
helm repo add kyverno https://kyverno.github.io/kyverno/
helm repo update
helm install kyverno kyverno/kyverno --version 3.10.0 -n kyverno --create-namespace -f kyverno-values.yaml --wait
kubectl apply -f kyverno/policy-exception.yaml
kubectl apply -f kyverno/generate-rbac.yaml
kubectl apply -f kyverno/
```

`verify-images.yaml` names an example registry and an example signer. Change both
before you expect it to pass.

## Order (Gatekeeper)

Use a separate cluster, or remove Kyverno first: two engines make errors hard to read.

```sh
helm repo add gatekeeper https://open-policy-agent.github.io/gatekeeper/charts
helm install gatekeeper gatekeeper/gatekeeper --version 3.24.0 -n gatekeeper-system --create-namespace --wait
kubectl apply -f gatekeeper/template-required-labels.yaml -f gatekeeper/template-replica-limit-cel.yaml
kubectl wait --for=condition=Established crd/k8srequiredlabels.constraints.gatekeeper.sh crd/k8smaxreplicas.constraints.gatekeeper.sh --timeout=60s
kubectl apply -f gatekeeper/constraint-team-label.yaml -f gatekeeper/constraint-replica-limit.yaml
kubectl apply -f gatekeeper/mutation-pull-policy.yaml
```

## Files

| Path | What it is |
|---|---|
| `kyverno-values.yaml` | replicas, and policy exceptions limited to one namespace |
| `kyverno/require-*.yaml`, `disallow-*.yaml`, `allowed-registries.yaml`, `replica-limit.yaml` | the starter rules |
| `kyverno/add-default-labels.yaml` | a mutating policy |
| `kyverno/generate-rbac.yaml`, `namespace-defaults.yaml` | default-deny network policy and quota for new team namespaces |
| `kyverno/verify-images.yaml` | cosign signature check |
| `kyverno/policy-exception.yaml` | one exception with an owner, a reason and an end date |
| `tests/` | `kyverno test` cases |
| `gatekeeper/` | templates, constraints, a mutator and a `gator verify` suite |
| `conftest/policy/` | the same ideas in plain Rego for CI |
| `ci.sh` | all the offline checks in one script |

## Clean up

```sh
kind delete cluster --name policy
```
