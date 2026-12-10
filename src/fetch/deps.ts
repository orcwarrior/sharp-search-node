/**
 * deps.ts — the dependency-injection seams the test suite needs. Python's tests patch module
 * attributes (fetch.public, fetch.socket.getaddrinfo, fetch.run_scripts, fetch.AGENTS,
 * fetch.FALLBACKS, fetch.TIMEOUT); Node modules can't be patched that way, so every seam is a
 * field here instead. Defaults are the module constants/imports.
 */
import type { CookiesInit } from "impers";
import type { Resolver } from "./addresses.js";

export interface Page {
  url: string;
  title: string;
  text: string;
}

/** The challenge solver's answer: the first navigation the page's scripts trigger ({} if none). */
export type Step = Record<string, unknown>;

export type RunScripts = (address: string, html: string, deps: Deps) => Promise<Step | null>;

export interface Deps {
  /** The SSRF guard (fetch.public). */
  isPublic?: (ip: string) => boolean;
  /** The DNS lookup pin() uses (fetch.socket.getaddrinfo). */
  resolve?: Resolver;
  /** The challenge solver (fetch.run_scripts). */
  runScripts?: RunScripts;
  /** The link-preview user agents to retry with (fetch.AGENTS). */
  agents?: readonly string[];
  /** Whether the fallback/bot-check handling applies (fetch.FALLBACKS). */
  fallbacks?: boolean;
  /** Seconds for a whole fetch (fetch.TIMEOUT). */
  timeout?: number;
  /** Seconds for one solver run (fetch.CHALLENGE_SECONDS). */
  challengeSeconds?: number;
  /** The caller's cookie jar, injected into the session before the first request. */
  cookies?: CookiesInit;
  /** How the caller's jar meets the session's: "merge" (default) adds to it, "override" clears
   * it first so the jar becomes exactly the caller's cookies. Set-Cookie during the fetch updates
   * the jar in both modes. */
  cookieMode?: "merge" | "override";
  /** Maximum decoded body bytes to read per response (transport.MAX_BYTES by default); reading
   * aborts past this cap, so a caller that knows the page it must see (a big embedded JSON store,
   * say) can raise or lower the ceiling. */
  maxBytes?: number;
}