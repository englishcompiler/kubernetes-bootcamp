// Opens the course's cluster in a headless Chrome, so that commands can be
// tried and chapters can be checked without clicking through the site.
//
// The cluster only exists inside a browser (WebAssembly, workers), so this
// starts one: it serves the cluster's files, opens the hidden session page
// (assets/probe.html?role=node) and runs command lines through the same API
// that the page uses.

import puppeteer from "puppeteer-core";
import { mkdirSync, rmSync, writeFileSync, readFileSync, existsSync, statSync, symlinkSync, copyFileSync, renameSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "./serve.mjs";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

export function chromePath() {
  const candidates = [
    process.env.CHROME_PATH,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter(Boolean);
  const found = candidates.find((p) => existsSync(p));
  if (!found) throw new Error("No Chrome found. Set CHROME_PATH to a Chrome 137 or newer.");
  return found;
}

// At most MAX browsers with a cluster run at once on this machine: each one
// takes several hundred megabytes. A slot is a folder; making a folder either
// works or fails, which makes it a lock.
const MAX = Number(process.env.LAB_SLOTS || 3);
const slots = path.join(root, ".cache", "slots");
async function acquire() {
  mkdirSync(slots, { recursive: true });
  const started = Date.now();
  for (;;) {
    for (let i = 1; i <= MAX; i++) {
      const dir = path.join(slots, `slot-${i}`);
      try {
        mkdirSync(dir);
      } catch {
        // Taken. It is stale if the process that took it is gone. A slot
        // without a pid file yet is one that another process is just taking.
        let alive = true;
        try {
          process.kill(Number(readFileSync(path.join(dir, "pid"), "utf8")), 0);
        } catch (e) {
          if (e.code === "ENOENT") {
            try {
              alive = Date.now() - statSync(dir).mtimeMs < 20000;
            } catch {
              alive = true;
            }
          } else alive = e.code === "EPERM";
        }
        if (alive) continue;
        rmSync(dir, { recursive: true, force: true });
        i--;
        continue;
      }
      writeFileSync(path.join(dir, "pid"), String(process.pid));
      const release = () => rmSync(dir, { recursive: true, force: true });
      process.once("exit", release);
      return release;
    }
    if (Date.now() - started > 45 * 60 * 1000) throw new Error("Waited 45 minutes for a free lab slot.");
    await new Promise((r) => setTimeout(r, 1500 + Math.random() * 1000));
  }
}

export class Stuck extends Error {}

// The few files a cluster session needs, in a folder of their own, so that
// rebuilding ./dist never pulls them away from a check that is running. The
// large parts (the cluster's files, the image registry) are links.
function labSite() {
  const dir = path.join(root, ".cache", "lab-site");
  const tab = path.join(root, "node_modules", "@jkroepke", "tabernetes");
  mkdirSync(path.join(dir, "assets"), { recursive: true });
  mkdirSync(path.join(dir, "tabernetes"), { recursive: true });
  const link = (from, to) => {
    try {
      symlinkSync(from, to);
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
    }
  };
  link(path.join(tab, "assets"), path.join(dir, "tabernetes", "assets"));
  link(path.join(root, "registry"), path.join(dir, "registry"));
  const put = (from, to) => {
    const tmp = `${to}.${process.pid}.tmp`;
    copyFileSync(from, tmp);
    renameSync(tmp, to);
  };
  put(path.join(tab, "index.js"), path.join(dir, "tabernetes", "index.js"));
  put(path.join(root, "src", "probe.html"), path.join(dir, "assets", "probe.html"));
  if (!existsSync(path.join(root, "registry", "v2"))) throw new Error("No ./registry yet. Run: npm run images");
  return dir;
}

export async function openBrowser({ dir = labSite() } = {}) {
  const release = await acquire();
  const server = await serve({ dir, port: 0 });
  const browser = await puppeteer.launch({ executablePath: chromePath(), headless: true, protocolTimeout: 1800000, args: ["--window-size=1280,900"] });
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => browser.close().finally(() => process.exit(130)));

  // One cluster: a private browser context, so nothing of an earlier one is left.
  async function openLab({ nodes = 2 } = {}) {
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`${server.url}assets/probe.html?role=node`, { waitUntil: "load" });
    await page.waitForFunction("window.ready || window.failed", { timeout: 240000, polling: 200 });
    const failed = await page.evaluate("window.failed");
    if (failed) throw new Error(`The cluster did not start: ${failed}`);
    let stuck = false;

    async function exec(command, seconds = 180) {
      if (stuck) throw new Stuck("an earlier command never returned, so this session cannot run more");
      const result = await page.evaluate(async (command, ms) => {
        const t = performance.now();
        const r = await Promise.race([
          window.cluster.exec(command),
          new Promise((resolve) => setTimeout(() => resolve({ output: "", exitCode: -1, timeout: true }), ms)),
        ]);
        return { ...r, ms: Math.round(performance.now() - t) };
      }, command, seconds * 1000);
      if (result.timeout) {
        stuck = true;
        result.output = `(no answer after ${seconds} s: the command waits for something that never happens)`;
      }
      return result;
    }

    // Every page that opens the cluster is a node: more nodes are more hidden
    // frames. The site always has two (the terminal and its helper frame), so
    // two is the default here as well.
    async function setNodes(n) {
      const have = await page.evaluate(() => document.querySelectorAll("iframe[data-node]").length + 1);
      // Fewer nodes: close the newest sessions, as the site does. Their nodes leave the cluster.
      if (have > n) {
        await page.evaluate((extra) => { for (const frame of [...document.querySelectorAll("iframe[data-node]")].slice(-extra)) frame.remove(); }, have - n);
        await exec(`i=0; while [ "$(kubectl get nodes --no-headers 2>/dev/null | grep -c ' Ready')" -gt ${n} ] && [ $i -lt 40 ]; do sleep 1; i=$((i+1)); done`, 60);
      }
      for (let i = have; i < n; i++) {
        await page.evaluate((src) => new Promise((resolve, reject) => {
          const frame = document.createElement("iframe");
          frame.dataset.node = "1";
          frame.style.cssText = "position:absolute;left:-9999px;width:800px;height:300px";
          const done = (e) => {
            if (e.source !== frame.contentWindow || !e.data || !e.data.lab) return;
            removeEventListener("message", done);
            e.data.state === "ready" ? resolve() : reject(new Error(e.data.message));
          };
          addEventListener("message", done);
          frame.src = src;
          document.body.append(frame);
        }), `${server.url}assets/probe.html?role=node`);
      }
      const wait = await exec(`i=0; while [ "$(kubectl get nodes --no-headers 2>/dev/null | grep -c ' Ready')" -lt ${n} ] && [ $i -lt 60 ]; do sleep 1; i=$((i+1)); done; kubectl get nodes --no-headers | grep -c ' Ready'`, 90);
      if (Number(wait.output.trim()) < n) throw new Error(`Wanted ${n} nodes, have ${wait.output.trim()}`);
    }
    // Wipes the cluster, as the Reset button of the site does: every object
    // and every file in the terminal's home folder. A frame does not come
    // back as a node by itself after that, so the frames are made again.
    async function reset() {
      if (stuck) throw new Stuck("an earlier command never returned, so this session cannot be reset");
      const total = await page.evaluate(() => {
        const frames = [...document.querySelectorAll("iframe[data-node]")];
        frames.forEach((f) => f.remove());
        return frames.length + 1;
      });
      await page.evaluate(() => window.cluster.reset());
      await setNodes(total);
    }
    await setNodes(Math.max(2, nodes));
    return { page, exec, setNodes, reset, errors, close: () => context.close().catch(() => {}) };
  }

  return {
    url: server.url,
    openLab,
    async close() {
      await browser.close().catch(() => {});
      await server.close();
      release();
    },
  };
}
