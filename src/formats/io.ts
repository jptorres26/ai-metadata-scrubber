import { chmod, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

/** Write `data` to `file` via a temporary file in the same folder, so a crash never leaves half a file. */
export async function writeAtomic(file: string, data: Buffer | string): Promise<void> {
  const tmp = join(dirname(file), `.${basename(file)}.aiscrub-${process.pid}-${Date.now()}.tmp`);
  const mode = (await stat(file)).mode & 0o7777;
  try {
    await writeFile(tmp, data, { flag: "wx", mode });
    await chmod(tmp, mode);
    await rename(tmp, file);
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
}
