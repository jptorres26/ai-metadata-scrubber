import { spawn } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { homedir, tmpdir } from "node:os";
import { dirname, join, parse, resolve, sep } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { exists } from "../backup.js";
import { loadC2pa } from "../formats/c2pa.js";
import { ffmpegVersion } from "../formats/ffmpeg.js";
import { cleanWithEvidence, evidenceMeta, renderEvidence, scanStatus, scanWithEvidence, type EvidenceEntry, type EvidenceFormat, type EvidenceMeta } from "../evidence.js";
import { PixelWatermarkNote } from "../capabilities.js";
import { mergeOptions, type ScrubberOptions } from "../config.js";
import { CategoryInfos, FileTypePresets } from "../presets.js";
import type { Confidence } from "../rules/types.js";
import { mapOrdered, Scrubber, type FileCleanResult, type FileScan, type RestoreResult } from "../scrubber.js";

const UiDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "ui");
const StaticFiles: Record<string, string> = {
  "/": "index.html",
  "/app.js": "app.js",
  "/style.css": "style.css",
};
const ContentTypes: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
};
const Csp =
  "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; " +
  "base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const MaxUploadBytes = 4 * 1024 ** 3;
const Actions = ["scan", "clean", "strip", "restore"] as const;
type Action = (typeof Actions)[number];

export interface UiServerOptions {
  /** 0 picks a free port. */
  port?: number;
  /** Base scrubber options (e.g. from aiscrub.config.json). */
  options?: ScrubberOptions;
  /** Print to the terminal. Default: process.stdout.write. */
  log?: (line: string) => void;
}

export interface UiServer {
  /** Address with the one-time login token; opening it signs the browser in. */
  url: string;
  port: number;
  close(): Promise<void>;
}

interface RunRequest {
  action: Action;
  paths: string[];
  recursive: boolean;
  types: string;
  categories?: string[];
  minConfidence?: Confidence;
  backup: boolean;
  dryRun: boolean;
  deleteBackup: boolean;
  /** Keep an evidence report (SHA-256 before/after) for download. */
  report: boolean;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function startUiServer(opts: UiServerOptions = {}): Promise<UiServer> {
  const token = randomBytes(24).toString("base64url");
  const base = opts.options ?? {};
  const log = opts.log ?? ((l: string) => process.stdout.write(l + "\n"));
  const uploadRoot = await mkdtemp(join(tmpdir(), "aiscrub-ui-"));
  const uploads = new Map<string, { path: string; name: string }>();
  let busy = false;
  const reports = new Map<string, { meta: EvidenceMeta; entries: EvidenceEntry[] }>();
  let port = 0;
  // One scrubber for drag-and-drop copies, created on first use.
  let copyScrubber: Promise<Scrubber> | undefined;

  const cookieName = () => `aiscrub_${port}`;

  function hostOk(req: IncomingMessage): boolean {
    const host = req.headers.host ?? "";
    return host === `127.0.0.1:${port}` || host === `localhost:${port}`;
  }
  function originOk(req: IncomingMessage): boolean {
    const o = req.headers.origin;
    return o === undefined || o === `http://127.0.0.1:${port}` || o === `http://localhost:${port}`;
  }
  function tokenOk(candidate: string | undefined): boolean {
    if (!candidate) return false;
    const a = Buffer.from(candidate);
    const b = Buffer.from(token);
    return a.length === b.length && timingSafeEqual(a, b);
  }
  function cookieToken(req: IncomingMessage): string | undefined {
    for (const part of (req.headers.cookie ?? "").split(";")) {
      const [k, ...v] = part.trim().split("=");
      if (k === cookieName()) return v.join("=");
    }
    return undefined;
  }

  const server: Server = createServer((req, res) => {
    handle(req, res).catch((err) => {
      const status = err instanceof HttpError ? err.status : 500;
      if (!res.headersSent) send(res, status, { error: err instanceof Error ? err.message : String(err) });
      else res.end();
    });
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Security-Policy", Csp);
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");

    // DNS rebinding: a page on evil.example resolved to 127.0.0.1 sends Host: evil.example.
    if (!hostOk(req)) throw new HttpError(421, "Wrong host");
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);

    if (!url.pathname.startsWith("/api/")) {
      if (req.method !== "GET" && req.method !== "HEAD") throw new HttpError(405, "Method not allowed");
      // The address printed in the terminal carries the token once; swap it for a cookie.
      const t = url.searchParams.get("t");
      if (url.pathname === "/" && t !== null) {
        if (!tokenOk(t)) throw new HttpError(403, "This link is out of date. Use the address shown in the terminal window.");
        res.writeHead(303, {
          "Set-Cookie": `${cookieName()}=${token}; HttpOnly; SameSite=Strict; Path=/`,
          Location: "/",
        });
        res.end();
        return;
      }
      const file = StaticFiles[url.pathname];
      if (!file) throw new HttpError(404, "Not found");
      const body = await readFile(join(UiDir, file));
      res.writeHead(200, { "Content-Type": ContentTypes[parse(file).ext] ?? "application/octet-stream" });
      res.end(req.method === "HEAD" ? undefined : body);
      return;
    }

    // API: cookie (SameSite=Strict, never sent by other sites) + custom header (forces a
    // CORS preflight that this server never approves) + Origin check.
    // Downloads are plain links (a link can't add a header), so they need only the cookie
    // and the unguessable id; they change nothing.
    const route = `${req.method} ${url.pathname}`;
    const isDownload = route === "GET /api/download" || route === "GET /api/report";
    if (!originOk(req)) throw new HttpError(403, "Cross-origin request refused");
    if ((!isDownload && req.headers["x-aiscrub"] !== "1") || !tokenOk(cookieToken(req))) {
      throw new HttpError(401, "Not signed in. Open the address shown in the terminal window.");
    }

    switch (route) {
      case "GET /api/info":
        return send(res, 200, await info());
      case "GET /api/ls":
        return send(res, 200, await listDir(url.searchParams.get("path") ?? "", url.searchParams.get("hidden") === "1"));
      case "POST /api/run":
        return runJob(req, res, parseRunRequest(await readJson(req)));
      case "POST /api/upload":
        return send(res, 200, await upload(req, url.searchParams.get("name") ?? "file", url.searchParams.get("mode") === "all"));
      case "GET /api/download":
        return download(res, url.searchParams.get("id") ?? "");
      case "GET /api/report":
        return sendReport(res, url.searchParams.get("id") ?? "", url.searchParams.get("format") ?? "html");
      default:
        throw new HttpError(404, "Not found");
    }
  }

  async function info() {
    const s = await Scrubber.create(base);
    try {
      return {
        home: homedir(),
        sep,
        platform: process.platform,
        exiftool: await s.exiftoolVersion(),
        fileTypes: FileTypePresets.map(({ id, label, hint }) => ({ id, label, hint })),
        categories: CategoryInfos,
        backupSuffix: s.options.backupSuffix,
        watermarkNote: PixelWatermarkNote,
        ffmpeg: s.ffmpeg ? { source: s.ffmpeg.source, version: (await ffmpegVersion(s.ffmpeg.path)) ?? null } : null,
        app: process.env["AISCRUB_APP"] === "1",
        c2paReader: !!(await loadC2pa()),
      };
    } finally {
      await s.end();
    }
  }

  async function listDir(input: string, hidden: boolean) {
    const path = resolve(input || homedir());
    const st = await stat(path).catch(() => undefined);
    if (!st) throw new HttpError(404, `Can't find ${path}`);
    if (!st.isDirectory()) throw new HttpError(400, `${path} is not a folder`);
    let dirents;
    try {
      dirents = await readdir(path, { withFileTypes: true });
    } catch (err) {
      throw new HttpError(403, `Can't open ${path}: ${(err as NodeJS.ErrnoException).code === "EACCES" ? "permission denied" : (err as Error).message}`);
    }
    const entries = dirents
      .filter((d) => (hidden || !d.name.startsWith(".")) && (d.isDirectory() || d.isFile()) && !d.name.endsWith(base.backupSuffix ?? ".aiscrub.bak"))
      .map((d) => ({ name: d.name, dir: d.isDirectory() }))
      .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name))
      .slice(0, 5000);
    const parent = dirname(path) !== path ? dirname(path) : null;
    const places: { label: string; path: string }[] = [{ label: "Home", path: homedir() }];
    for (const name of ["Desktop", "Downloads", "Pictures", "Documents", "Movies", "Videos"]) {
      const p = join(homedir(), name);
      if (await exists(p)) places.push({ label: name, path: p });
    }
    if (process.platform === "win32") {
      for (const letter of "CDEFGHIJKLMNOPQRSTUVWXYZ") if (await exists(`${letter}:\\`)) places.push({ label: `${letter}:`, path: `${letter}:\\` });
    } else places.push({ label: "Computer", path: "/" });
    return { path, parent, entries, places, truncated: dirents.length > 5000 };
  }

  async function runJob(req: IncomingMessage, res: ServerResponse, job: RunRequest): Promise<void> {
    if (busy) throw new HttpError(409, "Another job is still running. Wait for it to finish, or cancel it.");
    busy = true;
    let cancelled = false;
    res.on("close", () => {
      if (!res.writableEnded) cancelled = true;
    });
    let scrubber: Scrubber | undefined;
    try {
      try {
        scrubber = await Scrubber.create(mergeOptions(base, { categories: job.categories, minConfidence: job.minConfidence }));
      } catch (err) {
        throw new HttpError(400, err instanceof Error ? err.message : String(err));
      }
      res.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8" });
      const emit = (o: unknown) => {
        if (!res.destroyed) res.write(JSON.stringify(o) + "\n");
      };
      const preset = FileTypePresets.find((p) => p.id === job.types) ?? FileTypePresets[0]!;
      const walkOptions = {
        recursive: job.recursive,
        include: preset.include,
        onSkip: (path: string, reason: string) => emit({ type: "skip", path, reason }),
      };
      const s = scrubber;
      const source = job.action === "restore" ? s.restoreTargets(job.paths, walkOptions) : s.files(job.paths, walkOptions);
      async function* untilCancelled() {
        for await (const f of source) {
          if (cancelled) return;
          yield f;
        }
      }
      const counts: Record<string, number> = {};
      const keep = job.report && job.action !== "restore";
      const entries: EvidenceEntry[] = [];
      const shown: string[] = [];
      const withEntry = <R>(x: Promise<{ result: R; entry: EvidenceEntry }>): Promise<R> => x.then(({ result, entry }) => (entries.push(entry), result));
      const cleanOpts = { stripAll: job.action === "strip", dryRun: job.dryRun, backup: job.backup };
      const work = (f: string): Promise<FileScan | FileCleanResult | RestoreResult> => {
        const p: Promise<FileScan | FileCleanResult | RestoreResult> =
          job.action === "scan"
            ? keep ? withEntry(scanWithEvidence(s, f)) : s.scanFile(f)
            : job.action === "restore"
              ? s.restoreFile(f, job.deleteBackup)
              : keep ? withEntry(cleanWithEvidence(s, f, cleanOpts)) : s.cleanFile(f, cleanOpts);
        return p.catch((err) => ({ file: f, status: "error", error: err instanceof Error ? err.message : String(err), findings: [], before: [], remaining: [], actions: [], notes: [], writable: false }) as FileCleanResult);
      };
      emit({ type: "start", action: job.action, dryRun: job.dryRun });
      for await (const r of mapOrdered(untilCancelled(), s.options.concurrency, work)) {
        const key = "status" in r ? r.status : scanStatus(r);
        counts[key] = (counts[key] ?? 0) + 1;
        shown.push(r.file);
        emit({ type: "file", result: r });
      }
      let reportId: string | undefined;
      if (keep && entries.length) {
        const order = new Map(shown.map((f, i) => [f, i]));
        entries.sort((a, b) => (order.get(a.file) ?? 0) - (order.get(b.file) ?? 0));
        reportId = randomBytes(12).toString("hex");
        const meta = await evidenceMeta(s, job.action === "strip" ? "clean (remove all metadata)" : job.action, {
          dryRun: job.action === "scan" ? undefined : job.dryRun,
          backup: job.action === "scan" ? undefined : job.backup,
          categories: job.categories,
          minConfidence: job.minConfidence,
        });
        reports.set(reportId, { meta, entries });
        while (reports.size > 5) reports.delete(reports.keys().next().value!);
      }
      emit({ type: "done", counts, cancelled, reportId });
      res.end();
    } finally {
      busy = false;
      await scrubber?.end();
    }
  }

  async function upload(req: IncomingMessage, rawName: string, stripAll: boolean) {
    const declared = Number(req.headers["content-length"] ?? "0");
    if (declared > MaxUploadBytes) throw new HttpError(413, "File too large (limit 4 GB)");
    const name = safeName(rawName);
    const id = randomBytes(12).toString("hex");
    const folder = join(uploadRoot, id);
    await mkdir(folder);
    const path = join(folder, name);
    let received = 0;
    const limit = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        received += chunk.length;
        cb(received > MaxUploadBytes ? new HttpError(413, "File too large (limit 4 GB)") : null, chunk);
      },
    });
    try {
      await pipeline(req, limit, createWriteStream(path));
    } catch (err) {
      await rm(folder, { recursive: true, force: true });
      throw err;
    }
    copyScrubber ??= Scrubber.create(base);
    const s = await copyScrubber;
    // A backup inside the temp folder lets the scrubber roll back if anything goes wrong.
    const result = await s.cleanFile(path, { stripAll, backup: true });
    await rm(path + s.options.backupSuffix, { force: true });
    uploads.set(id, { path, name });
    return { id, name, size: received, result: { ...result, file: name, backup: undefined } };
  }

  function sendReport(res: ServerResponse, id: string, format: string): void {
    const rep = reports.get(id);
    if (!rep) throw new HttpError(404, "That report is no longer available. Run the check again.");
    if (!["html", "csv", "json"].includes(format)) throw new HttpError(400, "Unknown report format");
    const body = renderEvidence(format as EvidenceFormat, rep.meta, rep.entries);
    const stamp = rep.meta.createdAt.replace(/[:.]/g, "-").slice(0, 19);
    const types: Record<string, string> = { html: "text/html", csv: "text/csv", json: "application/json" };
    res.writeHead(200, {
      "Content-Type": `${types[format]}; charset=utf-8`,
      "Content-Length": Buffer.byteLength(body),
      // Always a download, never shown inside this app's page.
      "Content-Disposition": `attachment; filename="aiscrub-report-${stamp}.${format}"`,
      "X-Content-Type-Options": "nosniff",
    });
    res.end(body);
  }

  async function download(res: ServerResponse, id: string): Promise<void> {
    const item = uploads.get(id);
    if (!item) throw new HttpError(404, "That file is no longer available. Drop it on the page again.");
    const st = await stat(item.path);
    const ascii = item.name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
    res.writeHead(200, {
      "Content-Type": "application/octet-stream",
      "Content-Length": st.size,
      "Content-Disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(item.name)}`,
    });
    await pipeline(createReadStream(item.path), res);
  }

  await new Promise<void>((ok, fail) => {
    server.once("error", fail);
    server.listen(opts.port ?? 0, "127.0.0.1", () => ok());
  });
  port = (server.address() as { port: number }).port;
  const url = `http://127.0.0.1:${port}/?t=${token}`;
  log(`aiscrub web interface: ${url}`);

  let closed = false;
  return {
    url,
    port,
    async close() {
      if (closed) return;
      closed = true;
      server.closeAllConnections();
      await new Promise<void>((ok) => server.close(() => ok()));
      if (copyScrubber) await (await copyScrubber).end();
      await rm(uploadRoot, { recursive: true, force: true });
    },
  };
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  if (!(req.headers["content-type"] ?? "").startsWith("application/json")) throw new HttpError(415, "Expected JSON");
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 1024 * 1024) throw new HttpError(413, "Request too large");
    chunks.push(c as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "Invalid JSON");
  }
}

function parseRunRequest(body: unknown): RunRequest {
  const b = (body ?? {}) as Record<string, unknown>;
  const bad = (m: string): never => {
    throw new HttpError(400, m);
  };
  if (!Actions.includes(b.action as Action)) bad("Unknown action");
  if (!Array.isArray(b.paths) || b.paths.length === 0 || b.paths.length > 1000 || !b.paths.every((p) => typeof p === "string" && p.length > 0 && p.length < 4096)) {
    bad("Choose at least one file or folder");
  }
  const cats = b.categories;
  if (cats !== undefined && !(Array.isArray(cats) && cats.every((c) => typeof c === "string"))) bad("Invalid categories");
  if (b.minConfidence !== undefined && !["low", "medium", "high"].includes(b.minConfidence as string)) bad("Invalid minConfidence");
  const types = typeof b.types === "string" ? b.types : "all";
  if (!FileTypePresets.some((p) => p.id === types)) bad("Unknown file type choice");
  return {
    action: b.action as Action,
    paths: (b.paths as string[]).map((p) => resolve(p)),
    recursive: b.recursive !== false,
    types,
    categories: cats && (cats as string[]).length ? (cats as string[]) : undefined,
    minConfidence: b.minConfidence as Confidence | undefined,
    backup: b.backup !== false,
    dryRun: b.dryRun === true,
    deleteBackup: b.deleteBackup === true,
    report: b.report !== false,
  };
}

/** A safe file name for an upload: no folders, no control characters, extension kept. */
export function safeName(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? "";
  // eslint-disable-next-line no-control-regex
  let name = base.replace(/[\x00-\x1f\x7f<>:"|?*]/g, "_").replace(/^[.\s]+/, "").trim();
  if (!name) name = "file";
  if (name.length > 150) {
    const { name: stem, ext } = parse(name);
    name = stem.slice(0, 150 - ext.length) + ext;
  }
  return name;
}

/** Open `url` in the default browser. Failure is fine: the address is printed too. */
export function openBrowser(url: string): void {
  const [cmd, args] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
        : ["xdg-open", [url]];
  try {
    const child = spawn(cmd, args as string[], { stdio: "ignore", detached: true });
    child.on("error", () => {});
    child.unref();
  } catch {
    /* printed address is the fallback */
  }
}
