/**
 * Fallback for audio/video formats without a built-in cleaner (AIFF, WMA/WMV, FLV, MPEG-TS, ...):
 * remux with ffmpeg, copying the audio/video streams unchanged and dropping all metadata tags.
 * ffmpeg cannot remove single tags reliably across formats, so this removes every tag; the notes
 * say so.
 *
 * Which ffmpeg: the one named in the config, else one installed on the computer (Homebrew, PATH:
 * usually the newest, with security fixes), else the copy bundled through the ffmpeg-static
 * package, used only when its SHA-256 matches the pinned release file (src/pins.ts).
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { access, chmod, constants, rename, rm, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, delimiter, dirname, extname, join } from "node:path";
import { promisify } from "node:util";
import { FfmpegPins, platformKey } from "../pins.js";
import type { CleanOutcome, CleanRequest, FormatHandler } from "./types.js";

const run = promisify(execFile);

export type FfmpegSource = "config" | "system" | "bundled";

export interface FfmpegInfo {
  path: string;
  source: FfmpegSource;
}

/** What happened to the bundled ffmpeg, for messages. */
export interface BundledFfmpegStatus {
  path?: string;
  /** "ok": matches the pin; "mismatch": present but not the pinned file; "missing": not installed; "unpinned": no pin for this platform. */
  state: "ok" | "mismatch" | "missing" | "unpinned";
  version?: string;
  sha256?: string;
}

async function isExecutable(p: string): Promise<boolean> {
  try {
    await access(p, constants.X_OK);
    return (await stat(p)).isFile();
  } catch {
    return false;
  }
}

/** How to install a current ffmpeg on this system, as a short phrase for messages. */
export function ffmpegInstallHint(platform: NodeJS.Platform = process.platform): string {
  if (platform === "darwin") return "`brew install ffmpeg`";
  if (platform === "win32") return "`winget install ffmpeg`";
  if (platform === "linux") return "Debian/Ubuntu: `sudo apt install ffmpeg`; Fedora: `sudo dnf install ffmpeg-free`";
  return "your system's package manager";
}

export async function sha256File(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

/** ffmpeg installed on the computer: PATH, then the Homebrew folders on macOS. */
export async function systemFfmpeg(): Promise<string | undefined> {
  const names = process.platform === "win32" ? ["ffmpeg.exe", "ffmpeg"] : ["ffmpeg"];
  const candidates = (process.env["PATH"] ?? "").split(delimiter).filter(Boolean).flatMap((d) => names.map((n) => join(d, n)));
  if (process.platform === "darwin") candidates.push("/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg");
  for (const c of candidates) if (await isExecutable(c)) return c;
  return undefined;
}

const bundledChecks = new Map<string, Promise<BundledFfmpegStatus>>();

/** The ffmpeg that came with the ffmpeg-static package, and whether it is the pinned release file. */
export function bundledFfmpeg(): Promise<BundledFfmpegStatus> {
  let path: string | undefined;
  try {
    const p = createRequire(import.meta.url)("ffmpeg-static") as string | null;
    path = p ?? undefined;
  } catch {
    path = undefined;
  }
  const key = path ?? "";
  let check = bundledChecks.get(key);
  if (!check) {
    check = (async (): Promise<BundledFfmpegStatus> => {
      if (!path || !(await isExecutable(path))) return { state: "missing" };
      const pin = FfmpegPins[platformKey()];
      const sha256 = await sha256File(path).catch(() => undefined);
      if (!pin) return { path, state: "unpinned", sha256 };
      return sha256 === pin.sha256 ? { path, state: "ok", version: pin.version, sha256 } : { path, state: "mismatch", sha256 };
    })();
    bundledChecks.set(key, check);
  }
  return check;
}

/** Finds the ffmpeg to use: the given path, else the computer's own, else the bundled one. */
export async function locateFfmpeg(explicit?: string): Promise<FfmpegInfo | undefined> {
  if (explicit) return (await isExecutable(explicit)) ? { path: explicit, source: "config" } : undefined;
  const sys = await systemFfmpeg();
  if (sys) return { path: sys, source: "system" };
  const b = await bundledFfmpeg();
  return b.state === "ok" && b.path ? { path: b.path, source: "bundled" } : undefined;
}

/** Path of the ffmpeg to use (see locateFfmpeg). */
export async function findFfmpeg(explicit?: string): Promise<string | undefined> {
  return (await locateFfmpeg(explicit))?.path;
}

/** `ffmpeg -version`'s version word, e.g. "7.1.1" or "6.1.1-tessus". */
export async function ffmpegVersion(ffmpeg: string): Promise<string | undefined> {
  try {
    const { stdout } = await run(ffmpeg, ["-hide_banner", "-version"], { timeout: 15_000 });
    return /ffmpeg version (\S+)/.exec(stdout)?.[1];
  } catch {
    return undefined;
  }
}

export const FfmpegExtensions = new Set(["aiff", "aif", "aifc", "wma", "wmv", "asf", "flv", "mpg", "mpeg", "ts", "m2ts", "mts", "wv", "ogg", "oga", "ogv", "opus", "mkv", "mka", "webm", "wav", "avi"]);
/** Extensions ffmpeg is the only cleaner for (the rest have a built-in cleaner and use ffmpeg only as a fallback). */
export const FfmpegOnlyExtensions = new Set(["aiff", "aif", "aifc", "wma", "wmv", "asf", "flv", "mpg", "mpeg", "ts", "m2ts", "mts", "wv"]);

export async function ffmpegStrip(file: string, ffmpeg: string): Promise<CleanOutcome> {
  const ext = extname(file);
  const tmp = join(dirname(file), `.${basename(file, ext)}.aiscrub-${process.pid}-${Date.now()}${ext}`);
  try {
    await run(
      ffmpeg,
      [
        // "file:" makes ffmpeg read both names as plain files: without it, a name like
        // "concat:x.ogg" or "http:..." would be taken as one of ffmpeg's protocols.
        "-nostdin", "-v", "error", "-y", "-i", `file:${file}`,
        "-map", "0", "-c", "copy",
        "-map_metadata", "-1", "-map_metadata:s", "-1", "-map_chapters", "-1",
        "-fflags", "+bitexact", "-flags:v", "+bitexact", "-flags:a", "+bitexact",
        ...(/^\.(aiff?|aifc)$/i.test(ext) ? ["-write_id3v2", "0"] : []),
        `file:${tmp}`,
      ],
      { timeout: 30 * 60_000, maxBuffer: 4 * 1024 * 1024 },
    );
    await chmod(tmp, (await stat(file)).mode & 0o7777);
    await rename(tmp, file);
  } catch (err) {
    await rm(tmp, { force: true });
    const msg = (err as { stderr?: string }).stderr?.trim() || (err as Error).message;
    throw new Error(`ffmpeg could not rewrite the file: ${msg.split("\n").slice(-3).join(" ")}`);
  }
  return {
    actions: ["removed all metadata tags with ffmpeg (audio/video copied unchanged)"],
    notes: ["ffmpeg removes every metadata tag in this format, not only the AI ones."],
  };
}

export const ffmpegHandler: FormatHandler = {
  id: "ffmpeg",
  label: "ffmpeg",
  handles: (ext) => FfmpegOnlyExtensions.has(ext),
  clean: (file: string, req: CleanRequest) => {
    if (!req.ffmpegPath) return Promise.reject(new Error("ffmpeg is not installed"));
    return ffmpegStrip(file, req.ffmpegPath);
  },
};
