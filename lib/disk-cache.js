// File cache for registry results. Node only.
// Stores settled RegistryInfo values (never promises) keyed `eco:name`, and only `found` or `missing`:
// an `error` result must be retried, not remembered.
import { readFileSync, writeFileSync, renameSync, statSync, mkdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

/**
 * @typedef {import('../core/registry.js').RegistryInfo} RegistryInfo
 * @typedef {{ get(key: string): RegistryInfo|undefined, set(key: string, value: RegistryInfo): any, flush(): void }} DiskCache
 */

/** @param {any} entry */
function validEntry(entry) {
  return (
    entry &&
    typeof entry === 'object' &&
    typeof entry.at === 'number' &&
    entry.info &&
    typeof entry.info === 'object' &&
    (entry.info.status === 'found' || entry.info.status === 'missing')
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
 * @returns {Record<string, { at: number, info: RegistryInfo }>}
 */
function readEntries(file) {
  try {
    if (!ownedByUs(file)) return {};
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    /** @type {Record<string, { at: number, info: RegistryInfo }>} */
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
  /** @type {Record<string, { at: number, info: RegistryInfo }>|null} */
  let loaded = null;
  /** @type {Map<string, { at: number, info: RegistryInfo }>} */
  const dirty = new Map();
  const load = () => (loaded ??= readEntries(file));
  const fresh = (/** @type {{ at: number }} */ e) => now() - e.at <= ttlMs && e.at <= now() + 60_000;

  return {
    get(key) {
      const entry = dirty.get(key) ?? load()[key];
      return entry && fresh(entry) ? entry.info : undefined;
    },
    set(key, value) {
      if (!value || (value.status !== 'found' && value.status !== 'missing')) return;
      const entry = { at: now(), info: value };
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
 * @param {{ lookup(eco: 'npm'|'pypi', name: string): Promise<RegistryInfo> }} registry
 * @param {DiskCache} cache
 * @returns {{ lookup(eco: 'npm'|'pypi', name: string): Promise<RegistryInfo> }}
 */
export function withDiskCache(registry, cache) {
  return {
    async lookup(eco, name) {
      const key = `${eco}:${name}`;
      const hit = cache.get(key);
      if (hit) return hit;
      const info = await registry.lookup(eco, name);
      cache.set(key, info);
      return info;
    },
  };
}
