# Security

aiscrub reads files that may come from anyone, and rewrites them in place. A file that makes it
crash, hang, write outside the file it was given, or report "clean" while AI metadata is left
behind is a security bug. So is any way for a web page or another program to use the local web
interface (`aiscrub ui`) without the sign-in link printed in the terminal.

## Reporting a problem

Please report it privately, not in a public issue:

1. Open the repository's **Security** tab and choose **Report a vulnerability** (GitHub's private
   vulnerability reporting).
2. Describe what happens and how to reproduce it. A sample file helps; if it holds anything
   private, say so and describe it instead of attaching it.

This is a volunteer project, so a reply may take a few days. Once a fix is ready, it is released
and the report is published with credit to you, unless you'd rather not be named.

## Supported versions

Fixes go into the latest version on the `main` branch. Rebuild the standalone app after updating.

## What aiscrub already does to stay safe

- Files are rewritten to a temporary file and moved into place, with a backup by default; the result
  is re-scanned before it is accepted.
- Symbolic links are skipped, never followed. Archive members are unpacked under numbered names in a
  private temporary folder, with limits on count and size.
- Parsers of untrusted text work in a single pass, so crafted input can't make them take minutes.
- External programs (ExifTool, ffmpeg) get arguments as a list, never through a shell; ffmpeg paths
  are marked as plain files.
- The web interface listens on 127.0.0.1 only, checks the Host and Origin headers, needs a random
  sign-in token (kept in a SameSite=Strict cookie) and a custom header on every request, and sends a
  strict Content Security Policy. File contents are never inserted into the page as HTML.
- Downloaded binaries (ffmpeg, the C2PA library, and the Node.js built into the standalone app) are
  checked against SHA-256 values pinned in this repository.
