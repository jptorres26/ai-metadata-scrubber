#!/usr/bin/env node
/**
 * Builds the standalone aiscrub app for this computer's system: one executable that includes
 * Node, aiscrub, ExifTool, ffmpeg and the C2PA reader. Run with `npm run build:app`.
 *
 *   --node <path>       use this Node (>= 25.5) instead of downloading the pinned release
 *   --allow-unpinned    build even if ffmpeg or the C2PA library differ from their pinned SHA-256
 *   --no-smoke          skip checking the built app at the end (`doctor`, then scan, clean,
 *                       scan again and restore on a copy of test/fixtures/c2pa-CA.jpg)
 *
 * Output: release/aiscrub-<os>-<arch>[.exe], its .sha256, and THIRD-PARTY-NOTICES.txt.
 * Each system is built on that system (npm installs per-system binaries).
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { brotliCompressSync, constants as zc } from "node:zlib";

// The Node.js built into the app: the current LTS line. The SHA-256 of each archive is pinned here,
// so a changed file on nodejs.org (or on the way) is refused. To update: download the new
// SHASUMS256.txt.asc, check it with `gpgv --keyring pubring.kbx SHASUMS256.txt.asc` using the keyring
// from https://github.com/nodejs/release-keys, then copy the five lines below from it.
const NodeVersion = "26.15.1";
const NodeArchivePins = {
  "node-v26.15.1-darwin-arm64.tar.gz": "61736b6519adcc3142aba5a7cffe0763cd750f96b58a27ea4c95f109d9fe6515",
  "node-v26.15.1-darwin-x64.tar.gz": "e03baed9ebdf74d98987bff133984d3546458ace517fe6669c6e995ff0c61a32",
  "node-v26.15.1-linux-arm64.tar.gz": "445cbe20f8dd106dabd470c81bcb0f7758684dac81dc2b68dffcb8af6de927b5",
  "node-v26.15.1-linux-x64.tar.gz": "1866b4e5a0116e006cdffd40c32980429760613406df18fa5e8900efd0a662cd",
  "node-v26.15.1-win-x64.zip": "d2547f11d5f9b9d227c73ae32ce7c47ea9acfdf1fe77421268909c5e0c37de1e",
};

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const log = (msg) => process.stdout.write(`${msg}\n`);
const die = (msg) => {
  process.stderr.write(`build-app: ${msg}\n`);
  process.exit(1);
};
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

const platform = process.platform;
const arch = process.arch;
const osName = { darwin: "macos", linux: "linux", win32: "windows" }[platform] ?? die(`unsupported system ${platform}`);
const exe = platform === "win32" ? ".exe" : "";
const outDir = join(root, "release");
const out = join(outDir, `aiscrub-${osName}-${arch}${exe}`);
const cache = join(root, ".cache");

// ---------- 1. Node for the app ----------

async function download(url) {
  const res = await fetch(url);
  if (!res.ok) die(`download failed (${res.status}): ${url}`);
  return Buffer.from(await res.arrayBuffer());
}

async function pinnedNode() {
  const nodePlatform = { darwin: "darwin", linux: "linux", win32: "win" }[platform];
  const base = `node-v${NodeVersion}-${nodePlatform}-${arch}`;
  const archive = platform === "win32" ? `${base}.zip` : `${base}.tar.gz`;
  const dir = join(cache, "node", base);
  const bin = platform === "win32" ? join(dir, "node.exe") : join(dir, "bin", "node");
  if (existsSync(bin)) return { bin, license: join(dir, "LICENSE") };
  const want = NodeArchivePins[archive];
  if (!want) die(`No pinned SHA-256 for ${archive}: this system is not supported, or NodeArchivePins needs updating`);
  log(`Downloading Node ${NodeVersion} (${archive}) from nodejs.org...`);
  const data = await download(`https://nodejs.org/dist/v${NodeVersion}/${archive}`);
  if (sha256(data) !== want) die(`${archive} does not match its pinned SHA-256: refusing to use it`);
  mkdirSync(join(cache, "node"), { recursive: true });
  const file = join(cache, "node", archive);
  writeFileSync(file, data);
  // tar unpacks .tar.gz everywhere, and .zip on Windows 10+ and macOS (bsdtar).
  execFileSync("tar", ["-xf", file, "-C", join(cache, "node")], { stdio: "inherit" });
  rmSync(file);
  if (!existsSync(bin)) die(`Node was not found at ${bin} after unpacking`);
  return { bin, license: join(dir, "LICENSE") };
}

function nodeVersionOf(bin) {
  return execFileSync(bin, ["-p", "process.versions.node"], { encoding: "utf8" }).trim();
}

// ---------- 2. Files that go into the app ----------

const SkipFile = /(\.d\.[cm]?ts|\.[cm]?ts|\.map|\.tsbuildinfo)$/i;
/** Package folders (relative to the package) left out: source code and build files not used at run time. */
const SkipInPackage = {
  "@contentauth/c2pa-node": [/^src\//, /^scripts\//, /^Cargo\.(toml|lock)$/, /^dist\/.*\.spec\.js$/],
  "ffmpeg-static": [/^install\.js$/, /^example\.js$/],
};

function walkFiles(dir, skipNodeModules = true) {
  const outFiles = [];
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, ent.name);
    if (ent.isDirectory()) {
      if (skipNodeModules && ent.name === "node_modules") continue;
      outFiles.push(...walkFiles(full, skipNodeModules));
    } else if (ent.isFile()) outFiles.push(full);
  }
  return outFiles;
}

function productionPackages() {
  const npm = platform === "win32" ? "npm.cmd" : "npm";
  const text = execFileSync(npm, ["ls", "--omit=dev", "--all", "--parseable"], { cwd: root, encoding: "utf8", shell: platform === "win32" });
  return [...new Set(text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && l !== root))];
}

function packageName(dir) {
  return JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).name;
}

function collectFiles() {
  const files = [];
  const add = (full) => files.push({ full, rel: relative(root, full).split(sep).join("/") });
  add(join(root, "package.json"));
  for (const f of walkFiles(join(root, "dist"))) {
    if (!SkipFile.test(f) && !relative(root, f).split(sep).join("/").startsWith("dist/app/")) add(f);
  }
  for (const f of walkFiles(join(root, "ui"))) add(f);
  const packages = productionPackages();
  for (const dir of packages) {
    const name = packageName(dir);
    const skips = SkipInPackage[name] ?? [];
    for (const f of walkFiles(dir)) {
      const inPkg = relative(dir, f).split(sep).join("/");
      if (SkipFile.test(f) || skips.some((re) => re.test(inPkg))) continue;
      add(f);
    }
  }
  return { files, packages };
}

// ---------- 3. Pinned binaries ----------

async function checkPins() {
  const { FfmpegPins, C2paPins } = await import(pathToFileURL(join(root, "dist", "pins.js")).href);
  const key = `${platform}-${arch}`;
  const checks = [
    ["ffmpeg", join(root, "node_modules", "ffmpeg-static", `ffmpeg${exe}`), FfmpegPins[key]],
    ["C2PA library", join(root, "node_modules", "@contentauth", "c2pa-node", "dist", "index.node"), C2paPins[key]],
  ];
  for (const [label, file, pin] of checks) {
    if (!existsSync(file)) die(`${label} is missing (${file}); run npm ci`);
    const got = sha256(readFileSync(file));
    if (pin && got === pin.sha256) {
      log(`  ${label}: pinned SHA-256 matches (${pin.version})`);
    } else if (flag("--allow-unpinned")) {
      log(`  ${label}: NOT the pinned file (${got}); building anyway (--allow-unpinned)`);
    } else {
      die(`${label} (${file}) does not match its pinned SHA-256${pin ? "" : ` (none for ${key})`}. Run npm ci, or pass --allow-unpinned if you built it yourself.`);
    }
  }
}

// ---------- 4. Third-party notices ----------

function notices(packages, nodeLicense) {
  const parts = [
    "aiscrub standalone app: third-party software notices",
    "",
    "This app includes the programs and packages below, each under its own license.",
    "ffmpeg (from the ffmpeg-static package) is GPL-licensed; its license and build notes follow,",
    "and its source is available from https://ffmpeg.org and the builders named in its README.",
    "",
  ];
  const licenseText = (dir) => {
    const name = readdirSync(dir).find((f) => /^(licen[cs]e|copying)(\.|$)/i.test(f));
    return name ? readFileSync(join(dir, name), "utf8").trim() : undefined;
  };
  if (existsSync(nodeLicense)) parts.push(`==== Node.js ${NodeVersion} ====`, readFileSync(nodeLicense, "utf8").trim(), "");
  for (const dir of packages) {
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    parts.push(`==== ${pkg.name}@${pkg.version} (${pkg.license ?? "see below"}) ====`, licenseText(dir) ?? "(no license file in the package)", "");
  }
  const ff = join(root, "node_modules", "ffmpeg-static");
  for (const f of [`ffmpeg${exe}.LICENSE`, `ffmpeg${exe}.README`, "ffmpeg.LICENSE", "ffmpeg.README"]) {
    if (existsSync(join(ff, f)) && !parts.includes(`==== ffmpeg binary: ${f} ====`)) parts.push(`==== ffmpeg binary: ${f} ====`, readFileSync(join(ff, f), "utf8").trim(), "");
  }
  return parts.join("\n") + "\n";
}

// ---------- main ----------

// Behind a proxy, Node's fetch() uses HTTPS_PROXY only when NODE_USE_ENV_PROXY is set (Node 22.21+).
if ((process.env.HTTPS_PROXY || process.env.https_proxy) && !process.env.NODE_USE_ENV_PROXY) {
  try {
    execFileSync(process.execPath, process.argv.slice(1), { stdio: "inherit", env: { ...process.env, NODE_USE_ENV_PROXY: "1" } });
    process.exit(0);
  } catch (err) {
    process.exit(typeof err.status === "number" ? err.status : 1);
  }
}

async function main() {
  const node = option("--node") ? { bin: option("--node"), license: "" } : await pinnedNode();
  const nodeVersion = nodeVersionOf(node.bin);
  const [maj, min] = nodeVersion.split(".").map(Number);
  if (maj < 25 || (maj === 25 && min < 5)) die(`Node ${nodeVersion} can't build apps: needs 25.5 or newer`);
  log(`Node for the app: ${nodeVersion} (${node.bin})`);

  log("Building aiscrub...");
  execFileSync(platform === "win32" ? "npm.cmd" : "npm", ["run", "build"], { cwd: root, stdio: "inherit", shell: platform === "win32" });

  log("Checking bundled binaries...");
  await checkPins();

  const { files, packages } = collectFiles();
  const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
  const stage = join(cache, "app-stage");
  rmSync(stage, { recursive: true, force: true });
  mkdirSync(join(stage, "assets"), { recursive: true });

  log(`Packing ${files.length} files from ${packages.length} packages...`);
  const manifestFiles = [];
  const assets = {};
  let rawBytes = 0;
  let packedBytes = 0;
  files.sort((a, b) => a.rel.localeCompare(b.rel));
  files.forEach(({ full, rel }, i) => {
    const data = readFileSync(full);
    const packed = brotliCompressSync(data, {
      params: { [zc.BROTLI_PARAM_QUALITY]: 9, [zc.BROTLI_PARAM_LGWIN]: 24, [zc.BROTLI_PARAM_SIZE_HINT]: data.length },
    });
    const key = `f/${i}`;
    const assetFile = join(stage, "assets", `${i}.br`);
    writeFileSync(assetFile, packed);
    assets[key] = assetFile;
    const mode = platform === "win32" ? 0o644 : statSync(full).mode & 0o777;
    manifestFiles.push({ path: rel, asset: key, size: data.length, sha256: sha256(data), mode });
    rawBytes += data.length;
    packedBytes += packed.length;
  });
  const buildId = sha256(JSON.stringify({ version, nodeVersion, files: manifestFiles })).slice(0, 16);
  const manifest = { version, buildId, entry: "dist/cli.js", files: manifestFiles };
  writeFileSync(join(stage, "manifest.json"), JSON.stringify(manifest));
  assets["manifest.json"] = join(stage, "manifest.json");
  log(`  ${(rawBytes / 1e6).toFixed(0)} MB packed to ${(packedBytes / 1e6).toFixed(0)} MB; build id ${buildId}`);

  cpSync(join(root, "dist", "app", "launcher.cjs"), join(stage, "launcher.cjs"));
  mkdirSync(outDir, { recursive: true });
  rmSync(out, { force: true });
  const seaConfig = {
    main: join(stage, "launcher.cjs"),
    output: out,
    disableExperimentalSEAWarning: true,
    useSnapshot: false,
    useCodeCache: false,
    // NODE_OPTIONS and the like from the environment don't change how the app runs.
    execArgvExtension: "none",
    assets,
  };
  writeFileSync(join(stage, "sea-config.json"), JSON.stringify(seaConfig, null, 2));
  log("Building the executable...");
  execFileSync(node.bin, ["--build-sea", join(stage, "sea-config.json")], { cwd: stage, stdio: "inherit" });
  if (platform === "darwin") {
    // Node requires a signature on macOS; an ad-hoc one is enough for this computer.
    execFileSync("codesign", ["--sign", "-", "--force", out], { stdio: "inherit" });
  }
  if (platform !== "win32") chmodSync(out, 0o755);

  const digest = sha256(readFileSync(out));
  writeFileSync(`${out}.sha256`, `${digest}  ${relative(outDir, out)}\n`);
  writeFileSync(join(outDir, "THIRD-PARTY-NOTICES.txt"), notices(packages, node.license));
  rmSync(stage, { recursive: true, force: true });
  log(`Built ${relative(root, out)} (${(statSync(out).size / 1e6).toFixed(0)} MB, SHA-256 ${digest})`);

  if (!flag("--no-smoke")) {
    log("Checking the app (aiscrub doctor, unpacking into a temporary folder)...");
    const tmpCache = mkdtempSync(join(tmpdir(), "aiscrub-smoke-"));
    try {
      execFileSync(out, ["doctor"], { stdio: "inherit", env: { ...process.env, AISCRUB_CACHE_DIR: tmpCache } });
    } catch {
      rmSync(tmpCache, { recursive: true, force: true });
      die("the built app's doctor check failed: see above");
    }
    let failed;
    try {
      smokeRun(out, tmpCache);
    } catch (err) {
      failed = err instanceof Error ? err.message : String(err);
    } finally {
      rmSync(tmpCache, { recursive: true, force: true });
    }
    if (failed) die(failed);
  }
  log("Done.");
}

/**
 * Runs the built app on a copy of a real C2PA sample: scan must find it (exit 1), clean must
 * remove it (exit 0), a second scan must find nothing (exit 0), and restore must bring back the
 * original byte for byte. This exercises ExifTool, Perl, the C2PA reader and backups on this system.
 */
function smokeRun(app, cacheDir) {
  const sample = join(root, "test", "fixtures", "c2pa-CA.jpg");
  if (!existsSync(sample)) {
    log("Skipping the scan/clean check: test/fixtures/c2pa-CA.jpg is not here.");
    return;
  }
  const work = mkdtempSync(join(tmpdir(), "aiscrub-sample-"));
  const file = join(work, "sample.jpg");
  try {
    cpSync(sample, file);
    const steps = [
      ["scan", [file], 1],
      ["clean", ["--yes", file], 0],
      ["scan", [file], 0],
      ["restore", ["--yes", file], 0],
    ];
    for (const [cmd, rest, want] of steps) {
      log(`Checking the app: aiscrub ${cmd} (expect exit code ${want})...`);
      const r = spawnSync(app, [cmd, ...rest], { stdio: "inherit", env: { ...process.env, AISCRUB_CACHE_DIR: cacheDir } });
      if (r.error) throw new Error(`the built app could not run ${cmd}: ${r.error.message}`);
      if (r.status !== want) throw new Error(`the built app's ${cmd} check ended with exit code ${r.status}, expected ${want}: see above`);
    }
    if (!readFileSync(file).equals(readFileSync(sample))) throw new Error("the built app's restore did not bring back the original file");
    log("The app found, removed and restored the sample's Content Credentials.");
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

main().catch((err) => die(err instanceof Error ? err.stack ?? err.message : String(err)));
