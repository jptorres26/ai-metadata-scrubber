import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { ExifTool } from "exiftool-vendored";
import { Scrubber } from "../dist/index.js";
import { makePng, put, sha256, tempDir, TinyJpeg } from "./helpers.js";

const here = fileURLToPath(new URL(".", import.meta.url));
const fixtures = join(here, "..", "test", "fixtures");
const cli = join(here, "..", "dist", "cli.js");

let et: ExifTool;
let scrubber: Scrubber;
let dir: string;

/** A JPEG carrying camera data plus AI metadata from several categories. */
async function aiJpeg(name: string): Promise<string> {
  const f = await put(dir, name, TinyJpeg);
  await et.write(
    f,
    {
      Make: "Canon",
      Model: "EOS R5",
      Orientation: 6,
      Software: "Midjourney v6",
      UserComment: "castle, Steps: 30, Sampler: DPM++ 2M, CFG scale: 6, Seed: 42",
      "XMP-iptcExt:DigitalSourceType": "http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia",
      "XMP-dc:Subject": ["AI generated", "castle"],
    } as never,
    { writeArgs: ["-overwrite_original", "-n"] },
  );
  return f;
}

async function aiPng(name: string): Promise<string> {
  return put(
    dir,
    name,
    makePng({
      parameters: "a cat\nNegative prompt: blurry\nSteps: 20, Sampler: Euler a, CFG scale: 7, Seed: 1",
      prompt: '{"3":{"class_type":"KSampler"}}',
      workflow: '{"nodes":[]}',
      Author: "Jane Photographer",
    }),
  );
}

before(async () => {
  et = new ExifTool();
  scrubber = await Scrubber.create();
  dir = await tempDir();
});

after(async () => {
  await scrubber.end();
  await et.end();
  await rm(dir, { recursive: true, force: true });
});

test("scan finds every planted category and changes nothing", async () => {
  const jpg = await aiJpeg("scan.jpg");
  const png = await aiPng("scan.png");
  const before = [await sha256(jpg), await sha256(png)];
  const j = await scrubber.scanFile(jpg);
  const p = await scrubber.scanFile(png);
  assert.deepEqual(new Set(j.findings.map((f) => f.category)), new Set(["generator", "gen-params", "iptc-source", "ai-labels"]));
  assert.deepEqual(p.findings.map((f) => f.writeTag).sort(), ["PNG:Parameters", "PNG:Prompt", "PNG:Workflow"]);
  assert.deepEqual([await sha256(jpg), await sha256(png)], before);
});

test("dry run plans deletions but leaves the file and makes no backup", async () => {
  const jpg = await aiJpeg("dry.jpg");
  const h = await sha256(jpg);
  const r = await scrubber.cleanFile(jpg, { dryRun: true });
  assert.equal(r.status, "planned");
  assert.ok(r.actions.includes("-IFD0:Software="));
  assert.ok(r.actions.includes("-XMP-dc:Subject-=AI generated"));
  assert.equal(await sha256(jpg), h);
  assert.ok(!(await readdir(dir)).includes("dry.jpg.aiscrub.bak"));
});

test("clean removes AI metadata, keeps camera data and pixels, backs up, and restore is byte-identical", async () => {
  const jpg = await aiJpeg("clean.jpg");
  const original = await sha256(jpg);
  const hashBefore = await scrubber.mediaHash(jpg);
  const r = await scrubber.cleanFile(jpg);
  assert.equal(r.status, "cleaned", JSON.stringify(r));
  assert.equal(r.remaining.length, 0);
  assert.equal(r.backup, jpg + ".aiscrub.bak");
  assert.equal(await sha256(r.backup!), original);

  const t = (await et.readRaw(jpg, { readArgs: ["-G1", "-n"] })) as Record<string, unknown>;
  assert.equal(t["IFD0:Make"], "Canon");
  assert.equal(t["IFD0:Orientation"], 6);
  assert.equal(t["XMP-dc:Subject"], "castle");
  assert.equal(t["IFD0:Software"], undefined);
  assert.equal(t["ExifIFD:UserComment"], undefined);
  assert.equal(t["XMP-iptcExt:DigitalSourceType"], undefined);
  assert.equal(await scrubber.mediaHash(jpg), hashBefore);

  const again = await scrubber.cleanFile(jpg);
  assert.equal(again.status, "nothing-found");

  const res = await scrubber.restoreFile(jpg, true);
  assert.equal(res.status, "restored");
  assert.equal(await sha256(jpg), original);
  assert.ok(!(await readdir(dir)).includes("clean.jpg.aiscrub.bak"));
});

test("PNG prompt/workflow chunks are deletable and other text chunks stay", async () => {
  const png = await aiPng("clean.png");
  const r = await scrubber.cleanFile(png);
  assert.equal(r.status, "cleaned", JSON.stringify(r));
  const t = (await et.readRaw(png, { readArgs: ["-G1"] })) as Record<string, unknown>;
  assert.equal(t["PNG:Author"], "Jane Photographer");
  assert.equal(t["PNG:Prompt"], undefined);
  assert.equal(t["PNG:Workflow"], undefined);
  assert.equal(t["PNG:Parameters"], undefined);
});

test("C2PA manifest is detected and removed from a real Content Credentials JPEG", async () => {
  const f = join(dir, "c2pa.jpg");
  await copyFile(join(fixtures, "c2pa-CA.jpg"), f);
  const s = await scrubber.scanFile(f);
  assert.equal(s.findings.find((x) => x.category === "c2pa")?.writeTag, "JUMBF:all");
  const r = await scrubber.cleanFile(f);
  assert.equal(r.status, "cleaned", JSON.stringify(r));
  const t = (await et.readRaw(f, { readArgs: ["-a", "-G0"] })) as Record<string, unknown>;
  assert.ok(!Object.keys(t).some((k) => k.startsWith("JUMBF:")));
});

test("an existing backup blocks a second clean unless forced, and force keeps the older backup", async () => {
  const jpg = await aiJpeg("guard.jpg");
  const original = await sha256(jpg);
  await scrubber.cleanFile(jpg);
  await writeFile(jpg, TinyJpeg); // file replaced by something new
  await et.write(jpg, { Software: "DALL-E 3" } as never, { writeArgs: ["-overwrite_original"] });
  const blocked = await scrubber.cleanFile(jpg);
  assert.equal(blocked.status, "skipped");
  assert.match(blocked.error ?? "", /backup already exists/i);
  const forced = await scrubber.cleanFile(jpg, { force: true });
  assert.equal(forced.status, "cleaned");
  assert.equal(await sha256(jpg + ".aiscrub.bak"), original);
});

test("strip-all removes everything except Orientation and ICC profile", async () => {
  const jpg = await aiJpeg("strip.jpg");
  const r = await scrubber.cleanFile(jpg, { stripAll: true });
  assert.equal(r.status, "cleaned", JSON.stringify(r));
  const t = (await et.readRaw(jpg, { readArgs: ["-G1", "-n"] })) as Record<string, unknown>;
  assert.equal(t["IFD0:Orientation"], 6);
  assert.equal(t["IFD0:Make"], undefined);
  assert.equal(t["XMP-dc:Subject"], undefined);
});

test("categories and confidence filter what is acted on", async () => {
  const s = await Scrubber.create({ categories: ["c2pa", "iptc-source"] });
  const lo = await Scrubber.create({ minConfidence: "high" });
  try {
    const jpg = await aiJpeg("filter.jpg");
    assert.deepEqual((await s.scanFile(jpg)).findings.map((f) => f.category), ["iptc-source"]);
    assert.ok((await lo.scanFile(jpg)).findings.every((f) => f.confidence === "high"));
  } finally {
    await s.end();
    await lo.end();
  }
});

test("CLI: scan exits 1 with findings, --json parses, clean then scan exits 0", async () => {
  const sub = join(dir, "cli");
  await rm(sub, { recursive: true, force: true });
  await (await import("node:fs/promises")).mkdir(sub);
  await copyFile(await aiJpeg("cli-src.jpg"), join(sub, "a.jpg"));
  const run = (args: string[]) =>
    promisify(execFile)(process.execPath, [cli, ...args], { cwd: sub }).then(
      (r) => ({ code: 0, ...r }),
      (e: { code: number; stdout: string; stderr: string }) => e,
    );
  const s1 = await run(["scan", "--json", sub]);
  assert.equal(s1.code, 1);
  const parsed = JSON.parse(s1.stdout);
  assert.equal(parsed.results[0].findings.length > 0, true);
  const c = await run(["clean", "-r", sub]);
  assert.equal(c.code, 0, c.stdout + c.stderr);
  const s2 = await run(["scan", sub]);
  assert.equal(s2.code, 0, s2.stdout);
  const nb = await run(["clean", "--no-backup", sub]);
  assert.equal(nb.code, 2); // refuses without --yes when not interactive
});
