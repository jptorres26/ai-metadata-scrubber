import { readFile, rm, stat, utimes } from "node:fs/promises";
import { writeAtomic } from "./formats/io.js";
import { extname } from "node:path";
import { DefaultExiftoolArgs, ExifTool, TagEditValueTagNames, type TagEdit } from "exiftool-vendored";
import { createBackup, exists, restoreBackup, sameContent } from "./backup.js";
import { c2paDeletable, formatNotes, isWritable, mismatchedExtension } from "./capabilities.js";
import { Defaults, validateOptions, type ScrubberOptions } from "./config.js";
import { writeTempExiftoolConfig, type TempConfig } from "./exiftoolConfig.js";
import { judgeOfficeStructure, OfficeExtensions, readOfficeStructure } from "./office.js";
import {
  archiveDepth, currentArchiveDepth, extractMember, ffmpegStrip, FfmpegExtensions, FfmpegOnlyExtensions, locateFfmpeg, handlerFor, HandlerGroups,
  Handlers, loadArchive, MaxArchiveDepth, members, MemberSep, tempDir, UnsupportedLayout,
} from "./formats/index.js";
import type { FfmpegInfo } from "./formats/ffmpeg.js";
import { purgePdf } from "./formats/pdf.js";
import { readC2paExtra } from "./formats/c2pa.js";
import { AiPngKeywords, BuiltinCategories, BuiltinRules } from "./rules/builtin.js";
import { ConfidenceRank, type Rule } from "./rules/types.js";
import { compileRule, matchTags, toTagValues, type CompiledRule, type Finding } from "./scan.js";
import { walk, type WalkOptions } from "./walk.js";

export interface FileScan {
  file: string;
  fileType?: string;
  /** Extension for the type ExifTool detected from the content, e.g. "jpg". */
  detectedExtension?: string;
  /** Whether this tool can remove metadata from the file (with ExifTool or a format cleaner). */
  writable: boolean;
  /** Whether ExifTool itself can write the format. */
  exifWritable: boolean;
  /** Id of the format cleaner that handles this file, when ExifTool cannot (or needs help). */
  cleaner?: string;
  findings: Finding[];
  notes: string[];
  /** Set when part of the file could not be read (e.g. a password-protected document), so "nothing found" is not the whole story. */
  incomplete?: string;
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
// -G4 numbers duplicate tags (Copy1, Copy2, ...); without it ExifTool's JSON keeps only one of them.
const ReadArgs = ["-a", "-G0:1:4", "-u"];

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
    /** The ffmpeg in use, if any (for formats without a built-in cleaner): config, the computer's own, or the bundled copy. */
    readonly ffmpeg?: FfmpegInfo,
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
    const ffmpeg = options.formatCleaners === false ? undefined : await locateFfmpeg(options.ffmpegPath);
    if (options.ffmpegPath && !ffmpeg) throw new Error(`ffmpegPath: ${options.ffmpegPath} is not an executable file`);
    return new Scrubber(options, et, config, ffmpeg);
  }

  /** Path of the ffmpeg in use, if any. */
  get ffmpegPath(): string | undefined {
    return this.ffmpeg?.path;
  }

  /** Says which ffmpeg did the work when it was the bundled copy (the computer's own is usually newer). */
  private ffmpegUsedNote(): string[] {
    return this.ffmpeg?.source === "bundled"
      ? ["ffmpeg is not installed on this computer, so the copy bundled with aiscrub did this (`aiscrub doctor` shows its version)."]
      : [];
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
      return { file, writable: await isWritable(file), exifWritable: false, findings: [], notes: [], error: cleanError(err) };
    }
    const str = (k: string) => (typeof raw[k] === "string" ? (raw[k] as string) : undefined);
    const fileType = str("File:FileType");
    const detectedExt = str("File:FileTypeExtension");
    const exifWritable = await isWritable(file, detectedExt);
    // Without Archive::Zip, ExifTool calls Office/OpenDocument files plain "ZIP": go by the file name then.
    const nameExt = extname(file).slice(1).toLowerCase();
    const ext = (detectedExt && detectedExt.toLowerCase() !== "zip" ? detectedExt : nameExt || detectedExt || "").toLowerCase();
    const handler = this.options.formatCleaners ? handlerFor(ext, { ffmpeg: !!this.ffmpegPath, archives: this.options.scanArchives }) : undefined;
    const notes: string[] = [];
    let incomplete: string | undefined;
    const blindError = missingModuleError(raw);
    let exifErr: unknown = raw["ExifTool:Error"] ?? blindError;
    if (handler?.readExtra) {
      try {
        const extra = await handler.readExtra(file, { ext, exiftoolBlind: !!blindError });
        // Skip what ExifTool already reported (same tag name and value), so it isn't listed twice.
        const seen = new Set(Object.entries(raw).map(([k, v]) => `${k.split(":").at(-1)!.toLowerCase()}=${String(v).trim()}`));
        for (const [k, v] of Object.entries(extra)) if (!seen.has(`${k.split(":").at(-1)!.toLowerCase()}=${String(v).trim()}`)) raw[k] = v;
        // We read the document ourselves, so a missing Archive::Zip no longer hides anything.
        if (blindError && exifErr === blindError) exifErr = undefined;
      } catch (err) {
        incomplete = `could not read the ${handler.label} structure: ${cleanError(err)}`;
      }
    }
    if (this.options.c2paDetails) {
      const c2pa = await readC2paExtra(file, ext).catch(() => ({}));
      Object.assign(raw, c2pa);
    }
    const writable = exifWritable || !!handler?.clean;
    const findings = mergeC2paFindings(matchTags(toTagValues(raw), this.compiled), raw);
    notes.push(...formatNotes(fileType, writable, { cleaner: handler?.label, purgePdf: this.options.purgePdf }));
    if (!writable && this.options.formatCleaners && FfmpegOnlyExtensions.has(ext)) {
      notes.push(
        "No working ffmpeg was found (the bundled copy is missing or failed its check), so this format can't be cleaned. " +
          "Run `aiscrub doctor` to see why, or install ffmpeg (macOS: `brew install ffmpeg`, Windows: `winget install ffmpeg`).",
      );
    }
    const officeRule = this.activeRules.find((r) => r.detector === "office-structure");
    if (officeRule && OfficeExtensions.has(ext)) {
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
    if (handler?.id === "archive") {
      const inner = await this.scanArchiveMembers(file);
      findings.push(...inner.findings);
      notes.push(...inner.notes);
      incomplete ??= inner.incomplete;
    }
    const realExt = mismatchedExtension(file, detectedExt);
    if (realExt && !(handler && detectedExt?.toLowerCase() === "zip")) notes.push(misnamedNote(file, fileType, realExt));
    const pdfPurge = (fileType ?? "").toUpperCase() === "PDF" && this.options.purgePdf;
    if (findings.some((f) => f.category === "c2pa") && !c2paDeletable(fileType) && !handler?.clean && !pdfPurge) {
      notes.push(`ExifTool can detect C2PA in ${fileType ?? "this format"} but cannot delete it.`);
    }
    return {
      file,
      fileType,
      detectedExtension: detectedExt?.toLowerCase(),
      writable,
      exifWritable,
      ...(handler ? { cleaner: handler.id } : {}),
      findings,
      notes,
      ...(incomplete ? { incomplete } : {}),
      ...(typeof exifErr === "string" ? { error: exifErr } : {}),
    };
  }

  /** Scan every file inside a .zip archive; findings carry the member's name. */
  private async scanArchiveMembers(file: string): Promise<{ findings: Finding[]; notes: string[]; incomplete?: string }> {
    const findings: Finding[] = [];
    const notes: string[] = [];
    if (currentArchiveDepth() >= MaxArchiveDepth) return { findings, notes: ["Archive nested too deeply: its contents were not checked."], incomplete: "archive nested too deeply to check" };
    let zip;
    try {
      zip = await loadArchive(file);
    } catch (err) {
      return { findings, notes: [`Could not look inside this archive: ${cleanError(err)}`], incomplete: `could not look inside this archive: ${cleanError(err)}` };
    }
    const { list, skipped } = members(zip);
    if (skipped.length) notes.push(`Not checked inside the archive: ${skipped.slice(0, 5).join(", ")}${skipped.length > 5 ? ` and ${skipped.length - 5} more` : ""}.`);
    const dir = await tempDir();
    try {
      for (const m of list) {
        const path = await extractMember(dir, m);
        const inner = await archiveDepth.run(currentArchiveDepth() + 1, () => this.scanFile(path));
        await rm(path, { force: true });
        if (inner.error && !inner.findings.length) {
          if (!/Unknown file type|File format error|File is empty/i.test(inner.error)) notes.push(`${m.entry.name}: ${inner.error}`);
          continue;
        }
        for (const f of inner.findings) {
          findings.push({
            ...f,
            key: `ZIP:${m.entry.name}${MemberSep}${f.key}`,
            writeTag: `${m.entry.name}${MemberSep}${f.writeTag}`,
            preview: `${m.entry.name}: ${f.preview}`,
            member: m.entry.name,
          });
        }
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
    return { findings, notes };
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
    if (scan.incomplete && scan.findings.length === 0 && scan.cleaner !== "archive") {
      return { ...result, status: "skipped", error: `Not fully checked, so not changed: ${scan.incomplete}.` };
    }
    if (scan.error && scan.findings.length === 0) return { ...result, status: "error", error: scan.error };
    if (!opts.stripAll && scan.findings.length === 0) return result;
    if (!scan.writable) return { ...result, status: "skipped", remaining: scan.findings };

    // Who removes what: ExifTool writes the formats it can; a format cleaner handles the rest,
    // plus the tags that only its own reader reported.
    const handler = scan.cleaner ? this.cleanerById(scan.cleaner) : undefined;
    const ownedByHandler = (f: Finding) => HandlerGroups.has(f.key.split(":")[0]!);
    const exifFindings = scan.exifWritable ? scan.findings.filter((f) => !(handler && ownedByHandler(f))) : [];
    const handlerFindings = handler?.clean ? (scan.exifWritable ? scan.findings.filter(ownedByHandler) : scan.findings) : [];
    const useExif = scan.exifWritable && (exifFindings.some((f) => f.removal !== "none") || !!opts.stripAll);
    const useHandler = !!handler?.clean && (handlerFindings.some((f) => f.removal !== "none") || (!!opts.stripAll && !scan.exifWritable));
    const isPdf = (scan.fileType ?? "").toUpperCase() === "PDF";

    const p = useExif ? this.plan(exifFindings, !!opts.stripAll) : this.plan([], false);
    result.actions = [...p.actions];
    if (useHandler) {
      const label = handler!.label;
      if (opts.stripAll) result.actions.push(`remove all ${label} metadata (built-in cleaner)`);
      else for (const f of handlerFindings) if (f.removal !== "none") result.actions.push(`remove ${f.writeTag} (built-in ${label} cleaner)`);
    }
    if (useExif && isPdf && this.options.purgePdf) result.actions.push("rewrite the PDF so the removed metadata is not left inside it");
    if (result.actions.length === 0) return { ...result, status: "partial", remaining: scan.findings };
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
    const timesBefore = this.options.preserveFileDate ? await stat(file).catch(() => undefined) : undefined;

    const statBefore = await stat(file).catch(() => undefined);
    const rollback = async (reason: string): Promise<FileCleanResult> => {
      if (!backupWanted) {
        const now = await stat(file).catch(() => undefined);
        const untouched = statBefore && now && now.ino === statBefore.ino && now.size === statBefore.size && now.mtimeMs === statBefore.mtimeMs && now.ctimeMs === statBefore.ctimeMs;
        return { ...result, status: "error", error: `${reason} ${untouched ? "The file was not changed." : "No backup was made, so the file may be partly changed."}` };
      }
      try {
        await restoreBackup(file, this.options.backupSuffix, false);
        return { ...result, status: "error", error: `${reason} The original was restored from the backup.` };
      } catch (err) {
        return { ...result, status: "error", error: `${reason} Restoring the backup also failed: ${cleanError(err)}. Backup is at ${backupPath}.` };
      }
    };

    if (useExif) {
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
        // ExifTool can't write fragmented MP4 (as made for streaming). ffmpeg can copy the streams without metadata.
        const fext = extname(file).slice(1).toLowerCase();
        if (/movie fragments/i.test(msg) && this.ffmpegPath && ["mp4", "m4v", "m4a", "mov"].includes(fext)) {
          try {
            const r = await ffmpegStrip(file, this.ffmpegPath);
            result.actions = r.actions;
            result.notes.push(
              "ExifTool can't edit MP4 files made of fragments (as used for streaming), so ffmpeg rewrote it as a regular MP4. " +
                "The audio and video are copied unchanged; it plays the same, but a streaming server that needs fragments may need it packaged again.",
              ...r.notes,
              ...this.ffmpegUsedNote(),
            );
          } catch (e) {
            return rollback(`Write failed: ${msg}; ffmpeg also failed: ${cleanError(e)}.`);
          }
        } else return rollback(`Write failed: ${msg}.`);
      }
      if (isPdf && this.options.purgePdf) {
        // The rewrite must not bring anything back: compare what is found before and after it.
        const prePurge = await readFile(file);
        const seen = new Set((await this.scanFile(file)).findings.map((f) => `${f.key}=${f.preview}`));
        try {
          const r = await purgePdf(file, { removeC2pa: exifFindings.some((f) => f.category === "c2pa") || !!opts.stripAll });
          const back = r.purged ? (await this.scanFile(file)).findings.filter((f) => f.category !== "c2pa" && !seen.has(`${f.key}=${f.preview}`)) : [];
          if (back.length) {
            await writeAtomic(file, prePurge);
            result.notes.push("The PDF was not rewritten: rewriting it would have brought back old metadata. The removed metadata is hidden but may still be recoverable inside the file.");
          } else {
            result.notes.push(...r.notes);
            if (r.purged) {
              // Say so if a removed value can still be found in the file's bytes.
              const bytes = (await readFile(file)).toString("latin1");
              const still = exifFindings.flatMap((f) => f.values ?? []).filter((v) => v.length >= 6 && bytes.includes(Buffer.from(v, "utf8").toString("latin1")));
              if (still.length) result.notes.push(`Note: "${still[0]!.slice(0, 60)}" still appears in the file's bytes (for example in the page text), so check before sharing.`);
            }
          }
        } catch (err) {
          // ExifTool's edit stands; only the extra rewrite failed (the file was not touched by it).
          await writeAtomic(file, prePurge);
          result.notes.push(`The PDF could not be rewritten (${cleanError(err)}), so the removed metadata is hidden but may still be recoverable inside the file.`);
        }
      }
    }

    if (useHandler) {
      try {
        const ext = (scan.detectedExtension && scan.detectedExtension !== "zip" ? scan.detectedExtension : extname(file).slice(1)).toLowerCase();
        const req = { ext, findings: handlerFindings, stripAll: !!opts.stripAll, scrubber: this, cleanOptions: opts, ffmpegPath: this.ffmpegPath };
        let r;
        try {
          r = await handler!.clean!(file, req);
        } catch (err) {
          // A layout the built-in cleaner doesn't handle (e.g. Ogg with several streams): ffmpeg can.
          if (!(err instanceof UnsupportedLayout && this.ffmpegPath && FfmpegExtensions.has(ext))) throw err;
          r = await ffmpegStrip(file, this.ffmpegPath);
          r.notes.unshift(`The built-in cleaner can't handle this file (${err.message}), so ffmpeg was used.`);
          r.notes.push(...this.ffmpegUsedNote());
        }
        if (handler!.id === "ffmpeg") r.notes.push(...this.ffmpegUsedNote());
        result.notes.push(...r.notes);
        if (r.actions.length) result.actions = [...p.actions, ...r.actions];
      } catch (err) {
        return rollback(`The built-in ${handler!.label} cleaner failed: ${cleanError(err)}.`);
      }
    }
    if (timesBefore && (useHandler || isPdf)) await utimes(file, timesBefore.atime, timesBefore.mtime).catch(() => {});

    const after = await this.scanFile(file);
    if (after.error && !scan.error) {
      return rollback(`File unreadable after writing: ${after.error}.`);
    }
    if (hashBefore) {
      const hashAfter = await this.mediaHash(file);
      if (hashAfter !== hashBefore) return rollback("Image/media data changed during the write (hash mismatch).");
    }

    result.remaining = after.findings;
    // A hint about how the file was built (removal "none") cannot be written away: it does not make a clean partial.
    const leftRemovable = after.findings.filter((f) => f.removal !== "none");
    result.status = leftRemovable.length === 0 ? "cleaned" : "partial";
    if (leftRemovable.length === 0 && after.findings.length > 0) {
      result.notes.push(
        `Still flagged, but not removable metadata: ${[...new Set(after.findings.map((f) => f.ruleId))].join(", ")} ` +
          "(an inference from how the file was built, not a stored tag).",
      );
    }
    if (result.status === "partial") {
      if (leftRemovable.some((f) => /^XMP:XMP-crs(?:d)?$/.test(f.key.split(":").slice(0, 2).join(":")))) {
        result.notes.push(
          "What is left is part of Lightroom / Camera Raw's edit settings (for example a Generative Expand or Remove step). " +
            "It can't be deleted on its own, and removing it would undo that edit. Export a new copy from Lightroom, or use --strip-all, which removes all edit settings.",
        );
      }
      for (const n of after.notes) if (!result.notes.includes(n)) result.notes.push(n);
    }
    return result;
  }

  private cleanerById(id: string) {
    return Handlers.find((h) => h.id === id);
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
  return msg.replace(/\s+/g, " ").trim().replace(/\.+$/, "");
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
  const warnings = [
    ...Object.entries(raw).filter(([k]) => /^ExifTool:(?:Copy\d+:)?Warning$/.test(k)).map(([, v]) => v),
    ...(Array.isArray(raw["warnings"]) ? raw["warnings"] : []),
  ];
  if (!warnings.some((w) => typeof w === "string" && /Install Archive::Zip/i.test(w))) return undefined;
  return (
    "Couldn't look inside this file: ExifTool needs the Perl module Archive::Zip to read Word, Excel, " +
    "PowerPoint, OpenDocument and other ZIP-based files. Install it (macOS/Linux: `sudo cpan Archive::Zip`; " +
    "Debian/Ubuntu: `sudo apt install libarchive-zip-perl`), then check again."
  );
}

/**
 * ExifTool reports a C2PA manifest as many JUMBF tags; the CAI library reports what it says.
 * Show one finding with the library's summary as its preview.
 */
function mergeC2paFindings(findings: Finding[], raw: Record<string, unknown>): Finding[] {
  const details = findings.find((f) => f.ruleId === "c2pa-details");
  if (!details) return findings;
  const summary = typeof raw["C2PA:Manifest:Summary"] === "string" ? (raw["C2PA:Manifest:Summary"] as string) : undefined;
  const fromPackage = typeof raw["C2PA:Package:Manifest"] === "string" ? (raw["C2PA:Package:Manifest"] as string) : undefined;
  details.preview = summary ?? fromPackage ?? details.preview;
  const jumbf = findings.find((f) => f.ruleId === "c2pa-jumbf");
  if (!jumbf) return findings;
  jumbf.preview = `${jumbf.preview}: ${details.preview}`;
  return findings.filter((f) => f !== details);
}
