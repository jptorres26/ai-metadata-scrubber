/**
 * Remove values from an XMP packet (or other metadata XML) without re-serialising it:
 * text elements, list items and attribute-style properties whose value is a target. Lists left
 * empty are removed too. The result is checked for well-formedness.
 */
import { assertWellFormed, decodeXml, removeByValue } from "./xml.js";
import { normValue } from "./types.js";

const AttrPropRE = /\s([A-Za-z_][\w.-]*:[A-Za-z_][\w.-]*)\s*=\s*("([^"]*)"|'([^']*)')/g;
const EmptyListRE = /[ \t]*<([A-Za-z_][\w.-]*:[A-Za-z_][\w.-]*)(?:\s[^<>]*)?>\s*<rdf:(Alt|Bag|Seq)(?:\s[^<>]*)?>\s*<\/rdf:\2>\s*<\/\1>(?:\r?\n)?/g;

export function removeXmpByValue(xml: string, targets: Set<string>): { xml: string; removed: string[] } {
  const r = removeByValue(xml, targets);
  const removed = [...r.removed];
  let out = r.xml.replace(AttrPropRE, (whole, name: string, _q: string, a?: string, b?: string) => {
    if (/^(xmlns|rdf|xml|x):/.test(name)) return whole;
    if (!targets.has(normValue(decodeXml(a ?? b ?? "")))) return whole;
    removed.push(name);
    return "";
  });
  for (let prev = ""; prev !== out; ) {
    prev = out;
    out = out.replace(EmptyListRE, "");
  }
  if (removed.length) {
    // XMP inside a packet wrapper is checked without the <?xpacket?> processing instructions.
    assertWellFormed(out.replace(/<\?xpacket[^<>]*\?>/g, "").replace(/\0+$/, ""), "the XMP metadata");
  }
  return { xml: out, removed };
}

/** UTF-8 bytes of `xml` padded with spaces to exactly `length` (XMP allows trailing whitespace). */
export function padXml(xml: string, length: number): Buffer {
  const b = Buffer.from(xml, "utf8");
  if (b.length > length) throw new Error("edited metadata is larger than the original");
  return Buffer.concat([b, Buffer.alloc(length - b.length, 0x20)]);
}
