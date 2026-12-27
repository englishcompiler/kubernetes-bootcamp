---
summary: Know what each common cluster add-on does, how to check that it works, what breaks, and how to keep them all installed and up to date.
time: 150 min
skills: addons
---

A new cluster can run your Deployments, and not much more. It does not create DNS records, renew certificates, fetch passwords from a vault, back anything up or tell you that a workload is wasting money. Other controllers do those jobs. You install them, and from then on you own them.

This chapter is a map of those controllers, grouped by the job they do. For the main ones you see the problem, the mechanism, a manifest, a way to check it and the usual failures. In the browser you play the controller yourself, so that nothing about them stays magic.

> [!NOTE]
> Checked in December 2026 against cert-manager v1.22.0, trust-manager v0.26.0, ExternalDNS v0.24.0, External Secrets Operator v3.0.0, Reloader v1.4.25, Velero v1.19.0, Kueue v0.21.2, kro v0.10.0 and Crossplane v2.5.0. These projects change quickly. Compare with the documentation of the version you install.

## A cluster is more than your applications

An **add-on** is software that extends the cluster itself. Most add-ons are the same pattern you met in [[operators-crds]]: some CustomResourceDefinitions that add new kinds, and a controller that watches those objects and acts. Look at where each group sits around your application.

```mermaid
flowchart TD
  subgraph traffic["Traffic"]
    gw["Gateway or Ingress<br/>controller"]
    dns["ExternalDNS"]
    cm["cert-manager"]
  end
  app["Your applications"]
  subgraph config["Config and secrets"]
    eso["External Secrets"]
    rel["Reloader"]
  end
  subgraph ops["Run and protect"]
    obs["Metrics and traces"]
    bak["Velero"]
    sec["Trivy, Falco"]
  end
  traffic --> app
  config --> app
  app --> ops
```

| Job | Common tools | Also read |
|---|---|---|
| Names and certificates | ExternalDNS, cert-manager, trust-manager | [[tls-certificates]] |
| Secrets and config | External Secrets, CSI driver, Sealed Secrets, SOPS, Reloader | [[secrets-supply-chain]] |
| Traffic entry | Ingress controllers, Gateway API implementations | [[ingress-gateway]] |
| Metrics and traces | metrics-server, kube-prometheus-stack, OpenTelemetry | [[observability]] |
| Storage and backup | CSI drivers, snapshots, Velero | [[storage]] |
| Right-sizing and cost | VPA, Goldilocks, Descheduler, OpenCost | [[autoscaling]] |
| Runtime security | Trivy Operator, Falco, Tetragon | [[pod-security]] |
| Versions | Renovate, Dependabot, API checks | [[cluster-operations]] |
| Platform building blocks | Crossplane, kro, vCluster, Backstage, Kueue | [[platform-map]] |

Scaling add-ons ([[karpenter]], [[keda]]), policy engines ([[policy-as-code]]), delivery ([[argo-cd]], [[argo-rollouts]]) and service meshes ([[service-mesh]]) have chapters of their own.

Every row costs something. An add-on has permissions across the cluster, uses memory on your nodes, needs upgrades and can fail. Install one when you have the problem it solves.

## Predict, then do: what does this cluster run?

The first job on any cluster is to find out which add-ons it has. The button below builds a practice cluster with a few of them.

```setup
title: A cluster that already has add-ons
text: This deletes everything in the browser cluster, then installs stand-ins. They are NOT the real tools. Each is only a namespace, a few custom resource definitions and a Deployment with zero pods, labelled like a Helm install.
button: Build it
reset: true
run: |
  for ns in cert-manager external-secrets reloader velero; do
    kubectl create namespace "$ns"
    kubectl label namespace "$ns" example.com/stand-in=true
  done
  for pair in certificates:Certificate:cert-manager.io issuers:Issuer:cert-manager.io externalsecrets:ExternalSecret:external-secrets.io secretstores:SecretStore:external-secrets.io backups:Backup:velero.io schedules:Schedule:velero.io; do
    plural=$(echo "$pair" | cut -d: -f1)
    kind=$(echo "$pair" | cut -d: -f2)
    group=$(echo "$pair" | cut -d: -f3)
    singular=$(echo "$kind" | tr A-Z a-z)
    cat > crd.yaml <<YAML
  apiVersion: apiextensions.k8s.io/v1
  kind: CustomResourceDefinition
  metadata:
    name: $plural.$group
    labels:
      example.com/stand-in: "true"
  spec:
    group: $group
    scope: Namespaced
    names: {plural: $plural, singular: $singular, kind: $kind}
    versions:
    - name: v1
      served: true
      storage: true
      schema: {openAPIV3Schema: {type: object, x-kubernetes-preserve-unknown-fields: true}}
  YAML
    kubectl apply -f crd.yaml
  done
  for pair in cert-manager:v1.22.0 external-secrets:v3.0.0 reloader:v1.4.25 velero:v1.19.0; do
    name=$(echo "$pair" | cut -d: -f1)
    version=$(echo "$pair" | cut -d: -f2)
    cat > dep.yaml <<YAML
  apiVersion: apps/v1
  kind: Deployment
  metadata:
    name: $name
    namespace: $name
    labels:
      app.kubernetes.io/name: $name
      app.kubernetes.io/version: $version
      app.kubernetes.io/managed-by: Helm
  spec:
    replicas: 0
    selector: {matchLabels: {app: $name}}
    template:
      metadata: {labels: {app: $name}}
      spec:
        containers:
        - {name: app, image: "bootcamp/app:v1"}
  YAML
    kubectl apply -f dep.yaml
  done
  rm -rf crd.yaml dep.yaml
```

```predict
Which three places would tell you which add-ons are installed, without anyone's documentation?
---
The namespaces, the CustomResourceDefinitions (their group names are usually the project's domain), and the workloads with their labels. On a real cluster, add the Helm releases and the GitOps applications.
```

```sh run
kubectl get namespaces
kubectl get crd -o custom-columns=NAME:.metadata.name,GROUP:.spec.group
kubectl get deployments -A -L app.kubernetes.io/version
```

```output
NAME                                  GROUP
backups.velero.io                     velero.io
certificates.cert-manager.io          cert-manager.io
externalsecrets.external-secrets.io   external-secrets.io
...
```

`kubectl api-resources` shows the same from the other side: which new kinds you can now create.

```sh run
kubectl api-resources --api-group=cert-manager.io
```

A CRD proves only that somebody installed a kind. The controller may be gone or broken. Check that pods exist and are ready. Here they do not: these stand-ins run zero pods, so a `Certificate` would be stored and nothing would ever happen to it.

```task id=addons-register
title: Write the add-on register
text: |
  Create the namespace `platform` and in it a ConfigMap `addon-register` with one key per add-on in this cluster (`cert-manager`, `external-secrets`, `reloader`, `velero`), whose value is the installed version exactly as the cluster reports it.
test: |
  for a in cert-manager external-secrets reloader velero; do
    want=$(kubectl -n $a get deployment $a -o jsonpath='{.metadata.labels.app\.kubernetes\.io/version}')
    got=$(kubectl -n platform get configmap addon-register -o jsonpath="{.data.$a}")
    [ -n "$want" ] && [ "$got" = "$want" ] || exit 1
  done
hint: |
  The versions are in the label `app.kubernetes.io/version` of each Deployment. `--from-literal=name=value` can be repeated.
solution: |
  kubectl create namespace platform
  kubectl -n platform create configmap addon-register --from-literal=cert-manager=v1.22.0 --from-literal=external-secrets=v3.0.0 --from-literal=reloader=v1.4.25 --from-literal=velero=v1.19.0
```

## Names and certificates

### ExternalDNS

**The problem.** A Gateway gets a public address from the cloud. Somebody still has to create the DNS record that points `shop.example.com` at it, and remove it later.

**How it works.** ExternalDNS watches Services, Ingresses and Gateway API routes, reads the host names from them, and writes records at your DNS provider (Route 53, Cloud DNS, Azure DNS, Cloudflare and many more). The `TXT` registry writes a second record beside each one that says "cluster `cluster-prod-1` owns this". It only changes records it owns.

```mermaid
flowchart TD
  route["HTTPRoute<br/>host shop.example.com"] --> ed["ExternalDNS"]
  gw["Gateway status<br/>address"] --> ed
  ed -->|"A or CNAME record"| zone[("DNS zone")]
  ed -->|"TXT: owned by cluster-prod-1"| zone
  user["Browser"] -->|"looks up"| zone
```

```yaml file=external-dns.yaml local
provider:
  name: aws
sources: [service, ingress, gateway-httproute]
domainFilters: [shop.example.com]   # it may only touch this zone
policy: upsert-only                 # create and update, never delete
registry: txt
txtOwnerId: cluster-prod-1          # unique per cluster, and do not change it
```

```sh local
helm upgrade --install external-dns external-dns --repo https://kubernetes-sigs.github.io/external-dns --version 1.24.0 -n external-dns --create-namespace -f external-dns.yaml
kubectl -n external-dns logs deploy/external-dns     # says which records it creates, and why not
dig +short shop.example.com
```

For a Service, the annotation `external-dns.kubernetes.io/hostname` names the host. Releases before v0.22 used the prefix `external-dns.alpha.kubernetes.io/`, so check existing manifests when you upgrade. On a cloud it needs an identity that may change only that DNS zone ([[eks-identity]]).

**What breaks.** Two clusters with the same owner ID fight over records. `policy: sync` deletes records when the object goes away, which is what you want only after you trust the filters. A record that already exists without the ownership `TXT` is left alone. DNS answers are cached, so a change is not instant.

### cert-manager

**The problem.** Certificates expire. A person who renews them by hand forgets once.

**How it works.** You describe the certificate you want as a `Certificate` object. An `Issuer` (one namespace) or `ClusterIssuer` (whole cluster) says where certificates come from: your own authority, Vault, or an **ACME** server such as Let's Encrypt. ACME is the protocol in which the authority asks you to prove that you control a name before it signs ([[tls-certificates]]).

```mermaid
sequenceDiagram
  participant c as cert-manager
  participant a as ACME server
  participant d as DNS or web server
  c->>a: order a certificate for shop.example.com
  a-->>c: challenge: put this token where only the owner can
  c->>d: HTTP-01: serve the token on port 80, or DNS-01: add a TXT record
  a->>d: read the token
  a-->>c: signed certificate
  Note over c: store key and certificate in a Secret
```

| Challenge | Proves control by | Needs | Wildcards |
|---|---|---|---|
| HTTP-01 | serving a file on `http://name/.well-known/acme-challenge/` | port 80 reachable from the internet | no |
| DNS-01 | creating a `_acme-challenge` TXT record | API access to your DNS zone | yes |

```yaml file=acme-issuers.yaml local
apiVersion: cert-manager.io/v1
kind: ClusterIssuer
metadata:
  name: letsencrypt-staging
spec:
  acme:
    server: https://acme-staging-v02.api.letsencrypt.org/directory
    email: <your-address>
    privateKeySecretRef:
      name: letsencrypt-staging-account   # the key of your ACME account
    solvers:
      - http01:                           # default solver
          ingress: {ingressClassName: traefik}
      - dns01:                            # for this zone, use DNS
          route53: {region: eu-west-1}
        selector:
          dnsZones: [shop.example.com]
---
apiVersion: cert-manager.io/v1
kind: Certificate
metadata:
  name: shop
  namespace: shop
spec:
  secretName: shop-tls                    # where the key and certificate go
  dnsNames: [shop.example.com]
  duration: 2160h                         # asked for: 90 days
  renewBefore: 720h                       # start renewing 30 days before the end
  privateKey:
    algorithm: ECDSA
    size: 256
    rotationPolicy: Always                # new key at each renewal
  issuerRef:
    kind: ClusterIssuer
    name: letsencrypt-staging
```

The issuer decides the real lifetime, and public lifetimes are getting shorter. `renewBeforePercentage` can replace `renewBefore` so that the rule follows the actual length. From version 1.22 an ECDSA key without a `size` is P-384, so set the size you expect.

Use the **staging** server while you set up. The production server has strict rate limits, and a loop of failures can lock your name out for a while.

```sh local
helm upgrade --install cert-manager oci://quay.io/jetstack/charts/cert-manager --version v1.22.0 -n cert-manager --create-namespace --set crds.enabled=true --wait
kubectl get certificate -A                       # READY must be True
kubectl describe certificate shop -n shop
kubectl get certificaterequest,order,challenge -A
```

**What breaks.** A certificate that is not ready has a chain of helper objects: `Certificate`, `CertificateRequest`, `Order`, `Challenge`. Read the events of the last one. Usual causes: port 80 closed, the DNS record not yet visible, missing DNS permissions, rate limits. Renewal can also succeed while the application keeps the **old** file in memory: the program must reload it (see Reloader below). Alert on the expiry date itself, not only on cert-manager errors.

### trust-manager

The other half of TLS is **trust**: which authorities a client believes. **trust-manager** takes CA certificates from sources you list and copies the bundle into a ConfigMap in every namespace, so applications can mount it.

```yaml file=bundle.yaml local
apiVersion: trust.cert-manager.io/v1alpha1
kind: Bundle
metadata:
  name: company-trust
spec:
  sources:
    - useDefaultCAs: true            # the public authorities
    - secret: {name: internal-ca, key: ca.crt}   # read from the trust-manager namespace
  target:
    configMap: {key: ca-bundle.pem}  # a ConfigMap "company-trust" in each namespace
```

When you replace a private CA, put the old and the new one in the bundle first, wait until every client has reloaded, and only then issue with the new one.

## Secrets from a store

[[secrets-supply-chain]] listed the options. Here is how they run.

### External Secrets Operator

**How it works.** A `SecretStore` says which store to read and with which identity. An `ExternalSecret` says which entries to copy into which Kubernetes Secret. The controller reads the store again every `refreshInterval`.

```mermaid
flowchart TD
  es["ExternalSecret<br/>in Git, no values"] --> ctl["ESO controller"]
  ss["SecretStore<br/>where and as whom"] --> ctl
  ctl -->|"read every refreshInterval"| vault[("Cloud secret store")]
  ctl -->|"create and update"| sec["Kubernetes Secret"]
  sec --> pod["Pod"]
```

```yaml file=external-secret.yaml local
apiVersion: external-secrets.io/v1
kind: ClusterSecretStore          # usable from every namespace; SecretStore is one namespace
metadata:
  name: aws
spec:
  provider:
    aws:
      service: SecretsManager
      region: eu-west-1           # no keys here: the controller uses its pod identity
---
apiVersion: external-secrets.io/v1
kind: ExternalSecret
metadata:
  name: shop-db
  namespace: shop
spec:
  refreshInterval: 1h             # how often to read the store
  secretStoreRef:
    kind: ClusterSecretStore
    name: aws
  target:
    name: shop-db                 # the Secret to create
    creationPolicy: Owner         # deleted together with this object
  data:
    - secretKey: password         # key inside the Secret
      remoteRef:
        key: prod/shop/db         # entry in the store
        property: password        # field inside a JSON entry
```

`dataFrom` copies every field of an entry without listing them. A **PushSecret** goes the other way: it writes a Secret from the cluster into the store, for values that are born in the cluster, such as a generated certificate (API `external-secrets.io/v1alpha1`).

```sh local
kubectl get externalsecret -A                 # STATUS SecretSynced, READY True
kubectl describe externalsecret shop-db -n shop
kubectl annotate externalsecret shop-db -n shop force-sync="$(date +%s)" --overwrite
```

> [!WARNING]
> A `ClusterSecretStore` with a wide cloud identity lets anyone who may create an `ExternalSecret` in any namespace read any entry that identity can read. Limit the identity, restrict the store with its `conditions` (which namespaces may use it), or use one `SecretStore` per namespace.

**What breaks.** Permission denied at the store; a renamed entry; an entry deleted in the store (the `deletionPolicy` of the target decides what happens to your Secret); rate limits and cost when hundreds of objects refresh every minute; and applications that keep the old value because nothing restarted them.

To try it with no cloud account, ESO has a `fake` provider that returns fixed values. `lab/addons/secrets/fake-store.yaml` uses it.

### The other three

The **Secrets Store CSI Driver** mounts values from the store straight into a pod as files. Nothing is kept in etcd unless you turn on syncing to a Secret.

```yaml file=secretproviderclass.yaml local
apiVersion: secrets-store.csi.x-k8s.io/v1
kind: SecretProviderClass
metadata: {name: shop-db, namespace: shop}
spec:
  provider: aws                    # a provider plugin must be installed too
  parameters:
    objects: |
      - objectName: "prod/shop/db"
        objectType: "secretsmanager"
# In the pod:
#   volumes:
#     - name: db
#       csi:
#         driver: secrets-store.csi.k8s.io
#         readOnly: true
#         volumeAttributes: {secretProviderClass: shop-db}
```

**Sealed Secrets** encrypts a Secret with the cluster's public key, so the result (`SealedSecret`) is safe in Git. Only the controller in that cluster can open it.

```sh local
kubectl create secret generic shop-db --from-literal=password=<your-password> --dry-run=client -o yaml | kubeseal --format yaml > shop-db-sealed.yaml
```

Back up the controller's private key (the Secrets labelled `sealedsecrets.bitnami.com/sealed-secrets-key`). Without it, a rebuilt cluster cannot open anything.

**SOPS** encrypts values inside a YAML file with a key from `age` or a cloud key service. Flux decrypts it natively; Argo CD needs a plugin or an operator ([[gitops]]).

| | External Secrets | CSI driver | Sealed Secrets | SOPS |
|---|---|---|---|---|
| Source of truth | a secret store | a secret store | Git | Git |
| Ends up as a Kubernetes Secret | yes | optional | yes | yes |
| Rotation | change the store | change the store; pod must reread | re-seal and commit | re-encrypt and commit |
| Store down | existing Secrets stay | new pods cannot start | no effect | no effect |
| Extra cost | store fees | store fees | key backup | key handling |

Choose **External Secrets** if you already have a cloud secret store or Vault. Choose the **CSI driver** when the rule says secrets must not be stored in etcd. Choose **Sealed Secrets** or **SOPS** for a small setup with no store. Do not run all four.

### Be the controller

A sync controller is not mysterious: read the source, write the copy, remember what you copied, repeat. Here a namespace plays the external store.

```sh run
kubectl create namespace secret-store
kubectl create namespace reload
kubectl -n secret-store create secret generic shop-db --from-literal=password=first-password
PASS=$(kubectl -n secret-store get secret shop-db -o jsonpath='{.data.password}' | base64 -d)
kubectl -n reload create secret generic shop-db --from-literal=password=$PASS --dry-run=client -o yaml | kubectl apply -f -
kubectl -n reload annotate secret shop-db synced-from=$(kubectl -n secret-store get secret shop-db -o jsonpath='{.metadata.resourceVersion}') --overwrite
kubectl -n reload get secret shop-db -o jsonpath='{.data.password}' | base64 -d
```

`resourceVersion` changes on every write of an object, so comparing it tells you whether the source moved. A real controller does these steps in a loop with a timer, which is exactly what `refreshInterval` is.

```predict
Someone now changes the password in the store. What is in the copy a minute later?
---
The old password. Nothing watches, because you are the controller and you have not run again.
```

```task id=addons-sync
title: Sync a rotated password
text: |
  Change the password in the store (namespace `secret-store`) to `second-password`. Then bring the Secret in `reload` up to date, and set its annotation `synced-from` to the store's new `resourceVersion`.
test: |
  [ "$(kubectl -n secret-store get secret shop-db -o jsonpath='{.data.password}' | base64 -d)" = "second-password" ] &&
  [ "$(kubectl -n reload get secret shop-db -o jsonpath='{.data.password}' | base64 -d)" = "second-password" ] &&
  [ "$(kubectl -n reload get secret shop-db -o jsonpath='{.metadata.annotations.synced-from}')" = "$(kubectl -n secret-store get secret shop-db -o jsonpath='{.metadata.resourceVersion}')" ]
hint: |
  `kubectl create secret ... --dry-run=client -o yaml | kubectl apply -f -` updates an existing Secret. Run it for the store first, then for the copy.
solution: |
  kubectl -n secret-store create secret generic shop-db --from-literal=password=second-password --dry-run=client -o yaml | kubectl apply -f -
  kubectl -n reload create secret generic shop-db --from-literal=password=second-password --dry-run=client -o yaml | kubectl apply -f -
  kubectl -n reload annotate secret shop-db synced-from=$(kubectl -n secret-store get secret shop-db -o jsonpath='{.metadata.resourceVersion}') --overwrite
```

## Reloading when config changes

Kubernetes updates a ConfigMap or Secret mounted as a file after a short delay. It never updates environment variables, and it never restarts anything ([[config]]). See it.

```yaml file=web.yaml apply
apiVersion: v1
kind: ConfigMap
metadata:
  name: web-config
  namespace: reload
data:
  MESSAGE: release-1
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
  namespace: reload
spec:
  replicas: 2
  selector:
    matchLabels: {app: web}
  template:
    metadata:
      labels: {app: web}
    spec:
      containers:
      - name: app
        image: bootcamp/app:v1
        envFrom:
        - configMapRef: {name: web-config}
        resources: {limits: {memory: 64Mi}}
        readinessProbe:
          httpGet: {path: /readyz, port: 8080}
          periodSeconds: 2
---
apiVersion: v1
kind: Service
metadata:
  name: web
  namespace: reload
spec:
  selector: {app: web}
  ports: [{port: 80, targetPort: 8080}]
```

```sh run
kubectl -n reload rollout status deploy/web --timeout=90s
kubectl -n reload patch configmap web-config -p '{"data":{"MESSAGE":"changed"}}'
IP=$(kubectl -n reload get svc web -o jsonpath='{.spec.clusterIP}')
sleep 3
wget -qO- http://$IP/
kubectl -n reload get pods
```

```output
Hello from web-7cfc5f95db-npsbm | version v1 | color blue
message: release-1
```

The ConfigMap says `changed`, the pods say `release-1`, and they are the same pods as before. A rollout starts only when the pod template changes ([[deployments]]). So the trick is to put something into the template that changes whenever the config does.

```mermaid
flowchart TD
  edit["ConfigMap changes"] --> seen["Controller or chart<br/>computes a new marker"]
  seen --> ann["Marker written into<br/>the pod template"]
  ann --> roll["Template differs:<br/>normal rolling update"]
  roll --> new["New pods read<br/>the new config"]
```

```sh run
VER=$(kubectl -n reload get configmap web-config -o jsonpath='{.metadata.resourceVersion}')
kubectl -n reload patch deploy web -p "{\"spec\":{\"template\":{\"metadata\":{\"annotations\":{\"config-version\":\"$VER\"}}}}}"
kubectl -n reload rollout status deploy/web --timeout=90s
wget -qO- http://$IP/
```

```task id=addons-reload
title: Roll out the next config change
text: |
  Set `MESSAGE` in `web-config` to `release-2`, and get both pods of `web` to use it through a rolling update. Record the ConfigMap's new `resourceVersion` in the pod template annotation `config-version`.
test: |
  [ "$(kubectl -n reload get configmap web-config -o jsonpath='{.data.MESSAGE}')" = "release-2" ] &&
  [ "$(kubectl -n reload get deploy web -o jsonpath='{.spec.template.metadata.annotations.config-version}')" = "$(kubectl -n reload get configmap web-config -o jsonpath='{.metadata.resourceVersion}')" ] &&
  [ "$(kubectl -n reload get deploy web -o jsonpath='{.status.updatedReplicas}')" = "2" ] &&
  [ "$(kubectl -n reload get deploy web -o jsonpath='{.status.availableReplicas}')" = "2" ]
hint: |
  Change the ConfigMap first, then read its `resourceVersion`, then patch the Deployment.
solution: |
  kubectl -n reload patch configmap web-config -p '{"data":{"MESSAGE":"release-2"}}'
  VER=$(kubectl -n reload get configmap web-config -o jsonpath='{.metadata.resourceVersion}')
  kubectl -n reload patch deploy web -p "{\"spec\":{\"template\":{\"metadata\":{\"annotations\":{\"config-version\":\"$VER\"}}}}}"
  kubectl -n reload rollout status deploy/web --timeout=90s
```

**In a Helm chart** the marker is a hash of the rendered file ([[helm]]). It changes exactly when the content does:

```yaml file=checksum.yaml local
spec:
  template:
    metadata:
      annotations:
        checksum/config: {{ include (print $.Template.BasePath "/configmap.yaml") . | sha256sum }}
```

Kustomize gets the same effect by putting a hash into the ConfigMap's **name** (`configMapGenerator`, [[kustomize]]).

**Reloader** does it for changes that happen outside your deploy, such as a rotated secret or a renewed certificate. You opt a workload in with an annotation:

```yaml file=reloader.yaml local
metadata:
  annotations:
    reloader.stakater.com/auto: "true"                      # anything this workload references
    # secret.reloader.stakater.com/reload: "shop-db"        # or only these
```

Set the Helm value `reloader.reloadStrategy: annotations` when a GitOps tool watches the workload, so that the change is easy to ignore. **What breaks:** a bad config value now restarts every user of it at once. Keep readiness probes, so the rollout stalls instead of replacing every good pod.

## Traffic entry

An Ingress or Gateway object does nothing until a controller implements it ([[ingress-gateway]]). The widely used community controller **ingress-nginx** was retired: maintenance ended in March 2026 and the repository is archived. Existing installs keep running and get no more security fixes, so plan a migration.

| Maintained choice | API | Notes |
|---|---|---|
| Traefik | Ingress and Gateway API | one small proxy, many features |
| NGINX Gateway Fabric | Gateway API | NGINX as the data plane, from F5 |
| Envoy Gateway | Gateway API | Envoy, CNCF project |
| Cilium | Gateway API and Ingress | if Cilium is already your network |
| Istio | Gateway API | if you run a mesh ([[service-mesh]]) |
| Cloud controllers (AWS Load Balancer Controller, GKE) | Ingress and Gateway API | creates cloud load balancers |

Note that the F5 "NGINX Ingress Controller" is a different, maintained product with a similar name. For new work, use the Gateway API. The tool `ingress2gateway` converts Ingress objects, but review its output: controller-specific annotations are where behaviour is lost. Check the [implementation list](https://gateway-api.sigs.k8s.io/implementations/) for which features each one passes.

```sh local
kubectl get gatewayclass                       # which implementations are installed, ACCEPTED must be True
kubectl get gateway,httproute -A
kubectl describe httproute shop -n shop        # conditions Accepted and ResolvedRefs
```

The entry controller is in the path of all traffic. Run at least two replicas on different nodes, with a PodDisruptionBudget, and upgrade it with more care than anything else.

## Metrics and traces

Three layers, three purposes. [[observability]] covers how to use the data.

```mermaid
flowchart TD
  kubelet["Kubelets"] --> ms["metrics-server<br/>current CPU and memory"]
  ms --> hpa["HPA and kubectl top"]
  pods["Pods /metrics"] --> prom["Prometheus<br/>history and alerts"]
  kubelet --> prom
  apps["Apps with<br/>OpenTelemetry"] --> col["Collector"]
  col --> back[("Trace and log<br/>backends")]
```

**metrics-server** keeps only the latest CPU and memory of nodes and pods. The HorizontalPodAutoscaler and `kubectl top` need it. It is not a monitoring system.

```sh local
helm upgrade --install metrics-server metrics-server --repo https://kubernetes-sigs.github.io/metrics-server --version 3.14.0 -n kube-system --set args={--kubelet-insecure-tls}
kubectl top nodes
kubectl get apiservices v1beta1.metrics.k8s.io      # AVAILABLE must be True
```

`--kubelet-insecure-tls` is for `kind` only. When `kubectl top` fails, read the APIService condition and the metrics-server logs: usually it cannot reach or trust the kubelets.

### kube-prometheus-stack

One chart installs the Prometheus Operator, Prometheus, Alertmanager, Grafana, node and object exporters, and a large set of dashboards and alert rules. You add your app with a `ServiceMonitor`:

```yaml file=servicemonitor.yaml local
apiVersion: monitoring.coreos.com/v1
kind: ServiceMonitor
metadata:
  name: shop-api
  namespace: shop
  labels:
    release: monitoring          # must match what your Prometheus selects
spec:
  selector:
    matchLabels: {app: api}      # labels of the Service
  endpoints:
    - port: http                 # the NAME of the Service port
      interval: 30s
```

```sh local
helm upgrade --install monitoring oci://ghcr.io/prometheus-community/charts/kube-prometheus-stack --version 96.11.0 -n monitoring --create-namespace
kubectl -n monitoring port-forward svc/monitoring-kube-prometheus-prometheus 9090   # then open Status, Targets
```

A missing target is almost always the label `release`, or a port without a name. Plan storage and retention, and watch memory: it grows with the number of series. Helm does not upgrade the CRDs of this chart for you, so follow its upgrade notes.

### OpenTelemetry Collector and Operator

**OpenTelemetry** is the vendor-neutral standard for traces, metrics and logs. A **Collector** receives, processes and sends them on. The **Operator** (it needs cert-manager) runs collectors and can inject instrumentation into pods.

```yaml file=otel-collector.yaml local
apiVersion: opentelemetry.io/v1beta1
kind: OpenTelemetryCollector
metadata: {name: gateway, namespace: observability}
spec:
  mode: deployment                       # or daemonset, sidecar, statefulset
  config:
    receivers:
      otlp: {protocols: {grpc: {endpoint: 0.0.0.0:4317}, http: {endpoint: 0.0.0.0:4318}}}
    processors:
      memory_limiter: {check_interval: 1s, limit_percentage: 75}
      batch: {}
    exporters:
      debug: {}                          # prints to the log; replace with your backend
    service:
      pipelines:
        traces: {receivers: [otlp], processors: [memory_limiter, batch], exporters: [debug]}
```

Check with `kubectl -n observability logs deploy/gateway-collector`. Spans that never arrive are usually the wrong port (4317 is gRPC, 4318 is HTTP) or a network policy.

## Storage and backup

A **CSI driver** (Container Storage Interface) is what creates and attaches disks for PersistentVolumeClaims. On clouds it is an add-on you must install and give permissions to ([[storage]]). A **snapshot** is a point-in-time copy of a volume, and needs the snapshot CRDs, the snapshot controller and a driver that supports it.

```yaml file=snapshot.yaml local
apiVersion: snapshot.storage.k8s.io/v1
kind: VolumeSnapshot
metadata: {name: db-before-upgrade, namespace: shop}
spec:
  volumeSnapshotClassName: ebs
  source:
    persistentVolumeClaimName: data-db-0
```

A snapshot of a running database may be inconsistent. Flush or stop writes, or use the database's own backup ([[data-services]]).

### Velero

**Velero** backs up Kubernetes objects to object storage and, when configured, the volumes too.

```mermaid
flowchart TD
  sch["Schedule"] --> bk["Backup object"]
  bk --> srv["Velero server"]
  srv -->|"object manifests"| s3[("Object storage")]
  srv -->|"CSI snapshot"| snap[("Volume snapshots")]
  srv -->|"file copy by node agent"| s3
  rs["Restore object"] --> srv
```

```yaml file=schedule.yaml local
apiVersion: velero.io/v1
kind: Schedule
metadata: {name: shop-nightly, namespace: velero}
spec:
  schedule: "0 2 * * *"                  # cron, in UTC
  template:
    includedNamespaces: [shop]
    snapshotVolumes: true
    snapshotMoveData: true               # copy snapshot data into object storage
    ttl: 720h                            # keep 30 days
```

```sh local
velero install --provider aws --plugins velero/velero-plugin-for-aws:v1.14.5 --bucket <bucket> --backup-location-config region=eu-west-1 --features=EnableCSI --use-node-agent --secret-file ./credentials
velero backup create shop-now --include-namespaces shop --wait
velero backup describe shop-now --details        # read the errors and warnings
velero restore create --from-backup shop-now --namespace-mappings shop:shop-restore
```

What Velero does **not** give you:

- A backup of etcd or of the control plane itself.
- A consistent database copy, unless you add hooks or use the database's tools.
- Volume data, unless snapshots or file-system backup are configured. `hostPath` volumes are not supported.
- Anything outside the cluster: managed databases, buckets, DNS.
- A guarantee that it works. Only a restore that you tried proves that.

### See why manifests are not a backup

```sh run
kubectl create namespace ledger
```

```yaml file=ledger.yaml apply
apiVersion: v1
kind: PersistentVolumeClaim
metadata: {name: data, namespace: ledger}
spec:
  accessModes: ["ReadWriteOnce"]
  resources: {requests: {storage: 1Gi}}
---
apiVersion: apps/v1
kind: Deployment
metadata: {name: writer, namespace: ledger}
spec:
  selector:
    matchLabels: {app: writer}
  template:
    metadata:
      labels: {app: writer}
    spec:
      containers:
      - name: w
        image: busybox:1.37
        command: ["sh", "-c", "sleep 3600"]
        resources: {limits: {memory: 48Mi}}
        volumeMounts: [{name: d, mountPath: /data}]
      volumes:
      - name: d
        persistentVolumeClaim: {claimName: data}
```

Write an order, then save the manifests (leaving out the fields that belong to the old objects):

```sh run
kubectl -n ledger rollout status deploy/writer --timeout=90s
kubectl -n ledger exec deploy/writer -- sh -c 'echo order-1 > /data/orders.txt'
kubectl -n ledger get deploy,pvc -o yaml | grep -vE 'resourceVersion:|uid:|creationTimestamp:|volumeName:|bind-completed|bound-by-controller' > backup.yaml
kubectl delete namespace ledger --timeout=90s
```

```predict
You restore from `backup.yaml`. What comes back, and what does not?
---
The Deployment and the claim come back, and everything looks healthy. The claim gets a new, empty volume. The order is gone.
```

```sh run
kubectl create namespace ledger
kubectl apply -f backup.yaml
kubectl -n ledger rollout status deploy/writer --timeout=90s
kubectl -n ledger get deploy,pvc
```

```sh run fails
kubectl -n ledger exec deploy/writer -- cat /data/orders.txt
```

```output
cat: can't open '/data/orders.txt': No such file or directory
command terminated with exit code 1
```

Green pods, empty data. That is why GitOps is not a backup: Git holds the manifests, not the bytes.

## Right-sizing, placement and cost

Requests decide how much of a node you pay for ([[resources]], [[performance-capacity]]). Four tools help you get them right.

**Vertical Pod Autoscaler (VPA)** watches real usage and recommends, or sets, the requests of pods.

```mermaid
flowchart TD
  use["Usage from<br/>metrics"] --> rec["Recommender:<br/>suggested requests"]
  rec --> mode{"updateMode"}
  mode -->|"Off"| read["You read it<br/>and change Git"]
  mode -->|"Initial"| new["Set when a pod<br/>is created"]
  mode -->|"Recreate"| evict["Evict pods to apply"]
  mode -->|"InPlaceOrRecreate"| inplace["Resize the running pod,<br/>evict if that fails"]
```

```yaml file=vpa.yaml local
apiVersion: autoscaling.k8s.io/v1
kind: VerticalPodAutoscaler
metadata: {name: api, namespace: shop}
spec:
  targetRef: {apiVersion: apps/v1, kind: Deployment, name: api}
  updatePolicy:
    updateMode: "Off"                  # recommend only. "Auto" is deprecated
  resourcePolicy:
    containerPolicies:
      - containerName: "*"
        minAllowed: {cpu: 10m, memory: 32Mi}
        maxAllowed: {cpu: "1", memory: 1Gi}
```

`kubectl describe vpa api -n shop` shows the recommendation. Do not let VPA and an HPA act on the same CPU or memory metric: they push against each other. **Goldilocks** creates VPAs in `Off` mode for every workload in namespaces labelled `goldilocks.fairwinds.com/enabled=true` and shows a web page of suggestions.

**Descheduler.** The scheduler places a pod once and never moves it. After nodes are added or labels change, placement drifts. The **Descheduler** evicts pods that now sit badly, so that the scheduler places them again.

```yaml file=descheduler-policy.yaml local
apiVersion: "descheduler/v1alpha2"
kind: "DeschedulerPolicy"
profiles:
  - name: default
    pluginConfig:
      - name: "LowNodeUtilization"
        args:
          thresholds: {cpu: 20, memory: 20}          # under this: underused
          targetThresholds: {cpu: 60, memory: 60}    # over this: move some away
      - name: "RemovePodsViolatingTopologySpreadConstraint"
    plugins:
      balance:
        enabled: ["LowNodeUtilization", "RemovePodsViolatingTopologySpreadConstraint"]
```

It respects PodDisruptionBudgets, and it still evicts real pods. Start with it on a test cluster, and exclude single-replica and stateful workloads. With [[karpenter]], consolidation already does much of this.

**OpenCost** (a CNCF project) combines usage and requests with cloud prices to show cost per namespace, workload or label. It needs Prometheus. Its numbers are estimates: compare them with the cloud bill, and agree on who pays for idle capacity. Consistent `team` labels, enforced by policy, make the report useful.

```sh local
helm upgrade --install opencost opencost --repo https://opencost.github.io/opencost-helm-chart --version 2.5.37 -n opencost --create-namespace
kubectl -n opencost logs deploy/opencost       # it must reach your Prometheus: set its address in the values
```

## Security in the running cluster

Admission checks what enters. These watch what is already there.

| Tool | Watches | Reports as |
|---|---|---|
| **Trivy Operator** | images for known vulnerabilities, manifests for bad settings, exposed secrets | objects: `VulnerabilityReport`, `ConfigAuditReport` |
| **Falco** | system calls, matched against rules | log lines and alerts |
| **Tetragon** | process, file and network events with eBPF; can also block | events; rules are `TracingPolicy` objects |

**eBPF** lets small, checked programs run inside the Linux kernel to observe what happens there.

```sh local
helm upgrade --install trivy-operator trivy-operator --repo https://aquasecurity.github.io/helm-charts --version 0.39.0 -n trivy-system --create-namespace
kubectl get vulnerabilityreports,configauditreports -A
helm upgrade --install falco falco --repo https://falcosecurity.github.io/charts --version 9.2.2 -n falco --create-namespace --set driver.kind=modern_ebpf
kubectl -n falco logs ds/falco -c falco
helm upgrade --install tetragon tetragon --repo https://helm.cilium.io --version 1.8.0 -n kube-system
kubectl exec -n kube-system ds/tetragon -c tetragon -- tetra getevents -o compact
```

Test Falco by opening a shell in a test pod and reading `/etc/shadow`: an alert should appear. Kernel tools depend on the node's kernel, and may not work inside `kind` on every machine.

**What breaks:** thousands of findings that nobody reads. Decide first who receives what, start with the critical findings that have a fix, and tune noisy rules. A detection nobody sees protects nothing. Run one of Falco or Tetragon, not both, unless you have a clear reason.

## Keeping versions fresh

**Renovate** and **Dependabot** open pull requests when something you depend on has a new version. Renovate understands many Kubernetes places, including chart versions in Argo CD applications.

```json
{
  "$schema": "https://docs.renovatebot.com/renovate-schema.json",
  "extends": ["config:recommended"],
  "argocd": {"managerFilePatterns": ["/argocd/.+\\.yaml$/"]},
  "packageRules": [
    {"matchUpdateTypes": ["major"], "addLabels": ["read-the-upgrade-notes"]}
  ]
}
```

A bot proposes; it does not know that a new major version renames fields. Read the notes and try it on a test cluster.

**Removed APIs.** Each Kubernetes release may stop serving old API versions. Before an upgrade, look in three places: your Git files, installed Helm releases, and requests that clients still send.

```sh local
pluto detect-files -d rendered/ --target-versions k8s=v1.38.0
pluto detect-helm -o wide --target-versions k8s=v1.38.0
kubectl get --raw /metrics | grep apiserver_requested_deprecated_apis
```

Also check that each add-on supports the Kubernetes version you move to. This is the step people skip ([[cluster-operations]]).

## Platform building blocks

A **platform** here means what the platform team offers so that others do not need to know every detail. These five are building blocks for that. Add them late, when the simpler tools are in order.

**Crossplane** manages things outside the cluster (databases, buckets, networks) as Kubernetes objects, and lets you define your own API on top. You publish a `CompositeResourceDefinition`, and a `Composition` says what one such object creates.

```yaml file=xrd.yaml local
apiVersion: apiextensions.crossplane.io/v2
kind: CompositeResourceDefinition
metadata: {name: apps.example.com}
spec:
  scope: Namespaced
  group: example.com
  names: {kind: App, plural: apps}
  versions:
    - name: v1
      served: true
      referenceable: true
      schema:
        openAPIV3Schema:
          type: object
          properties:
            spec: {type: object, properties: {image: {type: string}}}
```

Check with `kubectl get xrd` and `kubectl describe` on your object. A provider with broad cloud rights is very powerful, and deleting an object can delete the real database.

**kro** (Kube Resource Orchestrator) groups Kubernetes objects behind a new, small API without writing a controller. One `ResourceGraphDefinition` creates the CRD and reconciles what is inside it.

```yaml file=rgd.yaml local
apiVersion: kro.run/v1alpha1
kind: ResourceGraphDefinition
metadata: {name: webservice}
spec:
  schema:
    apiVersion: v1alpha1
    kind: WebService
    spec:
      name: string
      image: string
      replicas: integer | default=2
  resources:
    - id: deployment
      template:
        apiVersion: apps/v1
        kind: Deployment
        metadata: {name: "${schema.spec.name}"}
        spec:
          replicas: ${schema.spec.replicas}
          selector: {matchLabels: {app: "${schema.spec.name}"}}
          template:
            metadata: {labels: {app: "${schema.spec.name}"}}
            spec:
              containers:
                - {name: app, image: "${schema.spec.image}"}
    - id: service
      template:
        apiVersion: v1
        kind: Service
        metadata: {name: "${schema.spec.name}"}
        spec:
          selector: ${deployment.spec.selector.matchLabels}
          ports: [{port: 80, targetPort: 8080}]
```

The API is still `v1alpha1`, so expect changes. Depending on how it is installed, you must also grant kro rights on the kinds it creates.

```mermaid
flowchart TD
  dev["Developer writes<br/>a 10-line WebService"] --> api["New API from<br/>kro or Crossplane"]
  api --> ctl["Controller expands it"]
  ctl --> dep["Deployment"]
  ctl --> svc["Service"]
  ctl --> ext["Crossplane only:<br/>cloud database"]
```

**vCluster** runs a virtual cluster (its own API server and CRDs) inside a namespace of a real one. It suits test environments and tenants who need their own CRDs. The pods still share the real nodes, so it is not a hard security wall.

```sh local
vcluster create team-a --namespace team-a
kubectl get namespaces        # you are now talking to the virtual cluster
vcluster disconnect
```

**Backstage** is a developer portal: a catalogue of services with owners, documentation and templates to start new ones. Each service describes itself in a file in its repository.

```yaml file=catalog-info.yaml local
apiVersion: backstage.io/v1alpha1
kind: Component
metadata:
  name: shop-api
  annotations:
    backstage.io/techdocs-ref: dir:.
spec:
  type: service
  lifecycle: production
  owner: team-checkout
  system: shop
```

It is an application you build and maintain in TypeScript, not a switch you turn on.

**Kueue** queues batch and AI Jobs. Without it, many Jobs start partly and wait on each other for GPUs. Kueue holds a Job suspended until its whole request fits the quota.

```yaml file=kueue.yaml local
apiVersion: kueue.x-k8s.io/v1beta2
kind: ResourceFlavor
metadata: {name: default-flavor}
---
apiVersion: kueue.x-k8s.io/v1beta2
kind: ClusterQueue
metadata: {name: batch}
spec:
  namespaceSelector: {}
  resourceGroups:
    - coveredResources: [cpu, memory]
      flavors:
        - name: default-flavor
          resources:
            - {name: cpu, nominalQuota: 8}
            - {name: memory, nominalQuota: 32Gi}
---
apiVersion: kueue.x-k8s.io/v1beta2
kind: LocalQueue
metadata: {name: team-queue, namespace: default}
spec:
  clusterQueue: batch
```

A Job joins with the label `kueue.x-k8s.io/queue-name: team-queue`. Check with `kubectl get workloads`. A Job that stays suspended asks for more than the quota, or for a resource the queue does not cover.

## Running add-ons well

### Install them all through GitOps

A cluster must be rebuildable from Git. Put every add-on in the repository with a **pinned** chart version, and let [[argo-cd]] or Flux install them, with one Application per add-on. Argo CD can generate them with an `ApplicationSet` or an app of apps.

```yaml file=addons-appset.yaml local
apiVersion: argoproj.io/v1alpha1
kind: ApplicationSet
metadata: {name: addons, namespace: argocd}
spec:
  goTemplate: true
  goTemplateOptions: ["missingkey=error"]
  generators:
    - list:
        elements:
          - {name: cert-manager, repo: quay.io/jetstack/charts, chart: cert-manager, version: v1.22.0, ns: cert-manager, wave: "0"}
          - {name: external-secrets, repo: "https://charts.external-secrets.io", chart: external-secrets, version: 3.0.0, ns: external-secrets, wave: "1"}
  template:
    metadata:
      name: "addon-{{.name}}"
      annotations: {argocd.argoproj.io/sync-wave: "{{.wave}}"}
    spec:
      project: platform
      source: {repoURL: "{{.repo}}", chart: "{{.chart}}", targetRevision: "{{.version}}"}
      destination: {server: "https://kubernetes.default.svc", namespace: "{{.ns}}"}
      syncPolicy:
        syncOptions: [CreateNamespace=true, ServerSideApply=true]
```

cert-manager also needs `crds.enabled=true` in its values. Sync waves between generated Applications take effect only when a parent application or a progressive sync orders them, so check that the order you expect is the order you get. `lab/addons/` has the full file.

### Order

```mermaid
flowchart TD
  a["1 CRDs"] --> b["2 Controllers that others need:<br/>network, storage, cert-manager"]
  b --> c["3 Controllers: secrets, gateway,<br/>DNS, policy"]
  c --> d["4 Their objects: issuers,<br/>stores, gateways, policies"]
  d --> e["5 Applications"]
```

An object applied before its CRD fails with `no matches for kind`. An object applied before its controller's webhook is ready fails with a webhook error. Retries solve the second; only ordering solves the first cleanly. Never remove a CRD casually: that deletes every object of the kind.

### Keep a register

The ConfigMap you made earlier is a small version of a real **add-on register**: a table in the repository.

| Add-on | Owner | Version | Why we have it | Last upgrade | Next check |
|---|---|---|---|---|---|
| cert-manager | platform | v1.22.0 | public certificates | 2026-12 | 2027-03 |

### An upgrade routine

```mermaid
flowchart TD
  pr["Bot opens a pull request"] --> notes["Read the release and<br/>upgrade notes"]
  notes --> test["Apply on a test cluster,<br/>run checks"]
  test --> ok{"Healthy?"}
  ok -->|"no"| hold["Keep the old version,<br/>note why"]
  ok -->|"yes"| prod["Merge for production,<br/>one add-on at a time"]
  prod --> watch["Watch metrics and events"]
```

Upgrade one minor version at a time where the project asks for it. Take a backup of the custom objects before a major one. Some upgrades cannot be rolled back, because stored objects were already converted.

### Managed add-ons or Helm

Amazon EKS can install some add-ons for you as **EKS add-ons** (such as the VPC CNI, CoreDNS, kube-proxy, the EBS CSI driver, the Pod Identity agent and metrics-server). See [[eks-production]].

```sh local
aws eks describe-addon-versions --kubernetes-version <version> --addon-name aws-ebs-csi-driver
aws eks create-addon --cluster-name <cluster> --addon-name aws-ebs-csi-driver
```

| | EKS add-on | Helm through GitOps |
|---|---|---|
| Versions | a tested list from AWS | anything upstream publishes |
| Upgrade | you choose when, through AWS | you choose when, through Git |
| Settings | a limited schema | every value |
| Best for | core cluster plumbing | everything else |

Do not manage the same add-on both ways.

### How much to install

**A small team, one or two clusters:**

| Need | Choice |
|---|---|
| Traffic | one Gateway API implementation, or the cloud's controller |
| Certificates and DNS | cert-manager, ExternalDNS (or the cloud's certificate service) |
| Secrets | External Secrets with the cloud store |
| Scaling signals | metrics-server |
| Monitoring | a managed service, or kube-prometheus-stack |
| Backup | Velero for objects and volumes, plus database backups |
| Delivery and updates | Argo CD or Flux, Renovate |

**A larger platform team, many clusters and tenants:**

| Need | Add |
|---|---|
| Guard rails | a policy engine ([[policy-as-code]]) |
| Capacity and cost | Karpenter, KEDA, VPA recommendations, OpenCost |
| Security | Trivy Operator, Falco or Tetragon |
| Releases | Argo Rollouts |
| Traffic between services | a mesh, if you have the need |
| Self-service | Crossplane or kro, Backstage, Kueue for batch work |

Every line you add is a line someone is on call for.

```task id=addons-local
title: Install a small set on your machine
manual: true
text: |
  On your machine run `lab/addons/up.sh`. Then check each add-on yourself: `kubectl get certificate` shows `True`, `kubectl get externalsecret` shows `SecretSynced`, `kubectl top nodes` prints numbers, and after you edit the ConfigMap `web-config` the pods of `web` are replaced. Delete the cluster when you are done.
```

## What goes wrong

| Symptom | Cause | How to confirm | Fix |
|---|---|---|---|
| A custom object is stored and nothing happens | the controller is missing or crashed | pods in the add-on's namespace; no events on the object | install or repair the controller |
| `no matches for kind` | CRD not installed yet | `kubectl get crd` | install CRDs first, order the sync |
| Every create fails with a webhook error | an add-on's webhook is down | `failed calling webhook` names it | restore its pods; see [[policy-as-code]] |
| Certificate never ready | challenge cannot be completed | `kubectl describe challenge` | open port 80, fix DNS rights |
| DNS record missing or keeps changing | filter, owner ID or policy | ExternalDNS logs | unique owner ID, correct zone and source |
| Secret not updated | store permission or entry name | `kubectl describe externalsecret` | fix identity or key; force a sync |
| New password, app still fails | pods not restarted | pod age older than the change | Reloader or a checksum annotation |
| `kubectl top` or HPA shows `<unknown>` | metrics-server down or cannot reach kubelets | APIService condition, logs | fix networking and certificates |
| Restore succeeds, data empty | volumes were not in the backup | `velero backup describe --details` | enable snapshots or file backup, test restores |
| Pods keep being moved | descheduler and scheduler or autoscaler disagree | events with `Descheduled` | looser thresholds, exclude workloads |
| Upgrade broke objects | removed API or changed fields | release notes, controller logs | restore from Git and backup; read notes first |
| Cluster full of add-ons nobody understands | installed once, never owned | no register, old versions | name owners, remove what is unused |

## Review

```setup
title: A system lands on your desk
text: This adds a namespace `inherited` to the cluster. Nothing else is deleted.
button: Hand it over
run: |
  kubectl create namespace inherited
  cat > inherited.yaml <<'YAML'
  apiVersion: v1
  kind: PersistentVolumeClaim
  metadata: {name: records, namespace: inherited}
  spec:
    accessModes: ["ReadWriteOnce"]
    resources: {requests: {storage: 1Gi}}
  ---
  apiVersion: apps/v1
  kind: Deployment
  metadata: {name: keeper, namespace: inherited}
  spec:
    selector: {matchLabels: {app: keeper}}
    template:
      metadata: {labels: {app: keeper}}
      spec:
        containers:
        - name: keeper
          image: busybox:1.37
          command: ["sh", "-c", "sleep 3600"]
          resources: {limits: {memory: 48Mi}}
          volumeMounts: [{name: d, mountPath: /records}]
        volumes: [{name: d, persistentVolumeClaim: {claimName: records}}]
  ---
  apiVersion: apps/v1
  kind: Deployment
  metadata: {name: front, namespace: inherited}
  spec:
    selector: {matchLabels: {app: front}}
    template:
      metadata: {labels: {app: front}}
      spec:
        containers:
        - name: app
          image: bootcamp/app:v1
          resources: {limits: {memory: 64Mi}}
  ---
  apiVersion: v1
  kind: Service
  metadata: {name: front, namespace: inherited}
  spec:
    selector: {app: frontend}
    ports: [{port: 80, targetPort: 8080}]
  YAML
  kubectl apply -f inherited.yaml
  rm -rf inherited.yaml
```

```task id=addons-review-takeover
title: First safe changes to a system you did not build
skill: takeover
kind: review
text: |
  In `inherited`: make the system reachable through its Service without restarting any pod, and mark the object that holds data you could not rebuild with the label `backup=required`.
test: |
  kubectl -n inherited get endpointslices -l kubernetes.io/service-name=front -o jsonpath='{.items[*].endpoints[*].addresses[*]}' | grep -q . &&
  [ "$(kubectl -n inherited get pvc records -o jsonpath='{.metadata.labels.backup}')" = "required" ]
hint: |
  Compare the Service's selector with the pod labels. Find the claim.
solution: |
  kubectl -n inherited patch svc front -p '{"spec":{"selector":{"app":"front"}}}'
  kubectl -n inherited label pvc records backup=required
```

## What to remember

- An add-on is mostly CRDs plus a controller. A CRD without a healthy controller does nothing.
- Check each one by the status of its own objects: `Certificate`, `ExternalSecret`, `Backup`, `HTTPRoute`.
- A changed ConfigMap or Secret restarts nothing. Change the pod template, or run Reloader.
- A backup that was never restored is a hope. Manifests are not data.
- Install add-ons from Git with pinned versions, CRDs first, one upgrade at a time.
- Keep a register with an owner for each. Remove what nobody uses.

## Go deeper

- [CNCF Landscape](https://landscape.cncf.io/): the map of cloud native projects with their maturity level, to check how established a tool is.
- [Platforms white paper](https://tag-app-delivery.cncf.io/whitepapers/platforms/): the CNCF group for application delivery on what an internal platform should offer.
- [Argo CD: cluster bootstrapping](https://argo-cd.readthedocs.io/en/stable/operator-manual/cluster-bootstrapping/): the official app-of-apps pattern for installing a cluster's add-ons.
- [cert-manager documentation](https://cert-manager.io/docs/): the project's guides, including a troubleshooting section for each step of issuance.
- [External Secrets Operator](https://external-secrets.io/latest/): provider pages with the exact permissions and fields for each secret store.
- [Velero documentation](https://velero.io/docs/): read the pages on CSI snapshots and on restores before you rely on it.
- [Amazon EKS Best Practices Guides](https://docs.aws.amazon.com/eks/latest/best-practices/introduction.html): AWS on upgrades, security and cost on EKS.
- [Cloud Native Platform Engineering Associate](https://training.linuxfoundation.org/certification/certified-cloud-native-platform-engineering-associate-cnpa/): a paid Linux Foundation exam whose topic list covers much of this chapter.
