/**
 * WAV and AVI (RIFF). Metadata chunks (LIST/INFO, id3, _PMX XMP, iXML, bext, C2PA) are edited in
 * place: an entry to remove becomes a JUNK chunk of the same size, so nothing else in the file
 * moves (AVI index offsets stay valid) and multi-gigabyte files are never read into memory.
 */
import { open, type FileHandle } from "node:fs/promises";
import { editId3v2 } from "./id3.js";
import { padXml, removeXmpByValue } from "./xmp.js";
import { hasC2pa, normValue, targetValues, type CleanOutcome, type CleanRequest, type FormatHandler, UnsupportedLayout } from "./types.js";

interface Chunk {
  id: string;
  /** Offset of the chunk header. */
  offset: number;
  size: number;
  /** For LIST chunks: the list type ("INFO", "movi", ...). */
  listType?: string;
}

const MaxMetaChunk = 64 * 1024 * 1024;

async function readAt(fh: FileHandle, pos: number, len: number): Promise<Buffer> {
  const b = Buffer.alloc(len);
  const { bytesRead } = await fh.read(b, 0, len, pos);
  return b.subarray(0, bytesRead);
}

async function topChunks(fh: FileHandle, fileSize: number): Promise<{ form: string; chunks: Chunk[] }> {
  const head = await readAt(fh, 0, 12);
  const magic = head.toString("latin1", 0, 4);
  if (magic === "RF64" || magic === "BW64") throw new UnsupportedLayout("RF64 (WAV over 4 GB) files are not supported by the built-in cleaner");
  if (magic !== "RIFF") throw new Error("not a RIFF file");
  const form = head.toString("latin1", 8, 12);
  const chunks: Chunk[] = [];
  let p = 12;
  while (p + 8 <= fileSize) {
    const h = await readAt(fh, p, 12);
    const id = h.toString("latin1", 0, 4);
    const size = h.readUInt32LE(4);
    const c: Chunk = { id, offset: p, size };
    if (id === "LIST" && h.length >= 12) c.listType = h.toString("latin1", 8, 12);
    chunks.push(c);
    p += 8 + size + (size & 1);
  }
  return { form, chunks };
}

const junkHeader = (size: number) => {
  const b = Buffer.alloc(8);
  b.write("JUNK", 0, "latin1");
  b.writeUInt32LE(size, 4);
  return b;
};

/** BWF bext fields that hold text: [name, offset, length]. */
const BextFields: [string, number, number][] = [
  ["Description", 0, 256],
  ["Originator", 256, 32],
  ["OriginatorReference", 288, 32],
];

export async function cleanRiff(file: string, req: CleanRequest): Promise<CleanOutcome> {
  const fh = await open(file, "r+");
  const actions: string[] = [];
  const notes: string[] = [];
  try {
    const { size: fileSize } = await fh.stat();
    const { chunks } = await topChunks(fh, fileSize);
    const targets = targetValues(req.findings);
    const c2pa = hasC2pa(req.findings);
    const junk = async (c: Chunk, what: string) => {
      await fh.write(Buffer.concat([junkHeader(c.size), Buffer.alloc(c.size)]), 0, 8 + c.size, c.offset);
      actions.push(`removed ${what}`);
    };
    for (const c of chunks) {
      if (c.size > MaxMetaChunk && c.listType !== "INFO") continue;
      const idU = c.id.toUpperCase();
      if (c.listType === "INFO") {
        if (req.stripAll) {
          await junk(c, "the LIST/INFO chunk");
          continue;
        }
        const data = await readAt(fh, c.offset + 12, c.size - 4);
        let p = 0;
        while (p + 8 <= data.length) {
          const sid = data.toString("latin1", p, p + 4);
          const ssize = data.readUInt32LE(p + 4);
          const value = data.subarray(p + 8, p + 8 + ssize).toString("utf8").replace(/\0+$/, "");
          if (sid !== "JUNK" && targets.has(normValue(value))) {
            await fh.write(Buffer.concat([junkHeader(ssize), Buffer.alloc(ssize)]), 0, 8 + ssize, c.offset + 12 + p);
            actions.push(`removed INFO ${sid}`);
          }
          p += 8 + ssize + (ssize & 1);
        }
      } else if (idU === "ID3 ") {
        if (req.stripAll) {
          await junk(c, "the ID3 chunk");
          continue;
        }
        const tag = await readAt(fh, c.offset + 8, c.size);
        if (tag.toString("latin1", 0, 3) !== "ID3") continue;
        const r = editId3v2(tag, { targets, stripAll: false, c2pa }, tag.length);
        if (r.removed.length) {
          await fh.write(r.tag, 0, r.tag.length, c.offset + 8);
          actions.push(...r.removed.map((id) => `removed ID3 frame ${id}`));
        }
      } else if (c.id === "_PMX" || c.id === "iXML") {
        if (req.stripAll) {
          await junk(c, c.id === "_PMX" ? "the XMP chunk" : "the iXML chunk");
          continue;
        }
        const data = await readAt(fh, c.offset + 8, c.size);
        const before = data.toString("utf8");
        const r = removeXmpByValue(before, targets);
        if (r.removed.length) {
          const padded = padXml(r.xml, data.length);
          await fh.write(padded, 0, padded.length, c.offset + 8);
          actions.push(...r.removed.map((x) => `removed ${c.id === "_PMX" ? "XMP" : "iXML"} ${x}`));
        }
      } else if (c.id === "bext") {
        if (req.stripAll) {
          await junk(c, "the broadcast (bext) chunk");
          continue;
        }
        const data = await readAt(fh, c.offset + 8, Math.min(c.size, 602));
        for (const [name, off, len] of BextFields) {
          const v = normValue(beforeNul(data.toString("latin1", off, off + len)));
          if (v && targets.has(v)) {
            await fh.write(Buffer.alloc(len), 0, len, c.offset + 8 + off);
            actions.push(`blanked bext ${name}`);
          }
        }
      } else if (idU === "C2PA" && (c2pa || req.stripAll)) {
        await junk(c, "the C2PA manifest chunk");
      }
    }
  } finally {
    await fh.close();
  }
  return { actions, notes };
}

export const riffHandler: FormatHandler = {
  id: "riff",
  label: "WAV/AVI",
  handles: (ext) => ["wav", "avi", "bwf"].includes(ext),
  clean: cleanRiff,
};

/** Text up to the first NUL (C string). */
function beforeNul(s: string): string {
  const i = s.indexOf("\0");
  return i < 0 ? s : s.slice(0, i);
}
