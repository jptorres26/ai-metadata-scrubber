/**
 * MP3 (ID3v2 + ID3v1) and FLAC (Vorbis comments, pictures). ExifTool reads both but writes neither.
 * The audio data is copied unchanged; the caller compares ExifTool's audio-data hash before and after.
 */
import { readFile } from "node:fs/promises";
import { editId3v1, editId3v2, id3v2Size, type Id3Edit } from "./id3.js";
import { writeAtomic } from "./io.js";
import { hasC2pa, normValue, targetValues, type CleanOutcome, type CleanRequest, type FormatHandler } from "./types.js";

const MaxAudio = 1024 * 1024 * 1024;

function editFor(req: CleanRequest): Id3Edit {
  return { targets: targetValues(req.findings), stripAll: req.stripAll, c2pa: hasC2pa(req.findings) };
}

async function load(file: string): Promise<Buffer> {
  const buf = await readFile(file);
  if (buf.length > MaxAudio) throw new Error("File is too large to rewrite (over 1 GB).");
  return buf;
}

/** Remove or rewrite a leading ID3v2 tag. Returns [new tag bytes, rest of file, actions]. */
function leadingId3(buf: Buffer, edit: Id3Edit): { head: Buffer; rest: Buffer; actions: string[] } {
  const size = id3v2Size(buf);
  if (!size) return { head: Buffer.alloc(0), rest: buf, actions: [] };
  const rest = buf.subarray(size);
  if (edit.stripAll) return { head: Buffer.alloc(0), rest, actions: ["removed the ID3v2 tag"] };
  const r = editId3v2(buf.subarray(0, size), edit);
  if (!r.removed.length) return { head: buf.subarray(0, size), rest, actions: [] };
  return { head: r.tag, rest, actions: r.removed.map((id) => `removed ID3v2 frame ${id}`) };
}

export async function cleanMp3(file: string, req: CleanRequest): Promise<CleanOutcome> {
  const buf = await load(file);
  const edit = editFor(req);
  const { head, rest, actions } = leadingId3(buf, edit);
  let body = rest;
  const notes: string[] = [];
  if (body.length >= 128 && body.toString("latin1", body.length - 128, body.length - 125) === "TAG") {
    if (edit.stripAll) {
      body = body.subarray(0, body.length - 128);
      actions.push("removed the ID3v1 tag");
    } else {
      const tail = Buffer.from(body.subarray(body.length - 128));
      const blanked = editId3v1(tail, edit.targets);
      if (blanked.length) {
        body = Buffer.concat([body.subarray(0, body.length - 128), tail]);
        actions.push(...blanked.map((f) => `blanked ID3v1 ${f}`));
      }
    }
  }
  if (body.includes(Buffer.from("APETAGEX", "latin1"))) notes.push("This MP3 also has an APE tag, which the built-in cleaner does not edit.");
  if (!actions.length) return { actions, notes };
  await writeAtomic(file, Buffer.concat([head, body]));
  return { actions, notes };
}

interface FlacBlock {
  type: number;
  data: Buffer;
}

function editVorbisComment(data: Buffer, targets: Set<string>, stripAll: boolean, littleEndian = true): { data: Buffer; removed: string[] } {
  const rd = (o: number) => (littleEndian ? data.readUInt32LE(o) : data.readUInt32BE(o));
  let p = 0;
  const vlen = rd(p);
  let vendor = data.subarray(4, 4 + vlen);
  p = 4 + vlen;
  const count = rd(p);
  p += 4;
  const kept: Buffer[] = [];
  const removed: string[] = [];
  for (let i = 0; i < count && p + 4 <= data.length; i++) {
    const len = rd(p);
    const c = data.subarray(p + 4, p + 4 + len);
    p += 4 + len;
    const text = c.toString("utf8");
    const eq = text.indexOf("=");
    const key = eq >= 0 ? text.slice(0, eq) : text;
    const value = eq >= 0 ? text.slice(eq + 1) : "";
    if (stripAll || targets.has(normValue(value))) removed.push(key);
    else kept.push(c);
  }
  if (stripAll || targets.has(normValue(vendor.toString("utf8")))) {
    if (vendor.length) removed.push("vendor string");
    vendor = Buffer.alloc(0);
  }
  const trailer = data.subarray(p); // e.g. Vorbis framing bit or Opus padding
  const parts: Buffer[] = [u32(vendor.length, littleEndian), vendor, u32(kept.length, littleEndian)];
  for (const c of kept) parts.push(u32(c.length, littleEndian), c);
  parts.push(trailer);
  return { data: Buffer.concat(parts), removed };
}

function u32(n: number, le = true): Buffer {
  const b = Buffer.alloc(4);
  if (le) b.writeUInt32LE(n);
  else b.writeUInt32BE(n);
  return b;
}

export async function cleanFlac(file: string, req: CleanRequest): Promise<CleanOutcome> {
  const buf = await load(file);
  const edit = editFor(req);
  // Some taggers put an ID3v2 tag in front of FLAC (not standard): handle it like MP3.
  const { head, rest, actions } = leadingId3(buf, edit);
  if (rest.toString("latin1", 0, 4) !== "fLaC") throw new Error("not a FLAC stream");
  const blocks: FlacBlock[] = [];
  let p = 4;
  for (;;) {
    if (p + 4 > rest.length) throw new Error("damaged FLAC metadata");
    const hdr = rest[p]!;
    const len = rest.readUIntBE(p + 1, 3);
    blocks.push({ type: hdr & 0x7f, data: rest.subarray(p + 4, p + 4 + len) });
    p += 4 + len;
    if (hdr & 0x80) break;
  }
  const audio = rest.subarray(p);
  const out: FlacBlock[] = [];
  for (const b of blocks) {
    if (b.type === 4) {
      const r = editVorbisComment(b.data, edit.targets, edit.stripAll);
      actions.push(...r.removed.map((k) => `removed Vorbis comment ${k}`));
      out.push({ type: 4, data: r.data });
    } else if (edit.stripAll && (b.type === 6 || b.type === 2)) {
      actions.push(b.type === 6 ? "removed embedded picture" : "removed application block");
    } else out.push(b);
  }
  if (!actions.length) return { actions, notes: [] };
  const parts: Buffer[] = [head, Buffer.from("fLaC", "latin1")];
  out.forEach((b, i) => {
    const h = Buffer.alloc(4);
    h[0] = (i === out.length - 1 ? 0x80 : 0) | b.type;
    h.writeUIntBE(b.data.length, 1, 3);
    parts.push(h, b.data);
  });
  parts.push(audio);
  await writeAtomic(file, Buffer.concat(parts));
  return { actions, notes: [] };
}

export { editVorbisComment };

export const mp3Handler: FormatHandler = {
  id: "mp3",
  label: "MP3 (ID3)",
  handles: (ext) => ext === "mp3" || ext === "mp2",
  clean: cleanMp3,
};

export const flacHandler: FormatHandler = {
  id: "flac",
  label: "FLAC",
  handles: (ext) => ext === "flac",
  clean: cleanFlac,
};
