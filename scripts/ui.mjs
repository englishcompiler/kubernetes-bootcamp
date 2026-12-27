#!/usr/bin/env node
// Checks the site itself in a headless browser: the page loads without
// errors, the cluster starts, a Run button types into the terminal, the
// Visualize tab reports the change, a task check passes, and moving to
// another chapter keeps the cluster alive.
//
//   node scripts/ui.mjs            run the checks, screenshots in .cache/ui/
//   node scripts/ui.mjs --shots    only take screenshots of a few chapters
//                                  (--light, --y=<pixels> or --at=<selector> choose what is shown)
//   node scripts/ui.mjs --url=https://englishcompiler.github.io/kubernetes-bootcamp/
//                                  the same checks against the published site

import { mkdirSync } from "node:fs";
import path from "node:path";
import puppeteer from "puppeteer-core";
import { build, root } from "./build.mjs";
import { serve } from "./serve.mjs";
import { chromePath } from "./lab-runner.mjs";

const out = path.join(root, ".cache", "ui");
const site = path.join(root, ".cache", "ui-site");
mkdirSync(out, { recursive: true });
const args = process.argv.slice(2);
const shotsOnly = args.includes("--shots");
const pages = args.filter((a) => !a.startsWith("--"));

// --url=https://... tests a published copy of the site and builds nothing.
const live = (args.find((a) => a.startsWith("--url=")) || "").slice(6);
if (!live) await build({ out: site, link: true, quiet: true });
const server = live ? { url: live.replace(/\/?$/, "/"), close() {} } : await serve({ dir: site, port: 0 });
const browser = await puppeteer.launch({ executablePath: chromePath(), headless: true, protocolTimeout: 600000, args: ["--window-size=1500,950"] });
const page = await browser.newPage();
await page.setViewport({ width: 1500, height: 950 });
const problems = [];
page.on("pageerror", (e) => problems.push(`script error: ${e.message}`));
page.on("console", (m) => m.type() === "error" && !/favicon/.test(m.text()) && problems.push(`console: ${m.text().slice(0, 300)}`));
page.on("requestfailed", (r) => !/ERR_ABORTED/.test(r.failure()?.errorText || "") && problems.push(`request failed: ${r.url()} ${r.failure()?.errorText}`));
page.on("response", (r) => r.status() >= 400 && problems.push(`HTTP ${r.status()}: ${r.url()}`));
const shot = (name, opts = {}) => page.screenshot({ path: path.join(out, `${name}.png`), ...opts });
const step = async (name, fn) => {
  const t = Date.now();
  try {
    const note = await fn();
    console.log(`ok   ${name}${note ? `: ${note}` : ""} (${Date.now() - t} ms)`);
  } catch (e) {
    problems.push(`${name}: ${e.message.split("\n")[0]}`);
    console.log(`FAIL ${name}: ${e.message.split("\n")[0]}`);
    await shot(`fail-${name.replace(/\W+/g, "-")}`).catch(() => {});
  }
};
const text = (sel) => page.$eval(sel, (el) => el.innerText);

try {
  if (args.includes("--light")) await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "light" }]);
  if (shotsOnly) {
    for (const slug of pages.length ? pages : ["", "scheduling", "progress"]) {
      await page.goto(`${server.url}${slug ? slug + "/" : ""}`, { waitUntil: "networkidle0" });
      await new Promise((r) => setTimeout(r, 1200));
      const at = Number((args.find((x) => x.startsWith("--y=")) || "--y=0").slice(4));
      if (at) await page.evaluate((y) => scrollTo(0, y), at);
      const sel = (args.find((x) => x.startsWith("--at=")) || "").slice(5); // --at=<selector>: show that element
      if (sel) await page.evaluate((q) => { document.querySelector(q)?.scrollIntoView({ block: "start" }); scrollBy(0, -90); }, sel);
      await new Promise((r) => setTimeout(r, 300));
      await shot(`page-${slug || "index"}`);
      await page.setViewport({ width: 390, height: 844 });
      await new Promise((r) => setTimeout(r, 700));
      await shot(`page-${slug || "index"}-phone`);
      await page.setViewport({ width: 1500, height: 950 });
    }
  } else {
    await step("page loads", async () => {
      await page.goto(server.url, { waitUntil: "networkidle0" });
      const info = await page.evaluate(() => ({ nav: document.querySelectorAll("#nav a[data-slug]").length, h1: document.querySelector("h1")?.innerText, overall: document.querySelector("#overall").innerText }));
      if (!info.nav || !info.h1) throw new Error(JSON.stringify(info));
      return `${info.nav} chapters in the list, "${info.h1}", ${info.overall}`;
    });
    await step("diagrams draw", async () => {
      const n = await page.$$eval("pre.mermaid", (els) => els.length);
      await page.waitForFunction(() => !document.querySelector("pre.mermaid"), { timeout: 20000 });
      return `${await page.$$eval(".mermaid-out svg", (els) => els.length)} drawn (${n} waited)`;
    });
    await shot("1-page");
    await step("cluster starts", async () => {
      await page.click("#lab-toggle");
      await page.click("#lab-go");
      await page.waitForFunction(() => /Running/.test(document.querySelector("#lab-state").innerText) || /Did not/.test(document.querySelector("#lab-state").innerText), { timeout: 180000 });
      return text("#lab-state");
    });
    await step("setup block", async () => {
      const has = await page.$(".setup button[data-act=setup]");
      if (!has) return "none on this page";
      await page.click(".setup button[data-act=setup]");
      await page.waitForFunction(() => /Ready|did not/.test(document.querySelector(".setup .result").innerText), { timeout: 120000 });
      return text(".setup .result");
    });
    await step("run button", async () => {
      if (!(await page.$("figure.code.run button[data-act=run]"))) return "none on this page";
      await page.click("figure.code.run button[data-act=run]");
      await new Promise((r) => setTimeout(r, 300));
      await page.evaluate(() => window.lab.idle());
      const screen = await page.evaluate(() => window.lab.screen());
      if (!/kubectl/.test(screen)) throw new Error("nothing was typed into the terminal");
      return `terminal shows ${screen.split("\n").length} lines`;
    });
    await step("a file of the page is in the terminal", async () => {
      const name = await page.$eval("figure.code[data-file]:not(.local)", (f) => f.dataset.file).catch(() => null);
      if (!name) return "no file on this page";
      const r = await page.evaluate(async (name) => { await window.lab.run(`ls ${name}`); return window.lab.screen(); }, name);
      if (/No such file/.test(r.split("\n").slice(-3).join(" "))) throw new Error(`${name} was not saved`);
      return name;
    });
    await step("commands run one after the other", async () => {
      await page.evaluate(() => window.lab.run("kubectl create deployment web --image=bootcamp/app:v1 --replicas=2\nkubectl rollout status deploy/web --timeout=60s\nkubectl get pods -o wide"));
      const screen = await page.evaluate(() => window.lab.screen());
      if (!/successfully rolled out/.test(screen) || !/Running/.test(screen)) throw new Error("the rollout did not show in the terminal");
    });
    await shot("2-terminal");
    
    await step("visualize tab", async () => {
      await page.click("#tab-viz");
      await page.waitForFunction(() => document.querySelector("#viz .chg li") && document.querySelector("#viz .pod"), { timeout: 30000 });
      await new Promise((r) => setTimeout(r, 2500));
      const head = (await text("#vz-changes .vz-cmd")).trim();
      if (!/create deployment web/.test(head)) throw new Error(`the changes are filed under "${head}"`);
      if (!/only reads/.test(await text("#vz-changes"))) throw new Error("the read-only note is missing");
      return `${await page.$$eval("#viz .chg li", (e) => e.length)} changes under "${head}", ${await page.$$eval("#viz .pod", (e) => e.length)} pod chips`;
    });
    await shot("3-visualize");
    console.log("---- visualize\n" + (await text("#viz")).split("\n").filter((l) => l.trim()).slice(0, 34).join("\n") + "\n----");
    await step("object detail", async () => {
      await page.click("#viz .vz-card[data-key^='Deployment/']");
      await page.waitForFunction(() => /Name:/.test(document.querySelector("#vz-detail pre")?.innerText || ""), { timeout: 20000 });
      const t = await text("#vz-detail pre");
      await page.click("#vz-detail [data-do=close]");
      return t.split("\n")[0];
    });
    await step("task check", async () => {
      const first = await page.$(".task[data-test] button[data-act=check]");
      if (!first) return "no task on this page";
      await first.click();
      await page.waitForFunction(() => /Passed|Not yet|Could not/.test(document.querySelector(".task[data-test] .result").innerText), { timeout: 60000 });
      return `${await text(".task[data-test] .result")} · ${await text("#overall")}`;
    });
    await step("both view", async () => {
      await page.click("#tab-both");
      await new Promise((r) => setTimeout(r, 800));
      await shot("4-both");
    });
    await step("typing by hand is noticed", async () => {
      await page.click("#tab-term");
      await page.click("#term");
      await page.keyboard.type("kubectl create configmap typed --from-literal=a=1\n", { delay: 5 });
      await new Promise((r) => setTimeout(r, 2500));
      await page.click("#tab-viz");
      await page.waitForFunction(() => /ConfigMap\s+typed/.test(document.querySelector("#vz-changes").innerText), { timeout: 15000 });
      return (await text("#vz-changes .vz-cmd")).trim();
    });
    await step("moving to another chapter keeps the cluster", async () => {
      const before = await page.evaluate(() => (window.marker = Math.random()));
      const href = await page.$eval("#nav a[data-slug]:not([aria-current])", (a) => a.getAttribute("href"));
      if (await page.$eval("#nav-toggle", (b) => getComputedStyle(b).display !== "none")) {
        await page.click("#nav-toggle");
        await new Promise((r) => setTimeout(r, 400));
        await shot("4b-chapters-open");
      }
      await page.click(`#nav a[href="${href}"]`);
      await page.waitForFunction((h) => location.pathname === h, { timeout: 15000 }, href);
      const after = await page.evaluate(async () => ({ same: window.marker, ready: window.lab.ready, nodes: (await window.lab.hidden("kubectl get nodes --no-headers | wc -l")).output.trim(), cm: (await window.lab.hidden("kubectl get cm typed -o name")).output.trim(), h1: document.querySelector("h1").innerText }));
      if (after.same !== before || !after.ready || after.cm !== "configmap/typed") throw new Error(JSON.stringify(after));
      return `now on "${after.h1}", ${after.nodes} nodes, the ConfigMap is still there`;
    });
    await step("search", async () => {
      await page.type("#q", "rolling update");
      await page.waitForFunction(() => document.querySelectorAll("#hits a").length > 0, { timeout: 10000 });
      const n = await page.$$eval("#hits a", (e) => e.length);
      await page.keyboard.press("Escape");
      return `${n} results`;
    });
    await step("reset", async () => {
      await page.click("#lab-reset");
      await page.waitForFunction(() => /Running/.test(document.querySelector("#lab-state").innerText) && !document.querySelector("#lab-reset").disabled, { timeout: 90000 });
      const left = await page.evaluate(async () => (await window.lab.hidden("kubectl get deploy,cm -o name | grep -v kube-root")).output.trim());
      if (left) throw new Error(`still there: ${left}`);
      return "the cluster is empty again";
    });
    await step("a whole chapter by buttons, and a task passes", async () => {
      await page.goto(`${server.url}lab-tour/`, { waitUntil: "networkidle0" });
      await page.waitForFunction(() => window.lab, { timeout: 10000 });
      await page.click(".setup button[data-act=setup]");
      await page.waitForFunction(() => /Ready|did not/.test(document.querySelector(".setup .result").innerText), { timeout: 180000 });
      const blocks = await page.$$eval("article :is(.intro, .band) > figure.code.run button[data-act=run]", (b) => b.length);
      for (let i = 0; i < blocks; i++) {
        await page.evaluate((i) => document.querySelectorAll("article :is(.intro, .band) > figure.code.run button[data-act=run]")[i].click(), i);
        await new Promise((r) => setTimeout(r, 200));
        await page.evaluate(() => window.lab.idle());
      }
      const before = await text("#overall");
      // the solution of the first task, by its own Run button
      await page.evaluate(() => {
        const task = document.querySelector(".task[data-test]");
        task.querySelectorAll("details").forEach((d) => (d.open = true));
        task.querySelector("figure.code.run button[data-act=run]").click();
      });
      await new Promise((r) => setTimeout(r, 200));
      await page.evaluate(() => window.lab.idle());
      await page.evaluate(() => document.querySelector(".task[data-test] button[data-act=check]").click());
      await page.waitForFunction(() => /Passed|Not yet|Could not/.test(document.querySelector(".task[data-test] .result").innerText), { timeout: 60000 });
      const result = await text(".task[data-test] .result");
      if (!/Passed/.test(result)) throw new Error(result);
      const mark = await page.$eval('#nav a[data-slug="lab-tour"] .lv', (e) => e.innerText);
      return `${blocks} blocks run, task: ${result}, chapter list shows ${mark}, ${before} -> ${await text("#overall")}`;
    });
    await step("the picture catches up after the task", async () => {
      await page.waitForFunction(() => /4\/4 ready/.test(document.querySelector("#viz").innerText), { timeout: 15000 });
      return "Deployment hello shows 4/4 ready";
    });
    await shot("7-lab-tour");
    await step("a chapter with three nodes", async () => {
      await page.goto(`${server.url}scheduling/`, { waitUntil: "networkidle0" });
      await page.waitForFunction(() => window.lab, { timeout: 10000 });
      await page.click(".setup button[data-act=setup]");
      await page.waitForFunction(() => /Ready|did not/.test(document.querySelector(".setup .result").innerText), { timeout: 180000 });
      const nodes = await page.evaluate(async () => (await window.lab.hidden("kubectl get nodes --no-headers | grep -c ' Ready'")).output.trim());
      if (nodes !== "3") throw new Error(`${nodes} nodes are Ready, expected 3 (${await text(".setup .result")})`);
      await page.click("#tab-viz");
      await page.waitForFunction(() => document.querySelectorAll("#viz .vz-card[data-key^='Node/']").length === 3, { timeout: 20000 });
      return `${await text("#lab-state")}, three node cards`;
    });
    await shot("8-three-nodes");
    await step("the look: bands, facts, contents, typeface", async () => {
      await page.goto(`${server.url}deployments/`, { waitUntil: "networkidle0" });
      const info = await page.evaluate(async () => {
        await document.fonts.ready;
        const h2 = document.querySelectorAll("article h2[id]").length;
        const bands = [...document.querySelectorAll("article .band[data-tone]")];
        const h1 = getComputedStyle(document.querySelector("h1"));
        return {
          h2, bands: bands.length, tones: [...new Set(bands.map((b) => b.dataset.tone))].sort().join(""),
          top: getComputedStyle(bands[0]).borderTopWidth, facts: document.querySelectorAll(".facts li").length, toc: document.querySelectorAll(".toc a").length,
          font: document.fonts.check("800 30px Figtree"), family: h1.fontFamily.split(",")[0], weight: h1.fontWeight,
          current: (() => { const a = document.querySelector('#nav a[aria-current="page"]').getBoundingClientRect(); return a.top > 0 && a.bottom < innerHeight; })(),
        };
      });
      if (info.bands !== info.h2 || info.toc !== info.h2) throw new Error(`sections ${info.h2}, bands ${info.bands}, contents ${info.toc}`);
      if (info.top !== "10px" || !info.font || info.weight !== "800" || info.facts < 3) throw new Error(JSON.stringify(info));
      if (!info.current) throw new Error("the open chapter is not visible in the chapter list");
      await page.click('.toc a[href="#review"]');
      await new Promise((r) => setTimeout(r, 500));
      const y = await page.evaluate(() => Math.round(document.querySelector("#review").getBoundingClientRect().top));
      if (y < 0 || y > 220) throw new Error(`the contents link did not jump to its section (the heading is at ${y}px)`);
      return `${info.bands} sections in the colours ${info.tones}, ${info.facts} facts, ${info.family} ${info.weight}`;
    });
    await step("skill map", async () => {
      await page.click("#lab-close");
      await page.goto(`${server.url}progress/`, { waitUntil: "networkidle0" });
      await page.waitForFunction(() => document.querySelector("#skillmap .row"), { timeout: 10000 });
      const rows = await page.$$eval("#skillmap .row", (r) => r.length);
      const kubectl = await page.$$eval("#skillmap .row", (rows) => rows.find((r) => /kubectl/i.test(r.innerText))?.innerText.replace(/\s+/g, " "));
      await page.click("[data-state=save]");
      const block = await page.$eval("#statebox", (t) => t.value);
      if (!/^kubernetes-bootcamp state v1/.test(block)) throw new Error("no state block");
      return `${rows} topics; ${kubectl}`;
    });
    await shot("9-skill-map");
    await step("phone layout", async () => {
      await page.setViewport({ width: 390, height: 844 });
      await new Promise((r) => setTimeout(r, 600));
      await page.evaluate(() => window.lab.open(true));
      await new Promise((r) => setTimeout(r, 400));
      await shot("5-phone-lab");
      await page.click("#lab-close");
      await shot("6-phone-page");
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      if (wide > 2) throw new Error(`the page is ${wide}px wider than the screen`);
    });
  }
} finally {
  await browser.close();
  await server.close();
}
if (problems.length) {
  console.log(`\n${problems.length} problem(s):\n${[...new Set(problems)].map((p) => "  - " + p).join("\n")}`);
  process.exit(1);
}
console.log(`\nNo problems. Screenshots: ${path.relative(root, out)}/`);
