// Helpers for shell text, used by the page (Run buttons) and by the checker.

// Removes quoted text, so that words inside strings are not taken for shell
// keywords. Returns the rest and whether the text ends inside a quote.
function unquoted(text) {
  let out = "";
  let quote = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === "\\" && quote === '"') i++;
      else if (ch === quote) quote = "";
    } else if (ch === "\\") i++;
    else if (ch === "'" || ch === '"') quote = ch;
    else if (ch === "#" && (i === 0 || /\s/.test(text[i - 1]))) {
      const end = text.indexOf("\n", i);
      if (end < 0) break;
      i = end - 1;
    } else out += ch;
  }
  return { text: out, open: quote !== "" };
}

// Splits a block of shell text into statements that can run one at a time:
// one line each, except where the shell needs more (a here-document, a line
// that ends with \, | or &&, an open quote, a loop or an if).
export function statements(block) {
  const out = [];
  let lines = [];
  let heredoc = "";
  const flush = () => {
    if (lines.length) out.push(lines.join("\n"));
    lines = [];
  };
  for (const line of block.replace(/\r/g, "").split("\n")) {
    if (heredoc) {
      lines.push(line);
      if (line.trim() === heredoc) heredoc = "";
      else continue;
    } else {
      if (!lines.length && (!line.trim() || line.trim().startsWith("#"))) continue;
      lines.push(line);
      const doc = /<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/.exec(unquoted(line).open ? "" : line);
      if (doc) {
        heredoc = doc[2];
        continue;
      }
    }
    const { text, open } = unquoted(lines.join("\n"));
    if (open) continue;
    let depth = 0;
    for (const word of text.split(/[\s;()]+/)) {
      if (/^(if|for|while|until|case)$/.test(word)) depth++;
      else if (/^(fi|done|esac)$/.test(word)) depth--;
    }
    const last = text.trimEnd();
    if (depth > 0 || /(\\|\||&&|\{|\()$/.test(lines[lines.length - 1].trimEnd()) || /(\||&&)$/.test(last)) continue;
    flush();
  }
  flush();
  return out;
}

// A command that writes a file in the terminal's home folder.
export function writeFile(name, text) {
  const dir = name.includes("/") ? `mkdir -p '${name.slice(0, name.lastIndexOf("/"))}' && ` : "";
  return `${dir}cat > '${name}' <<'BOOTCAMP_FILE_END'\n${text.replace(/\n+$/, "")}\nBOOTCAMP_FILE_END`;
}

// The same statement on one line, so that it can be typed into the terminal
// and run with one press of Enter. null if that is not possible (a
// here-document needs its lines).
export function oneLine(statement) {
  if (!statement.includes("\n")) return statement;
  if (/<<-?\s*['"]?[A-Za-z_]/.test(statement)) return null;
  let out = "";
  for (const line of statement.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"))) {
    if (!out) out = line;
    else if (out.endsWith("\\")) out = `${out.slice(0, -1).trimEnd()} ${line}`;
    else if (/(\||&&|\bdo|\bthen|\belse|\{|\()$/.test(out)) out += ` ${line}`;
    else out += `; ${line}`;
  }
  return out;
}
