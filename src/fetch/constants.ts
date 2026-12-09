/**
 * constants.ts — fetch.py's tuning knobs (top of the module).
 */
export const MAX_BYTES = 2 << 20;
export const MAX_REDIRECTS = 5;
/** Seconds for a whole fetch, not for each request. */
export const TIMEOUT = 30;
export const ROUNDS = 2;
// A page with scripts, less text and fewer links than this may be a bot check that answers like a
// page. Short pages and JavaScript apps look the same.
export const SPARSE = 1000;
export const SPARSE_LINKS = 10;
export const CHALLENGE_SECONDS = 10;
/** --max-old-space-size for the solver child (plan D3: the RLIMIT_DATA 768 MB equivalent for the V8 heap). */
export const CHALLENGE_MEMORY_MB = 512;