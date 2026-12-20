import { execFile } from "node:child_process";
import { extname } from "node:path";
import { promisify } from "node:util";
import { exiftoolPath } from "exiftool-vendored";

/** `exiftool -listwf` output for ExifTool 13.69, used if asking ExifTool fails. */
const FallbackWritableExtensions =
  "360 3FR 3G2 3GP 3GP2 3GPP AAX AI AIT APNG ARQ ARW AVIF CIFF CR2 CR3 CRM CRW CS1 DCP DNG DR4 DVB EPS EPS2 EPS3 EPSF " +
  "ERF EXIF EXV F4A F4B F4P F4V FFF FLIF GIF GLV GPR HDP HEIC HEIF HIF ICC ICM IIQ IND INDD INDT INSP J2K JNG JP2 JPE " +
  "JPEG JPF JPG JPH JPM JPS JPX JXL JXR LRF LRV M4A M4B M4P M4V MEF MIE MIF3 MNG MOS MOV MP4 MPO MQV MRW MSF3 NEF " +
  "NKSC NRW ORF ORI PBM PDF PEF PGM PNG PPM PS PS2 PS3 PSB PSD PSDT QT RAF RAW RW2 RWL SR2 SRW THM TIF TIFF VRD WDP " +
  "WEBP X3F XMP";

let writable: Promise<Set<string>> | undefined;

/** File extensions ExifTool can write, asked from the vendored ExifTool itself (`-listwf`). */
export function writableExtensions(): Promise<Set<string>> {
  writable ??= (async () => {
    try {
      const bin = await exiftoolPath();
      const { stdout } = await promisify(execFile)(bin, ["-listwf"], { timeout: 30_000 });
      const exts = stdout.replace(/^.*?:/s, "").split(/\s+/).filter(Boolean);
      if (exts.length > 20) return new Set(exts.map((e) => e.toUpperCase()));
    } catch {
      /* fall through */
    }
    return new Set(FallbackWritableExtensions.split(" "));
  })();
  return writable;
}

/**
 * Whether ExifTool can write `file`. Decided by the file name's extension, or,
 * for a file with no extension, by the type ExifTool detected (`File:FileTypeExtension`).
 */
export async function isWritable(file: string, detectedExtension?: string): Promise<boolean> {
  const ext = (extname(file).slice(1) || detectedExtension || "").toUpperCase();
  return ext !== "" && (await writableExtensions()).has(ext);
}

/** Extensions that name the same format. */
const SameFormat: Record<string, string> = { JPEG: "JPG", JPE: "JPG", TIF: "TIFF", HEIF: "HEIC", HIF: "HEIC", QT: "MOV", M4V: "MP4" };
const norm = (e: string) => SameFormat[e.toUpperCase()] ?? e.toUpperCase();

/**
 * When a file's name says one format but its content is another (a JPEG saved
 * as .png is common with downloads), returns the real extension, e.g. "jpg".
 */
export function mismatchedExtension(file: string, detectedExtension: string | undefined): string | undefined {
  const ext = extname(file).slice(1);
  if (!ext || !detectedExtension) return undefined;
  return norm(ext) === norm(detectedExtension) ? undefined : detectedExtension.toLowerCase();
}

/**
 * ExifTool deletes C2PA (`-JUMBF:all=`) only from JPEG, PNG, WebP, GIF,
 * TIFF-based and QuickTime-based files (ExifTool docs, Jpeg2000 tags page).
 * Keyed by ExifTool's File:FileType value.
 */
const C2paDeletableFileTypes = new Set([
  "JPEG", "PNG", "APNG", "WEBP", "GIF",
  // TIFF-based
  "TIFF", "DNG", "CR2", "NEF", "NRW", "ARW", "SR2", "SRF", "ORF", "PEF", "RW2", "RWL", "ERF", "3FR", "DCR", "K25",
  "KDC", "MEF", "MOS", "IIQ", "SRW",
  // QuickTime-based
  "MP4", "MOV", "M4A", "M4V", "M4B", "HEIC", "HEIF", "AVIF", "3GP", "3G2", "CR3", "CRM", "MQV",
]);

export function c2paDeletable(fileType: string | undefined): boolean {
  return fileType != null && C2paDeletableFileTypes.has(fileType.toUpperCase());
}

/** Format-specific caveats shown with scan/clean results. */
export function formatNotes(fileType: string | undefined, writable: boolean): string[] {
  const notes: string[] = [];
  const ft = (fileType ?? "").toUpperCase();
  if (!writable) {
    notes.push("ExifTool can read but not write this format: scan only, nothing can be removed with this tool.");
  }
  if (ft === "PDF") {
    notes.push(
      "PDF: ExifTool saves edits as an incremental update, so removed metadata stays recoverable inside the file. " +
        "Rewrite the PDF afterwards (for example `qpdf in.pdf out.pdf`) to drop it for good.",
    );
  }
  if (["DOCX", "XLSX", "PPTX", "DOCM", "XLSM", "PPTM"].includes(ft)) {
    notes.push("Office documents are read-only to ExifTool: remove properties in the Office app (File > Info > Inspect Document).");
  }
  return notes;
}

export const PixelWatermarkNote =
  "Metadata only: watermarks embedded in the pixels or audio themselves (SynthID, Stable Signature, Meta Video Seal, " +
  "and similar) are not metadata and are not detected or removed by this tool.";
