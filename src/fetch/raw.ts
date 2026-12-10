/**
 * raw.ts — the raw-page fetchers: the same cookie injection, SSRF pinning and redirect
 * following as fetch.ts, but returning the untouched response (status, headers, decoded
 * body) instead of rendered Markdown. No challenge solver and no link-preview fallbacks:
 * the caller sees exactly what the site answered — status and headers included — and
 * decides what a bot check means. HTTP error statuses are data here, not exceptions.
 *
 * Use this when the page's raw HTML is the payload (an embedded JSON store, a marker
 * only present before hydration, …) or when the caller wants to run its own block
 * detection on status/headers. For rendered text, use fetch()/fetchIn().
 */
import type { Session } from "impers";
import { charsetOf, decodeBody } from "./charset.js";
import { TIMEOUT } from "./constants.js";
import type { Deps } from "./deps.js";
import { injectCookies } from "./fetch.js";
import { charsetParam, followRedirects } from "./load.js";
import { impersonatedSession } from "./transport.js";

/** A page exactly as the site answered it: the status and headers are the caller's to judge. */
export interface RawPage {
  /** The final address after redirects. */
  url: string;
  /** The HTTP status (403/429/… are returned, not thrown — see the module docs). */
  status: number;
  /** The response headers: lowercase names, first value per name (set-cookie is in the jar). */
  headers: Record<string, string>;
  /** The body decoded with the Content-Type charset, a BOM or a UTF-8 probe. */
  body: string;
  /** True when the body reached `deps.maxBytes` and reading aborted — the site's
   *  response may be longer than what was captured (e.g. a big embedded JSON
   *  store cut mid-document). False when the full body arrived under the cap. */
  truncated: boolean;
}

/**
 * fetchRawIn: fetch `address` on a session you own and return the raw response. The cookie
 * jar is injected like in fetchIn (merge/override); Set-Cookie during the fetch still
 * updates the jar. Network errors, SSRF rejections and redirect loops throw Unreadable,
 * exactly as in load(); every HTTP answer comes back as a RawPage.
 */
export async function fetchRawIn(session: Session, address: string, deadline: number, deps: Deps = {}): Promise<RawPage> {
  injectCookies(session, deps);
  const { address: url, response } = await followRedirects(session, deadline, "GET", address, undefined, undefined, deps);
  const charset = charsetOf(charsetParam(response.headers.get("content-type") ?? ""), response.body);
  return {
    url,
    status: response.status,
    headers: response.headers.toObject(),
    body: decodeBody(response.body, charset ?? "utf-8"),
    truncated: response.truncated,
  };
}

/**
 * fetchRaw: fetchRawIn on a fresh session of our own (closed afterwards), with `deps.timeout`
 * as the whole-fetch deadline like fetch()'s TIMEOUT default. Never retries as a link preview
 * and never runs the page's scripts — use fetch()/fetchIn() for that.
 */
export async function fetchRaw(address: string, deps: Deps = {}): Promise<RawPage> {
  const deadline = performance.now() + (deps.timeout ?? TIMEOUT) * 1000;
  const session = impersonatedSession();
  try {
    return await fetchRawIn(session, address, deadline, deps);
  } finally {
    await session.close();
  }
}
