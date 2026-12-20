/**
 * PDF purge. ExifTool edits PDFs by appending an incremental update: the removed metadata is no
 * longer shown, but the old objects are still in the file and anyone can recover them. This
 * rewrites the PDF with only the objects that are still in use (via @cantoo/pdf-lib), so the old
 * metadata is gone for good.
 */
import { readFile } from "node:fs/promises";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRef, PDFStream, type PDFObject } from "@cantoo/pdf-lib";
import { writeAtomic } from "./io.js";

export interface PurgeResult {
  purged: boolean;
  /** Objects dropped because nothing referred to them any more. */
  dropped: number;
  notes: string[];
}

const MaxPdf = 1024 * 1024 * 1024;

export interface PurgeOptions {
  /** Also unlink embedded C2PA manifests (files attached with /AFRelationship /C2PA_Manifest). */
  removeC2pa?: boolean;
}

/** Unlink C2PA manifest attachments from the catalog's /AF array and the EmbeddedFiles name tree. */
function unlinkC2pa(doc: PDFDocument): number {
  const ctx = doc.context;
  const isManifest = (o: PDFObject | undefined) => {
    const d = o instanceof PDFRef ? ctx.lookup(o) : o;
    return d instanceof PDFDict && String(d.get(PDFName.of("AFRelationship"))) === "/C2PA_Manifest";
  };
  const manifests = new Set<string>();
  let removed = 0;
  const af = doc.catalog.lookup(PDFName.of("AF"));
  if (af instanceof PDFArray) {
    for (let i = af.size() - 1; i >= 0; i--) {
      const item = af.get(i);
      if (isManifest(item)) {
        manifests.add(String(item));
        af.remove(i);
        removed++;
      }
    }
    if (af.size() === 0) doc.catalog.delete(PDFName.of("AF"));
  }
  // EmbeddedFiles name tree: [name1 ref1 name2 ref2 ...] in /Names, possibly under /Kids.
  const names = doc.catalog.lookup(PDFName.of("Names"));
  const tree = names instanceof PDFDict ? names.lookup(PDFName.of("EmbeddedFiles")) : undefined;
  const prune = (node: PDFObject | undefined) => {
    if (!(node instanceof PDFDict)) return;
    const arr = node.lookup(PDFName.of("Names"));
    if (arr instanceof PDFArray) {
      for (let i = arr.size() - 2; i >= 0; i -= 2) {
        const v = arr.get(i + 1);
        if (manifests.has(String(v)) || isManifest(v)) {
          arr.remove(i + 1);
          arr.remove(i);
        }
      }
    }
    const kids = node.lookup(PDFName.of("Kids"));
    if (kids instanceof PDFArray) for (let i = 0; i < kids.size(); i++) prune(kids.lookup(i));
  };
  prune(tree);
  return removed;
}

/**
 * /Root and /Info as the file's last trailer gives them. pdf-lib merges every trailer it finds,
 * so when an incremental update deleted /Info (as ExifTool does when it removes all document
 * information), pdf-lib would keep the older trailer's /Info and bring the removed values back.
 */
export function finalTrailerRefs(bytes: Buffer): { root?: [number, number]; info?: [number, number] | null } | undefined {
  const tail = bytes.subarray(Math.max(0, bytes.length - 4096)).toString("latin1");
  const sx = [...tail.matchAll(/startxref\s+(\d+)/g)].at(-1);
  if (!sx) return undefined;
  const at = Number(sx[1]);
  if (!Number.isSafeInteger(at) || at >= bytes.length) return undefined;
  const chunk = bytes.subarray(at, Math.min(bytes.length, at + 1_000_000)).toString("latin1");
  let dict: string | undefined;
  if (/^\s*xref\b/.test(chunk)) {
    const t = chunk.indexOf("trailer");
    if (t >= 0) dict = balancedDict(chunk, chunk.indexOf("<<", t));
  } else if (/^\s*\d+\s+\d+\s+obj\b/.test(chunk)) dict = balancedDict(chunk, chunk.indexOf("<<")); // xref stream
  if (dict === undefined) return undefined;
  const ref = (key: string): [number, number] | null => {
    const m = new RegExp(`/${key}\\s+(\\d+)\\s+(\\d+)\\s+R`).exec(dict!);
    return m ? [Number(m[1]), Number(m[2])] : null;
  };
  return { root: ref("Root") ?? undefined, info: ref("Info") };
}

/** The text of the << ... >> dictionary starting at `start` (nested dictionaries included). */
function balancedDict(text: string, start: number): string | undefined {
  if (start < 0) return undefined;
  let depth = 0;
  for (let i = start; i < text.length - 1; i++) {
    if (text[i] === "<" && text[i + 1] === "<") {
      depth++;
      i++;
    } else if (text[i] === ">" && text[i + 1] === ">") {
      depth--;
      i++;
      if (depth === 0) return text.slice(start + 2, i - 1);
    } else if (text[i] === "(") {
      // skip a literal string (may contain << or >>)
      for (let n = 1, j = i + 1; j < text.length; j++) {
        if (text[j] === "\\") j++;
        else if (text[j] === "(") n++;
        else if (text[j] === ")" && --n === 0) {
          i = j;
          break;
        }
      }
    }
  }
  return undefined;
}

export async function purgePdf(file: string, opts: PurgeOptions = {}): Promise<PurgeResult> {
  const bytes = await readFile(file);
  if (bytes.length > MaxPdf) return { purged: false, dropped: 0, notes: ["PDF over 1 GB: not rewritten, so removed metadata may still be recoverable inside it."] };
  const head = bytes.subarray(0, Math.min(bytes.length, 1024)).toString("latin1");
  if (!head.includes("%PDF-")) return { purged: false, dropped: 0, notes: [] };
  // Rewriting a signed PDF would break its signature; an encrypted one can't be rewritten faithfully.
  if (/\/ByteRange\s*\[/.test(bytes.toString("latin1"))) {
    return {
      purged: false,
      dropped: 0,
      notes: ["This PDF is digitally signed, so it was not rewritten (that would break the signature). The removed metadata is hidden but may still be recoverable inside the file."],
    };
  }
  const notRewritten = (why: string): PurgeResult => ({ purged: false, dropped: 0, notes: [`${why} so it was not rewritten: the removed metadata is hidden but may still be recoverable inside the file.`] });
  const trailer = finalTrailerRefs(bytes);
  if (!trailer?.root) return notRewritten("This PDF's structure could not be read reliably,");
  const doc = await quietly(() => PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: true, throwOnInvalidObject: false }));
  const ctx = doc.context;
  if (ctx.trailerInfo.Encrypt) return notRewritten("This PDF is encrypted,");
  ctx.trailerInfo.Root = PDFRef.of(trailer.root[0], trailer.root[1]);
  ctx.trailerInfo.Info = trailer.info ? PDFRef.of(trailer.info[0], trailer.info[1]) : undefined;
  let pagesBefore: number;
  try {
    pagesBefore = doc.getPageCount();
  } catch {
    return notRewritten("This PDF's page tree is damaged,");
  }
  const c2paRemoved = opts.removeC2pa ? unlinkC2pa(doc) : 0;

  // Keep everything reachable from the trailer (Root and Info); drop the rest.
  const reachable = new Set<string>();
  const stack: PDFObject[] = [];
  const visit = (o: PDFObject | undefined) => o && stack.push(o);
  visit(ctx.trailerInfo.Root);
  visit(ctx.trailerInfo.Info);
  while (stack.length) {
    const o = stack.pop()!;
    if (o instanceof PDFRef) {
      const key = o.toString();
      if (reachable.has(key)) continue;
      reachable.add(key);
      visit(ctx.lookup(o));
    } else if (o instanceof PDFDict) {
      for (const [, v] of o.entries()) visit(v);
    } else if (o instanceof PDFArray) {
      for (let i = 0; i < o.size(); i++) visit(o.get(i));
    } else if (o instanceof PDFStream) {
      visit(o.dict);
    }
  }
  let dropped = 0;
  for (const [ref] of ctx.enumerateIndirectObjects()) {
    if (!reachable.has(ref.toString())) {
      ctx.delete(ref);
      dropped++;
    }
  }
  const out = Buffer.from(await quietly(() => doc.save({ useObjectStreams: false, updateFieldAppearances: false })));

  // Must read back with the same pages before it replaces the file.
  const check = await quietly(() => PDFDocument.load(out, { updateMetadata: false }));
  if (check.getPageCount() !== pagesBefore) throw new Error(`rewritten PDF has ${check.getPageCount()} pages instead of ${pagesBefore}`);
  await writeAtomic(file, out);
  const notes = c2paRemoved ? [`Removed ${c2paRemoved} embedded C2PA manifest${c2paRemoved === 1 ? "" : "s"} from the PDF.`] : [];
  return { purged: true, dropped, notes: [...notes, `PDF rewritten without its old revisions (${dropped} unused object${dropped === 1 ? "" : "s"} dropped), so the removed metadata can't be recovered from it.`] };
}

/** pdf-lib prints parser warnings with console.warn; keep them off the user's screen. */
async function quietly<T>(fn: () => Promise<T>): Promise<T> {
  const warn = console.warn;
  console.warn = () => {};
  try {
    return await fn();
  } finally {
    console.warn = warn;
  }
}
