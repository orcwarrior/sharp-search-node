// Smoke test CLI (sharp-search-node) — port of RAPORT.md §3 methodology:
// run the CLI per URL, check the expected phrase in the fetched text, print score.
// Usage (from a consumer dir or the repo): node test/smoke/smoke-cli.mjs [url...]
//   - in the repo: uses ./dist/cli.js (run `npm run build` first)
//   - as a consumer: uses node_modules/sharp-search-node/dist/cli.js
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// The .cmd shim npm installs for `bin` is a thin wrapper (node <cli.js> %*),
// so the same dist/cli.js is exercised either way; in a consumer install the
// subpath is not in `exports`, hence the direct path.
const here = fileURLToPath(new URL(".", import.meta.url));
const repoCli = join(here, "..", "..", "dist", "cli.js");
const CLI = existsSync(repoCli)
  ? repoCli
  : join(process.cwd(), "node_modules", "sharp-search-node", "dist", "cli.js");
const WORKERS = 4;

// (URL, expected phrase) — 17 sites from RAPORT.md, phrases from tests/bots.py
const SITES = [
  ["https://example.com/", "Example Domain"],
  ["https://en.wikipedia.org/wiki/Main_Page", "Wikipedia"],
  ["https://news.ycombinator.com/", "Hacker News"],
  ["https://www.scrapingcourse.com/cloudflare-challenge", "You bypassed the Cloudflare challenge"],
  ["https://stackoverflow.com/questions/11227809/why-is-processing-a-sorted-array-faster-than-processing-an-unsorted-array", "branch prediction"],
  ["https://www.npmjs.com/package/react", "JavaScript library"],
  ["https://medium.com/tag/programming", "Programming"],
  ["https://lore.kernel.org/lkml/", "PATCH"],
  ["https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=0000320193&type=10-K", "Apple Inc"],
  ["https://www.ebay.com/sch/i.html?_nkw=lego", "LEGO"],
  ["https://www.nytimes.com/section/technology", "Technology"],
  ["https://www.imdb.com/title/tt0111161/", "Shawshank"],
  ["https://www.reddit.com/r/programming/", "/r/programming/comments/"],
  ["https://www.linkedin.com/company/microsoft", "followers"],
  ["https://duckduckgo.com/html/?q=wikipedia", "wikipedia.org"],
  ["https://www.google.com/search?q=wikipedia", "wikipedia.org"],
  ["https://www.glassdoor.com/Overview/Working-at-Google-EI_IE9079.11,17.htm", "Google"],
];

function fetchOne(url) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, url], { windowsHide: true });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("close", (code) => resolve({ code, out, err }));
  });
}

async function failure(url, phrase) {
  const { code, out, err } = await fetchOne(url);
  if (code !== 0) return err.trim().replace(/\s+/g, " ").slice(0, 200) || `exit ${code}`;
  let page;
  try {
    page = JSON.parse(out);
  } catch {
    return "CLI output is not valid JSON";
  }
  const text = `${page.title ?? ""} ${page.text ?? ""}`;
  if (text.toLowerCase().includes(phrase.toLowerCase())) return null;
  return text.trim() ? `got "${text.replace(/\s+/g, " ").slice(0, 120)}…"` : "empty page";
}

const targets = process.argv.slice(2).length ? process.argv.slice(2).map((u) => [u, ""]) : SITES;
const results = [];
let i = 0;
async function worker() {
  while (i < targets.length) {
    const [url, phrase] = targets[i++];
    const reason = await failure(url, phrase);
    results.push({ url, phrase, reason });
    console.log(`${reason === null ? "✓" : "✗"} ${url}${reason ? `  ${reason}` : ""}`);
  }
}
await Promise.all(Array.from({ length: WORKERS }, worker));
const failed = results.filter((r) => r.reason !== null);
console.log(`\nScore: ${results.length - failed.length}/${results.length}`);
if (failed.length) {
  console.log(`Failed (${failed.length}):`);
  for (const r of failed) console.log(`  ${r.url}\n    ${r.reason}`);
}