import { constants } from "node:fs";
import { access, copyFile, rename, rm } from "node:fs/promises";

export const DefaultBackupSuffix = ".aiscrub.bak";

export async function exists(path: string): Promise<boolean> {
  try {
    await access(path, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Copy `file` to `file + suffix`. Never overwrites an existing backup:
 * COPYFILE_EXCL makes the copy fail if one is already there.
 */
export async function createBackup(file: string, suffix = DefaultBackupSuffix): Promise<string> {
  const backup = file + suffix;
  await copyFile(file, backup, constants.COPYFILE_EXCL);
  return backup;
}

/**
 * Put the backup back in place of `file`. Copies to a temp name first, then
 * renames over the file, so a failure part-way never leaves a half-written file.
 */
export async function restoreBackup(file: string, suffix = DefaultBackupSuffix, deleteBackup = false): Promise<void> {
  const backup = file + suffix;
  if (!(await exists(backup))) throw new Error(`No backup found: ${backup}`);
  const tmp = `${file}.aiscrub-restore-${process.pid}`;
  await copyFile(backup, tmp);
  try {
    await rename(tmp, file);
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
  if (deleteBackup) await rm(backup);
}
