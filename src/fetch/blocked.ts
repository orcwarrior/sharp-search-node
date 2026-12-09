/**
 * blocked.ts — port of fetch.py's check_blocked and the refusal markers.
 */
import type { Deps } from "./deps.js";
import { Blocked } from "./errors.js";

// 202 and 405 are AWS WAF's challenge and CAPTCHA.
export const REFUSALS = new Set([202, 401, 403, 405, 429]);
// Anubis and Akamai, which answer 200.
export const BOT_CHECKS = [Buffer.from('id="anubis_version"'), Buffer.from('id="sec-if-cpt-container"')];

export function checkBlocked(status: number, body: Buffer = Buffer.alloc(0), deps: Deps = {}): void {
  const fallbacks = deps.fallbacks ?? true;
  if (fallbacks && REFUSALS.has(status)) {
    throw new Blocked(`could not load the page: HTTP ${status}`);
  }
  if (fallbacks && BOT_CHECKS.some((mark) => body.includes(mark))) {
    throw new Blocked("could not load the page: blocked by a bot check");
  }
}