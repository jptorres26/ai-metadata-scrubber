import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { exists } from "./backup.js";
import { PixelWatermarkNote } from "./capabilities.js";
import { loadConfigFile, mergeOptions, type ScrubberOptions } from "./config.js";
import { bold, dim, formatClean, formatRestore, formatRules, formatScan, red } from "./report.js";
import type { Confidence } from "./rules/types.js";
import { mapOrdered, Scrubber, type FileCleanResult, type FileScan, type RestoreResult } from "./scrubber.js";

export const HELP = `aiscrub: find and remove AI-generation metadata (uses ExifTool via exiftool-vendored)

Usage:
  aiscrub                                     (no arguments, in a terminal) open the step-by-step menu
  aiscrub menu                                open the step-by-step menu
  aiscrub scan    <files|dirs...> [options]   report AI metadata (changes nothing)
  aiscrub clean   <files|dirs...> [options]   remove it in place, after backing up each file
  aiscrub restore <files|dirs...> [options]   put originals back from their backups
  aiscrub rules   [options]                   list the active detection rules

Selection:
  -r, --recursive            descend into directories
      --include <glob>       only files matching (comma list or repeat), e.g. "*.png,*.jpg"
      --exclude <glob>       skip matching files/dirs (comma list or repeat); case-insensitive

Detection:
  -c, --category <list>      only these categories (comma list or repeat):
                             c2pa, iptc-source, gen-params, generator, ai-labels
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
  -y, --yes                  answer yes to confirmations
  -h, --help

Exit codes: 0 nothing found / all clean, 1 findings or something left behind, 2 errors.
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
      yes: { type: "boolean", short: "y" },
      help: { type: "boolean", short: "h" },
    },
  });

  const [command, ...paths] = positionals;
  if (v.help || !command || command === "help") {
    process.stdout.write(HELP);
    return command || v.help ? 0 : 2;
  }
  if (!["scan", "clean", "restore", "rules"].includes(command)) {
    process.stderr.write(`Unknown command: ${command}\n\n${HELP}`);
    return 2;
  }
  if (command !== "rules" && paths.length === 0) {
    process.stderr.write(`aiscrub ${command}: give at least one file or directory.\n`);
    return 2;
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
    const files = scrubber.files(paths, {
      recursive: v.recursive,
      include: split(v.include),
      exclude: split(v.exclude),
      // restore works from the backups themselves, so let them through
      skipSuffixes: command === "restore" ? [] : undefined,
      onSkip: (path, reason) => skipped.push({ path, reason }),
    });
    const n = scrubber.options.concurrency;
    const results: (FileScan | FileCleanResult | RestoreResult)[] = [];
    let exit = 0;

    if (command === "scan") {
      for await (const r of mapOrdered(files, n, (f) => scrubber.scanFile(f))) {
        results.push(r);
        if (r.findings.length) exit = Math.max(exit, 1);
        if (!v.json) process.stdout.write(formatScan(r) + "\n");
      }
    } else if (command === "clean") {
      const opts = { stripAll: v["strip-all"], dryRun: v["dry-run"], backup: !v["no-backup"], force: v.force };
      for await (const r of mapOrdered(files, n, (f) => scrubber.cleanFile(f, opts))) {
        results.push(r);
        if (r.status === "error") exit = 2;
        else if (r.status === "partial" || r.status === "skipped") exit = Math.max(exit, 1);
        if (!v.json && (r.status !== "nothing-found" || !v.recursive)) process.stdout.write(formatClean(r) + "\n");
      }
    } else {
      // restore: accept either the files or their backups; collect originals once
      const seen = new Set<string>();
      const sfx = scrubber.options.backupSuffix;
      async function* originals() {
        for await (const f of files) {
          const target = f.endsWith(sfx) ? f.slice(0, -sfx.length) : f;
          if (!seen.has(target)) {
            seen.add(target);
            yield target;
          }
        }
      }
      for await (const r of mapOrdered(originals(), n, (f) => scrubber.restoreFile(f, v["delete-backup"]))) {
        if (r.status === "no-backup" && v.recursive) continue; // silence for unmodified files in a tree
        results.push(r);
        if (r.status === "error") exit = 2;
        if (!v.json) process.stdout.write(formatRestore(r) + "\n");
      }
    }

    for (const s of skipped) {
      if (s.reason === "not found") exit = 2;
      if (!v.json) process.stderr.write(`${dim("skipped")} ${s.path}: ${s.reason}\n`);
    }
    hooks.onResults?.(command, results);
    if (v.json) {
      process.stdout.write(JSON.stringify({ command, results, skipped }, null, 2) + "\n");
    } else if (command !== "restore") {
      process.stdout.write(summary(command, results as (FileScan | FileCleanResult)[]) + "\n");
    }
    return exit;
  } finally {
    await scrubber.end();
  }
}

function summary(command: string, results: (FileScan | FileCleanResult)[]): string {
  if (command === "scan") {
    const rs = results as FileScan[];
    const hit = rs.filter((r) => r.findings.length).length;
    const errs = rs.filter((r) => r.error && !r.findings.length).length;
    return `\n${bold(`${rs.length} file(s) scanned`)}: ${hit} with AI metadata${errs ? `, ${errs} unreadable` : ""}.\n${dim(PixelWatermarkNote)}`;
  }
  const rs = results as FileCleanResult[];
  const count = (s: string) => rs.filter((r) => r.status === s).length;
  const parts = ["cleaned", "partial", "planned", "skipped", "error", "nothing-found"]
    .map((s) => [s, count(s)] as const)
    .filter(([, n]) => n)
    .map(([s, n]) => `${n} ${s}`);
  return `\n${bold(`${rs.length} file(s)`)}: ${parts.join(", ") || "none"}.\n${dim(PixelWatermarkNote)}`;
}
