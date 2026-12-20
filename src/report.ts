import type { FileCleanResult, FileScan, RestoreResult } from "./scrubber.js";
import type { Finding } from "./scan.js";
import type { Rule } from "./rules/types.js";

const color = process.stdout.isTTY && !process.env.NO_COLOR;
const c = (code: number) => (s: string) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);
export const red = c(31), green = c(32), yellow = c(33), dim = c(2), bold = c(1);

function findingLine(f: Finding): string {
  const conf = f.confidence === "high" ? red("high") : f.confidence === "medium" ? yellow("med ") : dim("low ");
  const what = f.removal === "group" ? `${f.removeGroup}` : f.removal === "list-item" ? `${f.writeTag} (entries)` : f.writeTag;
  return `    ${conf}  ${f.category.padEnd(11)} ${what.padEnd(34)} ${dim(f.preview)}`;
}

export function formatScan(r: FileScan): string {
  const lines: string[] = [];
  const head = r.error && !r.incomplete && r.findings.length === 0
    ? `${yellow("?")} ${r.file} ${dim(`(${r.error})`)}`
    : r.findings.length
      ? `${red("●")} ${r.file} ${dim(`[${r.fileType ?? "?"}]`)} ${r.findings.length} finding${r.findings.length === 1 ? "" : "s"}${r.writable ? "" : yellow(" (read-only format)")}`
      : r.incomplete
        ? `${yellow("?")} ${r.file} ${dim(`[${r.fileType ?? "?"}]`)} ${yellow("nothing found, but not fully checked")}: ${r.incomplete}`
        : `${green("○")} ${r.file} ${dim(`[${r.fileType ?? "?"}] no AI metadata`)}`;
  lines.push(head);
  for (const f of r.findings) lines.push(findingLine(f));
  if (r.findings.length) for (const n of r.notes) lines.push(`    ${dim("note:")} ${n}`);
  return lines.join("\n");
}

const statusLabel: Record<FileCleanResult["status"], string> = {
  "nothing-found": green("nothing to remove"),
  cleaned: green("cleaned"),
  partial: yellow("partly cleaned"),
  planned: bold("would remove"),
  skipped: yellow("skipped"),
  error: red("error"),
};

export function formatClean(r: FileCleanResult): string {
  const lines = [`${statusLabel[r.status]}  ${r.file}`];
  if (r.status === "planned" || r.status === "cleaned" || r.status === "partial") {
    for (const a of r.actions) lines.push(`    ${dim(a.startsWith("-") || /› -/.test(a) ? "exiftool" : "edit")} ${a}`);
  }
  if (r.status === "partial" || r.status === "skipped") {
    for (const f of r.remaining) lines.push(`    ${yellow("left:")} ${f.writeTag} ${dim(f.preview)}`);
  }
  if (r.backup && r.status !== "planned") lines.push(`    ${dim("backup:")} ${r.backup}`);
  if (r.error) lines.push(`    ${red("error:")} ${r.error}`);
  if (r.status !== "nothing-found") for (const n of r.notes) lines.push(`    ${dim("note:")} ${n}`);
  return lines.join("\n");
}

export function formatRestore(r: RestoreResult): string {
  if (r.status === "restored") return `${green("restored")}  ${r.file}`;
  if (r.status === "no-backup") return `${dim("no backup")}  ${r.file}`;
  return `${red("error")}  ${r.file}: ${r.error}`;
}

export function formatRules(rules: Rule[]): string {
  return rules
    .map((r) => `${bold(r.id)}  ${dim(`[${r.category}, ${r.confidence}, removes: ${r.removal === "group" ? r.removeGroup : r.removal}]`)}\n    ${r.description}`)
    .join("\n");
}
