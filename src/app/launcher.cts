/**
 * Start-up code of the standalone app (a Node single-executable application, built by
 * scripts/build-app.mjs). It must use built-in modules only: it is the one file injected
 * into the executable.
 *
 * ExifTool (a Perl program), ffmpeg and the C2PA native library have to be real files, so the
 * app carries aiscrub and its packages as compressed assets and unpacks them once into a cache
 * folder named after the build, checking every file's SHA-256 on the way. Later starts reuse
 * the folder after checking that every file is there at the right size.
 */
import crypto = require("node:crypto");
import fs = require("node:fs");
import os = require("node:os");
import path = require("node:path");
import zlib = require("node:zlib");
import nodeModule = require("node:module");

export interface ManifestFile {
  /** Path inside the app folder, with "/" separators. */
  path: string;
  /** Asset key holding the Brotli-compressed bytes. */
  asset: string;
  size: number;
  sha256: string;
  /** Unix permission bits (e.g. 0o755 for ffmpeg). */
  mode: number;
}

export interface Manifest {
  /** aiscrub version. */
  version: string;
  /** Hash of the file list: names the cache folder. */
  buildId: string;
  /** The module to load once unpacked, e.g. "dist/cli.js". */
  entry: string;
  files: ManifestFile[];
}

const CompleteMark = ".complete";
const LastUsedMark = ".last-used";
/** Folders of other builds are removed once unused for this long. */
const StaleAfterMs = 7 * 24 * 3600 * 1000;

/** Where unpacked builds live: the platform's cache folder, or AISCRUB_CACHE_DIR. */
export function cacheRoot(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, home = os.homedir()): string {
  if (env["AISCRUB_CACHE_DIR"]) return path.resolve(env["AISCRUB_CACHE_DIR"]);
  if (platform === "darwin") return path.join(home, "Library", "Caches", "aiscrub");
  if (platform === "win32") return path.join(env["LOCALAPPDATA"] || path.join(home, "AppData", "Local"), "aiscrub");
  return path.join(env["XDG_CACHE_HOME"] || path.join(home, ".cache"), "aiscrub");
}

/** True when `dir` holds a finished unpack of this build with every file at its size. */
export function isIntact(dir: string, manifest: Manifest): boolean {
  try {
    if (fs.readFileSync(path.join(dir, CompleteMark), "utf8").trim() !== manifest.buildId) return false;
    return manifest.files.every((f) => fs.statSync(path.join(dir, f.path)).size === f.size);
  } catch {
    return false;
  }
}

function safeJoin(root: string, rel: string): string {
  const out = path.resolve(root, rel);
  if (!out.startsWith(path.resolve(root) + path.sep)) throw new Error(`Bad path in the app's file list: ${rel}`);
  return out;
}

/** Unpacks every file into `dir` (which must not exist), checking each one's SHA-256. */
export function unpack(dir: string, manifest: Manifest, readAsset: (key: string) => ArrayBuffer | Uint8Array): void {
  fs.mkdirSync(dir, { recursive: false, mode: 0o700 });
  for (const f of manifest.files) {
    const raw = readAsset(f.asset);
    const bytes = zlib.brotliDecompressSync(raw instanceof Uint8Array ? raw : new Uint8Array(raw));
    const sha = crypto.createHash("sha256").update(bytes).digest("hex");
    if (bytes.length !== f.size || sha !== f.sha256) {
      throw new Error(`The app is damaged: ${f.path} does not match its checksum. Download or build it again.`);
    }
    const out = safeJoin(dir, f.path);
    fs.mkdirSync(path.dirname(out), { recursive: true, mode: 0o700 });
    fs.writeFileSync(out, bytes, { mode: f.mode & 0o777 });
    if (process.platform !== "win32") fs.chmodSync(out, f.mode & 0o777);
  }
  fs.writeFileSync(path.join(dir, CompleteMark), manifest.buildId);
}

/**
 * Returns the folder holding this build, unpacking it first when needed. Safe when several
 * copies of the app start at once: each unpacks into its own temporary folder, and the first
 * to finish wins.
 */
export function ensureUnpacked(manifest: Manifest, readAsset: (key: string) => ArrayBuffer | Uint8Array, root = cacheRoot()): string {
  if (!/^[0-9a-f]{16,64}$/.test(manifest.buildId)) throw new Error("The app's file list is damaged.");
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const dir = path.join(root, manifest.buildId);
  if (!isIntact(dir, manifest)) {
    const tmp = `${dir}.tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
    try {
      unpack(tmp, manifest, readAsset);
      if (fs.existsSync(dir) && !isIntact(dir, manifest)) {
        // A broken or half-deleted earlier unpack: move it aside, then remove it.
        const bad = `${dir}.bad-${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
        try {
          fs.renameSync(dir, bad);
          fs.rmSync(bad, { recursive: true, force: true });
        } catch {
          /* another copy of the app may have just replaced it */
        }
      }
      try {
        fs.renameSync(tmp, dir);
      } catch (err) {
        // Another copy of the app finished first; use its folder.
        if (!isIntact(dir, manifest)) throw err;
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
    if (!isIntact(dir, manifest)) throw new Error(`Could not unpack the app into ${dir}.`);
  }
  try {
    const now = new Date();
    fs.writeFileSync(path.join(dir, LastUsedMark), now.toISOString());
  } catch {
    /* a read-only cache still works */
  }
  return dir;
}

/** Removes folders of other builds that have not been used for a week, and leftovers of failed unpacks. */
export function removeStale(root: string, keepId: string, now = Date.now()): string[] {
  const removed: string[] = [];
  let names: string[];
  try {
    names = fs.readdirSync(root);
  } catch {
    return removed;
  }
  for (const name of names) {
    const m = /^([0-9a-f]{16,64})(\.(?:tmp|bad)-.+)?$/.exec(name);
    if (!m || name === keepId) continue;
    const full = path.join(root, name);
    let last: number;
    try {
      last = fs.statSync(m[2] ? full : path.join(full, LastUsedMark)).mtimeMs;
    } catch {
      last = 0;
    }
    if (now - last < (m[2] ? 3600 * 1000 : StaleAfterMs)) continue;
    try {
      fs.rmSync(full, { recursive: true, force: true });
      removed.push(name);
    } catch {
      /* in use or not ours to remove: leave it */
    }
  }
  return removed;
}

function main(): void {
  // Inside the executable, `require` only reaches built-in modules.
  const sea = require("node:sea") as typeof import("node:sea");
  if (!sea.isSea()) return;
  try {
    const manifest = JSON.parse(sea.getAsset("manifest.json", "utf8") as string) as Manifest;
    const root = cacheRoot();
    const dir = ensureUnpacked(manifest, (key) => sea.getRawAsset(key), root);
    removeStale(root, manifest.buildId);
    process.env["AISCRUB_APP"] = "1";
    process.env["AISCRUB_APP_DIR"] = dir;
    // aiscrub itself is ES modules; Node 26's require() loads them (no top-level await).
    nodeModule.createRequire(path.join(dir, "package.json"))(`./${manifest.entry}`);
  } catch (err) {
    process.stderr.write(`aiscrub: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 2;
  }
}

main();
