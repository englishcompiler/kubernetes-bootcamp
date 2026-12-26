#!/usr/bin/env node
// Runs shell commands in a fresh copy of the course's in-browser cluster and
// prints what the terminal would show. For trying out the commands of a
// chapter before writing them down.
//
//   node scripts/lab.mjs -c 'kubectl get nodes'
//   node scripts/lab.mjs commands.sh             one statement after the other
//   node scripts/lab.mjs --nodes 3 commands.sh   three nodes instead of the usual two
//   echo 'kubectl version' | node scripts/lab.mjs -
//
// Options: --timeout SECONDS per statement (default 120), --quiet (no timing).
// The exit code is 0 only if every statement ended with status 0.

import { readFile } from "node:fs/promises";
import { openBrowser, Stuck } from "./lab-runner.mjs";
import { statements } from "../src/shell.js";

const args = process.argv.slice(2);
const take = (name) => {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  return args.splice(i, 2)[1];
};
const nodes = Number(take("--nodes") || 2);
const timeout = Number(take("--timeout") || 120);
const inline = take("-c");
const quiet = args.includes("--quiet");
const file = args.find((a) => !a.startsWith("--"));
let script = inline;
if (script === undefined) {
  if (!file) {
    console.error("Give commands with -c '...', a file, or - for standard input.");
    process.exit(2);
  }
  script = file === "-" ? await new Promise((resolve) => { let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => resolve(s)); }) : await readFile(file, "utf8");
}

const browser = await openBrowser();
let failed = 0;
try {
  const lab = await browser.openLab({ nodes });
  for (const statement of statements(script)) {
    console.log(`$ ${statement}`);
    const r = await lab.exec(statement, timeout);
    if (r.output.trim()) console.log(r.output.replace(/\s+$/, ""));
    if (r.exitCode !== 0 || !quiet) console.log(`  (exit ${r.exitCode}${quiet ? "" : `, ${r.ms} ms`})`);
    if (r.exitCode !== 0) failed++;
  }
  if (lab.errors.length) console.log(`page errors:\n${lab.errors.slice(0, 5).join("\n")}`);
  await lab.close();
} catch (e) {
  failed++;
  console.error(e instanceof Stuck ? `Stopped: ${e.message}` : e);
} finally {
  await browser.close();
}
process.exit(failed ? 1 : 0);
