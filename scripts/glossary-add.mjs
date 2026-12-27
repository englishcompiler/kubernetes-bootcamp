#!/usr/bin/env node
// Adds rows to the glossary (content/glossary.md), each under its letter and in alphabetical order.
//
//   node scripts/glossary-add.mjs rows.md [more.md ...]
//
// A file holds one table row per line:  | Term | Meaning in one sentence | [[chapter-slug]] |
// A term that the glossary already has (any spelling of upper and lower case) is skipped and reported.
// Nothing in the glossary is changed or removed.

import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const file = path.join(root, "content", "glossary.md");
const lines = readFileSync(file, "utf8").split("\n");
const termOf = (row) => row.split("|")[1]?.trim() ?? "";
const key = (term) => term.replace(/[`*]/g, "").toLowerCase();
const letterOf = (term) => {
  const c = key(term).replace(/^[^a-z0-9]+/, "")[0] || "";
  return /[a-z]/.test(c) ? c.toUpperCase() : "";
};
const isRow = (l) => /^\|.*\|\s*$/.test(l) && !/^\|\s*-/.test(l) && termOf(l) !== "Term";

const have = new Set(lines.filter(isRow).map((l) => key(termOf(l))));
let added = 0;
const skipped = [];
for (const src of process.argv.slice(2)) {
  for (const raw of readFileSync(src, "utf8").split("\n")) {
    const row = raw.trim();
    if (!isRow(row)) continue;
    const cells = row.split("|").slice(1, -1).map((c) => c.trim());
    const term = cells[0];
    if (cells.length !== 3 || !/^\[\[[a-z0-9-]+(\|[^\]]+)?\]\]$/.test(cells[2].replace(/\\\|/g, "|"))) { skipped.push(`${term}: not "| term | meaning | [[slug]] |"`); continue; }
    if (have.has(key(term))) { skipped.push(`${term}: already in the glossary`); continue; }
    const letter = letterOf(term);
    const head = lines.indexOf(`## ${letter}`);
    if (!letter || head < 0) { skipped.push(`${term}: no section for its first letter`); continue; }
    // the rows of that letter: from the table's separator line to the first line that is not a row
    let i = head + 1;
    while (i < lines.length && !/^\|\s*-/.test(lines[i])) i++;
    let at = i + 1;
    while (at < lines.length && isRow(lines[at]) && key(termOf(lines[at])).localeCompare(key(term)) < 0) at++;
    lines.splice(at, 0, `| ${cells.join(" | ")} |`);
    have.add(key(term));
    added++;
  }
}
writeFileSync(file, lines.join("\n"));
console.log(`${added} term(s) added to the glossary.`);
if (skipped.length) console.log(`Skipped ${skipped.length}:\n  ${skipped.join("\n  ")}`);
