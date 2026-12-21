/**
 * Office (Word/Excel/PowerPoint), OpenDocument and EPUB: ZIP packages whose metadata lives in
 * small XML parts. ExifTool can read these but not write them, so this edits the parts directly.
 */
import { readFile } from "node:fs/promises";
import { OfficeExtensions } from "../office.js";
import { firstSpan, matchRanges, removeRanges, spans } from "./spans.js";
import { assertWellFormed, attributes, editSection, emptyElements, emptyRoot, leaves, localName, removeBlocks, removeByValue } from "./xml.js";
import { hasC2pa, normValue, targetValues, type CleanOutcome, type CleanRequest, type FormatHandler } from "./types.js";
import { buildZip, entryData, findEntry, parseZip, removeEntry, setEntryData, type ZipArchive } from "./zip.js";
import { writeAtomic } from "./io.js";

export const OdfExtensions = new Set(["odt", "ods", "odp", "odg", "odf", "ott", "ots", "otp", "otg"]);
export const EpubExtensions = new Set(["epub"]);

type Kind = "ooxml" | "odf" | "epub";
function kindOf(ext: string): Kind | undefined {
  if (OfficeExtensions.has(ext)) return "ooxml";
  if (OdfExtensions.has(ext)) return "odf";
  if (EpubExtensions.has(ext)) return "epub";
  return undefined;
}

const MaxDocument = 1024 * 1024 * 1024;
const OoxmlParts = ["docProps/core.xml", "docProps/app.xml", "docProps/custom.xml"];
const C2paEntryRE = /^META-INF\/[^/]*\.c2pa$/i;

const tagName = (s: string) => s.replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "") || "Unnamed";

async function loadZip(file: string): Promise<ZipArchive> {
  const buf = await readFile(file);
  if (buf.length > MaxDocument) throw new Error("File is too large to rewrite (over 1 GB).");
  // A password-protected .docx/.xlsx/.pptx is an encrypted OLE container, not a ZIP.
  if (buf.subarray(0, 8).equals(Buffer.from("d0cf11e0a1b11ae1", "hex"))) {
    throw new Error("the file is password-protected (encrypted), so its contents can't be checked or cleaned. Remove the password in Office (File > Info > Protect), then run this again");
  }
  return parseZip(buf);
}

function text(zip: ZipArchive, name: string): string | undefined {
  const e = findEntry(zip, name);
  return e ? entryData(e).toString("utf8") : undefined;
}

function epubOpfPath(zip: ZipArchive): string | undefined {
  const container = text(zip, "META-INF/container.xml");
  if (!container) return undefined;
  const root = emptyElements(container).find((e) => localName(e.name) === "rootfile" && e.attrs["full-path"]);
  return root?.attrs["full-path"];
}

/** Adds `value` under a key that does not exist yet ("G:Sub:Name", then "G:Sub-2:Name", ...). */
function put(out: Record<string, unknown>, group: string, sub: string, name: string, value: string): void {
  if (!value.trim()) return;
  let key = `${group}:${sub}:${tagName(name)}`;
  for (let i = 2; key in out; i++) key = `${group}:${sub}-${i}:${tagName(name)}`;
  out[key] = value;
}

export interface DocumentExtraOptions {
  /** ExifTool could not look inside (no Archive::Zip): report every property ourselves. */
  exiftoolBlind?: boolean;
}

export async function readDocumentExtra(file: string, ext: string, opts: DocumentExtraOptions = {}): Promise<Record<string, unknown>> {
  const kind = kindOf(ext);
  if (!kind) return {};
  const zip = await loadZip(file);
  const out: Record<string, unknown> = {};
  if (kind === "ooxml" && opts.exiftoolBlind) {
    for (const [part, sub] of [["docProps/core.xml", "Core"], ["docProps/app.xml", "App"]] as const) {
      const xml = text(zip, part);
      for (const l of xml ? leaves(xml) : []) if (!l.name.startsWith("vt:")) put(out, "OOXML", sub, localName(l.name), l.text);
    }
    const custom = text(zip, "docProps/custom.xml");
    if (custom) {
      for (const sp of spans(custom, /<property(\s[^<>]*)>/g, () => /<\/property>/)) {
        const name = attributes(sp.open[1]!)["name"] ?? "Property";
        put(out, "OOXML", "Custom", name, leaves(custom.slice(sp.innerStart, sp.innerEnd)).map((l) => l.text).join(" "));
      }
    }
  }
  if (kind === "odf") {
    const meta = text(zip, "meta.xml");
    if (meta) {
      for (const l of leaves(meta)) {
        if (localName(l.name) === "user-defined") put(out, "ODF", "UserDefined", l.attrs["meta:name"] ?? "Field", l.text);
        else if (opts.exiftoolBlind) put(out, "ODF", "Meta", localName(l.name), l.text);
      }
    }
  }
  if (kind === "epub") {
    const opfPath = epubOpfPath(zip);
    const opf = opfPath ? text(zip, opfPath) : undefined;
    const metadata = opf ? opfMetadata(opf) : undefined;
    if (metadata) {
      for (const e of emptyElements(metadata)) {
        if (localName(e.name) === "meta" && e.attrs["name"] && e.attrs["content"]) put(out, "EPUB", "Meta", e.attrs["name"], e.attrs["content"]);
      }
      if (opts.exiftoolBlind) for (const l of leaves(metadata)) put(out, "EPUB", "Metadata", l.attrs["property"] ?? localName(l.name), l.text);
    }
  }
  for (const e of zip.entries) if (C2paEntryRE.test(e.name)) out[`C2PA:Package:Manifest`] = `C2PA manifest stored as ${e.name}`;
  return out;
}

export async function cleanDocument(file: string, ext: string, req: CleanRequest): Promise<CleanOutcome> {
  const kind = kindOf(ext);
  if (!kind) return { actions: [], notes: [] };
  const zip = await loadZip(file);
  const targets = targetValues(req.findings);
  const actions: string[] = [];
  const notes: string[] = [];
  const customNames = new Set(req.findings.filter((f) => /^(XML|OOXML)$/.test(f.key.split(":")[0]!)).map((f) => f.key.split(":").at(-1)!.toLowerCase()));

  const editPart = (name: string, fn: (xml: string) => { xml: string; removed: string[] }) => {
    const e = findEntry(zip, name);
    if (!e) return;
    const before = entryData(e).toString("utf8");
    const { xml, removed } = fn(before);
    if (xml === before) return;
    assertWellFormed(xml, name);
    setEntryData(e, Buffer.from(xml, "utf8"));
    actions.push(...(removed.length ? removed.map((r) => `${name}: removed ${r}`) : [`${name}: removed all properties`]));
  };

  if (kind === "ooxml") {
    for (const part of OoxmlParts) {
      editPart(part, (xml) => {
        if (req.stripAll) return { xml: emptyRoot(xml), removed: [] };
        if (part.endsWith("custom.xml")) {
          const r = removeBlocks(xml, "property", (inner, attrs) =>
            customNames.has(tagName(attrs["name"] ?? "").toLowerCase()) || leaves(inner).some((l) => targets.has(normValue(l.text))),
          );
          return { xml: r.xml, removed: Array(r.removed).fill("custom <property>") };
        }
        // Text inside vt: vectors (list of slide/sheet titles) must stay, or the vector breaks.
        return removeByValue(xml, targets, { keepLeaf: (l) => l.name.startsWith("vt:") });
      });
    }
  } else if (kind === "odf") {
    editPart("meta.xml", (xml) => {
      if (req.stripAll) return { xml: editSection(xml, "office:meta", () => ""), removed: [] };
      return removeByValue(xml, targets, { emptyNames: ["template", "hyperlink-behaviour", "auto-reload"] });
    });
  } else {
    const opfPath = epubOpfPath(zip);
    if (opfPath) {
      // EPUB requires an identifier, a title, a language and (EPUB 3) a modified date: those stay.
      const required = (l: { name: string; attrs: Record<string, string> }) =>
        /^(identifier|title|language)$/.test(localName(l.name)) || l.attrs["property"] === "dcterms:modified";
      editPart(opfPath, (xml) => {
        const removed: string[] = [];
        const out = editSection(xml, "(?:opf:)?metadata", (inner) => {
          const strip = req.stripAll ? new Set(leaves(inner).filter((l) => !required(l)).map((l) => normValue(l.text))) : targets;
          const metaValues = req.stripAll ? new Set(emptyElements(inner).flatMap((e) => Object.values(e.attrs).map(normValue))) : targets;
          const a = removeByValue(inner, strip, { keepLeaf: required });
          const b = removeByValue(a.xml, metaValues, { emptyNames: ["meta"] });
          removed.push(...a.removed, ...b.removed.filter((r) => !a.removed.includes(r)));
          return b.xml;
        });
        if (!req.stripAll) {
          const kept = leaves(opfMetadata(out) ?? "").filter((l) => required(l) && targets.has(normValue(l.text)));
          for (const l of kept) notes.push(`EPUB: kept ${localName(l.name)} "${l.text}" because every EPUB must have one. Change it in an EPUB editor (for example Calibre or Sigil).`);
        }
        return { xml: out, removed };
      });
    }
  }

  if (hasC2pa(req.findings) || req.stripAll) {
    for (const e of [...zip.entries]) {
      if (!C2paEntryRE.test(e.name)) continue;
      removeEntry(zip, e.name);
      actions.push(`removed C2PA manifest ${e.name}`);
      editPart("[Content_Types].xml", (xml) => {
        const r = removeBlocksEmpty(xml, "Override", (a) => a["PartName"] === "/" + e.name);
        return { xml: r, removed: [`<Override PartName="/${e.name}">`] };
      });
    }
  }

  if (!actions.length) return { actions, notes };
  const out = buildZip(zip);
  parseZip(out); // must read back
  await writeAtomic(file, out);
  return { actions, notes };
}

function removeBlocksEmpty(xml: string, tag: string, test: (attrs: Record<string, string>) => boolean): string {
  const hits = [...matchRanges(xml, new RegExp(`<${tag}(\\s[^<>]*?)/>`, "g"))].filter(({ m }) => test(attributes(m[1]!)));
  return removeRanges(xml, hits, () => true).text;
}

/** The <metadata> block of an EPUB package document. */
function opfMetadata(opf: string): string | undefined {
  const sp = firstSpan(opf, /<(?:opf:)?metadata\b/g, () => /<\/(?:opf:)?metadata>/);
  return sp && opf.slice(sp.start, sp.end);
}

export const documentHandler: FormatHandler = {
  id: "document",
  label: "Office / OpenDocument / EPUB",
  handles: (ext) => kindOf(ext) !== undefined,
  readExtra: (file, ctx) => readDocumentExtra(file, ctx.ext, { exiftoolBlind: ctx.exiftoolBlind }),
  clean: (file, req) => cleanDocument(file, req.ext, req),
};
