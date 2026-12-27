---
summary: Package an application as a chart, install, upgrade and roll it back, and run one chart in many environments.
time: 75 min
skills: helm
---

An application on Kubernetes is several objects: a Deployment, a Service, a ConfigMap, maybe an autoscaler. You need nearly the same set in dev, staging and production, with a few values changed. Copying YAML files and editing each copy goes wrong quickly. **Helm** turns the set into one package with settings.

After this chapter you can write a chart, predict what it renders, release it, undo a bad release and repair the common failures.

The browser terminal has no `helm` command, so the commands here are for your own machine. You need a cluster there (`kind create cluster`) and Helm installed. This chapter uses Helm 4 and notes where Helm 3 differs. Check the current version before you start.

## The model

Helm does three jobs:

1. **Templating**: YAML files with blanks, filled from a settings file.
2. **Releases**: every install is recorded, with a history you can return to.
3. **Packaging**: a chart has a name and a version and can be published and reused.

Look at how a chart and values become objects. Helm does the rendering on your machine, then talks to the API server like `kubectl` does.

```mermaid
flowchart LR
  chart["Chart<br/>templates"] --> helm["helm<br/>(on your machine)"]
  values["Values<br/>settings"] --> helm
  helm -->|"rendered YAML"| api["API server"]
  helm -->|"release record"| secret["Secret in the namespace"]
  api --> objects["Deployment, Service,<br/>ConfigMap"]
```

| Word | Meaning |
|---|---|
| **chart** | a folder (or `.tgz` archive) of templates and default settings |
| **values** | the settings that fill the templates |
| **release** | one installation of a chart, with a name, in a namespace |
| **revision** | one numbered state of a release: install is 1, each upgrade or rollback adds one |
| **repository** or **OCI registry** | a place charts are published to and pulled from |

There is no Helm server in the cluster. What Helm knows about a release, it reads from Secrets in the release's namespace.

## The layout of a chart

```
shop-chart/
  Chart.yaml            name, version, dependencies
  values.yaml           default settings
  values.schema.json    optional: rules the values must follow
  templates/
    _helpers.tpl        small reusable snippets (files starting with _ make no object)
    deployment.yaml
    service.yaml
    configmap.yaml
    hpa.yaml
    NOTES.txt           message printed after install
  charts/               downloaded dependencies
  .helmignore           files to leave out of the package
```

## A complete chart for shop

Below is a whole chart for one `shop` service. Copy the files into the folders shown. The default image is a public non-root web server that stands in for your own service.

```yaml file=shop-chart/Chart.yaml local
apiVersion: v2
name: shop-service
description: One chart for a shop web service
type: application
version: 0.1.0        # version of the chart: change it when the templates change
appVersion: "1.0.0"   # version of the application, for people
```

```yaml file=shop-chart/values.yaml local
replicaCount: 1

image:
  repository: nginxinc/nginx-unprivileged   # stand-in: use your own image
  tag: "1.27-alpine"                        # an example: check the current tag
  pullPolicy: IfNotPresent

containerPort: 8080
servicePort: 80

config:                  # becomes a ConfigMap, then environment variables
  LOG_LEVEL: info

existingSecret: ""       # name of a Secret made by someone else; never put values here

probes:
  readiness: /
  liveness: /

resources:
  requests: {cpu: 50m, memory: 64Mi}
  limits: {memory: 128Mi}

autoscaling:
  enabled: false
  minReplicas: 2
  maxReplicas: 5
  targetCPU: 70
```

The **helpers** file holds text used in more than one place. `define` names a snippet and `include` uses it.

```yaml file=shop-chart/templates/_helpers.tpl local
{{/* The name of every object: the release name. Names are limited to 63 characters. */}}
{{- define "shop.name" -}}
{{- .Release.Name | trunc 63 | trimSuffix "-" -}}
{{- end }}

{{/* Labels that select pods. These must never change after the first install. */}}
{{- define "shop.selectorLabels" -}}
app.kubernetes.io/name: {{ include "shop.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}

{{/* Labels for every object. These may change between versions. */}}
{{- define "shop.labels" -}}
{{ include "shop.selectorLabels" . }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
helm.sh/chart: {{ .Chart.Name }}-{{ .Chart.Version }}
{{- end }}
```

```yaml file=shop-chart/templates/deployment.yaml local
apiVersion: apps/v1
kind: Deployment
metadata:
  name: {{ include "shop.name" . }}
  labels:
    {{- include "shop.labels" . | nindent 4 }}
spec:
  {{- if not .Values.autoscaling.enabled }}
  replicas: {{ .Values.replicaCount }}
  {{- end }}
  selector:
    matchLabels:
      {{- include "shop.selectorLabels" . | nindent 6 }}
  template:
    metadata:
      labels:
        {{- include "shop.labels" . | nindent 8 }}
      annotations:
        checksum/config: {{ .Values.config | toJson | sha256sum }}
    spec:
      securityContext:
        runAsNonRoot: true
        runAsUser: 101
        seccompProfile: {type: RuntimeDefault}
      containers:
        - name: app
          image: "{{ .Values.image.repository }}:{{ required "image.tag is required" .Values.image.tag }}"
          imagePullPolicy: {{ .Values.image.pullPolicy | default "IfNotPresent" }}
          ports:
            - {name: http, containerPort: {{ .Values.containerPort }}}
          {{- if or .Values.config .Values.existingSecret }}
          envFrom:
            {{- if .Values.config }}
            - configMapRef: {name: {{ include "shop.name" . }}}
            {{- end }}
            {{- with .Values.existingSecret }}
            - secretRef: {name: {{ . }}}
            {{- end }}
          {{- end }}
          readinessProbe:
            httpGet: {path: {{ .Values.probes.readiness }}, port: http}
          livenessProbe:
            httpGet: {path: {{ .Values.probes.liveness }}, port: http}
          resources:
            {{- toYaml .Values.resources | nindent 12 }}
          securityContext:
            allowPrivilegeEscalation: false
            capabilities: {drop: ["ALL"]}
```

```yaml file=shop-chart/templates/service.yaml local
apiVersion: v1
kind: Service
metadata:
  name: {{ include "shop.name" . }}
  labels:
    {{- include "shop.labels" . | nindent 4 }}
spec:
  selector:
    {{- include "shop.selectorLabels" . | nindent 4 }}
  ports:
    - name: http
      port: {{ .Values.servicePort }}
      targetPort: http
```

```yaml file=shop-chart/templates/configmap.yaml local
{{- if .Values.config }}
apiVersion: v1
kind: ConfigMap
metadata:
  name: {{ include "shop.name" . }}
  labels:
    {{- include "shop.labels" . | nindent 4 }}
data:
  {{- range $key, $value := .Values.config }}
  {{ $key }}: {{ $value | toString | quote }}
  {{- end }}
{{- end }}
```

```yaml file=shop-chart/templates/hpa.yaml local
{{- if .Values.autoscaling.enabled }}
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: {{ include "shop.name" . }}
  labels:
    {{- include "shop.labels" . | nindent 4 }}
spec:
  scaleTargetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: {{ include "shop.name" . }}
  minReplicas: {{ .Values.autoscaling.minReplicas }}
  maxReplicas: {{ .Values.autoscaling.maxReplicas }}
  metrics:
    - type: Resource
      resource:
        name: cpu
        target:
          type: Utilization
          averageUtilization: {{ .Values.autoscaling.targetCPU }}
{{- end }}
```

```yaml file=shop-chart/templates/NOTES.txt local
{{ .Release.Name }} revision {{ .Release.Revision }} is in namespace {{ .Release.Namespace }}.

Try it:
  kubectl -n {{ .Release.Namespace }} port-forward svc/{{ include "shop.name" . }} 8080:{{ .Values.servicePort }}
```

## The template language

Everything between `{{ }}` is evaluated by Helm. The language is Go templates plus a library of functions. YAML around it is plain text to Helm, which is why indentation is your job.

| Construct | Meaning |
|---|---|
| `.Values.x` | a setting from the values |
| `.Release.Name`, `.Release.Namespace`, `.Release.Revision` | facts about this release |
| `.Chart.Name`, `.Chart.Version` | facts from `Chart.yaml` |
| `a \| b` | a **pipeline**: the output of `a` becomes the last argument of `b` |
| `quote` | wrap in quotes, so `true` or `8080` stays a string |
| `default "x" .Values.y` | use `x` when `y` is empty |
| `required "message" .Values.y` | stop with the message when `y` is empty |
| `include "name" .` | render a named snippet and return it as text |
| `toYaml` | turn a value back into YAML |
| `nindent 8` | start a new line and indent every line by 8 spaces |
| `if`, `range`, `with` | condition, loop, and "change what `.` means" |
| `{{-` and `-}}` | eat the whitespace and newline before or after |

Three details cause most mistakes:

- **Inside `range` and `with`, `.` is no longer the root.** It is the current item. Write `$.Release.Name` to reach the root.
- **`include`, not `template`**, because only `include` can be piped into `nindent`.
- **`toYaml` needs `nindent`**: it returns text with no leading indentation. The number is the column where the block starts.

`with` also skips its body when the value is empty, which is why the Secret reference above disappears when `existingSecret` is `""`.

The `checksum/config` annotation is a useful trick. A changed ConfigMap alone does not restart pods. The hash of the settings is part of the pod template, so changing a setting changes the template and triggers a rolling update.

## Values and their precedence

The same setting can be given in several places. The later one wins.

```mermaid
flowchart LR
  a["chart values.yaml"] --> b["-f values-prod.yaml"]
  b --> c["-f secondfile.yaml"]
  c --> d["--set key=value"]
  d --> final["values used to render"]
```

- Maps are **merged** key by key. An override of `resources.limits.memory` keeps `resources.requests`.
- Lists are **replaced** whole. You cannot change one item of a list from another file.
- `--set` guesses types. `--set image.tag=1.10` may become a number. Use `--set-string`.
- On `upgrade`, pass the same `-f` files every time. Do not rely on `--reuse-values`: it keeps the old computed values and silently ignores new defaults of the chart. Keeping every setting in files in Git is safer.

A `values.schema.json` file rejects wrong or misspelled settings before anything is applied:

```json file=shop-chart/values.schema.json local
{
  "$schema": "https://json-schema.org/draft-07/schema#",
  "type": "object",
  "required": ["image"],
  "properties": {
    "replicaCount": {"type": "integer", "minimum": 1},
    "image": {
      "type": "object",
      "required": ["repository", "tag"],
      "properties": {"tag": {"type": "string"}}
    },
    "autoscaling": {
      "type": "object",
      "properties": {"enabled": {"type": "boolean"}}
    }
  }
}
```

## One chart, many environments

Keep one chart and one small values file per environment. Only the differences go in those files.

```yaml file=shop-chart/values-dev.yaml local
config:
  LOG_LEVEL: debug
resources:
  requests: {cpu: 10m, memory: 32Mi}
```

```yaml file=shop-chart/values-prod.yaml local
replicaCount: 3
config:
  LOG_LEVEL: warn
existingSecret: shop-api-secret
autoscaling:
  enabled: true
  minReplicas: 3
  maxReplicas: 10
resources:
  requests: {cpu: 200m, memory: 128Mi}
  limits: {memory: 256Mi}
```

`existingSecret` names a Secret that something else creates, for example one of the tools in [[secrets-supply-chain]]. Passwords never go into values files or `--set`: both are stored in the release record.

The same chart can also serve `edge` and `worker`: one release per service, each with its own values file. That gives each service its own history and rollback.

## Look before you apply

```sh local
helm lint shop-chart -f shop-chart/values-prod.yaml
helm template shop-api shop-chart -n shop -f shop-chart/values-prod.yaml
helm template shop-api shop-chart -f shop-chart/values-prod.yaml --show-only templates/deployment.yaml
helm template shop-api shop-chart --set autoscaling.enabled=true | kubectl apply --dry-run=server -f -
```

- `helm lint` finds mistakes in the chart's structure and templates.
- `helm template` prints the final YAML without a cluster. Read it. This is what you review.
- `--dry-run=server` asks the real API server to validate it. The namespace must exist.

To see what an upgrade **would change**, use the [helm-diff](https://github.com/databus23/helm-diff) plugin: `helm diff upgrade shop-api shop-chart -f ...`. In a pipeline, post this diff on the pull request, so reviewers see the effect and not only the template change.

## Releases: install, upgrade, roll back

```sh local
helm upgrade --install shop-api shop-chart \
  -n shop --create-namespace \
  -f shop-chart/values-dev.yaml \
  --wait --timeout 3m --rollback-on-failure

helm list -n shop
helm status shop-api -n shop
helm history shop-api -n shop
helm get values shop-api -n shop          # what you overrode
helm get manifest shop-api -n shop        # what is applied
helm rollback shop-api 1 -n shop --wait   # back to revision 1
helm uninstall shop-api -n shop
```

| Flag | What it does |
|---|---|
| `upgrade --install` | install if the release is new, else upgrade. Safe to run again, so use it in automation |
| `--wait` | return only when the objects are ready, not merely accepted |
| `--rollback-on-failure` | if the upgrade fails, go back automatically. Helm 3 calls this `--atomic` |
| `--timeout` | how long to wait. Set it longer than your slowest rollout |
| `--history-max` | how many revisions to keep |

Without `--wait`, a green pipeline only means the YAML was accepted. The pods may still be crashing.

A rollback **adds** a revision that copies an old one. It does not erase history. It also does not undo database migrations or changes to Secrets that live outside the chart ([[release-strategies]]).

```mermaid
stateDiagram-v2
  [*] --> pending_install: install
  pending_install --> deployed: success
  pending_install --> failed: error
  deployed --> pending_upgrade: upgrade
  pending_upgrade --> deployed: success
  pending_upgrade --> failed: error
  failed --> pending_upgrade: upgrade again
  deployed --> superseded: newer revision
```

Each revision is a Secret named like `sh.helm.release.v1.shop-api.v2`, holding the chart, the values and the rendered manifest, compressed. So anyone who can read Secrets in the namespace can read the values.

```sh local
kubectl -n shop get secrets -l owner=helm
```

Helm 4 applies new releases with **server-side apply**: the API server records which tool owns each field. If someone changed a field with `kubectl edit`, or a controller owns it, the next upgrade can stop with a conflict instead of silently overwriting. Releases first installed with Helm 3 keep the old method until you change it.

## Dependencies and subcharts

A chart can include other charts, called **subcharts**.

```yaml file=umbrella/Chart.yaml local
apiVersion: v2
name: shop
type: application
version: 0.1.0
dependencies:
  - name: valkey                     # example: check the chart's current home and version
    version: "1.x.x"
    repository: oci://registry.example.com/charts
    condition: valkey.enabled
```

```sh local
helm dependency update umbrella      # downloads into charts/ and writes Chart.lock
```

The parent sets a subchart's values under its name (`valkey.replicas`), and `global:` values are visible to all. Commit `Chart.lock` so everyone builds the same versions. Think twice before one "umbrella" chart for a whole system: every service is then upgraded and rolled back together.

A **library chart** (`type: library`) contains only helpers and makes no objects. Several application charts depend on it, so your standard labels and security settings are written once.

## Hooks

A **hook** is an object Helm runs at a certain moment instead of as part of the release. The usual one is a database migration before the new version starts.

```yaml file=shop-chart/templates/migrate-job.yaml local
apiVersion: batch/v1
kind: Job
metadata:
  name: {{ include "shop.name" . }}-migrate
  annotations:
    helm.sh/hook: pre-upgrade
    helm.sh/hook-weight: "0"
    helm.sh/hook-delete-policy: before-hook-creation,hook-succeeded
spec:
  backoffLimit: 1
  activeDeadlineSeconds: 300
  template:
    spec:
      restartPolicy: Never
      containers:
        - name: migrate
          image: "{{ .Values.image.repository }}:{{ .Values.image.tag }}"
          command: ["sh", "-c", "echo replace me with your migration command"]
```

What to know about hooks:

- The upgrade **waits** for the Job. If it fails, the upgrade fails and the old pods keep running.
- A `pre-install` hook runs before the chart's ConfigMap and Secret exist, so it cannot use them.
- Hook objects are not part of the release: `uninstall` does not remove leftovers.
- `before-hook-creation` removes last time's Job, otherwise its name blocks the next one.

## When it goes wrong

```mermaid
flowchart TD
  start["upgrade failed"] --> read["read the message and<br/>helm history"]
  read --> a{"which kind?"}
  a -->|"field is immutable"| b["change it back, or<br/>recreate the object"]
  a -->|"another operation<br/>in progress"| c["rollback to the last<br/>deployed revision"]
  a -->|"YAML parse error"| d["helm template --debug"]
  a -->|"timed out"| e["kubectl describe,<br/>logs, events"]
```

| Symptom | Cause | Fix |
|---|---|---|
| `spec.selector: Invalid value ... field is immutable` | a chart change altered selector labels (or a Job template, or a StatefulSet's volume templates) | keep selectors stable. If you must change one, delete the object (`kubectl delete deploy X --cascade=orphan` keeps pods running) and upgrade again. Delete the orphaned pods once the new ones are ready |
| `another operation (install/upgrade/rollback) is in progress` | a run was killed, the release stays `pending-upgrade` | make sure nothing is still running, then `helm rollback <release> <last good revision>`. For a first install stuck in `pending-install`, `helm uninstall` |
| `error converting YAML to JSON: ... line 23` | wrong `nindent` number, or a missing `{{-` | `helm template --debug` prints the broken output. Count the columns |
| `nil pointer evaluating interface {}` | `.Values.a.b` where `a` does not exist | give `a: {}` a default, or use `with` |
| `has no deployed releases` | the first install failed | `helm uninstall` and install again |
| conflict with a field manager | someone edited the object by hand, or an autoscaler owns `replicas` | remove the field from the chart, or take it over deliberately with `--force-conflicts` |
| upgrade "succeeds" but nothing changes | the image tag was reused, so the pod template is identical | use a new tag for every build |

> [!TRAP]
> Setting `replicas` in the chart while an autoscaler manages the Deployment makes every upgrade reset the count. That is why the template above leaves `replicas` out when `autoscaling.enabled` is true.

> [!TIP]
> Third-party charts: read them with `helm show values` and `helm template` before installing, and pin the chart version. CustomResourceDefinitions in a chart's `crds/` folder are installed once and never upgraded or deleted by Helm ([[operators-crds]]).

## When not to use Helm

If you only change a few fields between environments, [[kustomize]] does it with plain YAML and no template language. Many teams use both: Helm for third-party software, Kustomize for their own services.

## Tasks

```task id=helm-render
title: Render the chart and read the output
manual: true
text: |
  Copy the chart files into a folder `shop-chart` on your machine. Run `helm lint shop-chart` and `helm template shop-api shop-chart -f shop-chart/values-prod.yaml`. Check that the output has a HorizontalPodAutoscaler and that the Deployment has no `replicas` field. Then render with the dev file and check both are reversed.
```

```task id=helm-release-cycle
title: Install, break, roll back
manual: true
text: |
  On a kind cluster, install the chart with `values-dev.yaml`. Upgrade with `--set-string image.tag=missing --wait --timeout 90s` and watch it fail. Read `helm history` and `kubectl describe pod`. Roll back to revision 1 and confirm the status is `deployed`.
```

```task id=helm-template-change
title: Add a feature to the chart
manual: true
text: |
  Add a setting `pdb.enabled` (default false) and a template that renders a PodDisruptionBudget with `minAvailable: 1` when it is true. Use the selector helper. Enable it in `values-prod.yaml` and check with `helm template` that dev does not get one.
```

## What to remember

- Helm is templating, a release history and packaging. It runs on your side; releases are stored as Secrets in the namespace.
- Precedence: chart defaults, then `-f` files in order, then `--set`. Maps merge, lists are replaced.
- Read `helm template` (and a diff) before you apply.
- In automation use `upgrade --install --wait --rollback-on-failure` (`--atomic` in Helm 3).
- Keep selector labels stable, leave `replicas` out when an autoscaler is used, and use a new image tag for every build.
- Never put secret values in values files.

## Go deeper

- [Using Helm](https://helm.sh/docs/intro/using_helm/): the Helm documentation. The everyday commands, with the options for install, upgrade and rollback.
- [Chart Template Guide](https://helm.sh/docs/chart_template_guide/getting_started/): the Helm documentation. Builds a chart from an empty template and teaches the template language page by page.
- [Chart Best Practices Guide](https://helm.sh/docs/chart_best_practices/): the Helm maintainers' conventions for values, labels, dependencies, CRDs and RBAC. Read it before you share a chart.
- [Chart hooks](https://helm.sh/docs/topics/charts_hooks/): the Helm documentation. The full hook lifecycle and deletion policies.
- [Use OCI-based registries](https://helm.sh/docs/topics/registries/): the Helm documentation. How to push charts to a container registry and install them by digest.
- [Helm for Beginners](https://kodekloud.com/courses/helm-for-beginners): a KodeKloud course with practice labs; paid.
