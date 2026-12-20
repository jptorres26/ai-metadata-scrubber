import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, stat, writeFile } from "node:fs/promises";
import { extname } from "node:path";
import { ffmpegVersion } from "./formats/ffmpeg.js";
import type { Finding } from "./scan.js";
import type { CleanOptions, FileCleanResult, FileScan, Scrubber } from "./scrubber.js";

/** One file's line in an evidence report: what was found, what was done, and fingerprints of the file before and after. */
export interface EvidenceEntry {
  file: string;
  command: "scan" | "clean";
  /** scan: found | none | incomplete | unreadable. clean: the clean status. */
  status: string;
  startedAt: string;
  finishedAt: string;
  sha256Before?: string;
  sizeBefore?: number;
  sha256After?: string;
  sizeAfter?: number;
  findings: Finding[];
  /** clean only: what is still there afterwards. */
  remaining?: Finding[];
  actions?: string[];
  backup?: string;
  notes: string[];
  error?: string;
}

export interface EvidenceMeta {
  tool: string;
  toolVersion: string;
  exiftoolVersion?: string;
  /** The ffmpeg in use and where it came from, e.g. "7.1.1 (system)" or "6.0 (bundled)". */
  ffmpeg?: string;
  /** "Node v22.x" or "Node v26.x (standalone app)". */
  runtime?: string;
  command: string;
  options: Record<string, unknown>;
  createdAt: string;
}

export type EvidenceFormat = "csv" | "html" | "json";

export function evidenceFormat(path: string): EvidenceFormat {
  const ext = extname(path).slice(1).toLowerCase();
  if (ext === "csv" || ext === "json") return ext;
  if (ext === "html" || ext === "htm") return "html";
  throw new Error(`Report file must end in .csv, .html or .json (got "${path}").`);
}

/** SHA-256 and size of a file, or undefined if it cannot be read. */
export async function fingerprint(file: string): Promise<{ sha256: string; size: number } | undefined> {
  try {
    const st = await stat(file);
    if (!st.isFile()) return undefined;
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
    return { sha256: hash.digest("hex"), size: st.size };
  } catch {
    return undefined;
  }
}

export function scanStatus(r: FileScan): string {
  return r.findings.length ? "found" : r.incomplete ? "incomplete" : r.error ? "unreadable" : "none";
}

export async function scanWithEvidence(scrubber: Scrubber, file: string): Promise<{ result: FileScan; entry: EvidenceEntry }> {
  const startedAt = new Date().toISOString();
  const fp = await fingerprint(file);
  const result = await scrubber.scanFile(file);
  return {
    result,
    entry: {
      file,
      command: "scan",
      status: scanStatus(result),
      startedAt,
      finishedAt: new Date().toISOString(),
      sha256Before: fp?.sha256,
      sizeBefore: fp?.size,
      findings: result.findings,
      notes: result.incomplete ? [`Not fully checked: ${result.incomplete}`, ...result.notes] : result.notes,
      error: result.error,
    },
  };
}

export async function cleanWithEvidence(
  scrubber: Scrubber,
  file: string,
  opts: CleanOptions,
): Promise<{ result: FileCleanResult; entry: EvidenceEntry }> {
  const startedAt = new Date().toISOString();
  const before = await fingerprint(file);
  const result = await scrubber.cleanFile(file, opts);
  const after = await fingerprint(file);
  return { result, entry: entryFromClean(result, startedAt, before, after) };
}

export function entryFromClean(
  r: FileCleanResult,
  startedAt: string,
  before?: { sha256: string; size: number },
  after?: { sha256: string; size: number },
): EvidenceEntry {
  return {
    file: r.file,
    command: "clean",
    status: r.status,
    startedAt,
    finishedAt: new Date().toISOString(),
    sha256Before: before?.sha256,
    sizeBefore: before?.size,
    sha256After: after?.sha256,
    sizeAfter: after?.size,
    findings: r.before,
    remaining: r.remaining,
    actions: r.actions,
    backup: r.backup,
    notes: r.notes,
    error: r.error,
  };
}

/** What happened to one finding in a clean: removed, left, or (scan / dry run) found. */
function outcome(e: EvidenceEntry, f: Finding): string {
  if (e.command === "scan" || e.status === "planned") return "found";
  if (e.status === "error" || e.status === "skipped") return "not removed";
  const left = new Set((e.remaining ?? []).map((x) => `${x.ruleId}|${x.key}`));
  return left.has(`${f.ruleId}|${f.key}`) ? "still there" : "removed";
}

/**
 * A spreadsheet treats a cell that starts with = + - @ (or a tab/CR) as a formula. Metadata values come from
 * the files being checked, so anyone could plant one: prefix such cells with ' so they stay text.
 */
export function csvCell(value: unknown): string {
  let s = value == null ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const CsvColumns = [
  "file", "command", "status", "sha256_before", "size_before", "sha256_after", "size_after",
  "rule", "category", "confidence", "tag", "value", "outcome", "started_at", "finished_at", "backup", "notes", "error",
] as const;

export function toCsv(entries: EvidenceEntry[]): string {
  const rows: string[] = [CsvColumns.join(",")];
  for (const e of entries) {
    const common = (f?: Finding) => [
      e.file, e.command, e.status, e.sha256Before, e.sizeBefore, e.sha256After, e.sizeAfter,
      f?.ruleId, f?.category, f?.confidence, f?.writeTag, f ? (f.values?.join(" | ") ?? f.preview) : "", f ? outcome(e, f) : "",
      e.startedAt, e.finishedAt, e.backup, e.notes.join(" | "), e.error,
    ];
    if (e.findings.length === 0) rows.push(common().map(csvCell).join(","));
    for (const f of e.findings) rows.push(common(f).map(csvCell).join(","));
  }
  // BOM so Excel opens it as UTF-8; CRLF as RFC 4180 asks.
  return "\uFEFF" + rows.join("\r\n") + "\r\n";
}

export function escapeHtml(s: unknown): string {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export function toHtml(meta: EvidenceMeta, entries: EvidenceEntry[]): string {
  const count = (s: string) => entries.filter((e) => e.status === s).length;
  const statuses = [...new Set(entries.map((e) => e.status))];
  const fileBlocks = entries.map((e) => {
    const rows = e.findings
      .map((f) => `<tr><td>${escapeHtml(f.confidence)}</td><td>${escapeHtml(f.category)}</td><td><code>${escapeHtml(f.writeTag)}</code></td>` +
        `<td class="v">${escapeHtml(f.values?.join(" | ") ?? f.preview)}</td><td>${escapeHtml(f.ruleId)}</td><td>${escapeHtml(outcome(e, f))}</td></tr>`)
      .join("");
    const hash = (label: string, h?: string, size?: number) =>
      h ? `<div><span class="k">${label}</span> <code>${h}</code> <span class="k">(${size} bytes)</span></div>` : "";
    const changed = e.sha256Before && e.sha256After ? (e.sha256Before === e.sha256After ? "file unchanged" : "file changed") : "";
    return `<section class="file s-${escapeHtml(e.status)}">
<h2><span class="st">${escapeHtml(e.status)}</span> ${escapeHtml(e.file)}</h2>
<div class="hashes">${hash("SHA-256 before", e.sha256Before, e.sizeBefore)}${hash("SHA-256 after", e.sha256After, e.sizeAfter)}${changed ? `<div class="k">${changed}</div>` : ""}</div>
<div class="k">Checked ${escapeHtml(e.startedAt)} – ${escapeHtml(e.finishedAt)}${e.backup ? ` · backup: <code>${escapeHtml(e.backup)}</code>` : ""}</div>
${rows ? `<table><thead><tr><th>Confidence</th><th>Category</th><th>Tag</th><th>Value</th><th>Rule</th><th>Outcome</th></tr></thead><tbody>${rows}</tbody></table>` : `<p class="k">No AI metadata found.</p>`}
${e.actions?.length ? `<details><summary>Actions (${e.actions.length})</summary><ul>${e.actions.map((a) => `<li><code>${escapeHtml(a)}</code></li>`).join("")}</ul></details>` : ""}
${e.notes.map((n) => `<p class="note">${escapeHtml(n)}</p>`).join("")}
${e.error ? `<p class="err">${escapeHtml(e.error)}</p>` : ""}
</section>`;
  });
  const opts = Object.entries(meta.options).filter(([, v]) => v !== undefined && !(Array.isArray(v) && v.length === 0));
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>aiscrub ${escapeHtml(meta.command)} report</title>
<style>
body{font:14px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;margin:2rem auto;max-width:72rem;padding:0 1rem;color:#1d1d1f;background:#fff}
h1{font-size:1.4rem;margin:0 0 .25rem}h2{font-size:1rem;margin:0 0 .4rem;word-break:break-all}
.k{color:#555;font-size:.85rem}code{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:.85em;word-break:break-all}
section.file{border:1px solid #d8d8dc;border-radius:8px;padding:.8rem 1rem;margin:.8rem 0}
.st{display:inline-block;font-size:.75rem;padding:.05rem .45rem;border-radius:999px;background:#eee;margin-right:.3rem;vertical-align:1px}
.s-found .st,.s-partial .st,.s-error .st,.s-unreadable .st{background:#fde2e1;color:#8a1c14}
.s-cleaned .st,.s-none .st,.s-nothing-found .st{background:#dff3e3;color:#155724}
.s-incomplete .st,.s-skipped .st,.s-planned .st{background:#fff3cd;color:#664d03}
table{border-collapse:collapse;width:100%;margin:.5rem 0}th,td{text-align:left;border-top:1px solid #e5e5ea;padding:.3rem .4rem;vertical-align:top}
th{font-weight:600;font-size:.8rem;color:#555}td.v{max-width:28rem;word-break:break-word}
.note{color:#555;margin:.3rem 0}.err{color:#8a1c14;margin:.3rem 0}
dl{display:grid;grid-template-columns:max-content 1fr;gap:.1rem 1rem;margin:.6rem 0}dt{color:#555}dd{margin:0}
@media (prefers-color-scheme:dark){body{background:#1c1c1e;color:#f2f2f7}.k,.note,th,dt{color:#aeaeb2}section.file{border-color:#3a3a3c}th,td{border-color:#3a3a3c}}
@media print{section.file{break-inside:avoid}}
</style></head><body>
<h1>aiscrub ${escapeHtml(meta.command)} report</h1>
<dl>
<dt>Created</dt><dd>${escapeHtml(meta.createdAt)}</dd>
<dt>Tool</dt><dd>${escapeHtml(meta.tool)} ${escapeHtml(meta.toolVersion)}${meta.exiftoolVersion ? ` · ExifTool ${escapeHtml(meta.exiftoolVersion)}` : ""}${meta.ffmpeg ? ` · ffmpeg ${escapeHtml(meta.ffmpeg)}` : ""}${meta.runtime ? ` · ${escapeHtml(meta.runtime)}` : ""}</dd>
<dt>Files</dt><dd>${entries.length}: ${statuses.map((s) => `${count(s)} ${escapeHtml(s)}`).join(", ")}</dd>
${opts.length ? `<dt>Options</dt><dd><code>${escapeHtml(opts.map(([k, v]) => `${k}=${Array.isArray(v) ? v.join(",") : v}`).join(" "))}</code></dd>` : ""}
</dl>
<p class="k">SHA-256 fingerprints identify the exact bytes of each file before and after this run. Metadata only: watermarks embedded in the pixels or audio themselves are not detected.</p>
${fileBlocks.join("\n")}
</body></html>
`;
}

export function renderEvidence(format: EvidenceFormat, meta: EvidenceMeta, entries: EvidenceEntry[]): string {
  if (format === "csv") return toCsv(entries);
  if (format === "html") return toHtml(meta, entries);
  return JSON.stringify({ ...meta, files: entries }, null, 2) + "\n";
}

export async function writeEvidence(path: string, meta: EvidenceMeta, entries: EvidenceEntry[]): Promise<void> {
  await writeFile(path, renderEvidence(evidenceFormat(path), meta, entries), "utf8");
}

/** This package's version, from its package.json (one or two folders up from the compiled file). */
export async function toolVersion(): Promise<string> {
  for (const rel of ["../package.json", "../../package.json"]) {
    try {
      const pkg = JSON.parse(await readFile(new URL(rel, import.meta.url), "utf8")) as { name?: string; version?: string };
      if (pkg.name === "ai-metadata-scrubber" && pkg.version) return pkg.version;
    } catch {
      // try the next place
    }
  }
  return "unknown";
}

export async function evidenceMeta(scrubber: Scrubber, command: string, options: Record<string, unknown>): Promise<EvidenceMeta> {
  return {
    tool: "aiscrub",
    toolVersion: await toolVersion(),
    exiftoolVersion: await scrubber.exiftoolVersion().catch(() => undefined),
    ffmpeg: scrubber.ffmpeg ? `${(await ffmpegVersion(scrubber.ffmpeg.path)) ?? "unknown version"} (${scrubber.ffmpeg.source})` : undefined,
    runtime: `Node ${process.version}${process.env["AISCRUB_APP"] === "1" ? " (standalone app)" : ""}`,
    command,
    options,
    createdAt: new Date().toISOString(),
  };
}
