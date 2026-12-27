# Argo Rollouts lab

Files for the chapter "Progressive delivery with Argo Rollouts". Run them on
your own machine with Docker Desktop and kind. Checked against Argo Rollouts
1.11.0 (chart 2.44.2), Gateway API plugin 0.18.0, Envoy Gateway 1.10.1 and the
Prometheus chart 31.3.1. The app is `podinfo` 7.1.0.

You also need `helm`, `kubectl`, `curl` and the `kubectl argo rollouts` plugin.

## What each file is

| Path | What it is |
|---|---|
| `kind.yaml` | a two-node kind cluster called `rollouts` |
| `install.sh` | creates the cluster and installs the three components |
| `values-rollouts.yaml` | registers the Gateway API plugin |
| `values-prometheus.yaml` | a Prometheus server only, scraping every 15 s |
| `platform/gateway.yaml` | the GatewayClass and Gateway `shop` |
| `app/services.yaml` | stable and canary Services, and the HTTPRoute |
| `app/analysis.yaml` | the success-rate AnalysisTemplate |
| `app/rollout.yaml` | version 1 of the Rollout |
| `good-release.yaml`, `bad-release.yaml` | two new versions to release |
| `bluegreen.yaml` | a blue-green example on its own |

## Order

1. `./install.sh`, then `export KUBECONFIG="$HOME/.kube/kind-rollouts.conf"`.
2. `kubectl apply -f app/` and wait: `kubectl argo rollouts status api`.
3. In one terminal, open a way in:

   ```sh
   kubectl -n envoy-gateway-system port-forward \
     "$(kubectl -n envoy-gateway-system get svc -l gateway.envoyproxy.io/owning-gateway-name=shop -o name)" 8888:80
   ```

4. In another, send traffic (the analysis needs it):

   ```sh
   while true; do curl -s -o /dev/null -w '%{http_code} ' http://localhost:8888/; sleep 0.2; done
   ```

5. `kubectl apply -f bad-release.yaml`, then
   `kubectl argo rollouts get rollout api --watch`. It should abort.
6. `kubectl apply -f good-release.yaml`. It should finish.

Blue-green: `kubectl apply -f bluegreen.yaml`, then
`kubectl argo rollouts set image web web=nginx:1.31`,
`kubectl argo rollouts get rollout web`, `kubectl argo rollouts promote web`.

## Delete

```sh
kind delete cluster --name rollouts
rm -f "$HOME/.kube/kind-rollouts.conf"
```
