/**
 * Minimal ZIP reader/rewriter for ZIP-based documents (Office, OpenDocument, EPUB) and .zip archives.
 *
 * Rewriting copies every untouched entry's compressed bytes as they are (same order, same
 * timestamps, same compression), and re-compresses only the entries that were changed. That keeps
 * the document as close to the original as possible. Encrypted, ZIP64 and multi-disk archives are
 * refused rather than guessed at.
 */
import { deflateRawSync, inflateRawSync } from "node:zlib";

export interface ZipEntry {
  name: string;
  versionMadeBy: number;
  versionNeeded: number;
  flags: number;
  method: number;
  time: number;
  date: number;
  crc: number;
  compressedSize: number;
  size: number;
  internalAttr: number;
  externalAttr: number;
  localExtra: Buffer;
  centralExtra: Buffer;
  comment: Buffer;
  /** Compressed bytes as stored. */
  raw: Buffer;
}

export interface ZipArchive {
  entries: ZipEntry[];
  comment: Buffer;
}

export class ZipError extends Error {}

const CrcTable = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CrcTable[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** True when the buffer starts like a ZIP file. */
export function looksLikeZip(buf: Buffer): boolean {
  return buf.length >= 4 && buf.readUInt32LE(0) === 0x04034b50;
}

export function parseZip(buf: Buffer): ZipArchive {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66_000); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ZipError("Not a ZIP file (no end-of-directory record).");
  if (buf.readUInt16LE(eocd + 4) !== 0 || buf.readUInt16LE(eocd + 6) !== 0) throw new ZipError("Multi-disk ZIP files are not supported.");
  const count = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  const commentLen = buf.readUInt16LE(eocd + 20);
  if (count === 0xffff || cdOffset === 0xffffffff || cdSize === 0xffffffff) throw new ZipError("ZIP64 files are not supported.");
  if (cdOffset + cdSize > eocd) throw new ZipError("Damaged ZIP file (directory out of range).");
  const entries: ZipEntry[] = [];
  let p = cdOffset;
  for (let n = 0; n < count; n++) {
    if (p + 46 > eocd || buf.readUInt32LE(p) !== 0x02014b50) throw new ZipError("Damaged ZIP file (bad directory entry).");
    const flags = buf.readUInt16LE(p + 8);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const cLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const compressedSize = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    if (compressedSize === 0xffffffff || size === 0xffffffff || localOffset === 0xffffffff) throw new ZipError("ZIP64 files are not supported.");
    if (flags & 1) throw new ZipError("Encrypted ZIP files are not supported.");
    const name = buf.toString(flags & 0x800 ? "utf8" : "latin1", p + 46, p + 46 + nameLen);
    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== 0x04034b50) throw new ZipError(`Damaged ZIP file (bad local header for ${name}).`);
    const lNameLen = buf.readUInt16LE(localOffset + 26);
    const lExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    if (dataStart + compressedSize > buf.length) throw new ZipError(`Damaged ZIP file (${name} runs past the end).`);
    entries.push({
      name,
      versionMadeBy: buf.readUInt16LE(p + 4),
      versionNeeded: buf.readUInt16LE(p + 6),
      flags,
      method: buf.readUInt16LE(p + 10),
      time: buf.readUInt16LE(p + 12),
      date: buf.readUInt16LE(p + 14),
      crc: buf.readUInt32LE(p + 16),
      compressedSize,
      size,
      internalAttr: buf.readUInt16LE(p + 36),
      externalAttr: buf.readUInt32LE(p + 38),
      localExtra: Buffer.from(buf.subarray(localOffset + 30 + lNameLen, dataStart)),
      centralExtra: Buffer.from(buf.subarray(p + 46 + nameLen, p + 46 + nameLen + extraLen)),
      comment: Buffer.from(buf.subarray(p + 46 + nameLen + extraLen, p + 46 + nameLen + extraLen + cLen)),
      raw: buf.subarray(dataStart, dataStart + compressedSize),
    });
    p += 46 + nameLen + extraLen + cLen;
  }
  // Keep the stored order (Office and OpenDocument care about which part comes first).
  const order = new Map(entries.map((e) => [e, e.raw.byteOffset]));
  entries.sort((a, b) => order.get(a)! - order.get(b)!);
  return { entries, comment: Buffer.from(buf.subarray(eocd + 22, eocd + 22 + commentLen)) };
}

const MaxInflate = 512 * 1024 * 1024;

/** Uncompressed content of an entry. */
export function entryData(e: ZipEntry): Buffer {
  if (e.method === 0) return Buffer.from(e.raw);
  if (e.method === 8) {
    if (e.size > MaxInflate) throw new ZipError(`${e.name} is too large to unpack.`);
    return inflateRawSync(e.raw, { maxOutputLength: Math.max(e.size, 1) });
  }
  throw new ZipError(`${e.name} uses an unsupported compression method (${e.method}).`);
}

export function findEntry(zip: ZipArchive, name: string): ZipEntry | undefined {
  return zip.entries.find((e) => e.name === name);
}

/** Replace an entry's content, keeping its name, timestamp and compression method. */
export function setEntryData(e: ZipEntry, data: Buffer): void {
  e.size = data.length;
  e.crc = crc32(data);
  e.raw = e.method === 8 ? deflateRawSync(data, { level: 9 }) : Buffer.from(data);
  if (e.method !== 0 && e.method !== 8) throw new ZipError(`${e.name} uses an unsupported compression method.`);
  e.compressedSize = e.raw.length;
  e.flags &= ~0x8; // sizes are now in the local header, no data descriptor
}

export function removeEntry(zip: ZipArchive, name: string): boolean {
  const i = zip.entries.findIndex((e) => e.name === name);
  if (i < 0) return false;
  zip.entries.splice(i, 1);
  return true;
}

export function buildZip(zip: ZipArchive): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of zip.entries) {
    const flags = e.flags & ~0x8; // drop data descriptors: sizes go in the local header
    const name = Buffer.from(e.name, flags & 0x800 ? "utf8" : "latin1");
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(e.versionNeeded, 4);
    lh.writeUInt16LE(flags, 6);
    lh.writeUInt16LE(e.method, 8);
    lh.writeUInt16LE(e.time, 10);
    lh.writeUInt16LE(e.date, 12);
    lh.writeUInt32LE(e.crc, 14);
    lh.writeUInt32LE(e.raw.length, 18);
    lh.writeUInt32LE(e.size, 22);
    lh.writeUInt16LE(name.length, 26);
    lh.writeUInt16LE(e.localExtra.length, 28);
    locals.push(lh, name, e.localExtra, e.raw);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(e.versionMadeBy, 4);
    ch.writeUInt16LE(e.versionNeeded, 6);
    ch.writeUInt16LE(flags, 8);
    ch.writeUInt16LE(e.method, 10);
    ch.writeUInt16LE(e.time, 12);
    ch.writeUInt16LE(e.date, 14);
    ch.writeUInt32LE(e.crc, 16);
    ch.writeUInt32LE(e.raw.length, 20);
    ch.writeUInt32LE(e.size, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt16LE(e.centralExtra.length, 30);
    ch.writeUInt16LE(e.comment.length, 32);
    ch.writeUInt16LE(0, 34);
    ch.writeUInt16LE(e.internalAttr, 36);
    ch.writeUInt32LE(e.externalAttr, 38);
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, name, e.centralExtra, e.comment);
    offset += 30 + name.length + e.localExtra.length + e.raw.length;
    if (offset > 0xfffffffe) throw new ZipError("Result would need ZIP64, which is not supported.");
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(zip.entries.length, 8);
  end.writeUInt16LE(zip.entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(zip.comment.length, 20);
  return Buffer.concat([...locals, cd, end, zip.comment]);
}
