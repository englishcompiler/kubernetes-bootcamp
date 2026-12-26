// The Visualize tab: what the last command changed, who did the work, and the
// state of the cluster now.
//
// It asks the cluster about once a second for every object the course uses
// (one `kubectl get ... -o json` through the hidden helper session), compares
// the answer with the one before, and files the differences under the command
// that was running. The events of the cluster say which component acted.

const SYSTEM = new Set(["kube-system", "kube-public", "kube-node-lease", "kube-flannel"]);
const KINDS = "nodes,namespaces,pods,deployments,replicasets,statefulsets,daemonsets,jobs,cronjobs,services,endpointslices,ingresses,networkpolicies,configmaps,secrets,persistentvolumeclaims,persistentvolumes,horizontalpodautoscalers,serviceaccounts,roles,rolebindings,resourcequotas,limitranges,poddisruptionbudgets,customresourcedefinitions,events";
const FLASH = 2600;

const e = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const sel = (labels) => (labels && Object.keys(labels).length ? Object.entries(labels).map(([k, v]) => `${k}=${v}`).join(", ") : "");
const images = (spec) => [...new Set((spec?.containers || []).map((c) => c.image))].join(", ");
const keyOf = (o) => `${o.kind}/${o.metadata.namespace || ""}/${o.metadata.name}`;
const ownedBy = (o, uid) => (o.metadata.ownerReferences || []).some((r) => r.uid === uid);
const matches = (labels, selector) => selector && Object.keys(selector).length > 0 && Object.entries(selector).every(([k, v]) => (labels || {})[k] === v);
const ago = (ms) => {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  return s < 90 ? `${s}s` : s < 5400 ? `${Math.round(s / 60)}m` : `${Math.round(s / 3600)}h`;
};
const cut = (s, n) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

// Does this command line only read? Then it starts no new list of changes:
// what the cluster still does belongs to the last command that changed it.
const KUBECTL_READS = new Set(["get", "describe", "logs", "log", "explain", "wait", "top", "version", "api-resources", "api-versions", "cluster-info", "auth", "events", "kustomize", "diff", "completion", "options", "help", "config", "port-forward", "proxy"]);
const KUBECTL_VERBS = new Set([...KUBECTL_READS, "create", "apply", "delete", "edit", "patch", "replace", "scale", "set", "rollout", "label", "annotate", "taint", "cordon", "uncordon", "drain", "run", "expose", "autoscale", "exec", "cp", "attach", "debug", "certificate"]);
const LOCAL_TOOLS = new Set(["cat", "ls", "echo", "printf", "grep", "head", "tail", "cut", "sort", "uniq", "wc", "tr", "base64", "seq", "sleep", "test", "[", "env", "free", "uname", "true", "false", "cd", "pwd", "export", "mkdir", "rm", "tee", "touch", "vi", "xargs", "jobs", "for", "while", "until", "if", "done", "fi", "do", "then", "else", "clear", "history", "help", "tour"]);
export function readsOnly(line) {
  const parts = line.split(/\|\||&&|[|;&()]|\$\(|`|\bdo\b|\bthen\b|\belse\b/).map((x) => x.trim()).filter(Boolean);
  return parts.every((part) => {
    const words = part.replace(/^(\w+=\S*\s*)+/, "").split(/\s+/).filter(Boolean);
    if (!words.length) return true;
    if (words[0] !== "kubectl" && words[0] !== "k") return LOCAL_TOOLS.has(words[0]);
    const at = words.findIndex((w, i) => i > 0 && KUBECTL_VERBS.has(w));
    if (at < 0) return true;
    if (/--dry-run(=client|=server)?\b/.test(part)) return true;
    if (words[at] === "rollout") return ["status", "history"].includes(words[at + 1]);
    return KUBECTL_READS.has(words[at]);
  });
}

// The STATUS column of `kubectl get pods`, computed the way kubectl does.
export function podStatus(p) {
  let reason = p.status?.reason || p.status?.phase || "Unknown";
  let init = false;
  (p.status?.initContainerStatuses || []).forEach((c, i) => {
    if (init) return;
    const t = c.state?.terminated;
    if (t && t.exitCode === 0) return;
    if (c.state?.running && (p.spec.initContainers || [])[i]?.restartPolicy === "Always") return;
    init = true;
    if (t) reason = `Init:${t.reason || "ExitCode:" + t.exitCode}`;
    else if (c.state?.waiting?.reason && c.state.waiting.reason !== "PodInitializing") reason = `Init:${c.state.waiting.reason}`;
    else reason = `Init:${i}/${(p.spec.initContainers || []).length}`;
  });
  if (!init) {
    let running = false;
    for (const c of [...(p.status?.containerStatuses || [])].reverse()) {
      if (c.state?.waiting?.reason) reason = c.state.waiting.reason;
      else if (c.state?.terminated) reason = c.state.terminated.reason || `ExitCode:${c.state.terminated.exitCode}`;
      else if (c.ready && c.state?.running) running = true;
    }
    if (reason === "Completed" && running) reason = "Running";
  }
  if (p.metadata.deletionTimestamp) reason = "Terminating";
  return reason;
}

function podClass(p, status) {
  if (status === "Terminating") return "s-gone";
  if (status === "Completed" || status === "Succeeded") return "s-done";
  if (/BackOff|Err|Error|Failed|OOM|Invalid|ExitCode|Unknown|Evicted/.test(status)) return "s-bad";
  const cs = p.status?.containerStatuses || [];
  if (status === "Running" && cs.length && cs.every((c) => c.ready)) return "s-ok";
  return "s-wait";
}

function userLabels(o) {
  const out = {};
  for (const [k, v] of Object.entries(o.metadata.labels || {})) {
    if (/^(pod-template-hash|controller-revision-hash|controller-uid|job-name|pod-template-generation)$/.test(k)) continue;
    if (/^(batch|apps|statefulset|node|node-role|beta|topology|endpointslice)\.kubernetes\.io\//.test(k) || /^(kubernetes\.io|tabernetes\.dev)\//.test(k)) continue;
    out[k] = v;
  }
  return out;
}
function userAnnotations(o) {
  return Object.fromEntries(Object.entries(o.metadata.annotations || {}).filter(([k]) => !/kubernetes\.io\/|^tabernetes\.dev\/|^kubectl\./.test(k) || k === "kubernetes.io/change-cause"));
}

// The few facts of an object that a learner looks at. A change of one of
// them is what the tab reports.
function facts(o, ctx) {
  const s = o.spec || {};
  const st = o.status || {};
  let f = {};
  switch (o.kind) {
    case "Pod": {
      const cs = st.containerStatuses || [];
      f = { status: podStatus(o), ready: `${cs.filter((c) => c.ready).length}/${(s.containers || []).length}`, restarts: cs.reduce((n, c) => n + (c.restartCount || 0), 0), node: s.nodeName || "(none yet)", ip: st.podIP || "", image: images(s) };
      break;
    }
    case "Deployment":
      f = { replicas: s.replicas ?? 1, ready: st.readyReplicas || 0, updated: st.updatedReplicas || 0, image: images(s.template?.spec), paused: s.paused ? "yes" : "" };
      break;
    case "ReplicaSet":
      f = { replicas: s.replicas ?? 1, ready: st.readyReplicas || 0, image: images(s.template?.spec) };
      break;
    case "StatefulSet":
      f = { replicas: s.replicas ?? 1, ready: st.readyReplicas || 0, image: images(s.template?.spec) };
      break;
    case "DaemonSet":
      f = { desired: st.desiredNumberScheduled || 0, ready: st.numberReady || 0, image: images(s.template?.spec) };
      break;
    case "Job": {
      const cond = (st.conditions || []).find((c) => c.status === "True" && (c.type === "Complete" || c.type === "Failed"));
      f = { status: cond ? cond.type : st.active ? "Running" : "Waiting", succeeded: `${st.succeeded || 0}/${s.completions ?? 1}`, failed: st.failed || 0 };
      break;
    }
    case "CronJob":
      f = { schedule: s.schedule, suspended: s.suspend ? "yes" : "", active: (st.active || []).length };
      break;
    case "Service":
      f = { type: s.type, clusterIP: s.clusterIP, ports: (s.ports || []).map((p) => `${p.port}→${p.targetPort ?? p.port}`).join(", "), selector: sel(s.selector) || "(none)", endpoints: ctx.endpoints(o) };
      break;
    case "Ingress":
      f = { class: s.ingressClassName || "", rules: (s.rules || []).flatMap((r) => (r.http?.paths || []).map((p) => `${r.host || "*"}${p.path || "/"} → ${p.backend?.service?.name}:${p.backend?.service?.port?.number ?? p.backend?.service?.port?.name}`)).join("; ") };
      break;
    case "NetworkPolicy":
      f = { pods: sel(s.podSelector?.matchLabels) || "all pods", types: (s.policyTypes || []).join("+"), ingress: s.ingress ? `${s.ingress.length} rule(s)` : "", egress: s.egress ? `${s.egress.length} rule(s)` : "" };
      break;
    case "ConfigMap":
      f = { keys: [...Object.keys(o.data || {}), ...Object.keys(o.binaryData || {})].join(", "), values: ctx.hash(o.data) };
      break;
    case "Secret":
      f = { type: o.type, keys: (o.keys || []).join(", "), values: o.hash };
      break;
    case "PersistentVolumeClaim":
      f = { status: st.phase, size: st.capacity?.storage || s.resources?.requests?.storage, class: s.storageClassName || "", volume: s.volumeName || "" };
      break;
    case "PersistentVolume":
      f = { status: st.phase, size: s.capacity?.storage, claim: s.claimRef ? `${s.claimRef.namespace}/${s.claimRef.name}` : "" };
      break;
    case "HorizontalPodAutoscaler":
      f = { target: `${s.scaleTargetRef?.kind}/${s.scaleTargetRef?.name}`, min: s.minReplicas ?? 1, max: s.maxReplicas, replicas: st.currentReplicas ?? "" };
      break;
    case "Role":
      f = { rules: (o.rules || []).map((r) => `${(r.verbs || []).join(",")} ${(r.resources || []).join(",")}`).join("; ") };
      break;
    case "RoleBinding":
      f = { role: `${o.roleRef?.kind}/${o.roleRef?.name}`, subjects: (o.subjects || []).map((x) => `${x.kind}:${x.namespace ? x.namespace + "/" : ""}${x.name}`).join(", ") };
      break;
    case "ResourceQuota":
      f = { used: Object.keys(st.hard || s.hard || {}).map((k) => `${k} ${st.used?.[k] ?? "0"}/${(st.hard || s.hard)[k]}`).join(", ") };
      break;
    case "LimitRange":
      f = { limits: (s.limits || []).map((l) => `${l.type}: default ${sel(l.default) || "-"}, request ${sel(l.defaultRequest) || "-"}`).join("; ") };
      break;
    case "PodDisruptionBudget":
      f = { minAvailable: s.minAvailable ?? "", maxUnavailable: s.maxUnavailable ?? "", "disruptions allowed": st.disruptionsAllowed ?? "" };
      break;
    case "Node":
      f = { ready: (st.conditions || []).find((c) => c.type === "Ready")?.status === "True" ? "Ready" : "NotReady", scheduling: s.unschedulable ? "disabled (cordoned)" : "", taints: (s.taints || []).filter((t) => !t.key.startsWith("tabernetes.dev/")).map((t) => `${t.key}${t.value ? "=" + t.value : ""}:${t.effect}`).join(", ") };
      break;
    case "Namespace":
      f = { phase: st.phase, "pod security": o.metadata.labels?.["pod-security.kubernetes.io/enforce"] || "" };
      break;
    case "CustomResourceDefinition":
      f = { kind: s.names?.kind, group: s.group, versions: (s.versions || []).map((v) => v.name).join(", ") };
      break;
    case "ServiceAccount":
    case "EndpointSlice":
      break;
    default:
      f = { spec: ctx.hash(o.spec) };
  }
  const labels = sel(userLabels(o));
  const notes = sel(userAnnotations(o));
  if (o.kind !== "EndpointSlice") {
    if (labels) f.labels = labels;
    if (notes) f.annotations = cut(notes, 120);
  }
  for (const k of Object.keys(f)) if (f[k] === "" || f[k] === undefined) delete f[k];
  return f;
}

export function createViz(root, { exec, type, onChange = () => {} }) {
  let items = [];
  let known = new Map(); // key -> { facts, kind, ns, name }
  let baseline = true;
  let sets = [];
  let shown = null; // id of the change set on screen; null is the newest
  let seenEvents = new Map();
  let allEvents = [];
  let filter = ""; // "" user namespaces, "*" everything, or one namespace
  const changedAt = new Map();
  let detail = null;
  let timer = 0;
  let running = false;
  let visible = false;
  let lastCommand = 0;
  let error = "";
  let nextId = 1;
  let dirty = true;
  let lastRead = null; // the newest command that only read
  let inflight = null;
  let generation = 0;

  root.innerHTML = `<section id="vz-changes" aria-live="polite"></section><section id="vz-state"></section><section id="vz-detail" class="vz-detail" hidden></section>`;
  const $changes = root.querySelector("#vz-changes");
  const $state = root.querySelector("#vz-state");
  const $detail = root.querySelector("#vz-detail");

  const newSet = (cmd, plain = false) => {
    const set = { id: nextId++, cmd, plain, at: Date.now(), entries: new Map(), events: [] };
    lastRead = null;
    sets.push(set);
    if (sets.length > 30) sets.shift();
    shown = null;
    return set;
  };
  const current = () => sets[sets.length - 1] || newSet("Changes since the cluster started", true);
  const inFilter = (ns) => (filter === "*" ? true : filter ? ns === filter : !SYSTEM.has(ns));

  // ---------------------------------------------------------------- reading
  function hash(v) {
    const s = JSON.stringify(v ?? "");
    let h = 0;
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
    return s.length <= 2 ? "" : (h >>> 0).toString(36);
  }

  function take(list) {
    const slices = new Map();
    const fresh = [];
    for (const o of list) {
      if (o.kind === "Secret") {
        // Only the names of the keys stay in the page, never the values.
        o.keys = Object.keys(o.data || {});
        o.hash = hash(o.data);
        delete o.data;
        delete o.stringData;
        if (o.metadata.annotations) delete o.metadata.annotations["kubectl.kubernetes.io/last-applied-configuration"];
      }
      if (o.kind === "EndpointSlice") {
        const svc = `${o.metadata.namespace}/${o.metadata.labels?.["kubernetes.io/service-name"]}`;
        slices.set(svc, [...(slices.get(svc) || []), ...(o.endpoints || [])]);
      }
      if (o.kind !== "Event") fresh.push(o);
    }
    const ctx = {
      hash,
      endpoints(svc) {
        const eps = slices.get(`${svc.metadata.namespace}/${svc.metadata.name}`) || [];
        const ready = eps.filter((x) => x.conditions?.ready !== false).length;
        if (!svc.spec?.selector && !eps.length) return "";
        return eps.length === ready ? `${ready} ready` : `${ready} ready, ${eps.length - ready} not ready`;
      },
    };
    const now = Date.now();
    const next = new Map();
    for (const o of fresh) {
      if (o.kind === "EndpointSlice") continue;
      const key = keyOf(o);
      const f = facts(o, ctx);
      next.set(key, { facts: f, kind: o.kind, ns: o.metadata.namespace || "", name: o.metadata.name });
      const old = known.get(key);
      if (baseline) continue;
      if (!old) record(key, o.kind, o.metadata.namespace || "", o.metadata.name, "created", f, {}, now);
      else {
        const diff = {};
        for (const k of new Set([...Object.keys(f), ...Object.keys(old.facts)])) if (String(f[k] ?? "") !== String(old.facts[k] ?? "")) diff[k] = [old.facts[k] ?? "", f[k] ?? ""];
        if (Object.keys(diff).length) record(key, o.kind, o.metadata.namespace || "", o.metadata.name, "changed", f, diff, now);
      }
    }
    if (!baseline) for (const [key, old] of known) if (!next.has(key)) record(key, old.kind, old.ns, old.name, "deleted", old.facts, {}, now);
    known = next;
    items = fresh;
    items.slices = slices;

    // Events: the new ones belong to the command that is running.
    const events = list.filter((o) => o.kind === "Event").map((o) => ({
      uid: o.metadata.uid,
      n: o.count || o.series?.count || 1,
      at: Date.parse(o.lastTimestamp || o.eventTime || o.metadata.creationTimestamp) || now,
      type: o.type,
      reason: o.reason,
      by: o.reportingComponent || o.source?.component || o.reportingController || "",
      obj: `${(o.involvedObject || o.regarding || {}).kind}/${(o.involvedObject || o.regarding || {}).name}`,
      ns: o.metadata.namespace || "",
      msg: o.message || o.note || "",
    }));
    for (const ev of events) {
      const before = seenEvents.get(ev.uid);
      if (before === ev.n) continue;
      seenEvents.set(ev.uid, ev.n);
      if (baseline) continue;
      current().events.push(ev);
      dirty = true;
    }
    allEvents = events.sort((a, b) => b.at - a.at);
    if (baseline) dirty = true; // the first picture: draw the map
    baseline = false;
  }

  function record(key, kind, ns, name, verb, f, diff, now) {
    const set = current();
    let entry = set.entries.get(key);
    if (!entry) {
      entry = { key, kind, ns, name, verb, trail: [], diff: {}, facts: f, at: now };
      set.entries.set(key, entry);
    } else if (verb === "deleted") entry.verb = entry.verb === "created" ? "came and went" : "deleted";
    else if (entry.verb === "deleted") entry.verb = "created";
    entry.facts = f;
    const status = verb === "deleted" ? "deleted" : f.status;
    if (status && entry.trail[entry.trail.length - 1] !== status) entry.trail.push(status);
    for (const [k, [from, to]] of Object.entries(diff)) {
      if (k === "status") continue;
      entry.diff[k] = [entry.diff[k] ? entry.diff[k][0] : from, to];
      if (String(entry.diff[k][0]) === String(entry.diff[k][1])) delete entry.diff[k];
    }
    changedAt.set(key, now);
    dirty = true;
    onChange();
  }

  // One look at the cluster. Callers that arrive while one is under way share
  // it. A look that was started before stop() is dropped: its helper session
  // may be gone, and then its answer never comes.
  const ask = (command) => Promise.race([exec(command), new Promise((_, no) => setTimeout(() => no(new Error("no answer within 20 seconds")), 20000))]);
  function poll() {
    if (inflight) return inflight;
    const mine = generation;
    const p = (async () => {
      try {
        const r = await ask(`kubectl get ${KINDS} -A -o json`);
        if (mine !== generation) return;
        if (r.exitCode === 0) {
          const list = JSON.parse(r.output).items || [];
          // Objects of the learner's own CustomResourceDefinitions.
          const crds = list.filter((o) => o.kind === "CustomResourceDefinition").slice(0, 6).map((o) => `${o.spec.names.plural}.${o.spec.group}`);
          if (crds.length) {
            const more = await ask(`kubectl get ${crds.join(",")} -A -o json`);
            if (mine !== generation) return;
            if (more.exitCode === 0) for (const o of JSON.parse(more.output).items || []) list.push({ ...o, custom: true });
          }
          error = "";
          take(list);
        } else error = r.output.trim().split("\n").pop();
      } catch (err) {
        if (mine !== generation) return;
        error = String(err.message || err);
      }
      if (running && (dirty || error)) render();
    })().finally(() => {
      if (inflight === p) inflight = null;
    });
    inflight = p;
    return p;
  }
  const schedule = (ms) => {
    clearTimeout(timer);
    timer = setTimeout(loop, ms);
  };
  async function loop() {
    if (!running) return;
    await poll();
    if (!running) return;
    const since = Date.now() - lastCommand;
    schedule(document.hidden ? 6000 : since < 4000 ? 300 : visible || since < 20000 ? 900 : 3000);
  }

  // ---------------------------------------------------------------- drawing
  const flash = (key) => {
    const t = changedAt.get(key);
    const age = t ? Date.now() - t : FLASH;
    return age < FLASH ? ` flash" style="animation-delay:-${age}ms` : "";
  };
  const chip = (p, name) => {
    const status = podStatus(p);
    const key = keyOf(p);
    const cs = p.status?.containerStatuses || [];
    const restarts = cs.reduce((n, c) => n + (c.restartCount || 0), 0);
    const label = podClass(p, status) === "s-ok" ? "" : status;
    const trouble = podClass(p, status) === "s-bad" ? allEvents.find((ev) => ev.type === "Warning" && ev.ns === p.metadata.namespace && ev.obj === `Pod/${p.metadata.name}`) : null;
    return `<li><button type="button" class="pod ${podClass(p, status)}${flash(key)}" data-key="${e(key)}" title="${e(`${p.metadata.name} · ${status} · ${cs.filter((c) => c.ready).length}/${(p.spec.containers || []).length} ready · ${p.spec.nodeName || "no node yet"}${p.status?.podIP ? " · " + p.status.podIP : ""}${trouble ? ` · ${trouble.reason}: ${cut(trouble.msg, 200)}` : ""}`)}">${e(name || p.metadata.name)}${label ? ` <span class="st">${e(label)}</span>` : ""}${restarts ? ` <span class="st">↻${restarts}</span>` : ""}</button></li>`;
  };
  const short = (p, owner) => (owner && p.metadata.name.startsWith(owner + "-") ? "…" + p.metadata.name.slice(owner.length) : p.metadata.name);
  const nsTag = (o) => (o.metadata.namespace && o.metadata.namespace !== "default" ? ` <span class="k">in ${e(o.metadata.namespace)}</span>` : "");
  const card = (o, kind, right, meta, body) => {
    const key = keyOf(o);
    return `<div class="vz-card${flash(key)}" data-key="${e(key)}"><h3><span class="k">${e(kind)}</span> ${e(o.metadata.name)}${nsTag(o)}${right ? `<span class="r">${right}</span>` : ""}</h3>${meta ? `<p class="meta">${meta}</p>` : ""}${body || ""}</div>`;
  };
  const row = (o, kind, text) => `<li data-key="${e(keyOf(o))}" class="${flash(keyOf(o)).trim() ? "flash" : ""}"><span class="k">${e(kind)}</span><span class="nm">${e(o.metadata.name)}</span>${nsTag(o)} <span class="more">${text}</span></li>`;

  function drawChanges() {
    const set = sets.find((s) => s.id === shown) || sets[sets.length - 1];
    const options = sets.map((s) => `<option value="${s.id}"${s === set ? " selected" : ""}>${e(cut(s.cmd, 60))}</option>`).reverse().join("");
    let html = `<div class="vz-head"><h2>What changed</h2>${sets.length > 1 ? `<select aria-label="Show the changes of an earlier command">${options}</select>` : ""}</div>`;
    if (error) html += `<p class="vz-none">The cluster did not answer: ${e(error)}</p>`;
    if (lastRead && (!set || set === sets[sets.length - 1])) html += `<p class="vz-read"><code>${e(cut(lastRead, 90))}</code> only reads. It changes nothing in the cluster${set ? ", so the list below still belongs to the last command that did" : ""}.</p>`;
    if (!set) return html + `<div class="vz-card"><p class="vz-none">Run a command. This panel then shows what it changed in the cluster, and which part of Kubernetes did the work.</p></div>`;
    // owners before what they own: Deployment, ReplicaSet, Pod
    const rank = (kind) => {
      const at = ["Namespace", "Node", "CustomResourceDefinition", "Deployment", "StatefulSet", "DaemonSet", "CronJob", "ReplicaSet", "Job", "Pod", "Service", "Ingress", "NetworkPolicy"].indexOf(kind);
      return at < 0 ? 99 : at;
    };
    const entries = [...set.entries.values()].filter((x) => inFilter(x.ns) || !x.ns).sort((a, b) => rank(a.kind) - rank(b.kind) || a.at - b.at);
    const events = set.events.filter((x) => inFilter(x.ns)).sort((a, b) => a.at - b.at);
    const by = new Map();
    for (const ev of events) by.set(ev.by, [...(by.get(ev.by) || []), ev]);
    const controllers = [...by.keys()].filter((c) => /controller/.test(c));
    const reasons = (name, n = 3) => [...new Set((by.get(name) || []).map((x) => x.reason))].slice(0, n).join(", ");
    const acted = entries.length || events.length;
    const stations = [
      ["You", acted && !set.plain ? "sent the request" : "", acted && !set.plain],
      ["API server", acted ? "checked and stored it" : "", acted],
      ["Controllers", controllers.map((c) => c.replace("-controller", "")).join(", "), controllers.length],
      ["Scheduler", by.has("default-scheduler") ? reasons("default-scheduler", 2) : "", by.has("default-scheduler")],
      ["Kubelet", by.has("kubelet") ? reasons("kubelet") : "", by.has("kubelet")],
    ];
    html += `<div class="vz-card"><div class="vz-cmd${set.plain ? " plain" : ""}">${e(set.cmd)}</div>`;
    if (!acted) html += `<p class="vz-none">${Date.now() - set.at < 2500 ? "Watching the cluster…" : "No object in the cluster changed."}</p>`;
    else {
      html += `<ol class="chain" aria-label="Who acted">${stations.map(([name, what, on]) => `<li class="${on ? "on" : ""}"><b>${name}</b>${e(what)}</li>`).join("")}</ol>`;
      html += `<ul class="chg">${entries.map((x) => {
        const sign = x.verb === "created" ? "+" : x.verb === "deleted" ? "−" : x.verb === "changed" ? "~" : "±";
        const cls = x.verb === "changed" ? "changed" : x.verb === "deleted" ? "deleted" : "created";
        const trail = x.trail.length ? `<span class="trail">${x.trail.map((t) => `<i>${e(t)}</i>`).join("")}</span>` : "";
        const diffs = Object.entries(x.diff).slice(0, 6).map(([k, [from, to]]) => `${e(k)}: ${from === "" ? "" : e(cut(String(from), 60)) + " → "}<b>${e(cut(String(to), 60)) || "(removed)"}</b>`);
        const first = x.verb === "created" && !diffs.length ? Object.entries(x.facts).filter(([k]) => !["status", "ip", "restarts", "values", "spec", "clusterIP"].includes(k)).slice(0, 4).map(([k, v]) => `${e(k)} <b>${e(cut(String(v), 50))}</b>`) : [];
        const lines = [trail && `${trail}${x.kind === "Pod" && x.facts.node && x.verb !== "deleted" ? ` on <b>${e(x.facts.node)}</b>` : ""}`, ...diffs, first.join(" · ")].filter(Boolean);
        return `<li class="${cls}" data-key="${e(x.key)}"><span class="sg" title="${e(x.verb)}">${sign}</span><span class="what"><span class="kind">${e(x.kind)}</span> <span class="nm">${e(x.name)}</span>${x.ns && x.ns !== "default" ? ` <span class="kind">in ${e(x.ns)}</span>` : ""}${lines.map((l) => `<span class="det">${l}</span>`).join("")}</span></li>`;
      }).join("")}</ul>`;
      if (events.length) html += `<details class="evs"${events.length <= 12 ? " open" : ""}><summary>${events.length} event${events.length === 1 ? "" : "s"}: who did what, in order</summary>${events.map(drawEvent).join("")}</details>`;
    }
    return html + "</div>";
  }
  const drawEvent = (ev) => `<div class="ev${ev.type === "Warning" ? " warn" : ""}"><span class="t">${ago(ev.at)}</span><span class="c" title="${e(ev.by)}">${e(ev.by)}</span><span class="m"><b>${e(ev.reason)}</b> ${e(ev.obj)}${ev.n > 1 ? ` ×${ev.n}` : ""}: ${e(cut(ev.msg, 220))}</span></div>`;

  function drawState() {
    const of = (kind) => items.filter((o) => o.kind === kind && (o.metadata.namespace === undefined || inFilter(o.metadata.namespace)));
    const pods = of("Pod");
    const all = (kind) => items.filter((o) => o.kind === kind);
    const namespaces = all("Namespace").map((n) => n.metadata.name);
    const used = new Set();
    const podsOf = (owner) => pods.filter((p) => ownedBy(p, owner.metadata.uid)).map((p) => (used.add(p), p));
    const chips = (list, owner) => (list.length ? `<ul class="pods">${list.map((p) => chip(p, short(p, owner))).join("")}</ul>` : `<p class="meta">no pods</p>`);
    // The newest warning event about an object: the cluster's own explanation.
    const warnings = new Map();
    for (const ev of allEvents) if (ev.type === "Warning" && !warnings.has(`${ev.ns}/${ev.obj}`)) warnings.set(`${ev.ns}/${ev.obj}`, ev);
    const warningOf = (o) => warnings.get(`${o.metadata.namespace || ""}/${o.kind}/${o.metadata.name}`);
    const why = (o, lead) => {
      const ev = warningOf(o);
      return ev ? `<p class="alert">${lead} <b>${e(ev.reason)}</b>: ${e(cut(ev.msg, 260))}</p>` : "";
    };

    let html = `<div class="vz-sec vz-head"><h2>The cluster now</h2><select class="sp" id="vz-ns" aria-label="Namespaces to show"><option value="">Your namespaces</option>${namespaces.map((n) => `<option value="${e(n)}"${filter === n ? " selected" : ""}>${e(n)}</option>`).join("")}<option value="*"${filter === "*" ? " selected" : ""}>Everything, with system</option></select></div>`;

    // Nodes
    html += `<div class="grid">${all("Node").map((n) => {
      const mine = items.filter((o) => o.kind === "Pod" && o.spec.nodeName === n.metadata.name && !["Succeeded", "Failed"].includes(o.status?.phase));
      const max = Number(n.status?.capacity?.pods || 0);
      const f = known.get(keyOf(n))?.facts || {};
      const shownPods = mine.filter((p) => inFilter(p.metadata.namespace));
      return card(n, "Node", `${mine.length}/${max || "?"} pods`, [f.ready, f.scheduling && `scheduling ${f.scheduling}`, f.taints && `taints: ${e(f.taints)}`, f.labels && `labels: ${e(f.labels)}`].filter(Boolean).join(" · "), `<div class="cap"><i class="${max && mine.length >= max ? "full" : ""}" style="width:${max ? Math.min(100, (mine.length / max) * 100) : 0}%"></i></div>${chips(shownPods)}`);
    }).join("")}</div>`;
    const waiting = pods.filter((p) => !p.spec.nodeName);
    if (waiting.length) html += `<div class="vz-card warn"><h3><span class="k">Not placed on a node</span><span class="r">${waiting.length}</span></h3><p class="alert">The scheduler found no node for these.${warningOf(waiting[0]) ? ` It says: ${e(cut(warningOf(waiting[0]).msg, 260))}` : " <code>kubectl describe pod</code> says why, under Events."}</p>${chips(waiting)}</div>`;

    // Workloads
    const work = [];
    const replicaSets = of("ReplicaSet");
    for (const d of of("Deployment")) {
      const f = known.get(keyOf(d))?.facts || {};
      const sets = replicaSets.filter((r) => ownedBy(r, d.metadata.uid)).sort((a, b) => Number(b.metadata.annotations?.["deployment.kubernetes.io/revision"] || 0) - Number(a.metadata.annotations?.["deployment.kubernetes.io/revision"] || 0));
      const old = [];
      const body = sets.map((r) => {
        used.add(r);
        const mine = podsOf(r);
        const rev = r.metadata.annotations?.["deployment.kubernetes.io/revision"];
        if (!mine.length && !(r.spec.replicas > 0)) {
          old.push(`revision ${rev}`);
          return "";
        }
        return `<div class="sub${flash(keyOf(r))}" data-key="${e(keyOf(r))}"><p class="meta"><span class="k">ReplicaSet</span> revision ${e(rev)} · wants ${r.spec.replicas} · <code>${e(images(r.spec.template?.spec))}</code></p>${chips(mine, r.metadata.name)}${mine.length < r.spec.replicas ? why(r, "It cannot create its pods.") : ""}</div>`;
      }).join("");
      const stuck = (d.status?.conditions || []).find((c) => c.type === "Progressing" && c.status === "False");
      work.push(card(d, "Deployment", `${f.ready ?? 0}/${f.replicas ?? 0} ready`, `<code>${e(f.image)}</code> · ${e(d.spec.strategy?.type || "RollingUpdate")}${f.paused ? " · paused" : ""}`, `${body}${old.length ? `<p class="meta sub">kept for rollback: ${old.join(", ")}</p>` : ""}${stuck ? `<p class="alert">The rollout is stuck: ${e(stuck.reason)}.</p>` : ""}`));
    }
    for (const r of replicaSets.filter((r) => !used.has(r) && !(r.metadata.ownerReferences || []).length)) work.push(card(r, "ReplicaSet", `${r.status?.readyReplicas || 0}/${r.spec.replicas} ready`, `<code>${e(images(r.spec.template?.spec))}</code>`, chips(podsOf(r), r.metadata.name)));
    for (const s of of("StatefulSet")) work.push(card(s, "StatefulSet", `${s.status?.readyReplicas || 0}/${s.spec.replicas ?? 1} ready`, `<code>${e(images(s.spec.template?.spec))}</code> · Service ${e(s.spec.serviceName || "-")}`, chips(podsOf(s)) + ((s.status?.replicas || 0) < (s.spec.replicas ?? 1) ? why(s, "It cannot create its pods.") : "")));
    for (const d of of("DaemonSet")) work.push(card(d, "DaemonSet", `${d.status?.numberReady || 0}/${d.status?.desiredNumberScheduled || 0} ready`, `<code>${e(images(d.spec.template?.spec))}</code> · one pod on each node`, chips(podsOf(d), d.metadata.name)));
    const jobs = of("Job");
    const drawJob = (j) => {
      const f = known.get(keyOf(j))?.facts || {};
      return [`${e(f.status)} · ${e(f.succeeded)} done${f.failed ? ` · ${f.failed} failed` : ""}`, chips(podsOf(j), j.metadata.name) + (f.status === "Failed" ? why(j, "") : "")];
    };
    for (const c of of("CronJob")) {
      const mine = jobs.filter((j) => ownedBy(j, c.metadata.uid));
      work.push(card(c, "CronJob", e(c.spec.schedule), `${c.spec.suspend ? "suspended · " : ""}${mine.length} job(s) so far`, mine.map((j) => (used.add(j), `<div class="sub" data-key="${e(keyOf(j))}"><p class="meta"><span class="k">Job</span> ${e(j.metadata.name)} · ${drawJob(j)[0]}</p>${drawJob(j)[1]}</div>`)).join("")));
    }
    for (const j of jobs.filter((j) => !used.has(j))) work.push(card(j, "Job", drawJob(j)[0], `<code>${e(images(j.spec.template?.spec))}</code>`, drawJob(j)[1]));
    const bare = pods.filter((p) => !used.has(p));
    if (bare.length) work.push(`<div class="vz-card"><h3><span class="k">Pods without a controller</span><span class="r">${bare.length}</span></h3><p class="meta">Nothing recreates these when they are deleted.</p>${chips(bare)}</div>`);
    html += `<div class="vz-sec vz-head"><h2>Workloads</h2></div>${work.join("") || `<p class="vz-none">No workloads yet.</p>`}`;

    // Services and other networking
    const net = [];
    for (const s of of("Service")) {
      if (s.metadata.name === "kubernetes" && s.metadata.namespace === "default" && filter !== "*") continue;
      const eps = items.slices?.get(`${s.metadata.namespace}/${s.metadata.name}`) || [];
      const byName = new Map(pods.map((p) => [`${p.metadata.namespace}/${p.metadata.name}`, p]));
      const targets = eps.map((x) => byName.get(`${x.targetRef?.namespace || s.metadata.namespace}/${x.targetRef?.name}`)).filter(Boolean);
      const selector = s.spec.selector;
      const candidates = pods.filter((p) => p.metadata.namespace === s.metadata.namespace && matches(p.metadata.labels, selector));
      const readyCount = eps.filter((x) => x.conditions?.ready !== false).length;
      let alert = "";
      if (selector && !candidates.length) alert = `No pod in this namespace has the labels <code>${e(sel(selector))}</code>, so the Service has nowhere to send traffic.`;
      else if (selector && !readyCount) alert = `${candidates.length} pod(s) match the selector, but none is Ready, so none receives traffic.`;
      else if (selector && candidates.length) {
        const declared = new Set(candidates.flatMap((p) => p.spec.containers.flatMap((c) => (c.ports || []).flatMap((x) => [x.containerPort, x.name]))));
        const wrong = (s.spec.ports || []).filter((p) => declared.size && !declared.has(p.targetPort ?? p.port));
        if (wrong.length) alert = `targetPort ${e(wrong.map((p) => p.targetPort ?? p.port).join(", "))} is not a port these pods declare (${e([...declared].filter((x) => typeof x === "number").join(", "))}).`;
      }
      net.push(card(s, "Service", e(s.spec.type), `${e(s.spec.clusterIP === "None" ? "headless (no cluster IP)" : s.spec.clusterIP)} · ports ${e((s.spec.ports || []).map((p) => `${p.port}→${p.targetPort ?? p.port}`).join(", "))} · selector <code>${e(sel(selector) || "none")}</code>`, `${targets.length ? `<p class="meta">sends to:</p><ul class="pods">${targets.map((p) => chip(p)).join("")}</ul>` : ""}${alert ? `<p class="alert">${alert}</p>` : ""}`));
    }
    const netRows = [
      ...of("Ingress").map((i) => row(i, "Ingress", `${e(known.get(keyOf(i))?.facts.rules || "no rules")}${i.status?.loadBalancer?.ingress?.length ? "" : " · no address (no controller here)"}`)),
      ...of("NetworkPolicy").map((n) => {
        const f = known.get(keyOf(n))?.facts || {};
        return row(n, "NetworkPolicy", `applies to ${e(f.pods)} · ${e(f.types || "Ingress")}${f.ingress ? ` · ingress ${f.ingress}` : ""}${f.egress ? ` · egress ${f.egress}` : ""}`);
      }),
    ];
    html += `<div class="vz-sec vz-head"><h2>Network</h2></div>${net.join("")}${netRows.length ? `<div class="vz-card"><ul class="rows">${netRows.join("")}</ul></div>` : ""}${net.length || netRows.length ? "" : `<p class="vz-none">No Services yet.</p>`}`;

    // Configuration and storage
    const usedBy = (kind, name, ns) => pods.filter((p) => p.metadata.namespace === ns && JSON.stringify([p.spec.volumes, p.spec.containers.map((c) => [c.env, c.envFrom])]).includes(`"name":"${name}"`) && (kind !== "pvc" || (p.spec.volumes || []).some((v) => v.persistentVolumeClaim?.claimName === name))).map((p) => p.metadata.name);
    const cfg = [
      ...of("ConfigMap").filter((c) => c.metadata.name !== "kube-root-ca.crt" || filter === "*").map((c) => row(c, "ConfigMap", `${Object.keys(c.data || {}).length} key(s): ${e(cut(Object.keys(c.data || {}).join(", "), 80))}${usedBy("cm", c.metadata.name, c.metadata.namespace).length ? ` · used by ${e(usedBy("cm", c.metadata.name, c.metadata.namespace).slice(0, 3).join(", "))}` : ""}`)),
      ...of("Secret").map((c) => row(c, "Secret", `${e(c.type)} · ${c.keys.length} key(s): ${e(cut(c.keys.join(", "), 80))} · values hidden`)),
      ...of("PersistentVolumeClaim").map((c) => row(c, "Claim", `${e(c.status?.phase)} · ${e(c.status?.capacity?.storage || c.spec.resources?.requests?.storage || "")} · class ${e(c.spec.storageClassName || "default")}${c.spec.volumeName ? ` · volume ${e(cut(c.spec.volumeName, 18))}` : ""}${(c.status?.phase === "Pending" && " · waits for a pod to use it, or for a class that exists") || ""}${usedBy("pvc", c.metadata.name, c.metadata.namespace).length ? ` · used by ${e(usedBy("pvc", c.metadata.name, c.metadata.namespace).join(", "))}` : ""}`)),
    ];
    html += `<div class="vz-sec vz-head"><h2>Configuration and storage</h2></div>${cfg.length ? `<div class="vz-card"><ul class="rows">${cfg.join("")}</ul></div>` : `<p class="vz-none">No ConfigMaps, Secrets or volume claims yet.</p>`}`;

    // Rules: scaling, quotas, access
    const factsOf = (o) => known.get(keyOf(o))?.facts || {};
    const rules = [
      ...of("HorizontalPodAutoscaler").map((h) => row(h, "Autoscaler", `${e(factsOf(h).target)} · ${factsOf(h).min} to ${factsOf(h).max} pods${h.status?.currentMetrics ? "" : " · no metrics (targets unknown)"}`)),
      ...of("PodDisruptionBudget").map((p) => row(p, "Disruption budget", `${p.spec.minAvailable !== undefined ? `min available ${e(p.spec.minAvailable)}` : `max unavailable ${e(p.spec.maxUnavailable)}`} · ${p.status?.disruptionsAllowed ?? "?"} disruption(s) allowed now`)),
      ...of("ResourceQuota").map((q) => row(q, "Quota", e(factsOf(q).used))),
      ...of("LimitRange").map((q) => row(q, "Limit range", e(factsOf(q).limits))),
      ...all("Namespace").filter((n) => inFilter(n.metadata.name) && (n.metadata.name !== "default" || factsOf(n)["pod security"])).map((n) => row(n, "Namespace", `${e(n.status?.phase)}${factsOf(n)["pod security"] ? ` · pod security: ${e(factsOf(n)["pod security"])}` : ""}`)),
      ...of("ServiceAccount").filter((s) => s.metadata.name !== "default" || filter === "*").map((s) => row(s, "ServiceAccount", "")),
      ...of("Role").map((r) => row(r, "Role", e(cut(factsOf(r).rules || "", 110)))),
      ...of("RoleBinding").map((r) => row(r, "RoleBinding", `${e(factsOf(r).role)} → ${e(factsOf(r).subjects)}`)),
      ...all("CustomResourceDefinition").map((c) => row(c, "CRD", `kind ${e(c.spec.names.kind)} · versions ${e(factsOf(c).versions)}`)),
      ...items.filter((o) => o.custom && inFilter(o.metadata.namespace || "")).map((o) => row(o, o.kind, e(cut(JSON.stringify(o.spec || {}), 90)))),
    ];
    if (rules.length) html += `<div class="vz-sec vz-head"><h2>Rules, access and extensions</h2></div><div class="vz-card"><ul class="rows">${rules.join("")}</ul></div>`;

    // Events
    const evs = allEvents.filter((x) => inFilter(x.ns)).slice(0, 14);
    html += `<div class="vz-sec vz-head"><h2>Latest events</h2></div>${evs.length ? `<div class="vz-card">${evs.map(drawEvent).join("")}</div>` : `<p class="vz-none">No events.</p>`}`;
    return html;
  }

  function render() {
    dirty = false;
    const top = root.scrollTop;
    $changes.innerHTML = drawChanges();
    $state.innerHTML = known.size ? drawState() : "";
    root.scrollTop = top;
    // keep drawing while something still flashes or a command was just sent
    if ([...changedAt.values()].some((t) => Date.now() - t < FLASH)) setTimeout(() => (dirty = true), FLASH);
  }

  async function showDetail(key) {
    const [kind, ns, name] = key.split("/");
    const obj = items.find((o) => keyOf(o) === key);
    const resource = obj?.custom ? `${kind.toLowerCase()}.${obj.apiVersion.split("/")[0]}` : kind.toLowerCase();
    const command = `kubectl describe ${resource} ${name}${ns ? ` -n ${ns}` : ""}`;
    detail = key;
    $detail.hidden = false;
    $detail.innerHTML = `<header><b>${e(command)}</b><button type="button" class="ghost" data-do="type">Run in the terminal</button><button type="button" class="ghost" data-do="close">Close</button></header><pre>Asking the cluster…</pre>`;
    $detail.dataset.command = command;
    const r = await exec(command).catch((err) => ({ output: String(err) }));
    if (detail === key) $detail.querySelector("pre").textContent = r.output.trim() || "(no answer)";
  }

  root.addEventListener("click", (ev) => {
    const act = ev.target.closest("[data-do]");
    if (act) {
      if (act.dataset.do === "type") type($detail.dataset.command);
      detail = null;
      $detail.hidden = true;
      return;
    }
    const target = ev.target.closest("[data-key]");
    if (target) showDetail(target.dataset.key);
  });
  root.addEventListener("change", (ev) => {
    if (ev.target.id === "vz-ns") filter = ev.target.value;
    else if (ev.target.closest("#vz-changes")) shown = Number(ev.target.value);
    render();
  });
  const light = (ev, on) => {
    const target = ev.target.closest?.("[data-key]");
    if (!target) return;
    for (const el of root.querySelectorAll(`[data-key="${CSS.escape(target.dataset.key)}"]`)) el.classList.toggle("hl", on);
  };
  root.addEventListener("mouseover", (ev) => light(ev, true));
  root.addEventListener("mouseout", (ev) => light(ev, false));

  return {
    start() {
      if (running) return;
      running = true;
      render();
      loop();
    },
    stop() {
      running = false;
      clearTimeout(timer);
      generation++;
      inflight = null;
    },
    // Brings the picture up to date, so that what happened until now is filed
    // under the command before the next one.
    async flush() {
      if (!running) return;
      if (inflight) await inflight;
      await poll();
    },
    // A new command line. If it changes something, what happens from now on
    // is filed under it; if it only reads, the list stays with the last one.
    command(text) {
      lastCommand = Date.now();
      if (readsOnly(text)) {
        lastRead = text;
        shown = null;
      } else newSet(text);
      dirty = true;
      if (running) {
        render();
        schedule(200);
      }
    },
    // After the cluster was wiped: forget everything.
    reset(label = "The cluster was reset: it is empty again") {
      known = new Map();
      items = [];
      sets = [];
      seenEvents = new Map();
      allEvents = [];
      changedAt.clear();
      baseline = true;
      newSet(label, true);
      render();
    },
    setVisible(on) {
      visible = on;
      if (on && running) schedule(0);
    },
  };
}
