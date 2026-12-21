import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile, rm, stat, writeFile, chmod } from "node:fs/promises";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { tempDir } from "./helpers.js";

// The double-click launchers live in one folder per system and share scripts/launch.{sh,cmd}.
// These tests run them with stand-in `node` and `npm` commands that only record how they were
// called, so nothing is installed or built: they check that each launcher finds the project
// folder from its own folder and starts the right mode.

const root = join(import.meta.dirname, "..");
const win = process.platform === "win32";
let dir: string;
let log: string;

before(async () => {
  dir = await tempDir();
  log = join(dir, "calls.log");
  if (win) {
    await writeFile(join(dir, "node.cmd"), '@echo node %CD% %*>> "%AISCRUB_STUB_LOG%"\r\n');
    await writeFile(join(dir, "npm.cmd"), '@echo npm %CD% %*>> "%AISCRUB_STUB_LOG%"\r\n');
  } else {
    for (const name of ["node", "npm"]) {
      await writeFile(join(dir, name), `#!/bin/sh\necho "${name} $PWD $*" >> "$AISCRUB_STUB_LOG"\n`);
      await chmod(join(dir, name), 0o755);
    }
  }
});
after(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** Runs a launcher with the stand-ins first on PATH; returns the exit code and the recorded calls. */
async function launch(file: string, ...args: string[]) {
  await rm(log, { force: true });
  const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
  const env = { ...process.env, [pathKey]: `${dir}${win ? ";" : ":"}${process.env[pathKey] ?? ""}`, AISCRUB_STUB_LOG: log };
  const [cmd, argv] = win ? ["cmd.exe", ["/d", "/c", file, ...args]] : ["sh", [file, ...args]];
  const r = spawnSync(cmd, argv, { cwd: dir, env, input: win ? "\r\n" : "\n", encoding: "utf8", timeout: 60_000 });
  const calls = (await readFile(log, "utf8").catch(() => "")).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return { code: r.status, out: `${r.stdout}${r.stderr}`, calls };
}

function checkCalls(calls: string[], mode: string, out: string) {
  const fold = (s: string) => (win ? s.toLowerCase() : s);
  const where = `${out}\n${calls.join("\n")}`;
  // Every call runs in the project folder; drop that part to compare the rest.
  const rest = calls.map((c) => {
    const [tool, ...words] = c.split(" ");
    const tail = words.join(" ");
    assert.ok(fold(tail).startsWith(fold(root) + " "), `${tool} ran outside the project folder: ${c}\n${where}`);
    return `${tool} ${tail.slice(root.length + 1)}`;
  });
  // The app is started last, in the requested mode.
  assert.equal(rest.at(-1), `node ${win ? "dist\\cli.js" : "dist/cli.js"} ${mode}`, where);
  assert.ok(rest.includes("npm run --silent build"), `it rebuilds before starting\n${where}`);
  // Packages are only ever installed with npm ci, which never rewrites package-lock.json.
  for (const c of rest.filter((c) => c.startsWith("npm "))) assert.match(c, /^npm (ci|run --silent build)$/, where);
}

const shells = [
  ["macOS/aiscrub-ui.command", "ui"],
  ["macOS/aiscrub-menu.command", "menu"],
  ["Linux/aiscrub-ui.sh", "ui"],
  ["Linux/aiscrub-menu.sh", "menu"],
] as const;

for (const [file, mode] of shells) {
  test(`${file} starts aiscrub ${mode} from the project folder`, { skip: win && "shell launcher" }, async () => {
    const st = await stat(join(root, file));
    assert.ok(st.mode & 0o100, `${file} must be executable, so it can be double-clicked`);
    const r = await launch(join(root, file));
    assert.equal(r.code, 0, r.out);
    checkCalls(r.calls, mode, r.out);
  });
}

test("scripts/launch.sh refuses an unknown mode", { skip: win && "shell launcher" }, async () => {
  const r = await launch(join(root, "scripts", "launch.sh"), "bogus");
  assert.equal(r.code, 2, r.out);
  assert.deepEqual(r.calls, []);
});

for (const [file, mode] of [["Windows/aiscrub-ui.cmd", "ui"], ["Windows/aiscrub-menu.cmd", "menu"]] as const) {
  test(`${file} starts aiscrub ${mode} from the project folder`, { skip: !win && "Windows launcher" }, async () => {
    const r = await launch(join(root, file));
    assert.equal(r.code, 0, r.out);
    checkCalls(r.calls, mode, r.out);
  });
}

test("Windows launchers keep CRLF line endings", async () => {
  for (const file of ["Windows/aiscrub-ui.cmd", "Windows/aiscrub-menu.cmd", "scripts/launch.cmd"]) {
    const text = await readFile(join(root, file), "utf8");
    assert.equal(text.split("\r\n").length, text.split("\n").length, `${file} has a line without CRLF`);
  }
});
