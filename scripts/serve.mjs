#!/usr/bin/env node
// A small static file server for the built site, with the same base path as
// GitHub Pages (https://<user>.github.io/<repository>/), so links behave the
// same locally and when published.
//
//   node scripts/serve.mjs              serve ./dist on http://127.0.0.1:4173<base>
//   node scripts/serve.mjs --port 5000 --dir dist

import { createServer } from "node:http";
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png",
  ".wasm": "application/wasm", ".txt": "text/plain; charset=utf-8", ".md": "text/plain; charset=utf-8", ".ico": "image/x-icon",
};

export async function serve({ dir = path.join(root, "dist"), port = 4173, base } = {}) {
  if (!base) base = JSON.parse(await readFile(path.join(root, "package.json"), "utf8")).base || "/";
  const server = createServer(async (req, res) => {
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(req.url, "http://x").pathname);
    } catch {
      res.writeHead(400).end();
      return;
    }
    if (!pathname.startsWith(base)) {
      res.writeHead(pathname === "/" ? 302 : 404, pathname === "/" ? { location: base } : {}).end();
      return;
    }
    let file = path.join(dir, path.normalize(pathname.slice(base.length)));
    if (!file.startsWith(dir)) {
      res.writeHead(403).end();
      return;
    }
    try {
      let info = await stat(file);
      if (info.isDirectory()) {
        if (!pathname.endsWith("/")) {
          res.writeHead(301, { location: pathname + "/" }).end();
          return;
        }
        file = path.join(file, "index.html");
        info = await stat(file);
      }
      res.writeHead(200, {
        "content-type": TYPES[path.extname(file)] || "application/octet-stream",
        "content-length": info.size,
        "cache-control": "no-cache",
      });
      if (req.method === "HEAD") res.end();
      else createReadStream(file).pipe(res);
    } catch {
      const body = await readFile(path.join(dir, "404.html")).catch(() => "Not found");
      res.writeHead(404, { "content-type": "text/html; charset=utf-8" }).end(body);
    }
  });
  await new Promise((resolve, reject) => server.once("error", reject).listen(port, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${server.address().port}${base}`, close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = (name, fallback) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : fallback);
  const { url } = await serve({ dir: path.resolve(arg("--dir", path.join(root, "dist"))), port: Number(arg("--port", 4173)) });
  console.log(`Serving the site at ${url}  (Ctrl-C stops it)`);
}
