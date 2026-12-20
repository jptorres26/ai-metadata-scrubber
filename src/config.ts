import { readFile } from "node:fs/promises";
import { DefaultBackupSuffix } from "./backup.js";
import type { Confidence, Rule } from "./rules/types.js";

export interface ScrubberOptions {
  /** Categories to act on. Default: all (built-in plus any custom rule categories). */
  categories?: string[];
  /** Ignore findings below this confidence. Default "low" (everything). */
  minConfidence?: Confidence;
  /** Built-in or custom rule ids to turn off. */
  disableRules?: string[];
  /** Extra rules, same shape as the built-in ones. */
  rules?: Rule[];
  /** Extra PNG text keywords to make deletable: keyword -> ExifTool tag name. */
  pngKeywords?: Record<string, string>;
  /** Backup file suffix. Default ".aiscrub.bak". */
  backupSuffix?: string;
  /** Tags kept by strip-all. Default ["Orientation", "ICC_Profile"]. */
  keep?: string[];
  /** Keep the file's modification date when writing (ExifTool -P). Default true. */
  preserveFileDate?: boolean;
  /** Compare an image-data hash before and after writing, and roll back if pixels changed. Default true. */
  verifyPixels?: boolean;
  /** Files processed at once. Default 4. */
  concurrency?: number;
  /** Path to the ExifTool binary to use instead of the vendored one. */
  exiftoolPath?: string;
  /**
   * Use the built-in cleaners for formats ExifTool cannot write (Office, OpenDocument, EPUB, MP3,
   * FLAC, Ogg/Opus, WAV/AVI, MKV/WebM, SVG, HTML). Default true.
   */
  formatCleaners?: boolean;
  /** After cleaning a PDF, rewrite it so the removed metadata is gone for good, not just hidden. Default true. */
  purgePdf?: boolean;
  /** Read Content Credentials (C2PA) in detail with the official CAI library, when it is installed. Default true. */
  c2paDetails?: boolean;
  /** Look inside .zip archives and clean the files in them. Default true. */
  scanArchives?: boolean;
  /** ffmpeg to use for audio/video formats without a built-in cleaner (AIFF, ...). Default: one installed on the computer (PATH, Homebrew), else the bundled copy if it matches its pinned SHA-256. */
  ffmpegPath?: string;
}

export const Defaults = {
  minConfidence: "low" as Confidence,
  backupSuffix: DefaultBackupSuffix,
  keep: ["Orientation", "ICC_Profile"],
  preserveFileDate: true,
  verifyPixels: true,
  concurrency: 4,
  formatCleaners: true,
  purgePdf: true,
  c2paDetails: true,
  scanArchives: true,
};

const Confidences = ["low", "medium", "high"];
const TagRefRE = /^[A-Za-z0-9_-]+(?::[A-Za-z0-9_-]+)*$/;

/** Throws with a readable message if `o` is not a valid options object. */
export function validateOptions(o: ScrubberOptions, source = "options"): ScrubberOptions {
  const fail = (msg: string): never => {
    throw new Error(`${source}: ${msg}`);
  };
  if (o.minConfidence && !Confidences.includes(o.minConfidence)) fail(`minConfidence must be one of ${Confidences.join(", ")}`);
  if (o.keep) for (const k of o.keep) if (!TagRefRE.test(k)) fail(`keep: invalid tag name ${JSON.stringify(k)}`);
  if (o.backupSuffix != null && !/^\.[\w.-]+$/.test(o.backupSuffix)) fail("backupSuffix must start with '.' and contain only letters, digits, '.', '_' or '-'");
  if (o.concurrency != null && !(Number.isInteger(o.concurrency) && o.concurrency >= 1 && o.concurrency <= 64)) fail("concurrency must be an integer from 1 to 64");
  for (const k of ["formatCleaners", "purgePdf", "c2paDetails", "scanArchives", "preserveFileDate", "verifyPixels"] as const) {
    if (o[k] != null && typeof o[k] !== "boolean") fail(`${k} must be true or false`);
  }
  if (o.ffmpegPath != null && (typeof o.ffmpegPath !== "string" || !o.ffmpegPath)) fail("ffmpegPath must be a path");
  for (const r of o.rules ?? []) {
    if (!r.id || !r.category || !r.match?.tag) fail(`custom rule needs id, category and match.tag: ${JSON.stringify(r)}`);
    if (!Confidences.includes(r.confidence)) fail(`rule ${r.id}: confidence must be one of ${Confidences.join(", ")}`);
    if (!["tag", "group", "list-item", "none"].includes(r.removal)) fail(`rule ${r.id}: removal must be tag, group, list-item or none`);
    if (r.removal === "group" && !(r.removeGroup && TagRefRE.test(r.removeGroup.replace(/:all$/i, "")))) fail(`rule ${r.id}: removal "group" needs removeGroup like "JUMBF:all"`);
  }
  return o;
}

/** Load a JSON config file (e.g. aiscrub.config.json). */
export async function loadConfigFile(path: string): Promise<ScrubberOptions> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (err) {
    throw new Error(`Cannot read config ${path}: ${(err as Error).message}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new Error(`Config ${path} is not valid JSON: ${(err as Error).message}`);
  }
  if (typeof parsed !== "object" || parsed == null || Array.isArray(parsed)) throw new Error(`Config ${path} must be a JSON object`);
  return validateOptions(parsed as ScrubberOptions, path);
}

/** Later sources win; arrays of rules/keywords are combined. */
export function mergeOptions(...sources: (ScrubberOptions | undefined)[]): ScrubberOptions {
  const out: ScrubberOptions = {};
  for (const s of sources) {
    if (!s) continue;
    for (const [k, v] of Object.entries(s)) {
      if (v === undefined) continue;
      if (k === "rules") out.rules = [...(out.rules ?? []), ...(v as Rule[])];
      else if (k === "disableRules") out.disableRules = [...(out.disableRules ?? []), ...(v as string[])];
      else if (k === "pngKeywords") out.pngKeywords = { ...out.pngKeywords, ...(v as Record<string, string>) };
      else (out as Record<string, unknown>)[k] = v;
    }
  }
  return out;
}
