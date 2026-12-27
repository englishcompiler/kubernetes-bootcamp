---
summary: Explain what a container and an image are made of, and diagnose a memory kill and a failed image pull.
time: 45 min
skills: containers
---

"It works on my machine" is the problem containers solve: the program travels together with its files. This chapter shows that a container is not a small computer but an ordinary [[linux-processes|process]] with walls around it, and that an image is a few files with a list.

You will look inside running containers, break one with too much memory, and read the error for an image that does not exist.

## A container is a process with walls

The Linux kernel has no object called "container". A container runtime (the program that starts containers) combines separate kernel features and applies them to a normal process.

| Feature | Question it answers |
|---|---|
| **namespaces** | What can this process **see**? |
| **cgroups** (control groups) | How much may it **use**? |
| **a root filesystem from an image** | Which **files** does it have? |
| **capabilities and seccomp** | Which privileged things may it **do**? |

```mermaid
flowchart TD
  proc["An ordinary process"] --> ns["Namespaces: a private view"]
  proc --> cg["cgroups: a budget"]
  proc --> fs["Root filesystem: from the image"]
  proc --> sec["Capabilities and seccomp: fewer powers"]
```

The process runs directly on the host's kernel. That is why it starts in a fraction of a second, and also why the walls are thinner than those of a virtual machine.

### Namespaces

A **namespace** gives a group of processes their own copy of some part of the system. Inside it, they see only that copy.

| Namespace | What becomes private |
|---|---|
| **pid** | process numbers: your program is PID 1 and sees no other processes |
| **net** | network cards, IP addresses, ports |
| **mnt** | the list of mounted filesystems |
| **uts** | the hostname |
| **ipc** | shared memory and message queues |
| **user** | user IDs: "root" inside can be an ordinary user outside |

Two points matter in practice. First, namespaces are separate walls: they can be shared one at a time. Second, the **user** namespace is often not used, so root in a container is then the same root as on the host. That is one reason to run as a non-root user.

(These are not Kubernetes **namespaces**, which are folders for objects. Same word, different thing.)

### cgroups

A **cgroup** is a group of processes with a budget. The kernel counts what the group uses and enforces limits on:

- **memory**: if the group exceeds its limit and nothing can be freed, the kernel kills a process in it. This is the **OOM** (out of memory) killer, and the process ends with exit code 137.
- **cpu**: the group is paused when it has used its share of each short time window. This is called **throttling**. The program gets slower but does not die.
- **pids**: a limit on the number of processes, so a runaway program cannot fill the system.

The difference between the first two is worth remembering: too much CPU makes you slow, too much memory gets you killed. See [[resources]].

### The root filesystem

Each container gets its own root folder, `/`, filled from an **image**. It sees its own `/bin`, `/etc` and `/usr`, not the host's. Changes go into a thin writable layer on top, which is thrown away with the container. Data that must survive needs a volume ([[storage]]).

## What an image is

An **image** is a package of files plus some instructions for starting the program. It has three parts:

1. **Layers**: compressed **tar** archives (a tar file is many files joined into one). Each layer adds or changes files. Unpack them in order and you have the root filesystem.
2. **Config**: a JSON document saying which user to run as, which command to start, which environment variables to set, and which layers belong.
3. **Manifest**: a JSON list naming the config and the layers, each by its **digest**.

A **digest** is a fingerprint of the content: `sha256:` followed by 64 hexadecimal characters. Change one byte and the digest changes. That makes a digest a name you can trust.

```mermaid
flowchart TD
  tag["tag: shop/api:1.4"] --> man["manifest (JSON)"]
  man --> conf["config (JSON): user, command, env"]
  man --> l1["layer 1: base system (tar.gz)"]
  man --> l2["layer 2: your program (tar.gz)"]
```

Layers are shared. If ten images start from the same base, its layer is stored and downloaded once.

### Tags and digests

A **tag** is a human label such as `1.4` or `latest`. A tag can be moved to point at a different image at any time. A digest cannot: it always means exactly one image.

```sh local
docker pull nginx:1.31
docker pull nginx@sha256:<digest>
```

> [!TRAP]
> `latest` is only a tag that happens to be the default. It does not mean newest, and two machines pulling it at different times can get different programs. Release with tags that are never reused (for example one with the build number or commit), or with digests.

### Registries and pulling

A **registry** stores images and serves them over HTTP. Docker Hub is the default one; cloud providers run their own, and you can run one yourself. A full image name is `registry/repository:tag`, for example `docker.io/library/nginx:1.31`. Without a registry name, `docker.io` is assumed.

A **pull** is a series of requests: get the manifest, then get each blob (the config and layers) that you do not already have, and check every one against its digest.

```mermaid
sequenceDiagram
  participant n as Node
  participant r as Registry
  n->>r: GET manifest for tag 1.4
  r-->>n: manifest with digests
  n->>r: GET config blob
  n->>r: GET layer blobs it lacks
  r-->>n: bytes
  n->>n: check digests, unpack layers
```

### Worked example: the image of this course

The demo application your cluster runs, `bootcamp/app`, is built **without Docker**, by a script in the course's repository (`scripts/registry.mjs`). Reading it shows that there is no magic:

1. It takes the layers of a small base image, `busybox`.
2. It compiles the program into one file, puts that file into a **tar** archive (a 512-byte header with name, size and permissions, then the bytes) and compresses it. That is one new layer.
3. It writes a config: run `/app` as user `65534`, set `VERSION` and `COLOR`, list the digests of the layers.
4. It writes a manifest naming the config and layers with their digests and sizes.
5. It saves everything in a folder with the paths a registry uses, `/v2/bootcamp/app/manifests/v1` and `/v2/bootcamp/app/blobs/sha256:...`.

A plain web server serving that folder **is** a registry, for reading. This is exactly what your browser cluster pulls from. The manifest looks like this (digests shortened):

```json
{
  "schemaVersion": 2,
  "mediaType": "application/vnd.oci.image.manifest.v1+json",
  "config": { "mediaType": "application/vnd.oci.image.config.v1+json", "digest": "sha256:b055…", "size": 654 },
  "layers": [
    { "mediaType": "application/vnd.oci.image.layer.v1.tar+gzip", "digest": "sha256:0ad4…", "size": 1900545 },
    { "mediaType": "application/vnd.oci.image.layer.v1.tar+gzip", "digest": "sha256:bc89…", "size": 2444925 }
  ]
}
```

The first layer is busybox, shared with the `busybox` image. The second is just the program.

## Who starts the container

Kubernetes does not start containers itself. A chain of programs does, each with one job.

```mermaid
flowchart LR
  kubelet["kubelet (node agent)"] -->|"CRI"| cd["containerd"]
  cd -->|"pulls images, manages"| shim["shim"]
  shim -->|"OCI spec"| runc["runc"]
  runc --> p["your process"]
```

- The **kubelet** is the Kubernetes agent on each node. It learns which pods should run there.
- It speaks **CRI** (Container Runtime Interface), a standard API, so that any runtime can be plugged in.
- **containerd** is the usual runtime: it pulls images, unpacks them and supervises containers.
- **runc** does the low-level work of creating namespaces and cgroups and starting the process, then gets out of the way.
- **OCI** (Open Container Initiative) is the body that standardised the image format and how a runtime is told to run a container. Because of it, an image built by Docker runs under containerd.

Docker is a developer tool built on the same pieces. Kubernetes no longer needs Docker itself on the node; it runs the images Docker builds.

## See the walls

```setup
title: Start with a clean cluster
text: This deletes everything in the browser cluster, so the commands below behave as shown.
reset: true
```

Run two pods from two different images.

```sh run
kubectl run web --image=bootcamp/app:v1
kubectl run proxy --image=nginx:1.31
kubectl wait --for=condition=Ready pod/web pod/proxy --timeout=90s
```

```predict
You list the top folder and ask for the hostname in each pod. Which will be the same and which differ?
---
The hostnames differ: each is the pod's own name (its own uts namespace). The files differ too, because each was filled from its own image.
```

```sh run
kubectl exec web -- sh -c 'hostname; ls /'
kubectl exec proxy -- sh -c 'hostname; ls /'
```

```output
web
app
bin
dev
etc
...
proxy
bin
dev
docker-entrypoint.d
docker-entrypoint.sh
etc
...
```

The `web` pod has a file `/app`; the `proxy` pod has nginx's start scripts. Neither sees the other's. A change in one is invisible to the other:

```sh run
kubectl exec proxy -- sh -c 'echo private > /tmp/mine; cat /tmp/mine'
kubectl exec web -- ls /tmp
```

The second command shows no `mine`. Now ask which processes each sees:

```sh run
kubectl exec proxy -- ps
kubectl exec web -- ps
```

Each container counts from PID 1 again. Nginx started a main process and a worker; `web` has one program.

> [!LAB]
> In the browser cluster each pod runs in a tiny Linux machine of its own, not as neighbours on a shared node. Everything you see inside a container behaves the same, but you cannot look at cgroup files here (`/sys/fs/cgroup` is empty) or compare namespaces between two different pods.

## One pod, two containers

A **pod** is one or more containers that are placed together and share some walls, but not all.

```predict
A pod has a web application and a second container. Can the second reach the first on `localhost`? Can it see the first one's files?
---
Yes and no. The containers share the network namespace, so `localhost` works between them. They have separate mount namespaces and root filesystems, so they do not see each other's files unless a volume is mounted in both.
```

```yaml file=pair.yaml apply
apiVersion: v1
kind: Pod
metadata:
  name: pair
spec:
  containers:
    - name: web
      image: bootcamp/app:v1
      resources:
        limits:
          memory: 64Mi
    - name: side
      image: busybox:1.37
      command: [sleep, "3600"]
      resources:
        limits:
          memory: 48Mi
```

```sh run
kubectl wait --for=condition=Ready pod/pair --timeout=60s
kubectl exec pair -c side -- wget -qO- http://localhost:8080/
kubectl exec pair -c side -- ls /
kubectl exec pair -c side -- ps
```

```output
Hello from pair | version v1 | color blue
bin
dev
etc
...
PID   USER     TIME  COMMAND
    1 root      0:00 sleep 3600
    7 root      0:00 ps
```

`-c side` says which container. It reached the web server on `localhost`, but there is no `/app` among its files and no `app` among its processes. Now check the kernel's namespace numbers:

```sh run
kubectl exec pair -c web -- ls -l /proc/self/ns/net /proc/self/ns/mnt
kubectl exec pair -c side -- ls -l /proc/self/ns/net /proc/self/ns/mnt
```

```output
/proc/self/ns/mnt -> mnt:[4026531997]
/proc/self/ns/net -> net:[4026531833]
/proc/self/ns/mnt -> mnt:[4026531999]
/proc/self/ns/net -> net:[4026531833]
```

Same `net` number, different `mnt` numbers. (The numbers may differ for you; compare them only within this pod.) This is how sidecars work, which [[pods]] covers.

## Break it: too much memory

Give a pod a small memory limit and make it use more. The demo application has a path for that, `/admin/hog`, which takes memory and keeps it.

```yaml file=hog.yaml apply
apiVersion: v1
kind: Pod
metadata:
  name: hog
spec:
  containers:
    - name: app
      image: bootcamp/app:v1
      resources:
        limits:
          memory: 64Mi
```

```sh run
kubectl wait --for=condition=Ready pod/hog --timeout=60s
HOG=$(kubectl get pod hog -o jsonpath='{.status.podIP}')
```

```predict
You ask the app to hold 200 MiB with a limit of 64 MiB. Does the request get an answer? What happens to the pod?
---
No answer: the process is killed in the middle of the request. The kernel's OOM killer ends it with SIGKILL, exit code 137, and Kubernetes starts a new container.
```

```sh run fails
wget -qO- "http://$HOG:8080/admin/hog?mb=200"
```

```sh run
sleep 8
kubectl get pod hog
kubectl get pod hog -o jsonpath='{.status.containerStatuses[0].lastState.terminated.exitCode}'
```

```output
NAME   READY   STATUS             RESTARTS     AGE
hog    0/1     CrashLoopBackOff   1 (8s ago)   11s
137
```

`137` is 128 + 9: killed with SIGKILL. `RESTARTS` is 1. The status `CrashLoopBackOff` means the kubelet is waiting a little before starting it again, and the wait grows if it keeps failing. In a moment it runs again, with its memory empty.

```sh run
kubectl logs hog
kubectl describe pod hog | tail -n 8
```

The application's log shows no error: a process killed with SIGKILL gets no chance to say anything. That silence, together with 137, points to the kernel. Watch the restart in **Visualize**.

> [!LOCAL]
> On a real cluster, `kubectl describe pod` shows `Reason: OOMKilled`. The browser cluster reports `Error` with exit code 137. Raising the limit is right only if the program truly needs the memory. A steady climb that never stops is a memory leak.

## Break it: the wrong image

Ask for a tag that does not exist.

```sh run
kubectl run oops --image=bootcamp/app:v9
sleep 12
kubectl get pod oops
kubectl describe pod oops | tail -n 7
```

```output
NAME   READY   STATUS         RESTARTS   AGE
oops   0/1     ErrImagePull   0          12s
Events:
  Warning  Failed   kubelet  Failed to pull image "bootcamp/app:v9": failed to resolve reference "docker.io/bootcamp/app:v9": not found
  Warning  Failed   kubelet  Error: ErrImagePull
  Normal   BackOff  kubelet  Back-off pulling image "bootcamp/app:v9"
```

The status is `ErrImagePull`, then `ImagePullBackOff` while the kubelet waits longer between tries. No container has started, so `kubectl logs` has nothing. The reason is in the **events**.

| Words in the event | Likely cause | Fix |
|---|---|---|
| `not found` | wrong name or tag, or the image was never pushed | correct the name |
| `unauthorized`, `denied` | private registry, no or wrong credentials | add an image pull secret |
| `no such host`, `i/o timeout` | the node cannot reach the registry | network, DNS or proxy |
| `no match for platform` | built only for another processor (amd64 or arm64) | build for both |
| `too many requests` | the registry is limiting you | authenticate or mirror |

Fix the name and create the pod again:

```sh run
kubectl delete pod oops
kubectl run oops --image=bootcamp/app:v1
kubectl wait --for=condition=Ready pod/oops --timeout=90s
```

A pod that belongs to a Deployment is fixed differently: you change the image in the Deployment, and it replaces the pods (see [[deployments]]).

## Build good images

The browser cluster cannot build images, so do this on your own machine with Docker Desktop (or Docker Engine on Linux).

A **Dockerfile** is the recipe. Each instruction makes a layer or changes the config. This one builds a small Go service in two stages:

```dockerfile file=Dockerfile local
FROM golang:1.24 AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 go build -o /out/api .

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /out/api /api
USER 65532:65532
ENTRYPOINT ["/api"]
```

- **Multi-stage**: the first stage has the compiler; the final image gets only the result. The toolchain never ships.
- **Small base**: `distroless` contains almost nothing. Less to download, fewer packages with security problems. The price: no shell for debugging.
- **Order matters**: copy the dependency list and download first. Docker reuses a cached layer until something above it changes, so editing source code does not re-download dependencies.
- **Non-root**: `USER` sets the user. A takeover of the program then yields few powers.
- **`ENTRYPOINT` as a list**: the program becomes PID 1 and receives signals. The string form runs it through a shell.

A `.dockerignore` file keeps files out of the build context, the folder sent to the builder. Without it you can leak secrets and slow every build:

```text
.git
.env
*.log
node_modules
```

> [!WARNING]
> Never put a password or key into an image with `ENV` or `COPY`. Deleting it in a later line does not remove it: it stays in the earlier layer, and anyone with the image can read it.

```sh local
docker build -t shop/api:1.0 .
docker run --rm -d --name api -p 8080:8080 --memory 128m shop/api:1.0
docker history shop/api:1.0
docker inspect shop/api:1.0 --format '{{.Config.User}} {{.Config.Entrypoint}}'
docker stats --no-stream
docker exec api /api -h
docker stop api
```

`history` shows each layer and its size. `inspect` shows the config. `stats` shows memory and CPU against the limit. `exec` starts another program inside a running container; with a distroless image there is no `sh`, so you can only run programs that are in it.

## Tasks

```task id=ctr-capped
title: Run a pod with a memory limit
text: |
  Create a pod named `capped` from `bootcamp/app:v2` that has a memory limit of `48Mi`, and get it ready.
test: |
  [ "$(kubectl get pod capped -o jsonpath='{.spec.containers[0].resources.limits.memory}')" = "48Mi" ] && kubectl get pod capped -o jsonpath='{.status.containerStatuses[0].ready}' | grep -q true
hint: |
  Write a small YAML file like `hog.yaml`, or use `kubectl run ... --overrides`.
solution: |
  kubectl run capped --image=bootcamp/app:v2 --overrides='{"spec":{"containers":[{"name":"capped","image":"bootcamp/app:v2","resources":{"limits":{"memory":"48Mi"}}}]}}'
  kubectl wait --for=condition=Ready pod/capped --timeout=60s
```

```task id=ctr-fix-pull
title: Repair a pod that cannot pull its image
text: |
  First run `kubectl run broken --image=bootcamp/app:does-not-exist` and read why it fails. Then make a pod named `broken` run version `v2` and become ready.
test: |
  kubectl get pod broken -o jsonpath='{.spec.containers[0].image}' | grep -q 'bootcamp/app:v2' && kubectl get pod broken -o jsonpath='{.status.containerStatuses[0].ready}' | grep -q true
hint: |
  Delete the failed pod and create it again with the right image.
solution: |
  kubectl run broken --image=bootcamp/app:does-not-exist
  kubectl delete pod broken
  kubectl run broken --image=bootcamp/app:v2
  kubectl wait --for=condition=Ready pod/broken --timeout=90s
```

```task id=ctr-shared-localhost
title: Two containers that talk over localhost
text: |
  Create a pod named `duo` with two containers: `web` from `bootcamp/app:v1` and `probe` from `busybox:1.37` that sleeps. From `probe`, `http://localhost:8080/` must answer.
test: |
  kubectl exec duo -c probe -- wget -qO- http://localhost:8080/ | grep -q Hello
hint: |
  Copy the idea of `pair.yaml`: two entries under `spec.containers`.
solution: |
  kubectl run duo --image=bootcamp/app:v1 --overrides='{"spec":{"containers":[{"name":"web","image":"bootcamp/app:v1"},{"name":"probe","image":"busybox:1.37","command":["sleep","3600"]}]}}'
  kubectl wait --for=condition=Ready pod/duo --timeout=60s
```

## What to remember

- A container is a process with namespaces (what it sees), cgroups (what it may use) and its own root filesystem, on a shared kernel.
- An image is a manifest, a config and compressed tar layers, each named by a digest.
- A tag can move; a digest cannot. Do not rely on `latest`.
- kubelet, CRI, containerd, runc: each step has one job, and OCI makes images portable.
- Exit 137 with a silent log means SIGKILL, often the memory limit.
- `ErrImagePull` and `ImagePullBackOff` are explained in the pod's events.
- Build small, multi-stage, non-root images and keep secrets out of them.

## Go deeper

- [Images](https://kubernetes.io/docs/concepts/containers/images/): the Kubernetes documentation on image names, pull policy, `ImagePullBackOff` and private registries. Read it before you use a registry that needs a password.
- [Docker: Building best practices](https://docs.docker.com/build/building/best-practices/): Docker's own guide to small, repeatable images: multi-stage builds, base image choice, `.dockerignore`, cache and version pinning.
- [Control Group v2](https://docs.kernel.org/admin-guide/cgroup-v2.html): the Linux kernel documentation for cgroups. The "Memory" and "CPU" interface files show what a limit turns into on the node.
- [How Container Filesystem Works: Building a Docker-like Container From Scratch](https://labs.iximiuz.com/tutorials/container-filesystem-from-scratch): a hands-on tutorial by Ivan Velichko on iximiuz Labs (running the commands needs an account). You build the namespaces and root filesystem yourself.
- [Learning Containers From The Bottom Up](https://labs.iximiuz.com/blog/container-learning-path): Ivan Velichko's study order for containers, runtimes and orchestrators, with further reading for each step.
- [Containers From Scratch (Liz Rice, GOTO 2018)](https://www.youtube.com/watch?v=8fi7uSYlOdc): a talk in which a small container is written live in Go. It is the clearest way to see that there is no magic box.
