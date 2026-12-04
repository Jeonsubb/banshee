// A list of URLs reported as phishing (for example OpenPhish's public feed), matched locally.
// Isomorphic: no node: imports. The list is fetched and stored by the caller; this module only parses and matches.
// v0.4 scope: only the browser extension loads a list. The hook, CLI, MCP server and CI do not.

/** A list older than this is treated as absent (design revision 2). */
export const BLOCKLIST_MAX_AGE_MS = 72 * 3_600_000;
/** Longest line parsed; longer ones are not feed entries. */
const MAX_LINE = 2048;
/** Most entries kept from one list. */
export const BLOCKLIST_MAX_ENTRIES = 200_000;

/**
 * @typedef {{ name: string, fetchedAt: number, size: number,
 *   hasUrl(url: unknown): boolean, matchesHost(url: unknown): boolean, hasHost(host: unknown): boolean }} Blocklist
 */

/**
 * Normalize a web URL for matching: http or https only, lowercase scheme and host, no fragment, a `/` path on a bare host.
 * The query is kept. Returns '' for anything that is not an http(s) URL with a host.
 * @param {unknown} raw
 * @returns {string}
 */
export function normalizeUrl(raw) {
  if (typeof raw !== 'string') return '';
  const s = raw.trim();
  if (!s || s.length > MAX_LINE || !/^https?:\/\//i.test(s)) return '';
  try {
    const u = new URL(s);
    if ((u.protocol !== 'http:' && u.protocol !== 'https:') || !u.hostname) return '';
    u.hash = '';
    return u.href;
  } catch {
    return '';
  }
}

/**
 * Parse a feed with one URL per line. Blank lines and lines starting with `#` are skipped; lines that are not http(s) URLs are dropped.
 * @param {unknown} text
 * @returns {string[]} normalized URLs, without duplicates, in order
 */
export function parseUrlList(text) {
  if (typeof text !== 'string') return [];
  const seen = new Set();
  /** @type {string[]} */
  const out = [];
  for (const line of text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const n = normalizeUrl(t);
    if (!n || seen.has(n)) continue;
    seen.add(n);
    out.push(n);
    if (out.length >= BLOCKLIST_MAX_ENTRIES) break;
  }
  return out;
}

/**
 * @param {string} href a normalized URL
 * @returns {{ host: string, path: string }}
 */
function hostAndPath(href) {
  const u = new URL(href);
  return { host: u.hostname, path: u.pathname };
}

/**
 * Does `path` equal the listed path or sit below it, on a segment boundary?
 * @param {string} path
 * @param {string} listed
 * @returns {boolean}
 */
function underPath(path, listed) {
  if (path === listed) return true;
  return path.startsWith(listed.endsWith('/') ? listed : `${listed}/`);
}

/**
 * Build a blocklist from URLs (`parseUrlList` output or any URLs; they are normalized again).
 * - `hasUrl(u)`: the exact URL is listed (fragment ignored, query kept).
 * - `matchesHost(u)`: some listed entry for `u`'s host has the path `/` (or none), or `u`'s path is the listed path or below it (query ignored).
 * - `hasHost(host)`: some listed entry is on that host.
 * @param {Iterable<string>} urls
 * @param {{ name: string, fetchedAt?: number|string }} meta `fetchedAt` is a time in ms or an ISO string; the default is now
 * @returns {Blocklist}
 */
export function createBlocklist(urls, { name, fetchedAt } = { name: 'blocklist' }) {
  /** @type {Set<string>} */
  const exact = new Set();
  /** @type {Map<string, Set<string>>} */
  const paths = new Map();
  for (const u of urls ?? []) {
    const n = normalizeUrl(u);
    if (!n || exact.has(n)) continue;
    exact.add(n);
    const { host, path } = hostAndPath(n);
    let set = paths.get(host);
    if (!set) paths.set(host, (set = new Set()));
    set.add(path || '/');
  }
  const t = typeof fetchedAt === 'string' ? Date.parse(fetchedAt) : fetchedAt;
  return {
    name: String(name ?? 'blocklist'),
    fetchedAt: Number.isFinite(t) ? /** @type {number} */ (t) : Date.now(),
    size: exact.size,
    hasUrl(url) {
      const n = normalizeUrl(url);
      return n !== '' && exact.has(n);
    },
    matchesHost(url) {
      const n = normalizeUrl(url);
      if (!n) return false;
      const { host, path } = hostAndPath(n);
      const listed = paths.get(host);
      if (!listed) return false;
      if (listed.has('/')) return true;
      for (const p of listed) if (underPath(path, p)) return true;
      return false;
    },
    hasHost(host) {
      return typeof host === 'string' && paths.has(host.trim().toLowerCase());
    },
  };
}

/**
 * Is the list usable at time `now`? A missing list or one older than 72 hours is not.
 * @param {Blocklist|null|undefined} list
 * @param {number} now ms
 * @returns {boolean}
 */
export function isBlocklistFresh(list, now) {
  if (!list || typeof list.hasUrl !== 'function') return false;
  const age = now - list.fetchedAt;
  return Number.isFinite(age) && age <= BLOCKLIST_MAX_AGE_MS;
}

/**
 * The `REPORTED` signal detail: `listed as phishing by OpenPhish (fetched 2026-12-04)`.
 * @param {Blocklist} list
 * @returns {string}
 */
export function reportedDetail(list) {
  const day = new Date(list.fetchedAt).toISOString().slice(0, 10);
  return `listed as phishing by ${list.name} (fetched ${day})`;
}

/**
 * The list name inside a `REPORTED` signal detail, or ''.
 * @param {string} detail
 * @returns {string}
 */
export function reportedListName(detail) {
  return /^listed as phishing by (.+) \(fetched [^()]*\)$/.exec(String(detail ?? ''))?.[1] ?? '';
}
