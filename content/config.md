---
summary: Give an app its settings and passwords without rebuilding the image, and know what happens when they change.
time: 60 min
skills: config
---

The same image should run on your laptop, in testing and in production. What differs is the settings: addresses, feature switches, log levels, passwords. Kubernetes keeps those outside the image in two objects, **ConfigMaps** and **Secrets**, and hands them to pods.

## Why keep settings outside the image

A widely used set of rules for web services, the [twelve-factor app](https://12factor.net/config), puts it this way: store configuration in the environment, not in the code. The reasons are practical:

- **One image, many places.** You test exactly the bytes you release. Only the settings differ.
- **Change without a build.** Changing a log level should not need a new image.
- **Secrets stay out of the image.** Anyone who can download an image can read everything in it.

Follow how one image becomes two running setups.

```mermaid
flowchart TD
  img["Image bootcamp/app:v1<br/>the same everywhere"] --> t["Pod in testing"]
  img --> p["Pod in production"]
  ct["ConfigMap + Secret<br/>(testing)"] --> t
  cp["ConfigMap + Secret<br/>(production)"] --> p
```

A **ConfigMap** holds ordinary settings. A **Secret** holds sensitive ones. Both are lists of key and value pairs stored in the cluster, per namespace. A pod can receive them in two ways: as **environment variables** or as **files**.

```mermaid
flowchart LR
  cm["ConfigMap"] -->|"env / envFrom"| env["Environment variables"]
  cm -->|"volume"| files["Files in a folder"]
  sec["Secret"] --> env
  sec --> files
  env --> app["Your program"]
  files --> app
```

## Make a ConfigMap and a Secret

```setup
title: Start with a clean cluster
text: This deletes everything in the browser cluster, so the commands below behave as shown.
reset: true
```

```sh run
kubectl create configmap app-config --from-literal=MESSAGE="hello from a ConfigMap" --from-literal=COLOR=purple
kubectl create secret generic app-secret --from-literal=API_TOKEN=s3cr3t-example-value --from-literal=DB_PASSWORD=not-a-real-password
kubectl get configmap app-config -o yaml
```

```output
apiVersion: v1
data:
  COLOR: purple
  MESSAGE: hello from a ConfigMap
kind: ConfigMap
metadata:
  name: app-config
  namespace: default
```

The same thing as a file, which is what you keep in your repository:

```yaml
apiVersion: v1
kind: ConfigMap
metadata:
  name: app-config
data:
  COLOR: purple
  MESSAGE: hello from a ConfigMap
  app.properties: |       # a whole file can be one value
    retries=3
    timeout=5s
```

Values are always strings. `binaryData` holds bytes that are not text. One ConfigMap or Secret can be at most about 1 MiB: it is for settings, not for data.

### Secrets

```predict
You ask for the Secret as YAML. Can you read the password?
---
Almost. The values are shown in base64, which is a way to write bytes as letters and digits. Anyone can turn it back. It is not encryption.
```

```sh run
kubectl get secret app-secret -o yaml
kubectl describe secret app-secret
kubectl get secret app-secret -o jsonpath='{.data.API_TOKEN}' | base64 -d; echo
```

```output
data:
  API_TOKEN: czNjcjN0LWV4YW1wbGUtdmFsdWU=
  DB_PASSWORD: bm90LWEtcmVhbC1wYXNzd29yZA==
type: Opaque
...
API_TOKEN:    20 bytes
DB_PASSWORD:  19 bytes
s3cr3t-example-value
```

`describe` hides the values, `get -o yaml` does not. When you write a Secret in YAML you may use `stringData:` with plain text and let the API server encode it.

The `type` tells Kubernetes and tools what the Secret holds:

| Type | For |
|---|---|
| `Opaque` | anything (the default) |
| `kubernetes.io/tls` | a certificate and key, see [[tls-certificates]] |
| `kubernetes.io/dockerconfigjson` | login for a private image registry |
| `kubernetes.io/basic-auth`, `ssh-auth` | a user name and password, or an SSH key |
| `kubernetes.io/service-account-token` | a token for a ServiceAccount |

### Who can read a Secret

```mermaid
flowchart TD
  s[("Secret, stored in etcd")]
  s --- a["Anyone with RBAC 'get' or 'list'<br/>on secrets in the namespace"]
  s --- b["Anyone who can create a pod<br/>in the namespace (they can mount it)"]
  s --- c["Anyone with access to etcd<br/>or its backups, if not encrypted"]
  s --- d["Root on a node that runs a pod using it"]
```

**etcd** is the database where the cluster stores all its objects. By default Secrets are stored there without real encryption; a production cluster turns on **encryption at rest**. Access is controlled with [[rbac]]. Never commit a Secret file to a repository: how teams manage real secrets is in [[secrets-supply-chain]].

## Give them to a pod

This Deployment uses every method at once. Read the comments.

```yaml file=files.yaml apply
apiVersion: v1
kind: ConfigMap
metadata:
  name: app-files
data:
  greeting.txt: greeting read from a file
  extra.txt: second file
```

```yaml file=web.yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
spec:
  replicas: 1
  selector:
    matchLabels: {app: web}
  template:
    metadata:
      labels: {app: web}
    spec:
      containers:
      - name: app
        image: bootcamp/app:v1
        envFrom:                      # every key becomes a variable
        - configMapRef: {name: app-config}
        - secretRef: {name: app-secret}
        env:                          # one variable at a time
        - {name: COLOR, value: orange}
        - {name: MESSAGE_FILE, value: /etc/app/greeting.txt}
        - name: POD_NAME              # the downward API
          valueFrom: {fieldRef: {fieldPath: metadata.name}}
        - name: NODE_NAME
          valueFrom: {fieldRef: {fieldPath: spec.nodeName}}
        - name: MEMORY_LIMIT
          valueFrom: {resourceFieldRef: {resource: limits.memory, divisor: 1Mi}}
        resources: {limits: {memory: 64Mi}}
        volumeMounts:
        - {name: files, mountPath: /etc/app}
        - {name: files, mountPath: /etc/single/greeting.txt, subPath: greeting.txt}
        - {name: podinfo, mountPath: /etc/podinfo}
      volumes:
      - name: files
        configMap: {name: app-files}
      - name: podinfo
        downwardAPI:
          items:
          - path: labels
            fieldRef: {fieldPath: metadata.labels}
```

The course app shows `MESSAGE`, `COLOR` and the file named by `MESSAGE_FILE` on its front page.

```predict
`COLOR` is `purple` in the ConfigMap, but `env` sets it to `orange`. Which one does the app get?
---
`orange`. A value in `env` beats the same name from `envFrom`.
```

```sh run
kubectl apply -f web.yaml
kubectl rollout status deploy/web --timeout=90s
kubectl exec deploy/web -- wget -qO- http://localhost:8080/
kubectl exec deploy/web -- wget -qO- http://localhost:8080/env
```

```output
Hello from web-659cfc77df-7h7s8 | version v1 | color orange
message: hello from a ConfigMap
file /etc/app/greeting.txt: greeting read from a file
API_TOKEN=(hidden, 20 characters)
COLOR=orange
DB_PASSWORD=(hidden, 19 characters)
MEMORY_LIMIT=64
MESSAGE=hello from a ConfigMap
NODE_NAME=tab-1
POD_NAME=web-659cfc77df-7h7s8
...
```

The app hides values whose names look secret. Your own programs should never print them either.

**Order of precedence**, strongest first:

1. `env` entries in the pod.
2. `envFrom` sources; if two define the same key, the **later** one in the list wins.
3. Variables built into the image.

### The downward API

The **downward API** lets a pod learn facts about itself without talking to the API server: its name, namespace, IP, node, labels and resource limits. Fields come as variables (`fieldRef`, `resourceFieldRef`) or as files. It is useful for log lines, metrics labels and for programs that size their memory use from the limit.

### Files, and the subPath trap

Look at the mounted files.

```sh run
kubectl exec deploy/web -- ls -l /etc/app /etc/single
kubectl exec deploy/web -- cat /etc/podinfo/labels
```

```output
/etc/app:
lrwxrwxrwx  extra.txt -> ..data/extra.txt
lrwxrwxrwx  greeting.txt -> ..data/greeting.txt

/etc/single:
-rw-r--r--  greeting.txt
app="web"
pod-template-hash="659cfc77df"
```

Mounting a whole volume puts one file per key in the folder, and **hides** whatever the image had there. The files are links into a hidden folder. On a real cluster the kubelet swaps that folder when the ConfigMap changes, so the files update.

`subPath` mounts one file into an existing folder without hiding the rest. The price: it is a plain copy made at start, and **it never updates**.

### Variables or files?

| | Environment variables | Mounted files |
|---|---|---|
| Good for | a few short values: addresses, switches, limits | whole config files, certificates, long text |
| Change | needs a new pod | updates in place (not with `subPath`) |
| Visible to | every child process, debug pages, crash reports | only code that opens the file |
| Needs from the program | nothing | reading the file, and rereading it to pick up changes |

You can also mount only some keys and choose their file names and permissions. This shows the fields; it is not one of the files you apply:

```yaml
volumes:
- name: tls
  secret:
    secretName: web-tls
    defaultMode: 0400        # read-only for the owner
    items:
    - key: tls.crt
      path: server.crt       # the file name inside the mount folder
```

A key that you do not list in `items` is not mounted. A listed key that does not exist makes the pod fail to start, the same way a missing ConfigMap does.

Secret volumes are held in the node's memory and not written to its disk. That is one more reason to prefer files for sensitive values.

## Changing configuration

```predict
You change `MESSAGE` in the ConfigMap. The pod is running. What will the app say in a minute?
---
The old message. A program's environment is fixed when it starts. Kubernetes does not restart pods because a ConfigMap changed.
```

```sh run
kubectl patch configmap app-config -p '{"data":{"MESSAGE":"changed message"}}'
kubectl patch configmap app-files -p '{"data":{"greeting.txt":"changed file"}}'
sleep 30
kubectl exec deploy/web -- wget -qO- http://localhost:8080/
```

```output
Hello from web-659cfc77df-7h7s8 | version v1 | color orange
message: hello from a ConfigMap
file /etc/app/greeting.txt: greeting read from a file
```

What updates, and when:

| How the pod got the value | After you change the ConfigMap or Secret |
|---|---|
| environment variable | never. Restart the pod |
| volume | the file changes after up to about a minute. The program must reread it |
| volume with `subPath` | never. Restart the pod |

> [!LAB]
> In the browser cluster mounted files are read once, when the pod starts. So the file did not change either. On a real cluster it would have, after a short delay.

To pick up new values, replace the pods:

```sh run
kubectl rollout restart deploy/web
kubectl rollout status deploy/web --timeout=90s
kubectl exec deploy/web -- wget -qO- http://localhost:8080/
```

```output
message: changed message
file /etc/app/greeting.txt: changed file
```

Open **Visualize** and see the new ReplicaSet replace the pod.

```mermaid
flowchart LR
  edit["Edit ConfigMap"] --> nothing["Running pods<br/>unchanged"]
  edit --> how{"Make it take effect"}
  how --> restart["rollout restart"]
  how --> sum["checksum annotation<br/>in the pod template"]
  how --> name["new ConfigMap name<br/>in the template"]
  restart --> roll["New pods"]
  sum --> roll
  name --> roll
```

Release tools automate the last two. A **checksum annotation** is a fingerprint of the config put into the pod template: when the config changes, the fingerprint changes, and a change to the template starts a rollout (see [[deployments]]). [[helm]] and [[kustomize]] do this for you.

```sh local
# the checksum trick, by hand: put a fingerprint of the config into the template
kubectl patch deploy web -p '{"spec":{"template":{"metadata":{"annotations":{"config-version":"2"}}}}}'
```

A tool computes that value from the config content, so you never have to remember it. By hand, any new value works.

```task id=config-fresh
title: Publish a new message
text: |
  Make the running `web` app answer with the message `fresh settings`.
test: |
  kubectl exec deploy/web -- wget -qO- http://localhost:8080/ | grep -q 'message: fresh settings'
hint: |
  Change the ConfigMap, then replace the pods.
solution: |
  kubectl patch configmap app-config -p '{"data":{"MESSAGE":"fresh settings"}}'
  sleep 2
  kubectl rollout restart deploy/web
  kubectl rollout status deploy/web --timeout=90s
```

## Immutable ConfigMaps and Secrets

Set `immutable: true` and the data can never change. This protects against an accidental edit that breaks every pod at its next restart, and it lets the cluster stop watching the object. To change the settings you create a new object with a new name, such as `app-config-v2`, and point the pod at it.

```sh run
kubectl create configmap fixed --from-literal=a=1
kubectl patch configmap fixed -p '{"immutable":true}'
```

```sh run fails
kubectl patch configmap fixed -p '{"data":{"a":"2"}}'
```

```output
The ConfigMap "fixed" is invalid: data: Forbidden: field is immutable when `immutable` is set
```

## Break it: a missing key or object

These two pods ask for things that do not exist: one for a key, one for a whole ConfigMap.

```yaml file=broken.yaml apply
apiVersion: v1
kind: Pod
metadata:
  name: nokey
spec:
  containers:
  - name: c
    image: busybox:1.37
    command: ["sleep", "3600"]
    env:
    - name: REGION
      valueFrom:
        configMapKeyRef: {name: app-config, key: REGION}
    resources: {limits: {memory: 48Mi}}
---
apiVersion: v1
kind: Pod
metadata:
  name: nomap
spec:
  containers:
  - name: c
    image: busybox:1.37
    command: ["sleep", "3600"]
    envFrom:
    - configMapRef: {name: nothing-here}
    resources: {limits: {memory: 48Mi}}
```

```sh run
sleep 15
kubectl get pods nokey nomap
kubectl describe pod nokey
kubectl describe pod nomap
```

```output
NAME    READY   STATUS                       RESTARTS   AGE
nokey   0/1     CreateContainerConfigError   0          20s
nomap   0/1     CreateContainerConfigError   0          20s
...
  Warning  Failed  Error: couldn't find key REGION in ConfigMap default/app-config
  Warning  Failed  Error: configmap "nothing-here" not found
```

`CreateContainerConfigError` means the pod was placed, but the container could not be built because of its configuration. The event names the exact key or object. There are no logs, because nothing ran. The kubelet keeps trying, so once you create what is missing, the pod starts on its own.

A missing ConfigMap used as a **volume** looks different: the pod stays in `ContainerCreating` with a `FailedMount` event.

If a setting is truly optional, say so with `optional: true` in the reference. Then the pod starts without it.

```task id=config-repair
title: Fix both broken pods
text: |
  Get `nokey` and `nomap` running without deleting or editing the pods.
test: |
  [ "$(kubectl get pod nokey -o jsonpath='{.status.containerStatuses[0].ready}')" = "true" ] && [ "$(kubectl get pod nomap -o jsonpath='{.status.containerStatuses[0].ready}')" = "true" ]
hint: |
  Give the cluster what each event says is missing.
solution: |
  kubectl patch configmap app-config -p '{"data":{"REGION":"north"}}'
  kubectl create configmap nothing-here --from-literal=HELLO=world
  kubectl wait --for=condition=Ready pod/nokey pod/nomap --timeout=90s
```

## In production

```sh local
# create or update a ConfigMap from a file, safely repeatable
kubectl create configmap app-config --from-file=app.properties --dry-run=client -o yaml | kubectl apply -f -

# who may read secrets in a namespace
kubectl auth can-i get secrets -n shop --as=system:serviceaccount:shop:api
```

- Keep ConfigMaps in version control next to the Deployment. Do not edit them by hand in a running cluster.
- Keep Secret **values** out of version control. Use an external secret store or encrypted files ([[secrets-supply-chain]]).
- Prefer mounted files for secrets. Environment variables are easy to leak through error reports and debug pages.
- Let the program check its settings at start and exit with a clear message. A loud failure in a rollout is better than a quiet wrong value.
- Name things by what they are for, such as `api-config` and `api-secrets`, one set per app. A shared ConfigMap that ten apps read is hard to change safely, because you cannot tell who depends on which key.
- Watch out for the copy that drifts: if someone edits a ConfigMap in the cluster and the next release applies the file from the repository, the edit disappears.

## Review

```task id=config-review-deployments
title: Release and roll back
skill: deployments
kind: review
text: |
  Create a Deployment `edge` with two replicas of `bootcamp/app:v1`. Release `bootcamp/app:v2`, then roll back to the first version. All pods must be ready.
test: |
  [ "$(kubectl get deploy edge -o jsonpath='{.spec.template.spec.containers[0].image}')" = "bootcamp/app:v1" ] && [ "$(kubectl get deploy edge -o jsonpath='{.status.readyReplicas}')" = "2" ] && [ "$(kubectl get deploy edge -o jsonpath='{.metadata.annotations.deployment\.kubernetes\.io/revision}')" -ge 3 ]
hint: |
  `set image`, `rollout status`, `rollout undo`.
solution: |
  kubectl create deployment edge --image=bootcamp/app:v1 --replicas=2
  kubectl rollout status deploy/edge --timeout=90s
  kubectl set image deploy/edge app=bootcamp/app:v2
  kubectl rollout status deploy/edge --timeout=90s
  kubectl rollout undo deploy/edge
  kubectl rollout status deploy/edge --timeout=90s
```

## What to remember

- ConfigMaps hold settings, Secrets hold sensitive values. Both arrive as environment variables or files.
- Base64 is not encryption. Whoever can read the Secret, or create pods beside it, can read the value.
- `env` beats `envFrom`; among `envFrom` sources the later one wins.
- Environment variables never update. Files update after a delay, except with `subPath`.
- To apply a change, roll the pods: restart, checksum annotation or a new name.
- `CreateContainerConfigError` names the missing key or object in its events.
- The downward API gives a pod facts about itself.

## Go deeper

- [ConfigMaps](https://kubernetes.io/docs/concepts/configuration/configmap/): the official page on every way to use a ConfigMap and on immutable ones.
- [Updating Configuration via a ConfigMap](https://kubernetes.io/docs/tutorials/configuration/updating-configuration-via-a-configmap/): an official tutorial that shows what changes and what does not, for files, variables and sidecars.
- [Good practices for Kubernetes Secrets](https://kubernetes.io/docs/concepts/security/secrets-good-practices/): the Kubernetes project's advice for cluster administrators and developers: least privilege, encryption and external stores.
- [Encrypting Confidential Data at Rest](https://kubernetes.io/docs/tasks/administer-cluster/encrypt-data/): how to have the API server encrypt Secrets before they reach etcd, and how to verify it. Managed clusters do this in their own way.
- [The Twelve-Factor App: Config](https://12factor.net/config): the short argument for keeping settings outside the build.
- [External Secrets Operator: Overview](https://external-secrets.io/latest/introduction/overview/): the project's own account of copying values from a cloud secret manager or vault into Kubernetes Secrets.
- [Sealed Secrets](https://github.com/bitnami/sealed-secrets): a controller and command line tool that encrypt a Secret so the encrypted form can be kept in Git.
