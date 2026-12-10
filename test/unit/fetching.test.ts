/**
 * Port of tests/test.py::Fetching — the fetcher against the local stand-in site.
 *
 * Python mocks module attributes (fetch.public, fetch.socket.getaddrinfo, fetch.run_scripts,
 * fetch.AGENTS, fetch.FALLBACKS, fetch.TIMEOUT); here every seam is a Deps field instead.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { fetch as fetchPage, fetchIn } from "../../src/fetch/fetch.js";
import type { Deps } from "../../src/fetch/deps.js";
import { links } from "../../src/fetch/markdown.js";
import { impersonatedSession } from "../../src/fetch/transport.js";
import { startSite, type Site } from "./site.js";

let site: Site;
let base: string;

before(async () => {
  site = await startSite();
  base = `http://127.0.0.1:${site.port}`;
});

after(async () => {
  await site.close();
});

// fetch.py's Fetching.setUp: only the stand-in's IP counts as public.
const deps: Deps = { isPublic: (ip) => ip === "127.0.0.1" };

test("page", async () => {
  assert.deepEqual(await fetchPage(`${base}/page`, deps), { url: `${base}/page`, title: "Arrived", text: "Arrived" });
});

test("redirects", async () => {
  assert.equal((await fetchPage(`${base}/hop`, deps)).url, `${base}/page`);
  await assert.rejects(fetchPage(`${base}/away`, deps), /127\.0\.0\.2 is not a public address/);
  await assert.rejects(fetchPage(`${base}/loop`, deps), /too many redirects/);
});

test("curl uses the checked ip", async () => {
  // curl can't resolve site.test without network; pin() must send it to the checked IP instead.
  const pinned: Deps = { ...deps, resolve: async (host) => (host === "site.test" ? ["127.0.0.1"] : []) };
  assert.equal((await fetchPage(`http://site.test:${site.port}/page`, pinned)).text, "Arrived");
});

test("bot check", async () => {
  assert.deepEqual(await fetchPage(`${base}/checked`, deps), { url: `${base}/checked`, title: "", text: "Welcome" });
});

test("short page with links is not a bot check", async () => {
  assert.equal((await fetchPage(`${base}/shell`, deps)).text, "Loading...");
  assert.equal(links(Buffer.from('<a href="/a">A</a><a href="#top">Top</a><a href=" ">None</a><a>None</a><a href="mailto:a@site.test">Mail</a>')), 1);
});

test("short page without links retries as link previews", async () => {
  let calls = 0;
  const counting: Deps = { ...deps, runScripts: async () => (calls++, null) };
  assert.equal((await fetchPage(`${base}/splash`, counting)).text, "Welcome to the page");
  assert.equal(calls, 0, "the solver is not needed when the page has text");
  assert.equal((await fetchPage(`${base}/splash`, { ...deps, agents: [] })).text, "Checking");
  assert.equal((await fetchPage(`${base}/splash`, { ...deps, fallbacks: false })).text, "Checking");
});

test("blocked fetch retries as link previews", async () => {
  assert.equal((await fetchPage(`${base}/anubis`, deps)).text, "Welcome");
  assert.equal((await fetchPage(`${base}/previews`, deps)).text, "Welcome");
  await assert.rejects(fetchPage(`${base}/refused`, deps), /HTTP 403/);
  await assert.rejects(fetchPage(`${base}/anubis`, { ...deps, agents: [] }), /blocked by a bot check/);
});

test("fallbacks can be turned off", async () => {
  assert.equal((await fetchPage(`${base}/anubis`, { ...deps, fallbacks: false })).text, "Making sure you're not a bot!");
  await assert.rejects(fetchPage(`${base}/previews`, { ...deps, fallbacks: false }), /HTTP 403/);
});

test("slow page times out", async () => {
  await assert.rejects(fetchPage(`${base}/drip`, { ...deps, timeout: 1 }), /timed out/);
});

test("unreadable", async () => {
  await assert.rejects(fetchPage(`${base}/missing`, deps), /HTTP 404/);
  await assert.rejects(fetchPage(`${base}/picture`, deps), /not a text page: image\/png/);
});

test("cookies are sent to the page", async () => {
  const page = await fetchPage(`${base}/cookie`, { ...deps, cookies: { foo: "bar" } });
  assert.ok(page.text.includes("foo=bar"), `expected the cookie in the page, got: ${page.text}`);
});

test("merge keeps the session's cookies, override replaces them", async () => {
  const run = async (cookieMode: "merge" | "override"): Promise<string> => {
    const session = impersonatedSession();
    try {
      session.cookies.set("old", "value");
      const [page] = await fetchIn(session, `${base}/cookie`, performance.now() + 30_000, {
        ...deps,
        cookies: { foo: "bar" },
        cookieMode,
      });
      return page.text;
    } finally {
      await session.close();
    }
  };
  const merged = await run("merge");
  assert.ok(merged.includes("foo=bar") && merged.includes("old=value"), `merge should keep both, got: ${merged}`);
  const overridden = await run("override");
  assert.ok(overridden.includes("foo=bar"), `override should send the caller's cookie, got: ${overridden}`);
  assert.ok(!overridden.includes("old=value"), `override should drop the session's cookie, got: ${overridden}`);
});