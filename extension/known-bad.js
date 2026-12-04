// Banshee extension: the optional list of reported phishing URLs (OpenPhish public feed).
// Pure module: chrome.storage areas, fetch and the clock are injected, so it runs in the service worker and in Node tests.
// The list is downloaded; no browsing data is sent anywhere. Matching happens in the browser.
import { parseUrlList, createBlocklist, BLOCKLIST_MAX_AGE_MS } from './core/index.js';

export { statusLine } from './known-bad-status.js';

export const FEED_URL = 'https://raw.githubusercontent.com/openphish/public_feed/refs/heads/main/feed.txt';
export const LIST_NAME = 'OpenPhish';
/** Key of the stored list in `chrome.storage.local`: `{ text, fetchedAt, size }`. */
export const STORAGE_KEY = 'knownBadList';
/** Name of the setting in `chrome.storage.sync`. */
export const SETTING = 'knownBad';
export const ALARM_NAME = 'banshee-known-bad';
export const REFRESH_MS = 12 * 3_600_000;
export const REFRESH_MINUTES = 720;
const MAX_BYTES = 8_000_000;

/**
 * @typedef {{ get(keys: any): Promise<any>, set(items: any): Promise<void>, remove(keys: any): Promise<void> }} StorageArea
 * @typedef {{ sync: StorageArea, local: StorageArea, setBlocklist: (list: import('./core/index.js').Blocklist|null) => void,
 *   fetch?: typeof fetch, now?: () => number, timeoutMs?: number }} KnownBadDeps
 */

/**
 * @param {KnownBadDeps} deps
 */
export function createKnownBad({ sync, local, setBlocklist, fetch: doFetch = globalThis.fetch, now = Date.now, timeoutMs = 20_000 }) {
  /** @type {Promise<any>|null} */
  let loaded = null;
  /** @type {Promise<boolean>|null} */
  let refreshing = null;

  async function enabled() {
    try {
      return Boolean((await sync.get({ [SETTING]: false }))?.[SETTING]);
    } catch {
      return false;
    }
  }

  /** @returns {Promise<{ text: string, fetchedAt: number, size: number }|null>} */
  async function stored() {
    try {
      const rec = (await local.get(STORAGE_KEY))?.[STORAGE_KEY];
      if (rec && typeof rec.text === 'string' && Number.isFinite(rec.fetchedAt)) return rec;
    } catch { /* unreadable storage: no list */ }
    return null;
  }

  async function load() {
    if (!(await enabled())) {
      setBlocklist(null);
      return null;
    }
    const rec = await stored();
    const age = rec ? now() - rec.fetchedAt : Infinity;
    let list = null;
    if (rec && age <= BLOCKLIST_MAX_AGE_MS) {
      list = createBlocklist(parseUrlList(rec.text), { name: LIST_NAME, fetchedAt: rec.fetchedAt });
    }
    setBlocklist(list);
    // Without alarms, a worker start is the refresh point; with them this only catches a missed alarm.
    if (age > REFRESH_MS) refresh().catch(() => {});
    return list;
  }

  /**
   * The list for this worker run, loaded from `chrome.storage.local` once. Await it at the start of every message so a restarted
   * worker still has the list. Never throws.
   * @returns {Promise<import('./core/index.js').Blocklist|null>}
   */
  function ensureBlocklist() {
    loaded ??= load().catch(() => {
      loaded = null;
      return null;
    });
    return loaded;
  }

  /**
   * Download the feed and store it. On any failure the old list stays. Calls made while one runs share it.
   * @returns {Promise<boolean>} true when a new list was stored
   */
  function refresh() {
    refreshing ??= (async () => {
      if (!(await enabled()) || typeof doFetch !== 'function') return false;
      const ctl = typeof AbortController === 'function' ? new AbortController() : null;
      const timer = ctl ? setTimeout(() => ctl.abort(), timeoutMs) : null;
      try {
        const res = await doFetch(FEED_URL, { signal: ctl?.signal, credentials: 'omit', cache: 'no-store' });
        if (!res?.ok) return false;
        const text = await res.text();
        if (typeof text !== 'string' || text.length > MAX_BYTES) return false;
        const urls = parseUrlList(text);
        if (urls.length === 0) return false;
        const fetchedAt = now();
        const list = createBlocklist(urls, { name: LIST_NAME, fetchedAt });
        try {
          await local.set({ [STORAGE_KEY]: { text: urls.join('\n'), fetchedAt, size: list.size } });
        } catch { /* storage full: keep the list in memory for this run */ }
        setBlocklist(list);
        loaded = Promise.resolve(list);
        return true;
      } catch {
        return false;
      } finally {
        if (timer) clearTimeout(timer);
      }
    })().finally(() => {
      refreshing = null;
    });
    return refreshing;
  }

  /** The setting changed: drop what was loaded, then load or clear. Resolves when the list is in place. */
  async function settingChanged() {
    loaded = null;
    if (await enabled()) {
      const list = await ensureBlocklist();
      if (!list) await refresh();
    } else {
      setBlocklist(null);
      try { await local.remove(STORAGE_KEY); } catch { /* ignore */ }
    }
  }

  /**
   * Keep a 12 h alarm while the setting is on. A no-op where `chrome.alarms` is missing.
   * @param {{ create?: Function, clear?: Function }|undefined} alarms
   */
  async function syncAlarm(alarms) {
    if (!alarms || typeof alarms.create !== 'function') return;
    try {
      if (await enabled()) alarms.create(ALARM_NAME, { periodInMinutes: REFRESH_MINUTES });
      else alarms.clear?.(ALARM_NAME);
    } catch { /* ignore */ }
  }

  return { ensureBlocklist, refresh, settingChanged, syncAlarm, enabled };
}
