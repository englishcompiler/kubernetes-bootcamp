#!/usr/bin/env node
// Publishes the site: builds ./dist and pushes it as the only commit of the
// branch `gh-pages`, which GitHub Pages serves.
//
//   node scripts/deploy.mjs             build (strict) and publish
//   node scripts/deploy.mjs --dry-run   build and commit locally, do not push
//
// The source stays on `main`. The published branch is replaced each time
// (one commit, forced), because it holds about 100 MB of built files that
// have no history worth keeping. The push uses the login of the GitHub CLI
// when `gh` is installed, and git's own credentials otherwise.

import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { build, root } from "./build.mjs";

const dry = process.argv.includes("--dry-run");
const git = (args, opts = {}) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], ...opts }).trim();

const remote = git(["remote", "get-url", "origin"]);
const source = git(["rev-parse", "--short", "HEAD"]);
if (git(["status", "--porcelain"])) console.warn("Note: there are changes that are not committed. The site is built from the files as they are now.");
const name = git(["config", "user.name"]);
const email = git(["config", "user.email"]);

const dist = path.join(root, "dist");
const result = await build({ out: dist, strict: true });
if (!result.ok) {
  console.error(`Not published: the build found ${result.problems.length} problem(s). Run: node scripts/build.mjs --lint`);
  process.exit(1);
}
writeFileSync(path.join(dist, ".nojekyll"), "");
if (!existsSync(path.join(dist, "registry", "v2"))) {
  console.error("Not published: dist/registry is missing. Run: npm run images");
  process.exit(1);
}

const store = mkdtempSync(path.join(os.tmpdir(), "bootcamp-pages-"));
const pages = (args, opts) => git(["--git-dir", path.join(store, ".git"), "--work-tree", dist, "-c", `user.name=${name}`, "-c", `user.email=${email}`, ...args], opts);
try {
  git(["init", "-q", "-b", "gh-pages", store]);
  pages(["add", "-A"]);
  pages(["commit", "-q", "-m", `Publish the site, built from ${source}`]);
  const files = pages(["ls-files"]).split("\n").length;
  if (dry) console.log(`Dry run: ${files} files committed in ${store} and not pushed.`);
  else {
    let helper = [];
    try {
      execFileSync("gh", ["auth", "status"], { stdio: "ignore" });
      helper = ["-c", "credential.helper=", "-c", "credential.helper=!gh auth git-credential"];
    } catch {}
    execFileSync("git", ["--git-dir", path.join(store, ".git"), ...helper, "push", "--force", remote, "gh-pages"], { stdio: "inherit" });
    console.log(`Published ${files} files to the branch gh-pages of ${remote}.`);
  }
} finally {
  if (!dry) rmSync(store, { recursive: true, force: true });
}
