import { lstat, readdir } from "node:fs/promises";
import { join, resolve, sep } from "node:path";

export interface WalkOptions {
  recursive?: boolean;
  /** Globs a file must match (any). Empty = all files. */
  include?: string[];
  /** Globs that exclude a file or directory. */
  exclude?: string[];
  /** Skip files ending in these suffixes (backups). */
  skipSuffixes?: string[];
  /** Called for paths that are skipped with a reason worth telling the user. */
  onSkip?: (path: string, reason: string) => void;
}

export const DefaultExcludes = ["**/node_modules/**", "**/.git/**"];

/** Minimal glob → RegExp: `**` any path, `*` within a segment, `?` one char. Case-insensitive. Matched against "/"-separated paths. */
export function globToRegExp(glob: string): RegExp {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === "*") {
      if (glob[i + 1] === "*") {
        const slashAfter = glob[i + 2] === "/";
        re += slashAfter ? "(?:.*/)?" : ".*";
        i += slashAfter ? 2 : 1;
      } else re += "[^/]*";
    } else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  // A glob without a slash matches the base name anywhere.
  return glob.includes("/") ? new RegExp(`^(?:.*/)?${re}$`, "i") : new RegExp(`(?:^|/)${re}$`, "i");
}

const toPosix = (p: string) => p.split(sep).join("/");

/** Expand files and directories into a list of regular files. Symlinks are not followed. */
export async function* walk(paths: string[], opts: WalkOptions = {}): AsyncGenerator<string> {
  const include = (opts.include ?? []).map(globToRegExp);
  const exclude = [...DefaultExcludes, ...(opts.exclude ?? [])].map(globToRegExp);
  const skipSuffixes = opts.skipSuffixes ?? [];
  const seen = new Set<string>();

  const excluded = (p: string) => exclude.some((re) => re.test(toPosix(p)) || re.test(toPosix(p) + "/"));
  const included = (p: string) => include.length === 0 || include.some((re) => re.test(toPosix(p)));

  async function* visit(path: string, top: boolean): AsyncGenerator<string> {
    let st;
    try {
      st = await lstat(path);
    } catch (err) {
      opts.onSkip?.(path, (err as NodeJS.ErrnoException).code === "ENOENT" ? "not found" : (err as Error).message);
      return;
    }
    if (st.isSymbolicLink()) {
      opts.onSkip?.(path, "symbolic link (not followed)");
      return;
    }
    if (st.isDirectory()) {
      // Without -r a directory argument yields only its direct files.
      if (!top && (!opts.recursive || excluded(path))) return;
      let entries;
      try {
        entries = await readdir(path, { withFileTypes: true });
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        opts.onSkip?.(path, code === "EACCES" || code === "EPERM" ? "folder can't be opened (permission denied)" : `folder can't be read (${(err as Error).message})`);
        return;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const e of entries) {
        const child = join(path, e.name);
        if (e.isDirectory() && !opts.recursive) continue;
        yield* visit(child, false);
      }
      return;
    }
    if (!st.isFile()) return;
    if (skipSuffixes.some((s) => path.endsWith(s)) || path.endsWith("_original")) return;
    if (excluded(path) || !included(path)) return;
    const abs = resolve(path);
    if (seen.has(abs)) return;
    seen.add(abs);
    yield path;
  }

  for (const p of paths) yield* visit(p, true);
}
