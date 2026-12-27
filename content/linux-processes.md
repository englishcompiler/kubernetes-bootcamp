---
summary: Read a process's ID, user, signals, exit code and listening address, and use them to explain why a container stopped or cannot be reached.
time: 45 min
skills: linux
---

A container is a Linux process. When a pod restarts, refuses connections or cannot write a file, Kubernetes is only reporting what Linux did. This chapter gives you the parts of Linux that explain those reports.

You will look inside running pods and read the evidence yourself.

## A process

A **program** is a file on disk. A **process** is one running copy of it: the code in memory, plus some facts the kernel keeps about it. The **kernel** is the core of the operating system; it starts processes and decides what they may do.

Every process has:

| Fact | Meaning |
|---|---|
| **PID** | its process ID, a number |
| **PPID** | the PID of the process that started it, its **parent** |
| **user and group** | numbers that decide what it may open and change |
| **environment** | a list of `NAME=value` settings it got at start |
| **open files** | including three standard ones: input, output and errors |
| **exit status** | a number it leaves behind when it ends |

A new process is always started by another one. That gives a family tree, which starts at one process with PID 1.

```mermaid
flowchart TD
  one["PID 1: the first process"] --> a["PID 7: shell"]
  one --> b["PID 12: worker"]
  a --> c["PID 20: ps"]
```

When a process ends, the kernel keeps its exit status until the parent reads it. A finished process whose status nobody has read is called a **zombie**. It uses no memory or CPU, only an entry in the process table. If a parent dies first, its children are handed to PID 1, which must read their statuses too.

## PID 1 is special

PID 1 is the first process of a system. In a container, PID 1 is usually your program, because the container starts it directly. It has two extra duties and one odd protection:

1. It should collect finished children, or zombies pile up.
2. When it ends, the whole container ends. Every other process in it is killed.
3. The kernel does not apply the **default** action of a signal to it. A signal that PID 1 has not asked to handle is simply ignored.

The third point surprises people, and you will see it happen.

## Signals

A **signal** is a small message the kernel delivers to a process. It carries no data, only a number. These are the ones you meet:

| Signal | Number | Sent by | Meaning | Can the program catch it? |
|---|---|---|---|---|
| `SIGHUP` | 1 | a closed terminal | many servers treat it as "read your configuration again" | yes |
| `SIGINT` | 2 | Ctrl-C | "stop what you are doing" | yes |
| `SIGKILL` | 9 | `kill -9`, the kernel, Kubernetes | "end now". No cleanup | **no** |
| `SIGSEGV` | 11 | the kernel | the program used memory it may not | yes, but rarely useful |
| `SIGTERM` | 15 | `kill`, Kubernetes | "please finish and exit" | yes |

A program can **handle** a signal (run its own code), **ignore** it, or leave the default action, which for most of these is to die. `SIGKILL` can be neither handled nor ignored.

This is how a polite stop works: send `SIGTERM`, wait, and send `SIGKILL` if the program is still there. Kubernetes does exactly that when it stops a container.

```mermaid
sequenceDiagram
  participant k as Kubernetes
  participant p as Your program (PID 1)
  k->>p: SIGTERM (please finish)
  p->>p: finish open requests, close files
  alt exits in time
    p-->>k: exit 0
  else still running after the grace period (30 s by default)
    k->>p: SIGKILL
    p-->>k: exit 137
  end
```

## Exit codes

When a process ends it leaves an **exit code** from 0 to 255. Zero means success. Anything else means something went wrong, and the number gives a first clue.

| Code | Meaning | First thought |
|---|---|---|
| 0 | finished successfully | for a server: why did it think it was done? |
| 1 | general failure | read the last log line |
| 2 | often wrong usage, such as a bad option | read the logs |
| 126 | found, but could not be executed | a file without permission to run |
| 127 | command not found | a typo, or the image does not contain it |
| 128 + n | ended by signal number n | find the signal |
| 137 | 128 + 9: `SIGKILL` | out of memory, or it did not stop in time |
| 143 | 128 + 15: `SIGTERM` | it was asked to stop and did not handle the signal |

The rule "128 + n" comes from the shell and from container runtimes: they turn "killed by signal 9" into the number 137.

```predict
A shell script runs `exit 3`. Separately, another script's child is killed with `kill -9`. What exit codes do you expect?
---
3 and 137. The first is whatever the program chose. The second is 128 plus the signal number 9.
```

## See it in pods

```setup
title: Start with a clean cluster
text: This deletes everything in the browser cluster, so the commands below behave as shown.
reset: true
```

Start two pods. `client` is a small set of Linux tools that sleeps for an hour, so you have somewhere to type commands. `web` is the course's demo web application.

```sh run
kubectl run client --image=busybox:1.37 -- sleep 3600
kubectl run web --image=bootcamp/app:v1
kubectl wait --for=condition=Ready pod/client pod/web --timeout=60s
```

`kubectl exec` runs a command inside a running container. What comes after `--` is that command.

```sh run
kubectl exec client -- ps
kubectl exec web -- ps
```

```output
PID   USER     TIME  COMMAND
    1 root      0:00 sleep 3600
    2 root      0:00 ps
PID   USER     TIME  COMMAND
    1 nobody    0:00 /app
    7 nobody    0:00 ps
```

In each container your program is PID 1, and it sees only its own processes. `ps` is itself a process, so it lists itself. The users differ: `client` runs as `root`, `web` as `nobody`.

### Parent and child

Start a background child inside `client` and ask for the parent of each process.

```sh run
kubectl exec client -- sh -c 'sleep 100 & sleep 1; ps -o pid,ppid,user,comm'
```

```output
PID   PPID  USER     COMMAND
    1     0 root     sleep
    4     0 root     ps
    5     4 root     sleep
```

`&` starts a command in the background. PID 5 is the background `sleep`; its parent is PID 4. PID 4 was started by `exec`, from outside the container, so inside it has no visible parent (PPID 0).

### What the kernel knows: `/proc`

`/proc` is not a real folder on disk. The kernel creates its files on demand to show you its own records. Each process has a folder named after its PID.

```sh run
kubectl exec web -- grep -E "Name|State|Uid|Gid|Threads|SigCgt" /proc/1/status
kubectl exec web -- cat /proc/1/cmdline
```

```output
Name:	app
State:	S (sleeping)
Uid:	65534	65534	65534	65534
Gid:	65534	65534	65534	65534
Threads:	6
SigCgt:	fffffffd7fc1feff
```

`State: S` means it is waiting for something, such as a request. `Uid` 65534 is the user `nobody`. `SigCgt` is a long number whose bits say which signals the process catches. You do not need to decode it; it only matters that the kernel keeps this list. The second command shows the exact command line.

## Users and permissions

Linux does not care about user names. It checks numbers. User 0 is **root**, and it may do nearly anything. Every other user is restricted by file permissions.

A file has an owner, a group and three sets of permissions: read (`r`), write (`w`) and execute (`x`), for the owner, the group and everyone else.

```sh run
kubectl exec client -- id
kubectl exec web -- id
kubectl exec web -- ls -l /app
```

```output
uid=0(root) gid=0(root)
uid=65534(nobody) gid=65534(nobody)
-rwxr-xr-x    1 root     root       6029436 Jan  1  1970 /app
```

The program file `/app` belongs to root. Others may read and run it (`r-x`) but not change it. So the running application, which is `nobody`, cannot modify its own program.

```predict
The application runs as user 65534. Can it create a new file in the top folder `/`?
---
No. The folder `/` belongs to root and others have no write permission on it. The kernel answers "Permission denied".
```

```sh run fails
kubectl exec web -- sh -c 'echo x > /file'
```

```output
sh: can't create /file: Permission denied
command terminated with exit code 1
```

> [!WHY]
> Running as non-root limits the damage if an attacker takes over your program: they get an unprivileged user, not the administrator of the container. [[pod-security]] makes Kubernetes enforce it.

## Environment variables and standard output

An **environment variable** is a `NAME=value` pair that a process receives when it starts. It is the usual way to configure a container. A change made later does not reach a running process, because it already has its own copy. Set it on a pod with `--env`:

```sh run
kubectl run printer --image=busybox:1.37 --restart=Never --env=GREETING=hello -- sh -c 'env; echo to-stdout; echo to-stderr >&2'
kubectl wait --for=jsonpath='{.status.phase}'=Succeeded pod/printer --timeout=60s
kubectl logs printer
```

```output
HOSTNAME=printer
HOME=/root
GREETING=hello
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
...
to-stdout
to-stderr
```

Every process has three standard streams:

- **standard input** (number 0),
- **standard output**, or **stdout** (number 1),
- **standard error**, or **stderr** (number 2), meant for problems.

`>&2` sends output to stderr. `kubectl logs` shows both. This is why applications in containers should **write logs to stdout and stderr, not to a file**. The container runtime collects the two streams for you, and they survive as long as the pod does. A log file inside the container is invisible to `kubectl logs` and vanishes with the container.

## Reading exit codes from pods

Now make five programs end in five ways. `--restart=Never` tells Kubernetes not to start them again.

```predict
Which of these gets 0, which 3, which 126, which 127, and which 143? `true`, `exit 3`, running a file that is not executable, running a command that does not exist, and a child killed with SIGTERM.
---
`true` gives 0, `exit 3` gives 3, the non-executable file gives 126, the missing command gives 127, and the killed child gives 143 (128 + 15).
```

```sh run
kubectl run ok --image=busybox:1.37 --restart=Never -- true
kubectl run three --image=busybox:1.37 --restart=Never -- sh -c 'exit 3'
kubectl run noexec --image=busybox:1.37 --restart=Never -- sh -c 'touch /tmp/f; /tmp/f'
kubectl run missing --image=busybox:1.37 --restart=Never -- sh -c 'nosuchcommand'
kubectl run stopped --image=busybox:1.37 --restart=Never -- sh -c 'sleep 30 & kill -TERM $!; wait $!'
```

```sh run
sleep 10
kubectl get pods
kubectl get pods -o 'custom-columns=NAME:.metadata.name,EXIT:.status.containerStatuses[0].state.terminated.exitCode'
```

```output
NAME      EXIT
client    <none>
missing   127
noexec    126
ok        0
stopped   143
three     3
web       <none>
```

A pod whose program ended with 0 shows `Completed`; any other code shows `Error`. Running pods have no exit code yet. The same number appears in `kubectl describe pod` under `State` and `Last State`.

```sh run
kubectl logs missing
kubectl logs noexec
kubectl describe pod three | grep -E "State:|Reason:|Exit Code:"
```

The logs give the shell's own message (`not found`, `Permission denied`). The exit code tells you what kind of failure; the log tells you which one.

> [!NOTE]
> If the program cannot be started at all, for example `kubectl run x --image=busybox:1.37 -- nosuchcommand` with no shell in between, there is no process, so no real exit code. Kubernetes shows the reason `StartError` with a message that names the missing file.

> [!TRAP]
> In the `command` and `args` of a pod, `$$` means a literal `$`, and `$(NAME)` is replaced by an environment variable. A shell script that uses `$$` for "my own PID" will not get what you expect.

## Signals and PID 1

Send `SIGTERM` (the default of `kill`) to PID 1 of each pod. First `client`, whose PID 1 is `sleep`.

```predict
`sleep` has no code for handling SIGTERM, and it is PID 1. What happens?
---
Nothing. The kernel does not apply default actions to PID 1, so an unhandled signal is dropped. Even `kill -9` sent from inside the same container is ignored. Only the runtime, which is outside, can end it.
```

```sh run
kubectl exec client -- sh -c 'kill 1; kill -9 1'
sleep 3
kubectl get pod client
```

```output
NAME     READY   STATUS    RESTARTS   AGE
client   1/1     Running   0          40s
```

Still running, zero restarts. Now `web`, a program that **does** handle SIGTERM. The command ends while the container is going away, so it may report an error; the `||` part prints a note instead.

```sh run
kubectl exec web -- sh -c 'kill 1' || echo "the exec ended together with the container"
kubectl wait --for=condition=Ready pod/web --timeout=60s
sleep 5
kubectl get pod web
kubectl logs web
```

```output
NAME   READY   STATUS    RESTARTS      AGE
web    1/1     Running   1 (11s ago)   60s
starting app v1 (blue) on web, pid 1, uid 65534
listening on :8080
```

The program caught the signal and exited with 0. Kubernetes saw the container end and started a new one, because a pod's default **restart policy** is `Always`. The `RESTARTS` column counts it. The pod keeps its name and IP; only the container is new. Watch this in **Visualize**: the pod's status changes and the kubelet (the agent on the node) starts the container again.

The logs you just read are the **new** container's. The old container's last words are one command away on a real cluster:

```sh local
kubectl logs web --previous
kubectl describe pod web
```

`--previous` does not work in the browser cluster. `describe` shows `Last State` with the exit code in both places.

> [!TRAP]
> If your program is started through a shell script (`sh start.sh`), the shell is PID 1 and it does not forward signals to your program. Kubernetes then waits the whole grace period and kills everything with exit code 137. Start the program with `exec` at the end of the script, so that it replaces the shell and becomes PID 1.

## Ports and sockets

To accept connections, a program creates a **socket** (an endpoint for network traffic) and tells the kernel to **listen** on an address and a **port**. A port is a number from 1 to 65535 that separates services on the same machine.

The address matters. A program may listen on:

- **`127.0.0.1`** (also called `localhost` or loopback): only programs in the same network space can connect.
- **`0.0.0.0`**: every address of the machine, so others can connect.

```mermaid
flowchart LR
  other["Another pod"] -->|"pod IP, port 8082"| open["listens on 0.0.0.0:8082"]
  other -.->|"pod IP, port 8081: refused"| local["listens on 127.0.0.1:8081"]
  same["Process in the same pod"] --> local
```

The `client` image has a tiny web server, `httpd`. Start two: one on each kind of address.

```sh run
kubectl exec client -- sh -c 'mkdir -p /tmp/w; echo hello > /tmp/w/index.html; httpd -p 127.0.0.1:8081 -h /tmp/w; httpd -p 0.0.0.0:8082 -h /tmp/w; netstat -tln'
```

```output
Proto Recv-Q Send-Q Local Address           Foreign Address         State
tcp        0      0 127.0.0.1:8081          0.0.0.0:*               LISTEN
tcp        0      0 0.0.0.0:8082            0.0.0.0:*               LISTEN
```

`netstat -tln` lists listening TCP sockets. You may also see one extra port that belongs to the browser cluster itself. Now connect from the `web` pod, using the IP address of `client`.

```predict
From the other pod, which of the two ports answers?
---
Only 8082. Port 8081 is bound to 127.0.0.1, which is only reachable from inside `client`'s own network. The connection is refused.
```

```sh run
IP=$(kubectl get pod client -o jsonpath='{.status.podIP}')
kubectl exec web -- wget -T 3 -qO- http://$IP:8082/
```

```sh run fails
kubectl exec web -- wget -T 3 -qO- http://$IP:8081/
```

```output
hello
wget: can't connect to remote host (10.244.1.2): Connection refused
command terminated with exit code 1
```

This is one of the most common reasons for "it works inside the container but not from outside": the application listens on `127.0.0.1`. The fix is to make it listen on `0.0.0.0`.

## Putting it together

When a pod misbehaves, read the evidence in this order:

```mermaid
flowchart TD
  start["Pod is not working"] --> state{"Is the process running?"}
  state -->|"no"| code["Read the exit code and the logs"]
  state -->|"yes, but unreachable"| listen["Which address and port does it listen on?"]
  code --> high{"137 or 143?"}
  high -->|"yes"| sig["A signal: memory limit or a stop request"]
  high -->|"no"| app["The program chose to fail: read its message"]
```

## In a real cluster

- `kubectl describe pod` shows `OOMKilled` as the reason when the memory limit killed a container. The browser cluster shows `Error` with exit code 137 instead (see [[resources]]).
- The grace period between SIGTERM and SIGKILL is 30 seconds by default. The browser cluster removes a deleted pod at once, so you cannot watch it here. [[probes-and-lifecycle]] covers shutdown in full.
- On a Linux server you use the same tools outside containers: `ps aux`, `ss -tlnp` (the modern replacement for `netstat`), `kill`, and `journalctl` for a service's logs.

```sh local
docker run -d --name box busybox sleep 3600
docker exec box ps
docker stop box
docker inspect box --format '{{.State.ExitCode}}'
docker rm box
```

`docker stop` waits ten seconds and then kills. `sleep` as PID 1 ignores SIGTERM, so you should see 137.

## Tasks

```task id=linux-exit-seven
title: Make a pod that ends with exit code 7
text: |
  Create a pod named `quitter` from `busybox:1.37`, never restarted, whose program ends with exit code 7.
test: |
  [ "$(kubectl get pod quitter -o jsonpath='{.status.containerStatuses[0].state.terminated.exitCode}')" = "7" ]
hint: |
  `kubectl run` with `--restart=Never`, and `sh -c` to choose the exit code.
solution: |
  kubectl run quitter --image=busybox:1.37 --restart=Never -- sh -c 'exit 7'
```

```task id=linux-restart
title: Restart a container from inside
text: |
  Create a pod named `victim` from `bootcamp/app:v1`. Then, without deleting the pod, make its container restart at least once.
test: |
  [ "$(kubectl get pod victim -o jsonpath='{.status.containerStatuses[0].restartCount}')" -ge 1 ]
hint: |
  The application handles SIGTERM and exits. Send it from inside the pod to PID 1.
solution: |
  kubectl run victim --image=bootcamp/app:v1
  kubectl wait --for=condition=Ready pod/victim --timeout=60s
  kubectl exec victim -- sh -c 'kill 1' || echo "container ended"
```

```task id=linux-listen
title: Serve a page that other pods can reach
text: |
  Create a pod named `server` from `busybox:1.37` that answers HTTP on port 8081 with a page containing the word `ready`. It must be reachable through the pod's IP address.
test: |
  IP=$(kubectl get pod server -o jsonpath='{.status.podIP}'); wget -qO- http://$IP:8081/ | grep -q ready
hint: |
  Write a file named `index.html` and run `httpd -f` (in the foreground, so the container stays alive). Which address must it listen on?
solution: |
  kubectl run server --image=busybox:1.37 -- sh -c 'echo ready > /tmp/index.html; exec httpd -f -p 0.0.0.0:8081 -h /tmp'
  kubectl wait --for=condition=Ready pod/server --timeout=60s
```

## What to remember

- A container runs your program as PID 1; when PID 1 ends, the container ends.
- SIGTERM asks, SIGKILL forces. PID 1 ignores signals it does not handle.
- Exit code 0 is success; 126 cannot run; 127 not found; 137 is SIGKILL; 143 is SIGTERM.
- Users are numbers. Run applications as a non-root user.
- Log to stdout and stderr. Configuration often arrives in environment variables, read at start.
- Listening on `127.0.0.1` is private to the pod; `0.0.0.0` accepts others.
- `/proc` and `ps` show what is really there.

## Go deeper

- [signal(7)](https://man7.org/linux/man-pages/man7/signal.7.html): the Linux manual page on signals. Look up each signal's number and default action, and which two cannot be caught or ignored.
- [proc(5)](https://man7.org/linux/man-pages/man5/proc.5.html): the manual page for `/proc`, where the facts you read in this chapter come from. Use it as a lookup, not to read through.
- [credentials(7)](https://man7.org/linux/man-pages/man7/credentials.7.html): the manual page that defines process IDs, parent IDs, user IDs and group IDs, and how a child inherits them.
- [The Linux Command Line](https://linuxcommand.org/tlcl.php): a book by William Shotts, free to download as a PDF. Read the parts on permissions, processes and the environment if the shell still feels new.
- [PID 1 Signal Handling in Docker](https://petermalmgren.com/signal-handling-docker/): an article by Peter Malmgren that shows why a program as PID 1 can ignore SIGTERM, and fixes it with `exec`, dumb-init and tini.
- [Operating Systems: Three Easy Pieces](https://pages.cs.wisc.edu/~remzi/OSTEP/): a free university textbook by Remzi and Andrea Arpaci-Dusseau. The first chapters on virtualization explain what a process is from the kernel's side.
- [Killercoda: Linux scenarios](https://killercoda.com/linux): free exercises on a real Linux machine in the browser (sign-in needed), written by community authors.
