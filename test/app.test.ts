import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, utimesSync } from "node:fs";
import { mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { promisify } from "node:util";
import { brotliCompressSync } from "node:zlib";
import { tempDir } from "./helpers.js";

const run = promisify(execFile);
const launcherPath = join(import.meta.dirname, "..", "dist", "app", "launcher.cjs");
const launcher = createRequire(import.meta.url)(launcherPath) as typeof import("../dist/app/launcher.cjs");
type Manifest = import("../dist/app/launcher.cjs").Manifest;

let dir: string;
before(async () => {
  dir = await tempDir();
});
after(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A small app payload: a manifest and its compressed assets. */
function payload(files: Record<string, string | Buffer>, mode = 0o644) {
  const assets = new Map<string, Buffer>();
  const list = Object.entries(files).map(([path, content], i) => {
    const data = Buffer.from(content);
    assets.set(`f/${i}`, brotliCompressSync(data));
    return { path, asset: `f/${i}`, size: data.length, sha256: createHash("sha256").update(data).digest("hex"), mode: path.endsWith(".sh") ? 0o755 : mode };
  });
  const manifest: Manifest = { version: "0.0.0", buildId: createHash("sha256").update(JSON.stringify(list)).digest("hex").slice(0, 16), entry: "dist/cli.js", files: list };
  const read = (key: string) => {
    const a = assets.get(key);
    if (!a) throw new Error(`no asset ${key}`);
    return a;
  };
  return { manifest, read, assets };
}

test("app: unpacks every file with its content and mode, then reuses the folder", async () => {
  const root = join(dir, "c1");
  const p = payload({ "package.json": '{"type":"module"}', "dist/cli.js": "export {};", "bin/tool.sh": "#!/bin/sh\necho hi\n" });
  const out = launcher.ensureUnpacked(p.manifest, p.read, root);
  assert.equal(out, join(root, p.manifest.buildId));
  assert.equal(readFileSync(join(out, "dist", "cli.js"), "utf8"), "export {};");
  if (process.platform !== "win32") {
    assert.equal((await stat(join(out, "bin", "tool.sh"))).mode & 0o777, 0o755);
    assert.equal((await stat(root)).mode & 0o777, 0o700);
  }
  // The second start must not read the assets again.
  const again = launcher.ensureUnpacked(p.manifest, () => {
    throw new Error("should not unpack again");
  }, root);
  assert.equal(again, out);
});

test("app: a damaged asset is refused and leaves nothing behind", async () => {
  const root = join(dir, "c2");
  const p = payload({ "dist/cli.js": "export {};", "a.txt": "hello" });
  p.assets.set("f/1", brotliCompressSync(Buffer.from("HELLO")));
  assert.throws(() => launcher.ensureUnpacked(p.manifest, p.read, root), /damaged: a\.txt does not match/);
  assert.deepEqual(await readdir(root), []);
});

test("app: a file changed or deleted after unpacking is put back", async () => {
  const root = join(dir, "c3");
  const p = payload({ "dist/cli.js": "export {};", "lib/x.js": "1234567890" });
  const out = launcher.ensureUnpacked(p.manifest, p.read, root);
  await writeFile(join(out, "lib", "x.js"), "short");
  assert.equal(launcher.isIntact(out, p.manifest), false);
  launcher.ensureUnpacked(p.manifest, p.read, root);
  assert.equal(readFileSync(join(out, "lib", "x.js"), "utf8"), "1234567890");
  await rm(join(out, "dist", "cli.js"));
  launcher.ensureUnpacked(p.manifest, p.read, root);
  assert.ok(existsSync(join(out, "dist", "cli.js")));
  assert.deepEqual((await readdir(root)).sort(), [p.manifest.buildId]);
});

test("app: a path that leaves the folder is refused", () => {
  const root = join(dir, "c4");
  const p = payload({ "../evil.txt": "x" });
  assert.throws(() => launcher.ensureUnpacked(p.manifest, p.read, root), /Bad path/);
  assert.equal(existsSync(join(dir, "evil.txt")), false);
});

test("app: several copies starting at once all end up with the same folder", async () => {
  const root = join(dir, "c5");
  const files: Record<string, string> = { "dist/cli.js": "export {};" };
  for (let i = 0; i < 300; i++) files[`lib/f${i}.js`] = `module.exports = ${i};`.repeat(50);
  const p = payload(files);
  const spec = join(dir, "c5-payload.json");
  await writeFile(spec, JSON.stringify({ manifest: p.manifest, assets: Object.fromEntries([...p.assets].map(([k, v]) => [k, v.toString("base64")])) }));
  const script = `
    const l = require(${JSON.stringify(launcherPath)});
    const { manifest, assets } = JSON.parse(require("fs").readFileSync(${JSON.stringify(spec)}, "utf8"));
    process.stdout.write(l.ensureUnpacked(manifest, (k) => Buffer.from(assets[k], "base64"), ${JSON.stringify(root)}));`;
  const outs = await Promise.all(Array.from({ length: 6 }, () => run(process.execPath, ["-e", script])));
  const dirs = new Set(outs.map((o) => o.stdout));
  assert.deepEqual([...dirs], [join(root, p.manifest.buildId)]);
  assert.equal(launcher.isIntact(join(root, p.manifest.buildId), p.manifest), true);
  assert.deepEqual(await readdir(root), [p.manifest.buildId]);
});

test("app: other builds are removed only after a week unused; failed unpacks after an hour", async () => {
  const root = join(dir, "c6");
  const old = "aaaaaaaaaaaaaaaa", recent = "bbbbbbbbbbbbbbbb", current = "cccccccccccccccc";
  for (const id of [old, recent, current]) {
    await mkdir(join(root, id), { recursive: true });
    await writeFile(join(root, id, ".last-used"), "");
  }
  await mkdir(join(root, `${current}.tmp-1-ab`));
  await mkdir(join(root, "not-ours"));
  const day = 24 * 3600 * 1000;
  const now = Date.now();
  utimesSync(join(root, old, ".last-used"), new Date(now - 8 * day), new Date(now - 8 * day));
  utimesSync(join(root, recent, ".last-used"), new Date(now - 2 * day), new Date(now - 2 * day));
  utimesSync(join(root, `${current}.tmp-1-ab`), new Date(now - 2 * 3600 * 1000), new Date(now - 2 * 3600 * 1000));
  const removed = launcher.removeStale(root, current, now);
  assert.deepEqual(removed.sort(), [old, `${current}.tmp-1-ab`].sort());
  assert.deepEqual((await readdir(root)).sort(), [recent, current, "not-ours"].sort());
});

test("app: cache folder follows each system's convention", () => {
  assert.equal(launcher.cacheRoot({}, "darwin", "/Users/a"), join("/Users/a", "Library", "Caches", "aiscrub"));
  assert.equal(launcher.cacheRoot({ XDG_CACHE_HOME: "/x" }, "linux", "/home/a"), join("/x", "aiscrub"));
  assert.equal(launcher.cacheRoot({}, "linux", "/home/a"), join("/home/a", ".cache", "aiscrub"));
  assert.equal(launcher.cacheRoot({ LOCALAPPDATA: "C:\\L" }, "win32", "C:\\U"), join("C:\\L", "aiscrub"));
  assert.equal(launcher.cacheRoot({ AISCRUB_CACHE_DIR: "/tmp/z" }, "darwin", "/Users/a"), resolve("/tmp/z")); // a full path (with a drive letter on Windows)
});
