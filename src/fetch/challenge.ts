/**
 * challenge.ts — port of fetch.py's run_scripts + challenge: run the page's scripts in a
 * sandboxed child process (plan D3) and follow the navigation they trigger.
 */
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { Session } from "impers";
import { CHALLENGE_MEMORY_MB, CHALLENGE_SECONDS } from "./constants.js";
import type { Deps, Step } from "./deps.js";
import { resolveUrl } from "./markdown.js";

/** The bundled solver (dist/resolver.cjs, built by `npm run build:resolver`). */
const RESOLVER = fileURLToPath(new URL("../../dist/resolver.cjs", import.meta.url));

/** fetch.py `run_scripts`: the navigation the page's scripts trigger, null if the run fails. */
export function runScripts(address: string, html: string, deps: Deps = {}): Promise<Step | null> {
  // Plan D3: --permission + heap cap + empty env; flags before the script path. Python wraps the
  // solver in `sh -c 'ulimit -d … && exec "$0"'`; RLIMIT_DATA has no Windows equivalent, so the
  // heap cap is the limit everywhere (the plan adapts the memory test to expect that instead).
  const child = spawn(process.execPath, ["--permission", `--max-old-space-size=${CHALLENGE_MEMORY_MB}`, RESOLVER], {
    env: {},
    stdio: ["pipe", "pipe", "pipe"],
  });
  const seconds = deps.challengeSeconds ?? CHALLENGE_SECONDS;
  return new Promise<Step | null>((resolve) => {
    let out = "";
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (step: Step | null): void => {
      if (!settled) {
        settled = true;
        if (timer) clearTimeout(timer);
        resolve(step);
      }
    };
    timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(null);
    }, seconds * 1000);
    child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
    child.stdin.on("error", () => {}); // EPIPE when the child dies before reading.
    child.on("error", () => finish(null));
    child.on("close", (code) => {
      if (code !== 0) return finish(null); // subprocess(check=True) parity.
      try {
        const step: unknown = JSON.parse(out.trim());
        finish(step !== null && typeof step === "object" && !Array.isArray(step) ? (step as Step) : null);
      } catch {
        finish(null);
      }
    });
    child.stdin.write(JSON.stringify({ url: address, html }));
    child.stdin.end();
  });
}

export interface ChallengeRequest {
  method: string;
  url: string;
  data?: string;
  headers?: Record<string, string>;
}

/** fetch.py `challenge`: the request the solver's navigation says to make, or null. */
export async function challenge(session: Session, address: string, html: string, deps: Deps = {}): Promise<ChallengeRequest | null> {
  const run = deps.runScripts ?? runScripts;
  const step = await run(address, html, deps);
  if (!step || typeof step.url !== "string" || typeof step.method !== "string") return null;
  const url = resolveUrl(address, step.url);
  if (!url) return null;
  let site: URL;
  let target: URL;
  try {
    site = new URL(address);
    target = new URL(url);
  } catch {
    return null;
  }
  // Navigation may stay on the same site only.
  if ((target.protocol !== "http:" && target.protocol !== "https:") || target.host !== site.host) return null;
  for (const pair of String(step.cookie ?? "").split(";")) {
    const trimmed = pair.trim();
    const eq = trimmed.indexOf("=");
    const name = eq === -1 ? trimmed : trimmed.slice(0, eq);
    if (!name) continue;
    const value = eq === -1 ? "" : trimmed.slice(eq + 1);
    session.cookies.set(name, value, { domain: site.hostname });
  }
  return {
    method: step.method,
    url,
    data: typeof step.body === "string" ? step.body : undefined,
    headers: typeof step.type === "string" ? { "content-type": step.type } : undefined,
  };
}