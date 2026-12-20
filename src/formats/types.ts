import type { Finding } from "../scan.js";
import type { CleanOptions, FileCleanResult } from "../scrubber.js";

/**
 * A cleaner for a format ExifTool can read but not write (Office, OpenDocument, EPUB, MP3, FLAC,
 * Ogg, WAV, Matroska, SVG, HTML, ZIP archives), or an extra step for one it can (PDF purge).
 */
export interface FormatHandler {
  id: string;
  /** Plain name for messages, e.g. "Word/Excel/PowerPoint". */
  label: string;
  /** Lower-case extension (from the detected type or the file name). */
  handles(ext: string): boolean;
  /**
   * Metadata ExifTool does not report, as extra tags keyed "Group:Sub:Name" (e.g.
   * "SVG:Comment:1", "EPUB:Meta:generator"). They are matched by the same rules as ExifTool's tags.
   */
  readExtra?(file: string, ctx: ExtraContext): Promise<Record<string, unknown>>;
  /** Remove metadata in place. The caller has already made the backup and re-scans afterwards. */
  clean?(file: string, req: CleanRequest): Promise<CleanOutcome>;
}

export interface ExtraContext {
  /** Lower-case extension the handler was chosen for. */
  ext: string;
  /** ExifTool could not look inside this file (e.g. Archive::Zip is missing): report everything. */
  exiftoolBlind: boolean;
}

export interface CleanRequest {
  /** Lower-case extension the handler was chosen for. */
  ext: string;
  findings: Finding[];
  /** Remove all metadata of this format, not just the findings. */
  stripAll: boolean;
  /** For containers (ZIP archives): cleans one extracted member with the full scrubber. */
  scrubber?: { cleanFile(file: string, opts?: CleanOptions): Promise<FileCleanResult> };
  cleanOptions?: CleanOptions;
  /** ffmpeg to use, when one was found. */
  ffmpegPath?: string;
}

export interface CleanOutcome {
  /** What was removed, in plain words, e.g. "docProps/core.xml: <dc:creator>". */
  actions: string[];
  notes: string[];
}

/** Text values to look for when removing findings by value. */
export function targetValues(findings: Finding[]): Set<string> {
  const out = new Set<string>();
  for (const f of findings) {
    if (f.removal === "none") continue;
    for (const v of f.matchedItems ?? f.values ?? []) {
      const n = normValue(v);
      if (n) out.add(n);
    }
  }
  return out;
}

/** Normalise a value for comparison: collapse whitespace, trim. */
export function normValue(v: string): string {
  return v.replace(/\s+/g, " ").trim();
}

/** Findings of the C2PA category (removal by container, not by value). */
export function hasC2pa(findings: Finding[]): boolean {
  return findings.some((f) => f.category === "c2pa" && f.removal !== "none");
}

/** The file is valid but laid out in a way the built-in cleaner does not handle (ffmpeg may). */
export class UnsupportedLayout extends Error {}
