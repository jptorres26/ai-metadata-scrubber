#!/usr/bin/env node
import { red } from "./report.js";
import { runCli } from "./run.js";

// Output piped into `head` and the like: stop quietly when the reader goes away.
process.stdout.on("error", (err: NodeJS.ErrnoException) => {
  if (err.code === "EPIPE") process.exit(process.exitCode ?? 0);
  throw err;
});

runCli(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (err) => {
    process.stderr.write(`${red("aiscrub:")} ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 2;
  },
);
