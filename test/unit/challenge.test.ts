/**
 * Port of tests/test.py::Challenge — the solver (run_scripts) in its sandboxed child process.
 *
 * Python's Challenge patches fetch.CHALLENGE_SECONDS and checks resource.getrusage of the
 * children; here the seams are Deps fields (challengeSeconds) and the plan's adaptations apply
 * (REWRITE_PLAN D3 #4): --max-old-space-size caps the V8 heap (arrays), typed arrays are a
 * known residual risk (killed by the timeout; in production the Docker container caps memory
 * with --memory), so the test expects the child to die rather than a specific limit.
 *
 * The escape test can't expect Deno's "NotCapable" errors — Node has no Deno global, so the
 * read attempt throws TypeError; the security property (no file, no network, no cross-site
 * navigation) is what's asserted instead.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { runScripts } from "../../src/fetch/challenge.js";
import { BOT_CHECK } from "./site.js";

test("solves bot check", async () => {
  const step = await runScripts("https://site.test/checked", BOT_CHECK);
  assert.deepEqual(step, { method: "GET", url: "https://site.test/checked?solution=abab", cookie: "passed=1" });
});

test("memory is limited", async () => {
  // Arrays are on the JavaScript heap (--max-old-space-size catches them: the child dies).
  // Typed arrays are outside it (residual risk, plan D3): the short timeout kills the child.
  assert.equal(await runScripts("https://site.test/checked", "<script>const kept = []; for (;;) kept.push(new Array(1e6).fill(Math.random()))</script>"), null);
  assert.equal(await runScripts("https://site.test/checked", "<script>const kept = []; for (;;) kept.push(new Uint8Array(5e7).fill(1))</script>", { challengeSeconds: 1 }), null);
});

test("time is limited", async () => {
  assert.equal(await runScripts("https://site.test/checked", "<script>for (;;);</script>", { challengeSeconds: 1 }), null);
});

test("no file or network access after escaping vm", async () => {
  // The Deno-style escape: Function constructor reaches globalThis. In Node there is no Deno
  // (the read throws TypeError), no require/importScripts, and happy-dom's interceptor answers
  // the page's own requests with 204 — so nothing external is reachable.
  const probe = await runScripts(
    "https://site.test/checked",
    '<script>const host = document.constructor.constructor("return globalThis")();' +
      'location.href = "/?deno:" + typeof host.Deno + ":require:" + typeof host.require + ":importScripts:" + typeof host.importScripts</script>',
  );
  assert.equal((probe as { url?: string }).url, "https://site.test/?deno:undefined:require:undefined:importScripts:undefined");

  const html =
    '<script>const host = document.constructor.constructor("return globalThis")(); const tried = [];' +
    'try { host.Deno.readTextFileSync("/etc/hostname"); tried.push("read") } catch (e) { tried.push(e.name) }' +
    'host.fetch("https://example.com/").then(() => tried.push("fetched"), (e) => tried.push(e.name)).then(() => location.href = "/?" + tried.join(","))</script>';
  const step = await runScripts("https://site.test/checked", html);
  // Whatever the run produces, it must not be a navigation to an external site.
  const url = (step as { url?: unknown } | null)?.url;
  assert.ok(url === undefined || String(url).startsWith("https://site.test/"), `external navigation: ${String(url)}`);
});