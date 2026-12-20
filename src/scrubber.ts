import { rm } from "node:fs/promises";
import { extname } from "node:path";
import { DefaultExiftoolArgs, ExifTool, TagEditValueTagNames, type TagEdit } from "exiftool-vendored";
import { createBackup, exists, restoreBackup, sameContent } from "./backup.js";
import { c2paDeletable, formatNotes, isWritable, mismatchedExtension } from "./capabilities.js";
import { Defaults, validateOptions, type ScrubberOptions } from "./config.js";
import { writeTempExiftoolConfig, type TempConfig } from "./exiftoolConfig.js";
import { judgeOfficeStructure, OfficeExtensions, readOfficeStructure } from "./office.js";
import { AiPngKeywords, BuiltinCategories, BuiltinRules } from "./rules/builtin.js";
import { ConfidenceRank, type Rule } from "./rules/types.js";
import { compileRule, matchTags, toTagValues, type CompiledRule, type Finding } from "./scan.js";
import { walk, type WalkOptions } from "./walk.js";

export interface FileScan {
  file: string;
  fileType?: string;
  /** Extension for the type ExifTool detected from the content, e.g. "jpg". */
  detectedExtension?: string;
  writable: boolean;
  findings: Finding[];
  notes: string[];
  error?: string;
}

export interface CleanOptions {
  /** Remove all metadata except the `keep` tags, whether or not AI metadata was found. */
  stripAll?: boolean;
  /** Show what would be removed; change nothing. */
  dryRun?: boolean;
  /** Back up the original before writing. Default true. */
  backup?: boolean;
  /** Clean even when a backup already exists (the existing, older backup is kept). */
  force?: boolean;
}

export type CleanStatus =
  | "nothing-found" // no matching metadata
  | "cleaned" // everything matched was removed and verified gone
  | "partial" // written, but some findings could not be removed
  | "planned" // dry run
  | "skipped" // read-only format or existing backup
  | "error"; // failed; original restored if a backup existed

export interface FileCleanResult {
  file: string;
  status: CleanStatus;
  before: Finding[];
  remaining: Finding[];
  /** ExifTool operations, e.g. "-IFD0:Software=", "-XMP-dc:Subject-=AI generated". */
  actions: string[];
  backup?: string;
  notes: string[];
  error?: string;
}

export interface RestoreResult {
  file: string;
  status: "restored" | "no-backup" | "error";
  error?: string;
}

const SafeTagRE = /^[A-Za-z0-9_-]+(?::[A-Za-z0-9_-]+)*$/;
const ReadArgs = ["-a", "-G0:1", "-u"];

/**
 * Scans and cleans files with one long-lived ExifTool process pool.
 * Create with `await Scrubber.create(options)` and always `await scrubber.end()`.
 */
export class Scrubber {
  readonly options: ScrubberOptions & typeof Defaults;
  readonly activeRules: Rule[];
  private readonly compiled: CompiledRule[];

  private constructor(
    options: ScrubberOptions,
    private readonly et: ExifTool,
    private readonly config: TempConfig,
  ) {
    this.options = { ...Defaults, ...options };
    const disabled = new Set(options.disableRules ?? []);
    const categories = options.categories?.length ? new Set(options.categories) : undefined;
    const min = ConfidenceRank[this.options.minConfidence];
    this.activeRules = [...BuiltinRules, ...(options.rules ?? [])].filter(
      (r) =>
        !disabled.has(r.id) &&
        (!categories || categories.has(r.category)) &&
        ConfidenceRank[r.confidence] >= min,
    );
    this.compiled = this.activeRules.map(compileRule);
  }

  static async create(options: ScrubberOptions = {}): Promise<Scrubber> {
    validateOptions(options);
    const allRules = [...BuiltinRules, ...(options.rules ?? [])];
    // Compile rules up front so a bad regex fails before any ExifTool process starts.
    allRules.forEach(compileRule);
    // A typo here would silently match nothing and report files as clean.
    const knownCategories = new Set<string>([...BuiltinCategories, ...allRules.map((r) => r.category)]);
    for (const c of options.categories ?? []) {
      if (!knownCategories.has(c)) throw new Error(`Unknown category "${c}". Known categories: ${[...knownCategories].join(", ")}`);
    }
    const knownIds = new Set(allRules.map((r) => r.id));
    for (const id of options.disableRules ?? []) {
      if (!knownIds.has(id)) throw new Error(`Unknown rule "${id}" in disableRules. Run "aiscrub rules" to list rule ids.`);
    }
    const config = await writeTempExiftoolConfig({ ...AiPngKeywords, ...options.pngKeywords });
    const et = new ExifTool({
      exiftoolArgs: ["-config", config.path, ...DefaultExiftoolArgs],
      maxProcs: options.concurrency ?? Defaults.concurrency,
      taskTimeoutMillis: 120_000,
      ...(options.exiftoolPath ? { exiftoolPath: options.exiftoolPath } : {}),
    });
    return new Scrubber(options, et, config);
  }

  async end(): Promise<void> {
    await this.et.end();
    await this.config.cleanup();
  }

  exiftoolVersion(): Promise<string> {
    return this.et.version();
  }

  /**
   * Expand paths (files, directories). Backups are skipped unless
   * `walkOptions.skipSuffixes` is given (restore passes [] to see them).
   */
  files(paths: string[], walkOptions: WalkOptions = {}): AsyncGenerator<string> {
    return walk(paths, { ...walkOptions, skipSuffixes: walkOptions.skipSuffixes ?? [this.options.backupSuffix] });
  }

  /**
   * The original files to restore for `paths`: accepts originals or their
   * backups, finds backups whose original was deleted, and yields each original once.
   */
  async *restoreTargets(paths: string[], walkOptions: WalkOptions = {}): AsyncGenerator<string> {
    const sfx = this.options.backupSuffix;
    const resolved = await Promise.all(paths.map(async (p) => (!(await exists(p)) && (await exists(p + sfx)) ? p + sfx : p)));
    const seen = new Set<string>();
    for await (const f of this.files(resolved, { ...walkOptions, skipSuffixes: [] })) {
      const target = f.endsWith(sfx) ? f.slice(0, -sfx.length) : f;
      if (!seen.has(target)) {
        seen.add(target);
        yield target;
      }
    }
  }

  async scanFile(file: string): Promise<FileScan> {
    let raw: Record<string, unknown>;
    try {
      raw = (await this.et.readRaw(file, { readArgs: ReadArgs })) as Record<string, unknown>;
    } catch (err) {
      return { file, writable: await isWritable(file), findings: [], notes: [], error: cleanError(err) };
    }
    const str = (k: string) => (typeof raw[k] === "string" ? (raw[k] as string) : undefined);
    const fileType = str("File:FileType");
    const detectedExt = str("File:FileTypeExtension");
    const writable = await isWritable(file, detectedExt);
    const exifErr = raw["ExifTool:Error"] ?? missingModuleError(raw);
    const findings = matchTags(toTagValues(raw), this.compiled);
    const notes = formatNotes(fileType, writable);
    const officeRule = this.activeRules.find((r) => r.detector === "office-structure");
    // Without Archive::Zip, ExifTool calls these files plain "ZIP": go by the file name then.
    const officeExt = (detectedExt && detectedExt.toLowerCase() !== "zip" ? detectedExt : extname(file).slice(1)).toLowerCase();
    if (officeRule && OfficeExtensions.has(officeExt)) {
      const structure = await readOfficeStructure(file).catch(() => undefined);
      const verdict = structure && judgeOfficeStructure(structure);
      if (verdict?.builtByProgram) {
        findings.push({
          ruleId: officeRule.id,
          category: officeRule.category,
          confidence: officeRule.confidence,
          description: officeRule.description,
          key: "ZIP:Structure",
          writeTag: "ZIP:Structure",
          preview: verdict.reasons.join("; "),
          removal: "none",
        });
        notes.push(
          "To make it an ordinary Office file, open it in Word, Excel or PowerPoint and use Save As. Turn on " +
            "\"Remove personal information from this file on save\" first (Mac: Review > Protect Document) so your name isn't added.",
        );
      }
    }
    const realExt = mismatchedExtension(file, detectedExt);
    if (realExt) notes.push(misnamedNote(file, fileType, realExt));
    if (findings.some((f) => f.category === "c2pa") && !c2paDeletable(fileType)) {
      notes.push(`ExifTool can detect C2PA in ${fileType ?? "this format"} but cannot delete it.`);
    }
    return {
      file,
      fileType,
      detectedExtension: detectedExt?.toLowerCase(),
      writable,
      findings,
      notes,
      ...(typeof exifErr === "string" ? { error: exifErr } : {}),
    };
  }

  /** SHA-256 of the image/audio/video data only (ExifTool ImageDataHash), if ExifTool supports the format. */
  async mediaHash(file: string): Promise<string | undefined> {
    try {
      const raw = (await this.et.readRaw(file, { readArgs: ["-ImageDataHash", "-api", "ImageHashType=SHA256"] })) as Record<string, unknown>;
      const h = raw["ImageDataHash"];
      return typeof h === "string" && /^[0-9a-f]{64}$/i.test(h) ? h : undefined;
    } catch {
      return undefined;
    }
  }

  /** Build the ExifTool operations that remove `findings` (or strip everything for strip-all). */
  plan(findings: Finding[], stripAll: boolean): { tags: string[]; groups: string[]; edits: TagEdit[]; stripArgs: string[]; actions: string[] } {
    const tags = new Set<string>();
    const groups = new Set<string>();
    const edits: TagEdit[] = [];
    const stripArgs: string[] = [];
    if (stripAll) {
      for (const k of this.options.keep) if (!SafeTagRE.test(k)) throw new Error(`Invalid keep tag: ${k}`);
      stripArgs.push("-all=", ...(this.options.keep.length ? ["-tagsFromFile", "@", ...this.options.keep.map((k) => `-${k}`)] : []));
    } else {
      for (const f of findings) {
        if (f.removal === "none") continue;
        if (f.removal === "group" && f.removeGroup) {
          if (SafeTagRE.test(f.removeGroup)) groups.add(f.removeGroup);
        } else if (f.removal === "list-item" && f.matchedItems && TagEditValueTagNames.includes(f.writeTag)) {
          for (const value of f.matchedItems) edits.push({ operation: "remove", tag: f.writeTag, value } as TagEdit);
        } else if (SafeTagRE.test(f.writeTag)) {
          tags.add(f.writeTag);
        }
      }
    }
    const actions = [
      ...stripArgs.slice(0, 1).map(() => `-all= (keep: ${this.options.keep.join(", ") || "nothing"})`),
      ...[...groups].map((g) => `-${g}=`),
      ...edits.map((e) => `-${e.tag}-=${(e as { value: string }).value}`),
      ...[...tags].map((t) => `-${t}=`),
    ];
    return { tags: [...tags], groups: [...groups], edits, stripArgs, actions };
  }

  async cleanFile(file: string, opts: CleanOptions = {}): Promise<FileCleanResult> {
    const backupWanted = opts.backup !== false;
    const scan = await this.scanFile(file);
    const result: FileCleanResult = { file, status: "nothing-found", before: scan.findings, remaining: [], actions: [], notes: [...scan.notes] };
    if (scan.error && scan.findings.length === 0) return { ...result, status: "error", error: scan.error };
    if (!opts.stripAll && scan.findings.length === 0) return result;
    if (!scan.writable) return { ...result, status: "skipped", remaining: scan.findings };

    const p = this.plan(scan.findings, !!opts.stripAll);
    result.actions = p.actions;
    if (p.actions.length === 0) return { ...result, status: "partial", remaining: scan.findings };
    if (opts.dryRun) return { ...result, status: "planned" };

    const backupPath = file + this.options.backupSuffix;
    let freshBackup = false;
    if (backupWanted) {
      try {
        if (await exists(backupPath)) {
          if (await sameContent(file, backupPath)) {
            // Typical after a restore that kept its backups: the backup already is this file.
            result.notes.push("Reused the existing backup (it is identical to this file).");
          } else if (!opts.force) {
            return { ...result, status: "skipped", remaining: scan.findings, error: `A different backup already exists (${backupPath}). Restore it, delete it, or pass --force to keep it and clean again.` };
          } else {
            result.notes.push("Existing backup kept (it holds the earlier, original file).");
          }
        } else {
          await createBackup(file, this.options.backupSuffix);
          freshBackup = true;
        }
      } catch (err) {
        return { ...result, status: "error", remaining: scan.findings, error: `Could not create backup: ${cleanError(err)}` };
      }
      result.backup = backupPath;
    }

    const hashBefore = this.options.verifyPixels ? await this.mediaHash(file) : undefined;
    const common = ["-overwrite_original", ...(this.options.preserveFileDate ? ["-P"] : [])];

    const rollback = async (reason: string): Promise<FileCleanResult> => {
      if (!backupWanted) return { ...result, status: "error", error: `${reason} No backup was made, so the file may be partly changed.` };
      try {
        await restoreBackup(file, this.options.backupSuffix, false);
        return { ...result, status: "error", error: `${reason} The original was restored from the backup.` };
      } catch (err) {
        return { ...result, status: "error", error: `${reason} Restoring the backup also failed: ${cleanError(err)}. Backup is at ${backupPath}.` };
      }
    };

    try {
      if (p.edits.length) {
        await this.et.editTags(file, p.edits, { writeArgs: common });
      }
      if (p.tags.length || p.groups.length || p.stripArgs.length) {
        const tagObj = Object.fromEntries(p.tags.map((t) => [t, null]));
        const res = await this.et.write(file, tagObj, {
          writeArgs: [...p.stripArgs, ...p.groups.map((g) => `-${g}=`), ...common],
        });
        for (const w of res.warnings ?? []) {
          // strip-all copies back the `keep` tags; files without them make ExifTool say so. Not a problem.
          if (p.stripArgs.length && /No writable tags set from/.test(w)) continue;
          if (p.stripArgs.length && /ICC_Profile deleted/.test(w) && this.options.keep.includes("ICC_Profile")) continue;
          result.notes.push(`ExifTool: ${w}`);
        }
      }
    } catch (err) {
      const msg = cleanError(err);
      const misnamed = /Not a valid (\S+) \(looks more like an? (\S+)\)/.exec(msg);
      if (misnamed) {
        // ExifTool refuses before touching the file, so there is nothing to undo.
        if (freshBackup) await rm(backupPath, { force: true });
        const realExt = scan.detectedExtension ?? misnamed[2]!.toLowerCase();
        return { ...result, status: "skipped", backup: undefined, remaining: scan.findings, error: misnamedNote(file, scan.fileType ?? misnamed[2], realExt) };
      }
      return rollback(`Write failed: ${msg}.`);
    }

    const after = await this.scanFile(file);
    if (after.error && !scan.error) {
      return rollback(`File unreadable after writing: ${after.error}.`);
    }
    if (hashBefore) {
      const hashAfter = await this.mediaHash(file);
      if (hashAfter !== hashBefore) return rollback("Image/media data changed during the write (hash mismatch).");
    }

    result.remaining = after.findings;
    result.status = after.findings.length === 0 ? "cleaned" : "partial";
    if (result.status === "partial") {
      for (const n of after.notes) if (!result.notes.includes(n)) result.notes.push(n);
    }
    return result;
  }

  async restoreFile(file: string, deleteBackup = false): Promise<RestoreResult> {
    const suffix = this.options.backupSuffix;
    const target = file.endsWith(suffix) ? file.slice(0, -suffix.length) : file;
    if (!(await exists(target + suffix))) return { file: target, status: "no-backup" };
    try {
      await restoreBackup(target, suffix, deleteBackup);
      return { file: target, status: "restored" };
    } catch (err) {
      return { file: target, status: "error", error: cleanError(err) };
    }
  }
}

function misnamedNote(file: string, fileType: string | undefined, realExt: string): string {
  const ext = extname(file);
  return `This file is really ${fileType ?? realExt.toUpperCase()} but its name ends in ${ext}. ExifTool won't change it until it is renamed to end in .${realExt}.`;
}

function cleanError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.replace(/\s+/g, " ").trim();
}

/** Run `fn` over items with at most `n` in flight; yields results in input order. */
export async function* mapOrdered<T, R>(items: AsyncIterable<T> | Iterable<T>, n: number, fn: (item: T) => Promise<R>): AsyncGenerator<R> {
  const queue: Promise<R>[] = [];
  for await (const item of items) {
    const p = fn(item);
    p.catch(() => {}); // rejection is surfaced when awaited below, in order
    queue.push(p);
    if (queue.length >= n) yield await queue.shift()!;
  }
  while (queue.length) yield await queue.shift()!;
}

/**
 * ExifTool needs the Perl module Archive::Zip to look inside ZIP-based documents (Word, Excel,
 * PowerPoint, OpenDocument, EPUB...). Without it, it only warns, and the file would wrongly look
 * clean, so treat it as unreadable.
 */
export function missingModuleError(raw: Record<string, unknown>): string | undefined {
  const warnings = [raw["ExifTool:Warning"], ...(Array.isArray(raw["warnings"]) ? raw["warnings"] : [])];
  if (!warnings.some((w) => typeof w === "string" && /Install Archive::Zip/i.test(w))) return undefined;
  return (
    "Couldn't look inside this file: ExifTool needs the Perl module Archive::Zip to read Word, Excel, " +
    "PowerPoint, OpenDocument and other ZIP-based files. Install it (macOS/Linux: `sudo cpan Archive::Zip`; " +
    "Debian/Ubuntu: `sudo apt install libarchive-zip-perl`), then check again."
  );
}
