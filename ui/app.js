// aiscrub web interface. No framework, no inline code (strict CSP).
// All text from files and the server goes in through textContent, never innerHTML.
"use strict";

const $ = (id) => document.getElementById(id);

/** Build an element: el("p", {className: "x"}, "text", child, ...). */
function el(tag, props, ...children) {
  const node = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === "className" || k === "textContent" || k === "href" || k === "title" || k === "type" || k === "value" || k === "download") node[k] = v;
      else node.setAttribute(k, v === true ? "" : String(v));
    }
  }
  for (const c of children) {
    if (c === undefined || c === null || c === false) continue;
    node.append(typeof c === "string" ? document.createTextNode(c) : c);
  }
  return node;
}

let info = null;
const chosen = []; // [{ path, dir }]
let job = null; // { controller }

// ---------- server calls ----------

class NotSignedIn extends Error {}

async function api(path, init = {}) {
  const headers = { "X-Aiscrub": "1", ...(init.headers || {}) };
  const res = await fetch(path, { ...init, headers, credentials: "same-origin" });
  if (res.status === 401) {
    $("signin").hidden = false;
    throw new NotSignedIn("Not signed in");
  }
  return res;
}

async function apiJson(path, init) {
  const res = await api(path, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
  return body;
}

// ---------- tabs ----------

function setupTabs() {
  const tabs = [$("tab-local"), $("tab-copy")];
  const select = (tab) => {
    for (const t of tabs) {
      const on = t === tab;
      t.setAttribute("aria-selected", String(on));
      t.tabIndex = on ? 0 : -1;
      $(t.getAttribute("aria-controls")).hidden = !on;
    }
  };
  tabs.forEach((t, i) => {
    t.addEventListener("click", () => select(t));
    t.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
      const next = tabs[(i + (e.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length];
      select(next);
      next.focus();
    });
  });
}

// ---------- choosing paths ----------

function cleanPathInput(raw) {
  let s = raw.trim();
  if (s.startsWith("& ")) s = s.slice(2).trim(); // PowerShell drag-and-drop
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) s = s.slice(1, -1);
  if (s === "~") s = info ? info.home : s;
  else if (info && (s.startsWith("~/") || s.startsWith("~\\"))) s = info.home + s.slice(1);
  return s;
}

function addChosen(path, dir) {
  if (!path || chosen.some((c) => c.path === path)) return;
  chosen.push({ path, dir });
  renderChosen();
}

function renderChosen() {
  const list = $("chosen");
  list.replaceChildren(
    ...chosen.map((c, i) =>
      el(
        "li",
        null,
        el("span", null, el("span", { className: "kind" }, c.dir === true ? "Folder" : c.dir === false ? "File" : ""), c.path),
        el("button", { type: "button", className: "icon", "aria-label": `Remove ${c.path}`, "data-index": i }, "×"),
      ),
    ),
  );
  $("chosen-empty").hidden = chosen.length > 0;
}

function setupChoosing() {
  const add = () => {
    const p = cleanPathInput($("path-input").value);
    if (!p) return;
    addChosen(p, undefined);
    $("path-input").value = "";
  };
  $("add-path").addEventListener("click", add);
  $("path-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      add();
    }
  });
  $("chosen").addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-index]");
    if (!btn) return;
    chosen.splice(Number(btn.dataset.index), 1);
    renderChosen();
  });
  renderChosen();
}

// ---------- folder browser ----------

let browsePath = "";
let browseParent = null;
let browseSeq = 0;

async function browseTo(path) {
  const seq = ++browseSeq; // only the latest click wins if answers arrive out of order
  $("browser-error").hidden = true;
  try {
    const q = new URLSearchParams({ path, hidden: $("show-hidden").checked ? "1" : "0" });
    const d = await apiJson(`/api/ls?${q}`);
    if (seq !== browseSeq) return;
    browsePath = d.path;
    browseParent = d.parent;
    $("cwd").textContent = d.path;
    $("up").disabled = !d.parent;
    $("places").replaceChildren(
      ...d.places.map((p) => el("button", { type: "button", className: "secondary", "data-path": p.path }, p.label)),
    );
    const items = d.entries.map((e) =>
      el(
        "li",
        null,
        el(
          "button",
          { type: "button", "data-name": e.name, "data-dir": e.dir ? "1" : "0", title: e.dir ? "Open folder" : "Choose this file" },
          el("span", { className: "ico", "aria-hidden": "true" }, e.dir ? "📁" : "📄"),
          el("span", null, e.name),
        ),
      ),
    );
    if (d.truncated) items.push(el("li", { className: "muted small" }, "Only the first 5000 items are shown."));
    if (!items.length) items.push(el("li", { className: "muted small" }, "This folder is empty."));
    $("entries").replaceChildren(...items);
    $("entries").scrollTop = 0;
  } catch (err) {
    if (err instanceof NotSignedIn || seq !== browseSeq) return;
    $("browser-error").textContent = err.message;
    $("browser-error").hidden = false;
  }
}

function joinPath(dir, name) {
  const sep = info ? info.sep : "/";
  return dir.endsWith(sep) ? dir + name : dir + sep + name;
}

function setupBrowser() {
  const dlg = $("browser");
  $("browse").addEventListener("click", () => {
    dlg.showModal();
    browseTo(browsePath || "");
  });
  $("up").addEventListener("click", () => browseParent && browseTo(browseParent));
  $("places").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-path]");
    if (b) browseTo(b.dataset.path);
  });
  $("entries").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-name]");
    if (!b) return;
    const full = joinPath(browsePath, b.dataset.name);
    if (b.dataset.dir === "1") browseTo(full);
    else {
      addChosen(full, false);
      dlg.close();
    }
  });
  $("show-hidden").addEventListener("change", () => browseTo(browsePath));
  $("choose-folder").addEventListener("click", () => {
    if (browsePath) addChosen(browsePath, true);
    dlg.close();
  });
}

// ---------- options ----------

function setupOptions() {
  $("opt-types").replaceChildren(
    ...info.fileTypes.map((t) => el("option", { value: t.id }, t.hint ? `${t.label} (${t.hint})` : t.label)),
  );
  $("cat-list").replaceChildren(
    ...info.categories.map((c) =>
      el(
        "label",
        { className: "check" },
        el("input", { type: "checkbox", value: c.id, checked: true }),
        el("span", null, c.label, " ", el("span", { className: "muted small" }, `(${c.hint})`)),
      ),
    ),
  );
  for (const r of document.querySelectorAll('input[name="scope"]')) {
    r.addEventListener("change", () => ($("cat-list").hidden = scope() !== "pick"));
  }
  $("opt-backup").addEventListener("change", () => ($("backup-warning").hidden = $("opt-backup").checked));
  const extras = [
    info.ffmpeg
      ? `ffmpeg ${info.ffmpeg.version ?? ""} (${info.ffmpeg.source === "bundled" ? "bundled copy" : info.ffmpeg.source === "config" ? "from your config" : "installed on this computer"})`.replace("  ", " ")
      : "no working ffmpeg (AIFF, WMA, FLV and similar files can only be checked; run aiscrub doctor)",
    info.c2paReader ? "Content Credentials reader on" : "Content Credentials reader not installed (C2PA is still found and removed)",
  ];
  $("footnote").textContent = `${info.watermarkNote} Uses ExifTool ${info.exiftool}; ${extras.join("; ")}.${info.app ? " Running as the standalone app." : ""}`;
  renderHealth();
}

/** Small status chips in the header: what aiscrub is running with. */
function renderHealth() {
  const ff = info.ffmpeg;
  const chips = [
    ["", `ExifTool ${info.exiftool}`, "Reads and writes metadata"],
    ff
      ? [ff.source === "bundled" ? "warn" : "", `ffmpeg ${(ff.version || "").replace(/-.*/, "")}`.trim(),
        ff.source === "bundled" ? "Using the bundled copy: install ffmpeg for the newest version" : ff.source === "config" ? "Set in your config" : "Installed on this computer"]
      : ["bad", "No ffmpeg", "Some audio/video formats can only be checked. Run: aiscrub doctor"],
    info.c2paReader ? ["", "Content Credentials", "Reader on"] : ["warn", "Content Credentials", "Reader not installed; C2PA is still found and removed"],
  ];
  if (info.app) chips.push(["", "Standalone app", "Node.js built in"]);
  $("health").replaceChildren(...chips.map(([cls, text, title]) => el("li", { className: cls, title }, text)));
}

function scope() {
  return document.querySelector('input[name="scope"]:checked').value;
}

function buildRequest(action, extra) {
  const req = {
    action,
    paths: chosen.map((c) => c.path),
    recursive: $("opt-recursive").checked,
    types: $("opt-types").value,
    backup: $("opt-backup").checked,
    report: $("opt-report").checked,
    dryRun: false,
    deleteBackup: false,
    ...extra,
  };
  if (action !== "restore" && action !== "strip") {
    if (scope() === "high") req.minConfidence = "high";
    if (scope() === "pick") req.categories = [...$("cat-list").querySelectorAll("input:checked")].map((i) => i.value);
  }
  return req;
}

// ---------- running jobs ----------

const ActionTitles = {
  scan: "Checking for AI metadata",
  clean: "Removing AI metadata",
  strip: "Removing all metadata",
  restore: "Putting originals back",
};

function setBusy(on) {
  for (const id of ["act-scan", "act-clean", "act-strip", "act-restore", "confirm-yes"]) $(id).disabled = on;
  $("cancel").hidden = !on;
  $("progress").hidden = !on;
}

/** POST /api/run and call onFile for each streamed result. Resolves with the "done" message. */
async function runStream(req, onFile, onSkip) {
  const controller = new AbortController();
  job = { controller };
  setBusy(true);
  try {
    const res = await api("/api/run", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(req),
      signal: controller.signal,
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body.error || `Request failed (${res.status})`);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    let done = null;
    for (;;) {
      const { value, done: end } = await reader.read();
      if (value) buf += decoder.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (!line.trim()) continue;
        const msg = JSON.parse(line);
        if (msg.type === "file") onFile(msg.result);
        else if (msg.type === "skip") onSkip(msg);
        else if (msg.type === "done") done = msg;
      }
      if (end) break;
    }
    return done || { counts: {}, cancelled: true };
  } catch (err) {
    if (err.name === "AbortError") return { counts: {}, cancelled: true };
    throw err;
  } finally {
    job = null;
    setBusy(false);
  }
}

function startResults(title) {
  $("results").hidden = false;
  $("results-title").textContent = title;
  $("summary").textContent = "Working…";
  $("report-links").hidden = true;
  $("report-links").replaceChildren();
  $("confirm-bar").hidden = true;
  $("result-list").replaceChildren();
  $("skip-list").replaceChildren();
  $("stats").hidden = true;
  $("filters").hidden = true;
  setFilter("all");
  $("results").scrollIntoView({ behavior: "smooth", block: "start" });
}

function showError(message) {
  $("summary").textContent = "";
  $("result-list").replaceChildren(el("li", null, el("p", { className: "notice error" }, message)));
}

function onSkip(msg) {
  $("skip-list").append(el("li", null, `Skipped ${msg.path}: ${msg.reason}`));
}

function needPaths() {
  if (chosen.length) return true;
  const typed = cleanPathInput($("path-input").value);
  if (typed) {
    addChosen(typed, undefined);
    $("path-input").value = "";
    return true;
  }
  $("results").hidden = false;
  $("results-title").textContent = "Choose something first";
  $("confirm-bar").hidden = true;
  $("skip-list").replaceChildren();
  showError("Add at least one file or folder in step 1.");
  $("path-input").focus();
  return false;
}

async function doScan() {
  if (!needPaths()) return;
  startResults(ActionTitles.scan);
  let n = 0;
  try {
    const done = await runStream(buildRequest("scan"), (r) => {
      n++;
      $("summary").textContent = `Checked ${n} file${n === 1 ? "" : "s"}…`;
      $("result-list").append(renderResult(r));
    }, onSkip);
    $("summary").textContent = summarize("scan", done, n);
    showReportLinks(done);
    showStats("scan", done);
  } catch (err) {
    if (!(err instanceof NotSignedIn)) showError(err.message);
  }
}

/** Remove or restore: preview (dry run) first, then ask, then do it. */
async function doChange(action) {
  if (!needPaths()) return;
  startResults(action === "restore" ? ActionTitles.restore : `Preview: ${ActionTitles[action]}`);
  const req = buildRequest(action);
  if (action === "restore") {
    askConfirm(
      `Put back the originals saved by aiscrub for the ${chosen.length === 1 ? "chosen location" : `${chosen.length} chosen locations`}? Any changes made since cleaning are replaced by the original.`,
      "Yes, put originals back",
      () => runReal(action, req),
    );
    $("summary").textContent = "";
    return;
  }
  let planned = 0;
  let n = 0;
  try {
    const done = await runStream({ ...req, dryRun: true, report: false }, (r) => {
      n++;
      if (r.status === "planned") planned++;
      $("summary").textContent = `Looked at ${n} file${n === 1 ? "" : "s"}…`;
      $("result-list").append(renderResult(r));
    }, onSkip);
    if (done.cancelled) {
      $("summary").textContent = "Cancelled. Nothing was changed.";
      return;
    }
    showStats(action, done);
    if (planned === 0) {
      $("summary").textContent = `${summarize(action, done, n)} Nothing needs changing.`;
      return;
    }
    $("summary").textContent = `Preview only: nothing has been changed yet. ${planned} file${planned === 1 ? "" : "s"} would be changed.`;
    const what = action === "strip" ? "remove ALL metadata from" : "remove AI metadata from";
    const backupNote = req.backup ? " A backup of each original is kept, so you can undo this." : " No backups will be kept: this can't be undone.";
    askConfirm(`Go ahead and ${what} ${planned} file${planned === 1 ? "" : "s"}?${backupNote}`, "Yes, change these files", () => runReal(action, req));
  } catch (err) {
    if (!(err instanceof NotSignedIn)) showError(err.message);
  }
}

function askConfirm(text, yesLabel, onYes) {
  $("confirm-text").textContent = text;
  $("confirm-yes").textContent = yesLabel;
  $("confirm-bar").hidden = false;
  $("confirm-yes").onclick = () => {
    $("confirm-bar").hidden = true;
    onYes();
  };
  $("confirm-no").onclick = () => {
    $("confirm-bar").hidden = true;
    $("summary").textContent = "Nothing was changed.";
  };
  $("confirm-yes").focus();
}

async function runReal(action, req) {
  startResults(ActionTitles[action]);
  let n = 0;
  try {
    const done = await runStream({ ...req, dryRun: false }, (r) => {
      n++;
      $("summary").textContent = `Done ${n} file${n === 1 ? "" : "s"}…`;
      $("result-list").append(renderResult(r));
    }, onSkip);
    $("summary").textContent = summarize(action, done, n);
    showReportLinks(done);
    showStats(action, done);
  } catch (err) {
    if (!(err instanceof NotSignedIn)) showError(err.message);
  }
}

/** Links to save the run's evidence report (the server keeps the last few). */
function showReportLinks(done) {
  if (!done.reportId) return;
  const box = $("report-links");
  const link = (format, label) =>
    el("a", { href: `/api/report?id=${encodeURIComponent(done.reportId)}&format=${format}`, download: "" }, label);
  box.replaceChildren(el("span", null, "Save the report:"), link("html", "web page (.html)"), link("csv", "spreadsheet (.csv)"), link("json", "data (.json)"));
  box.hidden = false;
}

function plural(n, one, many) {
  return `${n} ${n === 1 ? one : many || one + "s"}`;
}

function summarize(action, done, n) {
  const c = done.counts || {};
  const parts = [];
  if (action === "scan") {
    if (c.found) parts.push(`${plural(c.found, "file")} with AI metadata`);
    if (c.none) parts.push(`${plural(c.none, "file")} without`);
    if (c.incomplete) parts.push(`${plural(c.incomplete, "file")} not fully checked`);
    if (c.unreadable) parts.push(`${plural(c.unreadable, "file")} couldn't be read`);
  } else if (action === "restore") {
    if (c.restored) parts.push(`${plural(c.restored, "original")} put back`);
    if (c["no-backup"]) parts.push(`${plural(c["no-backup"], "file")} had no backup`);
    if (c.error) parts.push(`${plural(c.error, "error")}`);
  } else {
    if (c.cleaned) parts.push(`${plural(c.cleaned, "file")} cleaned`);
    if (c.planned) parts.push(`${plural(c.planned, "file")} to change`);
    if (c.partial) parts.push(`${plural(c.partial, "file")} partly cleaned`);
    if (c["nothing-found"]) parts.push(`${plural(c["nothing-found"], "file")} had nothing to remove`);
    if (c.skipped) parts.push(`${plural(c.skipped, "file")} skipped`);
    if (c.error) parts.push(`${plural(c.error, "error")}`);
  }
  if (n === 0) parts.push("no matching files found");
  const text = parts.join(", ");
  const sentence = text.charAt(0).toUpperCase() + text.slice(1) + ".";
  return done.cancelled ? `Cancelled. ${sentence}` : sentence;
}

/** Count tiles under the summary; "tone" colours the number. */
const StatTiles = {
  scan: [["found", "With AI metadata", "bad"], ["none", "Without", "ok"], ["incomplete", "Not fully checked", "warn"], ["unreadable", "Couldn't read", "warn"]],
  restore: [["restored", "Originals put back", "ok"], ["no-backup", "Had no backup", "warn"], ["error", "Errors", "bad"]],
  change: [["planned", "Will be changed", ""], ["cleaned", "Cleaned", "ok"], ["partial", "Partly cleaned", "warn"], ["nothing-found", "Nothing to remove", "ok"], ["skipped", "Skipped", "warn"], ["error", "Errors", "bad"]],
};

function showStats(action, done) {
  const c = done.counts || {};
  const tiles = (StatTiles[action] || StatTiles.change).filter(([k]) => c[k]);
  $("stats").replaceChildren(...tiles.map(([k, label, tone]) => el("li", { className: tone }, el("span", { className: "n" }, String(c[k])), el("span", { className: "l" }, label))));
  $("stats").hidden = tiles.length === 0;
  const items = $("result-list").children.length;
  const kinds = new Set([...$("result-list").children].map((li) => li.dataset.tone));
  $("filters").hidden = items < 4 || kinds.size < 2;
}

function setFilter(which) {
  for (const b of $("filters").querySelectorAll("button")) b.setAttribute("aria-pressed", String(b.dataset.filter === which));
  for (const li of $("result-list").children) {
    const tone = li.dataset.tone || "";
    const show = which === "all" || (which === "ok" ? tone === "ok" : tone !== "ok");
    li.classList.toggle("filtered", !show);
  }
}

// ---------- rendering results ----------

const Badges = {
  scanFound: ["AI metadata found", "bad"],
  scanNone: ["No AI metadata", "ok"],
  scanError: ["Couldn't read", "warn"],
  scanIncomplete: ["Not fully checked", "warn"],
  "nothing-found": ["Nothing to remove", "ok"],
  cleaned: ["Cleaned", "ok"],
  partial: ["Partly cleaned", "warn"],
  planned: ["Will be changed", ""],
  skipped: ["Skipped", "warn"],
  error: ["Error", "bad"],
  restored: ["Original put back", "ok"],
  "no-backup": ["No backup", "warn"],
};

function splitPath(p) {
  const i = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  return i < 0 ? ["", p] : [p.slice(0, i + 1), p.slice(i + 1)];
}

function fileLine(file, badgeKey, extra) {
  const [dir, name] = splitPath(file);
  const [label, cls] = Badges[badgeKey] || [badgeKey, ""];
  return el(
    "div",
    { className: "file-line" },
    el("span", { className: "file-name" }, el("strong", null, name), dir ? el("span", { className: "dir" }, dir) : null),
    el("span", { className: `badge ${cls}` }, extra ? `${label} (${extra})` : label),
  );
}

function findingsTable(findings) {
  return el("div", { className: "table-wrap" }, el(
    "table",
    { className: "findings" },
    el("thead", null, el("tr", null, el("th", null, "Where"), el("th", null, "Confidence"), el("th", null, "Why it counts"), el("th", null, "Value"))),
    el(
      "tbody",
      null,
      ...findings.map((f) =>
        el(
          "tr",
          null,
          el("td", null, el("code", null, f.tagCount > 1 ? `${f.key} (+${f.tagCount - 1} more)` : f.key)),
          el("td", null, el("span", { className: `conf conf-${f.confidence}` }, f.confidence)),
          el("td", null, f.description),
          el("td", { className: "value" }, f.preview || ""),
        ),
      ),
    ),
  ));
}

function renderResult(r) {
  const li = el("li");
  if (!("status" in r)) {
    // scan
    const key = r.findings.length ? "scanFound" : r.incomplete ? "scanIncomplete" : r.error ? "scanError" : "scanNone";
    li.append(fileLine(r.file, key, r.findings.length || undefined));
    if (r.findings.length) li.append(el("details", null, el("summary", null, "What was found"), findingsTable(r.findings)));
    if (r.findings.length && !r.writable) li.append(el("p", { className: "note" }, "This file type can only be checked, not changed."));
    const inc = r.incomplete && `Not fully checked: ${r.incomplete}.`;
    if (inc && !(r.notes || []).some((n) => n.toLowerCase().includes(r.incomplete.toLowerCase()))) li.append(el("p", { className: "note" }, inc));
  } else if (r.status === "restored" || r.status === "no-backup" || (r.status === "error" && !("before" in r))) {
    li.append(fileLine(r.file, r.status));
  } else {
    const removed = r.status === "cleaned" || r.status === "partial" ? r.before.length - r.remaining.length : 0;
    const extra = r.status === "planned" ? r.before.length || undefined : removed || undefined;
    li.append(fileLine(r.file, r.status, extra && (r.status === "planned" ? `${extra} item${extra === 1 ? "" : "s"}` : `${extra} removed`)));
    if (r.before && r.before.length && r.status !== "nothing-found") {
      const label = r.status === "planned" ? "What will be removed" : "What was found";
      li.append(el("details", null, el("summary", null, label), findingsTable(r.before)));
    }
    if (r.remaining && r.remaining.length && (r.status === "partial" || r.status === "cleaned")) {
      li.append(el("details", null, el("summary", null, `Still there (${r.remaining.length})`), findingsTable(r.remaining)));
    }
  }
  for (const n of r.notes || []) li.append(el("p", { className: "note" }, n));
  if (r.error) li.append(el("p", { className: "err" }, r.error));
  const badge = li.querySelector(".badge");
  li.dataset.tone = badge && badge.classList.contains("ok") ? "ok" : "attention";
  return li;
}

// ---------- drag and drop copies ----------

function copyMode() {
  return document.querySelector('input[name="copymode"]:checked').value;
}

let uploadQueue = Promise.resolve();

function queueUploads(files) {
  for (const file of files) {
    const li = el("li");
    const status = el("span", { className: "badge" }, "Waiting…");
    li.append(el("div", { className: "file-line" }, el("span", { className: "file-name" }, el("strong", null, file.name)), status));
    $("copy-list").prepend(li);
    const mode = copyMode();
    uploadQueue = uploadQueue.then(() => uploadOne(file, mode, li, status));
  }
}

async function uploadOne(file, mode, li, status) {
  status.textContent = "Cleaning…";
  try {
    const q = new URLSearchParams({ name: file.name, mode });
    const res = await api(`/api/upload?${q}`, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: file });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `Upload failed (${res.status})`);
    const r = body.result;
    const [label, cls] = Badges[r.status] || [r.status, ""];
    status.textContent = label;
    status.className = `badge ${cls}`;
    const line = li.firstChild;
    if (r.status === "cleaned" || r.status === "partial") {
      line.append(el("a", { className: "button-link", href: `/api/download?id=${encodeURIComponent(body.id)}`, download: body.name }, "Download cleaned copy"));
    }
    if (r.status === "nothing-found") li.append(el("p", { className: "note" }, "No AI metadata found, so there's nothing to download: your file is already clean."));
    if (r.before && r.before.length) li.append(el("details", null, el("summary", null, mode === "all" ? "AI metadata that was found (all metadata was removed)" : "What was removed"), findingsTable(r.before)));
    for (const n of r.notes || []) li.append(el("p", { className: "note" }, n));
    if (r.error) li.append(el("p", { className: "err" }, r.error));
  } catch (err) {
    status.textContent = "Error";
    status.className = "badge bad";
    if (!(err instanceof NotSignedIn)) li.append(el("p", { className: "err" }, err instanceof TypeError ? "Couldn't read this item. Folders can't be dropped here: use the first tab for folders." : err.message));
  }
}

function setupDrop() {
  const drop = $("drop");
  const input = $("file-input");
  input.addEventListener("change", () => {
    queueUploads([...input.files]);
    input.value = "";
  });
  for (const ev of ["dragenter", "dragover"]) {
    drop.addEventListener(ev, (e) => {
      e.preventDefault();
      drop.classList.add("over");
    });
  }
  for (const ev of ["dragleave", "drop"]) drop.addEventListener(ev, () => drop.classList.remove("over"));
  drop.addEventListener("drop", (e) => {
    e.preventDefault();
    queueUploads([...e.dataTransfer.files]);
  });
  // A file dropped anywhere else would make the browser open it and leave the page.
  window.addEventListener("dragover", (e) => e.preventDefault());
  window.addEventListener("drop", (e) => e.preventDefault());
}

// ---------- start ----------

async function main() {
  setupTabs();
  setupChoosing();
  setupBrowser();
  setupDrop();
  $("act-scan").addEventListener("click", doScan);
  $("act-clean").addEventListener("click", () => doChange("clean"));
  $("act-strip").addEventListener("click", () => doChange("strip"));
  $("act-restore").addEventListener("click", () => doChange("restore"));
  $("cancel").addEventListener("click", () => job && job.controller.abort());
  $("filters").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-filter]");
    if (b) setFilter(b.dataset.filter);
  });
  try {
    info = await apiJson("/api/info");
    setupOptions();
  } catch (err) {
    if (!(err instanceof NotSignedIn)) {
      $("signin").textContent = `Couldn't start: ${err.message}`;
      $("signin").hidden = false;
    }
  }
}

main();
