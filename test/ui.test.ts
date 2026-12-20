import assert from "node:assert/strict";
import { request } from "node:http";
import { after, before, test } from "node:test";
import { safeName, startUiServer, type UiServer } from "../dist/ui/server.js";
import { makePng, put, sha256, tempDir } from "./helpers.js";

let ui: UiServer;
let base: string;
let cookie: string;

before(async () => {
  ui = await startUiServer({ log: () => {} });
  base = `http://127.0.0.1:${ui.port}`;
  const login = await fetch(ui.url, { redirect: "manual" });
  assert.equal(login.status, 303);
  const set = login.headers.get("set-cookie") ?? "";
  assert.match(set, /HttpOnly/);
  assert.match(set, /SameSite=Strict/);
  cookie = set.split(";")[0]!;
});
after(() => ui.close());

const api = (path: string, init: RequestInit = {}) =>
  fetch(base + path, { ...init, headers: { cookie, "X-Aiscrub": "1", ...(init.headers as Record<string, string>) } });

test("ui: API refuses requests without the cookie, the header, or from another origin", async () => {
  assert.equal((await fetch(base + "/api/info", { headers: { "X-Aiscrub": "1" } })).status, 401);
  assert.equal((await fetch(base + "/api/info", { headers: { cookie } })).status, 401);
  assert.equal((await api("/api/info", { headers: { Origin: "http://evil.example" } })).status, 403);
  assert.equal((await fetch(base + "/?t=wrong", { redirect: "manual" })).status, 403);
  assert.equal((await api("/api/info")).status, 200);
});

test("ui: wrong Host header (DNS rebinding) is refused", async () => {
  const status = await new Promise<number>((ok, fail) => {
    request({ host: "127.0.0.1", port: ui.port, path: "/", headers: { Host: `evil.example:${ui.port}` } }, (res) => {
      res.resume();
      ok(res.statusCode ?? 0);
    })
      .on("error", fail)
      .end();
  });
  assert.equal(status, 421);
});

test("ui: serves only the page files, with a strict CSP", async () => {
  const page = await fetch(base + "/");
  assert.equal(page.status, 200);
  const csp = page.headers.get("content-security-policy") ?? "";
  assert.match(csp, /script-src 'self'/);
  assert.doesNotMatch(csp, /unsafe/);
  assert.equal((await fetch(base + "/app.js")).status, 200);
  assert.equal((await fetch(base + "/package.json")).status, 404);
  assert.equal((await fetch(base + "/%2e%2e/package.json")).status, 404);
});

async function run(body: object): Promise<any[]> {
  const res = await api("/api/run", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  assert.equal(res.status, 200);
  return (await res.text()).trim().split("\n").map((l) => JSON.parse(l));
}

test("ui: scan, dry run, clean and restore through /api/run", async () => {
  const dir = await tempDir();
  const file = await put(dir, "sd.png", makePng({ parameters: "a cat\nSteps: 20, Sampler: Euler a, CFG scale: 7, Seed: 1" }));
  const original = await sha256(file);

  const scan = await run({ action: "scan", paths: [dir] });
  assert.equal(scan.at(-1).type, "done");
  assert.equal(scan.at(-1).counts.found, 1);

  const preview = await run({ action: "clean", paths: [dir], dryRun: true });
  assert.equal(preview.find((m) => m.type === "file").result.status, "planned");
  assert.equal(await sha256(file), original, "dry run must not change the file");

  const clean = await run({ action: "clean", paths: [dir] });
  assert.equal(clean.find((m) => m.type === "file").result.status, "cleaned");
  assert.notEqual(await sha256(file), original);

  const restore = await run({ action: "restore", paths: [dir] });
  assert.equal(restore.at(-1).counts.restored, 1);
  assert.equal(await sha256(file), original);
});

test("ui: /api/run rejects bad input", async () => {
  const bad = async (body: object) =>
    (await api("/api/run", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).status;
  assert.equal(await bad({ action: "rm", paths: ["/"] }), 400);
  assert.equal(await bad({ action: "scan", paths: [] }), 400);
  assert.equal(await bad({ action: "scan", paths: ["/tmp"], types: "nope" }), 400);
  assert.equal(await bad({ action: "scan", paths: ["/tmp"], categories: ["nope"] }), 400);
});

test("ui: drag-and-drop copy is cleaned and downloadable; the cookie is required", async () => {
  const png = makePng({ parameters: "a cat\nSteps: 20, Sampler: Euler a, CFG scale: 7, Seed: 1" });
  const res = await api("/api/upload?name=../../evil/sd.png&mode=ai", { method: "POST", body: new Uint8Array(png) });
  assert.equal(res.status, 200);
  const body = (await res.json()) as { id: string; name: string; result: { status: string } };
  assert.equal(body.name, "sd.png");
  assert.equal(body.result.status, "cleaned");
  const dl = await fetch(`${base}/api/download?id=${body.id}`, { headers: { cookie } });
  assert.equal(dl.status, 200);
  assert.match(dl.headers.get("content-disposition") ?? "", /attachment; filename="sd.png"/);
  const cleaned = Buffer.from(await dl.arrayBuffer());
  assert.ok(!cleaned.includes(Buffer.from("Steps: 20")), "prompt must be gone from the copy");
  assert.equal((await fetch(`${base}/api/download?id=${body.id}`)).status, 401);
  assert.equal((await fetch(`${base}/api/download?id=nope`, { headers: { cookie } })).status, 404);
});

test("ui: safeName strips folders and unsafe characters", () => {
  assert.equal(safeName("../../etc/passwd"), "passwd");
  assert.equal(safeName("C:\\Users\\x\\photo.jpg"), "photo.jpg");
  assert.equal(safeName("..."), "file");
  assert.equal(safeName('a<b>:"c|?*.png'), "a_b___c___.png");
  assert.equal(safeName("x".repeat(300) + ".jpg").length, 150);
});
