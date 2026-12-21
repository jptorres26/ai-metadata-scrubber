import { createInterface } from "node:readline/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { exists } from "./backup.js";
import { PixelWatermarkNote } from "./capabilities.js";
import { loadConfigFile, mergeOptions, type ScrubberOptions } from "./config.js";
import { cleanWithEvidence, evidenceFormat, evidenceMeta, scanWithEvidence, writeEvidence, type EvidenceEntry } from "./evidence.js";
import { bold, dim, formatClean, formatRestore, formatRules, formatScan, red } from "./report.js";
import type { Confidence } from "./rules/types.js";
import { mapOrdered, Scrubber, type FileCleanResult, type FileScan, type RestoreResult } from "./scrubber.js";

export const HELP = `aiscrub: find and remove AI-generation metadata (uses ExifTool via exiftool-vendored)

Usage:
  aiscrub                                     (no arguments, in a terminal) open the step-by-step menu
  aiscrub menu                                open the step-by-step menu
  aiscrub ui [--port N] [--no-open]           open the web interface in your browser
  aiscrub scan    <files|dirs...> [options]   report AI metadata (changes nothing)
  aiscrub clean   <files|dirs...> [options]   remove it in place, after backing up each file
  aiscrub restore <files|dirs...> [options]   put originals back from their backups
  aiscrub rules   [options]                   list the active detection rules
  aiscrub doctor  [--json]                    check that ExifTool, Perl, ffmpeg and the C2PA reader work

Selection:
  -r, --recursive            descend into subfolders (default; --no-recursive to stay at the top level)
      --include <glob>       only files matching (comma list or repeat), e.g. "*.png,*.jpg"
      --exclude <glob>       skip matching files/dirs (comma list or repeat); case-insensitive

Detection:
  -c, --category <list>      only these categories (comma list or repeat):
                             c2pa, iptc-source, gen-params, generator, ai-labels,
                             code-built, office-build
      --min-confidence <l>   low | medium | high (default low)
      --disable-rule <id>    turn off a rule (repeatable)
      --config <file>        JSON config (default ./aiscrub.config.json if present)

Cleaning:
      --dry-run              show the exact ExifTool deletions; change nothing
      --strip-all            remove ALL metadata except --keep tags
      --keep <list>          tags kept by --strip-all (default Orientation,ICC_Profile)
      --no-backup            do not back up originals (asks to confirm; --yes skips)
      --force                clean even if a backup exists (the older backup is kept)
      --no-verify-pixels     skip the before/after image-data hash check
      --no-preserve-date     let the file modification date change

Restore:
      --delete-backup        remove each backup after restoring it

Output:
      --json                 machine-readable output
      --report <file>        also save an evidence report (scan/clean): .html, .csv or .json, with each
                             file's SHA-256 before and after, findings, outcome and times
  -y, --yes                  answer yes to confirmations
  -h, --help

Exit codes: 0 nothing found / all clean, 1 findings or something left behind, 2 errors or files not fully checked.
Backups are written next to each file as <name>${".aiscrub.bak"}.
`;

export interface RunHooks {
  /** Called with every result once a scan, clean or restore finishes. */
  onResults?(command: string, results: (FileScan | FileCleanResult | RestoreResult)[]): void;
}

/** Run one aiscrub command line (without the leading "aiscrub"). Returns the exit code. */
export async function runCli(argv: string[], hooks: RunHooks = {}): Promise<number> {
  if (argv.length === 0 && process.stdin.isTTY && process.stdout.isTTY) argv = ["menu"];
  if (argv[0] === "menu") {
    const { runMenu } = await import("./menu.js");
    return runMenu();
  }
  const { values: v, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      recursive: { type: "boolean", short: "r" },
      "no-recursive": { type: "boolean" },
      include: { type: "string", multiple: true },
      exclude: { type: "string", multiple: true },
      category: { type: "string", short: "c", multiple: true },
      "min-confidence": { type: "string" },
      "disable-rule": { type: "string", multiple: true },
      config: { type: "string" },
      "dry-run": { type: "boolean" },
      "strip-all": { type: "boolean" },
      keep: { type: "string" },
      "no-backup": { type: "boolean" },
      force: { type: "boolean" },
      "no-verify-pixels": { type: "boolean" },
      "no-preserve-date": { type: "boolean" },
      "delete-backup": { type: "boolean" },
      json: { type: "boolean" },
      report: { type: "string" },
      yes: { type: "boolean", short: "y" },
      help: { type: "boolean", short: "h" },
      port: { type: "string" },
      "no-open": { type: "boolean" },
    },
  });

  const [command, ...paths] = positionals;
  if (v.help || !command || command === "help") {
    process.stdout.write(HELP);
    return command || v.help ? 0 : 2;
  }
  if (!["scan", "clean", "restore", "rules", "ui", "doctor"].includes(command)) {
    process.stderr.write(`Unknown command: ${command}\n\n${HELP}`);
    return 2;
  }
  if (command !== "rules" && command !== "ui" && command !== "doctor" && paths.length === 0) {
    process.stderr.write(`aiscrub ${command}: give at least one file or directory.\n`);
    return 2;
  }

  if (v.report !== undefined) {
    if (command !== "scan" && command !== "clean") {
      process.stderr.write("--report works with scan and clean.\n");
      return 2;
    }
    try {
      evidenceFormat(v.report);
    } catch (err) {
      process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
      return 2;
    }
  }

  const configPath = v.config ?? ((await exists("aiscrub.config.json")) ? "aiscrub.config.json" : undefined);
  const fromFile = configPath ? await loadConfigFile(configPath) : undefined;
  const split = (xs?: string[]) => xs?.flatMap((x) => x.split(",")).map((x) => x.trim()).filter(Boolean);
  const fromCli: ScrubberOptions = {
    categories: split(v.category),
    minConfidence: v["min-confidence"] as Confidence | undefined,
    disableRules: split(v["disable-rule"]),
    keep: v.keep != null ? split([v.keep]) : undefined,
    verifyPixels: v["no-verify-pixels"] ? false : undefined,
    preserveFileDate: v["no-preserve-date"] ? false : undefined,
  };
  const options = mergeOptions(fromFile, fromCli);

  if (command === "doctor") {
    const { formatDoctor, runDoctor } = await import("./doctor.js");
    const report = await runDoctor(options);
    process.stdout.write(v.json ? JSON.stringify(report, null, 2) + "\n" : formatDoctor(report));
    return report.ok ? 0 : 2;
  }

  if (command === "ui") {
    const port = v.port === undefined ? 0 : Number(v.port);
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("--port must be a number from 0 to 65535");
    const { startUiServer, openBrowser } = await import("./ui/server.js");
    const ui = await startUiServer({ port, options, log: () => {} });
    process.stdout.write(
      `${bold("aiscrub web interface")} is running at:\n\n  ${ui.url}\n\n` +
        `${v["no-open"] ? "Open that address in your browser." : "Your browser should open it now. If not, copy the address into it."}\n` +
        `Keep this window open while you use it. Press Ctrl+C here to stop.\n`,
    );
    if (!v["no-open"]) openBrowser(ui.url);
    await new Promise<void>((done) => {
      const stop = () => done();
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
      process.once("SIGHUP", stop); // terminal window closed (Node raises this on Windows too)
    });
    process.stdout.write("\nStopping…\n");
    await ui.close();
    return 0;
  }

  if (command === "clean" && v["no-backup"] && !v["dry-run"] && !v.yes) {
    if (!process.stdin.isTTY) {
      process.stderr.write("--no-backup overwrites files with no way back. Add --yes to confirm.\n");
      return 2;
    }
    const rl = createInterface({ input: process.stdin, output: process.stderr });
    const answer = await rl.question("Clean files in place with NO backup? This cannot be undone. Type yes: ");
    rl.close();
    if (answer.trim().toLowerCase() !== "yes") return 2;
  }

  const scrubber = await Scrubber.create(options);
  try {
    if (command === "rules") {
      if (v.json) process.stdout.write(JSON.stringify(scrubber.activeRules, null, 2) + "\n");
      else process.stdout.write(formatRules(scrubber.activeRules) + "\n");
      return 0;
    }

    const skipped: { path: string; reason: string }[] = [];
    const walkOptions = {
      recursive: !v["no-recursive"],
      include: split(v.include),
      exclude: split(v.exclude),
      onSkip: (path: string, reason: string) => skipped.push({ path, reason }),
    };
    const files = command === "restore" ? scrubber.restoreTargets(paths, walkOptions) : scrubber.files(paths, walkOptions);
    const n = scrubber.options.concurrency;
    const results: (FileScan | FileCleanResult | RestoreResult)[] = [];
    const evidence: EvidenceEntry[] = [];
    const reportPath = v.report;
    let exit = 0;
    let noBackup = 0;

    if (command === "scan") {
      const failed = (f: string, err: unknown): FileScan => ({ file: f, writable: false, exifWritable: false, findings: [], notes: [], error: errText(err) });
      const scanSafe = (f: string): Promise<FileScan> =>
        reportPath
          ? scanWithEvidence(scrubber, f).then(
              ({ result, entry }) => (evidence.push(entry), result),
              (err) => {
                const r = failed(f, err);
                const at = new Date().toISOString();
                evidence.push({ file: f, command: "scan", status: "unreadable", startedAt: at, finishedAt: at, findings: [], notes: [], error: r.error });
                return r;
              },
            )
          : scrubber.scanFile(f).catch((err) => failed(f, err));
      for await (const r of mapOrdered(files, n, scanSafe)) {
        results.push(r);
        if (r.findings.length) exit = Math.max(exit, 1);
        if ((r.error || r.incomplete) && !r.findings.length) exit = 2; // could not read (all of) it: not the same as clean
        if (!v.json) process.stdout.write(formatScan(r) + "\n");
      }
    } else if (command === "clean") {
      const opts = { stripAll: v["strip-all"], dryRun: v["dry-run"], backup: !v["no-backup"], force: v.force };
      const failed = (f: string, err: unknown): FileCleanResult => ({ file: f, status: "error", before: [], remaining: [], actions: [], notes: [], error: errText(err) });
      const cleanSafe = (f: string): Promise<FileCleanResult> =>
        reportPath
          ? cleanWithEvidence(scrubber, f, opts).then(
              ({ result, entry }) => (evidence.push(entry), result),
              (err) => {
                const r = failed(f, err);
                const at = new Date().toISOString();
                evidence.push({ file: f, command: "clean", status: "error", startedAt: at, finishedAt: at, findings: [], notes: [], error: r.error });
                return r;
              },
            )
          : scrubber.cleanFile(f, opts).catch((err) => failed(f, err));
      for await (const r of mapOrdered(files, n, cleanSafe)) {
        results.push(r);
        if (r.status === "error") exit = 2;
        else if (r.status === "partial" || r.status === "skipped") exit = Math.max(exit, 1);
        if (!v.json && (r.status !== "nothing-found" || v["no-recursive"])) process.stdout.write(formatClean(r) + "\n");
      }
    } else {
      // Files named on the command line always get a line; untouched files found in a folder don't.
      const sfx = scrubber.options.backupSuffix;
      const named = new Set(paths.map((p) => resolve(p.endsWith(sfx) ? p.slice(0, -sfx.length) : p)));
      for await (const r of mapOrdered(files, n, (f) => scrubber.restoreFile(f, v["delete-backup"]))) {
        if (r.status === "no-backup") {
          noBackup++;
          if (!v["no-recursive"] && !named.has(resolve(r.file))) continue;
        }
        results.push(r);
        if (r.status === "error") exit = 2;
        if (!v.json) process.stdout.write(formatRestore(r) + "\n");
      }
    }

    for (const s of skipped) {
      // A path that could not be read means the run is incomplete: never report that as "all clean".
      if (!s.reason.startsWith("symbolic link")) exit = 2;
      if (!v.json) process.stderr.write(`${dim("skipped")} ${s.path}: ${s.reason}\n`);
    }
    hooks.onResults?.(command, results);
    if (reportPath) {
      // Same order as the files were listed.
      const order = new Map(results.map((r, i) => [r.file, i]));
      evidence.sort((a, b) => (order.get(a.file) ?? 0) - (order.get(b.file) ?? 0));
      const meta = await evidenceMeta(scrubber, command, {
        stripAll: v["strip-all"], dryRun: v["dry-run"], backup: command === "clean" ? !v["no-backup"] : undefined,
        categories: split(v.category), minConfidence: v["min-confidence"], disableRules: split(v["disable-rule"]),
      });
      try {
        await writeEvidence(reportPath, meta, evidence);
        (v.json ? process.stderr : process.stdout).write(`${dim("report saved:")} ${reportPath}\n`);
      } catch (err) {
        process.stderr.write(`${red("Could not save the report:")} ${errText(err)}\n`);
        exit = 2;
      }
    }
    if (v.json) {
      process.stdout.write(JSON.stringify({ command, results, skipped }, null, 2) + "\n");
    } else if (command === "restore") {
      process.stdout.write(restoreSummary(results as RestoreResult[], noBackup, scrubber.options.backupSuffix) + "\n");
    } else {
      process.stdout.write(summary(command, results as (FileScan | FileCleanResult)[]) + "\n");
    }
    return exit;
  } finally {
    await scrubber.end();
  }
}

function restoreSummary(results: RestoreResult[], noBackup: number, suffix: string): string {
  const restored = results.filter((r) => r.status === "restored").length;
  const errors = results.filter((r) => r.status === "error").length;
  if (restored === 0 && errors === 0) {
    return `\nNothing restored: no backups found. Backups are made by clean and sit next to each file as <name>${suffix}.`;
  }
  const parts = [`${restored} restored`];
  if (errors) parts.push(`${errors} could not be restored`);
  if (noBackup) parts.push(`${noBackup} had no backup (never changed by clean, or already restored with --delete-backup)`);
  return `\n${parts.join(", ")}.`;
}

function summary(command: string, results: (FileScan | FileCleanResult)[]): string {
  if (command === "scan") {
    const rs = results as FileScan[];
    const hit = rs.filter((r) => r.findings.length).length;
    const errs = rs.filter((r) => r.error && !r.incomplete && !r.findings.length).length;
    const part = rs.filter((r) => r.incomplete && !r.findings.length).length;
    return `\n${bold(`${rs.length} file(s) scanned`)}: ${hit} with AI metadata${errs ? `, ${errs} unreadable` : ""}${part ? `, ${part} not fully checked` : ""}.\n${dim(PixelWatermarkNote)}`;
  }
  const rs = results as FileCleanResult[];
  const count = (s: string) => rs.filter((r) => r.status === s).length;
  const parts = ["cleaned", "partial", "planned", "skipped", "error", "nothing-found"]
    .map((s) => [s, count(s)] as const)
    .filter(([, n]) => n)
    .map(([s, n]) => `${n} ${s}`);
  return `\n${bold(`${rs.length} file(s)`)}: ${parts.join(", ") || "none"}.\n${dim(PixelWatermarkNote)}`;
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
