/**
 * Ogg Vorbis / Opus / Theora comments. The comment packet lives in the stream's header pages:
 * those pages are rebuilt, and every later page of the stream gets its sequence number and CRC
 * fixed. Audio packets are copied unchanged. Files with more than one stream are refused
 * (ffmpeg, if installed, handles those).
 */
import { readFile } from "node:fs/promises";
import { editVorbisComment } from "./audio.js";
import { writeAtomic } from "./io.js";
import { targetValues, type CleanOutcome, type CleanRequest, type FormatHandler, UnsupportedLayout } from "./types.js";

interface Page {
  headerType: number;
  granule: Buffer;
  serial: number;
  seq: number;
  segments: number[];
  data: Buffer;
  start: number;
  end: number;
}

const CrcTable = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let r = i << 24;
    for (let k = 0; k < 8; k++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1;
    t[i] = r >>> 0;
  }
  return t;
})();

export function oggCrc(b: Buffer): number {
  let crc = 0;
  for (let i = 0; i < b.length; i++) crc = ((crc << 8) ^ CrcTable[((crc >>> 24) ^ b[i]!) & 0xff]!) >>> 0;
  return crc >>> 0;
}

function parsePages(buf: Buffer): Page[] {
  const pages: Page[] = [];
  let p = 0;
  while (p + 27 <= buf.length) {
    if (buf.toString("latin1", p, p + 4) !== "OggS") throw new Error(`damaged Ogg stream (no page at byte ${p})`);
    const n = buf[p + 26]!;
    const segments = [...buf.subarray(p + 27, p + 27 + n)];
    const len = segments.reduce((a, b) => a + b, 0);
    const dataStart = p + 27 + n;
    if (dataStart + len > buf.length) throw new Error("damaged Ogg stream (page runs past the end)");
    pages.push({
      headerType: buf[p + 5]!,
      granule: buf.subarray(p + 6, p + 14),
      serial: buf.readUInt32LE(p + 14),
      seq: buf.readUInt32LE(p + 18),
      segments,
      data: buf.subarray(dataStart, dataStart + len),
      start: p,
      end: dataStart + len,
    });
    p = dataStart + len;
  }
  if (p !== buf.length) throw new Error("damaged Ogg stream (trailing bytes)");
  return pages;
}

function buildPage(pg: { headerType: number; granule: Buffer; serial: number; seq: number; segments: number[]; data: Buffer }): Buffer {
  const h = Buffer.alloc(27 + pg.segments.length);
  h.write("OggS", 0, "latin1");
  h[4] = 0;
  h[5] = pg.headerType;
  pg.granule.copy(h, 6);
  h.writeUInt32LE(pg.serial, 14);
  h.writeUInt32LE(pg.seq, 18);
  h[26] = pg.segments.length;
  Buffer.from(pg.segments).copy(h, 27);
  const page = Buffer.concat([h, pg.data]);
  page.writeUInt32LE(oggCrc(page), 22);
  return page;
}

/** Lay packets out on pages of up to 255 segments; the last page ends with the last packet. */
function paginate(packets: Buffer[], serial: number, firstSeq: number): Buffer[] {
  const lacing: number[] = [];
  const chunks: Buffer[] = [];
  for (const pkt of packets) {
    let off = 0;
    for (;;) {
      // A packet whose length is a multiple of 255 ends with a zero-length segment.
      const take = Math.min(255, pkt.length - off);
      lacing.push(take);
      chunks.push(pkt.subarray(off, off + take));
      off += take;
      if (take < 255) break;
    }
  }
  const pages: Buffer[] = [];
  for (let i = 0, seq = firstSeq; i < lacing.length; i += 255, seq++) {
    const segs = lacing.slice(i, i + 255);
    const continued = i > 0 && lacing[i - 1] === 255;
    // A page on which no packet ends has granule position -1.
    const granule = segs.some((s) => s < 255) ? Buffer.alloc(8) : Buffer.alloc(8, 0xff);
    pages.push(buildPage({ headerType: continued ? 1 : 0, granule, serial, seq, segments: segs, data: Buffer.concat(chunks.slice(i, i + 255)) }));
  }
  return pages;
}

type Codec = { name: string; prefix: Buffer; headers: number; commentIndex: number };
const Codecs: Codec[] = [
  { name: "Vorbis", prefix: Buffer.from("\x01vorbis", "latin1"), headers: 3, commentIndex: 1 },
  { name: "Opus", prefix: Buffer.from("OpusHead", "latin1"), headers: 2, commentIndex: 1 },
  { name: "Theora", prefix: Buffer.from("\x80theora", "latin1"), headers: 3, commentIndex: 1 },
];
const CommentPrefix: Record<string, Buffer> = {
  Vorbis: Buffer.from("\x03vorbis", "latin1"),
  Opus: Buffer.from("OpusTags", "latin1"),
  Theora: Buffer.from("\x81theora", "latin1"),
};

export async function cleanOgg(file: string, req: CleanRequest): Promise<CleanOutcome> {
  const buf = await readFile(file);
  const pages = parsePages(buf);
  if (!pages.length) throw new Error("empty Ogg file");
  const serials = new Set(pages.map((p) => p.serial));
  if (serials.size > 1) throw new UnsupportedLayout("Ogg files with more than one stream (for example video with audio) are not supported by the built-in cleaner");
  const serial = pages[0]!.serial;
  const codec = Codecs.find((c) => pages[0]!.data.subarray(0, c.prefix.length).equals(c.prefix));
  if (!codec) throw new UnsupportedLayout("unsupported Ogg codec (Vorbis, Opus and Theora are supported)");

  // Collect the header packets and note which page the last one ends on.
  const packets: Buffer[] = [];
  let cur: Buffer[] = [];
  let lastHeaderPage = -1;
  outer: for (let i = 0; i < pages.length; i++) {
    const pg = pages[i]!;
    let off = 0;
    for (const s of pg.segments) {
      cur.push(pg.data.subarray(off, off + s));
      off += s;
      if (s < 255) {
        packets.push(Buffer.concat(cur));
        cur = [];
        if (packets.length === codec.headers) {
          if (off !== pg.data.length) throw new UnsupportedLayout("audio data shares a page with the headers; not supported");
          lastHeaderPage = i;
          break outer;
        }
      }
    }
  }
  if (lastHeaderPage < 0) throw new Error("incomplete Ogg headers");
  const prefix = CommentPrefix[codec.name]!;
  const comment = packets[codec.commentIndex]!;
  if (!comment.subarray(0, prefix.length).equals(prefix)) throw new Error("Ogg comment header not found");
  const r = editVorbisComment(comment.subarray(prefix.length), targetValues(req.findings), req.stripAll);
  if (!r.removed.length) return { actions: [], notes: [] };
  packets[codec.commentIndex] = Buffer.concat([prefix, r.data]);

  // Page 0 (identification header) stays; the other header packets are laid out again.
  const firstPage = buf.subarray(pages[0]!.start, pages[0]!.end);
  const headerPages = paginate(packets.slice(1), serial, 1);
  const delta = headerPages.length - lastHeaderPage;
  const rest: Buffer[] = [];
  for (let i = lastHeaderPage + 1; i < pages.length; i++) {
    const pg = pages[i]!;
    if (delta === 0) rest.push(buf.subarray(pg.start, pg.end));
    else rest.push(buildPage({ ...pg, seq: pg.seq + delta }));
  }
  await writeAtomic(file, Buffer.concat([firstPage, ...headerPages, ...rest]));
  return { actions: r.removed.map((k) => `removed ${codec.name} comment ${k}`), notes: [] };
}

export const oggHandler: FormatHandler = {
  id: "ogg",
  label: "Ogg (Vorbis/Opus)",
  handles: (ext) => ["ogg", "oga", "opus", "ogv", "spx"].includes(ext),
  clean: cleanOgg,
};
