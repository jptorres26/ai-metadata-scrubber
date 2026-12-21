import { mkdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface, type Interface } from "node:readline";
import { bold, dim, green, red, yellow } from "./report.js";
import { CategoryInfos, FileTypePresets } from "./presets.js";
import { runCli, type RunHooks } from "./run.js";
import type { FileCleanResult } from "./scrubber.js";

/**
 * Step-by-step terminal menu. It asks plain questions, builds the same
 * `aiscrub ...` command line a terminal user would type, shows it, and runs it.
 */

class MenuClosed extends Error {}

interface Choice<T> {
  label: string;
  hint?: string;
  value: T;
}

export interface MenuIO {
  input: NodeJS.ReadableStream;
  output: NodeJS.WritableStream;
}

class Prompter {
  // Lines typed (or piped) ahead of the question that reads them. Kept here rather than using
  // readline's async iterator, which on newer Node drops buffered lines once the input closes.
  private readonly queued: string[] = [];
  private waiting: ((line: string | undefined) => void) | undefined;
  private closed = false;
  busy = false;

  constructor(
    private readonly rl: Interface,
    private readonly out: NodeJS.WritableStream,
  ) {
    rl.on("line", (line) => {
      const w = this.waiting;
      this.waiting = undefined;
      if (w) w(line);
      else this.queued.push(line);
    });
    rl.on("close", () => {
      this.closed = true;
      const w = this.waiting;
      this.waiting = undefined;
      w?.(undefined);
    });
    rl.on("SIGINT", () => {
      if (this.busy) {
        // Ctrl+C while a command runs: stop now. Files are written via ExifTool's
        // temp-file-then-rename and backups exist, so an interrupt leaves no half-written file.
        this.out.write(`\n${yellow("Stopped.")}\n`);
        process.exit(130);
      }
      rl.close();
    });
  }

  say(text = ""): void {
    this.out.write(text + "\n");
  }

  async ask(question: string): Promise<string> {
    if (this.closed) {
      // Input already ended (piped answers): newer Node refuses prompt() on a closed readline.
      this.out.write(question);
    } else {
      this.rl.setPrompt(question);
      this.rl.prompt();
    }
    const line = this.queued.length ? this.queued.shift() : this.closed ? undefined : await new Promise<string | undefined>((ok) => (this.waiting = ok));
    if (line === undefined) throw new MenuClosed();
    return line.trim();
  }

  async choose<T>(title: string, choices: Choice<T>[], defaultIndex = 0): Promise<T> {
    this.say(`\n${bold(title)}`);
    choices.forEach((c, i) => this.say(`  ${bold(String(i + 1))}) ${c.label}${c.hint ? dim(`  ${c.hint}`) : ""}`));
    for (;;) {
      const a = await this.ask(`Choose 1-${choices.length} ${dim(`[Enter = ${defaultIndex + 1}]`)}: `);
      if (a === "") return choices[defaultIndex]!.value;
      const n = Number(a);
      if (Number.isInteger(n) && n >= 1 && n <= choices.length) return choices[n - 1]!.value;
      this.say(yellow(`  Please type a number from 1 to ${choices.length}.`));
    }
  }

  async chooseMany<T>(title: string, choices: Choice<T>[]): Promise<T[]> {
    this.say(`\n${bold(title)}`);
    choices.forEach((c, i) => this.say(`  ${bold(String(i + 1))}) ${c.label}${c.hint ? dim(`  ${c.hint}`) : ""}`));
    for (;;) {
      const a = await this.ask(`Type the numbers, separated by commas (e.g. 1,3) ${dim("[Enter = all]")}: `);
      if (a === "") return choices.map((c) => c.value);
      const nums = a.split(/[\s,]+/).filter(Boolean).map(Number);
      if (nums.length && nums.every((n) => Number.isInteger(n) && n >= 1 && n <= choices.length)) {
        return [...new Set(nums)].map((n) => choices[n - 1]!.value);
      }
      this.say(yellow(`  Please use numbers from 1 to ${choices.length}, like 1,3.`));
    }
  }

  async yesNo(question: string, defaultYes: boolean): Promise<boolean> {
    for (;;) {
      const a = (await this.ask(`${question} ${dim(defaultYes ? "[Y/n]" : "[y/N]")} `)).toLowerCase();
      if (a === "") return defaultYes;
      if (["y", "yes"].includes(a)) return true;
      if (["n", "no"].includes(a)) return false;
      this.say(yellow("  Please answer y or n."));
    }
  }
}

/**
 * Turn what a user typed or dragged into the window into a path:
 * strips the quotes Windows/Finder add, undoes macOS/Linux backslash escapes
 * ("My\ Photos"), and expands a leading "~".
 */
export function parsePathInput(raw: string, platform: NodeJS.Platform = process.platform): string {
  let s = raw.trim();
  if (s.startsWith("& ")) s = s.slice(2).trim(); // PowerShell drag-and-drop prefix
  const quoted = /^(['"])(.*)\1$/.exec(s);
  if (quoted) s = quoted[2]!;
  else if (platform !== "win32") s = s.replace(/\\(.)/g, "$1");
  // join() uses this computer's separator, so "~/Pictures" on Windows is C:\Users\me\Pictures.
  if (s === "~") s = homedir();
  else if (s.startsWith("~/") || (platform === "win32" && s.startsWith("~\\"))) s = join(homedir(), s.slice(2));
  return s;
}

/** Quote an argument for display so it can be copied into a terminal. */
export function shellQuote(arg: string): string {
  if (/^[\w@%+=:,./\\-]+$/.test(arg)) return arg;
  return `"${arg.replace(/(["\\$`])/g, "\\$1")}"`;
}

const FileTypes: Choice<string[]>[] = [
  ...FileTypePresets.map((p) => ({ label: p.label, hint: p.hint, value: p.include })),
  { label: "Let me type a pattern", hint: "like *.png", value: ["custom"] },
];

const Categories: Choice<string>[] = CategoryInfos.map((c) => ({ label: c.label, hint: c.hint, value: c.id }));

type Action = "scan" | "clean" | "strip" | "restore" | "rules" | "doctor" | "quit";

export async function runMenu(io: MenuIO = { input: process.stdin, output: process.stdout }): Promise<number> {
  const tty = (io.output as NodeJS.WriteStream).isTTY === true && (io.input as NodeJS.ReadStream).isTTY === true;
  const rl = createInterface({ input: io.input, output: io.output, terminal: tty });
  const p = new Prompter(rl, io.output);
  let lastExit = 0;

  p.say(bold("aiscrub: find and remove AI metadata from your files"));
  p.say(dim("Answer each question and press Enter. Pressing Enter on its own picks the suggested answer. Ctrl+C quits."));

  try {
    for (;;) {
      const action = await p.choose<Action>("What would you like to do?", [
        { label: "Check files for AI metadata", hint: "changes nothing", value: "scan" },
        { label: "Remove AI metadata", hint: "keeps everything else; backs up first", value: "clean" },
        { label: "Remove ALL metadata", hint: "keeps only rotation and colour profile", value: "strip" },
        { label: "Undo: put the original files back", hint: "from the backups", value: "restore" },
        { label: "Show what it looks for", value: "rules" },
        { label: "Check that everything works", hint: "ExifTool, ffmpeg, Content Credentials reader", value: "doctor" },
        { label: "Quit", value: "quit" },
      ]);
      if (action === "quit") break;

      if (action === "rules" || action === "doctor") {
        await run(p, [action]);
        await p.ask(dim("\nPress Enter to go back to the menu. "));
        continue;
      }

      const argv: string[] = [action === "strip" ? "clean" : action];
      const paths = await askPaths(p);
      if (await anyDirectory(paths)) {
        argv.push((await p.yesNo("\nAlso look inside subfolders?", true)) ? "-r" : "--no-recursive");
      }

      if (action !== "restore") {
        let include = await p.choose("Which files?", FileTypes);
        if (include[0] === "custom") {
          const pat = await p.ask("Pattern, e.g. *.png (several: *.png,*.jpg): ");
          include = pat.split(",").map((x) => x.trim()).filter(Boolean);
        }
        if (include.length) argv.push("--include", include.join(","));
      }

      if (action === "scan" || action === "clean") {
        const scope = await p.choose("What should count as AI metadata?", [
          { label: "Everything it knows about", hint: "recommended", value: "all" },
          { label: "Only definite AI markers", hint: "Content Credentials, \"made by AI\" labels, prompts", value: "high" },
          { label: "Let me pick", value: "pick" },
        ]);
        if (scope === "high") argv.push("--min-confidence", "high");
        if (scope === "pick") {
          const cats = await p.chooseMany("Which kinds?", Categories);
          if (cats.length < Categories.length) argv.push("--category", cats.join(","));
        }
      }

      let preview = false;
      if (action === "clean" || action === "strip") {
        if (action === "strip") argv.push("--strip-all");
        p.say(dim("\nA backup is a copy of each original, saved next to it as <name>.aiscrub.bak, so you can undo."));
        if (!(await p.yesNo("Keep a backup of each original?", true))) {
          p.say(red("Without backups the changes cannot be undone."));
          if ((await p.ask("Type yes to continue without backups, or press Enter to keep them: ")).toLowerCase() === "yes") {
            argv.push("--no-backup", "--yes");
          }
        }
        preview = await p.yesNo("Preview the changes before making them?", true);
      }

      if (action === "restore") {
        if (await p.yesNo("\nDelete the backup copies after restoring?", false)) argv.push("--delete-backup");
      }

      // The report goes in its own folder, so it is never mixed in with (or checked along with) the files.
      let report: string[] = [];
      if (action !== "restore") {
        const folder = join(homedir(), "aiscrub-reports");
        if (await p.yesNo(`Save a report (a web page listing what was found and done, with each file's fingerprint) in ${folder}?`, true)) {
          await mkdir(folder, { recursive: true });
          report = ["--report", join(folder, `aiscrub-report-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}.html`)];
        }
      }

      const real = [...argv, ...report, ...paths];
      argv.push(...paths);

      if (preview) {
        let planned = 0;
        await run(p, [...argv, "--dry-run"], {
          onResults: (_c, rs) => (planned = (rs as FileCleanResult[]).filter((r) => r.status === "planned").length),
        });
        if (planned === 0) {
          p.say(green("\nNothing to change."));
        } else if (await p.yesNo(`\nGo ahead and change ${planned} file${planned === 1 ? "" : "s"}?`, false)) {
          lastExit = await run(p, real);
          p.say(outcome(action, lastExit));
        } else {
          p.say("No files were changed.");
        }
      } else {
        lastExit = await run(p, real);
        p.say(outcome(action, lastExit));
      }
      await p.ask(dim("\nPress Enter to go back to the menu. "));
    }
  } catch (err) {
    if (!(err instanceof MenuClosed)) throw err;
    p.say("");
  } finally {
    rl.close();
  }
  p.say("Bye.");
  return lastExit;
}

async function askPaths(p: Prompter): Promise<string[]> {
  p.say(`\n${bold("Which file or folder?")}`);
  p.say(dim("Drag it into this window, or type its path, then press Enter."));
  const paths: string[] = [];
  for (;;) {
    const raw = await p.ask(paths.length ? `Another one? ${dim("[Enter = done]")}: ` : "Path: ");
    if (raw === "") {
      if (paths.length) return paths;
      continue;
    }
    const path = parsePathInput(raw);
    try {
      await stat(path);
      paths.push(path);
    } catch {
      p.say(yellow(`  Can't find "${path}". Check the spelling, or drag the file or folder into the window.`));
    }
  }
}

async function anyDirectory(paths: string[]): Promise<boolean> {
  for (const path of paths) if ((await stat(path)).isDirectory()) return true;
  return false;
}

async function run(p: Prompter, argv: string[], hooks?: RunHooks): Promise<number> {
  p.say(`\n${dim("Running:")} aiscrub ${argv.map(shellQuote).join(" ")}\n`);
  p.busy = true;
  try {
    return await runCli(argv, hooks);
  } catch (err) {
    p.say(red(`Error: ${err instanceof Error ? err.message : String(err)}`));
    return 2;
  } finally {
    p.busy = false;
  }
}

function outcome(action: Action, code: number): string {
  if (action === "scan") {
    return code === 0 ? green("\nNo AI metadata found.") : code === 1 ? yellow("\nAI metadata found: see the list above.") : red("\nSome files could not be read, or not fully: see above.");
  }
  if (action === "restore") return code === 0 ? green("\nDone.") : red("\nSome files could not be restored: see above.");
  return code === 0
    ? green("\nDone.")
    : code === 1
      ? yellow("\nDone, but some items could not be removed or some files were skipped: see above.")
      : red("\nSomething went wrong: see the messages above.");
}
