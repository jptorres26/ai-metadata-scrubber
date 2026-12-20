import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { judgeOfficeStructure, readOfficeStructure } from "../dist/office.js";
import { BuiltinRules, compileRule, matchTags, Scrubber, toTagValues } from "../dist/index.js";
import { DocxShapes, makePng, put, tempDir } from "./helpers.js";

let dir: string;
let scrubber: Scrubber;
before(async () => {
  dir = await tempDir();
  scrubber = await Scrubber.create();
});
after(() => scrubber.end());

async function verdict(shape: keyof typeof DocxShapes) {
  const s = await readOfficeStructure(await put(dir, `${shape}.docx`, DocxShapes[shape]()));
  assert.ok(s, "readable ZIP");
  return judgeOfficeStructure(s);
}

test("office: a script-built report (empty properties, odd part order) is flagged with plain reasons", async () => {
  const v = await verdict("script");
  assert.equal(v.builtByProgram, true);
  assert.ok(v.reasons.some((r) => /no application name/.test(r)));
  assert.ok(v.reasons.some((r) => /completely empty/.test(r)));
  assert.ok(v.reasons.some((r) => /first part stored is "_rels\/\.rels"/.test(r)));
});

test("office: files saved by Word or LibreOffice are not flagged", async () => {
  assert.equal((await verdict("word")).builtByProgram, false);
  assert.equal((await verdict("libreoffice")).builtByProgram, false);
});

test("office: a code library named in the properties is flagged even when the layout copies Word", async () => {
  const v = await verdict("pythonDocx");
  assert.equal(v.builtByProgram, true);
  assert.match(v.reasons.join(" "), /python-docx/);
});

test("office: the scan reports it as a low-confidence office-build finding that can't be removed", async () => {
  const file = await put(dir, "report.docx", DocxShapes.script());
  const r = await scrubber.scanFile(file);
  const f = r.findings.find((x) => x.ruleId === "office-built-by-program");
  assert.ok(f, JSON.stringify(r));
  assert.equal(f.category, "office-build");
  assert.equal(f.confidence, "low");
  assert.equal(f.removal, "none");
  assert.ok(r.notes.some((n) => /Save As/.test(n)));
  const word = await scrubber.scanFile(await put(dir, "word.docx", DocxShapes.word()));
  assert.ok(!word.findings.some((x) => x.ruleId === "office-built-by-program"));
});

test("office: the check follows category, confidence and disable-rule options", async () => {
  const file = await put(dir, "report2.docx", DocxShapes.script());
  for (const opts of [{ categories: ["c2pa"] }, { minConfidence: "medium" as const }, { disableRules: ["office-built-by-program"] }]) {
    const s = await Scrubber.create(opts);
    try {
      const r = await s.scanFile(file);
      assert.ok(!r.findings.some((x) => x.ruleId === "office-built-by-program"), JSON.stringify(opts));
    } finally {
      await s.end();
    }
  }
});

test("office: a damaged or non-ZIP file is ignored, not an error", async () => {
  assert.equal(await readOfficeStructure(await put(dir, "junk.docx", Buffer.from("not a zip at all, just text"))), undefined);
});

// ---- code-built: files written by code libraries ----

const codeRules = BuiltinRules.filter((r) => r.category === "code-built").map(compileRule);
const hits = (tags: Record<string, unknown>) => matchTags(toTagValues(tags), codeRules).map((f) => f.ruleId);

test("code-built: chart, PDF and image libraries are flagged in software fields", () => {
  assert.deepEqual(hits({ "PNG:PNG:Software": "Matplotlib version3.11.2, https://matplotlib.org/" }), ["code-library"]);
  assert.deepEqual(hits({ "PDF:PDF:Producer": "ReportLab PDF Library - (opensource)" }), ["code-library"]);
  assert.deepEqual(hits({ "PDF:PDF:Creator": "Mozilla/5.0 (X11; Linux x86_64) HeadlessChrome/120.0" }), ["code-library"]);
  assert.deepEqual(hits({ "PDF:PDF:Producer": "iText® 7.1.16 ©2000-2021 iText Group NV" }), ["code-library-server"]);
  assert.deepEqual(hits({ "File:Comment": "CREATOR: gd-jpeg v1.0 (using IJG JPEG v80), quality = 90" }), []); // File group is ignored
  assert.deepEqual(hits({ "JPEG:JPEG:Comment": "CREATOR: gd-jpeg v1.0 (using IJG JPEG v80), quality = 90" }), ["code-library-comment"]);
});

test("code-built: ordinary apps and ordinary words are not flagged", () => {
  assert.deepEqual(hits({ "EXIF:IFD0:Software": "Adobe Photoshop 25.0 (Macintosh)" }), []);
  assert.deepEqual(hits({ "PDF:PDF:Producer": "Skia/PDF m120" }), []);
  assert.deepEqual(hits({ "PDF:PDF:Producer": "macOS Version 14.2 (Build 23C64) Quartz PDFContext" }), []);
  assert.deepEqual(hits({ "XMP:XMP-dc:Description": "A cat asleep on a pillow" }), []);
  assert.deepEqual(hits({ "JPEG:JPEG:Comment": "Notes from the playwright's workshop" }), []);
});

test("code-built: clean removes the library name from a Matplotlib chart", async () => {
  const file = await put(dir, "chart.png", makePng({ Software: "Matplotlib version3.11.2, https://matplotlib.org/", Title: "Sales" }));
  const before = await scrubber.scanFile(file);
  assert.ok(before.findings.some((f) => f.ruleId === "code-library"), JSON.stringify(before.findings));
  const r = await scrubber.cleanFile(file);
  assert.equal(r.status, "cleaned", JSON.stringify(r));
  const after = await scrubber.scanFile(file);
  assert.equal(after.findings.length, 0);
});
