/**
 * ID3 tags (MP3, and ID3 chunks inside WAV/AIFF). ExifTool reads ID3 but cannot write it.
 * Frames are removed by value (the text ExifTool showed), C2PA manifests (GEOB frames) by type.
 * The rest of the tag is copied frame-for-frame.
 */
import { normValue } from "./types.js";

export interface Id3Edit {
  targets: Set<string>;
  stripAll: boolean;
  c2pa: boolean;
}

interface Frame {
  id: string;
  raw: Buffer; // header + body, as it will be written
  body: Buffer;
  flags: number;
}

const syncsafe = (b: Buffer, o: number) => ((b[o]! & 0x7f) << 21) | ((b[o + 1]! & 0x7f) << 14) | ((b[o + 2]! & 0x7f) << 7) | (b[o + 3]! & 0x7f);
function writeSyncsafe(n: number): Buffer {
  if (n >= 1 << 28) throw new Error("ID3 tag too large");
  return Buffer.from([(n >> 21) & 0x7f, (n >> 14) & 0x7f, (n >> 7) & 0x7f, n & 0x7f]);
}

function deUnsync(b: Buffer): Buffer {
  const out: number[] = [];
  for (let i = 0; i < b.length; i++) {
    out.push(b[i]!);
    if (b[i] === 0xff && b[i + 1] === 0x00) i++;
  }
  return Buffer.from(out);
}

/** Size of the ID3v2 tag at the start of `buf` (0 if none). */
export function id3v2Size(buf: Buffer): number {
  if (buf.length < 10 || buf.toString("latin1", 0, 3) !== "ID3") return 0;
  const footer = buf[3] === 4 && buf[5]! & 0x10 ? 10 : 0;
  return 10 + syncsafe(buf, 6) + footer;
}

function decodeText(b: Buffer, enc: number): string {
  if (enc === 0) return b.toString("latin1");
  if (enc === 3) return b.toString("utf8");
  if (enc === 2) return Buffer.from(b).swap16().toString("utf16le");
  // enc 1: UTF-16 with BOM (one per string)
  if (b[0] === 0xfe && b[1] === 0xff) return Buffer.from(b.subarray(2, b.length - (b.length % 2))).swap16().toString("utf16le");
  if (b[0] === 0xff && b[1] === 0xfe) return b.subarray(2).toString("utf16le");
  return b.toString("utf16le");
}

/** Split on the encoding's NUL terminator. */
function splitStrings(b: Buffer, enc: number): string[] {
  const wide = enc === 1 || enc === 2;
  const parts: string[] = [];
  let start = 0;
  for (let i = 0; i < b.length; i += wide ? 2 : 1) {
    if (b[i] === 0 && (!wide || b[i + 1] === 0)) {
      parts.push(decodeText(b.subarray(start, i), enc));
      start = i + (wide ? 2 : 1);
    }
  }
  if (start < b.length) parts.push(decodeText(b.subarray(start), enc));
  return parts.map((s) => s.replace(/^\ufeff/, ""));
}

/** The text values a frame holds (what ExifTool would show), for comparison. */
export function frameStrings(id: string, body: Buffer): string[] {
  if (!body.length) return [];
  const enc = body[0]!;
  if (id === "TXX" || id === "TXXX" || id === "WXX" || id === "WXXX") {
    const [desc = "", ...rest] = splitStrings(body.subarray(1), enc);
    const value = id.startsWith("W") ? body.subarray(1).toString("latin1").split("\0").slice(1).join("") : rest.join("\0");
    return [value, desc, `(${desc}) ${value}`];
  }
  if (id.startsWith("T")) return splitStrings(body.subarray(1), enc).filter(Boolean);
  if (id === "COMM" || id === "COM" || id === "USLT" || id === "ULT") {
    const [desc = "", ...rest] = splitStrings(body.subarray(4), enc);
    const text = rest.join("\0");
    return [text, `(${desc}) ${text}`, desc];
  }
  if (id.startsWith("W")) return [body.toString("latin1").replace(/\0+$/, "")];
  if (id === "PRIV") return [body.toString("latin1").split("\0")[0] ?? ""];
  return [];
}

function isC2paFrame(id: string, body: Buffer): boolean {
  if (id !== "GEOB" && id !== "GEO") return false;
  const mime = body.subarray(1, Math.min(body.length, 200)).toString("latin1").split("\0")[0] ?? "";
  return /c2pa/i.test(mime);
}

export interface Id3Result {
  tag: Buffer;
  removed: string[];
}

/**
 * Rebuild an ID3v2 tag without the frames to remove. With `padTo`, the new tag is padded with
 * zeros to exactly that size (for in-place edits inside WAV/AIFF chunks).
 */
export function editId3v2(tag: Buffer, edit: Id3Edit, padTo?: number): Id3Result {
  const major = tag[3]!;
  let flags = tag[5]!;
  if (major < 2 || major > 4) throw new Error(`ID3v2.${major} is not supported`);
  const size = syncsafe(tag, 6);
  let body = tag.subarray(10, 10 + size);
  if (major < 4 && flags & 0x80) {
    body = deUnsync(body);
    flags &= ~0x80;
  }
  let pos = 0;
  if (flags & 0x40) {
    // Extended header: dropped (it only holds a CRC / restrictions for the old content).
    pos = major === 4 ? syncsafe(body, 0) : body.readUInt32BE(0) + 4;
    flags &= ~0x40;
  }
  flags &= ~0x10; // no footer in the rebuilt tag
  const hdr = major === 2 ? 6 : 10;
  const frames: Frame[] = [];
  while (pos + hdr <= body.length && body[pos] !== 0) {
    const id = body.toString("latin1", pos, pos + (major === 2 ? 3 : 4));
    if (!/^[A-Z0-9]{3,4}$/.test(id)) break;
    const fsize = major === 2 ? body.readUIntBE(pos + 3, 3) : major === 4 ? syncsafe(body, pos + 4) : body.readUInt32BE(pos + 4);
    const fflags = major === 2 ? 0 : body.readUInt16BE(pos + 8);
    if (pos + hdr + fsize > body.length) break;
    let fbody = body.subarray(pos + hdr, pos + hdr + fsize);
    // Compressed/encrypted frames can't be read as text; keep them unless stripping everything.
    const opaque = major === 4 ? fflags & 0x000c : major === 3 ? fflags & 0x00c0 : 0;
    if (major === 4 && fflags & 0x0002) fbody = deUnsync(fbody);
    if (major === 4 && fflags & 0x0001) fbody = fbody.subarray(4); // data length indicator
    frames.push({ id, raw: body.subarray(pos, pos + hdr + fsize), body: opaque ? Buffer.alloc(0) : fbody, flags: fflags });
    pos += hdr + fsize;
  }
  const removed: string[] = [];
  const kept = frames.filter((f) => {
    const drop = edit.stripAll || (edit.c2pa && isC2paFrame(f.id, f.body)) || frameStrings(f.id, f.body).some((s) => edit.targets.has(normValue(s)));
    if (drop) removed.push(f.id);
    return !drop;
  });
  const frameBytes = Buffer.concat(kept.map((f) => f.raw));
  let total = 10 + frameBytes.length;
  if (padTo !== undefined) {
    if (total > padTo) throw new Error("rebuilt ID3 tag is larger than the original");
    total = padTo;
  }
  const out = Buffer.alloc(total);
  out.write("ID3", 0, "latin1");
  out[3] = major;
  out[4] = tag[4]!;
  out[5] = flags;
  writeSyncsafe(total - 10).copy(out, 6);
  frameBytes.copy(out, 10);
  return { tag: out, removed };
}

const V1Fields: [string, number, number][] = [
  ["title", 3, 30],
  ["artist", 33, 30],
  ["album", 63, 30],
  ["year", 93, 4],
  ["comment", 97, 30],
];

/** Blank ID3v1 fields (last 128 bytes) that hold a target value. Returns the field names blanked. */
export function editId3v1(tail: Buffer, targets: Set<string>): string[] {
  if (tail.length !== 128 || tail.toString("latin1", 0, 3) !== "TAG") return [];
  const blanked: string[] = [];
  for (const [name, off, len] of V1Fields) {
    const commentWithTrack = name === "comment" && tail[125] === 0 && tail[126] !== 0;
    const flen = commentWithTrack ? 28 : len;
    const v = normValue(beforeNul(tail.toString("latin1", off, off + flen)));
    if (!v) continue;
    const hit = [...targets].some((t) => t === v || (v.length >= flen - 2 && v.length >= 4 && t.startsWith(v)));
    if (hit) {
      tail.fill(0, off, off + flen);
      blanked.push(name);
    }
  }
  return blanked;
}

/** Text up to the first NUL (C string). */
function beforeNul(s: string): string {
  const i = s.indexOf("\0");
  return i < 0 ? s : s.slice(0, i);
}
