---
summary: Explain what a certificate proves, issue and renew certificates, and find out why a TLS connection fails.
time: 50 min
skills: tls
---

Every `https://` address depends on a certificate. When it is wrong or out of date, browsers refuse to connect and programs fail with errors that look mysterious. Expired certificates cause real outages, and the date is known months before.

After this chapter you can read a certificate, follow a TLS handshake, let cert-manager do the renewals, and diagnose the usual failures.

The practice here runs **on your own machine**, because the browser cluster has no `openssl`, no cert-manager and no real outside traffic. Only the review task at the end uses the browser cluster. Its setup is here:

```setup
title: Prepare the cluster for the review task
text: This deletes everything in the browser cluster and creates what the review task at the end of the chapter needs.
reset: true
run: |
  kubectl create deployment db --image=bootcamp/app:v1
  kubectl expose deployment db --port=80 --target-port=8080
  kubectl run api --image=busybox:1.37 --labels=app=api -- sleep 36000
  kubectl run other --image=busybox:1.37 --labels=app=other -- sleep 36000
  kubectl rollout status deploy/db --timeout=90s
  kubectl wait --for=condition=Ready pod/api pod/other --timeout=60s
```

## What TLS gives you

**TLS** (Transport Layer Security) is the protocol under HTTPS. It gives three things:

| Promise | Meaning |
|---|---|
| **Privacy** | nobody in between can read the data |
| **Integrity** | nobody can change it without being noticed |
| **Identity** | you are talking to who you think you are |

Encryption alone is not enough. An encrypted connection to an impostor is still a connection to an impostor. Identity is what certificates are for.

## Keys, certificates and chains

A server has a pair of keys. The **private key** is secret and never leaves the server. The **public key** can be shown to anyone. What one locks or signs, only the other can open or check.

A **certificate** is a signed statement: "this public key belongs to these names, until this date". It contains:

- the **public key**;
- the **SANs** (Subject Alternative Names): the host names it is valid for, such as `shop.example.com`. A wildcard `*.example.com` covers one level: `api.example.com`, not `a.b.example.com`;
- the **validity period**: not before, and not after;
- the **issuer**, and the issuer's signature.

A **Certificate Authority** (CA) is an organisation, or a key, that signs certificates. Your computer ships with a list of CAs it trusts, the **root certificates**. A root usually signs an **intermediate** CA, and the intermediate signs your server certificate. This is the **chain**.

In the diagram, trust flows down from the root that the client already has.

```mermaid
flowchart TD
  root["Root CA<br/>already in the client's trust store"] -->|signs| inter["Intermediate CA<br/>sent by the server"]
  inter -->|signs| leaf["Server certificate<br/>shop.example.com"]
  leaf -->|contains| key["Server's public key"]
```

The server must send its own certificate **and** the intermediates. It does not need to send the root.

## The handshake

Before any data flows, client and server do a **handshake**. This is TLS 1.3, simplified.

```mermaid
sequenceDiagram
  participant C as Client
  participant S as Server
  C->>S: hello: versions, ciphers, key share, server name
  S->>C: hello: chosen cipher, key share
  S->>C: certificate chain and a signature
  C->>C: check chain, names and dates
  S->>C: finished
  C->>S: finished
  C->>S: encrypted HTTP request
  S->>C: encrypted response
```

Two points matter for debugging. The client sends the **server name** (called SNI) first, so one address can serve certificates for many names. And the signature proves that the server holds the private key: a copied certificate alone is useless.

## Where TLS ends

The place that holds the private key and decrypts is where TLS **terminates**.

```mermaid
flowchart LR
  client["Client"] -->|HTTPS| lb["1: load balancer"]
  lb --> proxy["2: Ingress or gateway"]
  proxy --> pod["3: the pod itself"]
```

| Terminate at | Good | Cost |
|---|---|---|
| Load balancer | the cloud manages certificates for you | traffic behind it is plain unless re-encrypted |
| Ingress or gateway | one place in the cluster, automated with cert-manager | plain from proxy to pod |
| Pod | encrypted all the way | every application handles certificates |

**Re-encryption** means the front door decrypts, looks at the request, then opens a new TLS connection to the backend. It keeps layer 7 routing and still encrypts the inside of the network.

**Passthrough** is the opposite: the front door forwards the encrypted bytes and cannot read paths or headers.

### mTLS and service meshes

> [!NOTE]
> [[service-mesh]] covers meshes in depth: how mutual TLS between pods works, Istio, Linkerd and Cilium, and how to decide whether you need one.

In normal TLS only the server proves who it is. In **mutual TLS** (mTLS) the client shows a certificate too. Both sides know each other.

Managing a certificate for every service by hand is too much work. A **service mesh** (Istio, Linkerd, Cilium) does it for you: it issues short-lived certificates to every workload and encrypts traffic between them, usually without changes to your code. A mesh is one more system to run. Adopt it when you need identity between many services.

## Issue a certificate yourself

Making your own small CA shows every part. You need `openssl`, which macOS and Linux have.

```sh local
mkdir tls-lab && cd tls-lab
# 1. the CA: a key and a certificate that signs itself
openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -keyout ca.key -out ca.crt -subj "/CN=Shop Test CA" -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign,cRLSign"
# 2. the server: a key and a certificate signing request
openssl req -newkey rsa:2048 -nodes -keyout tls.key -out tls.csr -subj "/CN=shop.example.com"
# 3. the CA signs the request and adds the names
printf 'subjectAltName=DNS:shop.example.com,DNS:localhost\nbasicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\n' > san.cnf
openssl x509 -req -in tls.csr -CA ca.crt -CAkey ca.key -CAcreateserial -days 90 -out tls.crt -extfile san.cnf
# 4. read what you made
openssl x509 -in tls.crt -noout -subject -issuer -dates -ext subjectAltName
openssl verify -CAfile ca.crt tls.crt
```

The last command prints `tls.crt: OK`. A **signing request** (CSR) holds the public key and the wanted names. The private key never goes to the CA.

```task id=tls-make-ca
title: Issue and verify a certificate
manual: true
text: |
  On your machine: run the commands above. `openssl verify -CAfile ca.crt tls.crt` prints `OK`, and the second command from the bottom shows `DNS:shop.example.com` under the alternative names.
```

## Debug with openssl and curl

Start a test server with your certificate in one terminal (stop it later with Ctrl-C):

```sh local
openssl s_server -accept 18443 -cert tls.crt -key tls.key -www
```

In a second terminal, in the same folder:

```sh local
# what does the server send?
openssl s_client -connect localhost:18443 -servername shop.example.com -CAfile ca.crt </dev/null
# a real request; --resolve points the name at your machine
curl -v --cacert ca.crt --resolve shop.example.com:18443:127.0.0.1 https://shop.example.com:18443/
```

In the `s_client` output, read the `Certificate chain` lines (`s:` is the subject, `i:` the issuer) and the `Verify return code`. `0 (ok)` means trusted. `curl -v` shows the names, the expiry date and `SSL certificate verify ok`.

Now break it on purpose:

```sh local
# no CA given: the client does not trust the issuer
curl --resolve shop.example.com:18443:127.0.0.1 https://shop.example.com:18443/
# a name that is not in the certificate
curl --cacert ca.crt --resolve other.example.com:18443:127.0.0.1 https://other.example.com:18443/
# will it expire within 30 days? (exit status 1 means yes)
openssl x509 -in tls.crt -noout -checkend 2592000
```

```task id=tls-break
title: Read two TLS errors
manual: true
text: |
  On your machine: with the test server running, make both failures happen. You can say which `curl` error means "unknown issuer" and which means "wrong name".
```

> [!TRAP]
> `curl -k` and similar "skip verification" switches make errors disappear by giving up identity. Use them to find out whether trust is the problem, never as the fix.

### The usual failures

| Error mentions | Cause | Fix |
|---|---|---|
| `certificate has expired` | nobody renewed it, or it was renewed but the server still serves the old one | renew, reload; alert weeks before |
| `no alternative certificate subject name matches` | the name is not in the SANs, or the server chose its default certificate | issue with the right names; check SNI |
| `unable to get local issuer certificate` | the server did not send the intermediate, or the client does not know your CA | serve the full chain; give the CA to the client |
| `certificate is not yet valid` | a clock is wrong on one side (**clock skew**) | fix time synchronisation |
| `wrong version number` | TLS spoken to a plain HTTP port | check the port and protocol |

A missing intermediate is sneaky: some browsers fetch or remember it, while `curl` and your services fail.

## TLS Secrets in Kubernetes

Kubernetes keeps a certificate and its key in a Secret of type `kubernetes.io/tls`, with the keys `tls.crt` and `tls.key`:

```sh local
kubectl create secret tls shop-tls --cert=tls.crt --key=tls.key
```

An Ingress or Gateway names this Secret to terminate TLS. Put the full chain in `tls.crt`: server certificate first, then intermediates. A Secret is only encoded, not encrypted, so limit who can read it (see [[rbac]] and [[config]]).

## cert-manager: certificates on autopilot

> [!NOTE]
> cert-manager is one of the add-ons most clusters run. [[platform-addons]] shows it next to ExternalDNS, the External Secrets Operator and the others, and how to install and upgrade them all through Git.

**cert-manager** is an add-on that requests certificates, stores them in Secrets and renews them before they expire. You describe what you want:

| Object | Says |
|---|---|
| `Issuer` | where certificates come from, for one namespace |
| `ClusterIssuer` | the same, for the whole cluster |
| `Certificate` | which names, which issuer, which Secret to fill |

```mermaid
flowchart LR
  cert["Certificate object"] --> cm["cert-manager"]
  issuer["Issuer or ClusterIssuer"] --> cm
  cm <-->|"request and proof"| ca["Certificate Authority"]
  cm --> sec["Secret type tls"]
  sec --> gw["Ingress or gateway"]
```

By default it renews when two thirds of the lifetime have passed. Public certificates keep getting shorter-lived, so manual renewal is not an option.

### ACME: proving you own a name

Public CAs such as Let's Encrypt use the **ACME** protocol. Before issuing, they ask you to prove you control the name, with a **challenge**:

| Challenge | You prove it by | Needs | Wildcards |
|---|---|---|---|
| **HTTP-01** | serving a given file at `http://<name>/.well-known/acme-challenge/...` | port 80 reachable from the internet | no |
| **DNS-01** | creating a given `TXT` record in your DNS zone | API access to the DNS provider | yes |

DNS-01 also works for names that are not reachable from outside. While testing, use the CA's **staging** service: the real one has strict rate limits.

```yaml
apiVersion: cert-manager.io/v1
kind: ClusterIssuer
metadata:
  name: letsencrypt-staging
spec:
  acme:
    server: https://acme-staging-v02.api.letsencrypt.org/directory
    email: <your-email>
    privateKeySecretRef: {name: letsencrypt-staging-key}
    solvers:
    - http01:
        ingress: {ingressClassName: traefik}
```

### Try it with your own CA

You can run the whole cycle on `kind` with no public domain, using a CA of your own. You need Docker Desktop, `kind` and Helm (see [[helm]]).

```sh local
kind create cluster --name certs
helm install cert-manager oci://quay.io/jetstack/charts/cert-manager -n cert-manager --create-namespace --set crds.enabled=true --wait
```

```yaml file=issuers.yaml local
apiVersion: cert-manager.io/v1
kind: ClusterIssuer
metadata:
  name: selfsigned
spec:
  selfSigned: {}
---
apiVersion: cert-manager.io/v1
kind: Certificate
metadata:
  name: lab-ca
  namespace: cert-manager
spec:
  isCA: true
  commonName: lab-ca
  secretName: lab-ca
  issuerRef: {name: selfsigned, kind: ClusterIssuer}
---
apiVersion: cert-manager.io/v1
kind: ClusterIssuer
metadata:
  name: lab-ca
spec:
  ca:
    secretName: lab-ca
---
apiVersion: cert-manager.io/v1
kind: Certificate
metadata:
  name: shop
  namespace: default
spec:
  secretName: shop-tls
  dnsNames: [shop.example.com]
  duration: 2160h      # 90 days
  renewBefore: 720h    # renew 30 days early
  issuerRef: {name: lab-ca, kind: ClusterIssuer}
```

```sh local
kubectl apply -f issuers.yaml
kubectl wait --for=condition=Ready certificate/shop --timeout=90s
kubectl describe certificate shop
kubectl get secret shop-tls -o jsonpath='{.data.tls\.crt}' | base64 -d | openssl x509 -noout -subject -issuer -dates
```

When a certificate stays not ready, follow the objects cert-manager creates and read their events: `Certificate`, then `CertificateRequest`, and for ACME also `Order` and `Challenge`.

```task id=tls-certmanager
title: Get a certificate from cert-manager
manual: true
text: |
  On your machine: apply `issuers.yaml`. `kubectl get certificate shop` shows `READY True`, and the last command prints `issuer=CN=lab-ca`. Delete the cluster with `kind delete cluster --name certs` when you are done.
```

## The cluster's own certificates

A Kubernetes cluster runs on TLS too. It has its own private CA. The API server, the kubelets and etcd all prove who they are with certificates from it (see [[architecture]]).

Your **kubeconfig** often holds a client certificate as your login. Clusters built with `kubeadm` issue these for **one year**. Upgrading the cluster renews the control plane's certificates. A cluster that is left alone stops working on its birthday, and `kubectl` reports `x509: certificate has expired`.

```sh local
# when does my kubectl login expire? (only if your kubeconfig uses a client certificate)
kubectl config view --raw --minify -o jsonpath='{.users[0].user.client-certificate-data}' | base64 -d | openssl x509 -noout -enddate
```

On a `kubeadm` control-plane node, `kubeadm certs check-expiration` lists all of them and `kubeadm certs renew all` renews them; then restart the control-plane components. Managed clusters do this for you.

Put every expiry date (public certificates, cluster certificates, domain names, signing keys) under **one alert** that fires weeks ahead.

## Review

```task id=tls-review-netpol
title: Protect the database
skill: netpol
kind: review
text: |
  The cluster runs a Deployment `db` with a Service, and two pods, `api` and `other`. Make sure that only pods labelled `app=api` can connect to `db`.
test: |
  kubectl exec api -- wget -T 3 -qO- http://db | grep -q Hello && ! kubectl exec other -- wget -T 3 -qO- http://db
hint: |
  One NetworkPolicy that selects the `db` pods and allows ingress from `app: api` on the pod's port. If the pods are missing, press the setup button at the top of the page.
solution: |
  printf 'apiVersion: networking.k8s.io/v1\nkind: NetworkPolicy\nmetadata: {name: db-only-api}\nspec:\n  podSelector: {matchLabels: {app: db}}\n  ingress:\n  - from:\n    - podSelector: {matchLabels: {app: api}}\n    ports:\n    - {port: 8080}\n' > db-policy.yaml
  kubectl apply -f db-policy.yaml
  sleep 3
```

## What to remember

- TLS gives privacy, integrity and identity. The certificate provides the identity.
- A certificate binds a public key to names (SANs) until a date, signed by a CA.
- The server must send its certificate and the intermediates.
- Know where TLS ends, and whether the hop behind it needs encryption too.
- cert-manager issues and renews. HTTP-01 needs a reachable port 80; DNS-01 allows wildcards.
- Debug with `openssl s_client` and `curl -v`: check expiry, names, chain, then the clock.
- Expiry is the most predictable outage there is. Alert on it.

## Go deeper

- [Secrets: TLS Secrets](https://kubernetes.io/docs/concepts/configuration/secret/#tls-secrets): the Kubernetes documentation on the exact format of the `kubernetes.io/tls` Secret.
- [Troubleshooting](https://cert-manager.io/docs/troubleshooting/): the cert-manager documentation. How to walk from `Certificate` to `CertificateRequest`, issuer, order and challenge when nothing is issued.
- [Annotated Gateway resource](https://cert-manager.io/docs/usage/gateway/): the cert-manager documentation. Getting certificates for a Gateway's listeners automatically.
- [Challenge Types](https://letsencrypt.org/docs/challenge-types/): Let's Encrypt. The trade-offs of HTTP-01, DNS-01 and TLS-ALPN-01, from the certificate authority itself.
- [Everything you should know about certificates and PKI but are too afraid to ask](https://smallstep.com/blog/everything-pki/): Mike Malone, Smallstep. A long, clear explanation of keys, certificates, chains and how to run your own CA.
- [Certificate Management with kubeadm](https://kubernetes.io/docs/tasks/administer-cluster/kubeadm/kubeadm-certs/): the Kubernetes documentation. Expiry checks, manual renewal and what to restart afterwards.
- [The Illustrated TLS 1.3 Connection](https://tls13.xargs.org/): a deep dive that explains every byte of a real handshake.
