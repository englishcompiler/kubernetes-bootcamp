// The page: navigation without reloads (so the cluster keeps running), the
// buttons of the chapters, the progress and skill levels, the search, and the
// cluster panel with its terminal and its Visualize tab.

import { statements, writeFile, oneLine } from "./shell.js";
import { createViz, readsOnly } from "./viz.js";

const BASE = window.BASE;
const VERSION = window.VERSION;
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const get = (k, fallback = null) => {
  try {
    return localStorage.getItem(k) ?? fallback;
  } catch {
    return fallback;
  }
};
const set = (k, v) => {
  try {
    localStorage.setItem(k, v);
  } catch {}
};

// ------------------------------------------------------------------ progress
const progress = (() => {
  let data = { tasks: {}, seen: {} };
  try {
    data = { ...data, ...JSON.parse(get("kb.progress", "{}")) };
  } catch {}
  return {
    data,
    save() {
      set("kb.progress", JSON.stringify(data));
    },
    replace(next) {
      data.tasks = next.tasks || {};
      data.seen = next.seen || {};
      this.save();
    },
  };
})();

let course = null;
const courseReady = fetch(`${BASE}assets/course.json?v=${VERSION}`).then((r) => r.json()).then((c) => (course = c));

// Levels 0 to 5 of each skill, earned by checked work:
//   1 opened its chapter      2 passed one of its tasks      3 passed all of them
//   4 also passed a review task for it in a later chapter (recall without help)
//   5 also passed a drill for it (a fault found and repaired)
function skillLevels() {
  const all = Object.entries(course.chapters).flatMap(([slug, c]) => c.tasks.map((t) => ({ ...t, slug, home: c.skills.includes(t.skill) })));
  const done = (list) => list.filter((t) => progress.data.tasks[t.id]);
  return course.skills.map((skill) => {
    const mine = all.filter((t) => t.skill === skill.id);
    const chapters = Object.entries(course.chapters).filter(([, c]) => c.skills.includes(skill.id)).map(([slug]) => slug);
    let own = mine.filter((t) => t.home && t.kind === "normal");
    if (!own.length && mine.some((t) => t.kind === "drill")) {
      // A topic that is practised only by drills (troubleshooting): the level
      // rises with the share of drills solved.
      const drills = mine.filter((t) => t.kind === "drill");
      const solved = done(drills).length;
      const seen = chapters.some((slug) => progress.data.seen[slug]);
      const level = solved ? Math.max(2, 1 + Math.round((4 * solved) / drills.length)) : seen ? 1 : 0;
      const open = drills.find((t) => !progress.data.tasks[t.id]);
      const next = !seen ? { text: "open the chapter", slug: chapters[0] } : open ? { text: `drill: ${open.title}`, slug: open.slug, task: open.id } : null;
      return { ...skill, level, max: 5, next, chapters };
    }
    if (!own.length) own = mine.filter((t) => t.home);
    const review = mine.filter((t) => t.kind === "review" && !own.includes(t));
    const drill = mine.filter((t) => t.kind === "drill" && !own.includes(t));
    const max = !own.length ? 1 : !review.length ? 3 : !drill.length ? 4 : 5;
    let level = chapters.some((slug) => progress.data.seen[slug]) ? 1 : 0;
    let next = chapters[0] ? { text: "open the chapter", slug: chapters[0] } : null;
    const todo = (list) => list.find((t) => !progress.data.tasks[t.id]);
    if (level >= 1 && own.length) next = { text: `task: ${todo(own)?.title}`, slug: todo(own)?.slug, task: todo(own)?.id };
    if (done(own).length) level = 2;
    if (own.length && done(own).length === own.length) {
      level = 3;
      next = review.length ? { text: `review task: ${todo(review)?.title}`, slug: todo(review)?.slug, task: todo(review)?.id } : null;
      if (done(review).length) {
        level = 4;
        next = drill.length ? { text: `drill: ${todo(drill)?.title}`, slug: todo(drill)?.slug, task: todo(drill)?.id } : null;
        if (done(drill).length) {
          level = 5;
          next = null;
        }
      }
    }
    if (level >= max) next = null;
    return { ...skill, level, max, next, chapters };
  });
}

function drawProgress() {
  if (!course) return;
  const levels = skillLevels();
  const have = levels.reduce((n, s) => n + s.level, 0);
  const total = levels.reduce((n, s) => n + s.max, 0);
  const percent = total ? Math.round((have / total) * 100) : 0;
  $("#overall").textContent = `Progress ${percent}%`;
  // the chapter list: tasks done of each chapter
  for (const a of $$("#nav a[data-slug]")) {
    const ch = course.chapters[a.dataset.slug];
    if (!ch) continue;
    const doneCount = ch.tasks.filter((t) => progress.data.tasks[t.id]).length;
    a.classList.toggle("done", ch.tasks.length ? doneCount === ch.tasks.length : !!progress.data.seen[a.dataset.slug]);
    let mark = $(".lv", a);
    if (ch.tasks.length) {
      if (!mark) a.append((mark = Object.assign(document.createElement("span"), { className: "lv" })));
      mark.textContent = `${doneCount}/${ch.tasks.length}`;
      mark.title = `${doneCount} of ${ch.tasks.length} tasks done`;
    }
  }
  const map = $("#skillmap");
  if (!map) return;
  const bar = (s) => `<span class="bar" role="img" aria-label="level ${s.level} of 5">${[1, 2, 3, 4, 5].map((i) => `<i class="${i <= s.level ? "on" : i > s.max ? "off" : ""}"></i>`).join("")}</span>`;
  const blocks = (n) => "█".repeat(Math.round(n / 10)) + "░".repeat(10 - Math.round(n / 10));
  let group = "";
  const rows = levels.map((s) => {
    const head = s.group !== group ? `<div class="group">${esc((group = s.group))}</div>` : "";
    const link = s.next?.slug ? `<a href="${BASE}${s.next.slug === course.first ? "" : s.next.slug + "/"}${s.next.task ? "#task-" + s.next.task : ""}">${esc(s.next.text)}</a>` : s.level >= s.max && s.max < 5 ? "top level for this topic here: the rest needs your own cluster" : s.level >= 5 ? "mastered" : "";
    return `${head}<div class="row"><span>${esc(s.title)}</span>${bar(s)}<span>${s.level}/5</span><span class="next">${link ? (s.next ? "next: " : "") + link : ""}</span></div>`;
  }).join("");
  const tasksDone = Object.keys(progress.data.tasks).length;
  const tasksAll = Object.values(course.chapters).reduce((n, c) => n + c.tasks.length, 0);
  map.innerHTML = `<div class="skillmap"><div class="head"><span>${esc(course.title)}</span><span>overall ${blocks(percent)} ${percent}%</span></div>${rows}</div>
<p>${tasksDone} of ${tasksAll} tasks done. A hatched box is a level this site cannot check for that topic.</p>`;
}

// ------------------------------------------------------------------ theme
$("#theme").addEventListener("click", () => {
  const dark = matchMedia("(prefers-color-scheme: dark)").matches;
  const now = document.documentElement.dataset.theme || (dark ? "dark" : "light");
  const next = now === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  set("kb.theme", next);
  redrawDiagrams();
});

// ------------------------------------------------------------------ diagrams
let mermaidLoading = null;
let diagramCount = 0;
function themeVariables() {
  const css = getComputedStyle(document.documentElement);
  const v = (name) => {
    // light-dark() values resolve only on a real element
    const probe = document.createElement("i");
    probe.style.color = `var(${name})`;
    document.body.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  };
  // Boxes in the page colour with a strong blue edge, on soft grey groups.
  return {
    background: "transparent",
    fontFamily: css.getPropertyValue("--sans"),
    fontSize: "15px",
    primaryColor: v("--paper"),
    primaryTextColor: v("--ink"),
    primaryBorderColor: v("--b"),
    lineColor: v("--muted"),
    secondaryColor: v("--sunk"),
    tertiaryColor: v("--sunk"),
    textColor: v("--ink"),
    mainBkg: v("--paper"),
    nodeBorder: v("--b"),
    clusterBkg: v("--sunk"),
    clusterBorder: v("--sunk"),
    edgeLabelBackground: v("--paper"),
    actorBkg: v("--paper"),
    actorBorder: v("--b"),
    actorTextColor: v("--ink"),
    signalColor: v("--ink"),
    signalTextColor: v("--ink"),
    labelBoxBkgColor: v("--sunk"),
    labelBoxBorderColor: v("--line"),
    labelTextColor: v("--ink"),
    loopTextColor: v("--ink"),
    noteBkgColor: v("--warn-soft"),
    noteBorderColor: v("--a"),
    noteTextColor: v("--ink"),
    activationBkgColor: v("--sunk"),
    activationBorderColor: v("--muted"),
    titleColor: v("--ink"),
  };
}
function loadMermaid() {
  mermaidLoading ||= new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = `${BASE}assets/vendor/mermaid.min.js?v=${VERSION}`;
    s.onload = () => resolve(window.mermaid);
    s.onerror = () => reject(new Error("The diagram library did not load"));
    document.head.append(s);
  });
  return mermaidLoading;
}
async function drawDiagrams(scope = document) {
  const blocks = $$("pre.mermaid, .mermaid-out[data-stale]", scope);
  if (!blocks.length) return;
  let mermaid;
  try {
    mermaid = await loadMermaid();
  } catch {
    return; // the source text of the diagram stays readable
  }
  // Labels are measured when a diagram is drawn, so the typeface must be there first.
  await Promise.race([document.fonts.load("600 15px Figtree"), new Promise((r) => setTimeout(r, 1500))]).catch(() => {});
  mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: "base", themeVariables: themeVariables(), flowchart: { useMaxWidth: true, htmlLabels: true, curve: "basis" }, sequence: { useMaxWidth: true, mirrorActors: false } });
  for (const block of blocks) {
    const code = block.dataset.code || block.textContent;
    try {
      const { svg } = await mermaid.render(`diagram-${++diagramCount}`, code);
      const out = document.createElement("div");
      out.className = "mermaid-out";
      out.dataset.code = code;
      out.innerHTML = svg;
      // On a narrow screen a wide diagram scrolls sideways instead of shrinking until it cannot be read.
      const drawn = out.querySelector("svg");
      const natural = drawn?.viewBox?.baseVal?.width;
      if (natural) drawn.style.minWidth = `${Math.round(Math.min(natural * 0.72, 620))}px`;
      block.replaceWith(out);
    } catch {
      block.removeAttribute("data-stale");
    }
  }
}
function redrawDiagrams() {
  for (const out of $$(".mermaid-out")) out.dataset.stale = "1";
  drawDiagrams();
}

// ------------------------------------------------------------------ chapters
function slugNow() {
  return $("#content article")?.dataset.slug || "";
}

let spy = null;
function enhance() {
  const slug = slugNow();
  if (slug && slug !== "404" && !progress.data.seen[slug]) {
    progress.data.seen[slug] = Date.now();
    progress.save();
  }
  for (const section of $$(".task")) markTask(section);
  drawDiagrams($("#content"));
  courseReady.then(drawProgress);
  // keep the open chapter in view in the chapter list (without moving the page itself)
  const nav = $("#nav");
  const here = $('#nav a[aria-current="page"]');
  if (nav && here) {
    const top = here.getBoundingClientRect().top - nav.getBoundingClientRect().top;
    if (top < 0 || top > nav.clientHeight - 120) nav.scrollTop += top - nav.clientHeight / 3;
  }
  // which section is on screen: mark it in the chapter list
  spy?.disconnect();
  const links = new Map($$("#nav .sub a").map((a) => [decodeURIComponent(a.hash.slice(1)), a]));
  if (links.size) {
    spy = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        for (const a of links.values()) a.classList.remove("here");
        links.get(entry.target.id)?.classList.add("here");
      }
    }, { rootMargin: "-80px 0px -70% 0px" });
    for (const h of $$("#content h2[id]")) spy.observe(h);
  }
  if (lab.ready) lab.saveFiles();
}

function markTask(section) {
  const passed = !!progress.data.tasks[section.dataset.task];
  section.classList.toggle("passed", passed);
  const result = $(".result", section);
  if (passed && !result.textContent) {
    result.className = "result ok";
    result.textContent = section.hasAttribute("data-manual") ? "Done." : "Passed.";
  }
}
function passTask(section, on = true) {
  if (on) progress.data.tasks[section.dataset.task] = Date.now();
  else delete progress.data.tasks[section.dataset.task];
  progress.save();
  const result = $(".result", section);
  result.className = on ? "result ok" : "result";
  result.textContent = on ? (section.hasAttribute("data-manual") ? "Done." : "Passed.") : "";
  section.classList.toggle("passed", on);
  courseReady.then(drawProgress);
}

async function navigate(url, push = true) {
  let doc;
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(String(res.status));
    doc = new DOMParser().parseFromString(await res.text(), "text/html");
    if (!doc.querySelector("#content article")) throw new Error("not a chapter");
  } catch {
    location.href = url;
    return;
  }
  if (push) history.pushState({}, "", url);
  $("#content").innerHTML = doc.querySelector("#content").innerHTML;
  const navTop = $("#nav").scrollTop;
  $("#nav").innerHTML = doc.querySelector("#nav").innerHTML;
  $("#nav").scrollTop = navTop;
  document.title = doc.title;
  document.body.classList.remove("nav-open");
  $("#nav-toggle").setAttribute("aria-expanded", "false");
  enhance();
  const target = location.hash && document.getElementById(decodeURIComponent(location.hash.slice(1)));
  if (target) target.scrollIntoView();
  else scrollTo(0, 0);
  $("#content").focus({ preventScroll: true });
}

document.addEventListener("click", (ev) => {
  const a = ev.target.closest("a[href]");
  if (!a || a.target || ev.defaultPrevented || ev.button || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
  const url = new URL(a.href);
  if (url.origin !== location.origin || !url.pathname.startsWith(BASE)) return;
  if (/\/(assets|registry|tabernetes)\//.test(url.pathname) || /\.[a-z0-9]+$/i.test(url.pathname)) return;
  if (url.pathname === location.pathname) return; // a jump inside the page
  ev.preventDefault();
  $("#hits").hidden = true;
  navigate(url.href);
});
addEventListener("popstate", () => {
  if (new URL(location.href).pathname !== lastPath) navigate(location.href, false);
  lastPath = location.pathname;
});
let lastPath = location.pathname;
const pushState = history.pushState.bind(history);
history.pushState = (...args) => {
  pushState(...args);
  lastPath = location.pathname;
};

$("#nav-toggle").addEventListener("click", () => {
  const open = document.body.classList.toggle("nav-open");
  $("#nav-toggle").setAttribute("aria-expanded", String(open));
});

// Buttons inside a chapter.
$("#content").addEventListener("click", async (ev) => {
  const state = ev.target.closest("[data-state]");
  if (state) return stateButton(state.dataset.state);
  const button = ev.target.closest("button[data-act]");
  if (!button) return;
  const act = button.dataset.act;
  const figure = button.closest("figure.code");
  const text = figure ? $("code", figure).textContent : "";
  if (act === "copy") {
    await navigator.clipboard?.writeText(text).catch(() => {});
    const old = button.textContent;
    button.textContent = "Copied";
    setTimeout(() => (button.textContent = old), 1200);
  } else if (act === "run" || act === "apply") {
    button.classList.add("busy");
    try {
      await lab.run(act === "apply" ? `kubectl apply -f ${figure.dataset.file}` : text);
    } finally {
      button.classList.remove("busy");
    }
  } else if (act === "check") {
    const section = button.closest(".task");
    if (section.hasAttribute("data-manual")) return passTask(section, !progress.data.tasks[section.dataset.task]);
    const result = $(".result", section);
    result.className = "result wait";
    result.textContent = lab.ready ? "Checking the cluster…" : "Starting the cluster…";
    try {
      const r = await lab.check(section.dataset.test);
      if (r.exitCode === 0) passTask(section);
      else {
        result.className = "result no";
        const said = r.output.trim().split("\n").pop().slice(0, 160);
        result.textContent = `Not yet. The cluster is not in the state the task asks for.${said ? ` (${said})` : ""}`;
      }
    } catch (err) {
      result.className = "result no";
      result.textContent = `Could not check: ${err.message}`;
    }
  } else if (act === "setup") {
    const section = button.closest(".setup");
    const result = $(".result", section);
    result.className = "result wait";
    result.textContent = "Preparing the cluster…";
    button.disabled = true;
    try {
      await lab.setup({ reset: section.hasAttribute("data-reset"), nodes: Number(section.dataset.nodes || 2), script: section.dataset.run || "" });
      result.className = "result ok";
      result.textContent = "Ready.";
    } catch (err) {
      result.className = "result no";
      result.textContent = `That did not work: ${err.message}`;
    } finally {
      button.disabled = false;
    }
  }
});

function stateButton(what) {
  const box = $("#statebox");
  if (what === "save") {
    box.value = `kubernetes-bootcamp state v1\n${btoa(unescape(encodeURIComponent(JSON.stringify(progress.data))))}`;
    box.select();
    navigator.clipboard?.writeText(box.value).catch(() => {});
  } else if (what === "load") {
    try {
      const next = JSON.parse(decodeURIComponent(escape(atob(box.value.trim().split("\n").pop().trim()))));
      if (typeof next.tasks !== "object") throw new Error("no tasks");
      progress.replace(next);
      box.value = "";
      box.placeholder = "Resumed. Your skill map above shows the restored progress.";
    } catch {
      box.value = "";
      box.placeholder = "That is not a state block. Paste the whole block that Save state produced.";
    }
  } else if (what === "clear" && Object.keys(progress.data.tasks).length + Object.keys(progress.data.seen).length) {
    progress.replace({});
  }
  for (const section of $$(".task")) {
    $(".result", section).textContent = "";
    markTask(section);
  }
  drawProgress();
}

// ------------------------------------------------------------------ search
let searchIndex = null;
const q = $("#q");
const hits = $("#hits");
async function search() {
  searchIndex ||= await fetch(`${BASE}assets/search.json?v=${VERSION}`).then((r) => r.json()).catch(() => []);
  const words = q.value.toLowerCase().split(/\s+/).filter((w) => w.length > 1);
  if (!words.length) {
    hits.hidden = true;
    return;
  }
  const found = [];
  for (const entry of searchIndex) {
    const title = entry.t.toLowerCase();
    const head = (entry.h || "").toLowerCase();
    const text = entry.x.toLowerCase();
    let score = 0;
    for (const w of words) {
      const s = (title.includes(w) ? 8 : 0) + (head.includes(w) ? 5 : 0) + (text.includes(w) ? 1 + Math.min(3, text.split(w).length - 2) : 0);
      if (!s) {
        score = 0;
        break;
      }
      score += s;
    }
    if (score) found.push({ entry, score });
  }
  found.sort((a, b) => b.score - a.score);
  hits.hidden = false;
  hits.innerHTML = found.length ? found.slice(0, 9).map(({ entry }) => {
    const at = Math.max(0, entry.x.toLowerCase().indexOf(words[0]) - 50);
    return `<a href="${BASE}${entry.s === course?.first ? "" : entry.s + "/"}${entry.a ? "#" + entry.a : ""}"><b>${esc(entry.t)}${entry.h ? " · " + esc(entry.h) : ""}</b><span>${at ? "…" : ""}${esc(entry.x.slice(at, at + 150))}…</span></a>`;
  }).join("") : `<p>Nothing found for “${esc(q.value)}”.</p>`;
}
q.addEventListener("input", search);
q.addEventListener("focus", search);
q.addEventListener("keydown", (ev) => {
  const links = $$("a", hits);
  const on = links.findIndex((a) => a.classList.contains("on"));
  if (ev.key === "Escape") {
    hits.hidden = true;
    q.blur();
  } else if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
    ev.preventDefault();
    links[on]?.classList.remove("on");
    links[(on + (ev.key === "ArrowDown" ? 1 : -1) + links.length) % links.length]?.classList.add("on");
  } else if (ev.key === "Enter") (links[on] || links[0])?.click();
});
document.addEventListener("click", (ev) => {
  if (!ev.target.closest(".search")) hits.hidden = true;
});
addEventListener("keydown", (ev) => {
  if (ev.key === "/" && !/^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName) && !document.activeElement.closest("#term")) {
    ev.preventDefault();
    q.focus();
  }
});

// ------------------------------------------------------------------ the cluster panel
const lab = (() => {
  const panel = $("#lab");
  const body = $(".lab-body");
  const stateEl = $("#lab-state");
  let cluster = null;
  let helper = null; // the hidden second session: reads state, runs checks, is the second node
  let nodeFrames = [];
  let viz = null;
  let starting = null;
  let ready = false;
  let feeds = 0;
  let hooked = null;
  let typing = false; // true while a Run button types: the line is already noted
  let queue = Promise.resolve();
  const saved = new Map();
  const frames = Object.assign(document.createElement("div"), { hidden: false });
  frames.style.cssText = "position:absolute;left:-9999px;top:0;width:820px;height:320px;overflow:hidden";
  frames.setAttribute("aria-hidden", "true");
  document.body.append(frames);

  const setState = (text, cls = "") => {
    stateEl.textContent = text;
    stateEl.className = `state ${cls}`;
  };
  const view = (name) => {
    body.dataset.view = name;
    for (const tab of $$(".tabs button")) tab.setAttribute("aria-selected", String(tab.dataset.view === name));
    set("kb.lab.view", name);
    if (name !== "term") $("#tab-viz .dot")?.remove();
    viz?.setVisible(name !== "term" && !panel.hidden);
    dispatchEvent(new Event("resize"));
    if (name !== "viz") cluster?.terminal?.focus();
  };
  const open = (on = true) => {
    panel.hidden = !on;
    document.body.classList.toggle("lab-open", on);
    $("#lab-toggle").textContent = on ? "Hide the cluster" : ready ? "Show the cluster" : "Open the cluster";
    $("#lab-toggle").setAttribute("aria-expanded", String(on));
    set("kb.lab.open", on ? "1" : "");
    viz?.setVisible(on && body.dataset.view !== "term");
    dispatchEvent(new Event("resize"));
  };

  function addFrame(role) {
    return new Promise((resolve, reject) => {
      const frame = document.createElement("iframe");
      frame.title = "Cluster helper session";
      frame.tabIndex = -1;
      frame.style.cssText = "width:800px;height:300px;border:0";
      const done = (ev) => {
        if (ev.source !== frame.contentWindow || !ev.data?.lab) return;
        removeEventListener("message", done);
        if (ev.data.state === "ready") resolve(frame);
        else reject(new Error(ev.data.message || "a helper session did not start"));
      };
      addEventListener("message", done);
      frame.src = `${BASE}assets/probe.html?role=${role}&v=${VERSION}`;
      frames.append(frame);
    });
  }
  // Commands that never show in the terminal: the Visualize tab and the checks.
  // A session that was replaced meanwhile (Reset) never answers: give up then.
  const hidden = (command, seconds = 180) => Promise.race([
    helper.contentWindow.cluster.exec(command),
    new Promise((_, no) => setTimeout(() => no(new Error("the cluster did not answer. Press Stop or Reset, then try again.")), seconds * 1000)),
  ]);
  async function waitNodes(n) {
    for (let i = 0; i < 60; i++) {
      const r = await hidden("kubectl get nodes --no-headers 2>/dev/null | grep -c ' Ready'");
      if (Number(r.output.trim()) >= n) return;
      await sleep(500);
    }
    throw new Error(`only some of the ${n} nodes became Ready`);
  }

  // The line the cursor is on, with the lines it wraps over.
  function cursorLine() {
    const b = cluster.terminal.buffer.active;
    let y = b.baseY + b.cursorY;
    let text = b.getLine(y)?.translateToString(true) || "";
    while (b.getLine(y)?.isWrapped && y > 0) text = (b.getLine(--y)?.translateToString(false) || "") + text;
    return text;
  }
  const PROMPT = /^bootcamp:[^$#]*[$#] ?(.*)$/;
  function note(command) {
    command = command.trim();
    if (command) viz?.command(command);
  }
  function hook() {
    const t = cluster.terminal;
    if (!t || hooked === t) return;
    hooked = t;
    t.onLineFeed(() => feeds++);
    // A command typed by hand: when Enter arrives, the line at the prompt is the command.
    t.onData((data) => {
      const enter = data.indexOf("\r");
      if (enter < 0 || typing) return;
      const m = PROMPT.exec(cursorLine());
      if (m) note(m[1] + data.slice(0, enter).replace(/[\x00-\x1f\x7f]/g, ""));
    });
  }
  async function waitPrompt(before) {
    const started = Date.now();
    while (feeds === before && Date.now() - started < 1500) await sleep(40);
    for (let calm = 0; calm < 2; ) {
      await sleep(70);
      const m = PROMPT.exec(cursorLine());
      calm = m && !m[1] ? calm + 1 : 0;
    }
  }
  async function typeLine(line) {
    const before = feeds;
    if (!readsOnly(line)) await viz?.flush();
    note(line);
    typing = true;
    try {
      await cluster.type(line);
      await waitPrompt(before);
    } finally {
      typing = false;
    }
  }

  async function saveFiles(force = false) {
    if (!ready) return;
    for (const figure of $$("#content figure.code[data-file]")) {
      const name = figure.dataset.file;
      const text = $("code", figure).textContent;
      if (force || saved.get(name) !== text) {
        const r = await cluster.exec(writeFile(name, text));
        if (r.exitCode !== 0) continue;
        saved.set(name, text);
      }
      $(".saved", figure).hidden = false;
    }
  }

  function start() {
    starting ||= (async () => {
      open(true);
      if (typeof WebAssembly.Suspending !== "function") {
        const warn = $("#lab-warn");
        warn.hidden = false;
        warn.textContent = "This browser cannot run pods (it lacks a WebAssembly feature). kubectl works, but pods stay pending. Use Chrome 137, Firefox 153 or Safari 27, or newer.";
      }
      setState("Starting…");
      $("#lab-start").hidden = true;
      $("#term").hidden = false;
      const { createCluster } = await import(`${BASE}tabernetes/index.js`);
      cluster = createCluster($("#term"), { assets: `${BASE}tabernetes/assets/`, registry: `${location.origin}${BASE}registry`, status: $("#term-status"), hostname: "bootcamp" });
      await cluster.ready;
      hook();
      helper = await addFrame("helper");
      await waitNodes(2);
      viz = createViz($("#viz"), {
        exec: hidden,
        type: (command) => run(command),
        onChange() {
          if (body.dataset.view === "term" && !$("#tab-viz .dot")) $("#tab-viz").insertAdjacentHTML("beforeend", '<span class="dot" title="Something changed"></span>');
        },
      });
      viz.start();
      viz.setVisible(body.dataset.view !== "term");
      ready = true;
      for (const id of ["lab-stop", "lab-reset"]) $(`#${id}`).disabled = false;
      setState("Running · 2 nodes", "ready");
      set("kb.lab", "on");
      dispatchEvent(new Event("resize"));
      await saveFiles();
    })().catch((err) => {
      starting = null;
      setState(`Did not start: ${err.message}`, "bad");
      $("#lab-start").hidden = false;
      $("#term").hidden = true;
      throw err;
    });
    return starting;
  }

  // Runs the statements of a block in the visible terminal, one after the other.
  function run(text) {
    queue = queue.catch(() => {}).then(async () => {
      await start();
      if (panel.hidden) open(true);
      await saveFiles();
      for (const statement of statements(text)) {
        const line = oneLine(statement);
        if (line !== null) await typeLine(line);
        else {
          note(statement.split("\n")[0]);
          const r = await cluster.exec(statement);
          cluster.terminal.write(`${r.output.replace(/\r?\n/g, "\r\n")}`);
        }
      }
    });
    return queue;
  }

  async function check(test) {
    await start();
    return hidden(test);
  }

  async function reset(label) {
    setState("Resetting…");
    ready = false;
    viz.stop();
    for (const frame of [helper, ...nodeFrames]) frame.remove();
    nodeFrames = [];
    await cluster.reset();
    hook();
    helper = await addFrame("helper");
    await waitNodes(2);
    saved.clear();
    for (const mark of $$("#content .saved")) mark.hidden = true;
    ready = true;
    viz.reset(label);
    viz.start();
    setState("Running · 2 nodes", "ready");
  }

  async function setNodes(n) {
    while (nodeFrames.length > n - 2) nodeFrames.pop().remove();
    while (nodeFrames.length < n - 2) nodeFrames.push(await addFrame("node"));
    await waitNodes(n);
    setState(`Running · ${n} nodes`, "ready");
  }

  function setup({ reset: wipe, nodes, script }) {
    queue = queue.catch(() => {}).then(async () => {
      await start();
      if (wipe) await reset();
      await setNodes(nodes);
      for (const statement of statements(script)) {
        const r = await hidden(statement);
        if (r.exitCode !== 0) throw new Error(r.output.trim().split("\n").pop() || "a preparation step failed");
      }
      await saveFiles(true);
      // What the preparation did is not listed: in a drill it would give the fault away.
      if (script) viz.reset("The cluster was prepared for this exercise. Look around before you change anything.");
    });
    return queue;
  }

  // ---- the panel's own buttons
  $("#lab-toggle").addEventListener("click", () => open(panel.hidden));
  $("#lab-close").addEventListener("click", () => open(false));
  $("#lab-go").addEventListener("click", () => start().catch(() => {}));
  $("#lab-stop").addEventListener("click", () => {
    cluster?.terminal?.input("\x03", true);
    cluster?.terminal?.focus();
  });
  $("#lab-reset").addEventListener("click", async () => {
    if (!ready) return;
    $("#lab-reset").disabled = true;
    queue = queue.catch(() => {}).then(() => reset()).catch((err) => setState(`Reset failed: ${err.message}`, "bad"));
    await queue;
    $("#lab-reset").disabled = false;
  });
  $("#lab-size").addEventListener("click", () => {
    const wide = document.body.classList.toggle("lab-wide");
    document.documentElement.style.removeProperty("--lab");
    $("#lab-size").textContent = wide ? "Narrower" : "Wider";
    dispatchEvent(new Event("resize"));
  });
  $(".tabs").addEventListener("click", (ev) => {
    const tab = ev.target.closest("button[data-view]");
    if (tab) view(tab.dataset.view);
  });
  // drag the left edge to resize
  $("#lab-grip").addEventListener("pointerdown", (down) => {
    down.preventDefault();
    const move = (ev) => {
      const width = Math.min(innerWidth * 0.75, Math.max(360, innerWidth - ev.clientX));
      document.documentElement.style.setProperty("--lab", `${width}px`);
    };
    const up = () => {
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", up);
      dispatchEvent(new Event("resize"));
    };
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
  });

  view(get("kb.lab.view") || (innerHeight >= 820 ? "both" : "term"));
  if (get("kb.lab.open")) {
    open(true);
    if (get("kb.lab") === "on") start().catch(() => {});
  }

  return {
    get ready() {
      return ready;
    },
    start,
    run,
    check,
    setup,
    saveFiles,
    open,
    view,
    // for the site's own tests
    hidden: (command) => hidden(command),
    idle: () => queue.catch(() => {}),
    screen() {
      if (!cluster?.terminal) return "";
      const b = cluster.terminal.buffer.active;
      const lines = [];
      for (let y = 0; y < b.length; y++) lines.push(b.getLine(y).translateToString(true));
      return lines.join("\n").trimEnd();
    },
  };
})();
window.lab = lab;

enhance();
