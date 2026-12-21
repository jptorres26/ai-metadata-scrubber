/**
 * `aiscrub doctor`: checks every piece aiscrub runs on (Node, ExifTool, Perl, ffmpeg, the C2PA
 * reader) and says where each came from, so a missing or tampered piece is never silent.
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { exiftoolPath } from "exiftool-vendored";
import type { ScrubberOptions } from "./config.js";
import { toolVersion } from "./evidence.js";
import { loadC2pa } from "./formats/c2pa.js";
import { bundledFfmpeg, ffmpegInstallHint, ffmpegVersion, sha256File, systemFfmpeg } from "./formats/ffmpeg.js";
import { C2paPins, FfmpegPins, platformKey } from "./pins.js";
import { bold, dim, green, red, yellow } from "./report.js";
import { Scrubber } from "./scrubber.js";

const run = promisify(execFile);

export type CheckStatus = "ok" | "warn" | "error";

export interface Check {
  name: string;
  status: CheckStatus;
  version?: string;
  path?: string;
  /** Where it came from: "bundled", "system", "config", "standalone app"... */
  source?: string;
  detail: string;
}

export interface DoctorReport {
  aiscrub: string;
  platform: string;
  app: boolean;
  checks: Check[];
  /** True when nothing is in error. */
  ok: boolean;
}

/** Compares the leading numbers of two version strings ("7.0.2" vs "6.1.1-3ubuntu5"). */
export function compareVersions(a: string, b: string): number {
  const nums = (v: string) => (/^n?(\d+(?:\.\d+)*)/.exec(v)?.[1] ?? "0").split(".").map(Number);
  const x = nums(a), y = nums(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

export const isApp = (): boolean => process.env["AISCRUB_APP"] === "1";

async function perlCheck(): Promise<Check> {
  if (process.platform === "win32") {
    return { name: "Perl", status: "ok", source: "bundled", detail: "Windows uses the exiftool.exe that comes with exiftool-vendored, which includes its own Perl." };
  }
  // exiftool-vendored runs /usr/bin/perl when it exists, else the first perl on PATH.
  let perl: string | undefined = existsSync("/usr/bin/perl") ? "/usr/bin/perl" : undefined;
  if (!perl) {
    try {
      perl = (await run("sh", ["-c", "command -v perl"], { timeout: 10_000 })).stdout.trim() || undefined;
    } catch {
      perl = undefined;
    }
  }
  if (!perl) {
    return {
      name: "Perl",
      status: "error",
      detail:
        "Perl was not found. ExifTool is a Perl program, so nothing can be scanned. macOS includes it at /usr/bin/perl; " +
        "on Linux install the perl package (Debian/Ubuntu: `sudo apt install perl`).",
    };
  }
  let version: string | undefined;
  try {
    version = (await run(perl, ["-e", "print $^V"], { timeout: 10_000 })).stdout.trim().replace(/^v/, "");
  } catch {
    return { name: "Perl", status: "error", path: perl, source: "system", detail: "Perl is there but would not run." };
  }
  return { name: "Perl", status: "ok", version, path: perl, source: "system", detail: "Runs ExifTool. Comes with macOS and almost every Linux system." };
}

async function exiftoolCheck(options: ScrubberOptions): Promise<Check> {
  let s: Scrubber | undefined;
  const path = options.exiftoolPath ?? (await exiftoolPath().catch(() => undefined));
  try {
    s = await Scrubber.create({ ...options, formatCleaners: false });
    const version = await s.exiftoolVersion();
    return { name: "ExifTool", status: "ok", version, path, source: options.exiftoolPath ? "config" : "bundled", detail: "Reads and writes metadata (bundled by exiftool-vendored)." };
  } catch (err) {
    return { name: "ExifTool", status: "error", path, detail: `ExifTool would not start: ${err instanceof Error ? err.message : String(err)}` };
  } finally {
    await s?.end().catch(() => {});
  }
}

async function ffmpegCheck(options: ScrubberOptions): Promise<Check> {
  const pin = FfmpegPins[platformKey()];
  const bundled = await bundledFfmpeg();
  const bundledText =
    bundled.state === "ok" ? `bundled ffmpeg ${bundled.version} is ready as a backup`
    : bundled.state === "mismatch" ? "the bundled ffmpeg does NOT match its pinned SHA-256, so it is not used (reinstall: `npm ci`)"
    : bundled.state === "unpinned" ? `no bundled ffmpeg is pinned for ${platformKey()}, so it is not used`
    : "no bundled ffmpeg";
  if (options.formatCleaners === false) {
    return { name: "ffmpeg", status: "ok", detail: "Not used: formatCleaners is off in the config." };
  }
  if (options.ffmpegPath) {
    const version = await ffmpegVersion(options.ffmpegPath);
    return version
      ? { name: "ffmpeg", status: "ok", version, path: options.ffmpegPath, source: "config", detail: "Set by ffmpegPath in the config." }
      : { name: "ffmpeg", status: "error", path: options.ffmpegPath, source: "config", detail: "ffmpegPath in the config does not run." };
  }
  const sys = await systemFfmpeg();
  const sysVersion = sys ? await ffmpegVersion(sys) : undefined;
  if (sys && sysVersion) {
    const newer = bundled.state === "ok" && bundled.version && compareVersions(bundled.version, sysVersion) > 0;
    return {
      name: "ffmpeg",
      status: "ok",
      version: sysVersion,
      path: sys,
      source: "system",
      detail: `Installed on this computer, so it is used first; ${bundledText}.` + (newer ? ` The bundled copy is newer here; to use it, set ffmpegPath to ${bundled.path}.` : ""),
    };
  }
  if (bundled.state === "ok" && bundled.path) {
    const version = (await ffmpegVersion(bundled.path)) ?? pin?.version;
    if (!version) return { name: "ffmpeg", status: "error", path: bundled.path, source: "bundled", detail: "The bundled ffmpeg matches its pin but would not run." };
    return {
      name: "ffmpeg",
      status: "warn",
      version,
      path: bundled.path,
      source: "bundled",
      detail:
        `Using the bundled copy (SHA-256 checked). It is an older release, so for the latest security fixes ` +
        `install ffmpeg (${ffmpegInstallHint()}); it is then used automatically.${sys ? ` (${sys} is there but would not run.)` : ""}`,
    };
  }
  return {
    name: "ffmpeg",
    status: "error",
    detail: `No usable ffmpeg: ${bundledText}. Audio/video formats such as AIFF, WMA and MPEG-TS can't be cleaned. Install ffmpeg (${ffmpegInstallHint()}).`,
  };
}

async function c2paCheck(): Promise<Check> {
  const req = createRequire(import.meta.url);
  let pkgDir: string | undefined;
  let version: string | undefined;
  try {
    pkgDir = dirname(dirname(req.resolve("@contentauth/c2pa-node")));
    version = (JSON.parse(await readFile(join(pkgDir, "package.json"), "utf8")) as { version?: string }).version;
  } catch {
    pkgDir = undefined;
  }
  if (!pkgDir) return { name: "C2PA reader", status: "error", detail: "@contentauth/c2pa-node is not installed (run `npm ci`). Content Credentials are still found and removed by ExifTool, with less detail." };
  const override = process.env["C2PA_LIBRARY_PATH"];
  const lib = override ?? join(pkgDir, "dist", "index.node");
  const loaded = await loadC2pa();
  if (!loaded) {
    return { name: "C2PA reader", status: "error", version, path: lib, detail: "The native library would not load (run `npm ci`). Content Credentials are still found and removed by ExifTool, with less detail." };
  }
  const pin = C2paPins[platformKey()];
  const sha = await sha256File(lib).catch(() => undefined);
  if (pin && sha === pin.sha256 && version === pin.version) {
    return { name: "C2PA reader", status: "ok", version, path: lib, source: "bundled", detail: "Content Credentials (C2PA) details from the CAI library; native library matches its pinned SHA-256." };
  }
  return {
    name: "C2PA reader",
    status: "warn",
    version,
    path: lib,
    source: override ? "C2PA_LIBRARY_PATH" : "bundled",
    detail: pin
      ? "Loaded, but the native library is not the pinned release file (built from source, or changed). Reinstall with `npm ci` if you didn't build it yourself."
      : `Loaded; no pin for ${platformKey()}.`,
  };
}

function nodeCheck(): Check {
  const major = Number(process.versions.node.split(".")[0]);
  const app = isApp();
  return {
    name: "Node.js",
    status: major >= 22 ? "ok" : "error",
    version: process.versions.node,
    path: process.execPath,
    source: app ? "standalone app" : "system",
    detail: app ? "Built into this standalone app." : major >= 22 ? "Runs aiscrub." : "aiscrub needs Node 22 or newer.",
  };
}

function appCheck(): Check | undefined {
  if (!isApp()) return undefined;
  const dir = process.env["AISCRUB_APP_DIR"];
  return { name: "App files", status: dir ? "ok" : "warn", path: dir, source: "standalone app", detail: "Unpacked once from the app and checked (SHA-256); delete the folder to unpack again." };
}

export async function runDoctor(options: ScrubberOptions = {}): Promise<DoctorReport> {
  const [perl, exiftool, ffmpeg, c2pa] = await Promise.all([perlCheck(), exiftoolCheck(options), ffmpegCheck(options), c2paCheck()]);
  const checks = [nodeCheck(), exiftool, perl, ffmpeg, c2pa, appCheck()].filter((c): c is Check => !!c);
  return { aiscrub: await toolVersion(), platform: platformKey(), app: isApp(), checks, ok: checks.every((c) => c.status !== "error") };
}

export function formatDoctor(r: DoctorReport): string {
  const mark = { ok: green("✓"), warn: yellow("!"), error: red("✗") };
  const lines = [bold(`aiscrub ${r.aiscrub} on ${r.platform}${r.app ? " (standalone app)" : ""}`), ""];
  for (const c of r.checks) {
    const head = [c.name, c.version, c.source ? dim(`(${c.source})`) : undefined].filter(Boolean).join(" ");
    lines.push(`${mark[c.status]} ${head}`);
    if (c.path) lines.push(`    ${dim(c.path)}`);
    lines.push(`    ${c.detail}`);
  }
  lines.push("", r.ok ? green("Everything aiscrub needs is working.") : red("Something aiscrub needs is missing: see the ✗ lines above."));
  return lines.join("\n") + "\n";
}
