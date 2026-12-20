# ai-metadata-scrubber (`aiscrub`)

`aiscrub` finds AI-generation metadata in any file ExifTool can read, and removes it in place after making a backup.
It is a command-line tool built on a TypeScript library, and it uses [`exiftool-vendored`](https://github.com/photostructure/exiftool-vendored.js), which bundles ExifTool.

## Easiest way: the web page

1. Install [Node.js](https://nodejs.org) version 22 or newer (one time only).
2. Download this project and unzip it. On GitHub: **Code → Download ZIP**.
3. Double-click the launcher for your system:
   - **Mac:** `aiscrub-ui.command`. The first time, macOS may say it can't be opened. Go to **System Settings → Privacy & Security**, scroll down and click **Open Anyway**. On macOS 14 and earlier, right-click the file, choose **Open**, then **Open** again.
   - **Windows:** `aiscrub-ui.cmd`. If Windows SmartScreen appears, click **More info → Run anyway**.

The first launch sets itself up, which takes about a minute and needs an internet connection. Then your browser opens the aiscrub page. Keep the small terminal window open while you use it; closing it stops aiscrub.

The page has two tabs:

- **Files on this computer** changes files where they are. Choose files or folders (paste a path or click **Browse…**), pick options, then **Check for AI metadata** (changes nothing), **Remove AI metadata…**, **Remove ALL metadata…** or **Undo: put originals back…**. Removing always shows a preview first, and nothing changes until you click **Yes, change these files**. Backups are on by default.
- **Clean a copy (drag & drop)** leaves your files alone. Drop files on the page and download the cleaned copies.

**Updating:** run `git pull` in the project folder (or download the ZIP again), then double-click the launcher as usual. It rebuilds on every start and reinstalls packages when they changed, so you never run an old version. From a terminal instead, run `npm install` and `npm run build` after pulling.

From a terminal: `aiscrub ui` (add `--port 8123` for a fixed port, `--no-open` to not open the browser).

The page runs only on your own computer (`127.0.0.1`) and nothing is uploaded to the internet. It is locked to the browser that opened the address printed in the terminal: other websites and other programs' pages can't use it.

## Also easy: the terminal menu

If you prefer a terminal window to a browser, the menu asks questions one at a time, and pressing Enter on its own picks the suggested answer.

1. Steps 1 and 2 above.
2. Double-click `aiscrub-menu.command` (Mac) or `aiscrub-menu.cmd` (Windows). The same first-run notes as above apply.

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

To check Word, Excel, PowerPoint, OpenDocument and other ZIP-based files, ExifTool also needs the Perl module Archive::Zip. Check with `perl -MArchive::Zip -e 'print "ok\n"'`; if it isn't there, install it with `sudo cpan Archive::Zip` (Debian/Ubuntu: `sudo apt install libarchive-zip-perl`). Without it, aiscrub reports those files as unreadable instead of clean.

```bash
cd ai-metadata-scrubber
npm install
npm run build
npm link        # optional: puts `aiscrub` on your PATH
```

A global `npm i -g exiftool-vendored` doesn't help here. Node never loads global packages through `import`, so this project installs its own copy, and your global one stays as it is.

To check the setup, run `npm test`. It should end with `# pass 58` and `# fail 0` (one more test is skipped when run as root).

## What it detects

| Category | Confidence | What it finds | How it is removed |
|---|---|---|---|
| `c2pa` | high | C2PA / Content Credentials manifest (JUMBF box), XMP `Provenance` pointers | the whole `JUMBF` group |
| `iptc-source` | high | IPTC `DigitalSourceType` = trainedAlgorithmicMedia, compositeWithTrainedAlgorithmicMedia, algorithmicMedia, … | the tag |
| `gen-params` | high | Stable Diffusion / A1111 / Forge `parameters`, ComfyUI `prompt` + `workflow`, InvokeAI, NovelAI JSON, and "Steps:/Sampler:/CFG scale:" text in any field | the tag or PNG chunk |
| `generator` | medium | Software, CreatorTool, Producer, Encoder, Credit and similar fields naming an AI tool (Midjourney, DALL·E/OpenAI, Firefly, Imagen/Gemini, Flux, Sora, Runway, Suno, …) | the tag |
| `ai-labels` | low | free-text labels such as "AI generated" or "Made with AI" in captions, keywords or titles | only the matching keyword-list entries, or the whole tag |
| `code-built` | low | Software, Producer and Creator fields naming a code library. Two groups: libraries AI chat tools use to write charts, PDFs, images and Office files (Matplotlib, ReportLab, Plotly, fpdf, jsPDF, pdf-lib, HeadlessChrome, python-docx, …), and server-side generators (iText, TCPDF, mPDF, PDFsharp, …). Each finding says which group it is from | the tag |
| `office-build` | low | Word, Excel and PowerPoint files built by a program rather than saved by an office app, which is how AI chat tools hand out documents. It reads the file's structure: a code library named in the properties (python-docx, openpyxl, python-pptx, PptxGenJS, the `docx` npm package, …), no application name, completely empty properties, or a part order and timestamps Microsoft Office doesn't write | not removable here: open the file in Word, Excel or PowerPoint and use **Save As** |

Everything else stays: camera make and model, GPS, dates, copyright, colour profile, and keywords that don't match.

Every check is on by default. Narrow it with `--category`, `--min-confidence` or `--disable-rule`.

Run `aiscrub rules` to list the active rules.

## Use

```bash
aiscrub scan  ~/Pictures/export             # report only (subfolders included; --no-recursive for the top level only)
aiscrub clean ~/Pictures/export --dry-run    # print the exact ExifTool deletions, change nothing
aiscrub clean ~/Pictures/export              # back up each file, then clean it in place
aiscrub restore ~/Pictures/export            # put the originals back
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

To undo, run `aiscrub restore <files|dirs>`. It renames each backup back into place, so the original returns byte for byte. Add `--delete-backup` to remove the backups afterwards.

`--no-backup` writes with no way back. It asks you to confirm, or needs `--yes` when there is no terminal to ask in.

## Limits (read these)

- **Watermarks in the content itself** (SynthID, Stable Signature, Meta Video Seal and the like) live in the pixels or audio, not in metadata. No metadata tool detects or removes them.
- **C2PA removal** works only in JPEG, PNG, WebP, GIF, TIFF-based files (including DNG and most raw formats) and QuickTime-based files (MP4, MOV, HEIC, AVIF). In PDF, SVG, WAV and AVI, ExifTool can detect C2PA but not delete it. These show up as *partly cleaned*.
- **Read-only formats** (WAV, MP3, FLAC, AVI, MKV, DOCX/XLSX/PPTX, SVG and others) are scan-only, and `clean` reports them as *skipped*. ExifTool writes these formats: `node -e "import('ai-metadata-scrubber').then(m=>m.writableExtensions()).then(s=>console.log([...s].join(' ')))"`.
- **PDF:** ExifTool saves edits as an incremental update. The cleaned PDF no longer *shows* the old values, but the bytes are still inside the file. In testing, the original UTF-16 `/Producer (ChatGPT)` survived a clean. To remove them for good, rewrite the PDF with a tool that drops old revisions, such as `qpdf in.pdf out.pdf`. That step is not automated or tested here.
- **Detection is pattern-based.** The `generator` and `ai-labels` rules can flag a real photo whose caption mentions an AI tool. Run `scan` first, or use `--min-confidence high`.
- **Made by code libraries** (`code-built`) is a hint too. On 1,132 real-world PDFs from the pdf.js test set it flagged 56 (5%): 13 from the AI-chat-tool libraries and 43 from server-side generators, mostly iText and TCPDF (banks, invoices, government forms). On purpose, it does *not* flag tools that ordinary apps and people use every day: Chrome's normal Print to PDF (Skia), macOS Quartz, LaTeX, Ghostscript, cairo, ImageMagick and FFmpeg. Flagging those would mark most PDFs and videos. Files with no metadata at all (for example images saved with Pillow, PDFs from fpdf2) can't be caught by any metadata check.
- **Office files built by a program** (`office-build`) are a hint, not proof of AI. Report exports, websites and other code produce such files too, and probably some online editors' downloads (not tested). It misses libraries that copy Excel's layout exactly: files from XlsxWriter and exceljs look like Excel's own. Measured on 656 Office files from the Apache POI test set, none of the 30 LibreOffice files were flagged. The Microsoft-named files that were flagged look built or re-packed by a library, many by Apache POI itself, but not every one was checked.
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
| `src/office.ts` | reads the ZIP structure of Word/Excel/PowerPoint files for the `office-build` check (no ExifTool needed) |
| `src/capabilities.ts` | which formats are writable, C2PA support, format caveats |
| `src/run.ts` | the `aiscrub` command (argument parsing and output) |
| `src/menu.ts` | the step-by-step menu, which builds and runs `aiscrub` commands |
| `src/presets.ts` | file-type and category choices shared by the menu and the web page |
| `src/ui/server.ts` | the local web server behind `aiscrub ui` (127.0.0.1 only, sign-in token, strict CSP) |
| `ui/` | the web page (`index.html`, `app.js`, `style.css`), no framework and no build step |
| `src/cli.ts` | entry point |
| `aiscrub-ui.command`, `aiscrub-ui.cmd` | double-click launchers for the web page (macOS, Windows) |
| `aiscrub-menu.command`, `aiscrub-menu.cmd` | double-click launchers for the terminal menu (macOS, Windows) |
| `test/` | `node:test` suites |
| `test/fixtures/c2pa-CA.jpg` | Content Credentials sample from the [c2pa-rs](https://github.com/contentauth/c2pa-rs) test fixtures (MIT/Apache-2.0) |
