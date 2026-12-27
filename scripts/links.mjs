#!/usr/bin/env node
// Checks the external links of the chapters: every http(s) link in the text
// (not in code blocks) must answer.
//
//   node scripts/links.mjs              all chapters
//   node scripts/links.mjs argo-cd keda only these
//   node scripts/links.mjs --list       print the links, check nothing
//
// A link passes with a 2xx answer. Sites that refuse automated requests
// (401, 403, 429) are listed as "could not check" and do not fail the run:
// open those by hand once. Anything else (404, 410, 5xx, no answer) fails.

import { readFileSync, readdirSync, mkdirSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const args = process.argv.slice(2);
const only = args.filter((a) => !a.startsWith("--"));
const list = args.includes("--list");
const cacheFile = path.join(root, ".cache", "links.json");
const cache = existsSync(cacheFile) ? JSON.parse(readFileSync(cacheFile, "utf8")) : {};
const fresh = (u) => cache[u] && cache[u].ok && Date.now() - cache[u].at < 24 * 3600 * 1000;

const links = new Map(); // url -> [file:line]
for (const f of readdirSync(path.join(root, "content")).filter((f) => f.endsWith(".md")).sort()) {
  if (only.length && !only.includes(f.slice(0, -3))) continue;
  let fence = false;
  readFileSync(path.join(root, "content", f), "utf8").split("\n").forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    if (fence) return;
    for (const m of line.replace(/`[^`]*`/g, "").matchAll(/\]\((https?:\/\/[^)\s]+)\)|<(https?:\/\/[^>\s]+)>/g)) {
      const url = (m[1] || m[2]).replace(/[.,;]$/, "");
      links.set(url, [...(links.get(url) || []), `${f}:${i + 1}`]);
    }
  });
}
if (list) {
  for (const [url, where] of links) console.log(`${url}  (${where[0]}${where.length > 1 ? ` +${where.length - 1}` : ""})`);
  console.log(`${links.size} different links`);
  process.exit(0);
}

const headers = { "user-agent": "Mozilla/5.0 (compatible; link-check)", accept: "text/html,*/*" };
async function check(url) {
  for (const method of ["GET"]) {
    try {
      const res = await fetch(url.split("#")[0], { method, headers, redirect: "follow", signal: AbortSignal.timeout(25000) });
      await res.body?.cancel();
      return res.status;
    } catch (e) {
      return String(e.cause?.code || e.name || e.message);
    }
  }
}

const todo = [...links.keys()].filter((u) => !fresh(u));
let next = 0;
await Promise.all(Array.from({ length: 8 }, async () => {
  while (next < todo.length) {
    const url = todo[next++];
    let status = await check(url);
    if (typeof status !== "number" || status >= 500) status = await check(url); // one more try
    cache[url] = { status, ok: typeof status === "number" && status >= 200 && status < 300, at: Date.now() };
  }
}));
mkdirSync(path.dirname(cacheFile), { recursive: true });
writeFileSync(cacheFile, JSON.stringify(cache, null, 1));

const bad = [];
const unsure = [];
for (const [url, where] of links) {
  const r = cache[url];
  if (r.ok) continue;
  ([401, 403, 429].includes(r.status) ? unsure : bad).push(`  ${r.status}  ${url}\n        in ${where.join(", ")}`);
}
console.log(`${links.size} different links, ${links.size - bad.length - unsure.length} answer.`);
if (unsure.length) console.log(`\nCould not check (the site refuses automated requests): ${unsure.length}\n${unsure.join("\n")}`);
if (bad.length) {
  console.log(`\nBroken: ${bad.length}\n${bad.join("\n")}`);
  process.exit(1);
}
