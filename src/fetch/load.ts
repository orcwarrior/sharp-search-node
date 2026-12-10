/**
 * load.ts — port of fetch.py's pin() + load(): an SSRF-checked, manually followed redirect loop.
 *
 * Redirects are followed here, not by curl, so that every target is resolved, checked against the
 * public-IP table and pinned with CONNECT_TO before the next request goes out.
 */
import type { Session } from "impers";
import { connectToValue, isPublic as defaultIsPublic, pickAddress, resolveHost } from "./addresses.js";
import { checkBlocked } from "./blocked.js";
import { charsetOf } from "./charset.js";
import { MAX_BYTES, MAX_REDIRECTS } from "./constants.js";
import type { Deps } from "./deps.js";
import { Unreadable } from "./errors.js";
import { resolveUrl } from "./markdown.js";
import * as transport from "./transport.js";

/** curl_cffi's messages end in ". See <url>"; load() keeps only the first clause. */
function firstClause(error: unknown): string {
  return String(error instanceof Error ? error.message : error).split(". See ")[0];
}

/** curl_cffi's `response.charset_encoding`: the Content-Type header's `charset=` parameter. */
export function charsetParam(contentType: string): string | null {
  for (const part of contentType.split(";").slice(1)) {
    const eq = part.indexOf("=");
    if (eq === -1 || part.slice(0, eq).trim().toLowerCase() !== "charset") continue;
    let value = part.slice(eq + 1).trim();
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
    return value;
  }
  return null;
}

/**
 * fetch.py `pin`: resolve `address`, check the IP is public, and return the CONNECT_TO slist
 * entry (caller frees it). Raises Unreadable for anything that isn't a reachable public page.
 */
async function pin(address: string, deps: Deps): Promise<bigint> {
  // urlsplit's model: an http(s) URL needs a scheme and a non-empty authority. The WHATWG parser
  // is more lenient in places ("http:///path" parses with a host!), so check the authority shape
  // first (verified against tests/test.py::Addresses).
  if (!/^https?:\/\/[^/?#]/i.test(address)) {
    throw new Unreadable(`not an http(s) URL: ${address}`);
  }
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    throw new Unreadable(`not an http(s) URL: ${address}`);
  }
  const port = url.port === "" ? (url.protocol === "https:" ? 443 : 80) : Number(url.port);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Unreadable(`not an http(s) URL: ${address}`);
  }
  // urlsplit().hostname drops the IPv6 brackets; url.hostname keeps them (and DNS chokes on them).
  const hostname = url.hostname.replace(/^\[(.*)\]$/, "$1");
  const isPublic = deps.isPublic ?? defaultIsPublic;
  const resolve = deps.resolve ?? resolveHost;
  let ips: string[];
  try {
    ips = await resolve(hostname, port);
  } catch {
    throw new Unreadable(`could not resolve ${hostname}`);
  }
  // Containers often have no IPv6 route.
  const ip = pickAddress(ips);
  if (!isPublic(ip)) {
    throw new Unreadable(`${hostname} is not a public address`);
  }
  return transport.makeSlist(connectToValue(ip, port));
}

export interface Loaded {
  address: string;
  kind: string;
  charset: string | null;
  body: Buffer;
}

/**
 * The pin + redirect loop shared by load() and the raw fetchers: every hop is resolved,
 * checked against the public-IP table and pinned with CONNECT_TO before the request goes
 * out, and 30x responses are followed here (never by curl), at most MAX_REDIRECTS times.
 * Returns the final address and the last response; transport errors surface as Unreadable.
 */
export async function followRedirects(
  session: Session,
  deadline: number,
  method: string,
  address: string,
  data?: string,
  headers?: Record<string, string>,
  deps: Deps = {},
): Promise<{ address: string; response: transport.RawResponse }> {
  let lastMethod = method;
  let lastData = data;
  let lastHeaders = headers;
  let lastAddress = address;
  let response: transport.RawResponse | null = null;
  let hop = 0;
  for (; hop <= MAX_REDIRECTS; hop++) {
    const slist = await pin(lastAddress, deps);
    try {
      response = await transport.request(session, lastMethod, lastAddress, {
        headers: lastHeaders,
        data: lastData,
        connectTo: slist,
        // The timeout argument only limits connecting and stalling, so a slow steady response
        // would never time out. 0 would mean no limit.
        timeoutMs: Math.max(1, Math.trunc(deadline - performance.now())),
        maxBytes: deps.maxBytes ?? MAX_BYTES,
      });
    } catch (error) {
      throw new Unreadable(`could not load the page: ${firstClause(error)}`);
    } finally {
      await transport.freeSlist(slist).catch(() => {});
    }
    const location = response.headers.get("location");
    if (![301, 302, 303, 307, 308].includes(response.status) || !location) break;
    // pin rejects a target that isn't a valid URL.
    lastAddress = resolveUrl(lastAddress, location) ?? location;
    if (response.status === 303 || (lastMethod === "POST" && [301, 302].includes(response.status))) {
      lastMethod = "GET";
      lastData = undefined;
      lastHeaders = undefined;
    }
  }
  if (hop > MAX_REDIRECTS) {
    throw new Unreadable("could not load the page: too many redirects");
  }
  return { address: lastAddress, response: response! };
}

/**
 * fetch.py `load`: fetch `address`, following redirects manually (at most MAX_REDIRECTS), and
 * return the final address, content kind, charset and (capped) body.
 */
export async function load(
  session: Session,
  deadline: number,
  method: string,
  address: string,
  data?: string,
  headers?: Record<string, string>,
  deps: Deps = {},
): Promise<Loaded> {
  const { address: lastAddress, response: final } = await followRedirects(session, deadline, method, address, data, headers, deps);
  try {
    checkBlocked(final.status, Buffer.alloc(0), deps);
    if (final.status >= 400) {
      throw new Unreadable(`could not load the page: HTTP ${final.status}`);
    }
    const contentType = final.headers.get("content-type") ?? "text/html";
    const kind = contentType.split(";")[0].trim().toLowerCase();
    if (!(kind.startsWith("text/") || kind.endsWith("json") || kind.endsWith("xml") || kind.endsWith("javascript"))) {
      throw new Unreadable(`not a text page: ${kind}`);
    }
    checkBlocked(final.status, final.body, deps);
    return {
      address: lastAddress,
      kind,
      charset: charsetOf(charsetParam(contentType), final.body),
      body: final.body,
    };
  } catch (error) {
    if (error instanceof Unreadable) throw error;
    throw new Unreadable(`could not load the page: ${firstClause(error)}`);
  }
}