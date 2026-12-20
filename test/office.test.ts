import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { judgeOfficeStructure, readOfficeStructure } from "../dist/office.js";
import { Scrubber } from "../dist/index.js";
import { DocxShapes, put, tempDir } from "./helpers.js";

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
