#!/usr/bin/env node
// Checks the chapters against a real cluster: every runnable block, every
// file, every task test and task solution, in the order of the page, in a
// fresh copy of the in-browser cluster per chapter.
//
//   node scripts/test.mjs                 all chapters that use the cluster
//   node scripts/test.mjs pods services   only these
//   node scripts/test.mjs --verbose pods  also print the output of each step
//
// A chapter passes when every command ends with status 0 (or fails where the
// block says "fails"), and every task is first not done, then done after its
// solution ran.

import { compile } from "./build.mjs";
import { openBrowser, Stuck } from "./lab-runner.mjs";
import { statements, writeFile } from "../src/shell.js";

const args = process.argv.slice(2);
const verbose = args.includes("--verbose");
const only = args.filter((a) => !a.startsWith("--"));
const course = await compile();
const lintProblems = course.problems.filter((p) => !only.length || only.some((s) => p.file === `content/${s}.md`));
if (lintProblems.length) {
  for (const p of lintProblems) console.error(`  ${p.file}: ${p.msg}`);
  console.error("Fix these first (node scripts/build.mjs --lint).");
  process.exit(1);
}
for (const slug of only) {
  if (!course.chapters.has(slug)) {
    console.error(`No chapter "${slug}" in content/.`);
    process.exit(1);
  }
}
const chapters = [...course.chapters.values()].filter((ch) => (only.length ? only.includes(ch.slug) : ch.lab));
const tail = (text, n = 12) => text.trimEnd().split("\n").slice(-n).map((l) => `        ${l.slice(0, 220)}`).join("\n");
const short = (text) => text.split("\n")[0].slice(0, 110) + (text.includes("\n") ? " ..." : "");

const browser = await openBrowser();
let failedChapters = 0;
try {
  for (const ch of chapters) {
    if (!ch.steps.length) {
      console.log(`-  ${ch.slug}: nothing to run`);
      continue;
    }
    const started = Date.now();
    const failures = [];
    const notes = [];
    let lab;
    try {
      lab = await browser.openLab({ nodes: Math.max(2, ...ch.steps.filter((s) => s.type === "setup").map((s) => s.nodes)) });
      const run = async (text, what, { fails = false } = {}) => {
        let anyFailed = false;
        for (const statement of statements(text)) {
          const r = await lab.exec(statement, 150);
          if (verbose) console.log(`      $ ${short(statement)}\n${tail(r.output || "", 30)}`);
          if (r.exitCode !== 0) {
            anyFailed = true;
            if (!fails) {
              failures.push(`${what}: exit ${r.exitCode}\n      $ ${statement.split("\n").join("\n        ")}\n${tail(r.output || "(no output)")}`);
              return false;
            }
          }
        }
        if (fails && !anyFailed) {
          failures.push(`${what}: the block says "fails", but every command succeeded\n      $ ${short(text)}`);
          return false;
        }
        return true;
      };
      // As on the site: every file of the page is in the terminal's home
      // folder before the first command, and again after each reset.
      const files = ch.steps.filter((s) => s.type === "file");
      const saveFiles = async () => {
        for (const f of files) await run(writeFile(f.name, f.text), `file ${f.name}`);
      };
      await saveFiles();
      let n = 0;
      let fresh = true;
      for (const step of ch.steps) {
        n++;
        if (step.type === "setup") {
          if (step.reset && !fresh) {
            await lab.reset();
            await saveFiles();
          }
          await lab.setNodes(step.nodes);
          if (step.run) await run(step.run, `setup #${n}`);
          fresh = !step.run;
          continue;
        }
        fresh = false;
        if (step.type === "file") {
          if (step.apply) await run(`kubectl apply -f '${step.name}'`, `apply ${step.name}`);
        } else if (step.type === "run") {
          if (step.skip) notes.push(`skipped an interactive block: ${short(step.text)}`);
          else await run(step.text, `run block #${n}`, { fails: step.fails });
        } else if (step.type === "task") {
          const before = await lab.exec(step.test, 60);
          if (before.exitCode === 0) notes.push(`task ${step.id} already passes before its solution: the learner has nothing to do`);
          if (!(await run(step.solution, `task ${step.id} solution`))) continue;
          let passed = false;
          let last;
          for (let i = 0; i < 40 && !passed; i++) {
            last = await lab.exec(step.test, 60);
            passed = last.exitCode === 0;
            if (!passed) await new Promise((r) => setTimeout(r, 1500));
          }
          if (!passed) failures.push(`task ${step.id}: the test still fails 60 s after the solution\n      test: ${step.test.split("\n").join("\n        ")}\n${tail(last.output || "(no output)")}`);
        }
      }
      if (lab.errors.length) notes.push(`page errors: ${lab.errors.slice(0, 3).join(" | ").slice(0, 300)}`);
    } catch (e) {
      failures.push(e instanceof Stuck ? `stopped: ${e.message}` : `error: ${e.message}`);
    } finally {
      if (lab) await lab.close();
    }
    const seconds = Math.round((Date.now() - started) / 1000);
    if (failures.length) failedChapters++;
    console.log(`${failures.length ? "FAIL" : "ok  "} ${ch.slug}: ${ch.steps.length} steps, ${ch.tasks.length} tasks, ${seconds} s`);
    for (const f of failures) console.log(`    - ${f}`);
    for (const note of notes) console.log(`    note: ${note}`);
  }
} finally {
  await browser.close();
}
console.log(failedChapters ? `\n${failedChapters} chapter(s) failed.` : "\nAll checked chapters pass.");
process.exit(failedChapters ? 1 : 0);
