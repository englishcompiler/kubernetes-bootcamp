#!/usr/bin/env node
// Builds a static, read-only container registry from images.json.
//
// The read side of a registry is nothing but GET requests for files:
//
//   /v2/<repository>/manifests/<tag or digest>   the list of an image's parts
//   /v2/<repository>/blobs/<digest>              one part: the config or a layer
//
// So a folder with files of those names, on any static host, is a registry.
// The cluster in the page pulls the images of its pods from this folder,
// which is why the site needs no server.
//
//   node scripts/registry.mjs              build ./registry from images.json
//   node scripts/registry.mjs --tags REPO  list the tags of an upstream repository

import { mkdir, writeFile, readFile, stat, copyFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const outDir = path.join(root, "registry");
const PLATFORM = { os: "linux", architecture: "arm64" };
const INDEX = [
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
];
const MANIFEST = [
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.docker.distribution.manifest.v2+json",
];
const MAX_FILE = 95 * 2 ** 20; // GitHub refuses files of 100 MiB and more

export const sha256 = (buf) => "sha256:" + createHash("sha256").update(buf).digest("hex");
const exists = (p) => stat(p).then(() => true, () => false);

// docker.io/library/nginx:1.29 -> { registry, repository, reference }
export function parseRef(ref) {
  let rest = ref;
  let registry = "docker.io";
  const slash = rest.indexOf("/");
  if (slash > 0) {
    const head = rest.slice(0, slash);
    if (head.includes(".") || head.includes(":") || head === "localhost") {
      registry = head;
      rest = rest.slice(slash + 1);
    }
  }
  let reference = "latest";
  const at = rest.indexOf("@");
  if (at >= 0) {
    reference = rest.slice(at + 1);
    rest = rest.slice(0, at);
  } else {
    const colon = rest.lastIndexOf(":");
    if (colon > rest.lastIndexOf("/")) {
      reference = rest.slice(colon + 1);
      rest = rest.slice(0, colon);
    }
  }
  if (registry === "docker.io" && !rest.includes("/")) rest = "library/" + rest;
  return { registry, repository: rest, reference };
}

const tokens = new Map();

// One GET against the upstream registry. A registry answers 401 with the
// address of its token service; an anonymous token is enough for public images.
async function upstream(registry, repository, what, accept) {
  const host = registry === "docker.io" ? "registry-1.docker.io" : registry;
  const url = `https://${host}/v2/${repository}/${what}`;
  const headers = accept ? { Accept: accept.join(", ") } : {};
  const key = `${registry}/${repository}`;
  if (tokens.has(key)) headers.Authorization = `Bearer ${tokens.get(key)}`;
  let res = await fetch(url, { headers });
  if (res.status === 401) {
    const challenge = res.headers.get("www-authenticate") || "";
    const realm = /realm="([^"]+)"/.exec(challenge)?.[1];
    const service = /service="([^"]+)"/.exec(challenge)?.[1];
    if (!realm) throw new Error(`${url}: 401 and no token service named`);
    const tokenUrl = new URL(realm);
    if (service) tokenUrl.searchParams.set("service", service);
    tokenUrl.searchParams.set("scope", `repository:${repository}:pull`);
    const answer = await (await fetch(tokenUrl)).json();
    tokens.set(key, answer.token || answer.access_token);
    headers.Authorization = `Bearer ${tokens.get(key)}`;
    res = await fetch(url, { headers });
  }
  if (!res.ok) throw new Error(`${url}: ${res.status} ${res.statusText}`);
  return Buffer.from(await res.arrayBuffer());
}

// Writes one image (its manifest bytes and its blobs) under every name in `as`.
// `blob(digest)` returns the bytes of a part.
export async function store(manifestBytes, as, blob, note = {}) {
  const manifest = JSON.parse(manifestBytes);
  const digest = sha256(manifestBytes);
  const parts = [manifest.config, ...manifest.layers];
  let size = manifestBytes.length;
  const cache = path.join(root, ".cache", "blobs");
  await mkdir(cache, { recursive: true });
  for (const part of parts) {
    const cached = path.join(cache, part.digest.replace(":", "-"));
    if (!(await exists(cached))) {
      const data = await blob(part.digest);
      if (sha256(data) !== part.digest) throw new Error(`${part.digest}: the bytes do not match the digest`);
      await writeFile(cached, data);
    }
    const bytes = (await stat(cached)).size;
    if (bytes > MAX_FILE) throw new Error(`${as[0]}: a part of ${Math.round(bytes / 2 ** 20)} MiB is too large for GitHub`);
    size += bytes;
    for (const name of as) {
      const dst = parseRef(name);
      const dir = path.join(outDir, "v2", dst.repository, "blobs");
      await mkdir(dir, { recursive: true });
      const file = path.join(dir, part.digest);
      if (!(await exists(file))) await copyFile(cached, file);
    }
  }
  for (const name of as) {
    const dst = parseRef(name);
    const dir = path.join(outDir, "v2", dst.repository, "manifests");
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, dst.reference), manifestBytes);
    await writeFile(path.join(dir, digest), manifestBytes);
  }
  return { as, digest, size, layers: manifest.layers.length, ...note };
}

async function mirror(image) {
  const src = parseRef(image.from);
  let body = await upstream(src.registry, src.repository, `manifests/${src.reference}`, [...INDEX, ...MANIFEST]);
  let manifest = JSON.parse(body);
  if (manifest.manifests) {
    const match = manifest.manifests.find(
      (m) => m.platform?.os === PLATFORM.os && m.platform?.architecture === PLATFORM.architecture,
    );
    if (!match) throw new Error(`${image.from} has no linux/arm64 variant`);
    body = await upstream(src.registry, src.repository, `manifests/${match.digest}`, MANIFEST);
    manifest = JSON.parse(body);
  }
  const config = JSON.parse(await upstream(src.registry, src.repository, `blobs/${manifest.config.digest}`));
  return store(body, image.as, (digest) => upstream(src.registry, src.repository, `blobs/${digest}`), {
    from: image.from,
    license: image.license,
    source: image.source,
    created: config.created,
  });
}

// ---------------------------------------------------------------- local images
// An image is a list of layers plus a config. A layer is a gzip-compressed tar
// archive of files. So an image can be made without Docker: take the layers of
// a base image, add one tar with the program, and write a config that names
// both and says how to start the program.

// One file as a tar archive (the "ustar" format: a 512-byte header, the bytes,
// padding to 512, and two empty blocks at the end).
function tarOf(name, data, mode = 0o755) {
  const header = Buffer.alloc(512);
  header.write(name, 0);
  header.write(mode.toString(8).padStart(7, "0") + "\0", 100);
  header.write("0000000\0", 108); // owner: root
  header.write("0000000\0", 116); // group: root
  header.write(data.length.toString(8).padStart(11, "0") + "\0", 124);
  header.write("00000000000\0", 136); // time 0, so the archive is the same on every build
  header.write("        ", 148); // the checksum field counts as spaces
  header.write("0", 156); // a regular file
  header.write("ustar\0" + "00", 257);
  let sum = 0;
  for (const byte of header) sum += byte;
  header.write(sum.toString(8).padStart(6, "0") + "\0 ", 148);
  const pad = Buffer.alloc((512 - (data.length % 512)) % 512);
  return Buffer.concat([header, data, pad, Buffer.alloc(1024)]);
}

async function build(spec) {
  const { execFileSync } = await import("node:child_process");
  const { gzipSync } = await import("node:zlib");
  const dir = path.join(root, spec.dir);
  const bin = path.join(root, ".cache", `${spec.binary}-linux-arm64`);
  execFileSync("go", ["build", "-trimpath", "-ldflags", "-s -w -buildid=", "-o", bin, "."], {
    cwd: dir,
    env: { ...process.env, GOOS: "linux", GOARCH: "arm64", CGO_ENABLED: "0", GOFLAGS: "-mod=mod" },
    stdio: "inherit",
  });
  const tar = tarOf(spec.binary, await readFile(bin));
  const layer = gzipSync(tar, { level: 9 });
  const base = parseRef(spec.base);
  const baseDir = path.join(outDir, "v2", base.repository);
  const baseManifest = JSON.parse(await readFile(path.join(baseDir, "manifests", base.reference), "utf8"));
  const baseConfig = JSON.parse(await readFile(path.join(baseDir, "blobs", baseManifest.config.digest), "utf8"));
  const done = [];
  for (const [name, vars] of Object.entries(spec.as)) {
    const config = Buffer.from(JSON.stringify({
      architecture: "arm64",
      os: "linux",
      created: spec.created,
      config: {
        User: "65534:65534", // "nobody": the program needs no rights, so it gets none
        Env: [...(baseConfig.config?.Env || []), ...Object.entries(vars).map(([k, v]) => `${k}=${v}`)],
        Entrypoint: [`/${spec.binary}`],
        ExposedPorts: { "8080/tcp": {} },
        WorkingDir: "/",
      },
      rootfs: { type: "layers", diff_ids: [...baseConfig.rootfs.diff_ids, sha256(tar)] },
      history: [...(baseConfig.history || []), { created: spec.created, created_by: `COPY ${spec.binary} /${spec.binary}`, comment: "kubernetes-bootcamp" }],
    }));
    const manifest = Buffer.from(JSON.stringify({
      schemaVersion: 2,
      mediaType: "application/vnd.oci.image.manifest.v1+json",
      config: { mediaType: "application/vnd.oci.image.config.v1+json", digest: sha256(config), size: config.length },
      layers: [...baseManifest.layers, { mediaType: "application/vnd.oci.image.layer.v1.tar+gzip", digest: sha256(layer), size: layer.length }],
    }));
    const own = new Map([[sha256(config), config], [sha256(layer), layer]]);
    done.push(await store(manifest, [name], async (digest) => own.get(digest) ?? readFile(path.join(baseDir, "blobs", digest)), {
      from: `${spec.dir} on ${spec.base}`,
      license: spec.license,
      source: spec.source,
      created: spec.created,
    }));
  }
  return done;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === "--tags") {
    const src = parseRef(process.argv[3]);
    const list = JSON.parse(await upstream(src.registry, src.repository, "tags/list?n=10000"));
    const filter = process.argv[4];
    console.log(list.tags.filter((t) => !filter || t.includes(filter)).join("\n"));
  } else {
    const spec = JSON.parse(await readFile(path.join(root, "images.json"), "utf8"));
    const done = [];
    for (const image of spec.images) {
      const entry = await mirror(image);
      done.push(entry);
      console.log(`${(entry.size / 2 ** 20).toFixed(1).padStart(6)} MiB  ${entry.as.join(", ")}  <-  ${image.from}`);
    }
    for (const b of spec.builds || []) {
      for (const entry of await build(b)) {
        done.push(entry);
        console.log(`${(entry.size / 2 ** 20).toFixed(1).padStart(6)} MiB  ${entry.as.join(", ")}  <-  ${entry.from}`);
      }
    }
    await mkdir(outDir, { recursive: true });
    await writeFile(path.join(outDir, "images.json"), JSON.stringify(done, null, 2) + "\n");
    const total = done.reduce((sum, e) => sum + e.size, 0);
    console.log(`${(total / 2 ** 20).toFixed(1).padStart(6)} MiB  in all (shared parts counted once per image)`);
  }
}
