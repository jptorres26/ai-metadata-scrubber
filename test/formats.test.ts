import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { promisify } from "node:util";
import { csvCell, toCsv, toHtml } from "../dist/evidence.js";
import { ffmpegStrip, findFfmpeg } from "../dist/formats/ffmpeg.js";
import { finalTrailerRefs } from "../dist/formats/pdf.js";
import { editSection, emptyRoot, removeBlocks } from "../dist/formats/xml.js";
import { buildZip, entryData, findEntry, parseZip, ZipError } from "../dist/formats/zip.js";
import { BuiltinRules, compileRule, matchTags, Scrubber, toTagValues } from "../dist/index.js";
import { makePng, makeZip, put, sha256, tempDir } from "./helpers.js";

const run = promisify(execFile);
const rules = BuiltinRules.map(compileRule);
const ruleIds = (raw: Record<string, unknown>) => matchTags(toTagValues(raw), rules).map((f) => f.ruleId);

let dir: string;
let scrubber: Scrubber;
// Looked up now: test options (skip) are decided before the `before` hook runs.
const ffmpeg = await findFfmpeg();
before(async () => {
  dir = await tempDir();
  scrubber = await Scrubber.create();
});
after(async () => {
  await scrubber.end();
  await rm(dir, { recursive: true, force: true });
});

const noFfmpeg = () => (ffmpeg ? false : "ffmpeg is not installed");

// ---------- rules ----------

test("rules: new AI fields and labels are recognised", () => {
  assert.ok(ruleIds({ "XMP:XMP-iptcExt:AISystemUsed": "Firefly Image 3" }).includes("iptc-ai-system"));
  assert.ok(ruleIds({ "XMP:XMP-xyz:AIGC": '{"Label":"1","ContentProducer":"001191"}' }).length > 0);
  assert.ok(ruleIds({ "Vorbis:Vorbis:Comment": "Made with Suno" }).length > 0);
  assert.ok(ruleIds({ "XML:XML:AI_Generator": "gpt-4o" }).includes("ai-named-field"));
  // Ordinary metadata stays quiet.
  assert.deepEqual(ruleIds({ "EXIF:IFD0:Software": "Adobe Lightroom Classic 13.1", "XMP:XMP-dc:Description": "Sunset over the bay" }), []);
});

// ---------- ZIP rewriter ----------

test("zip: rebuilding keeps every entry's bytes, order and names", () => {
  const src = makeZip([["a.txt", "hello"], ["dir/b.xml", "<x/>"], ["c.bin", "\u0001\u0002"]], true);
  const zip = parseZip(src);
  const out = parseZip(buildZip(zip));
  assert.deepEqual(out.entries.map((e) => e.name), ["a.txt", "dir/b.xml", "c.bin"]);
  assert.equal(entryData(findEntry(out, "dir/b.xml")!).toString(), "<x/>");
});

test("zip: encrypted entries are refused, not rewritten", () => {
  const src = makeZip([["a.txt", "hello"]], true);
  // Set the "encrypted" flag on the central directory entry.
  const cd = src.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  src.writeUInt16LE(1, cd + 8);
  assert.throws(() => parseZip(src), ZipError);
});

// ---------- Office / OpenDocument / EPUB ----------

const CT =
  '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/>' +
  '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
  '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
  '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>' +
  '<Override PartName="/docProps/custom.xml" ContentType="application/vnd.openxmlformats-officedocument.custom-properties+xml"/></Types>';
const Rels =
  '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
  '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>' +
  '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>' +
  '<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/custom-properties" Target="docProps/custom.xml"/></Relationships>';
const Body =
  '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Hello</w:t></w:r></w:p></w:body></w:document>';
const Core =
  '<?xml version="1.0" encoding="UTF-8"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" ' +
  'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
  "<dc:title>Quarterly report</dc:title><dc:creator>ChatGPT</dc:creator><dc:description>Generated by AI with ChatGPT</dc:description>" +
  '<dcterms:created xsi:type="dcterms:W3CDTF">2026-11-30T13:36:00Z</dcterms:created></cp:coreProperties>';
const App =
  '<?xml version="1.0" encoding="UTF-8"?><Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" ' +
  'xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><Application>OpenAI ChatGPT</Application><Pages>1</Pages></Properties>';
const Custom =
  '<?xml version="1.0" encoding="UTF-8"?><Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" ' +
  'xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">' +
  '<property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="2" name="Project"><vt:lpwstr>Alpha</vt:lpwstr></property>' +
  '<property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="3" name="AI_Generator"><vt:lpwstr>gpt-4o</vt:lpwstr></property></Properties>';
const aiDocx = () =>
  makeZip([["[Content_Types].xml", CT], ["_rels/.rels", Rels], ["word/document.xml", Body], ["docProps/core.xml", Core], ["docProps/app.xml", App], ["docProps/custom.xml", Custom]], false);

test("docx: AI properties are found and removed; unrelated ones and the text stay", async () => {
  const file = await put(dir, "ai.docx", aiDocx());
  const s = await scrubber.scanFile(file);
  const tags = s.findings.map((f) => f.preview).join(" | ");
  assert.match(tags, /ChatGPT/);
  assert.match(tags, /gpt-4o/);
  const r = await scrubber.cleanFile(file, { backup: false });
  assert.equal(r.status, "cleaned", JSON.stringify(r));
  const zip = parseZip(await readFile(file));
  const core = entryData(findEntry(zip, "docProps/core.xml")!).toString();
  const custom = entryData(findEntry(zip, "docProps/custom.xml")!).toString();
  assert.doesNotMatch(core, /ChatGPT/);
  assert.match(core, /Quarterly report/);
  assert.doesNotMatch(custom, /gpt-4o/);
  assert.match(custom, /name="Project"><vt:lpwstr>Alpha/);
  assert.equal(entryData(findEntry(zip, "word/document.xml")!).toString(), Body);
});

test("docx: a password-protected file is 'not fully checked' and left alone", async () => {
  // An encrypted .docx is an OLE compound file, not a ZIP.
  const ole = Buffer.concat([Buffer.from("d0cf11e0a1b11ae1", "hex"), Buffer.alloc(504)]);
  const file = await put(dir, "secret.docx", ole);
  const s = await scrubber.scanFile(file);
  assert.equal(s.findings.length, 0);
  assert.match(s.incomplete ?? "", /password-protected/);
  const h = await sha256(file);
  const r = await scrubber.cleanFile(file, { backup: false });
  assert.equal(r.status, "skipped");
  assert.equal(await sha256(file), h);
});

test("odt and epub: generator metadata is removed and required EPUB fields are kept", async () => {
  const meta =
    '<?xml version="1.0" encoding="UTF-8"?><office:document-meta xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" ' +
    'xmlns:meta="urn:oasis:names:tc:opendocument:xmlns:meta:1.0" xmlns:dc="http://purl.org/dc/elements/1.1/" office:version="1.3"><office:meta>' +
    "<meta:generator>Jasper AI</meta:generator><dc:title>Notes</dc:title>" +
    '<meta:user-defined meta:name="ai_generator">claude-sonnet</meta:user-defined></office:meta></office:document-meta>';
  const odt = makeZip([["mimetype", "application/vnd.oasis.opendocument.text"], ["meta.xml", meta], ["content.xml", "<x/>"]], true);
  const odtFile = await put(dir, "a.odt", odt);
  assert.equal((await scrubber.cleanFile(odtFile, { backup: false })).status, "cleaned");
  const odtMeta = entryData(findEntry(parseZip(await readFile(odtFile)), "meta.xml")!).toString();
  assert.doesNotMatch(odtMeta, /Jasper|claude/);
  assert.match(odtMeta, /<dc:title>Notes<\/dc:title>/);

  const opf =
    '<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/">' +
    '<dc:identifier id="id">urn:uuid:1</dc:identifier><dc:title>Book</dc:title><dc:language>en</dc:language>' +
    '<dc:creator>Sudowrite AI</dc:creator><meta name="generator" content="Sudowrite AI"/><meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>' +
    "</metadata><manifest/><spine/></package>";
  const container =
    '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles>' +
    '<rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>';
  const epub = makeZip([["mimetype", "application/epub+zip"], ["META-INF/container.xml", container], ["OEBPS/content.opf", opf]], true);
  const epubFile = await put(dir, "a.epub", epub);
  assert.equal((await scrubber.cleanFile(epubFile, { backup: false })).status, "cleaned");
  const out = entryData(findEntry(parseZip(await readFile(epubFile)), "OEBPS/content.opf")!).toString();
  assert.doesNotMatch(out, /Sudowrite/);
  for (const keep of ["dc:identifier", "dc:title", "dc:language", "dcterms:modified"]) assert.match(out, new RegExp(keep));
});

// ---------- SVG / HTML ----------

test("svg and html: AI comments, generator tags and XMP are removed; the drawing and page stay", async () => {
  const svg =
    '<?xml version="1.0"?>\n<!-- Generator: Midjourney v6 -->\n<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4">' +
    '<metadata><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
    '<rdf:Description xmlns:Iptc4xmpExt="http://iptc.org/std/Iptc4xmpExt/2008-02-29/" ' +
    'Iptc4xmpExt:DigitalSourceType="http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia"/></rdf:RDF></x:xmpmeta></metadata>' +
    '<rect width="4" height="4" fill="red"/></svg>\n';
  const svgFile = await put(dir, "a.svg", Buffer.from(svg));
  assert.ok((await scrubber.scanFile(svgFile)).findings.length >= 2);
  assert.equal((await scrubber.cleanFile(svgFile, { backup: false })).status, "cleaned");
  const svgOut = await readFile(svgFile, "utf8");
  assert.doesNotMatch(svgOut, /Midjourney|trainedAlgorithmicMedia/);
  assert.match(svgOut, /<rect width="4" height="4" fill="red"\/>/);

  const html =
    '<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="generator" content="Lovable"><title>Shop</title>' +
    "<!-- Built with v0 by Vercel --></head><body><p>Hi</p></body></html>";
  const htmlFile = await put(dir, "a.html", Buffer.from(html));
  assert.equal((await scrubber.cleanFile(htmlFile, { backup: false })).status, "cleaned");
  const htmlOut = await readFile(htmlFile, "utf8");
  assert.doesNotMatch(htmlOut, /Lovable|v0 by Vercel/);
  assert.match(htmlOut, /<title>Shop<\/title>/);
  assert.match(htmlOut, /<p>Hi<\/p>/);
});

// ---------- ZIP archives ----------

test("zip archive: members are checked and cleaned inside the archive", async () => {
  const png = makePng({ parameters: "a cat, Steps: 20, Sampler: Euler a, CFG scale: 7, Seed: 1" });
  const zipFile = await put(dir, "bundle.zip", makeZip([["notes.txt", "plain text"], ["img/cat.png", png.toString("latin1")]], true));
  // makeZip stores strings as UTF-8: write the PNG bytes properly instead.
  const zip = parseZip(await readFile(zipFile));
  const { setEntryData } = await import("../dist/formats/zip.js");
  setEntryData(findEntry(zip, "img/cat.png")!, png);
  await writeFile(zipFile, buildZip(zip));

  const s = await scrubber.scanFile(zipFile);
  assert.ok(s.findings.some((f) => f.key.startsWith("ZIP:img/cat.png")), JSON.stringify(s.findings.map((f) => f.key)));
  const r = await scrubber.cleanFile(zipFile, { backup: false });
  assert.equal(r.status, "cleaned", JSON.stringify(r));
  const out = parseZip(await readFile(zipFile));
  assert.equal(entryData(findEntry(out, "notes.txt")!).toString(), "plain text");
  assert.doesNotMatch(entryData(findEntry(out, "img/cat.png")!).toString("latin1"), /Sampler/);
});

// ---------- PDF ----------

async function makePdf(file: string, creator: string): Promise<void> {
  const { PDFDocument } = await import("@cantoo/pdf-lib");
  const doc = await PDFDocument.create();
  doc.addPage([200, 200]).drawText("Hello", { x: 20, y: 100 });
  doc.setCreator(creator);
  doc.setProducer(creator);
  doc.setTitle("Plain title");
  await writeFile(file, await doc.save({ useObjectStreams: false }));
}

test("pdf: removed metadata is not left recoverable, and does not come back after the rewrite", async () => {
  const file = join(dir, "ai.pdf");
  await makePdf(file, "Midjourney");
  const r = await scrubber.cleanFile(file, { backup: false });
  assert.equal(r.status, "cleaned", JSON.stringify(r));
  const bytes = await readFile(file, "latin1");
  // ExifTool alone only hides old values behind an incremental update; the rewrite drops them.
  assert.ok(!bytes.includes("Midjourney"), "old value still inside the file");
  assert.equal((await scrubber.scanFile(file)).findings.length, 0);
  const { PDFDocument } = await import("@cantoo/pdf-lib");
  assert.equal((await PDFDocument.load(await readFile(file))).getPageCount(), 1);
});

test("pdf: the final trailer is read even after ExifTool's update comment", () => {
  const pdf = Buffer.from(
    "%PDF-1.4\n1 0 obj<<>>endobj\nxref\n0 1\n0000000000 65535 f \ntrailer\n<</Size 5/Root 1 0 R/Info 2 0 R>>\nstartxref\n9\n%%EOF\n" +
      "5 0 obj<<>>endobj\nxref\n0 1\n0000000000 65535 f \ntrailer\n<</Size 6/Root 1 0 R/Info 5 0 R/Prev 9>>\n%EndExifToolUpdate 200\nstartxref\n" +
      "999\n%%EOF\n",
  );
  // Point the last startxref at the second xref.
  const second = pdf.indexOf("xref", pdf.indexOf("5 0 obj"));
  const fixed = Buffer.from(pdf.toString("latin1").replace("999", String(second)), "latin1");
  assert.deepEqual(finalTrailerRefs(fixed)?.info, [5, 0]);
});

// ---------- audio / video (needs ffmpeg to make the samples) ----------

const media: [ext: string, args: string[]][] = [
  ["mp3", ["-f", "lavfi", "-i", "sine=d=0.3", "-id3v2_version", "3"]],
  ["flac", ["-f", "lavfi", "-i", "sine=d=0.3"]],
  ["ogg", ["-f", "lavfi", "-i", "sine=d=0.3", "-c:a", "libvorbis"]],
  ["opus", ["-f", "lavfi", "-i", "sine=d=0.3", "-c:a", "libopus"]],
  ["wav", ["-f", "lavfi", "-i", "sine=d=0.3"]],
  ["mkv", ["-f", "lavfi", "-i", "testsrc=d=0.2:s=32x32:r=5", "-c:v", "ffv1"]],
  ["avi", ["-f", "lavfi", "-i", "testsrc=d=0.2:s=32x32:r=5", "-c:v", "mjpeg"]],
];

for (const [ext, args] of media) {
  test(`${ext}: AI tags are removed and the audio/video stream is untouched`, { skip: noFfmpeg() }, async (t) => {
    const file = join(dir, `sample.${ext}`);
    try {
      await run(ffmpeg!, ["-v", "error", "-y", ...args, "-metadata", "title=Keep me", "-metadata", "comment=Made with Suno", "-metadata", "encoded_by=Suno v4", file]);
    } catch (err) {
      t.skip(`this ffmpeg can't write ${ext}: ${(err as Error).message.split("\n")[0]}`);
      return;
    }
    const md5 = async () => (await run(ffmpeg!, ["-v", "error", "-i", file, "-map", "0", "-f", "md5", "-"])).stdout.trim();
    const before = await md5();
    const s = await scrubber.scanFile(file);
    assert.ok(s.findings.length > 0, `nothing found in ${ext}`);
    const r = await scrubber.cleanFile(file, { backup: false });
    assert.equal(r.status, "cleaned", JSON.stringify({ ...r, before: undefined }));
    assert.equal(await md5(), before, "decoded media changed");
    assert.doesNotMatch(await readFile(file, "latin1"), /Suno/);
  });
}

test("ffmpeg: a file name that looks like an ffmpeg protocol is read as a plain file", { skip: process.platform === "win32" ? "':' is not allowed in Windows file names" : noFfmpeg() }, async () => {
  const sub = join(dir, "proto");
  await mkdir(sub);
  // "concat:other.ogg" would make ffmpeg read other.ogg instead of this file.
  await run(ffmpeg!, ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=f=440:d=0.3", "-metadata", "comment=Made with Suno", join(sub, "concat:other.ogg")]);
  await run(ffmpeg!, ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=f=880:d=0.3", join(sub, "other.ogg")]);
  const md5 = async (f: string) => (await run(ffmpeg!, ["-v", "error", "-i", `file:${f}`, "-map", "0", "-f", "md5", "-"])).stdout.trim();
  const before = await md5(join(sub, "concat:other.ogg"));
  const otherBefore = await sha256(join(sub, "other.ogg"));
  const cwd = process.cwd();
  process.chdir(sub);
  try {
    await ffmpegStrip("concat:other.ogg", ffmpeg!);
  } finally {
    process.chdir(cwd);
  }
  assert.equal(await md5(join(sub, "concat:other.ogg")), before, "the file now holds other.ogg's audio");
  assert.equal(await sha256(join(sub, "other.ogg")), otherBefore);
  assert.doesNotMatch(await readFile(join(sub, "concat:other.ogg"), "latin1"), /Suno/);
});

// ---------- evidence report ----------

test("report: spreadsheet formulas in metadata stay text, and HTML is escaped", () => {
  assert.equal(csvCell("=HYPERLINK(\"http://x\")"), `"'=HYPERLINK(""http://x"")"`);
  assert.equal(csvCell("+1"), "'+1");
  assert.equal(csvCell("@SUM(A1)"), "'@SUM(A1)");
  assert.equal(csvCell("a,b"), '"a,b"');
  assert.equal(csvCell("plain"), "plain");
  const entry = {
    file: "/x/<img src=x onerror=alert(1)>.png",
    command: "clean" as const,
    status: "cleaned",
    startedAt: "t0",
    finishedAt: "t1",
    sha256Before: "a".repeat(64),
    sha256After: "b".repeat(64),
    findings: [{ ruleId: "r", category: "generator", confidence: "high" as const, description: "", key: "PNG:Software", writeTag: "PNG:Software", preview: "<script>x</script>", removal: "tag" as const }],
    remaining: [],
    notes: [],
  };
  const html = toHtml({ tool: "aiscrub", toolVersion: "0", command: "clean", options: {}, createdAt: "now" }, [entry]);
  assert.doesNotMatch(html, /<script>|<img src=x/);
  assert.match(html, /&lt;script&gt;/);
  const csv = toCsv([entry]);
  assert.match(csv, /,removed,/);
  assert.ok(csv.includes("a".repeat(64)) && csv.includes("b".repeat(64)));
});

test("report: the CLI writes a report with before/after fingerprints", async () => {
  const sub = join(dir, "cli-report");
  await (await import("node:fs/promises")).mkdir(sub);
  const f = await put(sub, "ai.png", makePng({ Software: "Midjourney" }));
  const before = await sha256(f);
  const { runCli } = await import("../dist/run.js");
  const out = join(dir, "report.json");
  const code = await runCli(["clean", "--json", "--report", out, sub]);
  assert.equal(code, 0);
  const rep = JSON.parse(await readFile(out, "utf8"));
  assert.equal(rep.files.length, 1);
  assert.equal(rep.files[0].sha256Before, before);
  assert.equal(rep.files[0].sha256After, await sha256(f));
  assert.notEqual(rep.files[0].sha256Before, rep.files[0].sha256After);
  assert.deepEqual((await readdir(sub)).sort(), ["ai.png", "ai.png.aiscrub.bak"]);
});

test("duplicate tags (ExifTool family 4 'CopyN') keep their real group and tag", async () => {
  const { parseKey } = await import("../dist/index.js");
  const k = parseKey("XMP:XMP-dc:Copy1:Description");
  assert.equal(k.family1, "XMP-dc");
  assert.equal(k.name, "Description");
});

test("strip-all of a program-built docx is 'cleaned': the build hint is not removable metadata", async () => {
  const { DocxShapes } = await import("./helpers.js");
  const file = await put(dir, "script.docx", DocxShapes.script());
  const r = await scrubber.cleanFile(file, { stripAll: true, backup: false });
  assert.equal(r.status, "cleaned", JSON.stringify(r));
  assert.ok(r.remaining.every((f) => f.removal === "none"));
  assert.ok(r.notes.some((n) => /not removable metadata/.test(n)));
});

test("fragmented mp4: ExifTool can't write it, so ffmpeg rewrites it with the streams unchanged", { skip: noFfmpeg() }, async () => {
  const file = join(dir, "frag.mp4");
  await run(ffmpeg!, ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=d=0.5:s=32x32:r=10", "-c:v", "mpeg4", "-metadata", "comment=Made with Sora", "-movflags", "frag_keyframe+empty_moov", file]);
  const md5 = async () => (await run(ffmpeg!, ["-v", "error", "-i", file, "-map", "0", "-f", "md5", "-"])).stdout.trim();
  const before = await md5();
  assert.ok((await scrubber.scanFile(file)).findings.length > 0);
  const r = await scrubber.cleanFile(file, { backup: false });
  assert.equal(r.status, "cleaned", JSON.stringify({ ...r, before: undefined }));
  assert.ok(r.notes.some((n) => /fragments/.test(n)));
  assert.equal(await md5(), before);
});

// ---------- XML helpers (crafted input must not stall them) ----------

test("xml: removeBlocks, editSection and emptyRoot keep their results", () => {
  const custom = '<Properties>\n  <property name="AI"><vt:lpwstr>Copilot</vt:lpwstr></property>\n  <property name="Keep"><vt:lpwstr>x</vt:lpwstr></property>\n</Properties>';
  const r = removeBlocks(custom, "property", (_inner, a) => a["name"] === "AI");
  assert.equal(r.removed, 1);
  assert.equal(r.xml, '<Properties>\n  <property name="Keep"><vt:lpwstr>x</vt:lpwstr></property>\n</Properties>');
  // A self-closing tag is not a block, and is never paired with a later end tag.
  const selfClosing = '<r><property name="AI"/><keep>1</keep><property name="AI"><v>2</v></property></r>';
  assert.equal(removeBlocks(selfClosing, "property", () => true).xml, '<r><property name="AI"/><keep>1</keep></r>');

  assert.equal(editSection('<p><opf:metadata id="m"><a>1</a></opf:metadata></p>', "(?:opf:)?metadata", () => ""), '<p><opf:metadata id="m"></opf:metadata></p>');
  assert.equal(editSection("<p><metadata/></p>", "(?:opf:)?metadata", () => "x"), "<p><metadata/></p>");

  assert.equal(emptyRoot('<?xml version="1.0"?>\n<!-- <x> --><r a="1"><b>2</b><c/></r>\n'), '<?xml version="1.0"?>\n<!-- <x> --><r a="1"></r>\n');
  assert.equal(emptyRoot("<?xml?><r/>"), "<?xml?><r/>");
  assert.equal(emptyRoot("<r><a>1</a>"), "<r><a>1</a>"); // no end tag: left alone
});

test("xml: crafted metadata parts are handled in linear time", () => {
  const n = 80_000;
  const cases: [string, () => unknown][] = [
    ["removeBlocks, self-closing tags", () => removeBlocks("<r>" + '<property a="1"/>'.repeat(n) + "</r>", "property", () => true)],
    ["removeBlocks, start tags only", () => removeBlocks("<rdf:li>".repeat(n), "rdf:li", () => true)],
    ["editSection, self-closing tags", () => editSection("<r>" + '<office:meta x="1"/>'.repeat(n) + "</r>", "office:meta", () => "")],
    ["editSection, start tags only", () => editSection("<metadata>".repeat(n), "metadata", () => "")],
    ["emptyRoot, unclosed start tags", () => emptyRoot("<a x>".repeat(n))],
  ];
  for (const [name, fn] of cases) {
    const t = performance.now();
    fn();
    // These took 10-26 s each before; linear code takes a few ms.
    assert.ok(performance.now() - t < 1000, `${name} took ${Math.round(performance.now() - t)} ms`);
  }
});

test("crafted files full of unclosed tags are scanned and cleaned in linear time", async (t) => {
  // SVG and HTML are read by our own code (ExifTool is quick on them): 3 MB of junk each, which took
  // one to several minutes before. Office files are dominated by ExifTool's own XML reading (several
  // seconds per MB, linear), so they get 300 KB; the parts our code reads are covered by the xml tests.
  const junk = (unit: string, size: number) => unit.repeat(Math.ceil(size / unit.length));
  const mb = 1_000_000;
  const files: [name: string, data: Buffer][] = [
    ["junk-comments.svg", Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><!-- Generator: Midjourney -->' + junk("<!-- ", 3 * mb) + "</svg>")],
    ["junk-metadata.svg", Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><!-- Generator: Midjourney -->' + junk("<metadata>", 3 * mb) + "</svg>")],
    ["junk-manifest.svg", Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><metadata>' + junk('<manifest xmlns="http://c2pa.org/manifest">', 3 * mb) + "</metadata></svg>")],
    ["junk-script.html", Buffer.from('<html><head><meta name="generator" content="Midjourney"></head>' + junk("<script ", 3 * mb) + "</html>")],
    ["junk-spaces.html", Buffer.from('<html><head><meta name="generator" content="Midjourney">' + junk(" ", 3 * mb) + "</head></html>")],
    ["junk-comment.png", makePng({ Comment: junk(" ", mb) + "x", Software: "Midjourney" })],
    ["junk-custom.docx", makeZip([["[Content_Types].xml", CT], ["_rels/.rels", Rels], ["word/document.xml", Body], ["docProps/core.xml", Core], ["docProps/app.xml", App],
      ["docProps/custom.xml", Custom.replace("</Properties>", junk("<property a='1'/>", 0.3 * mb) + "</Properties>")]], false)],
    ["junk-core.docx", makeZip([["[Content_Types].xml", CT], ["_rels/.rels", Rels], ["word/document.xml", Body], ["docProps/core.xml", Core + junk("<cp:coreProperties>", 0.3 * mb)], ["docProps/app.xml", App]], false)],
  ];
  for (const [name, data] of files) {
    const file = await put(dir, name, data);
    const start = performance.now();
    await scrubber.scanFile(file);
    await scrubber.cleanFile(file, { backup: false });
    await scrubber.cleanFile(file, { backup: false, stripAll: true });
    const ms = performance.now() - start;
    t.diagnostic(`${name}: ${Math.round(ms)} ms`);
    assert.ok(ms < 60_000, `${name}: ${Math.round(ms)} ms`);
  }
});
