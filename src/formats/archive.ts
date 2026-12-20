/**
 * .zip archives: each member is unpacked to a private temporary folder (under a numbered name,
 * never its own path), scanned and cleaned like any other file, and packed back in place with
 * its original name, date and compression. Untouched members are copied as they are.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { writeAtomic } from "./io.js";
import type { CleanOutcome, CleanRequest, FormatHandler } from "./types.js";
import { buildZip, entryData, parseZip, setEntryData, type ZipArchive, type ZipEntry } from "./zip.js";

export const MaxArchiveDepth = 2;
const MaxMembers = 5000;
const MaxMemberSize = 512 * 1024 * 1024;
const MaxTotal = 2 * 1024 * 1024 * 1024;
const MaxArchive = 2 * 1024 * 1024 * 1024;

/** How deep in nested archives the current scan/clean is (0 = a file on disk). */
export const archiveDepth = new AsyncLocalStorage<number>();
export const currentArchiveDepth = () => archiveDepth.getStore() ?? 0;

/** Separator between an archive member's name and the tag key inside it. */
export const MemberSep = " › ";

export interface Member {
  index: number;
  entry: ZipEntry;
}

export async function loadArchive(file: string): Promise<ZipArchive> {
  const buf = await readFile(file);
  if (buf.length > MaxArchive) throw new Error("archive is over 2 GB");
  return parseZip(buf);
}

/** Members worth scanning (files, within the size limits), with a reason for each one skipped. */
export function members(zip: ZipArchive): { list: Member[]; skipped: string[] } {
  const list: Member[] = [];
  const skipped: string[] = [];
  let total = 0;
  zip.entries.forEach((entry, index) => {
    if (entry.name.endsWith("/")) return;
    if (list.length >= MaxMembers) return void skipped.push(`${entry.name} (more than ${MaxMembers} files)`);
    if (entry.size > MaxMemberSize) return void skipped.push(`${entry.name} (over 512 MB)`);
    if (total + entry.size > MaxTotal) return void skipped.push(`${entry.name} (archive contents over 2 GB)`);
    total += entry.size;
    list.push({ index, entry });
  });
  return { list, skipped };
}

/** Unpack one member to `dir` under a numbered name that keeps its extension. */
export async function extractMember(dir: string, m: Member): Promise<string> {
  const ext = extname(m.entry.name).replace(/[^A-Za-z0-9.]/g, "").slice(0, 12);
  const path = join(dir, `${m.index}${ext}`);
  await writeFile(path, entryData(m.entry), { flag: "wx", mode: 0o600 });
  return path;
}

export function tempDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), "aiscrub-zip-"));
}

export async function cleanArchive(file: string, req: CleanRequest): Promise<CleanOutcome> {
  if (!req.scrubber) throw new Error("archive cleaning needs the scrubber");
  if (currentArchiveDepth() >= MaxArchiveDepth) return { actions: [], notes: ["Archive nested too deeply: not cleaned."] };
  const zip = await loadArchive(file);
  const { list } = members(zip);
  const wanted = new Set(req.findings.map((f) => f.member).filter((m): m is string => !!m));
  const actions: string[] = [];
  const notes: string[] = [];
  const dir = await tempDir();
  try {
    for (const m of list) {
      if (!req.stripAll && !wanted.has(m.entry.name)) continue;
      const path = await extractMember(dir, m);
      const r = await archiveDepth.run(currentArchiveDepth() + 1, () =>
        req.scrubber!.cleanFile(path, { ...req.cleanOptions, backup: false, dryRun: false, force: true }),
      );
      if (r.status === "error" || r.status === "skipped") {
        notes.push(`${m.entry.name}: ${r.error ?? r.status}`);
        continue;
      }
      if (r.status === "cleaned" || r.status === "partial") {
        setEntryData(m.entry, await readFile(path));
        actions.push(...r.actions.map((a) => `${m.entry.name}${MemberSep}${a}`));
        for (const n of r.notes) notes.push(`${m.entry.name}: ${n}`);
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  if (!actions.length) return { actions, notes };
  const out = buildZip(zip);
  parseZip(out);
  await writeAtomic(file, out);
  return { actions, notes };
}

export const archiveHandler: FormatHandler = {
  id: "archive",
  label: "ZIP archive",
  handles: (ext) => ext === "zip",
  clean: cleanArchive,
};
