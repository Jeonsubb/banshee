// File cache for registry results. Node only.
// Stores settled RegistryInfo values (never promises) keyed `eco:name`, and only `found` or `missing`:
// an `error` result must be retried, not remembered. The one exception is an entry stored with an explicit
// short lifetime (`set(key, value, ttlMs)`): domain lookups use it so that a down RDAP server is not asked again
// by every hook call within a minute.
import { readFileSync, writeFileSync, renameSync, statSync, mkdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

/**
 * @typedef {import('../core/registry.js').RegistryInfo} RegistryInfo
 * @typedef {{ get(key: string): RegistryInfo|undefined, set(key: string, value: RegistryInfo, ttlMs?: number): any, flush(): void }} DiskCache
 */

/** Longest lifetime an `error` entry may have, whatever the file says. */
const MAX_ERROR_TTL_MS = 60_000;
/** How long a failed domain lookup is remembered. */
export const ERROR_TTL_MS = 60_000;

/** @param {any} entry */
function validEntry(entry) {
  return (
    entry &&
    typeof entry === 'object' &&
    typeof entry.at === 'number' &&
    entry.info &&
    typeof entry.info === 'object' &&
    (entry.info.status === 'found' ||
      entry.info.status === 'missing' ||
      (entry.info.status === 'error' && typeof entry.ttl === 'number' && entry.ttl > 0 && entry.ttl <= MAX_ERROR_TTL_MS))
  );
}

/**
 * Entries written by someone else are ignored: the default file lives in a temp directory that other
 * local users may be able to write to, and a forged "found" or "missing" entry would change verdicts.
 * @param {string} file
 */
function ownedByUs(file) {
  try {
    const uid = process.getuid?.();
    return uid === undefined || statSync(file).uid === uid;
  } catch {
    return false;
  }
}

/**
 * @param {string} file
 * @returns {Record<string, { at: number, info: RegistryInfo, ttl?: number }>}
 */
function readEntries(file) {
  try {
    if (!ownedByUs(file)) return {};
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    /** @type {Record<string, { at: number, info: RegistryInfo, ttl?: number }>} */
    const out = Object.create(null);
    for (const [k, v] of Object.entries(parsed)) if (validEntry(v)) out[k] = v;
    return out;
  } catch {
    return {}; // missing or corrupt: start empty
  }
}

/**
 * Create a Map-like disk cache. The file is read lazily on first use. `set` only touches memory;
 * `flush()` merges with what other processes wrote meanwhile and saves. Failures never throw.
 * @param {{ file?: string, ttlMs?: number, now?: () => number }} [opts]
 * @returns {DiskCache}
 */
export function createDiskCache({ file = join(tmpdir(), 'banshee-cache.json'), ttlMs = 3600_000, now = Date.now } = {}) {
  /** @type {Record<string, { at: number, info: RegistryInfo, ttl?: number }>|null} */
  let loaded = null;
  /** @type {Map<string, { at: number, info: RegistryInfo, ttl?: number }>} */
  const dirty = new Map();
  const load = () => (loaded ??= readEntries(file));
  const fresh = (/** @type {{ at: number, ttl?: number }} */ e) => now() - e.at <= (e.ttl ?? ttlMs) && e.at <= now() + 60_000;

  return {
    get(key) {
      const entry = dirty.get(key) ?? load()[key];
      return entry && fresh(entry) ? entry.info : undefined;
    },
    set(key, value, entryTtlMs) {
      if (!value) return;
      const settled = value.status === 'found' || value.status === 'missing';
      const shortLived = value.status === 'error' && typeof entryTtlMs === 'number' && entryTtlMs > 0;
      if (!settled && !shortLived) return;
      /** @type {{ at: number, info: RegistryInfo, ttl?: number }} */
      const entry = { at: now(), info: value };
      if (shortLived) entry.ttl = Math.min(entryTtlMs, MAX_ERROR_TTL_MS);
      dirty.set(key, entry);
      load()[key] = entry;
    },
    flush() {
      if (dirty.size === 0) return;
      const tmp = `${file}.${process.pid}.tmp`;
      try {
        const merged = readEntries(file);
        for (const [k, v] of Object.entries(merged)) if (!fresh(v)) delete merged[k];
        for (const [k, v] of dirty) merged[k] = v;
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(tmp, JSON.stringify(merged), { mode: 0o600 });
        renameSync(tmp, file);
        dirty.clear();
      } catch {
        try {
          unlinkSync(tmp);
        } catch {
          /* nothing to clean up */
        }
      }
    },
  };
}

/**
 * Wrap a registry so `lookup` consults the disk cache first and records settled results.
 * When the registry has `lookupDomain`, it is wrapped too: key `web:<registrable>`, `found` and `missing` with the
 * normal lifetime, `error` for 60 seconds.
 * @param {{ lookup(eco: 'npm'|'pypi', name: string): Promise<RegistryInfo>, lookupDomain?(registrable: string): Promise<RegistryInfo> }} registry
 * @param {DiskCache} cache
 * @returns {{ lookup(eco: 'npm'|'pypi', name: string): Promise<RegistryInfo>, lookupDomain(registrable: string): Promise<RegistryInfo> }}
 */
export function withDiskCache(registry, cache) {
  /** @type {any} */
  const wrapped = {
    async lookup(/** @type {'npm'|'pypi'} */ eco, /** @type {string} */ name) {
      const key = `${eco}:${name}`;
      const hit = cache.get(key);
      if (hit) return hit;
      const info = await registry.lookup(eco, name);
      cache.set(key, info);
      return info;
    },
  };
  if (typeof registry.lookupDomain === 'function') {
    wrapped.lookupDomain = async (/** @type {string} */ registrable) => {
      const name = String(registrable).trim().toLowerCase();
      const key = `web:${name}`;
      const hit = cache.get(key);
      if (hit) return hit;
      const info = await /** @type {any} */ (registry).lookupDomain(name);
      cache.set(key, info, ERROR_TTL_MS);
      return info;
    };
  }
  return wrapped;
}
