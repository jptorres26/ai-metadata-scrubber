/**
 * Structural check for Office Open XML files (Word, Excel, PowerPoint).
 *
 * AI chat tools hand out Office files that a script built (python-docx, openpyxl, python-pptx,
 * the "docx" and "pptxgenjs" npm packages, ...), not files saved by Office. Such files usually
 * carry no AI label at all, but how they are put together differs from what Office writes.
 * This reads the ZIP structure directly (no ExifTool, no Archive::Zip) and reports those traits.
 */
import { open } from "node:fs/promises";
import { inflateRawSync } from "node:zlib";

/** Office Open XML extensions (OpenDocument files are a different format and are not checked). */
export const OfficeExtensions = new Set([
  "docx", "docm", "dotx", "dotm",
  "xlsx", "xlsm", "xltx", "xltm",
  "pptx", "pptm", "potx", "potm", "ppsx", "ppsm",
]);

/** Names that code libraries (not office apps) write into the properties. */
export const OfficeLibraryPattern =
  /\b(python-docx|python-pptx|openpyxl|xlsxwriter|docx4j|apache poi|officegen|pptxgenjs|sheetjs|exceljs|phpword|phpspreadsheet|phpexcel|closedxml|epplus|npoi|openxml sdk|docxtemplater|aspose|syncfusion|spire\.(doc|xls|presentation)|un-named)\b/i;

/** Application names that real office apps write into docProps/app.xml. */
const OfficeAppPattern = /^(microsoft (office )?(word|excel|powerpoint)|microsoft macintosh (word|excel|powerpoint)|libreoffice|openoffice|neooffice|wps office|kingsoft|onlyoffice|google|apple|pages|numbers|keynote)/i;

export interface ZipEntry {
  name: string;
  /** DOS date/time as stored (local time, 2-second resolution). */
  modified: { year: number; month: number; day: number; hour: number; minute: number; second: number };
  method: number;
  compressedSize: number;
  localOffset: number;
}

export interface OfficeStructure {
  /** Parts in the order they are stored in the file. */
  entries: ZipEntry[];
  application?: string;
  /** Text of selected docProps fields that were present. */
  properties: Record<string, string>;
  coreHasFields: boolean;
}

export interface OfficeVerdict {
  /** True when the file looks built by a program rather than saved by an office app. */
  builtByProgram: boolean;
  /** Plain-language reasons, for display. */
  reasons: string[];
}

const MaxScan = 66_000; // end-of-central-directory record + max comment
const MaxPart = 1_000_000;

/** Read the ZIP layout and the docProps parts. Returns undefined for anything that is not a readable ZIP. */
export async function readOfficeStructure(file: string): Promise<OfficeStructure | undefined> {
  const fh = await open(file, "r");
  try {
    const { size } = await fh.stat();
    if (size < 22) return undefined;
    const tailLen = Math.min(size, MaxScan);
    const tail = Buffer.alloc(tailLen);
    await fh.read(tail, 0, tailLen, size - tailLen);
    let eocd = -1;
    for (let i = tailLen - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === 0x06054b50) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) return undefined;
    const count = tail.readUInt16LE(eocd + 10);
    const cdSize = tail.readUInt32LE(eocd + 12);
    const cdOffset = tail.readUInt32LE(eocd + 16);
    if (cdOffset === 0xffffffff || cdSize > 50_000_000 || cdOffset + cdSize > size) return undefined; // ZIP64 or damaged
    const cd = Buffer.alloc(cdSize);
    await fh.read(cd, 0, cdSize, cdOffset);
    const entries: ZipEntry[] = [];
    let p = 0;
    for (let n = 0; n < count && p + 46 <= cd.length; n++) {
      if (cd.readUInt32LE(p) !== 0x02014b50) return undefined;
      const method = cd.readUInt16LE(p + 10);
      const time = cd.readUInt16LE(p + 12);
      const date = cd.readUInt16LE(p + 14);
      const compressedSize = cd.readUInt32LE(p + 20);
      const nameLen = cd.readUInt16LE(p + 28);
      const extraLen = cd.readUInt16LE(p + 30);
      const commentLen = cd.readUInt16LE(p + 32);
      const localOffset = cd.readUInt32LE(p + 42);
      const name = cd.toString("utf8", p + 46, p + 46 + nameLen);
      entries.push({
        name,
        method,
        compressedSize,
        localOffset,
        modified: {
          year: 1980 + (date >> 9),
          month: (date >> 5) & 0xf,
          day: date & 0x1f,
          hour: time >> 11,
          minute: (time >> 5) & 0x3f,
          second: (time & 0x1f) * 2,
        },
      });
      p += 46 + nameLen + extraLen + commentLen;
    }
    entries.sort((a, b) => a.localOffset - b.localOffset);

    const readPart = async (name: string): Promise<string | undefined> => {
      const e = entries.find((x) => x.name === name);
      if (!e || e.compressedSize > MaxPart || (e.method !== 0 && e.method !== 8)) return undefined;
      const head = Buffer.alloc(30);
      await fh.read(head, 0, 30, e.localOffset);
      if (head.readUInt32LE(0) !== 0x04034b50) return undefined;
      const start = e.localOffset + 30 + head.readUInt16LE(26) + head.readUInt16LE(28);
      const data = Buffer.alloc(e.compressedSize);
      await fh.read(data, 0, e.compressedSize, start);
      try {
        return (e.method === 8 ? inflateRawSync(data) : data).toString("utf8");
      } catch {
        return undefined;
      }
    };

    const core = (await readPart("docProps/core.xml")) ?? "";
    const app = (await readPart("docProps/app.xml")) ?? "";
    const field = (xml: string, tag: string) => {
      const m = new RegExp(`<(?:[\\w-]+:)?${tag}(?:\\s[^<>]*)?>([^<]*)</(?:[\\w-]+:)?${tag}>`, "i").exec(xml);
      return m ? decodeXml(m[1]!).trim() : undefined;
    };
    const properties: Record<string, string> = {};
    for (const [label, xml, tag] of [
      ["Application", app, "Application"],
      ["Company", app, "Company"],
      ["Creator", core, "creator"],
      ["LastModifiedBy", core, "lastModifiedBy"],
      ["Description", core, "description"],
      ["Title", core, "title"],
      ["Keywords", core, "keywords"],
      ["Created", core, "created"],
    ] as const) {
      const v = field(xml, tag);
      if (v) properties[label] = v;
    }
    // Any element inside <cp:coreProperties> with content or attributes counts as a field.
    const coreBody = corePropertiesBody(core);
    return { entries, application: properties["Application"], properties, coreHasFields: /<[\w:-]+[\s>]/.test(coreBody) };
  } finally {
    await fh.close();
  }
}

function decodeXml(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&amp;/g, "&");
}

/** Decide whether the structure points to a program rather than an office app. */
export function judgeOfficeStructure(s: OfficeStructure): OfficeVerdict {
  const reasons: string[] = [];
  let strong = false;

  for (const [k, v] of Object.entries(s.properties)) {
    const m = OfficeLibraryPattern.exec(v);
    if (m) {
      reasons.push(`the ${k} property names the code library "${m[0]}"`);
      strong = true;
    }
  }

  const realApp = s.application !== undefined && OfficeAppPattern.test(s.application);
  const claimsMicrosoft = s.application !== undefined && /^microsoft/i.test(s.application);
  const traits: string[] = [];
  if (!s.application) traits.push("no application name is recorded");
  if (!s.coreHasFields) traits.push("the document properties are completely empty (no author, title or dates)");
  const first = s.entries[0]?.name;
  if (first && first !== "[Content_Types].xml") traits.push(`the first part stored is "${first}", not "[Content_Types].xml" as Microsoft Office writes it`);
  const dated = s.entries.filter((e) => e.modified.year > 1980);
  if (claimsMicrosoft && dated.length === s.entries.length && s.entries.length > 0) {
    traits.push("every part carries a real timestamp, which Microsoft Office does not write");
  }

  // An office app that names itself is trusted unless it claims to be Microsoft Office and the
  // layout says otherwise (some libraries write "Microsoft Excel" as the application name).
  if (realApp && !(claimsMicrosoft && traits.length >= 2)) return { builtByProgram: strong, reasons };
  if (traits.length >= 2) reasons.push(...traits);
  return { builtByProgram: strong || traits.length >= 2, reasons };
}

/**
 * What is inside <cp:coreProperties> ... </cp:coreProperties>: from the first start tag to the
 * last end tag, in one pass (a single regex for this takes minutes on a crafted core.xml).
 */
function corePropertiesBody(core: string): string {
  const open = /<(?:\w+:)?coreProperties[^<>]*>/i.exec(core);
  if (!open) return "";
  const from = open.index + open[0].length;
  let to = -1;
  for (const m of core.slice(from).matchAll(/<\/(?:\w+:)?coreProperties>/gi)) to = from + m.index!;
  return to < 0 ? "" : core.slice(from, to);
}
