/**
 * charset.ts — port of fetch.py's `charset_of` plus the body decoding it feeds.
 *
 * fetch.py returns the charset name it wants the body decoded with, or None to let the HTML parser
 * fall back to Latin-1. The named charset comes from the Content-Type header; otherwise the body is
 * probed as UTF-8 with an *incremental* decoder (final=False), which tolerates a final character
 * truncated by the 2 MiB cap but still rejects genuinely invalid bytes.
 *
 * Node parity notes:
 *  - `TextDecoder("utf-8", { fatal: true }).decode(body, { stream: true })` reproduces Python's
 *    incremental UTF-8 decode: it buffers an incomplete trailing sequence instead of throwing, and
 *    throws on invalid bytes (verified in probes/probe-charset.mjs).
 *  - Decoding uses TextDecoder first (it replaces invalid bytes with U+FFFD like errors="replace"
 *    and covers the common WHATWG/ICU encodings); iconv-lite covers the rest and validates names.
 */
import iconv from "iconv-lite";

function knownEncoding(name: string): boolean {
  try {
    new TextDecoder(name);
    return true;
  } catch {
    // Not a WHATWG label; iconv-lite knows many more (iso-8859-x, cp1252, CJK, ...).
  }
  try {
    return iconv.encodingExists(name);
  } catch {
    return false;
  }
}

/** fetch.py `charset_of(response, body)`: `declared` is the Content-Type `charset=` value or null. */
export function charsetOf(declared: string | null, body: Buffer): string | null {
  if (declared) {
    const name = declared.trim().toLowerCase();
    if (name && knownEncoding(name)) return name;
  }
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(body, { stream: true });
    return "utf-8";
  } catch {
    return null;
  }
}

/** Decode a body with `encoding`; invalid bytes become U+FFFD (TextDecoder) like errors="replace". */
export function decodeBody(body: Buffer, encoding: string): string {
  try {
    return new TextDecoder(encoding, { fatal: false }).decode(body);
  } catch {
    return iconv.decode(body, encoding);
  }
}
