import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { promisify } from "node:util";
import { compareVersions, ffmpegInstallHint, FfmpegPins, runDoctor } from "../dist/index.js";
import { tempDir } from "./helpers.js";

const run = promisify(execFile);
const cli = join(import.meta.dirname, "..", "dist", "cli.js");
const pinned = !!FfmpegPins[`${process.platform}-${process.arch}`];
const unix = process.platform !== "win32";

let dir: string;
before(async () => {
  dir = await tempDir();
});
after(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** Runs `aiscrub doctor --json` with the given environment changes; returns the parsed report and exit code. */
async function doctor(env: Record<string, string>) {
  try {
    const { stdout } = await run(process.execPath, [cli, "doctor", "--json"], { env: { ...process.env, ...env }, cwd: dir });
    return { code: 0, report: JSON.parse(stdout) };
  } catch (err) {
    const e = err as { code: number; stdout: string };
    return { code: e.code, report: JSON.parse(e.stdout) };
  }
}
const ffmpegRow = (report: { checks: { name: string }[] }) => report.checks.find((c) => c.name === "ffmpeg") as Record<string, string>;

test("doctor: every piece is checked and works here", async () => {
  const r = await runDoctor();
  assert.deepEqual(r.checks.map((c) => c.name), ["Node.js", "ExifTool", "Perl", "ffmpeg", "C2PA reader"]);
  for (const c of r.checks) assert.notEqual(c.status, "error", `${c.name}: ${c.detail}`);
  assert.equal(r.ok, true);
  const c2pa = r.checks.find((c) => c.name === "C2PA reader")!;
  assert.equal(c2pa.status, pinned ? "ok" : "warn", c2pa.detail);
});

test("doctor: version comparison reads the leading numbers", () => {
  assert.ok(compareVersions("7.0.2", "6.1.1-3ubuntu5") > 0);
  assert.ok(compareVersions("6.0", "6.1.1-tessus") < 0);
  assert.equal(compareVersions("8.0", "8.0.0"), 0);
});

test("ffmpeg: one installed on the computer is used before the bundled copy", { skip: !unix && "uses a shell script as a fake ffmpeg" }, async () => {
  const bin = join(dir, "sysbin");
  await mkdir(bin, { recursive: true });
  await writeFile(join(bin, "ffmpeg"), '#!/bin/sh\necho "ffmpeg version 99.1-test Copyright"\n');
  await chmod(join(bin, "ffmpeg"), 0o755);
  const { report } = await doctor({ PATH: bin });
  const row = ffmpegRow(report);
  assert.equal(row["source"], "system");
  assert.equal(row["version"], "99.1-test");
  assert.equal(row["path"], join(bin, "ffmpeg"));
});

test("ffmpeg: with none installed, the bundled copy is used after its hash check", { skip: (!unix || !pinned) && "needs a pinned platform" }, async () => {
  const { code, report } = await doctor({ PATH: join(dir, "empty") });
  const row = ffmpegRow(report);
  assert.equal(row["source"], "bundled", row["detail"]);
  assert.equal(row["status"], "warn");
  assert.ok(row["detail"]!.includes(ffmpegInstallHint()), `the advice names this system's install command: ${row["detail"]}`);
  assert.equal(code, 0);
});

test("ffmpeg install advice names each system's own installer", () => {
  assert.equal(ffmpegInstallHint("darwin"), "`brew install ffmpeg`");
  assert.equal(ffmpegInstallHint("win32"), "`winget install ffmpeg`");
  assert.match(ffmpegInstallHint("linux"), /sudo apt install ffmpeg/);
  assert.doesNotMatch(ffmpegInstallHint("linux"), /brew|winget/);
});

test("ffmpeg: a bundled binary that doesn't match its pin is refused", { skip: (!unix || !pinned) && "needs a pinned platform" }, async () => {
  const fake = join(dir, "fake-ffmpeg");
  await writeFile(fake, '#!/bin/sh\necho "ffmpeg version 1.0"\n');
  await chmod(fake, 0o755);
  // ffmpeg-static reports the path in FFMPEG_BIN instead of its own download.
  const { code, report } = await doctor({ PATH: join(dir, "empty"), FFMPEG_BIN: fake });
  const row = ffmpegRow(report);
  assert.equal(row["status"], "error");
  assert.match(row["detail"]!, /does NOT match its pinned SHA-256/);
  assert.equal(code, 2);
});
