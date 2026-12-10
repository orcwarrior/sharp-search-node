/**
 * raw.test.ts — the raw fetchers against the local stand-in site: status/headers/body come
 * back untouched, redirects are followed, HTTP error statuses are data, the body cap works
 * and the cookie jar injection behaves like in fetchIn. No solver, no preview fallbacks.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { Deps } from "../../src/fetch/deps.js";
import { fetchRaw, fetchRawIn } from "../../src/fetch/raw.js";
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

test("raw keeps the HTML body and the status, unlike the markdown fetch", async () => {
  const raw = await fetchRaw(`${base}/page`, deps);
  assert.equal(raw.status, 200);
  assert.equal(raw.truncated, false);
  assert.equal(raw.url, `${base}/page`);
  assert.ok(raw.body.includes("<title>Arrived</title>"), `expected the raw HTML, got: ${raw.body}`);
  assert.ok(raw.headers["content-type"]?.startsWith("text/html"), `expected a content-type header, got: ${JSON.stringify(raw.headers)}`);
});

test("raw follows redirects to the final address", async () => {
  const raw = await fetchRaw(`${base}/hop`, deps);
  assert.equal(raw.url, `${base}/page`);
  assert.ok(raw.body.includes("Arrived"));
});

test("raw returns error statuses as data instead of throwing", async () => {
  // /previews answers 403 to every agent except the Slack preview bot; raw never retries.
  const previews = await fetchRaw(`${base}/previews`, deps);
  assert.equal(previews.status, 403);
  // /refused answers 403 to the Safari impersonation session (the default transport).
  const refused = await fetchRaw(`${base}/refused`, deps);
  assert.equal(refused.status, 403);
  // /missing is a 404 stand-in.
  const missing = await fetchRaw(`${base}/missing`, deps);
  assert.equal(missing.status, 404);
});

test("raw does not run the page's scripts or retry as link previews", async () => {
  // fetch() would retry /splash with the Slackbot UA and get "Welcome to the page";
  // raw must see the original scripted shell, untouched.
  const raw = await fetchRaw(`${base}/splash`, deps);
  assert.ok(raw.body.includes("Checking"), `expected the original body, got: ${raw.body}`);
  assert.ok(!raw.body.includes("Welcome to the page"));
});

test("raw caps the body at deps.maxBytes", async () => {
  const raw = await fetchRaw(`${base}/bytes?n=1000000`, { ...deps, maxBytes: 1000 });
  assert.equal(raw.status, 200);
  assert.ok(raw.body.length >= 1000, `expected at least the cap in bytes, got ${raw.body.length}`);
  assert.ok(raw.body.length < 1_000_000, `expected a capped body, got ${raw.body.length}`);
  assert.equal(raw.truncated, true);
});

test("raw injects the cookie jar like fetchIn (merge and override)", async () => {
  const run = async (cookieMode: "merge" | "override"): Promise<string> => {
    const session = impersonatedSession();
    try {
      session.cookies.set("old", "value");
      const raw = await fetchRawIn(session, `${base}/cookie`, performance.now() + 30_000, {
        ...deps,
        cookies: { foo: "bar" },
        cookieMode,
      });
      return raw.body;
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
