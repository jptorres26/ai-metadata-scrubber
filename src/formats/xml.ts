/**
 * Small, conservative edits to metadata XML (docProps, meta.xml, content.opf, SVG metadata).
 * Only whole elements are removed; nothing is re-serialised, so the rest of the file stays
 * byte-for-byte the same. Every result is checked with fast-xml-parser before it is used.
 */
import { XMLValidator } from "fast-xml-parser";
import { firstSpan, matchRanges, removeRanges, replaceSpans, spans } from "./spans.js";
import { normValue } from "./types.js";

export function decodeXml(s: string): string {
  return replaceSpans(s, /<!\[CDATA\[/g, () => /\]\]>/, (whole, sp) => whole.slice(sp.innerStart - sp.start, sp.innerEnd - sp.start))
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

/** Throws if `xml` is not well-formed. */
export function assertWellFormed(xml: string, what: string): void {
  const r = XMLValidator.validate(xml, { allowBooleanAttributes: true });
  if (r !== true) throw new Error(`Editing ${what} would leave invalid XML (${r.err.msg}); nothing was changed.`);
}

const Name = "[A-Za-z_][\\w.-]*(?::[A-Za-z_][\\w.-]*)?";
const StartTagRE = new RegExp(`<(${Name})((?:\\s[^<>]*)?)(?<!/)>`, "g");
/** An empty element with attributes: <meta name="generator" content="X"/> */
const EmptyRE = new RegExp(`<(${Name})(\\s[^<>]*?)/>`, "g");
const AttrRE = /([\w:.-]+)\s*=\s*("([^"]*)"|'([^']*)')/g;

export function attributes(attrText: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of attrText.matchAll(AttrRE)) out[m[1]!] = decodeXml(m[3] ?? m[4] ?? "");
  return out;
}

export const localName = (n: string) => n.slice(n.indexOf(":") + 1);

export interface Leaf {
  name: string;
  attrs: Record<string, string>;
  text: string;
}

/**
 * Each leaf element, an element with text only (CDATA allowed): <dc:creator>ChatGPT</dc:creator>.
 * One pass: from a start tag, the text runs to the next "<", which must be CDATA or this element's
 * end tag. (A regex for this rescans the rest of the text from every unclosed tag or CDATA.)
 */
function* leafRanges(xml: string): Generator<{ start: number; end: number; leaf: Leaf }> {
  // The last "]]>" search: from `searchedFrom`, found at `found` (-1: none). Every answer for a
  // start between the two is the same, so each part of the text is searched once.
  let searchedFrom = Infinity;
  let found = -1;
  const nextCdataEnd = (p: number) => {
    if (p >= searchedFrom && (found === -1 || p <= found)) return found;
    searchedFrom = p;
    found = xml.indexOf("]]>", p);
    return found;
  };
  const re = StartTagRE;
  re.lastIndex = 0;
  for (let m = re.exec(xml); m; m = re.exec(xml)) {
    const name = m[1]!;
    const innerStart = m.index + m[0].length;
    let i = innerStart;
    let close: RegExpExecArray | null = null;
    for (;;) {
      const lt = xml.indexOf("<", i);
      if (lt < 0) break;
      if (xml.startsWith("<![CDATA[", lt)) {
        const e = nextCdataEnd(lt + 9);
        if (e < 0) break;
        i = e + 3;
        continue;
      }
      const endTag = new RegExp(`</${escapeRe(name)}\\s*>`, "y");
      endTag.lastIndex = lt;
      close = endTag.exec(xml);
      break;
    }
    if (!close) continue;
    const end = close.index + close[0].length;
    yield { start: m.index, end, leaf: { name, attrs: attributes(m[2] ?? ""), text: decodeXml(xml.slice(innerStart, close.index)) } };
    re.lastIndex = end;
  }
}

/** All text-only elements in `xml`. */
export function leaves(xml: string): Leaf[] {
  return [...leafRanges(xml)].map((r) => r.leaf);
}

/** All empty elements with attributes in `xml`. */
export function emptyElements(xml: string): { name: string; attrs: Record<string, string> }[] {
  return [...matchRanges(xml, EmptyRE)].map(({ m }) => ({ name: m[1]!, attrs: attributes(m[2] ?? "") }));
}

/**
 * Remove leaf elements whose text is one of `targets`, and (when `emptyNames` is given) empty
 * elements with one of those local names whose attribute values include a target.
 */
export function removeByValue(
  xml: string,
  targets: Set<string>,
  opts: { emptyNames?: string[]; keepLeaf?: (l: Leaf) => boolean } = {},
): { xml: string; removed: string[] } {
  const removed: string[] = [];
  const leafHits = [...leafRanges(xml)].filter(({ leaf }) => targets.has(normValue(leaf.text)) && !opts.keepLeaf?.(leaf));
  let out = removeRanges(xml, leafHits, () => true).text;
  for (const { leaf } of leafHits) removed.push(`<${leaf.name}>`);
  if (opts.emptyNames?.length) {
    const names = new Set(opts.emptyNames.map((n) => n.toLowerCase()));
    const hits = [...matchRanges(out, EmptyRE)].filter(({ m }) => {
      if (!names.has(localName(m[1]!).toLowerCase())) return false;
      const attrs = attributes(m[2]!);
      if (!Object.values(attrs).some((v) => targets.has(normValue(v)))) return false;
      removed.push(`<${m[1]}${attrs["name"] ? ` name="${attrs["name"]}"` : ""}>`);
      return true;
    });
    out = removeRanges(out, hits, () => true).text;
  }
  return { xml: out, removed };
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Start tags of `tag` (a regex fragment such as "(?:opf:)?metadata"), not self-closing. */
const blockStart = (tag: string) => new RegExp(`<(${tag})((?:\\s[^<>]*)?)(?<!/)>`, "g");
/** The end tag must repeat the start tag's exact name. */
const blockEnd = (m: RegExpExecArray) => new RegExp(`</${escapeRe(m[1]!)}\\s*>`);

/** Remove a whole block <tag ...>...</tag> (e.g. a custom <property>) when `test` says so, with its line's indent and line break. */
export function removeBlocks(xml: string, tag: string, test: (inner: string, attrs: Record<string, string>) => boolean): { xml: string; removed: number } {
  const hits = [...spans(xml, blockStart(tag), blockEnd)].filter((sp) => test(xml.slice(sp.innerStart, sp.innerEnd), attributes(sp.open[2] ?? "")));
  const r = removeRanges(xml, hits, () => true);
  return { xml: r.text, removed: r.removed };
}

/** Empty the root element: keep its start and end tags (and the XML declaration), drop all children. */
export function emptyRoot(xml: string): string {
  // Skip the XML declaration, processing instructions, comments and a DOCTYPE.
  let i = xml.indexOf("<");
  while (i >= 0) {
    let next: number;
    if (xml.startsWith("<?", i)) next = xml.indexOf("?>", i) + 2;
    else if (xml.startsWith("<!--", i)) next = xml.indexOf("-->", i) + 3;
    else if (xml.startsWith("<!", i)) next = xml.indexOf(">", i) + 1;
    else break;
    if (next < i + 2) return xml;
    i = xml.indexOf("<", next);
  }
  if (i < 0) return xml;
  const open = /<([^\s/<>]+)[^<>]*>/y;
  open.lastIndex = i;
  const m = open.exec(xml);
  // Root already self-closing (or not an element): nothing to empty.
  if (!m || m[0].endsWith("/>")) return xml;
  const tail = xml.slice(xml.lastIndexOf("</"));
  if (!new RegExp(`^</${escapeRe(m[1]!)}\\s*>\\s*$`).test(tail)) return xml;
  return xml.slice(0, i + m[0].length) + tail;
}

/** Replace the content of the first <tag>...</tag> with `fn(content)`. */
export function editSection(xml: string, tag: string, fn: (inner: string) => string): string {
  const sp = firstSpan(xml, blockStart(tag), blockEnd);
  if (!sp) return xml;
  return xml.slice(0, sp.innerStart) + fn(xml.slice(sp.innerStart, sp.innerEnd)) + xml.slice(sp.innerEnd);
}
