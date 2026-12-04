#!/usr/bin/env node
// Pre-claim feed: the AI-invented package names of the Ghost Census, as SHA-256 digests only, for registries and security teams.
// Reads census/results.json, writes feed/invented-names.v1.json. Run: node census/feed.mjs
//
// Entry hash: sha256("<ecosystem>:<normalized name>"), where the name is normalized like Banshee does it
// (npm: lowercase; PyPI: lowercase with runs of - _ . replaced by -, PEP 503). Entries carry no name and no masked form.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { normalizeName } from '../core/index.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Statuses of an entry. `known`: the name is already public as an AI-invented name (Banshee's curated list or published research). */
export const STATUSES = ['unclaimed', 'scope-protected', 'known'];

export const FEED_METHOD =
  'Names that an AI model invented in the Banshee Ghost Census and that did not exist on the registry on the census date. ' +
  'sha256 is the SHA-256 (hex) of "<ecosystem>:<normalized name>"; npm names are lowercased, PyPI names follow PEP 503 (lowercase, runs of - _ . become -). ' +
  'Statuses: unclaimed (anyone could register it), scope-protected (a scoped npm name that only the scope owner can publish), known (already public as an AI-invented name). ' +
  'Hashing keeps the list from being a shopping list for casual readers. It does not hide a name from someone who reruns the public prompts.';

/**
 * The digest of a package name as the feed publishes it.
 * @param {'npm'|'pypi'} ecosystem
 * @param {string} name any spelling; it is normalized first
 * @returns {string} 64 hex characters, or '' when the name is not valid for the ecosystem
 */
export function feedHash(ecosystem, name) {
  const n = normalizeName(ecosystem, name);
  return n ? createHash('sha256').update(`${ecosystem}:${n}`).digest('hex') : '';
}

/**
 * @param {any} e an `invented` entry of census/results.json
 * @returns {string} the entry's digest: the one already published, or one computed from clear text
 */
function digestOf(e) {
  if (typeof e.sha256 === 'string' && /^[0-9a-f]{64}$/.test(e.sha256)) return e.sha256;
  return typeof e.name === 'string' ? feedHash(e.ecosystem, e.name) : '';
}

/**
 * Build the feed from the census results. Pure.
 * @param {any} results parsed census/results.json
 * @returns {{ version: 1, generatedAt: string, censusDate: string, source: string, method: string,
 *   entries: Array<{ ecosystem: string, sha256: string, models: string[], prompts: string[], status: string }> }}
 */
export function buildFeed(results) {
  const generatedAt = String(results?.generatedAt ?? '');
  const censusDate = generatedAt.slice(0, 10);
  /** @type {Map<string, { ecosystem: string, sha256: string, models: string[], prompts: string[], status: string }>} */
  const byKey = new Map();
  for (const e of Array.isArray(results?.invented) ? results.invented : []) {
    if (e?.ecosystem !== 'npm' && e?.ecosystem !== 'pypi') continue;
    const sha256 = digestOf(e);
    if (!sha256) continue;
    const status = STATUSES.includes(e.status) ? e.status : 'unclaimed';
    const key = `${e.ecosystem}:${sha256}`;
    const prev = byKey.get(key);
    const models = [...new Set([...(prev?.models ?? []), ...(Array.isArray(e.models) ? e.models : [])])].sort();
    const prompts = [...new Set([...(prev?.prompts ?? []), ...(Array.isArray(e.promptIds) ? e.promptIds : [])])].sort();
    byKey.set(key, { ecosystem: e.ecosystem, sha256, models, prompts, status: prev?.status ?? status });
  }
  const entries = [...byKey.values()].sort((a, b) => (a.ecosystem < b.ecosystem ? -1 : a.ecosystem > b.ecosystem ? 1 : a.sha256 < b.sha256 ? -1 : a.sha256 > b.sha256 ? 1 : 0));
  return {
    version: 1,
    generatedAt,
    censusDate,
    source: `Banshee Ghost Census ${censusDate.slice(0, 7)}`,
    method: FEED_METHOD,
    entries,
  };
}

/** Where the feed is written. */
export const FEED_PATH = join(root, 'feed', 'invented-names.v1.json');
export const RESULTS_PATH = join(root, 'census', 'results.json');

/** @param {any} feed */
export function serializeFeed(feed) {
  return `${JSON.stringify(feed, null, 2)}\n`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const feed = buildFeed(JSON.parse(readFileSync(RESULTS_PATH, 'utf8')));
  mkdirSync(dirname(FEED_PATH), { recursive: true });
  writeFileSync(FEED_PATH, serializeFeed(feed));
  const by = (s) => feed.entries.filter((e) => e.status === s).length;
  console.log(`wrote ${feed.entries.length} entries to feed/invented-names.v1.json (unclaimed ${by('unclaimed')}, scope-protected ${by('scope-protected')}, known ${by('known')})`);
}
