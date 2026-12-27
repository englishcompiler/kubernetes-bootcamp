# Service mesh practice files

Used by the chapter "Service mesh and eBPF networking". Each mesh gets its own kind cluster on Docker Desktop. Run one at a time: give Docker Desktop at least 4 CPUs and 8 GB of memory.

Checked against (December 2026): Istio 1.32.2, Linkerd edge-26.12.5, Cilium 1.20.6, Gateway API 1.6.1 and 1.7.0, kind 0.33.

## Command-line tools

`kind`, `kubectl`, and the one for the mesh you try:

- `istioctl` 1.32.2: `curl -L https://istio.io/downloadIstio | ISTIO_VERSION=1.32.2 sh -`
- `linkerd`: `curl --proto '=https' --tlsv1.2 -sSfL https://run.linkerd.io/install-edge | LINKERD2_VERSION=edge-26.12.5 sh`
- `cilium` and `hubble`: `brew install cilium-cli hubble`, or see the Cilium documentation for other systems

## Files and the order to use them

1. `./up.sh istio|istio-sidecar|linkerd|cilium` creates the cluster (from `kind-mesh.yaml` or `kind-cilium.yaml`), installs the mesh and applies `demo.yaml`.
2. `./traffic.sh kind-mesh-<name>` sends 100 requests and counts the answers.
3. Then apply, one at a time, and send traffic after each:

| Mesh | Files |
|---|---|
| any | `route.yaml` (90/10 split with a Gateway API route; Istio ambient needs a waypoint first) |
| Istio ambient | `istio/peer-strict.yaml`, `istio/authz-l4.yaml`, then `istioctl waypoint apply -n shop --enroll-namespace --wait` and `istio/authz-l7.yaml` |
| Istio sidecar | `istio/sidecar-resilience.yaml` (instead of `route.yaml`), `istio/peer-strict.yaml` |
| Linkerd | `linkerd/route.yaml` (instead of `route.yaml`), `linkerd/policy.yaml` |
| Cilium | `route.yaml`, `cilium/l7-policy.yaml` |

4. `./down.sh <name>` deletes the cluster.

`up.sh` and `traffic.sh` always name the cluster's context, so they do not touch whatever your `kubectl` currently points at. When you apply a file by hand, pass `--context kind-mesh-<name>` too.
