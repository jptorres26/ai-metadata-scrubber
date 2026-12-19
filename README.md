# ai-metadata-scrubber (`aiscrub`)

`aiscrub` finds AI-generation metadata in any file ExifTool can read, and removes it in place after making a backup.
It is a command-line tool built on a TypeScript library, and it uses [`exiftool-vendored`](https://github.com/photostructure/exiftool-vendored.js), which bundles ExifTool.

## Easiest way: the menu

You don't need to know any commands. The menu asks questions one at a time, and pressing Enter on its own picks the suggested answer.

1. Install [Node.js](https://nodejs.org) version 22 or newer (one time only).
2. Download this project and unzip it. On GitHub: **Code → Download ZIP**.
3. Double-click the launcher for your system:
   - **Mac:** `aiscrub-menu.command`. The first time, macOS may say it can't be opened. Go to **System Settings → Privacy & Security**, scroll down and click **Open Anyway**. On macOS 14 and earlier, right-click the file, choose **Open**, then **Open** again.
   - **Windows:** `aiscrub-menu.cmd`. If Windows SmartScreen appears, click **More info → Run anyway**.

The first launch sets itself up, which takes about a minute and needs an internet connection. After that, the menu opens straight away.

From a terminal, the same menu opens with `aiscrub` on its own, with `aiscrub menu`, or with `npm run menu`.

```
What would you like to do?
  1) Check files for AI metadata  changes nothing
  2) Remove AI metadata  keeps everything else; backs up first
  3) Remove ALL metadata  keeps only rotation and colour profile
  4) Undo: put the original files back  from the backups
  5) Show what it looks for
  6) Quit
Choose 1-6 [Enter = 1]:
```

- **Choosing files:** when it asks which file or folder, drag it into the window and press Enter. You can add more than one.
- **Before anything changes:** it offers to back up each original first (on by default) and shows a preview. Files are only changed if you answer **y** to "Go ahead?".
- **Undoing:** menu option 4 puts the original files back.
- **Learning the commands:** every step prints the command it runs (`Running: aiscrub clean -r "…"`), so you can reuse it in a terminal later.
- **Quitting:** press Ctrl+C at any question.

## Setup (terminal)

Prerequisites: Node 22 or newer. On Linux and macOS, `perl` must be on the PATH (ExifTool is a Perl program). Windows uses the bundled `exiftool.exe`.

```bash
cd ai-metadata-scrubber
npm install
npm run build
npm link        # optional: puts `aiscrub` on your PATH
```

A global `npm i -g exiftool-vendored` doesn't help here. Node never loads global packages through `import`, so this project installs its own copy, and your global one stays as it is.

To check the setup, run `npm test`. It should end with `# pass 29` and `# fail 0`.

## What it detects

| Category | Confidence | What it finds | How it is removed |
|---|---|---|---|
| `c2pa` | high | C2PA / Content Credentials manifest (JUMBF box), XMP `Provenance` pointers | the whole `JUMBF` group |
| `iptc-source` | high | IPTC `DigitalSourceType` = trainedAlgorithmicMedia, compositeWithTrainedAlgorithmicMedia, algorithmicMedia, … | the tag |
| `gen-params` | high | Stable Diffusion / A1111 / Forge `parameters`, ComfyUI `prompt` + `workflow`, InvokeAI, NovelAI JSON, and "Steps:/Sampler:/CFG scale:" text in any field | the tag or PNG chunk |
| `generator` | medium | Software, CreatorTool, Producer, Encoder, Credit and similar fields naming an AI tool (Midjourney, DALL·E/OpenAI, Firefly, Imagen/Gemini, Flux, Sora, Runway, Suno, …) | the tag |
| `ai-labels` | low | free-text labels such as "AI generated" or "Made with AI" in captions, keywords or titles | only the matching keyword-list entries, or the whole tag |

Everything else stays: camera make and model, GPS, dates, copyright, colour profile, and keywords that don't match.

Run `aiscrub rules` to list the active rules.

## Use

```bash
aiscrub scan  -r ~/Pictures/export          # report only
aiscrub clean -r ~/Pictures/export --dry-run # print the exact ExifTool deletions, change nothing
aiscrub clean -r ~/Pictures/export           # back up each file, then clean it in place
aiscrub restore -r ~/Pictures/export         # put the originals back
```

Options:

- `-c, --category c2pa,gen-params` acts only on these categories.
- `--min-confidence high` acts only on definite AI metadata.
- `--include "*.png,*.jpg"` and `--exclude "drafts/**"` filter the files. Each takes a comma list or can be repeated, and matching ignores upper/lower case.
- `--strip-all` removes **all** metadata except `--keep` (default `Orientation,ICC_Profile`), whether or not AI metadata was found.
- `--json` gives machine-readable output.
- `--config file.json` loads a config file. Without it, `./aiscrub.config.json` is used if present; see `aiscrub.config.example.json`.

Exit codes:

- `0`: nothing found, or everything cleaned.
- `1`: findings exist (scan), or something could not be removed (clean).
- `2`: errors.

### What `clean` does to each file

1. Scans the file. If nothing matches, it leaves the file alone.
2. Copies it to `<name>.aiscrub.bak`, and never overwrites an existing backup. If a backup is already there, the file is **skipped** unless you pass `--force`, which keeps the older backup.
3. Records a SHA-256 of the image or media data only (ExifTool `ImageDataHash`).
4. Deletes only the matched tags, with `-overwrite_original -P`. The `-P` keeps the file's modification date.
5. Scans again and checks the image-data hash again. If the write failed, the file became unreadable, or the pixels changed, the original is put back from the backup automatically.

Backups stay until you delete them, or until you run `aiscrub restore --delete-backup`. Keep them until you've checked the results.

To undo, run `aiscrub restore <files|dirs> [-r]`. It renames each backup back into place, so the original returns byte for byte. Add `--delete-backup` to remove the backups afterwards.

`--no-backup` writes with no way back. It asks you to confirm, or needs `--yes` when there is no terminal to ask in.

## Limits (read these)

- **Watermarks in the content itself** (SynthID, Stable Signature, Meta Video Seal and the like) live in the pixels or audio, not in metadata. No metadata tool detects or removes them.
- **C2PA removal** works only in JPEG, PNG, WebP, GIF, TIFF-based files (including DNG and most raw formats) and QuickTime-based files (MP4, MOV, HEIC, AVIF). In PDF, SVG, WAV and AVI, ExifTool can detect C2PA but not delete it. These show up as *partly cleaned*.
- **Read-only formats** (WAV, MP3, FLAC, AVI, MKV, DOCX/XLSX/PPTX, SVG and others) are scan-only, and `clean` reports them as *skipped*. ExifTool writes these formats: `node -e "import('ai-metadata-scrubber').then(m=>m.writableExtensions()).then(s=>console.log([...s].join(' ')))"`.
- **PDF:** ExifTool saves edits as an incremental update. The cleaned PDF no longer *shows* the old values, but the bytes are still inside the file. In testing, the original UTF-16 `/Producer (ChatGPT)` survived a clean. To remove them for good, rewrite the PDF with a tool that drops old revisions, such as `qpdf in.pdf out.pdf`. That step is not automated or tested here.
- **Detection is pattern-based.** The `generator` and `ai-labels` rules can flag a real photo whose caption mentions an AI tool. Run `scan` first, or use `--min-confidence high`.
- **Repeated tags:** with `-a`, ExifTool can report a tag that appears twice in the same group only once. The re-scan after cleaning catches anything left behind.

## Library use

```ts
import { Scrubber } from "ai-metadata-scrubber";

const s = await Scrubber.create({ categories: ["c2pa", "iptc-source"], minConfidence: "high" });
try {
  for await (const file of s.files(["./export"], { recursive: true })) {
    const scan = await s.scanFile(file);
    if (scan.findings.length) console.log(await s.cleanFile(file, { dryRun: false }));
  }
} finally {
  await s.end(); // always: stops the ExifTool processes
}
```

## Custom rules

Rules match on three regular expressions:

- `group`: tested against `Family0:Family1`, for example `EXIF:IFD0`, `XMP:XMP-dc` or `PNG:PNG`.
- `tag`: tested against the bare tag name.
- `value` (optional): tested against the tag's value, or each entry of a list.

`removal` is `tag`, `group` (with `removeGroup`), `list-item` or `none`.

ExifTool reads unknown PNG text keywords but can only delete them once they are defined. Add yours under `pngKeywords`: the keyword maps to an ExifTool tag name, and the tool generates the ExifTool config for you.

## Layout

| Path | Role |
|---|---|
| `src/rules/builtin.ts` | detection rules and generator/keyword lists |
| `src/scan.ts` | turns ExifTool output into findings |
| `src/scrubber.ts` | scan, plan, backup, write, verify and roll back |
| `src/exiftoolConfig.ts` | ExifTool config for the PNG keywords |
| `src/capabilities.ts` | which formats are writable, C2PA support, format caveats |
| `src/run.ts` | the `aiscrub` command (argument parsing and output) |
| `src/menu.ts` | the step-by-step menu, which builds and runs `aiscrub` commands |
| `src/cli.ts` | entry point |
| `aiscrub-menu.command`, `aiscrub-menu.cmd` | double-click launchers (macOS, Windows) |
| `test/` | `node:test` suites |
| `test/fixtures/c2pa-CA.jpg` | Content Credentials sample from the [c2pa-rs](https://github.com/contentauth/c2pa-rs) test fixtures (MIT/Apache-2.0) |
