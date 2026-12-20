/**
 * Matroska and WebM (MKV, MKA, WebM). Tags, the segment title, track names and the
 * muxing/writing application are edited in place: a removed element becomes an EBML Void
 * element of the same size, so nothing else moves and huge video files are never loaded whole.
 * CRC-32 elements of edited sections are recomputed.
 */
import { open, type FileHandle } from "node:fs/promises";
import { crc32 } from "./zip.js";
import { normValue, targetValues, type CleanOutcome, type CleanRequest, type FormatHandler } from "./types.js";

const ID = {
  EBML: 0x1a45dfa3,
  Segment: 0x18538067,
  Info: 0x1549a966,
  Tracks: 0x1654ae6b,
  Tags: 0x1254c367,
  Cluster: 0x1f43b675,
  Tag: 0x7373,
  SimpleTag: 0x67c8,
  TagName: 0x45a3,
  TagString: 0x4487,
  Title: 0x7ba9,
  MuxingApp: 0x4d80,
  WritingApp: 0x5741,
  TrackEntry: 0xae,
  Name: 0x536e,
  CRC32: 0xbf,
  Void: 0xec,
} as const;

interface Vint {
  value: number;
  length: number;
  unknown?: boolean;
}

function readId(b: Buffer, p: number): Vint | undefined {
  const first = b[p];
  if (first === undefined || first === 0) return undefined;
  const len = Math.clz32(first) - 23; // 1..4
  if (len < 1 || len > 4 || p + len > b.length) return undefined;
  return { value: b.readUIntBE(p, len), length: len };
}

function readSize(b: Buffer, p: number): Vint | undefined {
  const first = b[p];
  if (first === undefined || first === 0) return undefined;
  const len = Math.clz32(first) - 23; // 1..8
  if (len < 1 || len > 8 || p + len > b.length) return undefined;
  let v = first & (0xff >> len);
  let allOnes = v === 0xff >> len;
  for (let i = 1; i < len; i++) {
    v = v * 256 + b[p + i]!;
    if (b[p + i] !== 0xff) allOnes = false;
  }
  return { value: v, length: len, unknown: allOnes };
}

interface El {
  id: number;
  /** Offset of the element's first byte (ID) within the buffer. */
  start: number;
  dataStart: number;
  end: number;
}

function children(b: Buffer, from: number, to: number): El[] {
  const out: El[] = [];
  let p = from;
  while (p < to) {
    const id = readId(b, p);
    if (!id) break;
    const size = readSize(b, p + id.length);
    if (!size || size.unknown) break;
    const dataStart = p + id.length + size.length;
    const end = dataStart + size.value;
    if (end > to) break;
    out.push({ id: id.value, start: p, dataStart, end });
    p = end;
  }
  return out;
}

/** Overwrite b[start, end) with a Void element of exactly that length. */
function voidOut(b: Buffer, start: number, end: number): void {
  const len = end - start;
  if (len < 2) throw new Error("element too small to blank");
  b.fill(0, start, end);
  b[start] = ID.Void;
  if (len - 2 <= 126) b[start + 1] = 0x80 | (len - 2);
  else {
    if (len < 9) throw new Error("element too small to blank");
    b[start + 1] = 0x01; // 8-byte size
    b.writeUIntBE(Math.floor((len - 9) / 2 ** 32), start + 2, 3);
    b.writeUInt32BE((len - 9) >>> 0, start + 5);
  }
}

/** Keep a mandatory string element but make it empty; the freed bytes become a Void element. */
function emptyString(b: Buffer, el: El, idLen: number): void {
  const minimal = idLen + 1; // ID + 1-byte size of 0
  if (el.end - el.start - minimal >= 2) {
    b[el.start + idLen] = 0x80; // size 0
    voidOut(b, el.start + minimal, el.end);
  } else {
    b.fill(0x20, el.dataStart, el.end); // too small for a Void: blank with spaces
  }
}

function text(b: Buffer, el: El): string {
  return b.toString("utf8", el.dataStart, el.end).replace(/\0+$/, "");
}

/** Recompute a leading CRC-32 element of a level-1 section held in `b` (the whole section). */
function fixCrc(b: Buffer, section: El): void {
  const kids = children(b, section.dataStart, section.end);
  const crc = kids[0];
  if (crc?.id !== ID.CRC32 || crc.end - crc.dataStart !== 4) return;
  b.writeUInt32LE(crc32(b.subarray(crc.end, section.end)), crc.dataStart);
}

async function readAt(fh: FileHandle, pos: number, len: number): Promise<Buffer> {
  const b = Buffer.alloc(len);
  const { bytesRead } = await fh.read(b, 0, len, pos);
  return b.subarray(0, bytesRead);
}

const MaxSection = 64 * 1024 * 1024;

export async function cleanMatroska(file: string, req: CleanRequest): Promise<CleanOutcome> {
  const fh = await open(file, "r+");
  const actions: string[] = [];
  const targets = targetValues(req.findings);
  const hit = (s: string) => targets.has(normValue(s));
  try {
    const { size: fileSize } = await fh.stat();
    const head = await readAt(fh, 0, 64);
    const ebml = readId(head, 0);
    if (ebml?.value !== ID.EBML) throw new Error("not a Matroska/WebM file");
    const ebmlSize = readSize(head, ebml.length)!;
    let p = ebml.length + ebmlSize.length + ebmlSize.value;
    const segHead = await readAt(fh, p, 16);
    const seg = readId(segHead, 0);
    if (seg?.value !== ID.Segment) throw new Error("Matroska segment not found");
    const segSize = readSize(segHead, seg.length)!;
    const segData = p + seg.length + segSize.length;
    const segEnd = segSize.unknown ? fileSize : Math.min(fileSize, segData + segSize.value);
    p = segData;
    // Walk the segment's top-level elements by their headers only; clusters are skipped.
    while (p < segEnd) {
      const h = await readAt(fh, p, 16);
      const id = readId(h, 0);
      if (!id) break;
      const size = readSize(h, id.length);
      if (!size || size.unknown) break; // live-stream cluster of unknown size: stop here
      const dataLen = size.value;
      const total = id.length + size.length + dataLen;
      if ((id.value === ID.Info || id.value === ID.Tags || id.value === ID.Tracks) && total <= MaxSection) {
        const b = await readAt(fh, p, total);
        const section: El = { id: id.value, start: 0, dataStart: id.length + size.length, end: total };
        const before = Buffer.from(b);
        if (id.value === ID.Tags) {
          if (req.stripAll) {
            voidOut(b, 0, total);
            actions.push("removed all Matroska tags");
          } else {
            // Returns how many SimpleTags under [from, to) survive.
            const walk = (from: number, to: number): number => {
              let left = 0;
              for (const el of children(b, from, to)) {
                if (el.id === ID.Tag) {
                  // A Tag must keep at least one SimpleTag: if none survive, the whole Tag goes.
                  const snapshot = Buffer.from(b.subarray(el.start, el.end));
                  if (walk(el.dataStart, el.end) === 0) {
                    snapshot.copy(b, el.start);
                    voidOut(b, el.start, el.end);
                  }
                } else if (el.id === ID.SimpleTag) {
                  const kids = children(b, el.dataStart, el.end);
                  const name = kids.find((k) => k.id === ID.TagName);
                  const value = kids.find((k) => k.id === ID.TagString);
                  if (value && hit(text(b, value))) {
                    const label = name ? text(b, name) : "(unnamed)";
                    voidOut(b, el.start, el.end);
                    actions.push(`removed Matroska tag ${label}`);
                  } else {
                    left++;
                    walk(el.dataStart, el.end); // nested SimpleTags
                  }
                }
              }
              return left;
            };
            walk(section.dataStart, section.end);
          }
        } else if (id.value === ID.Info) {
          for (const el of children(b, section.dataStart, section.end)) {
            const idLen = readId(b, el.start)!.length;
            if (el.id === ID.Title && (req.stripAll || hit(text(b, el)))) {
              voidOut(b, el.start, el.end);
              actions.push("removed the Matroska title");
            } else if ((el.id === ID.MuxingApp || el.id === ID.WritingApp) && (req.stripAll || hit(text(b, el)))) {
              emptyString(b, el, idLen);
              actions.push(`emptied ${el.id === ID.MuxingApp ? "MuxingApp" : "WritingApp"}`);
            }
          }
        } else if (id.value === ID.Tracks) {
          for (const te of children(b, section.dataStart, section.end)) {
            if (te.id !== ID.TrackEntry) continue;
            for (const el of children(b, te.dataStart, te.end)) {
              if (el.id === ID.Name && (req.stripAll || hit(text(b, el)))) {
                voidOut(b, el.start, el.end);
                actions.push("removed a track name");
              }
            }
          }
        }
        if (!b.equals(before)) {
          if (b[0] !== ID.Void) fixCrc(b, section);
          await fh.write(b, 0, b.length, p);
        }
      }
      p += total;
    }
  } finally {
    await fh.close();
  }
  return { actions, notes: [] };
}

export const matroskaHandler: FormatHandler = {
  id: "matroska",
  label: "MKV/WebM",
  handles: (ext) => ["mkv", "mka", "mks", "webm", "mk3d"].includes(ext),
  clean: cleanMatroska,
};
