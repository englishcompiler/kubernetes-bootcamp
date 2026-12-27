---
summary: Write any common Kubernetes object from memory, in a small form and in the form you would run in production.
time: 30 min
---

For each kind there is a **minimal** manifest (the least that works) and a **production-shaped** one, with comments on the fields that matter. The images are the ones this site's cluster has, so you can copy a manifest into a file in the browser terminal with `vi` and apply it. Where the browser cluster cannot run something (no Gateway, no Ingress controller, no metrics), the note says so.

Blocks here are for reading and copying. Nothing on this page is saved or run.

## YAML in one minute

- Indent with two spaces, never tabs. A `-` starts an item of a list.
- `key: value` needs the space after the colon.
- Quote anything that could be read as something else: `"true"`, `"8080"`, `"1.10"`, `"no"`.
- `|` keeps line breaks in a long text. `---` separates two objects in one file.
- Every object has `apiVersion`, `kind`, `metadata` and usually `spec`.

When you forget a field, ask the cluster: `kubectl explain deployment.spec.strategy`. To start from a skeleton: `kubectl create deployment web --image=nginx:1.30 --dry-run=client -o yaml`. To check a file without creating anything: `kubectl apply --dry-run=server -f file.yaml`.

## Pod

You rarely create a bare pod: if it is deleted, nothing replaces it ([[pods]]).

```yaml
apiVersion: v1
kind: Pod
metadata:
  name: web
spec:
  containers:
    - name: web
      image: bootcamp/app:v1
```

```yaml
apiVersion: v1
kind: Pod
metadata:
  name: web
  labels:
    app: web                          # Services and policies find pods by labels
spec:
  restartPolicy: Always               # Always, OnFailure or Never
  automountServiceAccountToken: false # no API credential unless the app needs it
  terminationGracePeriodSeconds: 30   # time to finish after SIGTERM, then SIGKILL
  securityContext:                    # settings for all containers
    runAsNonRoot: true                # refuse to start as root
    runAsUser: 65534
    seccompProfile:
      type: RuntimeDefault            # filter system calls
  initContainers:                     # run to completion, in order, before the app
    - name: prepare
      image: busybox:1.37
      command: ["sh", "-c", "echo ready > /work/flag"]
      securityContext:
        allowPrivilegeEscalation: false
        capabilities:
          drop: [ALL]
      resources:
        limits:
          memory: 48Mi
      volumeMounts:
        - name: work
          mountPath: /work
  containers:
    - name: web
      image: bootcamp/app:v1          # a fixed tag or a digest, never "latest"
      imagePullPolicy: IfNotPresent
      ports:
        - name: http                  # a name that probes and Services can use
          containerPort: 8080
      env:
        - name: POD_NAME
          valueFrom:
            fieldRef:
              fieldPath: metadata.name   # the downward API
      resources:
        requests:                     # what the scheduler reserves
          cpu: 50m
          memory: 32Mi
        limits:
          memory: 64Mi                # above this the container is killed (137)
      readinessProbe:                 # failing: no traffic
        httpGet:
          path: /readyz
          port: http
      livenessProbe:                  # failing: restart
        httpGet:
          path: /healthz
          port: http
        periodSeconds: 10
      securityContext:
        allowPrivilegeEscalation: false
        readOnlyRootFilesystem: true  # writable places must be volumes
        capabilities:
          drop: [ALL]
      volumeMounts:
        - name: work
          mountPath: /work
  volumes:
    - name: work
      emptyDir:                       # scratch space that dies with the pod
        sizeLimit: 32Mi
```

## Deployment

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
spec:
  replicas: 2
  selector:
    matchLabels:
      app: web                        # must match the template labels; cannot change later
  template:
    metadata:
      labels:
        app: web
    spec:
      containers:
        - name: web
          image: bootcamp/app:v1
```

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
  labels:
    app.kubernetes.io/name: web
spec:
  replicas: 3                         # leave this out if an autoscaler owns it
  revisionHistoryLimit: 5             # old ReplicaSets kept for rollback
  minReadySeconds: 5                  # stay ready this long before it counts
  progressDeadlineSeconds: 600        # report a stuck rollout after this
  strategy:
    type: RollingUpdate
    rollingUpdate:
      maxSurge: 1                     # one extra pod during an update
      maxUnavailable: 0               # never fewer than the replicas
  selector:
    matchLabels:
      app.kubernetes.io/name: web
  template:
    metadata:
      labels:
        app.kubernetes.io/name: web
      annotations:
        checksum/config: "change-me"  # a new hash here rolls the pods
    spec:
      serviceAccountName: default
      automountServiceAccountToken: false
      securityContext:
        runAsNonRoot: true
        runAsUser: 65534
        seccompProfile:
          type: RuntimeDefault
      topologySpreadConstraints:      # spread replicas over nodes
        - maxSkew: 1
          topologyKey: kubernetes.io/hostname
          whenUnsatisfiable: ScheduleAnyway
          labelSelector:
            matchLabels:
              app.kubernetes.io/name: web
      containers:
        - name: web
          image: bootcamp/app:v1
          ports:
            - name: http
              containerPort: 8080
          envFrom:                    # every key becomes a variable, read at start
            - configMapRef:
                name: web
                optional: true
            - secretRef:
                name: web
                optional: true
          resources:
            requests:
              cpu: 50m
              memory: 32Mi
            limits:
              memory: 64Mi
          startupProbe:               # holds the other probes until the app is up
            httpGet:
              path: /healthz
              port: http
            periodSeconds: 2
            failureThreshold: 30      # up to 60 seconds to start
          readinessProbe:
            httpGet:
              path: /readyz
              port: http
            periodSeconds: 5
          livenessProbe:              # never depend on a database here
            httpGet:
              path: /healthz
              port: http
            periodSeconds: 15
            timeoutSeconds: 3
          lifecycle:
            preStop:
              sleep:
                seconds: 5            # let load balancers stop sending first
          securityContext:
            allowPrivilegeEscalation: false
            readOnlyRootFilesystem: true
            capabilities:
              drop: [ALL]
```

## Service

```yaml
apiVersion: v1
kind: Service
metadata:
  name: web
spec:
  selector:
    app: web
  ports:
    - port: 80
      targetPort: 8080
```

Production-shaped ClusterIP, the default type:

```yaml
apiVersion: v1
kind: Service
metadata:
  name: web
  labels:
    app.kubernetes.io/name: web
spec:
  type: ClusterIP                     # reachable inside the cluster only
  selector:
    app.kubernetes.io/name: web       # pods that receive traffic (if ready)
  ports:
    - name: http
      port: 80                        # what clients call
      targetPort: http                # the container port, by name
      protocol: TCP
  sessionAffinity: None               # ClientIP makes a client stick to a pod
```

**Headless**: no virtual address; DNS returns the pod addresses. StatefulSets need it.

```yaml
apiVersion: v1
kind: Service
metadata:
  name: cache-headless
spec:
  clusterIP: None                     # this makes it headless
  publishNotReadyAddresses: false     # true lets peers find each other while starting
  selector:
    app: cache
  ports:
    - name: redis
      port: 6379
```

**LoadBalancer**: asks the cloud for a load balancer. In the browser cluster it stays `<pending>`.

```yaml
apiVersion: v1
kind: Service
metadata:
  name: web-public
  annotations:
    example.com/note: "cloud-specific settings go in annotations"
spec:
  type: LoadBalancer
  externalTrafficPolicy: Local        # keep the client address; only nodes with a pod answer
  loadBalancerSourceRanges:           # who may connect, if the provider supports it
    - 203.0.113.0/24
  selector:
    app: web
  ports:
    - port: 443
      targetPort: 8080
```

## ConfigMap

```yaml
apiVersion: v1
kind: ConfigMap
metadata:
  name: web
data:
  MESSAGE: hello
```

```yaml
apiVersion: v1
kind: ConfigMap
metadata:
  name: web-v2                        # a new name per change makes rollouts and rollbacks clean
immutable: true                       # cannot be edited by accident
data:
  MESSAGE: "hello from config"        # quote numbers and booleans: values are strings
  MAX_ITEMS: "50"
  app.properties: |                   # a whole file, mounted as a volume
    theme=light
    page.size=20
```

## Secret

```yaml
apiVersion: v1
kind: Secret
metadata:
  name: web
stringData:                           # plain text in, stored base64 under data
  API_TOKEN: change-me
```

```yaml
apiVersion: v1
kind: Secret
metadata:
  name: web-v2
type: Opaque                          # or kubernetes.io/tls, kubernetes.io/dockerconfigjson
immutable: true
stringData:
  API_TOKEN: change-me                # never commit a real value to Git
```

base64 is not encryption. Limit who may read Secrets, and keep real values out of Git ([[config]], [[secrets-supply-chain]]).

## Ingress

The browser cluster stores it, but no controller serves it ([[ingress-gateway]]).

```yaml
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: web
spec:
  defaultBackend:
    service:
      name: web
      port:
        number: 80
```

```yaml
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: web
  annotations:
    example.com/note: "features such as redirects are controller-specific annotations"
spec:
  ingressClassName: nginx             # which controller handles it
  tls:
    - hosts: [shop.example.com]
      secretName: shop-tls            # a kubernetes.io/tls Secret
  rules:
    - host: shop.example.com
      http:
        paths:
          - path: /
            pathType: Prefix          # or Exact
            backend:
              service:
                name: web
                port:
                  number: 80          # the Service port
```

## Gateway and HTTPRoute

These kinds come from the Gateway API, which must be installed and needs a controller; the browser cluster has neither. A **Gateway** is owned by the platform team, a **route** by the application team.

```yaml
apiVersion: gateway.networking.k8s.io/v1
kind: Gateway
metadata:
  name: public
spec:
  gatewayClassName: example
  listeners:
    - name: http
      protocol: HTTP
      port: 80
---
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata:
  name: web
spec:
  parentRefs:
    - name: public
  rules:
    - backendRefs:
        - name: web
          port: 80
```

```yaml
apiVersion: gateway.networking.k8s.io/v1
kind: Gateway
metadata:
  name: public
  namespace: gateway-system
spec:
  gatewayClassName: example           # the implementation you installed
  listeners:
    - name: https
      protocol: HTTPS
      port: 443
      hostname: "*.example.com"
      tls:
        mode: Terminate               # decrypt here
        certificateRefs:
          - name: wildcard-tls
      allowedRoutes:
        namespaces:
          from: Selector              # only chosen namespaces may attach
          selector:
            matchLabels:
              gateway-access: "true"
---
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata:
  name: web
  namespace: shop
spec:
  parentRefs:
    - name: public
      namespace: gateway-system
      sectionName: https              # which listener
  hostnames: [shop.example.com]
  rules:
    - matches:
        - path:
            type: PathPrefix
            value: /api
      filters:
        - type: URLRewrite
          urlRewrite:
            path:
              type: ReplacePrefixMatch
              replacePrefixMatch: /
      timeouts:
        request: 30s
      backendRefs:
        - name: api
          port: 80                    # the Service port
          weight: 90                  # split traffic for a canary
        - name: api-canary
          port: 80
          weight: 10
```

Read `status.parents[].conditions` on a route to see whether it was accepted.

## PersistentVolumeClaim

```yaml
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: data
spec:
  accessModes: [ReadWriteOnce]
  resources:
    requests:
      storage: 1Gi
```

```yaml
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: data
  labels:
    app: db
spec:
  storageClassName: standard          # which kind of disk; leave out for the default
  accessModes:
    - ReadWriteOnce                   # one node at a time; ReadWriteMany needs shared storage
  volumeMode: Filesystem
  resources:
    requests:
      storage: 10Gi                   # can grow (if the class allows), never shrink
```

With `WaitForFirstConsumer` a claim stays `Pending` until a pod uses it. That is normal ([[storage]]).

## StatefulSet

```yaml
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: cache
spec:
  serviceName: cache-headless         # a headless Service you create as well
  replicas: 1
  selector:
    matchLabels:
      app: cache
  template:
    metadata:
      labels:
        app: cache
    spec:
      containers:
        - name: valkey
          image: valkey/valkey:9
```

```yaml
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: cache
spec:
  serviceName: cache-headless         # gives names like cache-0.cache-headless
  replicas: 3
  podManagementPolicy: OrderedReady   # one at a time; Parallel starts all together
  updateStrategy:
    type: RollingUpdate
    rollingUpdate:
      partition: 0                    # only ordinals at or above this are updated
  persistentVolumeClaimRetentionPolicy:
    whenDeleted: Retain               # keep the data when the set is deleted
    whenScaled: Retain
  selector:
    matchLabels:
      app: cache
  template:
    metadata:
      labels:
        app: cache
    spec:
      terminationGracePeriodSeconds: 30
      containers:
        - name: valkey
          image: valkey/valkey:9
          ports:
            - name: redis
              containerPort: 6379
          resources:
            requests:
              cpu: 50m
              memory: 64Mi
            limits:
              memory: 96Mi
          readinessProbe:
            exec:
              command: ["valkey-cli", "ping"]
            periodSeconds: 5
          volumeMounts:
            - name: data
              mountPath: /data
  volumeClaimTemplates:               # one claim per pod; cannot be edited later
    - metadata:
        name: data
      spec:
        accessModes: [ReadWriteOnce]
        resources:
          requests:
            storage: 1Gi
```

This makes three independent servers. Replication between them is the application's job, not the StatefulSet's ([[data-services]]). The browser cluster holds only a few pods, so lower `replicas` there.

## DaemonSet

```yaml
apiVersion: apps/v1
kind: DaemonSet
metadata:
  name: agent
spec:
  selector:
    matchLabels:
      app: agent
  template:
    metadata:
      labels:
        app: agent
    spec:
      containers:
        - name: agent
          image: busybox:1.37
          command: ["sleep", "3600"]
```

```yaml
apiVersion: apps/v1
kind: DaemonSet
metadata:
  name: agent
spec:
  selector:
    matchLabels:
      app: agent
  updateStrategy:
    type: RollingUpdate
    rollingUpdate:
      maxUnavailable: 1               # nodes without the agent during an update
  template:
    metadata:
      labels:
        app: agent
    spec:
      priorityClassName: system-node-critical  # not evicted to make room for apps
      tolerations:                    # also run on tainted nodes
        - operator: Exists
      containers:
        - name: agent
          image: busybox:1.37
          command: ["sleep", "3600"]
          env:
            - name: NODE_NAME
              valueFrom:
                fieldRef:
                  fieldPath: spec.nodeName
          resources:
            requests:
              cpu: 10m
              memory: 32Mi
            limits:
              memory: 48Mi
```

## Job

```yaml
apiVersion: batch/v1
kind: Job
metadata:
  name: hello
spec:
  template:
    spec:
      restartPolicy: Never            # a Job needs Never or OnFailure
      containers:
        - name: hello
          image: busybox:1.37
          command: ["echo", "hello"]
```

```yaml
apiVersion: batch/v1
kind: Job
metadata:
  name: migrate-1-4-0                 # a new name per run: the template cannot change
spec:
  completions: 1                      # successful runs needed
  parallelism: 1                      # runs at the same time
  backoffLimit: 3                     # retries before the Job fails
  activeDeadlineSeconds: 600          # give up after this long
  ttlSecondsAfterFinished: 86400      # delete the finished Job after a day
  template:
    spec:
      restartPolicy: Never
      containers:
        - name: migrate
          image: bootcamp/app:v1
          args: ["job"]               # replaces the image's arguments
          env:
            - name: SECONDS
              value: "5"
          resources:
            requests:
              cpu: 50m
              memory: 32Mi
            limits:
              memory: 64Mi
```

## CronJob

```yaml
apiVersion: batch/v1
kind: CronJob
metadata:
  name: tick
spec:
  schedule: "0 3 * * *"               # minute hour day month weekday
  jobTemplate:
    spec:
      template:
        spec:
          restartPolicy: OnFailure
          containers:
            - name: tick
              image: busybox:1.37
              command: ["date"]
```

```yaml
apiVersion: batch/v1
kind: CronJob
metadata:
  name: nightly-report
spec:
  schedule: "30 2 * * *"
  timeZone: "UTC"                     # say which clock you mean (the browser cluster knows only UTC)
  concurrencyPolicy: Forbid           # skip if the last run is still going
  startingDeadlineSeconds: 600        # how late a missed run may still start
  successfulJobsHistoryLimit: 3
  failedJobsHistoryLimit: 3
  suspend: false
  jobTemplate:
    spec:
      backoffLimit: 2
      activeDeadlineSeconds: 900
      template:
        spec:
          restartPolicy: Never
          containers:
            - name: report
              image: bootcamp/app:v1
              args: ["job"]
              resources:
                requests:
                  cpu: 50m
                  memory: 32Mi
                limits:
                  memory: 64Mi
```

## HorizontalPodAutoscaler

Needs metrics-server and CPU requests on the pods. In the browser cluster the targets stay `<unknown>` ([[autoscaling]]).

```yaml
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: web
spec:
  scaleTargetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: web
  maxReplicas: 5
```

```yaml
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: web
spec:
  scaleTargetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: web
  minReplicas: 2                      # never 1 for something that must stay up
  maxReplicas: 10                     # protects your bill and your database
  metrics:
    - type: Resource
      resource:
        name: cpu
        target:
          type: Utilization
          averageUtilization: 65      # percent of the CPU request
  behavior:
    scaleUp:
      stabilizationWindowSeconds: 0   # react at once
      policies:
        - type: Percent
          value: 100
          periodSeconds: 30
    scaleDown:
      stabilizationWindowSeconds: 300 # wait before removing pods
      policies:
        - type: Percent
          value: 25
          periodSeconds: 60
```

## PodDisruptionBudget

```yaml
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata:
  name: web
spec:
  minAvailable: 1
  selector:
    matchLabels:
      app: web
```

```yaml
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata:
  name: web
spec:
  maxUnavailable: 1                   # use one of minAvailable or maxUnavailable
  unhealthyPodEvictionPolicy: AlwaysAllow  # broken pods do not block a drain
  selector:
    matchLabels:
      app: web
```

A budget protects against **planned** evictions such as a drain, not against crashes. `minAvailable` equal to the replica count blocks every drain ([[scheduling]]).

## NetworkPolicy

```yaml
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: default-deny
spec:
  podSelector: {}                     # every pod in this namespace
  policyTypes: [Ingress, Egress]      # nothing in, nothing out
```

With default deny in place, add one allow policy per flow:

```yaml
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: api
spec:
  podSelector:
    matchLabels:
      app: api                        # the pods being protected
  policyTypes: [Ingress, Egress]
  ingress:
    - from:
        - podSelector:
            matchLabels:
              app: edge               # only edge may call
      ports:
        - protocol: TCP
          port: 8080
  egress:
    - to:                             # DNS, or names stop resolving
        - namespaceSelector:          # one list item: namespace AND pod label
            matchLabels:
              kubernetes.io/metadata.name: kube-system
          podSelector:
            matchLabels:
              k8s-app: kube-dns
      ports:
        - protocol: UDP
          port: 53
        - protocol: TCP
          port: 53
    - to:
        - ipBlock:                    # something outside the cluster
            cidr: 192.0.2.0/24
      ports:
        - protocol: TCP
          port: 5432
```

The dash matters. `namespaceSelector` and `podSelector` in **one** item mean both must match. As **two** items they mean either. The other side of a flow needs its own policy too ([[network-policy]]).

## ServiceAccount, Role and RoleBinding

```yaml
apiVersion: v1
kind: ServiceAccount
metadata:
  name: ci
---
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: pod-reader
rules:
  - apiGroups: [""]                   # "" is the core group
    resources: [pods]
    verbs: [get, list]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: ci-reads-pods
subjects:
  - kind: ServiceAccount
    name: ci
    namespace: default                # required for a ServiceAccount
roleRef:                              # cannot be changed after creation
  apiGroup: rbac.authorization.k8s.io
  kind: Role
  name: pod-reader
```

```yaml
apiVersion: v1
kind: ServiceAccount
metadata:
  name: deployer
  namespace: default
automountServiceAccountToken: false   # pods get no token unless they ask
---
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: deployer
  namespace: default
rules:                                # name what is needed, no "*"
  - apiGroups: [apps]
    resources: [deployments]
    verbs: [get, list, watch, create, update, patch]
  - apiGroups: [""]
    resources: [services, configmaps]
    verbs: [get, list, watch, create, update, patch]
  - apiGroups: [""]
    resources: [pods, pods/log, events]
    verbs: [get, list, watch]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: deployer
  namespace: default
subjects:
  - kind: ServiceAccount
    name: deployer
    namespace: default
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: Role
  name: deployer
```

## ResourceQuota

```yaml
apiVersion: v1
kind: ResourceQuota
metadata:
  name: quota
spec:
  hard:
    pods: "10"
```

```yaml
apiVersion: v1
kind: ResourceQuota
metadata:
  name: team-quota
spec:
  hard:                               # totals for the whole namespace
    requests.cpu: "4"
    requests.memory: 8Gi
    limits.memory: 16Gi
    pods: "40"
    services.loadbalancers: "1"       # each one costs money
    persistentvolumeclaims: "10"
```

With a quota on memory requests or limits, every new pod must set them, or a LimitRange must supply defaults.

## LimitRange

```yaml
apiVersion: v1
kind: LimitRange
metadata:
  name: defaults
spec:
  limits:
    - type: Container
      default:
        memory: 64Mi
```

```yaml
apiVersion: v1
kind: LimitRange
metadata:
  name: defaults
spec:
  limits:
    - type: Container
      defaultRequest:                 # used when a container sets no request
        cpu: 50m
        memory: 64Mi
      default:                        # used when a container sets no limit
        memory: 256Mi
      min:
        memory: 16Mi
      max:
        memory: 1Gi
```

## Namespace with Pod Security labels

```yaml
apiVersion: v1
kind: Namespace
metadata:
  name: shop
```

```yaml
apiVersion: v1
kind: Namespace
metadata:
  name: shop
  labels:
    pod-security.kubernetes.io/enforce: restricted          # reject what breaks the rules
    pod-security.kubernetes.io/enforce-version: latest
    pod-security.kubernetes.io/warn: restricted             # also warn whoever applies
    pod-security.kubernetes.io/audit: restricted            # and record it
```

`restricted` requires: not root, no privilege escalation, all capabilities dropped and a seccomp profile. The production Deployment above passes ([[pod-security]]).

## kustomization.yaml

```yaml
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
resources:
  - deployment.yaml
  - service.yaml
```

An overlay for one environment:

```yaml
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
namespace: shop-prod                  # set on every object
resources:
  - ../../base
images:
  - name: bootcamp/app
    newTag: v2                        # the usual line a pipeline changes
replicas:
  - name: web
    count: 3
configMapGenerator:                   # the name gets a hash, so changes roll the pods
  - name: web
    literals:
      - MESSAGE=production
patches:
  - target:
      kind: Deployment
      name: web
    patch: |-
      - op: replace
        path: /spec/template/spec/containers/0/resources/limits/memory
        value: 128Mi
labels:
  - pairs:
      env: prod
    includeSelectors: false           # selectors cannot change on a live Deployment
```

Use it with `kubectl apply -k overlays/prod` ([[kustomize]]).

## CustomResourceDefinition

A CRD adds a new kind to the API ([[operators-crds]]). Without a controller it only stores objects.

```yaml
apiVersion: apiextensions.k8s.io/v1
kind: CustomResourceDefinition
metadata:
  name: backups.shop.example.com      # plural.group
spec:
  group: shop.example.com
  scope: Namespaced
  names:
    kind: Backup
    plural: backups
  versions:
    - name: v1
      served: true
      storage: true
      schema:
        openAPIV3Schema:
          type: object
          x-kubernetes-preserve-unknown-fields: true
```

```yaml
apiVersion: apiextensions.k8s.io/v1
kind: CustomResourceDefinition
metadata:
  name: backups.shop.example.com
spec:
  group: shop.example.com
  scope: Namespaced
  names:
    kind: Backup
    singular: backup
    plural: backups
    shortNames: [bk]
  versions:
    - name: v1
      served: true                    # the API answers this version
      storage: true                   # exactly one version is stored
      subresources:
        status: {}                    # controllers write status separately
      additionalPrinterColumns:       # extra columns for "kubectl get"
        - name: Schedule
          type: string
          jsonPath: .spec.schedule
      schema:
        openAPIV3Schema:              # the API server rejects anything else
          type: object
          required: [spec]
          properties:
            spec:
              type: object
              required: [schedule]
              properties:
                schedule:
                  type: string
                keep:
                  type: integer
                  minimum: 1
                  default: 7
            status:
              type: object
              properties:
                lastRun:
                  type: string
```

And an object of that kind:

```yaml
apiVersion: shop.example.com/v1
kind: Backup
metadata:
  name: nightly
spec:
  schedule: "0 2 * * *"
```

## Fields people forget

| Field | What happens without it |
|---|---|
| `resources.requests` | the scheduler places pods blindly; autoscaling has nothing to measure against |
| `resources.limits.memory` | one leaking container can starve the node |
| `readinessProbe` | traffic reaches pods before they can answer; rollouts cannot tell good from bad |
| `strategy.rollingUpdate.maxUnavailable` | the default 25% can reduce capacity during an update |
| `preStop` and `terminationGracePeriodSeconds` | requests are cut while a pod is being removed |
| `securityContext` | containers run with more rights than they need, and `restricted` namespaces reject them |
| `automountServiceAccountToken: false` | every pod holds an API credential |
| `namespace` in a binding's `subjects` | the binding does not apply to your ServiceAccount |
| DNS in an egress policy | every name lookup times out |
| `serviceName` on a StatefulSet and its headless Service | pods have no stable DNS names |
| `concurrencyPolicy` on a CronJob | slow runs pile up on each other |
| a PodDisruptionBudget | a node drain can remove all replicas at once |
| `topologySpreadConstraints` | all replicas may sit on one node or zone |

## Go deeper

- [Kubernetes API reference](https://kubernetes.io/docs/reference/kubernetes-api/): the official description of every kind and field, for example [Deployment](https://kubernetes.io/docs/reference/kubernetes-api/apps/deployment-v1/) and [Pod](https://kubernetes.io/docs/reference/kubernetes-api/core/pod-v1/).
- [Kubernetes configuration good practices](https://kubernetes.io/blog/2025/11/25/configuration-good-practices/): an article on the Kubernetes blog about writing manifests that do not surprise you.
- [YAML multiline strings](https://yaml-multiline.info/): a small interactive page that shows what `|`, `>` and their variants keep.
- [kubeconform](https://github.com/yannh/kubeconform): an open-source checker of manifests against the API schemas, made for CI.
- [KubeLinter](https://docs.kubelinter.io/): an open-source tool that finds missing limits, probes and risky settings in manifests and charts.
