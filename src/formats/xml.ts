/**
 * Small, conservative edits to metadata XML (docProps, meta.xml, content.opf, SVG metadata).
 * Only whole elements are removed; nothing is re-serialised, so the rest of the file stays
 * byte-for-byte the same. Every result is checked with fast-xml-parser before it is used.
 */
import { XMLValidator } from "fast-xml-parser";
import { normValue } from "./types.js";

export function decodeXml(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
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
/** A leaf element with text only: <dc:creator>ChatGPT</dc:creator> */
const LeafRE = new RegExp(`[ \\t]*<(${Name})((?:\\s[^<>]*)?)>([^<]*(?:<!\\[CDATA\\[[\\s\\S]*?\\]\\]>[^<]*)*)</\\1\\s*>(?:\\r?\\n)?`, "g");
/** An empty element with attributes: <meta name="generator" content="X"/> */
const EmptyRE = new RegExp(`[ \\t]*<(${Name})(\\s[^<>]*?)/>(?:\\r?\\n)?`, "g");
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

/** All text-only elements in `xml`. */
export function leaves(xml: string): Leaf[] {
  return [...xml.matchAll(LeafRE)].map((m) => ({ name: m[1]!, attrs: attributes(m[2] ?? ""), text: decodeXml(m[3]!) }));
}

/** All empty elements with attributes in `xml`. */
export function emptyElements(xml: string): { name: string; attrs: Record<string, string> }[] {
  return [...xml.matchAll(EmptyRE)].map((m) => ({ name: m[1]!, attrs: attributes(m[2] ?? "") }));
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
  let out = xml.replace(LeafRE, (whole, name: string, attrText: string, text: string) => {
    const leaf = { name, attrs: attributes(attrText ?? ""), text: decodeXml(text) };
    if (!targets.has(normValue(leaf.text)) || opts.keepLeaf?.(leaf)) return whole;
    removed.push(`<${name}>`);
    return "";
  });
  if (opts.emptyNames?.length) {
    const names = new Set(opts.emptyNames.map((n) => n.toLowerCase()));
    out = out.replace(EmptyRE, (whole, name: string, attrText: string) => {
      if (!names.has(localName(name).toLowerCase())) return whole;
      const attrs = attributes(attrText);
      if (!Object.values(attrs).some((v) => targets.has(normValue(v)))) return whole;
      removed.push(`<${name}${attrs["name"] ? ` name="${attrs["name"]}"` : ""}>`);
      return "";
    });
  }
  return { xml: out, removed };
}

/** Remove a whole block <tag ...>...</tag> (e.g. a custom <property>) when `test` says so. */
export function removeBlocks(xml: string, tag: string, test: (inner: string, attrs: Record<string, string>) => boolean): { xml: string; removed: number } {
  const re = new RegExp(`[ \\t]*<(${tag})(\\s[^<>]*)?>([\\s\\S]*?)</\\1\\s*>(?:\\r?\\n)?`, "g");
  let removed = 0;
  const out = xml.replace(re, (whole, _n: string, attrText: string | undefined, inner: string) => {
    if (!test(inner, attributes(attrText ?? ""))) return whole;
    removed++;
    return "";
  });
  return { xml: out, removed };
}

/** Empty the root element: keep its start and end tags (and the XML declaration), drop all children. */
export function emptyRoot(xml: string): string {
  const m = /^([\s\S]*?<(?!\?|!)(\S+?)(?:\s[^<>]*)?>)[\s\S]*(<\/\2\s*>\s*)$/.exec(xml);
  if (!m) {
    // Root is already self-closing.
    return xml;
  }
  return m[1]! + m[3]!;
}

/** Replace the content of the first <tag>...</tag> with `fn(content)`. */
export function editSection(xml: string, tag: string, fn: (inner: string) => string): string {
  const re = new RegExp(`(<(${tag})(?:\\s[^<>]*)?>)([\\s\\S]*?)(</\\2\\s*>)`);
  return xml.replace(re, (_w, open: string, _t: string, inner: string, close: string) => open + fn(inner) + close);
}
