import { archiveHandler } from "./archive.js";
import { flacHandler, mp3Handler } from "./audio.js";
import { documentHandler } from "./documents.js";
import { ffmpegHandler } from "./ffmpeg.js";
import { markupHandler } from "./markup.js";
import { matroskaHandler } from "./matroska.js";
import { oggHandler } from "./ogg.js";
import { riffHandler } from "./riff.js";
import type { FormatHandler } from "./types.js";

/** Cleaners for formats ExifTool cannot write, in lookup order. */
export const Handlers: FormatHandler[] = [documentHandler, mp3Handler, flacHandler, oggHandler, riffHandler, matroskaHandler, markupHandler, archiveHandler, ffmpegHandler];

export function handlerFor(ext: string | undefined, opts: { ffmpeg?: boolean; archives?: boolean } = {}): FormatHandler | undefined {
  if (!ext) return undefined;
  const e = ext.toLowerCase();
  return Handlers.find((h) => h.handles(e) && (h.id !== "ffmpeg" || opts.ffmpeg) && (h.id !== "archive" || opts.archives));
}

/** Tag groups (family 0) that come from these cleaners' own readers, not from ExifTool. */
export const HandlerGroups = new Set(["OOXML", "ODF", "EPUB", "SVG", "HTML", "ID3", "FLAC", "OGG", "RIFF-INFO", "MKV", "ZIP"]);

export type { FormatHandler, CleanRequest, CleanOutcome, ExtraContext } from "./types.js";
export { UnsupportedLayout } from "./types.js";
export { bundledFfmpeg, ffmpegStrip, ffmpegVersion, FfmpegExtensions, FfmpegOnlyExtensions, findFfmpeg, locateFfmpeg, sha256File, systemFfmpeg } from "./ffmpeg.js";
export type { BundledFfmpegStatus, FfmpegInfo, FfmpegSource } from "./ffmpeg.js";
export { archiveDepth, currentArchiveDepth, extractMember, loadArchive, members, MaxArchiveDepth, MemberSep, tempDir } from "./archive.js";
