/**
 * index.ts — public API of the package (the sharp-search fetcher core).
 *
 * fetch(): fetch a page as {"url", "title", "text"} (fetch.py's fetch()).
 * fetchIn(): the same, but on a session you own, and it also reports whether the page
 * may be a bot check that answers like a page.
 */
export { AGENTS, FALLBACKS, fetch, fetchIn } from "./fetch/fetch.js";
export { fetchRaw, fetchRawIn } from "./fetch/raw.js";
export { Blocked, Unreadable } from "./fetch/errors.js";
export type { Deps, Page, RunScripts, Step } from "./fetch/deps.js";
export type { RawPage } from "./fetch/raw.js";