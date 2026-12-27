# Argo CD lab

Files for the chapter "Argo CD in depth". Run them on your own machine with
Docker Desktop and kind. Checked against Argo CD 3.6.7 (chart 10.20.14).

## What each file is

| Path | What it is |
|---|---|
| `kind.yaml` | a three-node kind cluster called `gitops` |
| `values.yaml` | small chart values for a laptop |
| `values-ha.yaml` | the high-availability additions (three nodes) |
| `install.sh` | creates the cluster and installs Argo CD |
| `repo/` | a configuration repository: copy it into a Git repository of your own |
| `repo/bootstrap/` | the project and the root application, applied by hand once |
| `repo/argocd/` | the Applications the root application creates |
| `repo/apps/shop/` | base and overlays, with a PreSync and a PostSync hook |

## Order

1. `./install.sh`, then `export KUBECONFIG="$HOME/.kube/kind-gitops.conf"`.
2. Copy `repo/` into a new Git repository (the folder contents at its root).
   Replace `YOUR_USER` in every file with your user name, commit and push.
   A public repository needs no credentials.
3. `kubectl apply -f bootstrap/project.yaml`
4. `kubectl apply -f bootstrap/root.yaml`
5. `kubectl -n argocd get applications`

For HA: `helm upgrade argocd argo/argo-cd --version 10.20.14 -n argocd -f values.yaml -f values-ha.yaml --wait`

## Delete

```sh
kind delete cluster --name gitops
rm -f "$HOME/.kube/kind-gitops.conf"
```
