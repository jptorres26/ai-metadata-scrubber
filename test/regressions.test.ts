// One test per bug found in the December 2026 bug hunt (A-I).
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, copyFile, mkdir, readdir, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { ExifTool } from "exiftool-vendored";
import { BuiltinRules, compileRule, matchTags, Scrubber, toTagValues } from "../dist/index.js";
import { makePng, put, sha256, tempDir, TinyJpeg } from "./helpers.js";

const cli = join(fileURLToPath(new URL(".", import.meta.url)), "..", "dist", "cli.js");
const run = (args: string[], cwd?: string) =>
  promisify(execFile)(process.execPath, [cli, ...args], { cwd, env: { ...process.env, NO_COLOR: "1" } }).then(
    (r) => ({ code: 0, stdout: r.stdout, stderr: r.stderr }),
    (e: { code: number; stdout: string; stderr: string }) => e,
  );

let et: ExifTool;
let s: Scrubber;
let dir: string;
const aiPng = () => makePng({ parameters: "cat\nSteps: 20, Sampler: Euler a, CFG scale: 7" });

before(async () => {
  et = new ExifTool();
  s = await Scrubber.create();
  dir = await tempDir();
});
after(async () => {
  await s.end();
  await et.end();
  await rm(dir, { recursive: true, force: true });
});

test("A: clean, backup and restore all keep the file's modification date", async () => {
  const f = await put(dir, "a.png", aiPng());
  const when = new Date("2020-01-02T03:04:05Z");
  await utimes(f, when, when);
  await s.cleanFile(f);
  assert.equal((await stat(f)).mtime.toISOString(), when.toISOString(), "cleaned file");
  assert.equal((await stat(f + ".aiscrub.bak")).mtime.toISOString(), when.toISOString(), "backup");
  await s.restoreFile(f);
  assert.equal((await stat(f)).mtime.toISOString(), when.toISOString(), "restored file");
});

test("B: cleaning again after a restore that kept its backup is not blocked", async () => {
  const f = await put(dir, "b.png", aiPng());
  await s.cleanFile(f);
  await s.restoreFile(f, false); // backup kept, now identical to the file
  const r = await s.cleanFile(f);
  assert.equal(r.status, "cleaned", JSON.stringify(r));
  assert.ok(r.notes.some((n) => /Reused the existing backup/.test(n)));
});

test("C: restore works when the original was deleted, by file or by folder", async () => {
  const sub = join(dir, "c");
  await mkdir(sub);
  const f = await put(sub, "c.png", aiPng());
  const original = await sha256(f);
  await s.cleanFile(f);
  await rm(f);
  const byFile = await run(["restore", f]);
  assert.equal(byFile.code, 0, byFile.stdout + byFile.stderr);
  assert.equal(await sha256(f), original);
  await s.cleanFile(f);
  await rm(f);
  const byFolder = await run(["restore", sub]);
  assert.match(byFolder.stdout, /restored/);
  assert.equal(await sha256(f), original);
});

test("D/E: unknown categories and rule ids are errors, not silent no-ops", async () => {
  await assert.rejects(Scrubber.create({ categories: ["c2p"] }), /Unknown category "c2p"/);
  await assert.rejects(Scrubber.create({ disableRules: ["nope"] }), /Unknown rule "nope"/);
  const r = await run(["scan", "-c", "c2p", dir]);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /Unknown category/);
});

test("F: a file with no extension is cleaned according to its real type", async () => {
  const f = await put(dir, "noext", TinyJpeg);
  await et.write(f, { Software: "Midjourney v6" } as never, { writeArgs: ["-overwrite_original"] });
  const r = await s.cleanFile(f);
  assert.equal(r.status, "cleaned", JSON.stringify(r));
});

test("G: a JPEG named .png gets a plain explanation and leaves no stray backup", async () => {
  const jpg = await put(dir, "really-a-jpeg.jpg", TinyJpeg);
  await et.write(jpg, { Software: "Midjourney v6" } as never, { writeArgs: ["-overwrite_original"] });
  const f = join(dir, "really-a-jpeg.png");
  await rename(jpg, f); // ExifTool won't write a misnamed file, so name it wrong afterwards
  const h = await sha256(f);
  const scan = await s.scanFile(f);
  assert.ok(scan.notes.some((n) => /really JPEG .* ends in \.png/.test(n)), JSON.stringify(scan.notes));
  const r = await s.cleanFile(f);
  assert.equal(r.status, "skipped");
  assert.match(r.error ?? "", /renamed to end in \.jpg/);
  assert.equal(await sha256(f), h);
  assert.ok(!(await readdir(dir)).includes("really-a-jpeg.png.aiscrub.bak"));
});

test("H: ordinary captions are not flagged; real AI metadata still is", () => {
  const rules = BuiltinRules.map(compileRule);
  const flagged = (k: string, v: unknown) => matchTags(toTagValues({ [k]: v }), rules).length > 0;
  for (const [k, v] of [
    ["XMP:XMP-dc:Title", "Firefly at dusk"],
    ["XMP:XMP-dc:Description", "Imagen de la playa al atardecer"],
    ["EXIF:IFD0:ImageDescription", "Sora and Kenji at the festival"],
    ["XMP:XMP-dc:Creator", "Luna Suno"],
    ["EXIF:ExifIFD:UserComment", "Recipe. Steps: 3. Bake at 180C"],
    ["EXIF:IFD0:Artist", "Grok Photography"],
  ] as const) {
    assert.equal(flagged(k, v), false, `${k} = ${v}`);
  }
  for (const [k, v] of [
    ["EXIF:IFD0:Software", "Midjourney v6"],
    ["QuickTime:ItemList:Encoder", "Sora"],
    ["XMP:XMP-dc:Description", "Generated with DALL-E 3"],
    ["EXIF:ExifIFD:UserComment", "castle, Steps: 30, Sampler: DPM++ 2M, CFG scale: 6"],
    ["PNG:Description", "a fox --ar 16:9 --v 6.1 Job ID: 0a1b2c3d-1234-4abc-9def-0123456789ab"],
  ] as const) {
    assert.equal(flagged(k, v), true, `${k} = ${v}`);
  }
  // NovelAI keeps the plain prompt in Description: flagged only when the file names NovelAI.
  assert.equal(matchTags(toTagValues({ "PNG:Description": "1girl, forest", "PNG:Software": "NovelAI" }), rules).length, 2);
  assert.equal(matchTags(toTagValues({ "PNG:Description": "1girl, forest", "PNG:Software": "GIMP" }), rules).length, 0);
});

test("H: a custom rule with the g flag still matches every tag", () => {
  const cr = compileRule({ id: "g", category: "x", description: "", confidence: "low", match: { tag: "^Software$", value: "foo", flags: "gi" }, removal: "tag" });
  const tags = toTagValues({ "EXIF:IFD0:Software": "foo", "PNG:Software": "foo" });
  assert.equal(matchTags(tags, [cr]).length, 2);
});

test("I: an unreadable folder is reported, the rest is still scanned, and the run is not called clean", { skip: process.platform === "win32" ? "chmod can't lock a folder on Windows" : process.getuid?.() === 0 && "root can read any folder" }, async () => {
  const root = join(dir, "i");
  await mkdir(join(root, "locked"), { recursive: true });
  await mkdir(join(root, "ok"));
  await writeFile(join(root, "ok", "a.png"), aiPng());
  await chmod(join(root, "locked"), 0o000);
  try {
    const r = await run(["scan", "-r", root]);
    assert.equal(r.code, 2);
    assert.match(r.stdout, /ok\/a\.png/);
    assert.match(r.stderr, /permission denied/);
  } finally {
    await chmod(join(root, "locked"), 0o755);
  }
});

test("I: walk reports an unreadable folder through onSkip instead of throwing", async () => {
  // Root ignores permissions, so simulate with a path that disappears between lstat and readdir.
  const { walk } = await import("../dist/walk.js");
  const skipped: string[] = [];
  const out: string[] = [];
  const gone = join(dir, "vanishing");
  await mkdir(gone);
  const gen = walk([gone, join(dir, "b.png")], { recursive: true, onSkip: (p, why) => skipped.push(`${p}: ${why}`) });
  await rm(gone, { recursive: true });
  for await (const f of gen) out.push(f);
  assert.deepEqual(out, [join(dir, "b.png")]);
  assert.equal(skipped.length, 1);
});

test("restore copies the files in a folder by their backups too", async () => {
  const sub = join(dir, "restore-folder");
  await mkdir(sub);
  const f = await put(sub, "x.png", aiPng());
  await copyFile(f, join(sub, "y.png"));
  await s.cleanFile(f);
  const r = await run(["restore", sub]);
  assert.match(r.stdout, /restored .*x\.png/);
  // Looking through subfolders is the default; untouched files are then not listed one by one.
  assert.doesNotMatch(r.stdout, /y\.png/);
  await s.cleanFile(f);
  const flat = await run(["restore", "--no-recursive", sub]);
  assert.match(flat.stdout, /restored .*x\.png/);
  assert.match(flat.stdout, /no backup .*y\.png/);
});

test("restore says so when there is nothing to undo, and names files given without a backup", async () => {
  const sub = join(dir, "restore-nothing");
  await mkdir(sub);
  const f = await put(sub, "never-cleaned.png", aiPng());
  const byFile = await run(["restore", f]);
  assert.match(byFile.stdout, /no backup .*never-cleaned\.png/);
  assert.match(byFile.stdout, /Nothing restored: no backups found/);
  const byFolder = await run(["restore", sub]);
  assert.match(byFolder.stdout, /Nothing restored: no backups found/);
  const g = await put(sub, "cleaned.png", aiPng());
  await s.cleanFile(g);
  const mixed = await run(["restore", sub]);
  assert.match(mixed.stdout, /1 restored, 1 had no backup/);
});

test("scan looks inside subfolders by default; --no-recursive stays at the top", async () => {
  const top = join(dir, "depth");
  await mkdir(join(top, "inner"), { recursive: true });
  await put(join(top, "inner"), "deep.png", aiPng());
  const deep = await run(["scan", top]);
  assert.equal(deep.code, 1, deep.stdout);
  assert.match(deep.stdout, /deep\.png/);
  const flat = await run(["scan", "--no-recursive", top]);
  assert.equal(flat.code, 0, flat.stdout);
  assert.doesNotMatch(flat.stdout, /deep\.png/);
});

test("J: a ZIP-based document ExifTool can't open (no Archive::Zip) is unreadable, not clean", async () => {
  const { missingModuleError } = await import("../dist/scrubber.js");
  const warn = "Install Archive::Zip to decode compressed ZIP information";
  assert.match(missingModuleError({ "ExifTool:Warning": warn }) ?? "", /Archive::Zip/);
  assert.match(missingModuleError({ warnings: [warn] }) ?? "", /Couldn't look inside/);
  assert.equal(missingModuleError({ "ExifTool:Warning": "Some other warning", warnings: [] }), undefined);
  assert.equal(missingModuleError({}), undefined);
});

test("J: scan exits 2 (not 0, 'clean') when a file can't be read", async () => {
  const dir = await tempDir();
  await put(dir, "ok.jpg", TinyJpeg);
  await writeFile(join(dir, "empty.jpg"), ""); // ExifTool: "File is empty"
  const r = await run(["scan", dir]);
  assert.equal(r.code, 2, r.stdout);
  assert.match(r.stdout, /1 unreadable/);
});
