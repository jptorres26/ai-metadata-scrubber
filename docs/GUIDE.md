# aiscrub how-to guide

This guide takes you from nothing installed to checking and cleaning files, on macOS, Windows and Linux. If something doesn't work as described, see [TROUBLESHOOTING.md](TROUBLESHOOTING.md).

- [1. Pick a way to run it](#1-pick-a-way-to-run-it)
- [2. Install the standalone app](#2-install-the-standalone-app)
- [3. Or install from source (Node.js)](#3-or-install-from-source-nodejs)
- [4. Check the setup](#4-check-the-setup)
- [5. Check files for AI metadata](#5-check-files-for-ai-metadata)
- [6. Remove AI metadata](#6-remove-ai-metadata)
- [7. Remove all metadata](#7-remove-all-metadata)
- [8. Undo: put the originals back](#8-undo-put-the-originals-back)
- [9. Save a report](#9-save-a-report)
- [10. Choose what is checked](#10-choose-what-is-checked)
- [11. Settings file and your own rules](#11-settings-file-and-your-own-rules)
- [12. Update](#12-update)
- [13. Uninstall](#13-uninstall)

## 1. Pick a way to run it

| Way | Needs | Good for |
|---|---|---|
| **Standalone app** | nothing (macOS and Linux use the system's Perl, which macOS includes) | most people: one file, no setup |
| **Web page** (`aiscrub ui`) | the app, or Node.js 22+ | clicking instead of typing; drag-and-drop copies |
| **Menu** (`aiscrub menu`) | the app, or Node.js 22+ | a terminal that asks one question at a time |
| **Commands** (`aiscrub scan …`) | the app, or Node.js 22+ | scripts, batches, exact control |

The app, the web page, the menu and the commands all do the same work with the same rules. The web page and the menu show the command they run, so you can reuse it later.

## 2. Install the standalone app

There are five files, one per system and processor:

| Your computer | File | How to tell |
|---|---|---|
| Mac with Apple silicon (M1 and later) | `aiscrub-macos-arm64` | Apple menu → **About This Mac** shows **Chip: Apple M…**; or `uname -m` prints `arm64` |
| Mac with Intel | `aiscrub-macos-x64` | **About This Mac** shows **Processor: … Intel …**; or `uname -m` prints `x86_64` |
| Windows 10 or 11, 64-bit | `aiscrub-windows-x64.exe` | **Settings → System → About → System type: 64-bit** |
| Linux, Intel/AMD | `aiscrub-linux-x64` | `uname -m` prints `x86_64` |
| Linux, ARM (Raspberry Pi 4/5 with a 64-bit system, ARM servers) | `aiscrub-linux-arm64` | `uname -m` prints `aarch64` |

Each file is about 150–200 MB, because it includes Node.js, ExifTool, ffmpeg and the Content Credentials reader. On Windows on ARM, the x64 file should run through Windows 11's built-in emulation, but it hasn't been tested there. The Linux files need a glibc-based system (Ubuntu, Debian, Fedora, Mint, …). Alpine and other musl-based systems aren't supported.

### 2.1 Get the file

Pick one:

- **From a release:** the repository's **Releases** page, once a release has been published. Download your file and `SHA256SUMS.txt`.
- **From a build run:** on GitHub, **Actions → build-app**, open a successful run, then download `aiscrub-<system>` under **Artifacts**. It comes as a ZIP: unzip it. Artifacts are kept for 14 days. Downloading them needs a GitHub account with access to the repository.
- **Build it yourself:** see [Build the app yourself](#24-build-the-app-yourself). An app you build on your own computer has none of the download warnings below.

### 2.2 Check the download (recommended)

Compare the file's SHA-256 with the line for it in `SHA256SUMS.txt` (or the `.sha256` file next to it). The two must be the same.

macOS:

```bash
shasum -a 256 aiscrub-macos-arm64
```

Linux:

```bash
sha256sum aiscrub-linux-x64
```

Windows (PowerShell):

```powershell
Get-FileHash .\aiscrub-windows-x64.exe
```

If the values differ, the download is damaged or was changed. Delete the file and download it again. Don't run it.

### 2.3 First run

**macOS.** Open **Terminal** (in Applications → Utilities), go to the folder with the file, and run:

```bash
cd ~/Downloads
```

```bash
chmod +x aiscrub-macos-arm64
```

```bash
xattr -d com.apple.quarantine aiscrub-macos-arm64
```

```bash
./aiscrub-macos-arm64 doctor
```

- `chmod +x` makes the file runnable. Downloads lose that permission.
- `xattr -d com.apple.quarantine` tells macOS you trust this file. It's needed because the app isn't signed with an Apple Developer ID. If it says `No such xattr`, the file wasn't quarantined, which is fine.
- Instead of `xattr`, you can try to open it once, then go to **System Settings → Privacy & Security**, scroll down and click **Open Anyway**.

To type just `aiscrub` from any folder, move it onto your PATH:

```bash
sudo mkdir -p /usr/local/bin
```

```bash
sudo mv aiscrub-macos-arm64 /usr/local/bin/aiscrub
```

Double-clicking the file in Finder opens it in a Terminal window with the [menu](#1-pick-a-way-to-run-it).

**Windows.** Double-click `aiscrub-windows-x64.exe`. The app isn't code-signed, so the first time Windows SmartScreen may say **Windows protected your PC**. Click **More info → Run anyway**. A window opens with the menu. Choose **6) Check that everything works**.

From PowerShell, in the folder with the file:

```powershell
.\aiscrub-windows-x64.exe doctor
```

```powershell
.\aiscrub-windows-x64.exe scan "$HOME\Downloads"
```

To type just `aiscrub` from any folder:

1. Make a folder such as `C:\Users\<you>\bin`.
2. Move the file there and rename it `aiscrub.exe`.
3. Add the folder to your PATH: **Start → "Edit environment variables for your account" → Path → Edit → New**.
4. Open a new PowerShell window.

**Linux.**

```bash
chmod +x aiscrub-linux-x64
```

```bash
./aiscrub-linux-x64 doctor
```

To put it on your PATH (`~/.local/bin` is on the PATH on most desktop systems once it exists; log out and in again the first time):

```bash
mkdir -p ~/.local/bin && mv aiscrub-linux-x64 ~/.local/bin/aiscrub
```

ExifTool needs Perl. Almost every Linux system has it. If `doctor` says Perl is missing, install it: `sudo apt install perl` (Debian, Ubuntu, Mint) or `sudo dnf install perl` (Fedora).

**What happens on first start (all systems).** The app unpacks its files once (about 170 MB, a few seconds), checks each one's SHA-256, then runs. It unpacks into this folder:

| System | Folder |
|---|---|
| macOS | `~/Library/Caches/aiscrub` |
| Linux | `~/.cache/aiscrub` (or `$XDG_CACHE_HOME/aiscrub`) |
| Windows | `%LOCALAPPDATA%\aiscrub` |

Later starts take a fraction of a second. To use another folder, set the environment variable `AISCRUB_CACHE_DIR`. Folders left by older versions are removed after a week unused.

### 2.4 Build the app yourself

You need Node.js 22 or newer, once, for the build. See [section 3](#3-or-install-from-source-nodejs) for how to get it and the project.

```bash
cd ai-metadata-scrubber
```

```bash
npm ci
```

```bash
npm run build:app
```

This builds for the computer you run it on:

1. It downloads Node.js 26 from nodejs.org and checks it against a pinned SHA-256.
2. It checks the bundled ffmpeg and C2PA library against their pins.
3. It writes `release/aiscrub-<system>-<cpu>`, a `.sha256` file and `release/THIRD-PARTY-NOTICES.txt`.

It then tests the new app: `doctor`, then scan, clean, scan again and restore on a sample image. The last lines should be:

```
The app found, removed and restored the sample's Content Credentials.
Done.
```

The build takes a minute or two. To build for other systems, use **Actions → build-app → Run workflow** on GitHub: each system is built on its own machine there.

## 3. Or install from source (Node.js)

Use this if you want the web page or menu launchers, want to change the code, or want the library.

**Prerequisites:**

- **Node.js 22 or newer.** Check with `node --version`.
  - macOS: the installer from [nodejs.org](https://nodejs.org), or `brew install node`.
  - Windows: the installer from nodejs.org, or `winget install OpenJS.NodeJS.LTS`.
  - Linux: many distributions ship an older Node. If `node --version` shows less than v22, use the nodejs.org download page, which also explains version managers such as nvm.
- **Perl** on macOS and Linux (see above). On Windows, ExifTool brings its own.
- **Git** (optional), to download with `git clone` and update with `git pull`. Without Git, use **Code → Download ZIP** on GitHub.

**Steps:**

```bash
git clone https://github.com/jptorres26/ai-metadata-scrubber.git
```

```bash
cd ai-metadata-scrubber
```

```bash
npm ci
```

```bash
npm run build
```

```bash
node dist/cli.js doctor
```

To type `aiscrub` from anywhere, run `npm link` (on macOS and Linux it may need `sudo`). Otherwise use `node dist/cli.js` wherever this guide says `aiscrub`.

- **Expected:** `npm ci` ends with `added … packages` and `found 0 vulnerabilities`, and `doctor` ends with `Everything aiscrub needs is working.`
- **With npm 12 or newer:** `npm ci` runs two packages' install scripts because `package.json` approves them (`allowScripts`). If npm says a script was blocked, see [TROUBLESHOOTING.md](TROUBLESHOOTING.md#npm-says-an-install-script-was-blocked).

**Launchers:** the project has one folder per system. Its files set everything up on first use (with `npm ci`, which never changes `package-lock.json`), and rebuild on every start:

| Folder | Web page | Menu | How to start |
|---|---|---|---|
| `macOS/` | `aiscrub-ui.command` | `aiscrub-menu.command` | double-click |
| `Windows/` | `aiscrub-ui.cmd` | `aiscrub-menu.cmd` | double-click |
| `Linux/` | `aiscrub-ui.sh` | `aiscrub-menu.sh` | in a terminal: `sh Linux/aiscrub-ui.sh` |

They work from wherever they're started, as long as they stay in their folder inside the project. The first time on macOS, the system may refuse to open a `.command` file. Go to **System Settings → Privacy & Security**, scroll down and click **Open Anyway**.

## 4. Check the setup

```bash
aiscrub doctor
```

Or in the menu: **6) Check that everything works**. Each line shows a part, its version, where it comes from (bundled, system or config), and whether it works:

```
✓ ExifTool 13.69 (bundled)
✓ Perl 5.38.2 (system)
✓ ffmpeg 7.1 (system)
✓ C2PA reader 0.12.5 (bundled)

Everything aiscrub needs is working.
```

- `✓` works.
- `!` works, with advice. The usual one is ffmpeg: no ffmpeg was found on the computer, so aiscrub uses its bundled copy, which is an older release. Installing a current ffmpeg is optional, and aiscrub then uses it automatically: `brew install ffmpeg` (macOS), `winget install ffmpeg` (Windows) or `sudo apt install ffmpeg` (Debian/Ubuntu).
- `✗` doesn't work. The line says why and what to do. `doctor` then exits with code 2.

Add `--json` for machine-readable output (useful in a bug report).

## 5. Check files for AI metadata

Checking never changes a file.

**Web page:**

1. Run `aiscrub ui`. Your browser opens the page; if not, open the address the terminal prints.
2. On **Files on this computer**, paste a file or folder path, or click **Browse…**.
3. Click **Check for AI metadata**.
4. Each file is listed with its findings. Use the **Needs attention** filter to hide the clean ones.

**Menu:** run `aiscrub` (or `aiscrub menu`), choose **1) Check files for AI metadata**, drag a file or folder into the window and press Enter, and answer the questions (Enter picks the suggested answer).

**Command:**

```bash
aiscrub scan ~/Pictures/export
```

Folders are checked with all their subfolders. Add `--no-recursive` to stay at the top level. Expected output:

```
○ export/holiday.png [PNG] no AI metadata
● export/robot.png [PNG] 1 finding
    high  gen-params  PNG:Parameters                     a robot reading a book Steps: 30, Sampler: DPM++ 2M, CFG scale: 7

2 file(s) scanned: 1 with AI metadata.
```

- **Confidence:** `high` means the file says it outright (Content Credentials, IPTC "trained algorithmic media", generation settings). `medium` means a field names an AI tool. `low` means a hint: free text such as "made with AI", a code library known for writing files, or an Office file built by a program. Low findings can be wrong, so read them before removing.
- **Exit code:** `0` nothing found, `1` something found, `2` errors or files that couldn't be fully checked.

The categories and rules are listed in the README under [What it detects](../README.md#what-it-detects), or run `aiscrub rules`.

## 6. Remove AI metadata

Only the matched fields are removed. Camera details, GPS, dates, copyright and colour profile stay.

**Before you start:**

- **Run a check first** (section 5) and read the findings.
- **Keep backups on** (the default). Each original is copied to `<name>.aiscrub.bak` next to it before anything changes.
- **Make sure there's room** on the disk for those copies.

**Web page:** after a check, click **Remove AI metadata…**. A preview lists what will be removed from each file, and nothing changes until you click **Yes, change these files**.

**Menu:** **2) Remove AI metadata**. It shows a preview and asks **Go ahead?** Only **y** changes files.

**Command.** Preview first, then remove:

```bash
aiscrub clean ~/Pictures/export --dry-run
```

```bash
aiscrub clean ~/Pictures/export
```

`--dry-run` lists each file as `would remove` with the exact deletions, and changes nothing. The real run prints:

```
cleaned  export/robot.png
    exiftool -PNG:Parameters=
    backup: export/robot.png.aiscrub.bak

2 file(s): 1 cleaned, 1 nothing-found.
```

**What happens to each file:**

1. It is scanned again.
2. It is backed up.
3. The matched fields are removed.
4. It is scanned once more, and for images, video and audio, the pixel or sound data is checked to be unchanged.

If anything went wrong, the original is put back automatically. The file's modification date is kept.

**When a result isn't `cleaned`:**

- `partly cleaned`: something couldn't be removed from that format. It is listed under `left:`, and a `note:` says why. Office files built by a program (`office-build`) can only be fixed by opening them in Word, Excel or PowerPoint and using **Save As**.
- `skipped`: the format can only be read, the file is password-protected, or a different backup already exists. The note says which.
- `error`: nothing was changed. The original is untouched.

## 7. Remove all metadata

This removes every metadata field, AI or not, except the rotation (`Orientation`) and colour profile (`ICC_Profile`). Use it when you want a file with no history at all.

- Web page: **Remove ALL metadata…**
- Menu: **3) Remove ALL metadata**
- Command: `aiscrub clean --strip-all ~/Pictures/export`

To keep more, add `--keep Orientation,ICC_Profile,Copyright` (tag names as ExifTool spells them). Backups work as in section 6.

## 8. Undo: put the originals back

Restore renames each `<name>.aiscrub.bak` back into place, so the original returns byte for byte.

- Web page: **Undo: put originals back…**
- Menu: **4) Undo: put the original files back**
- Command:

```bash
aiscrub restore ~/Pictures/export
```

Expected output:

```
restored  export/robot.png

1 restored, 1 had no backup (never changed by clean, or already restored with --delete-backup).
```

- **Backups are kept** after a restore. Add `--delete-backup` to remove them once you are sure.
- **`Nothing restored: no backups found`** means there was nothing to undo: either `clean` never changed these files, or the backups were deleted.
- **Without a backup, nothing can be undone.** That's the case after `--no-backup`, or once the backups are deleted. Delete backups only after you've checked the cleaned files.

## 9. Save a report

A report records what was checked or cleaned: each file's SHA-256 and size before and after, every finding, what happened to it, the backup path, and the aiscrub and ExifTool versions.

- Web page: **Save the report** after a check or clean.
- Menu: it offers to save one (yes by default) in the `aiscrub-reports` folder in your home folder.
- Command: add `--report` with a file name ending in `.html` (to read or print), `.csv` (Excel, Numbers) or `.json` (other programs).

```bash
aiscrub clean ~/Pictures/export --report ~/Desktop/clean-report.html
```

## 10. Choose what is checked

| To… | Add |
|---|---|
| check only some file types | `--include "*.png,*.jpg"` |
| skip files or folders | `--exclude "drafts/**"` |
| stay out of subfolders | `--no-recursive` |
| act only on definite AI metadata | `--min-confidence high` |
| act only on some categories | `--category c2pa,iptc-source,gen-params` |
| turn off one rule | `--disable-rule <id>` (ids from `aiscrub rules`) |
| get output for a script | `--json` |

The web page and the menu offer the same choices as checkboxes and questions.

## 11. Settings file and your own rules

Put an `aiscrub.config.json` in the folder you run aiscrub from, or pass `--config <file>`. Start from [`aiscrub.config.example.json`](../aiscrub.config.example.json). Every optional check is on by default, so most people never need one. Use it to:

- add your own detection rules (see [Custom rules](../README.md#custom-rules));
- name your own PNG text keywords (`pngKeywords`);
- change the backup suffix (`backupSuffix`);
- point at a specific ffmpeg (`ffmpegPath`).

A mistake in the file stops aiscrub with a message naming the setting (for example `minConfidence must be one of low, medium, high`).

## 12. Update

- **Standalone app:** download the new file and replace the old one (check its SHA-256 as in 2.2). On macOS, run `chmod +x` and `xattr -d com.apple.quarantine` on the new file again. On first start it unpacks its files once more.
- **From source:** in the project folder run `git pull`, then `npm ci`, then `npm run build`. The double-click launchers do the install and build steps for you. If `git pull` complains about local changes to `package-lock.json`, see [TROUBLESHOOTING.md](TROUBLESHOOTING.md#git-pull-says-local-changes-would-be-overwritten).

## 13. Uninstall

1. **Delete the app file.** Or, for a source install, run `npm unlink -g ai-metadata-scrubber` (if you used `npm link`) and delete the project folder.
2. **Delete the cache folder** listed in 2.3.
3. **Deal with backups.** Leftover backups are ordinary files named `*.aiscrub.bak` next to the files you cleaned. Restore or delete them as you prefer.
