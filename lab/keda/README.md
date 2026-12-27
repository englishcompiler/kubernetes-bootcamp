# KEDA on kind

Runs on your machine with Docker Desktop. It creates its own kind cluster,
`keda-lab`, with its own kubeconfig file, so other clusters are not touched.
Written for KEDA 2.21.2 and Kubernetes 1.36.

You need Docker Desktop, `kind`, `kubectl`, Helm and `bash`.

## Order

```sh
./kind-create.sh
export KUBECONFIG="$HOME/.kube/keda-lab.conf"
kubectl apply -f queue.yaml -f worker.yaml
kubectl apply -f scaledobject.yaml
./push.sh 100
kubectl -n keda-demo get deploy worker -w
kind delete cluster --name keda-lab        # when you finish
```

## Files

| File | What it is |
|---|---|
| `kind-create.sh` | the cluster and the KEDA Helm install |
| `values.yaml` | small resource requests for KEDA |
| `queue.yaml` | namespace, password Secret, Valkey, Service, `TriggerAuthentication` |
| `worker.yaml` | the consumer |
| `scaledobject.yaml` | 0 to 8 workers, 10 jobs each |
| `push.sh` | adds jobs to the list |
| `scaledjob.yaml` | a `ScaledJob` example to read and adapt (does not run as it is) |
| `http.yaml` | `InterceptorRoute` and `ScaledObject` for the HTTP add-on; needs the add-on and your own Service `preview` |
| `scalers/` | trigger examples for Kafka, RabbitMQ, SQS, Prometheus, cron, PostgreSQL, CPU. Copy the `triggers` into a `ScaledObject` and use your own addresses |
