# Contributing

Thanks for helping. Bug reports, new detection rules and new file formats are all welcome.

## Setup

You need Node.js 22 or newer and, on macOS or Linux, `perl` (macOS includes it).

```bash
npm ci
npm test
```

`npm test` builds the project and runs every suite. The audio and video tests need ffmpeg; npm
installs a copy if your system has none. `npm run ui` and `npm run menu` start the web page and the
terminal menu.

npm 12 and newer run install scripts only for packages approved under `allowScripts` in
`package.json` (see the README). If you add or upgrade a package that needs one, read its script
first, then approve it with `npm install-scripts approve <package>`.

## Making a change

- Keep each pull request to one change, with a test that fails without it.
- Run `npm test` before you push; the same tests run on Linux, macOS and Windows for every pull
  request.
- Code that reads file contents must stay linear in the size of its input: no regex with
  `[\s\S]*?` between two markers, a leading `[ \t]*`, or unanchored lookaheads on untrusted text.
  Use the helpers in `src/formats/spans.ts`.
- A cleaner must never change the content itself (pixels, audio, text): only metadata. Tests compare
  a fingerprint of the content before and after.

## Adding a detection rule

Rules live in `src/rules/builtin.ts`. Give each one a real example of the metadata it matches
(where the tool writes it, and a sample value), a confidence level, and a test. A rule that can
also match files people make by hand belongs at `medium` or `low` confidence.

## Updating a pinned binary

`src/pins.ts` (ffmpeg, the C2PA library) and `NodeArchivePins` in `scripts/build-app.mjs` hold the
SHA-256 of each downloaded file. When you update one, take the new hash from the publisher's signed
or official checksum list, not from your own download, and say in the pull request where it came
from.

## Making a release

1. Set the new version in `package.json` (`npm version 0.2.0 --no-git-tag-version`), commit and push to `main`.
2. Tag that commit and push the tag: `git tag v0.2.0` then `git push origin v0.2.0`.
3. The **release** workflow checks that the tag matches `package.json`, builds and tests the app on all five systems, and creates a **draft** release with the five files, `SHA256SUMS.txt` and each system's `THIRD-PARTY-NOTICES`.
4. Open the draft on the Releases page, read it, and click **Publish** when it looks right. Nothing is public before that.

If you change what users do or see, update [docs/GUIDE.md](docs/GUIDE.md) and, for new messages, [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md).

## Reporting a security problem

Please don't open a public issue: see [SECURITY.md](SECURITY.md).
