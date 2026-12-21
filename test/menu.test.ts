import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { copyFile, mkdir, readdir, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { parsePathInput, shellQuote } from "../dist/menu.js";
import { makePng, put, sha256, tempDir } from "./helpers.js";

const cli = join(fileURLToPath(new URL(".", import.meta.url)), "..", "dist", "cli.js");
let dir: string;

before(async () => {
  dir = await tempDir();
});
after(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** Run `aiscrub menu`, typing each answer followed by Enter. */
function menu(answers: string[]): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, "menu"], { env: { ...process.env, NO_COLOR: "1", HOME: dir, USERPROFILE: dir } });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, out }));
    child.stdin.end(answers.map((a) => a + "\n").join(""));
  });
}

test("drag-and-drop path input is cleaned up", () => {
  assert.equal(parsePathInput("/Users/me/My\\ Photos/a\\ b.png ", "darwin"), "/Users/me/My Photos/a b.png");
  assert.equal(parsePathInput("'/Users/me/My Photos'", "darwin"), "/Users/me/My Photos");
  assert.equal(parsePathInput('"C:\\Users\\me\\My Photos"', "win32"), "C:\\Users\\me\\My Photos");
  assert.equal(parsePathInput("& 'C:\\Users\\me\\x.png'", "win32"), "C:\\Users\\me\\x.png");
  assert.equal(parsePathInput("C:\\Users\\me\\x.png", "win32"), "C:\\Users\\me\\x.png"); // backslashes kept on Windows
  assert.equal(parsePathInput("~/Pictures", "linux"), join(homedir(), "Pictures"));
  assert.equal(parsePathInput("~", "linux"), homedir());
  // Only Windows reads "\\" as a folder separator.
  if (process.platform === "win32") assert.equal(parsePathInput("~\\My Photos\\x.png", "win32"), join(homedir(), "My Photos", "x.png"));
});

test("shown command lines are copy-pasteable", () => {
  assert.equal(shellQuote("-r"), "-r");
  assert.equal(shellQuote("/tmp/a.png"), "/tmp/a.png");
  assert.equal(shellQuote("/tmp/My Photos"), '"/tmp/My Photos"');
  assert.equal(shellQuote("*.jpg,*.png"), '"*.jpg,*.png"');
});

test("menu: scan a folder (bad path is re-asked), then quit", async () => {
  const folder = join(dir, "scan me");
  await mkdir(folder);
  await put(folder, "ai.png", makePng({ parameters: "Steps: 20, Sampler: Euler a, CFG scale: 7" }));
  // 1=scan, bad path, good path, done, subfolders=yes, all files, everything, report=yes, Enter, 7=quit
  const { code, out } = await menu(["1", "/no/such/place", folder, "", "", "", "", "", "", "7"]);
  assert.equal(code, 1, out); // exit code of the last command: AI metadata found
  assert.match(out, /Can't find "\/no\/such\/place"/);
  assert.match(out, /Running: aiscrub scan -r /);
  assert.match(out, /PNG:Parameters/);
  assert.match(out, /AI metadata found/);
  // The report went to its own folder in the (test) home folder, not next to the files.
  assert.match(out, /report saved:/);
  const reports = await readdir(join(dir, "aiscrub-reports"));
  assert.ok(reports.some((r) => /^aiscrub-report-.*\.html$/.test(r)), reports.join());
  assert.deepEqual(await readdir(folder), ["ai.png"]);
});

test("menu: preview then decline changes nothing", async () => {
  const folder = join(dir, "decline");
  await mkdir(folder);
  const f = await put(folder, "ai.png", makePng({ parameters: "Steps: 20, Sampler: Euler a, CFG scale: 7" }));
  const h = await sha256(f);
  // 2=remove, path, done, subfolders, all files, everything, backup=yes, preview=yes, report=yes, go ahead=default no, Enter, quit
  const { out } = await menu(["2", folder, "", "", "", "", "", "", "", "", "", "7"]);
  assert.match(out, /would remove/);
  assert.match(out, /No files were changed/);
  assert.equal(await sha256(f), h);
  assert.deepEqual(await readdir(folder), ["ai.png"]);
});

test("menu: preview, confirm, clean with backup, then undo from the menu", async () => {
  const folder = join(dir, "accept");
  await mkdir(folder);
  const f = await put(folder, "ai.png", makePng({ parameters: "Steps: 20, Sampler: Euler a, CFG scale: 7" }));
  const original = await sha256(f);
  const { code, out } = await menu([
    "2", folder, "", "", "", "", "", "", "", "y", "", // clean, report, confirm
    "4", folder, "", "", "y", "", // restore, delete backups
    "7",
  ]);
  assert.equal(code, 0, out);
  assert.match(out, /cleaned/);
  assert.match(out, /restored/);
  assert.equal(await sha256(f), original);
  assert.deepEqual(await readdir(folder), ["ai.png"]);
});

test("menu: choosing no backup needs a typed yes", async () => {
  const folder = join(dir, "nobackup");
  await mkdir(folder);
  const src = await put(dir, "src.png", makePng({ parameters: "Steps: 20, Sampler: Euler a, CFG scale: 7" }));
  await copyFile(src, join(folder, "ai.png"));
  // backup? n, then just Enter (keeps backups), preview? n, report? n
  const { out } = await menu(["2", folder, "", "", "", "", "n", "", "n", "n", "", "7"]);
  assert.match(out, /cannot be undone/);
  assert.doesNotMatch(out, /--no-backup/);
  assert.deepEqual((await readdir(folder)).sort(), ["ai.png", "ai.png.aiscrub.bak"]);
});
