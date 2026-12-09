#!/usr/bin/env node
/**
 * cli.ts — port of fetch.py's __main__: print the page as JSON (ensure_ascii=False, indent=1),
 * or the error message on stderr with exit code 1 (parity: `sys.exit(str(error))`).
 *
 * Usage: node dist/cli.js <url>
 */
import { writeSync } from "node:fs";
import { Unreadable } from "./fetch/errors.js";
import { fetch } from "./fetch/fetch.js";

try {
  const page = await fetch(process.argv[2] ?? "");
  writeSync(1, JSON.stringify(page, null, 1));
} catch (error) {
  if (error instanceof Unreadable) {
    writeSync(2, `${error.message}\n`);
    process.exit(1);
  }
  throw error;
}