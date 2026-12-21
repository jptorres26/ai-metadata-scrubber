# aiscrub troubleshooting

**Start here:** run `aiscrub doctor` (menu: **6) Check that everything works**). It checks every part aiscrub needs and says what to do about anything that's wrong. Then find your symptom below. Quoted messages are exactly what aiscrub prints.

- [Installing and starting](#installing-and-starting)
- [The standalone app](#the-standalone-app)
- [What `doctor` reports](#what-doctor-reports)
- [Checking files](#checking-files)
- [Removing metadata](#removing-metadata)
- [Undo (restore)](#undo-restore)
- [The web page](#the-web-page)
- [The menu](#the-menu)
- [Reports and settings](#reports-and-settings)
- [Still stuck?](#still-stuck)

## Installing and starting

### `aiscrub: command not found` (or "not recognized" on Windows)

`aiscrub` is only a command once it's on your PATH. Any of these fixes it:

- **Standalone app:** run it by its path, for example `./aiscrub-macos-arm64 scan …` (macOS, Linux) or `.\aiscrub-windows-x64.exe scan …` (Windows), or move it onto your PATH as in [GUIDE.md section 2.3](GUIDE.md#23-first-run).
- **From source:** run `node dist/cli.js …` in the project folder, or run `npm link` once there.

### `node install-scripts …` fails with `Cannot find module`

The command is `npm install-scripts …`, not `node install-scripts …`. `node` runs a JavaScript file; `npm` manages packages.

### npm says an install script was blocked

npm 12 and newer only run install scripts that `package.json` approves (`allowScripts`). Two packages need theirs, to download files for your computer: `@contentauth/c2pa-node` (the Content Credentials reader) and `ffmpeg-static` (the bundled ffmpeg). Their exact versions are approved, so `npm ci` normally runs them.

You'll see this warning after you upgrade either package, or with an old copy of `package.json`:

1. Run `git pull` to get the current `package.json`, then `npm ci`.
2. If you upgraded a package on purpose, read what the new version's install script does. Then run `npm install-scripts approve @contentauth/c2pa-node ffmpeg-static`, then `npm ci`.
3. Check with `npm install-scripts ls` and `aiscrub doctor`.

npm 11 and older ignore `allowScripts` and run the scripts anyway.

### `npm ci` fails while downloading the C2PA library or ffmpeg

Both packages download a prebuilt file from GitHub during install. The C2PA reader is required, so if its download fails, `npm ci` stops instead of quietly installing without it.

- **Check you're online,** then run `npm ci` again.
- **Behind a company proxy:** set `HTTPS_PROXY` (and `HTTP_PROXY`) in the terminal before `npm ci`.
- **Unsupported system:** prebuilt files exist only for macOS (Apple silicon and Intel), Windows x64 and Linux x64/ARM64.

### `npm ci` warns `EBADENGINE`, or aiscrub fails with a syntax error

aiscrub needs Node.js 22 or newer. Check with `node --version`, then install a current Node ([GUIDE.md section 3](GUIDE.md#3-or-install-from-source-nodejs)) and run `npm ci` again. The standalone app includes its own Node and isn't affected.

### After `git pull`, aiscrub still behaves like the old version

The program runs from the built files in `dist/`, so rebuild after pulling:

```bash
npm ci
```

```bash
npm run build
```

The launchers in the `macOS`, `Windows` and `Linux` folders do this on every start.

### `git pull` says local changes would be overwritten

This is usually `package-lock.json`, which `npm install` sometimes rewrites. (Older launchers ran `npm install`; the current ones run `npm ci`, which doesn't.) If you didn't change it on purpose, throw away the local copy and pull again:

```bash
git checkout package-lock.json
```

```bash
git pull
```

```bash
npm ci
```

Check what's changed first with `git status`. Don't discard changes you made on purpose: keep them with `git stash` instead, and `git stash pop` after the pull.

`.DS_Store` files (macOS Finder) are ignored by the project and never block a pull.

### macOS won't open `macOS/aiscrub-ui.command` or `macOS/aiscrub-menu.command`

macOS blocks downloaded scripts the first time. Go to **System Settings → Privacy & Security**, scroll down and click **Open Anyway**. On macOS 14 and earlier, right-click the file, choose **Open**, then **Open** again.

### The launchers in the project's top folder are gone

They moved into one folder per system: `macOS/`, `Windows/` and `Linux/`. They work the same way. If you made a shortcut or alias to an old one, point it at the new file.

### Linux: double-clicking `aiscrub-ui.sh` opens it in a text editor

Most Linux file managers open scripts instead of running them. Run it in a terminal instead: `sh Linux/aiscrub-ui.sh` from the project folder, or with its full path from anywhere.

### The launcher window says `Node.js is not installed`

The launchers need Node.js 22+. Install it ([GUIDE.md section 3](GUIDE.md#3-or-install-from-source-nodejs)), close the window and double-click the launcher again. If you'd rather not install Node, use the [standalone app](GUIDE.md#2-install-the-standalone-app).

## The standalone app

### macOS: "cannot be opened because the developer cannot be verified", "Apple could not verify … is free of malware", or `zsh: killed`

The app isn't signed with an Apple Developer ID, so macOS quarantines it after a download. Remove the quarantine once:

```bash
xattr -d com.apple.quarantine aiscrub-macos-arm64
```

Or go to **System Settings → Privacy & Security** and click **Open Anyway**. If it still won't start, check the file's SHA-256 ([GUIDE.md 2.2](GUIDE.md#22-check-the-download-recommended)): a damaged download fails its code signature and is killed. An app you build yourself with `npm run build:app` isn't quarantined.

### `permission denied` when running `./aiscrub-…` (macOS, Linux)

Downloads lose the "runnable" permission. Run `chmod +x` on the file once, for example `chmod +x aiscrub-linux-x64`.

### `bad CPU type in executable`, `Exec format error` or `cannot execute binary file`

You have the file for a different processor. Check with `uname -m`:

- `arm64` on a Mac: use `aiscrub-macos-arm64`.
- `x86_64` on a Mac: use `aiscrub-macos-x64`.
- `aarch64` on Linux: use `aiscrub-linux-arm64`.
- `x86_64` on Linux: use `aiscrub-linux-x64`.

### Linux: `No such file or directory` for a file that's clearly there

That usually means a musl-based system such as Alpine. The app needs glibc (Ubuntu, Debian, Fedora, …). On Alpine, install from source with Node instead.

### Windows: "Windows protected your PC" (SmartScreen)

The app isn't code-signed. Click **More info → Run anyway**, after checking its SHA-256 ([GUIDE.md 2.2](GUIDE.md#22-check-the-download-recommended)). You can also right-click the file, choose **Properties**, tick **Unblock** and click **OK**.

### Windows: the antivirus removes or blocks the app

Unsigned programs that unpack files are sometimes flagged. Check the SHA-256 against the published value first. If it matches, restore the file from quarantine and add an exclusion for the app and for `%LOCALAPPDATA%\aiscrub`. If it doesn't match, delete the file and download it again.

### `aiscrub: Could not unpack the app into <folder>.`

The first start couldn't write its files. The usual causes are a full disk (it needs about 170 MB), no write permission on that folder, an antivirus holding the files, or (Linux) a home folder mounted `noexec`. Free some space, or point it at another folder, then start it again:

macOS, Linux:

```bash
AISCRUB_CACHE_DIR=/path/to/folder ./aiscrub-linux-x64 doctor
```

Windows (PowerShell):

```powershell
$env:AISCRUB_CACHE_DIR = "D:\aiscrub-cache"; .\aiscrub-windows-x64.exe doctor
```

### `aiscrub: The app is damaged: <file> does not match its checksum. Download or build it again.`

The app file itself is incomplete or was changed. Download it again and check its SHA-256, or rebuild it. (If only an unpacked file in the cache folder was changed or deleted, the app quietly unpacks it again.)

### The first start is slow, or the cache folder is large

The first start unpacks about 170 MB and checks every file. That takes a few seconds, and later starts are fast. A new version unpacks into a new folder, and folders unused for a week are removed. You can delete the cache folder at any time ([GUIDE.md 2.3](GUIDE.md#23-first-run)): the next start recreates it.

### Double-clicking the app closes the window right away

Double-clicking opens the menu in a terminal window, so choose **7) Quit** to close it. If the window closes on its own, open a terminal and run the app there with `doctor` to see the message.

## What `doctor` reports

### `✗ Perl` "Perl was not found. ExifTool is a Perl program, so nothing can be scanned."

ExifTool runs on Perl on macOS and Linux. macOS includes it at `/usr/bin/perl`. On Linux, install it: `sudo apt install perl` (Debian, Ubuntu, Mint) or `sudo dnf install perl` (Fedora). Windows doesn't need it.

### `✗ ExifTool` "ExifTool would not start: …"

- On macOS and Linux, fix Perl first (above).
- On Windows, an antivirus may be blocking `exiftool.exe`. See [the antivirus section](#windows-the-antivirus-removes-or-blocks-the-app).
- From source, reinstall with `npm ci`.

### `! ffmpeg … (bundled)` "Using the bundled copy (SHA-256 checked). It is an older release…"

This is advice, not an error. No ffmpeg was found on the computer, so aiscrub uses its bundled copy. To use a current ffmpeg with the latest security fixes, install one. aiscrub then picks it up automatically:

- macOS: `brew install ffmpeg`
- Windows: `winget install ffmpeg` (then open a new terminal)
- Debian/Ubuntu: `sudo apt install ffmpeg`
- Fedora: `sudo dnf install ffmpeg-free`

### `✗ ffmpeg` "the bundled ffmpeg does NOT match its pinned SHA-256, so it is not used"

The downloaded ffmpeg isn't the expected file. Reinstall with `npm ci`, or install ffmpeg on the computer (above). Until then, AIFF, WMA/WMV, FLV, MPEG, MPEG-TS, WavPack and fragmented MP4 files can't be cleaned. Everything else works.

### `✗ ffmpeg` "ffmpegPath in the config does not run."

The `ffmpegPath` in your `aiscrub.config.json` is wrong. Fix the path, or remove the setting to let aiscrub find ffmpeg itself.

### `✗ C2PA reader` "…is not installed" or "The native library would not load (run `npm ci`)"

Run `npm ci`. Until it's fixed, Content Credentials are still found and removed (by ExifTool), but reports show less about them (the app that made the file, the signer, AI actions).

### `! C2PA reader` "Loaded, but the native library is not the pinned release file…"

The library works but isn't the exact released file: it was built from source, or something changed it. If you didn't build it yourself, reinstall with `npm ci`.

## Checking files

### It says "no AI metadata" for a file I know is AI-made

aiscrub reads metadata: labels stored in the file. Many AI files carry none, or lose it on the way. Common causes:

- **The metadata was removed before it reached you.** Screenshots, copy-and-paste, messaging apps and most social networks strip it, and so do many "export" or "save for web" options.
- **The tool never wrote any.** Some generators and chat tools save plain files with no labels. Files with no metadata at all can't be caught by any metadata check.
- **The AI mark is in the content, not the metadata.** Watermarks such as SynthID live in the pixels or sound. aiscrub doesn't detect or remove those.
- **You narrowed the check.** Look for `--min-confidence`, `--category`, `--disable-rule` or `--include`, or a config file that sets them. Check whether an `aiscrub.config.json` sits in the folder you ran from.
- **For Word, Excel and PowerPoint files,** check that the `office-build` category is on (it is by default). It flags documents built by a program, which is how AI chat tools hand them out.

To see everything ExifTool reads from the file, if you have `exiftool` installed: `exiftool -a -G1 -s file.jpg`. If you find an AI label there that aiscrub misses, please open an issue with that output (without anything private).

### It flags a file that isn't AI-made

`low` findings are hints, and `generator` / `ai-labels` can match a real photo whose caption mentions an AI tool. Use `--min-confidence high` to act only on definite AI metadata, or `--disable-rule <id>` for one rule (`aiscrub rules` lists the ids).

`code-built` and `office-build` mean "made by a program", not "made by AI". Banks, invoicing systems and websites produce such files too.

### `not fully checked`, or exit code 2

The file couldn't be read completely, so aiscrub won't call it clean. The line says why. The usual causes:

- **"the file is password-protected (encrypted), so its contents can't be checked or cleaned…"** Remove the password in Office (**File → Info → Protect**), save, and run again.
- **A damaged or truncated file.** Open it in its usual app to check.
- **A file inside an archive it can't open** (encrypted ZIP entries, archives over 2 GB). The note lists them.

### `skipped <path>: not found`

The path is wrong. Common causes are a typo, or a path with spaces that isn't in quotes. Put quotes around paths with spaces: `aiscrub scan "~/My Pictures"` works in most shells, but `~` isn't expanded inside quotes, so `"$HOME/My Pictures"` is safer. In the menu, drag the file or folder into the window instead of typing.

### `skipped <folder>: folder can't be opened (permission denied)`

- **macOS:** the terminal (or the app) needs permission to read Desktop, Documents, Downloads, external drives or iCloud folders. Allow it when macOS asks, or turn it on in **System Settings → Privacy & Security → Files and Folders** (or **Full Disk Access**) for **Terminal**. Then quit and reopen Terminal.
- **Linux:** check the folder's permissions (`ls -ld <folder>`).
- **Windows:** run from an account that can open the folder.

The run then exits with code 2, because part of what you asked for wasn't checked.

## Removing metadata

### `skipped` "A different backup already exists (…). Restore it, delete it, or pass --force to keep it and clean again."

A `<name>.aiscrub.bak` from an earlier clean is there and differs from the current file. aiscrub never overwrites a backup, because it might be your only original. You can:

- **Restore it** (`aiscrub restore <file>`), then clean again.
- **Delete it,** if you no longer need that original.
- **Use `--force`:** the file is cleaned and the existing, older backup is kept.

### `partly cleaned` with `left:` lines

Something couldn't be removed from that format, and a `note:` says why. Common cases:

- **Office built by a program** (`office-build`): this is about how the file was built, not a field. Open it in Word, Excel or PowerPoint and use **Save As**.
- **EPUB:** the required identifier, title and language are kept. Change them in an EPUB editor (Calibre, Sigil).
- **C2PA in a format ExifTool can only detect:** the note names the format.
- **A label that also appears in the page text:** aiscrub warns you ("…still appears in the file's bytes…"), because text inside the document isn't metadata.

To remove everything instead, use `--strip-all` ([GUIDE.md section 7](GUIDE.md#7-remove-all-metadata)).

### `skipped` "ExifTool can read but not write this format, and there is no built-in cleaner for it: scan only."

aiscrub can check this format but not clean it. Convert the file with its usual app (export or save as a common format), then clean the result.

### Some audio or video formats are skipped: "No working ffmpeg was found…"

AIFF, WMA/WMV, FLV, MPEG, MPEG-TS, WavPack and fragmented MP4 files are cleaned with ffmpeg. Run `aiscrub doctor` and fix the ffmpeg line (see [What doctor reports](#what-doctor-reports)).

### PDF note: "This PDF is digitally signed, so it was not rewritten…" or "This PDF is encrypted…"

The AI fields are removed, but rewriting the PDF would break its signature (or can't be done faithfully when it's encrypted). So the old values stay hidden inside the file, where special tools can still recover them. To get rid of them completely, remove the signature or encryption in your PDF app, save a copy, and clean that.

### `--no-backup overwrites files with no way back. Add --yes to confirm.`

Without backups, a clean can't be undone, so aiscrub asks first. With no terminal to ask in, it needs `--yes`. Prefer keeping backups and deleting them after you've checked the results.

### The file's date changed, or the result was "rolled back"

aiscrub keeps the modification date unless you pass `--no-preserve-date`. After cleaning, it checks that the pixel or sound data is unchanged. If anything differs, or the file became unreadable, it reports an `error`.

- **With backups on (the default):** it puts the original back, and the message ends "The original was restored from the backup." Nothing is lost.
- **With `--no-backup`:** the message says whether the file was left unchanged or may be partly changed.

## Undo (restore)

### `Nothing restored: no backups found.`

There was nothing to undo for those files. Either:

- `clean` never changed them, because nothing was found or the run was `--dry-run`;
- the backups were deleted, with `--delete-backup` or by hand;
- you cleaned with `--no-backup`.

Backups sit next to each file as `<name>.aiscrub.bak`, and the restore only looks there. A file with a `no backup` line was never backed up.

### `error <file>: …` during a restore

The backup is there but couldn't be put back. The usual causes are a full disk, no permission to write in that folder, or the file being open in another app. Fix that and run the restore again: the backup is still there.

## The web page

### "Not signed in. Open the address shown in the terminal window."

The page only works in the browser that opened its private address. Copy the full address printed in the terminal, which starts `http://127.0.0.1:` and ends in `?t=…`, into the browser. A bookmark of the page without the `?t=` part won't work.

### "This link is out of date. Use the address shown in the terminal window."

aiscrub was restarted, so the old tab's address is no longer valid. Each start prints a new one: use that.

### "Wrong host" (status 421)

Open the page at the exact address printed, `http://127.0.0.1:<port>/…`. The page refuses other host names on purpose, so other websites can't reach it.

### "This site can't be reached" / the page stopped responding

The terminal window running `aiscrub ui` was closed, or Ctrl+C was pressed there. Start it again (double-click the launcher, or run `aiscrub ui`) and use the new address.

### `aiscrub: listen EADDRINUSE: address already in use 127.0.0.1:8123`

Another program is using that port, possibly an aiscrub that's already running. Close the other window, choose another port (`--port 8124`), or leave out `--port` to get a free one.

### The browser doesn't open by itself

Opening the browser is a convenience. Copy the address from the terminal into any browser on the same computer. (`--no-open` turns this off on purpose.)

### "File too large (limit 4 GB)" in Clean a copy

Drag-and-drop copies are limited to 4 GB per file. Clean big files where they are, on the **Files on this computer** tab or with `aiscrub clean`.

## The menu

### `Can't find "<path>". Check the spelling, or drag the file or folder into the window.`

Drag the file or folder from Finder or Explorer into the window, then press Enter. Quotes, `~` and Windows' PowerShell drag-and-drop format (`& 'C:\…'`) are understood.

### I want to quit

Press Ctrl+C at any question, or choose **7) Quit**.

## Reports and settings

### `Report file must end in .csv, .html or .json`

Give the report file one of those endings, for example `--report report.html`.

### Some CSV values start with `'`

That's deliberate. Values that a spreadsheet would run as a formula (starting with `=`, `+`, `-` or `@`) get a leading `'`, because file metadata can be written by anyone.

### `Config <file> is not valid JSON` or another config error

The message names the setting. For example:

- `minConfidence must be one of low, medium, high`
- `Unknown category "…". Known categories: …`
- `Unknown rule "…" in disableRules. Run "aiscrub rules" to list rule ids.`
- `rule <id>: removal must be tag, group, list-item or none`

Compare your file with [`aiscrub.config.example.json`](../aiscrub.config.example.json). JSON doesn't allow comments or trailing commas.

## Still stuck?

[Open an issue](https://github.com/jptorres26/ai-metadata-scrubber/issues) with:

- what you ran and what you expected;
- the full message;
- the output of `aiscrub doctor --json`.

Remove anything private first: file names, folder paths and metadata values can say more than you'd like.

If a file makes aiscrub crash, hang, or miss AI metadata it should find, that may be a security issue: report it privately instead, as described in [SECURITY.md](../SECURITY.md).
