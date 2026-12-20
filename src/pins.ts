/**
 * SHA-256 of the prebuilt binaries that two dependencies download while `npm install` runs.
 * Neither installer checks what it downloaded, so aiscrub does: the bundled ffmpeg is used only
 * when it matches, and `aiscrub doctor` and the standalone-app build check both.
 *
 * Computed from the official release files:
 *   ffmpeg-static 5.3.0  https://github.com/eugeneware/ffmpeg-static/releases/tag/b6.1.1 (ffmpeg-<platform>.gz, unpacked)
 *   c2pa-node 0.12.5     https://github.com/contentauth/c2pa-js/releases (c2pa-node_<target>-v0.12.5.zip, index.node)
 * Update these together with the package versions in package.json.
 */

export interface Pin {
  sha256: string;
  /** Version of the program inside, for messages. */
  version: string;
}

/** Keyed by `${process.platform}-${process.arch}`. */
export const FfmpegPins: Readonly<Record<string, Pin>> = {
  "darwin-arm64": { sha256: "a90e3db6a3fd35f6074b013f948b1aa45b31c6375489d39e572bea3f18336584", version: "6.0" },
  "darwin-x64": { sha256: "ebdddc936f61e14049a2d4b549a412b8a40deeff6540e58a9f2a2da9e6b18894", version: "6.1.1" },
  "linux-x64": { sha256: "e7e7fb30477f717e6f55f9180a70386c62677ef8a4d4d1a5d948f4098aa3eb99", version: "7.0.2" },
  "linux-arm64": { sha256: "6bb182d0d75d23028db82e9e4f723ca69b853d055698486e6984ddb2c06fb8ce", version: "7.0.2" },
  "win32-x64": { sha256: "04e1307997530f9cf2fe35cba2ca7e8875ca91da02f89d6c7243df819c94ad00", version: "6.1.1" },
};

export const C2paPins: Readonly<Record<string, Pin>> = {
  "darwin-arm64": { sha256: "1dcf3a03ad52dfefecc7d8ede527ff3fd9fff1cff68e1f55ceb9a7a43db56edf", version: "0.12.5" },
  "darwin-x64": { sha256: "3de365a2a447f4ed287aec9787de8ea38082d37ed1974fb45d86afb8ac11391a", version: "0.12.5" },
  "linux-x64": { sha256: "bc80d0450772609c9a95afe64c89cf338d022b9d502638502e2fd6b75372cca7", version: "0.12.5" },
  "linux-arm64": { sha256: "0f8a44218a57561a05d51169519a3871d3ef2ab773dbcecab9a7cd384921e775", version: "0.12.5" },
  "win32-x64": { sha256: "c542470012a132ba6c9a37e970b078bcad51b7dfd62fe5dd81c0e5735d937a5c", version: "0.12.5" },
};

export const platformKey = (): string => `${process.platform}-${process.arch}`;
