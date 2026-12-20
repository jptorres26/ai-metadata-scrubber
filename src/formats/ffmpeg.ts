/**
 * Fallback for audio/video formats without a built-in cleaner (AIFF, WMA/WMV, FLV, MPEG-TS, ...):
 * remux with ffmpeg, copying the audio/video streams unchanged and dropping all metadata tags.
 * ffmpeg cannot remove single tags reliably across formats, so this removes every tag; the notes
 * say so. Used only when ffmpeg is installed (macOS: `brew install ffmpeg`).
 */
import { execFile } from "node:child_process";
import { access, chmod, constants, rename, rm, stat } from "node:fs/promises";
import { basename, delimiter, dirname, extname, join } from "node:path";
import { promisify } from "node:util";
import type { CleanOutcome, CleanRequest, FormatHandler } from "./types.js";

const run = promisify(execFile);

/** Finds ffmpeg on PATH (or checks the given path). */
export async function findFfmpeg(explicit?: string): Promise<string | undefined> {
  const names = process.platform === "win32" ? ["ffmpeg.exe", "ffmpeg"] : ["ffmpeg"];
  const candidates = explicit ? [explicit] : (process.env["PATH"] ?? "").split(delimiter).filter(Boolean).flatMap((d) => names.map((n) => join(d, n)));
  if (!explicit && process.platform === "darwin") candidates.push("/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg");
  for (const c of candidates) {
    try {
      await access(c, constants.X_OK);
      return c;
    } catch {
      /* next */
    }
  }
  return undefined;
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
        "-nostdin", "-v", "error", "-y", "-i", file,
        "-map", "0", "-c", "copy",
        "-map_metadata", "-1", "-map_metadata:s", "-1", "-map_chapters", "-1",
        "-fflags", "+bitexact", "-flags:v", "+bitexact", "-flags:a", "+bitexact",
        ...(/^\.(aiff?|aifc)$/i.test(ext) ? ["-write_id3v2", "0"] : []),
        tmp,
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
