/**
 * transport.ts — wrapper around impers (curl-impersonate FFI) for the fetcher.
 *
 * P0 conditions implemented here (REWRITE_PLAN.md §7):
 *  - `acceptEncoding: "gzip, deflate, br, zstd"` — parity with curl_cffi 0.17 (the safari
 *    profile of libcurl-impersonate v2.4.0 would otherwise send only gzip, deflate, br).
 *  - CONNECT_TO pinning via per-request `curlOptions` with a slist built by our own koffi
 *    binding: impers routes `curl_slist_append`'s bigint return through int64 setopt, which
 *    libcurl accepts as a pointer on 64-bit platforms (verified win+linux in P0). The low-level
 *    `Curl.impersonate() + setHeaders()` combination is what actually breaks (bad argument);
 *    the Session path does not.
 *  - retry once on CURLE_WEIRD_SERVER_REPLY (code 8) — the transient failure observed after
 *    large (>=5 MiB) responses.
 *  - 2 MiB body cap: stream + contentCallback counting, abort via AbortController once the cap
 *    is reached. Headers are captured in headerCallback so the status/headers survive the abort.
 *  - timeout errors reformatted to the curl_cffi message shape ("... Operation timed out after
 *    N milliseconds with M bytes received. See ...") so `could not load the page: …` messages
 *    match the Python implementation.
 */
import { Session, CurlOpt, CurlError, Timeout, Headers, resolveLibcurlPath } from "impers";
import koffi from "koffi";

export interface RawResponse {
  status: number;
  headers: Headers;
  body: Buffer;
  url: string;
  /** The body reached maxBytes and reading aborted — the response may be longer. */
  truncated: boolean;
}

export interface RequestOptions {
  headers?: Record<string, string>;
  /** Form body for POST (application/x-www-form-urlencoded). */
  data?: string;
  /** CONNECT_TO slist pointer (see pinSlist). */
  connectTo?: bigint;
  /** Total transfer deadline in milliseconds (CURLOPT_TIMEOUT_MS). */
  timeoutMs: number;
  /** Maximum decoded body bytes to read; reading aborts past this (Python MAX_BYTES). */
  maxBytes: number;
}

// --- own slist bindings (impers' internal SList is not exported; its append returns a bigint
// --- that impers routes to int64 setopt — fine for CONNECT_TO on 64-bit, verified in P0) ---
let slistLib: { append: (head: unknown, value: string) => bigint; free: (head: bigint) => void } | null = null;

async function slist(): Promise<{ append: (head: unknown, value: string) => bigint; free: (head: bigint) => void }> {
  if (slistLib) return slistLib;
  const lib = koffi.load(await resolveLibcurlPath());
  slistLib = {
    append: lib.func("void * curl_slist_append(void *, const char *)") as (head: unknown, value: string) => bigint,
    free: lib.func("void curl_slist_free_all(void *)") as (head: bigint) => void,
  };
  return slistLib;
}

/** Build a CONNECT_TO slist entry `host:port:ip:port` (or `::ip:port`); caller frees it. */
export async function makeSlist(value: string): Promise<bigint> {
  return (await slist()).append(null, value);
}

export async function freeSlist(list: bigint): Promise<void> {
  (await slist()).free(list);
}

/** curl_cffi-shaped timeout message (load.ts splits on ". See "). */
function timeoutMessage(timeoutMs: number, received: number): string {
  return `Failed to perform, curl: (28) Operation timed out after ${timeoutMs} milliseconds with ${received} bytes received. See https://curl.se/libcurl/c/libcurl-errors.html first for more details.`;
}

async function performOnce(session: Session, method: string, url: string, options: RequestOptions): Promise<RawResponse> {
  const controller = new AbortController();
  const headerChunks: Buffer[] = [];
  const bodyChunks: Buffer[] = [];
  let bodyLength = 0;
  let capped = false;

  const curlOptions: Record<number, unknown> = { [CurlOpt.TIMEOUT_MS]: options.timeoutMs };
  if (options.connectTo !== undefined) curlOptions[CurlOpt.CONNECT_TO] = options.connectTo;

  try {
    const response = await session.request(method, url, {
      allowRedirects: false,
      connectTimeout: 20,
      signal: controller.signal,
      stream: true,
      headers: options.headers,
      content: options.data,
      headerCallback: (chunk) => {
        headerChunks.push(Buffer.from(chunk));
      },
      contentCallback: (chunk) => {
        const buf = Buffer.from(chunk);
        bodyChunks.push(buf);
        bodyLength += buf.length;
        if (bodyLength >= options.maxBytes && !capped) {
          capped = true;
          controller.abort();
        }
      },
      curlOptions,
    });
    // Completed under the cap: use impers' own response object.
    return {
      status: response.statusCode,
      headers: response.headers,
      body: Buffer.concat(bodyChunks),
      url,
      truncated: false,
    };
  } catch (error) {
    if (capped) {
      // Expected abort at the cap. Headers arrived before any body byte, so the captured raw
      // header buffer is complete; parse status/headers from it ourselves.
      const segments = Headers.splitRawByResponse(Buffer.concat(headerChunks));
      const last = segments[segments.length - 1];
      return {
        status: last?.statusCode ?? 0,
        headers: last?.headers ?? new Headers(),
        body: Buffer.concat(bodyChunks),
        url,
        truncated: true,
      };
    }
    if (error instanceof Timeout || (error instanceof CurlError && error.code === 28)) {
      throw new Timeout(timeoutMessage(options.timeoutMs, bodyLength));
    }
    throw error;
  }
}

/**
 * One request with redirects disabled, the body capped at maxBytes, and a single retry on the
 * transient "Weird server reply" (code 8) that follows large responses.
 */
export async function request(session: Session, method: string, url: string, options: RequestOptions): Promise<RawResponse> {
  try {
    return await performOnce(session, method, url, options);
  } catch (error) {
    if (error instanceof CurlError && error.code === 8) {
      return await performOnce(session, method, url, options);
    }
    throw error;
  }
}

/** The main fetcher session: safari impersonation + curl_cffi-0.17 accept-encoding. */
export function impersonatedSession(): Session {
  return new Session({ impersonate: "safari", acceptEncoding: "gzip, deflate, br, zstd" });
}

/**
 * A fallback session for one of the link-preview user agents. impers sends no User-Agent on its
 * own, so it is set explicitly; accept-encoding mirrors what Python `requests` sends.
 */
export function fallbackSession(agent: string): Session {
  return new Session({ headers: { "user-agent": agent }, acceptEncoding: "gzip, deflate" });
}