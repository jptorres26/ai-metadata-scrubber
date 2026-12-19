import assert from "node:assert/strict";
import { test } from "node:test";
import { buildExiftoolConfig } from "../dist/exiftoolConfig.js";
import {
  BuiltinRules,
  compileRule,
  globToRegExp,
  matchTags,
  mergeOptions,
  parseKey,
  toTagValues,
  validateOptions,
} from "../dist/index.js";

const rules = BuiltinRules.map(compileRule);
const scan = (raw: Record<string, unknown>) => matchTags(toTagValues(raw), rules);

test("parseKey splits -G0:1 keys", () => {
  assert.deepEqual(parseKey("EXIF:IFD0:Software"), { key: "EXIF:IFD0:Software", family0: "EXIF", family1: "IFD0", name: "Software" });
  assert.deepEqual(parseKey("PNG:Parameters"), { key: "PNG:Parameters", family0: "PNG", family1: "PNG", name: "Parameters" });
});

test("file/system/composite groups are ignored", () => {
  assert.equal(scan({ "File:System:FileName": "midjourney.png", "Composite:ImageSize": "1x1", SourceFile: "x" }).length, 0);
});

test("C2PA JUMBF tags collapse into one group-removal finding", () => {
  const f = scan({ "JUMBF:JUMDType": "x", "JUMBF:CBOR:Claim_generator": "Adobe Firefly", "JUMBF:CBOR:Title": "a" });
  assert.equal(f.length, 1);
  assert.equal(f[0]!.category, "c2pa");
  assert.equal(f[0]!.removal, "group");
  assert.equal(f[0]!.writeTag, "JUMBF:all");
  assert.equal(f[0]!.tagCount, 3);
});

test("IPTC DigitalSourceType: AI values match, camera values do not", () => {
  const ai = scan({ "XMP:XMP-iptcExt:DigitalSourceType": "http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia" });
  assert.equal(ai[0]?.category, "iptc-source");
  assert.equal(ai[0]?.writeTag, "XMP-iptcExt:DigitalSourceType");
  const camera = scan({ "XMP:XMP-iptcExt:DigitalSourceType": "http://cv.iptc.org/newscodes/digitalsourcetype/digitalCapture" });
  assert.equal(camera.length, 0);
});

test("generation parameters are high confidence and beat the generator rule", () => {
  const f = scan({ "PNG:Parameters": "cat\nSteps: 20, Sampler: Euler a, CFG scale: 7", "PNG:Comment": '{"prompt":"x","sampler":"k_euler"}' });
  assert.deepEqual(f.map((x) => [x.writeTag, x.category, x.confidence]), [
    ["PNG:Parameters", "gen-params", "high"],
    ["PNG:Comment", "gen-params", "high"],
  ]);
});

test("ComfyUI prompt/workflow chunks match by keyword", () => {
  const f = scan({ "PNG:Prompt": "{}", "PNG:Workflow": "{}" });
  assert.equal(f.length, 2);
  assert.ok(f.every((x) => x.ruleId === "gen-params-png-chunk"));
});

test("generator names in software fields match; ordinary software does not", () => {
  assert.equal(scan({ "EXIF:IFD0:Software": "Midjourney v6" })[0]?.category, "generator");
  assert.equal(scan({ "XMP:XMP-xmp:CreatorTool": "Adobe Firefly" })[0]?.category, "generator");
  assert.equal(scan({ "EXIF:IFD0:Software": "Adobe Photoshop 26.0" }).length, 0);
  assert.equal(scan({ "EXIF:IFD0:Software": "GIMP 2.10" }).length, 0);
  assert.equal(scan({ "EXIF:IFD0:Make": "Canon" }).length, 0);
});

test("AI label in a keyword list removes only that entry", () => {
  const f = scan({ "XMP:XMP-dc:Subject": ["AI generated", "castle"] });
  assert.equal(f[0]?.removal, "list-item");
  assert.deepEqual(f[0]?.matchedItems, ["AI generated"]);
});

test("AI label that is the whole value removes the tag", () => {
  const f = scan({ "XMP:XMP-dc:Subject": "AI generated" });
  assert.equal(f[0]?.removal, "tag");
});

test("glob matching", () => {
  assert.ok(globToRegExp("*.png").test("a/b/c.png"));
  assert.ok(!globToRegExp("*.png").test("a/b/c.jpg"));
  assert.ok(globToRegExp("**/node_modules/**").test("x/node_modules/y/z.png"));
  assert.ok(globToRegExp("photos/**/*.jpg").test("photos/2024/a.jpg"));
  assert.ok(globToRegExp("photos/**/*.jpg").test("photos/a.jpg"));
});

test("config validation and merge", () => {
  assert.throws(() => validateOptions({ minConfidence: "huge" as never }), /minConfidence/);
  assert.throws(() => validateOptions({ keep: ["ICC_Profile; rm"] }), /keep/);
  assert.throws(() => validateOptions({ backupSuffix: "../x" }), /backupSuffix/);
  assert.throws(
    () => validateOptions({ rules: [{ id: "r", category: "c", description: "", confidence: "high", match: { tag: "x" }, removal: "group" }] }),
    /removeGroup/,
  );
  const m = mergeOptions({ disableRules: ["a"], keep: ["X"] }, { disableRules: ["b"], keep: ["Y"] });
  assert.deepEqual(m.disableRules, ["a", "b"]);
  assert.deepEqual(m.keep, ["Y"]);
});

test("bad rule regex fails with the rule id", () => {
  assert.throws(
    () => compileRule({ id: "broken", category: "c", description: "", confidence: "low", match: { tag: "(" }, removal: "tag" }),
    /broken/,
  );
});

test("ExifTool config defines PNG keywords and rejects unsafe ones", () => {
  const cfg = buildExiftoolConfig({ prompt: "Prompt", "sd-metadata": "Sd-metadata" });
  assert.match(cfg, /'prompt' => \{ Name => 'Prompt' \}/);
  assert.match(cfg, /'sd-metadata' => \{ Name => 'Sd-metadata' \}/);
  assert.throws(() => buildExiftoolConfig({ "x'; system('id'); '": "X" }), /Invalid PNG keyword/);
  assert.throws(() => buildExiftoolConfig({ ok: "Bad Name" }), /Invalid ExifTool tag name/);
});

test("globs are case-insensitive so phone exports like IMG_1.JPG match *.jpg", () => {
  assert.ok(globToRegExp("*.jpg").test("DCIM/IMG_1.JPG"));
});
