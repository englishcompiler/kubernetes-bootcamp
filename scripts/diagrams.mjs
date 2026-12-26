#!/usr/bin/env node
// Checks that every Mermaid diagram of the course parses, in a headless
// Chrome with the same Mermaid version that the site ships.
//
//   node scripts/diagrams.mjs            all chapters
//   node scripts/diagrams.mjs pods rbac  only these

import puppeteer from "puppeteer-core";
import path from "node:path";
import { existsSync } from "node:fs";
import { root } from "./build.mjs";
import { readFile } from "node:fs/promises";

const only = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const course = JSON.parse(await readFile(path.join(root, "content", "course.json"), "utf8"));
const slugs = (only.length ? only : course.parts.flatMap((p) => p.chapters.map((c) => c.slug))).filter((s) => existsSync(path.join(root, "content", `${s}.md`)));
const chrome = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].filter(Boolean).find((p) => existsSync(p));
const browser = await puppeteer.launch({ executablePath: chrome, headless: true });
const page = await browser.newPage();
await page.setContent("<!doctype html><div id=out></div>");
await page.addScriptTag({ path: path.join(root, "node_modules", "mermaid", "dist", "mermaid.min.js") });
await page.evaluate(() => mermaid.initialize({ startOnLoad: false, securityLevel: "strict" }));
let bad = 0;
let total = 0;
for (const slug of slugs) {
  const text = await readFile(path.join(root, "content", `${slug}.md`), "utf8");
  let n = 0;
  for (const m of text.matchAll(/^```mermaid[^\n]*\n([\s\S]*?)\n```/gm)) {
    n++;
    total++;
    const result = await page.evaluate(async (code, id) => {
      try {
        const { svg } = await mermaid.render(id, code);
        const box = /viewBox="([^"]+)"/.exec(svg)?.[1].split(/\s+/).map(Number) || [];
        return { ok: true, width: Math.round(box[2] || 0), height: Math.round(box[3] || 0) };
      } catch (e) {
        return { ok: false, message: String(e.message || e).split("\n").slice(0, 4).join(" | ") };
      }
    }, m[1], `d${total}`);
    const line = text.slice(0, m.index).split("\n").length;
    if (!result.ok) {
      bad++;
      console.log(`  content/${slug}.md:${line}: diagram ${n} does not parse: ${result.message}`);
    } else if (result.width > 1500) {
      console.log(`  content/${slug}.md:${line}: diagram ${n} is very wide (${result.width} px): it will be shrunk until it is hard to read. Use fewer nodes per row, or flowchart TD.`);
    }
  }
}
await browser.close();
console.log(bad ? `${bad} of ${total} diagram(s) do not parse.` : `${total} diagram(s) parse.`);
process.exit(bad ? 1 : 0);
