/**
 * fetch.ts — port of fetch.py's fetch_in + fetch: the fetcher core, with the bot-check retry
 * through link-preview user agents.
 */
import type { Session } from "impers";
import { challenge } from "./challenge.js";
import { decodeBody } from "./charset.js";
import { ROUNDS, SPARSE, SPARSE_LINKS, TIMEOUT } from "./constants.js";
import type { Deps, Page } from "./deps.js";
import { Blocked, Unreadable } from "./errors.js";
import { links, pageText } from "./markdown.js";
import { load } from "./load.js";
import { fallbackSession, impersonatedSession } from "./transport.js";

// The link previews of Slack and iMessage.
export const AGENTS = [
  "Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)",
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_11_1) AppleWebKit/601.2.4 (KHTML, like Gecko) Version/9.0.1 Safari/601.2.4 facebookexternalhit/1.1 Facebot Twitterbot/1.0",
];

export const FALLBACKS = true;

/** Python's len() counts code points, not UTF-16 units. */
function length(text: string): number {
  return [...text].length;
}

/** Whether the body holds nothing but ASCII whitespace (Python `body.strip()` on bytes). */
function isBlank(body: Buffer): boolean {
  return body.toString("latin1").replace(/[ \t\n\r\x0b\f]/g, "").length === 0;
}

/** The caller's cookie jar, injected once before the first request: merge adds to the session's
 *  jar, override replaces it. Set-Cookie during the fetch still updates the jar either way. */
export function injectCookies(session: Session, deps: Deps): void {
  if (!deps.cookies) return;
  if ((deps.cookieMode ?? "merge") === "override") session.cookies.clear();
  session.cookies.update(deps.cookies);
}

/**
 * fetch.py `fetch_in`: returns the page, and whether it may be a bot check that answers like a
 * page. A page with scripts but no text is a challenge: the solver runs it and the fetch follows
 * the navigation, at most ROUNDS times.
 */
export async function fetchIn(session: Session, address: string, deadline: number, deps: Deps = {}): Promise<[Page, boolean]> {
  injectCookies(session, deps);
  let method = "GET";
  let request = address;
  let data: string | undefined;
  let headers: Record<string, string> | undefined;
  let shown: string | null = null;
  let url = address;
  let kind = "";
  let charset: string | null = null;
  let body: Buffer = Buffer.alloc(0);
  let title = "";
  let text = "";
  let scripted = false;
  for (let sentOn = 0; sentOn <= ROUNDS; sentOn++) {
    const loaded = await load(session, deadline, method, request, data, headers, deps);
    url = loaded.address;
    kind = loaded.kind;
    charset = loaded.charset;
    body = loaded.body;
    if ((kind !== "text/html" && kind !== "application/xhtml+xml") || isBlank(body)) {
      return [{ url: shown ?? url, title: "", text: decodeBody(body, charset ?? "utf-8") }, false];
    }
    [title, text] = pageText(body, url, charset);
    scripted = /<script/i.test(body.toString("latin1"));
    if (text !== "" || sentOn === ROUNDS || !scripted) break;
    const step = await challenge(session, url, decodeBody(body, charset ?? "utf-8"), deps);
    if (step === null) break;
    method = step.method;
    request = step.url;
    data = step.data;
    headers = step.headers;
    // Report the requested URL, not the bot check's.
    shown = shown ?? url;
  }
  const sparse = scripted && length(text) < SPARSE && links(body) < SPARSE_LINKS;
  return [{ url: shown ?? url, title, text }, sparse];
}

/**
 * fetch.py `fetch`: fetch `address` as {"url", "title", "text"}. Raises Unreadable on failure;
 * a bot check (or a sparse scripted page) is retried with the link-preview user agents, and the
 * longest text wins.
 */
export async function fetch(address: string, deps: Deps = {}): Promise<Page> {
  const fallbacks = deps.fallbacks ?? FALLBACKS;
  const agents = deps.agents ?? AGENTS;
  const deadline = performance.now() + (deps.timeout ?? TIMEOUT) * 1000;
  let page: Page | null = null;
  let refusal: Unreadable | null = null;
  try {
    const session = impersonatedSession();
    try {
      const [fetched, sparse] = await fetchIn(session, address, deadline, deps);
      page = fetched;
      if (!(fallbacks && sparse)) return page;
    } finally {
      await session.close();
    }
  } catch (error) {
    if (error instanceof Blocked) refusal = error;
    else throw error;
  }
  for (const agent of agents) {
    const session = fallbackSession(agent);
    try {
      const [other] = await fetchIn(session, address, deadline, deps);
      // Some sites answer the agents they don't serve with an empty page.
      if (length(other.text) > (page ? length(page.text) : 0)) return other;
    } catch (error) {
      if (!(error instanceof Unreadable)) throw error;
    } finally {
      await session.close().catch(() => {});
    }
  }
  if (page) return page;
  throw refusal!;
}