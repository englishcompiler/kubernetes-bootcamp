#!/usr/bin/env node
// Builds the site: content/*.md -> dist/<chapter>/index.html, plus the page
// scripts, the in-browser cluster (Tabernetes) and the static image registry.
//
//   node scripts/build.mjs                  build ./dist (base path from package.json "base")
//   node scripts/build.mjs --strict         also fail when a chapter of course.json is missing
//   node scripts/build.mjs --lint [slug..]  only check the content, write nothing
//   node scripts/build.mjs --out DIR --link build elsewhere; link the large folders instead of copying
//
// Every page is complete HTML, so it can be read without JavaScript. With
// JavaScript the page shell stays and only the chapter is swapped, which keeps
// the cluster running while the reader moves on.

import { cp, mkdir, readFile, readdir, rm, writeFile, stat, symlink } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import MarkdownIt from "markdown-it";

export const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const exists = (p) => stat(p).then(() => true, () => false);
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const slugify = (s) => s.toLowerCase().replace(/<[^>]+>/g, "").replace(/&[a-z]+;/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

// ---------------------------------------------------------------- highlight
// A small highlighter for the languages the course is written in.
function highlight(code, lang) {
  const lines = code.replace(/\n$/, "").split("\n");
  if (lang === "yaml" || lang === "yml") {
    return lines.map((line) => {
      const hash = line.search(/(^|\s)#/);
      const body = hash >= 0 ? line.slice(0, hash) : line;
      const comment = hash >= 0 ? line.slice(hash) : "";
      const m = /^(\s*(?:- )*)([A-Za-z0-9_.\/-]+)(:)(\s.*|$)/.exec(body);
      const out = m ? `${esc(m[1])}<span class="k">${esc(m[2])}</span>${m[3]}${esc(m[4])}` : esc(body);
      return out + (comment ? `<span class="c">${esc(comment)}</span>` : "");
    }).join("\n");
  }
  if (["sh", "bash", "shell", "console"].includes(lang)) {
    return lines.map((line) => {
      if (/^\s*#/.test(line)) return `<span class="c">${esc(line)}</span>`;
      return esc(line)
        .replace(/(^|[;|&]\s*|\$\(\s*)(kubectl|helm|docker|kind|curl|wget|git|terraform|aws|eksctl|argocd|flux|kustomize|sops|age|cosign|trivy|k6|psql|redis-cli|valkey-cli|make|go|npm)(?=\s|$)/g, '$1<span class="k">$2</span>')
        .replace(/(\s)(--?[A-Za-z][A-Za-z0-9-]*)/g, '$1<span class="f">$2</span>');
    }).join("\n");
  }
  if (["dockerfile", "hcl", "go", "json", "toml", "ini", "promql", "sql", "groovy", "js"].includes(lang)) {
    return lines.map((line) => (/^\s*(#|\/\/|--)/.test(line) ? `<span class="c">${esc(line)}</span>` : esc(line).replace(/^(\s*)([A-Z]{2,}|resource|variable|module|output|provider|func|package|import|type|stage|pipeline|steps)(?=\s)/, '$1<span class="k">$2</span>'))).join("\n");
  }
  return esc(code.replace(/\n$/, ""));
}

// ---------------------------------------------------------------- lab lint
// The cluster in the browser has a small shell and a few limits. These checks
// catch a command that cannot work there before anyone has to run it.
const TOOLS = new Set(("kubectl k wget grep head tail cut sort uniq wc tr base64 cat ls mkdir rm tee xargs seq sleep echo printf test [ true false cd export unset set pwd touch free uname env jobs kill wait read exit : vi vim").split(" "));
const KEYWORDS = new Set(["do", "then", "else", "elif", "if", "while", "until", "!", "{", "}"]);

// The command texts in a piece of shell: the text itself with quoted strings
// replaced by Q and command substitutions by S, plus the inside of every
// $(...), so that each can be checked for the commands it calls.
function shellParts(text) {
  const out = [];
  function scan(i, inner) {
    let cur = "";
    let quote = "";
    for (; i < text.length; i++) {
      const ch = text[i];
      if (quote === "'") {
        if (ch === "'") quote = "";
        continue;
      }
      if (ch === "\\") {
        i++;
        continue;
      }
      if (ch === "$" && text[i + 1] === "(" && text[i + 2] === "(") {
        const j = text.indexOf("))", i);
        cur += "S";
        i = j < 0 ? text.length : j + 1;
        continue;
      }
      if (ch === "$" && text[i + 1] === "(") {
        const [sub, j] = scan(i + 2, true);
        out.push(sub);
        cur += "S";
        i = j;
        continue;
      }
      if (quote === '"') {
        if (ch === '"') quote = "";
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        cur += "Q";
        continue;
      }
      if (inner && ch === ")") return [cur, i];
      cur += ch;
    }
    return [cur, i];
  }
  out.push(scan(0, false)[0]);
  return out;
}

function lintShell(text, { interactive = false, fails = false, heredoc = false, images }) {
  const found = [];
  if (!heredoc && /<<-?\s*['"]?[A-Za-z_]/.test(text)) found.push("no here-documents (<<EOF) in commands: put the text in a file block (```yaml file=name.yaml) and use the file");
  for (const line of text.split("\n")) {
    if (/^\s*#/.test(line) || !line.trim()) continue;
    const parts = shellParts(line);
    const bare = parts.join(" ; ");
    for (const part of parts.flatMap((t) => t.split(/[|;&()]+|`/))) {
      const words = part.trim().split(/\s+/).filter(Boolean);
      while (words.length && (KEYWORDS.has(words[0]) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0]))) words.shift();
      if (!words.length || ["for", "case", "esac", "done", "fi", "in"].includes(words[0]) || /^[SQ$\d-]/.test(words[0])) continue;
      if (!TOOLS.has(words[0])) found.push(`"${words[0]}" does not exist in the browser terminal (it has: kubectl, wget, grep, head, tail, cut, sort, uniq, wc, tr, base64, cat, ls, mkdir, rm, tee, xargs, seq, sleep, echo, printf, test)`);
    }
    if (/\bgrep\s+(?:-[ivcnoqwFE]+\s+)*-[a-zA-Z]*[^ivcnoqwFE\s-][a-zA-Z]*(?=\s)/.test(bare)) found.push("this grep only knows -i -v -c -n -o -q -w -F -E (no -x, -A, -B, -C, -r, -l, -e)");
    if (/\bcut\s+-c/.test(bare)) found.push("this cut only knows -d and -f");
    if (/\b(head|tail)\s+-c/.test(bare) || /\btail\s+-f/.test(bare)) found.push("this head/tail only knows -n");
    if (/\bkubectl\s+auth\s+can-i\b/.test(bare) && !/--list/.test(bare)) found.push('"kubectl auth can-i <verb>" never returns in the browser cluster when the answer is no: use "kubectl auth can-i --list --as=..." or try the action with --as');
    if (/--previous\b|\s-p\s/.test(bare) && /\bkubectl\s+logs\b/.test(bare)) found.push("kubectl logs --previous does not work in the browser cluster");
    if (/\bkubectl\s+(diff|debug|cp|attach)\b/.test(bare)) found.push(`kubectl ${/\bkubectl\s+(\w+)/.exec(bare)[1]} does not work in the browser cluster: show it in a "sh local" block`);
    if (/\bkubectl\s+top\b/.test(bare) && !fails) found.push('kubectl top needs metrics-server, which the browser cluster does not have: mark the block "fails" to show the error, or use a "sh local" block');
    if (!interactive) {
      if (/\bkubectl\s+(get|events)\b[^|;&]*\s(-w|--watch)\b/.test(bare) || /\bkubectl\s+logs\b[^|;&]*\s(-f|--follow)\b/.test(bare) || /\bkubectl\s+edit\b/.test(bare) || /\s-(it|ti)\b|\s-i\s+-t\b|\s--tty\b/.test(bare) || /^\s*(vi|vim)\b/.test(bare)) found.push('this command waits for the keyboard or never ends: add "interactive" to the block (```sh run interactive)');
      if (/\bkubectl\s+(port-forward|proxy)\b/.test(bare) && !/&\s*$/.test(line)) found.push("kubectl port-forward and kubectl proxy must run in the background: end the line with &");
    }
    for (const m of bare.matchAll(/--image[= ]([^\s"']+)/g)) if (!images.ok(m[1])) found.push(`the image "${m[1]}" is not in the site's registry (images.json): ${images.list}`);
  }
  return [...new Set(found)];
}

// ---------------------------------------------------------------- fences
function parseInfo(info) {
  const [lang = "", ...rest] = info.trim().split(/\s+/);
  const opts = {};
  for (const word of rest) {
    const eq = word.indexOf("=");
    if (eq > 0) opts[word.slice(0, eq)] = word.slice(eq + 1);
    else opts[word] = true;
  }
  return { lang, opts };
}

// "key: value" lines; "key: |" starts a block that runs until the next key.
function parseFields(text) {
  const out = {};
  let key = null;
  let block = false;
  for (const line of text.split("\n")) {
    const m = /^([a-z]+):\s?(.*)$/.exec(line);
    if (m) {
      key = m[1];
      block = m[2].trim() === "|";
      out[key] = block ? "" : m[2];
    } else if (key && block) {
      out[key] += (out[key] ? "\n" : "") + line.replace(/^ {2}/, "");
    } else if (key && line.trim()) {
      out[key] += " " + line.trim();
    }
  }
  for (const k of Object.keys(out)) out[k] = out[k].replace(/\s+$/, "");
  return out;
}

function codeFigure({ cls, label, buttons, html, attrs = "" }) {
  return `<figure class="code ${cls}"${attrs}><figcaption><span class="where">${label}</span><span class="acts">${buttons}</span></figcaption><pre tabindex="0"><code>${html}</code></pre></figure>\n`;
}
const COPY = '<button type="button" data-act="copy">Copy</button>';
const RUN = '<button type="button" data-act="run">Run</button>';

function makeRenderer(ctx) {
  const md = new MarkdownIt({ html: true, linkify: false, typographer: false });
  const problem = (msg) => ctx.problems.push({ file: ctx.file, msg });

  md.renderer.rules.fence = (tokens, idx) => {
    const token = tokens[idx];
    const { lang, opts } = parseInfo(token.info);
    const text = token.content;

    if (lang === "mermaid") {
      ctx.diagrams++;
      return `<figure class="diagram"><pre class="mermaid">${esc(text.trim())}</pre>${opts.title ? `<figcaption>${esc(String(opts.title).replace(/_/g, " "))}</figcaption>` : ""}</figure>\n`;
    }
    if (lang === "task") {
      const f = parseFields(text);
      const id = opts.id || "";
      const kind = ["review", "drill"].includes(f.kind) ? f.kind : "normal";
      const manual = f.manual === "true";
      if (!id || !f.title) problem("a task needs id=... and title:");
      if (!manual && !f.test) problem(`task "${id}" needs test: (or manual: true)`);
      if (ctx.taskIds.has(id)) problem(`task id "${id}" is used twice in the course`);
      ctx.taskIds.add(id);
      const skill = f.skill || ctx.skills[0] || "";
      if (!ctx.skillIds.has(skill)) problem(`task "${id}": unknown skill "${skill}"`);
      ctx.tasks.push({ id, title: f.title, skill, kind, manual });
      if (!manual) {
        ctx.steps.push({ type: "task", id, test: f.test, solution: f.solution || "" });
        if (!f.solution) problem(`task "${id}" needs solution: so that the checker can prove the task can be done`);
        for (const msg of lintShell(f.test || "", { images: ctx.images })) problem(`task "${id}" test: ${msg}`);
        for (const msg of lintShell(f.solution || "", { images: ctx.images })) problem(`task "${id}" solution: ${msg}`);
      }
      const label = manual ? "Self-check" : kind === "review" ? "Review task" : kind === "drill" ? "Drill" : "Task";
      const how = manual ? "you decide when it is done" : "checked against your cluster";
      return `<section class="task" data-task="${esc(id)}" data-kind="${kind}"${manual ? " data-manual" : ` data-test="${esc(f.test)}"`}>
<p class="task-kind"><span>${label}</span> ${how}</p>
<h3 id="task-${esc(id)}">${md.renderInline(f.title)}</h3>
${f.text ? md.render(f.text) : ""}
<p class="acts"><button type="button" data-act="check">${manual ? "I have done this" : "Check my cluster"}</button><span class="result" role="status"></span></p>
${f.hint ? `<details><summary>Show a hint</summary>${md.render(f.hint)}</details>` : ""}
${f.solution ? `<details><summary>Show the solution</summary>${manual ? md.render(f.solution) : codeFigure({ cls: "run", label: "Cluster terminal", buttons: RUN + COPY, html: highlight(f.solution, "sh") })}</details>` : ""}
</section>\n`;
    }
    if (lang === "predict") {
      const [question, ...answer] = text.split(/\n---\n/);
      if (!answer.length) problem('a predict block needs a line "---" between the question and the answer');
      return `<details class="predict"><summary><span>Predict first</span> ${md.renderInline(question.trim())}</summary>${md.render(answer.join("\n---\n"))}</details>\n`;
    }
    if (lang === "setup") {
      const f = parseFields(text);
      const nodes = Number(f.nodes || 2);
      if (!(nodes >= 2 && nodes <= 4)) problem("setup: nodes must be 2 (the usual), 3 or 4");
      ctx.steps.push({ type: "setup", reset: f.reset === "true", nodes, run: f.run || "" });
      // A setup runs hidden, as one script, so it may use here-documents.
      for (const msg of lintShell((f.run || "").replace(/<<-?\s*['"]?([A-Za-z_]+)['"]?[^\n]*\n[\s\S]*?\n\1(\n|$)/g, "\n"), { heredoc: true, images: ctx.images })) problem(`setup: ${msg}`);
      return `<section class="setup" data-nodes="${nodes}" data-run="${esc(f.run || "")}"${f.reset === "true" ? " data-reset" : ""}>
<p><strong>${esc(f.title || "Prepare the cluster for this chapter")}</strong>${f.text ? "<br>" + md.renderInline(f.text) : ""}</p>
<p class="acts"><button type="button" data-act="setup">${esc(f.button || "Prepare the cluster")}</button><span class="result" role="status"></span></p>
</section>\n`;
    }
    if (lang === "output") {
      return codeFigure({ cls: "output", label: opts.title ? esc(String(opts.title).replace(/_/g, " ")) : "Example output", buttons: "", html: esc(text.replace(/\n$/, "")) });
    }
    if (opts.file) {
      if (!/^[A-Za-z0-9._\/-]+$/.test(opts.file) || opts.file.startsWith("/")) problem(`file name "${opts.file}" must be relative and plain`);
      if (opts.local) {
        return codeFigure({ cls: "local", label: `Your machine · <span class="fname">${esc(opts.file)}</span>`, buttons: COPY, html: highlight(text, lang) });
      }
      ctx.steps.push({ type: "file", name: opts.file, text, apply: !!opts.apply });
      for (const m of text.matchAll(/^\s*(?:- )?image:\s*["']?([^\s"'#]+)/gm)) if (!ctx.images.ok(m[1])) problem(`${opts.file}: the image "${m[1]}" is not in the site's registry (images.json): ${ctx.images.list}`);
      return codeFigure({
        cls: "file",
        label: `<span class="fname">${esc(opts.file)}</span><span class="saved" hidden> saved in the terminal</span>`,
        buttons: `${opts.apply ? '<button type="button" data-act="apply">Apply</button>' : ""}${COPY}`,
        html: highlight(text, lang),
        attrs: ` data-file="${esc(opts.file)}"`,
      });
    }
    if (opts.run) {
      ctx.steps.push({ type: "run", text: text.replace(/\n$/, ""), fails: !!opts.fails, skip: !!opts.interactive });
      for (const msg of lintShell(text, { interactive: !!opts.interactive, fails: !!opts.fails, images: ctx.images })) problem(`in a run block: ${msg}`);
      return codeFigure({ cls: "run", label: opts.interactive ? "Cluster terminal · interactive" : "Cluster terminal", buttons: RUN + COPY, html: highlight(text, lang) });
    }
    const label = opts.local ? "Your machine" : lang ? esc(lang) : "Text";
    return codeFigure({ cls: opts.local ? "local" : "plain", label, buttons: COPY, html: highlight(text, lang) });
  };

  // > [!NOTE] ... becomes an aside with a label.
  const kinds = { NOTE: "Note", TIP: "Tip", WARNING: "Warning", TRAP: "Common mistake", LOCAL: "On your machine", WHY: "Why it is built this way", LAB: "In the browser cluster" };
  md.core.ruler.after("block", "callouts", (state) => {
    const t = state.tokens;
    for (let i = 0; i < t.length; i++) {
      if (t[i].type !== "blockquote_open") continue;
      const inline = t[i + 2];
      const m = inline && inline.type === "inline" && /^\[!([A-Z]+)\]\s*/.exec(inline.content);
      if (!m) continue;
      if (!kinds[m[1]]) {
        problem(`unknown callout [!${m[1]}]`);
        continue;
      }
      inline.content = inline.content.slice(m[0].length);
      t[i].tag = "aside";
      t[i].attrSet("class", `callout ${m[1].toLowerCase()}`);
      t[i].attrSet("data-label", kinds[m[1]]);
      let depth = 0;
      for (let j = i; j < t.length; j++) {
        if (t[j].type === "blockquote_open") depth++;
        if (t[j].type === "blockquote_close" && --depth === 0) {
          t[j].tag = "aside";
          break;
        }
      }
    }
  });

  // [[slug]], [[slug|text]], [[slug#anchor|text]]
  md.inline.ruler.before("link", "wikilink", (state, silent) => {
    const m = /^\[\[([^\]|#]+)(#[^\]|]+)?(?:\|([^\]]+))?\]\]/.exec(state.src.slice(state.pos));
    if (!m) return false;
    if (!silent) {
      const known = ctx.titles.get(m[1]);
      if (!known) problem(`[[${m[1]}]] names no chapter of content/course.json`);
      const label = m[3] || known || m[1];
      if (ctx.present.has(m[1])) {
        const open = state.push("link_open", "a", 1);
        open.attrSet("href", `${ctx.base}${m[1] === ctx.first ? "" : m[1] + "/"}${m[2] || ""}`);
        state.push("text", "", 0).content = label;
        state.push("link_close", "a", -1);
      } else {
        if (known) ctx.warnings.push(`${ctx.file}: [[${m[1]}]] is not written yet`);
        state.push("text", "", 0).content = label;
      }
    }
    state.pos += m[0].length;
    return true;
  });

  // Headings get ids; h2 headings are the sections of the page.
  md.renderer.rules.heading_open = (tokens, idx) => {
    const tag = tokens[idx].tag;
    const title = md.renderInline(tokens[idx + 1].content);
    if (tag === "h1") problem('use "##" and below; the page title comes from content/course.json');
    if (tag === "h3" && !ctx.sections.length) problem(`"### ${tokens[idx + 1].content}" comes before the first "##" heading`);
    if (tag === "h4" || tag === "h5" || tag === "h6") problem(`"${tokens[idx + 1].content}": use only ## and ### headings`);
    let id = slugify(title) || "section";
    while (ctx.ids.has(id)) id += "-2";
    ctx.ids.add(id);
    tokens[idx].meta = { id };
    if (tag === "h2") ctx.sections.push({ id, title: title.replace(/<[^>]+>/g, "") });
    return `<${tag} id="${id}">`;
  };
  md.renderer.rules.heading_close = (tokens, idx) => {
    const tag = tokens[idx].tag;
    const id = tokens[idx - 2].meta?.id;
    return `${tag === "h2" ? ` <a class="anchor" href="#${id}" aria-label="Link to this section">#</a>` : ""}</${tag}>\n`;
  };
  md.renderer.rules.table_open = () => '<div class="scroll" tabindex="0"><table>';
  md.renderer.rules.table_close = () => "</table></div>\n";
  const defaultLink = md.renderer.rules.link_open || ((tokens, idx, options, env, self) => self.renderToken(tokens, idx, options));
  md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
    const href = tokens[idx].attrGet("href") || "";
    if (/^https?:/.test(href)) tokens[idx].attrSet("rel", "noopener");
    return defaultLink(tokens, idx, options, env, self);
  };
  return md;
}

// ---------------------------------------------------------------- content
function frontMatter(text) {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(text);
  if (!m) return { meta: null, body: text };
  const meta = {};
  for (const line of m[1].split("\n")) {
    const kv = /^([a-z]+):\s*(.*)$/.exec(line);
    if (kv) meta[kv[1]] = kv[2].replace(/^"(.*)"$/, "$1");
  }
  return { meta, body: text.slice(m[0].length) };
}

// Reads and renders the course. Returns everything the build, the lint and
// the checker need; writes nothing.
export async function compile({ base } = {}) {
  const pkg = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
  base = (base || pkg.base || "/").replace(/\/*$/, "/");
  const course = JSON.parse(await readFile(path.join(root, "content", "course.json"), "utf8"));
  const problems = [];
  const warnings = [];
  const order = course.parts.flatMap((p) => p.chapters.map((c) => c.slug));
  const titles = new Map(course.parts.flatMap((p) => p.chapters.map((c) => [c.slug, c.title])));
  const skillIds = new Set(course.skills.map((s) => s.id));
  const chapters = new Map();
  const missing = [];
  for (const part of course.parts) {
    for (const { slug, title } of part.chapters) {
      const file = `content/${slug}.md`;
      if (!(await exists(path.join(root, file)))) {
        missing.push(slug);
        continue;
      }
      const { meta, body } = frontMatter(await readFile(path.join(root, file), "utf8"));
      if (!meta) problems.push({ file, msg: "no front matter (--- summary, time, skills ---)" });
      const m = meta || {};
      for (const key of Object.keys(m)) if (!["summary", "time", "skills"].includes(key)) problems.push({ file, msg: `unknown front matter key "${key}"` });
      if (meta && !m.summary) problems.push({ file, msg: "front matter needs summary:" });
      const skills = (m.skills || "").split(",").map((s) => s.trim()).filter(Boolean);
      for (const s of skills) if (!skillIds.has(s)) problems.push({ file, msg: `unknown skill "${s}"` });
      chapters.set(slug, { slug, title, part: part.title, file, summary: m.summary || "", time: m.time || "", skills, body });
    }
  }
  for (const f of await readdir(path.join(root, "content"))) {
    if (f.endsWith(".md") && !titles.has(f.slice(0, -3))) problems.push({ file: `content/${f}`, msg: "is not listed in content/course.json" });
  }
  const present = new Set(chapters.keys());
  // The images a pod of the browser cluster can pull, and a few names that
  // are missing on purpose (for lessons about a failed pull).
  const spec = JSON.parse(await readFile(path.join(root, "images.json"), "utf8"));
  const names = new Set([...spec.images.flatMap((i) => i.as), ...(spec.builds || []).flatMap((b) => Object.keys(b.as))]);
  for (const n of [...names]) if (n.endsWith(":latest")) names.add(n.slice(0, -7));
  const images = { ok: (name) => names.has(name) || /missing|typo|does-not-exist|:v9\b/.test(name) || name.includes("$"), list: [...names].filter((n) => n.includes(":")).join(", ") };
  const taskIds = new Set();
  const search = [];
  for (const ch of chapters.values()) {
    const ctx = { file: ch.file, base, first: order[0], titles, present, problems, warnings, ids: new Set(), sections: [], tasks: [], steps: [], diagrams: 0, skills: ch.skills, skillIds, taskIds, images };
    ch.html = makeRenderer(ctx).render(ch.body);
    // A chapter link that was not understood stays in the text as "[[".
    if (/\[\[[a-z]/.test(ch.html.replace(/<(pre|code)[\s\S]*?<\/\1>/g, ""))) problems.push({ file: ch.file, msg: 'a [[link]] was not understood. Inside a table write the bar of [[slug|text]] as \\|' });
    Object.assign(ch, { sections: ctx.sections, tasks: ctx.tasks, steps: ctx.steps, diagrams: ctx.diagrams });
    // every chapter ends with its reading list (the start page, the skill map and the page of links itself do not need one)
    if (!["index", "progress", "further-learning"].includes(ch.slug) && !ctx.sections.some((x) => /^go deeper$/i.test(x.title))) problems.push({ file: ch.file, msg: 'has no "## Go deeper" section: the reading list that ends every chapter' });
    ch.lab = ch.steps.length > 0;
    if (ch.tasks.length && !ch.skills.length) problems.push({ file: ch.file, msg: "a chapter with tasks needs skills: in the front matter" });
    // one search entry per section
    for (const part of ch.html.split(/(?=<h2 id=")/)) {
      const id = /^<h2 id="([^"]+)"/.exec(part)?.[1] || "";
      const text = part.replace(/<figure class="(code|diagram)[\s\S]*?<\/figure>/g, " ").replace(/<[^>]+>/g, " ").replace(/&[a-z#0-9]+;/g, " ").replace(/\s+/g, " ").trim();
      search.push({ s: ch.slug, t: ch.title, h: id ? ctx.sections.find((s) => s.id === id)?.title : "", a: id, x: text.slice(0, 1400) });
    }
  }
  return { base, course, order, titles, chapters, missing, problems, warnings, search };
}

// ---------------------------------------------------------------- pages
// The colour of a section's band says what kind of section it is:
// b how it works, g your turn, r what goes wrong, a outside this page, k remember.
export function tone(title) {
  const t = title.toLowerCase();
  if (/^what to remember|^remember\b|^key points|^in short/.test(t)) return "k";
  if (/^go deeper|^further reading|^read next/.test(t)) return "a";
  if (/\btasks?\b|^review\b|^practice\b|^your turn|\bdrills?\b|\bexercises?\b|^final assessment/.test(t)) return "g";
  if (/go(es)? wrong|went wrong|\bbroken\b|what breaks|\bfail(s|ed|ing|ure|ures)?\b|\btraps?\b|pitfalls?|mistakes?|\bdanger|does not work|anti-patterns?/.test(t)) return "r";
  if (/your (own )?machine|\bon kind\b|real cluster/.test(t)) return "a";
  return "b";
}

// Wraps each "##" section of a chapter in a band, so the page can be scanned.
function bands(html, sections, toc = "") {
  const parts = html.split(/(?=<h2 id=")/);
  const total = sections.length;
  let n = 0;
  return parts.map((part) => {
    const id = /^<h2 id="([^"]+)"/.exec(part)?.[1];
    if (!id) return (part.trim() ? `<div class="intro">\n${part}</div>\n` : "") + toc; // the contents come after the opening words
    const title = sections.find((s) => s.id === id)?.title || "";
    const t = tone(title);
    const kind = /^go deeper/i.test(title) ? " deeper" : t === "k" ? " remember" : "";
    return `<section class="band${kind}" data-tone="${t}" data-n="${++n} / ${total}" aria-labelledby="${id}">\n${part}</section>\n`;
  }).join("");
}

export async function build({ base, out = path.join(root, "dist"), strict = false, link = false, quiet = false } = {}) {
  const c = await compile({ base });
  const { course, order, chapters, problems } = c;
  if (strict) for (const slug of c.missing) problems.push({ file: `content/${slug}.md`, msg: "is listed in content/course.json but does not exist" });
  if (problems.length) return { ...c, ok: false };
  const BASE = c.base;
  const href = (slug) => `${BASE}${slug === order[0] ? "" : slug + "/"}`;
  const shown = order.filter((s) => chapters.has(s));

  function nav(current) {
    let n = 0;
    return course.parts.map((part) => {
      const items = part.chapters.filter((ch) => chapters.has(ch.slug)).map(({ slug, title }) => {
        n++;
        const ch = chapters.get(slug);
        const sub = slug === current && ch.sections.length > 1 ? `<ol class="sub">${ch.sections.map((s) => `<li><a href="#${s.id}">${esc(s.title)}</a></li>`).join("")}</ol>` : "";
        return `<li><a href="${href(slug)}" data-slug="${slug}"${slug === current ? ' aria-current="page"' : ""}><span class="n">${n}</span><span class="t">${esc(title)}</span></a>${sub}</li>`;
      });
      return items.length ? `<section><h2>${esc(part.title)}</h2><ol>${items.join("")}</ol></section>` : "";
    }).join("");
  }

  const template = await readFile(path.join(root, "src", "template.html"), "utf8");
  const version = Date.now().toString(36);
  function page(ch) {
    const i = shown.indexOf(ch.slug);
    const prev = i > 0 ? chapters.get(shown[i - 1]) : null;
    const next = i >= 0 ? chapters.get(shown[i + 1]) : null;
    const runs = (ch.steps || []).filter((s) => s.type === "run").length;
    const count = (n, one, many) => (n ? `<li><b>${n}</b> ${n === 1 ? one : many}</li>` : "");
    const facts = [ch.time && `<li><b>about ${esc(ch.time)}</b></li>`, count(ch.tasks.length, "task", "tasks"), count(runs, "command block to run", "command blocks to run"), count(ch.diagrams || 0, "diagram", "diagrams"), count(ch.sections.length, "section", "sections")].filter(Boolean).join("");
    const toc = ch.sections.length > 2 ? `<nav class="toc" aria-label="In this chapter"><p class="toc-h">In this chapter</p><ol>${ch.sections.map((s) => `<li><a href="#${s.id}" data-tone="${tone(s.title)}">${esc(s.title)}</a></li>`).join("")}</ol></nav>\n` : "";
    const article = `<article data-slug="${ch.slug}" data-lab="${ch.lab ? "yes" : "no"}">
<header class="title">${ch.part ? `<p class="crumb">${esc(ch.part)}</p>` : ""}<h1>${esc(ch.title)}</h1>${ch.summary ? `<p class="lede">${esc(ch.summary)}</p>` : ""}${facts ? `<ul class="facts">${facts}</ul>` : ""}</header>
${bands(ch.html, ch.sections, toc)}
${prev || next ? `<nav class="pager" aria-label="Previous and next chapter">${prev ? `<a rel="prev" href="${href(prev.slug)}"><span>Previous</span>${esc(prev.title)}</a>` : "<span></span>"}${next ? `<a rel="next" href="${href(next.slug)}"><span>Next</span>${esc(next.title)}</a>` : "<span></span>"}</nav>` : ""}
</article>`;
    return template
      .replaceAll("{{base}}", BASE)
      .replaceAll("{{v}}", version)
      .replace("{{title}}", esc(ch.slug === order[0] ? course.title : `${ch.title} · ${course.title}`))
      .replace("{{description}}", esc(ch.summary || course.description))
      .replaceAll("{{site}}", esc(course.title))
      .replaceAll("{{repository}}", esc(course.repository))
      .replace("{{nav}}", () => nav(ch.slug))
      .replace("{{article}}", () => article);
  }

  await rm(out, { recursive: true, force: true });
  await mkdir(path.join(out, "assets", "vendor"), { recursive: true });
  for (const ch of chapters.values()) {
    const dir = ch.slug === order[0] ? out : path.join(out, ch.slug);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "index.html"), page(ch));
  }
  for (const f of await readdir(path.join(root, "src"))) {
    if (f !== "template.html") await cp(path.join(root, "src", f), path.join(out, "assets", f), { recursive: true });
  }
  await cp(path.join(root, "node_modules", "mermaid", "dist", "mermaid.min.js"), path.join(out, "assets", "vendor", "mermaid.min.js"));
  const font = path.join(root, "node_modules", "@fontsource-variable", "figtree");
  await cp(path.join(font, "files", "figtree-latin-wght-normal.woff2"), path.join(out, "assets", "vendor", "figtree.woff2"));
  await cp(path.join(font, "files", "figtree-latin-wght-italic.woff2"), path.join(out, "assets", "vendor", "figtree-italic.woff2"));
  await cp(path.join(font, "LICENSE"), path.join(out, "assets", "vendor", "figtree-LICENSE.txt"));
  await writeFile(path.join(out, "assets", "course.json"), JSON.stringify({
    title: course.title,
    base: BASE,
    first: order[0],
    skills: course.skills,
    parts: course.parts.map((p) => ({ title: p.title, chapters: p.chapters.map((ch) => ch.slug).filter((s) => chapters.has(s)) })),
    chapters: Object.fromEntries([...chapters.values()].map((ch) => [ch.slug, { title: ch.title, skills: ch.skills, lab: ch.lab, tasks: ch.tasks }])),
  }));
  await writeFile(path.join(out, "assets", "search.json"), JSON.stringify(c.search));

  // The cluster (the page module and its files, from the npm package) and the
  // images of the pods. Both are large, so a test build links them instead.
  const tab = path.join(root, "node_modules", "@jkroepke", "tabernetes");
  const place = async (from, to) => (link ? symlink(from, to) : cp(from, to, { recursive: true }));
  await mkdir(path.join(out, "tabernetes"), { recursive: true });
  await cp(path.join(tab, "index.js"), path.join(out, "tabernetes", "index.js"));
  await cp(path.join(tab, "LICENSE"), path.join(out, "tabernetes", "LICENSE"));
  await cp(path.join(tab, "THIRD-PARTY.md"), path.join(out, "tabernetes", "THIRD-PARTY.md"));
  await place(path.join(tab, "assets"), path.join(out, "tabernetes", "assets"));
  if (await exists(path.join(root, "registry"))) await place(path.join(root, "registry"), path.join(out, "registry"));
  else c.warnings.push("No ./registry yet: run `npm run images`, or pods cannot pull their images.");
  for (const f of ["THIRD-PARTY.md", "LICENSE"]) if (await exists(path.join(root, f))) await cp(path.join(root, f), path.join(out, f));
  await writeFile(path.join(out, ".nojekyll"), "");
  await writeFile(path.join(out, "404.html"), page({ slug: "404", title: "Page not found", part: "", summary: "", time: "", tasks: [], sections: [], skills: [], lab: false, html: `<p>That page does not exist. <a href="${BASE}">Go to the start of the course</a>.</p>` }));
  const count = (f) => [...chapters.values()].reduce((n, ch) => n + f(ch), 0);
  if (!quiet) console.log(`${chapters.size} chapters, ${count((ch) => ch.body.split(/\s+/).length)} words, ${count((ch) => ch.tasks.length)} tasks, ${count((ch) => ch.steps.filter((s) => s.type === "run").length)} runnable blocks, ${count((ch) => ch.diagrams)} diagrams -> ${path.relative(root, out) || out} (base ${BASE})`);
  return { ...c, ok: true, out };
}

function report(c, only = []) {
  const mine = (file) => !only.length || only.some((slug) => file === `content/${slug}.md`);
  const list = c.problems.filter((p) => mine(p.file));
  for (const p of list) console.error(`  ${p.file}: ${p.msg}`);
  return list.length;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const value = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  if (args.includes("--lint")) {
    const only = args.slice(args.indexOf("--lint") + 1).filter((a) => !a.startsWith("--"));
    const c = await compile({ base: value("--base") });
    for (const slug of only) if (!c.chapters.has(slug)) c.problems.push({ file: `content/${slug}.md`, msg: c.titles.has(slug) ? "does not exist yet" : "is not a chapter of content/course.json" });
    const n = report(c, only);
    for (const slug of only.length ? only : [...c.chapters.keys()]) {
      const ch = c.chapters.get(slug);
      if (ch) console.log(`  ${slug}: ${ch.body.split(/\s+/).length} words, ${ch.sections.length} sections, ${ch.steps.filter((s) => s.type === "run").length} runnable blocks, ${ch.tasks.length} tasks, ${ch.diagrams} diagrams`);
    }
    console.log(n ? `${n} problem(s).` : "No problems.");
    process.exit(n ? 1 : 0);
  }
  const result = await build({ base: value("--base"), out: value("--out") ? path.resolve(value("--out")) : undefined, strict: args.includes("--strict"), link: args.includes("--link") });
  for (const w of new Set(result.warnings)) console.warn(`  note: ${w}`);
  if (!result.ok) {
    report(result);
    console.error(`\n${result.problems.length} problem(s) in the content. Nothing was written.`);
    process.exit(1);
  }
  if (result.missing.length) console.warn(`  note: ${result.missing.length} chapter(s) of course.json are not written yet: ${result.missing.join(", ")}`);
}
