// Registry clients for npm and PyPI. Isomorphic: only fetch, AbortController, Map and JSON.
import { isValidName } from './names.js';

/**
 * @typedef {{ status: 'found'|'missing'|'error', exists: boolean|null, created: string|null, versions: number|null,
 *   latest: string|null, deprecated: boolean, description: string|null, weeklyDownloads: number|null, error?: string,
 *   expires?: string|null, domainStatus?: string[] }} RegistryInfo
 * Domain lookups (RDAP) also fill `expires` and `domainStatus`; `created` is the registration date.
 */

const DOMAIN_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/;
const RDAP_ACCEPT = 'application/rdap+json, application/json';

/** @returns {RegistryInfo} */
function missing() {
  return { status: 'missing', exists: false, created: null, versions: null, latest: null, deprecated: false, description: null, weeklyDownloads: null };
}

/**
 * @param {string} message
 * @returns {RegistryInfo}
 */
function failure(message) {
  return { status: 'error', exists: null, created: null, versions: null, latest: null, deprecated: false, description: null, weeklyDownloads: null, error: message };
}

/**
 * @param {Partial<RegistryInfo>} fields
 * @returns {RegistryInfo}
 */
function found(fields) {
  return { status: 'found', exists: true, created: null, versions: null, latest: null, deprecated: false, description: null, weeklyDownloads: null, ...fields };
}

/**
 * Fill in defaults so partial fixture entries are valid RegistryInfo values.
 * @param {Partial<RegistryInfo>} entry
 * @returns {RegistryInfo}
 */
function completeInfo(entry) {
  const status = entry.status ?? 'found';
  if (status === 'missing') return { ...missing(), ...entry, status, exists: false };
  if (status === 'error') return { ...failure(entry.error ?? 'error'), ...entry, status, exists: null };
  return found({ ...entry, status: 'found' });
}

/**
 * @param {unknown} v
 * @returns {string|null}
 */
function str(v) {
  return typeof v === 'string' ? v : null;
}

/**
 * Create a registry client.
 * @param {{ fetch?: typeof globalThis.fetch, timeoutMs?: number, cache?: { get(k: string): any, set(k: string, v: any): any, delete?(k: string): any } }} [opts]
 * @returns {{ lookup(eco: 'npm'|'pypi', name: string): Promise<RegistryInfo>, lookupDomain(registrable: string): Promise<RegistryInfo> }}
 */
const IS_BROWSER = typeof document !== 'undefined' || (typeof navigator !== 'undefined' && /Mozilla/.test(String(navigator.userAgent)));

export function createRegistry({ fetch = globalThis.fetch, timeoutMs = 2500, cache = new Map() } = {}) {
  /**
   * GET a URL as JSON with a deadline. The deadline also covers reading the body.
   * @param {string} url
   * @param {string} [accept]
   * @returns {Promise<{ status: number, body: any }>}
   */
  async function getJson(url, accept = 'application/json') {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      /** @type {Record<string, string>} */
      const headers = { accept };
      // rdap.org sits behind a bot filter that rejects anonymous non-browser clients; identify ourselves outside browsers.
      if (!IS_BROWSER) headers['user-agent'] = 'banshee/0.2 (+https://github.com/Jeonsubb/banshee)';
      const res = await fetch(url, { headers, signal: ctl.signal });
      if (res.status === 404) {
        let body = null;
        try { body = await res.json(); } catch { body = null; }
        return { status: 404, body };
      }
      if (res.status !== 200) return { status: res.status, body: null };
      return { status: 200, body: await res.json() };
    } finally {
      clearTimeout(timer);
    }
  }

  /** @param {string} name */
  async function npm(name) {
    const { status, body } = await getJson(`https://registry.npmjs.org/${name.replace('/', '%2f')}`);
    if (status === 404) return missing();
    if (status !== 200) return failure(`HTTP ${status}`);
    if (!body || typeof body !== 'object') return failure('invalid response');
    const versions = body.versions && typeof body.versions === 'object' ? body.versions : {};
    const count = Object.keys(versions).length;
    if (count === 0 && body.time && body.time.unpublished) return missing();
    const latest = str(body['dist-tags']?.latest);
    const latestDoc = latest ? versions[latest] : undefined;
    /** @type {number|null} */
    let weeklyDownloads = null;
    try {
      const dl = await getJson(`https://api.npmjs.org/downloads/point/last-week/${name}`);
      if (dl.status === 200 && typeof dl.body?.downloads === 'number') weeklyDownloads = dl.body.downloads;
    } catch {
      weeklyDownloads = null;
    }
    return found({
      created: str(body.time?.created),
      versions: count,
      latest,
      deprecated: Boolean(latestDoc?.deprecated),
      description: str(body.description) ?? str(latestDoc?.description),
      weeklyDownloads,
    });
  }

  /** @param {string} name */
  async function pypi(name) {
    const { status, body } = await getJson(`https://pypi.org/pypi/${name}/json`);
    if (status === 404) return missing();
    if (status !== 200) return failure(`HTTP ${status}`);
    if (!body || typeof body !== 'object') return failure('invalid response');
    let earliest = null;
    let earliestMs = Infinity;
    let count = 0;
    /** @param {any} file */
    const consider = (file) => {
      const t = str(file?.upload_time_iso_8601);
      const ms = t ? Date.parse(t) : NaN;
      if (!Number.isNaN(ms) && ms < earliestMs) {
        earliestMs = ms;
        earliest = t;
      }
    };
    const releases = body.releases && typeof body.releases === 'object' ? body.releases : null;
    if (releases) {
      for (const files of Object.values(releases)) {
        if (!Array.isArray(files) || files.length === 0) continue;
        count++;
        files.forEach(consider);
      }
    } else if (Array.isArray(body.urls)) {
      body.urls.forEach(consider); // newer PyPI payloads may omit `releases`
    }
    return found({
      created: earliest,
      versions: releases ? count : null,
      latest: str(body.info?.version),
      description: str(body.info?.summary),
    });
  }

  /**
   * RDAP lookup through rdap.org, which redirects to the registry that owns the TLD.
   * @param {string} registrable
   * @returns {Promise<RegistryInfo>}
   */
  async function domain(registrable) {
    const { status, body } = await getJson(`https://rdap.org/domain/${registrable}`, RDAP_ACCEPT);
    // rdap.org answers 404 itself when the TLD has no RDAP service; that is not "unregistered".
    if (status === 404 && body && typeof body.title === 'string' && /no rdap service/i.test(body.title)) return failure('no RDAP service for this TLD');
    if (status === 404) return { ...missing(), expires: null, domainStatus: [] };
    if (status !== 200) return failure(`HTTP ${status}`);
    if (!body || typeof body !== 'object') return failure('invalid response');
    /** @param {string} action */
    const eventDate = (action) => {
      const events = Array.isArray(body.events) ? body.events : [];
      const e = events.find((/** @type {any} */ x) => x && x.eventAction === action);
      return str(e?.eventDate);
    };
    return found({
      created: eventDate('registration'),
      expires: eventDate('expiration'),
      domainStatus: Array.isArray(body.status) ? body.status.filter((/** @type {unknown} */ x) => typeof x === 'string') : [],
    });
  }

  /**
   * @param {'npm'|'pypi'} eco
   * @param {string} name
   * @returns {Promise<RegistryInfo>}
   */
  async function fetchInfo(eco, name) {
    try {
      if (!isValidName(eco, name)) return failure('invalid package name');
      return eco === 'npm' ? await npm(name) : await pypi(name);
    } catch (e) {
      const aborted = e && /** @type {any} */ (e).name === 'AbortError';
      return failure(aborted ? `timeout after ${timeoutMs}ms` : String((e && /** @type {any} */ (e).message) || e));
    }
  }

  /**
   * @param {string} key
   * @param {() => Promise<RegistryInfo>} make
   * @returns {Promise<RegistryInfo>}
   */
  function cached(key, make) {
    const hit = cache.get(key);
    if (hit) return Promise.resolve(hit);
    const p = make();
    cache.set(key, p);
    // A failed lookup must not stick for the life of a long-running process.
    p.then((info) => {
      if (info.status === 'error' && typeof cache.delete === 'function') cache.delete(key);
    });
    return p;
  }

  /**
   * @param {string} registrable
   * @returns {Promise<RegistryInfo>}
   */
  function lookupDomain(registrable) {
    const name = typeof registrable === 'string' ? registrable.trim().toLowerCase() : '';
    return cached(`web:${name}`, async () => {
      try {
        if (!DOMAIN_RE.test(name) || name.length > 253) return failure('invalid domain name');
        return await domain(name);
      } catch (e) {
        const aborted = e && /** @type {any} */ (e).name === 'AbortError';
        return failure(aborted ? `timeout after ${timeoutMs}ms` : String((e && /** @type {any} */ (e).message) || e));
      }
    });
  }

  return {
    lookup(eco, name) {
      if (/** @type {string} */ (eco) === 'web') return lookupDomain(name);
      return cached(`${eco}:${name}`, () => fetchInfo(eco, name));
    },
    lookupDomain,
  };
}

/**
 * A registry backed by a plain object keyed `eco:name`. Unlisted names are missing.
 * Domains use the key `web:<registrable>` and are served by `lookupDomain(registrable)`.
 * Entries may be partial; defaults are filled in.
 * @param {Record<string, Partial<RegistryInfo>>} map
 * @returns {{ lookup(eco: 'npm'|'pypi', name: string): Promise<RegistryInfo>, lookupDomain(registrable: string): Promise<RegistryInfo> }}
 */
export function createFixtureRegistry(map) {
  const table = map && typeof map === 'object' ? map : {};
  /** @param {string} key */
  const get = (key) => (Object.prototype.hasOwnProperty.call(table, key) ? completeInfo(table[key]) : missing());
  return {
    async lookup(eco, name) {
      return get(`${eco}:${name}`);
    },
    async lookupDomain(registrable) {
      return get(`web:${registrable}`);
    },
  };
}
