# Add-ons lab

Files for the chapter "The add-ons every cluster needs". They run on your own
machine on a `kind` cluster under Docker Desktop.

Checked against cert-manager v1.22.0, External Secrets Operator 3.0.0, Reloader
chart 2.2.21 and metrics-server chart 3.14.0.

## Order

```sh
./up.sh
export KUBECONFIG="$HOME/.kube/kind-addons.conf"
kubectl get certificate,externalsecret
kubectl top nodes
```

`up.sh` creates the cluster, installs the four add-ons, then applies
`certs/local-ca.yaml`, `secrets/fake-store.yaml` and `examples/web.yaml`.

## Files

| Path | What it is |
|---|---|
| `up.sh` | creates the cluster and installs everything; safe to run again |
| `values/` | Helm values: `metrics-server.yaml` (kind only), `reloader.yaml`, `external-dns.yaml` (AWS example, not installed by `up.sh`) |
| `certs/local-ca.yaml` | a private CA and one certificate |
| `certs/acme-issuers.yaml` | a public ACME issuer; needs a real domain, not applied |
| `secrets/fake-store.yaml` | External Secrets with the built-in test provider |
| `secrets/aws-store.yaml` | the store for AWS Secrets Manager; not applied |
| `examples/web.yaml` | a Deployment that Reloader restarts |
| `examples/vpa.yaml` | a VPA in recommendation mode; install the VPA first |
| `argocd/addons-appset.yaml` | the same add-ons as an Argo CD ApplicationSet; needs Argo CD and an AppProject `platform` |
| `argocd/renovate.json` | lets Renovate propose chart upgrades; goes in the root of the repository |

## Clean up

```sh
kind delete cluster --name addons
rm -f "$HOME/.kube/kind-addons.conf"
```
