# ai-metadata-scrubber (`aiscrub`)

`aiscrub` finds AI-generation metadata in any file ExifTool can read, and removes it in place after making a backup.
It is a command-line tool built on a TypeScript library, and it uses [`exiftool-vendored`](https://github.com/photostructure/exiftool-vendored.js), which bundles ExifTool.
For formats ExifTool can only read (Office, OpenDocument, EPUB, SVG, HTML, MP3, FLAC, Ogg, WAV, AVI, MKV, ZIP), aiscrub has its own cleaners, and it rewrites PDFs so removed values are really gone.

**New here?** The [how-to guide](docs/GUIDE.md) walks through installing on macOS, Windows and Linux, then checking, cleaning and undoing, step by step. If something goes wrong, see [troubleshooting](docs/TROUBLESHOOTING.md).

## No setup at all: the standalone app

The app is one file that includes everything aiscrub needs: Node.js, ExifTool, ffmpeg and the Content Credentials reader. Nothing else needs installing (on macOS and Linux it uses the system's own Perl, which macOS always includes).

| System | File |
|---|---|
| macOS, Apple silicon | `aiscrub-macos-arm64` |
| macOS, Intel | `aiscrub-macos-x64` |
| Windows 10/11, 64-bit | `aiscrub-windows-x64.exe` |
| Linux x86-64 / ARM64 (glibc) | `aiscrub-linux-x64` / `aiscrub-linux-arm64` |

**Download it** from the Releases page once a release is published (with `SHA256SUMS.txt`), or from a run of the **build-app** workflow (Actions tab, kept 14 days). Then follow [the guide's first-run steps](docs/GUIDE.md#23-first-run) for your system: on macOS and Linux that's `chmod +x` once, plus `xattr -d com.apple.quarantine` on macOS, and on Windows **More info → Run anyway** if SmartScreen warns.

**Build it on your own computer** (needs Node 22+ once, for the build only):

```bash
cd ai-metadata-scrubber
npm ci
npm run build:app
```

This downloads the official Node.js 26 LTS from nodejs.org and checks it against the SHA-256 pinned in `scripts/build-app.mjs` (copied from Node's signed checksum list). It also checks the bundled ffmpeg and C2PA library against their pinned SHA-256 (see `src/pins.ts`), builds `release/aiscrub-<system>-<cpu>` (about 150–200 MB), then tests the new app: `aiscrub doctor`, then scan, clean, scan again and restore on a sample image with Content Credentials. It takes a minute or two. The app is built for the system it's built on. To build for other systems, use the **build-app** workflow on GitHub (Actions tab → build-app → Run workflow). It's free on a public repository; on a private fork it uses your Actions minutes.

**Use it** like the `aiscrub` command:

```bash
./release/aiscrub-macos-arm64 doctor
```

```bash
./release/aiscrub-macos-arm64 scan ~/Downloads
```

```bash
./release/aiscrub-macos-arm64 ui
```

With no arguments, or when double-clicked, it opens the step-by-step menu. You can move the file anywhere, for example to `/usr/local/bin/aiscrub`.

- **First start** unpacks the app's files once (about 170 MB, about 2 seconds) into `~/Library/Caches/aiscrub` (macOS), `~/.cache/aiscrub` (Linux) or `%LOCALAPPDATA%\aiscrub` (Windows), checking every file's SHA-256. Later starts take a fraction of a second. If a file there is changed or deleted, the next start unpacks it again. Folders from older builds are removed after a week unused. `AISCRUB_CACHE_DIR` picks another folder.
- **Downloaded from GitHub** (a release or a workflow artifact): downloads lose the "runnable" permission, so on macOS and Linux run `chmod +x` on the file once. macOS also blocks it at first because it isn't signed with an Apple Developer ID: run `xattr -d com.apple.quarantine aiscrub-macos-arm64` once. Windows SmartScreen may warn because the `.exe` isn't code-signed: **More info → Run anyway**. An app you built yourself isn't affected.
- **Licenses:** the build writes `release/THIRD-PARTY-NOTICES.txt` listing every included package and its license. The bundled ffmpeg is GPL-licensed; if you give the app to other people, give them that file too.

## Easiest way with Node installed: the web page

1. Install [Node.js](https://nodejs.org) version 22 or newer (one time only).
2. Download this project and unzip it. On GitHub: **Code → Download ZIP**.
3. Open the folder for your system (`macOS`, `Windows` or `Linux`) and start the web page launcher:
   - **Mac:** double-click `macOS/aiscrub-ui.command`. The first time, macOS may say it can't be opened. Go to **System Settings → Privacy & Security**, scroll down and click **Open Anyway**. On macOS 14 and earlier, right-click the file, choose **Open**, then **Open** again.
   - **Windows:** double-click `Windows\aiscrub-ui.cmd`. If Windows SmartScreen appears, click **More info → Run anyway**.
   - **Linux:** in a terminal, run `sh Linux/aiscrub-ui.sh` from the project folder (or give its full path from anywhere).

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
2. Start `macOS/aiscrub-menu.command` (Mac), `Windows\aiscrub-menu.cmd` (Windows) or `sh Linux/aiscrub-menu.sh` (Linux). The same first-run notes as above apply.

From a terminal, the same menu opens with `aiscrub` on its own, with `aiscrub menu`, or with `npm run menu`.

```
What would you like to do?
  1) Check files for AI metadata  changes nothing
  2) Remove AI metadata  keeps everything else; backs up first
  3) Remove ALL metadata  keeps only rotation and colour profile
  4) Undo: put the original files back  from the backups
  5) Show what it looks for
  6) Check that everything works  ExifTool, ffmpeg, Content Credentials reader
  7) Quit
Choose 1-7 [Enter = 1]:
```

- **Choosing files:** when it asks which file or folder, drag it into the window and press Enter. You can add more than one.
- **Report:** it offers to save a report (on by default) in the `aiscrub-reports` folder in your home folder. See [Reports](#reports).
- **Before anything changes:** it offers to back up each original first (on by default) and shows a preview. Files are only changed if you answer **y** to "Go ahead?".
- **Undoing:** menu option 4 puts the original files back.
- **Learning the commands:** every step prints the command it runs (`Running: aiscrub clean -r "…"`), so you can reuse it in a terminal later.
- **Quitting:** press Ctrl+C at any question.

## Setup (terminal)

Prerequisites: Node 22 or newer. On Linux and macOS, `perl` (ExifTool is a Perl program): macOS includes it, and so do almost all Linux systems. Windows uses the bundled `exiftool.exe`. Everything else comes with `npm install`:

- **ffmpeg** cleans AIFF, WMA/WMV/ASF, FLV, MPEG, MPEG-TS and WavPack files, MP4 files made of fragments, and Ogg files with more than one stream. aiscrub uses, in this order: `ffmpegPath` from the config file; an ffmpeg installed on the computer (PATH, or Homebrew on macOS), because that one is usually the newest, with the latest security fixes; else the copy that npm installs with [`ffmpeg-static`](https://github.com/eugeneware/ffmpeg-static). That copy is older (6.0 on Apple-silicon Macs, 6.1.1 on Intel Macs and Windows, 7.0.2 on Linux), and its installer doesn't check what it downloads. So aiscrub checks it against a pinned SHA-256 and won't use it if it differs. For the newest ffmpeg: `brew install ffmpeg` (macOS), `winget install ffmpeg` (Windows) or `sudo apt install ffmpeg` (Debian/Ubuntu).
- **Content Credentials details** come from [`@contentauth/c2pa-node`](https://github.com/contentauth/c2pa-js/tree/main/packages/c2pa-node), the Content Authenticity Initiative's reader. It is a required dependency: if its prebuilt library can't be downloaded, `npm install` fails instead of quietly running without it. It never connects to the internet.
- **Install scripts (npm 12 and newer):** npm 12 blocks packages' install scripts unless `package.json` approves them. Two packages here need one, to download their files for your computer: `@contentauth/c2pa-node` (the C2PA library) and `ffmpeg-static` (the bundled ffmpeg). `package.json` approves exactly those versions under `allowScripts`, so a plain `npm ci` works. If you upgrade either one, npm warns that its script was blocked. Read what the new version's script does, then run `npm install-scripts approve @contentauth/c2pa-node ffmpeg-static`, then `npm ci`. Older npm versions ignore `allowScripts` and run the scripts anyway.
- Perl's Archive::Zip is not needed: aiscrub reads Word, Excel, PowerPoint, OpenDocument and EPUB files itself.

**Check the setup** with `aiscrub doctor` (or menu → **Check that everything works**). It shows each piece, its version, where it came from (bundled, system or config) and whether the pinned checksums match. It exits with code 2 if something aiscrub needs is missing.

```bash
cd ai-metadata-scrubber
npm install
npm run build
npm link        # optional: puts `aiscrub` on your PATH
```

A global `npm i -g exiftool-vendored` doesn't help here. Node never loads global packages through `import`, so this project installs its own copy, and your global one stays as it is.

To run the tests, run `npm test`. It should report `fail 0`. One test is skipped when run as root.

## What it detects

| Category | Confidence | What it finds | How it is removed |
|---|---|---|---|
| `c2pa` | high | C2PA / Content Credentials manifest (JUMBF box, PDF attachment, Office/EPUB package part, ID3 frame, RIFF chunk, SVG element), XMP `Provenance` pointers. The report shows what the credential says: the app that made it, whether it declares AI generation, actions and signer | the whole manifest |
| `iptc-source` | high | IPTC `DigitalSourceType` = trainedAlgorithmicMedia, compositeWithTrainedAlgorithmicMedia, algorithmicMedia, …; IPTC 2025 `AISystemUsed`, `AISystemVersionUsed`, `AIPromptInformation`, `AIPromptWriterName` | the tag |
| `gen-params` | high | Stable Diffusion / A1111 / Forge `parameters`, ComfyUI `prompt` + `workflow`, InvokeAI, NovelAI JSON, and "Steps:/Sampler:/CFG scale:" text in any field | the tag or PNG chunk |
| `generator` | medium | Software, CreatorTool, Producer, Encoder, Generator, Application, WritingApp and similar fields naming an AI tool: image and video generators (Midjourney, DALL·E/GPT-4o, Firefly, Imagen/Gemini/Veo, Flux, Sora, Runway, Kling, Seedream, Hunyuan, …), music and voice (Suno, Udio, ElevenLabs, Stable Audio, …), chat and writing tools (ChatGPT, Claude, Copilot, Jasper, Sudowrite, …) and AI site builders (Lovable, v0, Bolt, …). Free text such as "Made with Suno" counts too (low) | the tag |
| `ai-labels` | low–high | free-text labels such as "AI generated" or "Made with AI" in any field (low); fields named for AI, such as `ai_generator`, `negative_prompt`, `aigc` (medium); China's mandatory `AIGC` label, in plain or JSON form (high) | only the matching keyword-list entries, or the whole tag |
| `code-built` | low | Software, Producer and Creator fields naming a code library. Two groups: libraries AI chat tools use to write charts, PDFs, images and Office files (Matplotlib, ReportLab, Plotly, fpdf, jsPDF, pdf-lib, HeadlessChrome, python-docx, …), and server-side generators (iText, TCPDF, mPDF, PDFsharp, …). Each finding says which group it is from | the tag |
| `office-build` | low | Word, Excel and PowerPoint files built by a program rather than saved by an office app, which is how AI chat tools hand out documents. It reads the file's structure: a code library named in the properties (python-docx, openpyxl, python-pptx, PptxGenJS, the `docx` npm package, …), no application name, completely empty properties, or a part order and timestamps Microsoft Office doesn't write | not removable here: open the file in Word, Excel or PowerPoint and use **Save As** |

Everything else stays: camera make and model, GPS, dates, copyright, colour profile, and keywords that don't match.

Every check is on by default. Narrow it with `--category`, `--min-confidence` or `--disable-rule`.

Run `aiscrub rules` to list the active rules.

## Formats it can clean

ExifTool writes JPEG, PNG, WebP, GIF, HEIC/AVIF, TIFF/DNG and raw formats, MP4/MOV, PDF and more. For the rest, aiscrub's own cleaners edit only the metadata and leave the content alone:

| Format | What is removed | How |
|---|---|---|
| Word, Excel, PowerPoint (`.docx` `.xlsx` `.pptx` and macro/template variants) | core, app and custom properties; C2PA part | edits the properties inside the ZIP, copies every other part unchanged |
| OpenDocument (`.odt` `.ods` `.odp` …) | `meta.xml` fields, user-defined fields | same |
| EPUB | package metadata, `<meta>` entries; keeps the required identifier, title, language and modified date | same |
| SVG, HTML | comments, `<meta>` tags, XMP in `<metadata>`, C2PA manifest | text edit, checked to still be well-formed XML (SVG) |
| MP3 | ID3v2.2–2.4 frames, ID3v1 fields, C2PA frames | rewrites the tag only |
| FLAC | Vorbis comments, leading ID3 | rewrites the metadata blocks only |
| Ogg Vorbis/Opus/Theora (one stream) | Vorbis comments | rebuilds the header pages, audio pages untouched |
| WAV, AVI | LIST/INFO, `id3 ` chunk, XMP, BWF `bext` fields, C2PA chunk | blanks them in place (same size) |
| MKV, WebM | tags, title, writing/muxing app, track names | blanks them in place (same size) |
| ZIP archives | anything above, inside the archive (2 levels deep) | cleans each member, repacks the rest unchanged |
| AIFF, WMA/WMV, FLV, MPEG, TS, WavPack (with ffmpeg) | all metadata | ffmpeg copies the streams without re-encoding |
| MP4/MOV made of fragments, as used for streaming (with ffmpeg) | all metadata, including C2PA | ExifTool can't write these, so ffmpeg rewrites it as a regular MP4, streams copied unchanged |

PDFs are also rewritten after ExifTool's edit (on by default, `purgePdf`), so old revisions holding the removed values are dropped. Signed and encrypted PDFs are left as ExifTool wrote them, with a note.

Each cleaner writes to a temporary file and renames it into place, and the result is scanned again. Tested on a corpus of 656 Office files (Apache POI), 1,132 PDFs (pdf.js) and samples of every format above: the cleaned files open in LibreOffice and pass `unzip -t`, and the decoded audio and video are bit-identical before and after (`ffmpeg -f md5`).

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
- `--report file.html` (or `.csv`, `.json`) also saves a report: see [Reports](#reports).
- `--config file.json` loads a config file. Without it, `./aiscrub.config.json` is used if present; see `aiscrub.config.example.json`.

Exit codes:

- `0`: nothing found, or everything cleaned.
- `1`: findings exist (scan), or something could not be removed (clean).
- `2`: errors, or files that could not be fully checked (for example a password-protected document).

### What `clean` does to each file

1. Scans the file. If nothing matches, it leaves the file alone.
2. Copies it to `<name>.aiscrub.bak`, and never overwrites an existing backup. If a backup is already there, the file is **skipped** unless you pass `--force`, which keeps the older backup.
3. Records a SHA-256 of the image or media data only (ExifTool `ImageDataHash`).
4. Deletes only the matched tags, with `-overwrite_original -P`. The `-P` keeps the file's modification date.
5. Scans again and checks the image-data hash again. If the write failed, the file became unreadable, or the pixels changed, the original is put back from the backup automatically.

Format cleaners (see [Formats it can clean](#formats-it-can-clean)) replace step 4 for the formats ExifTool can't write. Files that couldn't be fully read, such as password-protected documents, are never changed: `scan` marks them **not fully checked** and `clean` skips them.

Backups stay until you delete them, or until you run `aiscrub restore --delete-backup`. Keep them until you've checked the results.

To undo, run `aiscrub restore <files|dirs>`. It renames each backup back into place, so the original returns byte for byte. Add `--delete-backup` to remove the backups afterwards.

`--no-backup` writes with no way back. It asks you to confirm, or needs `--yes` when there is no terminal to ask in.

## Reports

`--report <file>` saves a record of a `scan` or `clean` run, for your files or for someone who asks how a file was checked. The web page offers the same report after every check or clean (**Save the report**), and the menu offers it too.

For each file it lists: the SHA-256 and size before and after, every finding (rule, category, confidence, tag, value), what happened to each (removed, still there, found), the actions taken, the backup path, notes, errors and times. The header gives the aiscrub and ExifTool versions and the options used.

- `.html`: a page to read, print or save as PDF.
- `.csv`: one row per finding, for Excel or Numbers. Values that a spreadsheet would run as a formula (starting with `=`, `+`, `-` or `@`) are prefixed with `'`, because file metadata can be written by anyone.
- `.json`: everything, for other programs.

The SHA-256 covers the whole file, so it changes whenever metadata is removed; for an untouched file before and after match.

## Limits (read these)

- **Watermarks in the content itself** (SynthID, Stable Signature, Meta Video Seal and the like) live in the pixels or audio, not in metadata. No metadata tool detects or removes them.
- **Invisible watermarks are not checked.** C2PA's TrustMark watermark detector needs AI models downloaded from Adobe at run time, so it is not included; removing such a watermark would mean re-encoding the pixels anyway, which this tool never does.
- **C2PA removal** covers JPEG, PNG, WebP, GIF, TIFF-based files, QuickTime-based files (MP4, MOV, HEIC, AVIF), PDF, SVG, WAV, AVI, MP3 and Office/EPUB packages. Anything left is reported as *partly cleaned*.
- **PDF:** the rewrite is skipped for signed PDFs (it would break the signature), encrypted PDFs and PDFs over 1 GB; ExifTool's edit then hides the old values but they stay recoverable inside the file, and the result says so. If a removed value also appears in the page text, the result warns you.
- **Not handled:** password-protected Office files (remove the password in Office first), encrypted ZIP entries, ZIP64 archives over 4 GB, and, if no working ffmpeg is found (`aiscrub doctor` says why), MP4 files made of fragments (some DASH/streaming files) and RF64 WAV files.
- **Scan-only formats** are reported as *skipped* by `clean`. Most are covered by ExifTool or a cleaner above; the rest need ffmpeg or aren't supported.
- **Detection is pattern-based.** The `generator` and `ai-labels` rules can flag a real photo whose caption mentions an AI tool. Run `scan` first, or use `--min-confidence high`.
- **Made by code libraries** (`code-built`) is a hint too. On 1,132 real-world PDFs from the pdf.js test set it flagged 56 (5%): 13 from the AI-chat-tool libraries and 43 from server-side generators, mostly iText and TCPDF (banks, invoices, government forms). On purpose, it does *not* flag tools that ordinary apps and people use every day: Chrome's normal Print to PDF (Skia), macOS Quartz, LaTeX, Ghostscript, cairo, ImageMagick and FFmpeg. Flagging those would mark most PDFs and videos. Files with no metadata at all (for example images saved with Pillow, PDFs from fpdf2) can't be caught by any metadata check.
- **Office files built by a program** (`office-build`) are a hint, not proof of AI. Report exports, websites and other code produce such files too, and probably some online editors' downloads (not tested). It misses libraries that copy Excel's layout exactly: files from XlsxWriter and exceljs look like Excel's own. Measured on 656 Office files from the Apache POI test set, none of the 30 LibreOffice files were flagged. The Microsoft-named files that were flagged look built or re-packed by a library, many by Apache POI itself, but not every one was checked.
- **Repeated tags** (the same tag twice in one group) are each read and checked, and the re-scan after cleaning catches anything left behind.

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

For a report, use `scanWithEvidence(s, file)` or `cleanWithEvidence(s, file, opts)`, which return the result plus a report entry, then `writeEvidence("report.html", await evidenceMeta(s, "clean", {}), entries)`.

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
| `src/formats/` | cleaners for formats ExifTool can't write (`documents`, `id3`/`audio`, `ogg`, `riff`, `matroska`, `markup`, `archive`, `ffmpeg`), the PDF rewrite (`pdf`), the C2PA reader (`c2pa`), the ZIP reader/writer (`zip`) and one-pass tag matching for untrusted text (`spans`) |
| `src/evidence.ts` | `--report`: SHA-256 fingerprints and the HTML/CSV/JSON report |
| `src/office.ts` | reads the ZIP structure of Word/Excel/PowerPoint files for the `office-build` check (no ExifTool needed) |
| `src/capabilities.ts` | which formats are writable, C2PA support, format caveats |
| `src/run.ts` | the `aiscrub` command (argument parsing and output) |
| `src/menu.ts` | the step-by-step menu, which builds and runs `aiscrub` commands |
| `src/presets.ts` | file-type and category choices shared by the menu and the web page |
| `src/ui/server.ts` | the local web server behind `aiscrub ui` (127.0.0.1 only, sign-in token, strict CSP) |
| `ui/` | the web page (`index.html`, `app.js`, `style.css`), no framework and no build step |
| `src/cli.ts` | entry point |
| `src/doctor.ts` | `aiscrub doctor`: checks Node, ExifTool, Perl, ffmpeg and the C2PA reader |
| `src/pins.ts` | SHA-256 of the prebuilt ffmpeg and C2PA binaries that npm downloads |
| `src/app/launcher.cts`, `scripts/build-app.mjs` | the standalone app: its start-up code (unpacks and checks the bundled files) and its build |
| `macOS/`, `Windows/`, `Linux/` | each system's launchers for the web page (`aiscrub-ui`) and the menu (`aiscrub-menu`): `.command` to double-click on macOS, `.cmd` on Windows, `.sh` to run in a Linux terminal |
| `scripts/launch.sh`, `scripts/launch.cmd` | what those launchers run: set up with `npm ci` when needed, rebuild, start |
| `test/` | `node:test` suites; `formats.test.ts` builds its samples in code (and with ffmpeg) |
| `.github/workflows/test.yml` | tests on Linux, macOS and Windows with Node 22 and 26, on every push to `main` and every pull request |
| `.github/workflows/build-app.yml` | builds the standalone app for the chosen systems (started by hand, or by `release.yml`) and checks each one: `doctor`, then scan, clean and restore on a sample |
| `.github/workflows/release.yml` | on a version tag (`v1.2.3`), builds all five apps and attaches them to a **draft** release |
| `docs/GUIDE.md`, `docs/TROUBLESHOOTING.md` | the how-to guide and the troubleshooting guide |
| `.github/dependabot.yml` | weekly update pull requests for npm packages and the workflows' actions |
| `test/fixtures/c2pa-CA.jpg` | Content Credentials sample from the [c2pa-rs](https://github.com/contentauth/c2pa-rs) test fixtures (MIT/Apache-2.0) |

## Security

aiscrub reads files from anywhere, so a file that crashes it, hangs it, or slips AI metadata past it is a security bug. Please report those privately: see [SECURITY.md](SECURITY.md), which also lists what aiscrub does to stay safe.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for setup, tests and how to add a rule or a format.

## License

aiscrub is [MIT-licensed](LICENSE). It uses ExifTool (the same terms as Perl: Artistic License or GPL), ffmpeg (GPL-3.0, through `ffmpeg-static`) and the Content Authenticity Initiative's C2PA library (MIT); the standalone app's `THIRD-PARTY-NOTICES.txt` lists every included package and its license.
