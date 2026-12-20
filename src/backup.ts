import { createHash } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import { access, copyFile, rename, rm, stat, utimes } from "node:fs/promises";

export const DefaultBackupSuffix = ".aiscrub.bak";

export async function exists(path: string): Promise<boolean> {
  try {
    await access(path, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

/** Copy `from` to `to`, keeping the source's access and modification times. */
async function copyKeepingTimes(from: string, to: string, flags = 0): Promise<void> {
  const st = await stat(from);
  await copyFile(from, to, flags);
  await utimes(to, st.atime, st.mtime);
}

/**
 * Copy `file` to `file + suffix`, keeping its dates. Never overwrites an
 * existing backup: COPYFILE_EXCL makes the copy fail if one is already there.
 */
export async function createBackup(file: string, suffix = DefaultBackupSuffix): Promise<string> {
  const backup = file + suffix;
  await copyKeepingTimes(file, backup, constants.COPYFILE_EXCL);
  return backup;
}

/**
 * Put the backup back in place of `file`, with the backup's dates. Copies to
 * a temp name first, then renames over the file, so a failure part-way never
 * leaves a half-written file. Works when `file` itself no longer exists.
 */
export async function restoreBackup(file: string, suffix = DefaultBackupSuffix, deleteBackup = false): Promise<void> {
  const backup = file + suffix;
  if (!(await exists(backup))) throw new Error(`No backup found: ${backup}`);
  const tmp = `${file}.aiscrub-restore-${process.pid}`;
  try {
    await copyKeepingTimes(backup, tmp);
    await rename(tmp, file);
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
  if (deleteBackup) await rm(backup);
}

async function sha256File(path: string): Promise<string> {
  const h = createHash("sha256");
  for await (const chunk of createReadStream(path)) h.update(chunk as Buffer);
  return h.digest("hex");
}

/** True when both files have the same bytes. */
export async function sameContent(a: string, b: string): Promise<boolean> {
  const [sa, sb] = await Promise.all([stat(a), stat(b)]);
  if (sa.size !== sb.size) return false;
  const [ha, hb] = await Promise.all([sha256File(a), sha256File(b)]);
  return ha === hb;
}
