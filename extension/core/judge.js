// Judge packages against registry truth. Verdicts come from registry responses and public datasets, never from a model.
import { damerauLevenshtein, squash } from './names.js';
import { findKnown } from './known.js';
import { getPopular } from './popular/index.js';
import { createRegistry } from './registry.js';

/** @typedef {import('./parse-command.js').PackageRef} PackageRef */
/** @typedef {import('./registry.js').RegistryInfo} RegistryInfo */
/** @typedef {{ id: 'KNOWN_SLOPSQUAT'|'POPULAR'|'MISSING'|'NEWBORN'|'OBSCURE'|'LOOKALIKE'|'PLACEHOLDER'|'DEPRECATED'|'UNREACHABLE'|'PRIVATE_INDEX', detail: string }} Signal */
/** @typedef {{ ref: PackageRef, verdict: 'ALIVE'|'UNKNOWN'|'RESTLESS'|'POSSESSED'|'PHANTOM', score: number, signals: Signal[],
 *   suggestion: { name: string, reason: 'known'|'nearest', source?: string } | null, registry: RegistryInfo|null, checkedAt: string }} Verdict */

export const VERDICT_ORDER = ['ALIVE', 'UNKNOWN', 'RESTLESS', 'POSSESSED', 'PHANTOM'];

const DAY_MS = 86_400_000;
const NEWBORN_DAYS = 30;
const OBSCURE_NPM_WEEKLY = 500;
const OBSCURE_PYPI_VERSIONS = 2;
const NEAREST_POOL = 5000;
const CONCURRENCY = 6;
const PLACEHOLDER_RE = /placeholder|security holding|prevent(s|ing)? dependency confusion|name is reserved|reserved (for|by)|do not use|malicious/i;

/** Score for each signal (design.md, Requirement 3.5). */
const WEIGHT = { NEWBORN: 2, OBSCURE: 1, LOOKALIKE: 2, PLACEHOLDER: 3, DEPRECATED: 1 };

/**
 * Highest verdict by severity, or 'ALIVE' for an empty list. Accepts Verdict objects or verdict strings.
 * @param {Array<{ verdict: string } | string>} verdicts
 * @returns {'ALIVE'|'UNKNOWN'|'RESTLESS'|'POSSESSED'|'PHANTOM'}
 */
export function worstVerdict(verdicts) {
  let worst = 0;
  for (const v of verdicts ?? []) {
    const rank = VERDICT_ORDER.indexOf(typeof v === 'string' ? v : v?.verdict);
    if (rank > worst) worst = rank;
  }
  return /** @type {any} */ (VERDICT_ORDER[worst]);
}

/** @type {Partial<Record<'npm'|'pypi', string[]>>} */
const squashedPool = {};

/** @param {'npm'|'pypi'} eco */
function pool(eco) {
  const list = getPopular(eco).list.slice(0, NEAREST_POOL);
  squashedPool[eco] ??= list.map(squash);
  return { list, squashed: /** @type {string[]} */ (squashedPool[eco]) };
}

/**
 * Closest name among the 5,000 most popular packages, or null.
 * `rank` is the 0-based index in the popularity list (most popular first).
 * A match is an edit distance within the limit for the name length (0 under 4 chars, 1 up to 6, else 2),
 * or a name that differs only by `-`, `_`, `.` or case (reported as distance 1).
 * @param {'npm'|'pypi'} eco
 * @param {string} name
 * @returns {{ name: string, distance: number, rank: number } | null}
 */
export function nearestPopular(eco, name) {
  const max = name.length < 4 ? 0 : name.length <= 6 ? 1 : 2;
  const mine = squash(name);
  const { list, squashed } = pool(eco);
  /** @type {{ name: string, distance: number, rank: number } | null} */
  let best = null;
  for (let i = 0; i < list.length; i++) {
    const cand = list[i];
    if (cand === name) continue;
    let d = damerauLevenshtein(name, cand, max);
    if (d > max) {
      if (squashed[i] !== mine) continue;
      d = 1;
    }
    if (!best || d < best.distance) best = { name: cand, distance: d, rank: i };
  }
  return best;
}

/**
 * @param {{ lookup(eco: 'npm'|'pypi', name: string): Promise<RegistryInfo> }} registry
 * @param {PackageRef} ref
 * @returns {Promise<RegistryInfo>}
 */
async function lookup(registry, ref) {
  try {
    return await registry.lookup(ref.ecosystem, ref.name);
  } catch (e) {
    return { status: 'error', exists: null, created: null, versions: null, latest: null, deprecated: false, description: null, weeklyDownloads: null, error: String((e && /** @type {any} */ (e).message) || e) };
  }
}

/**
 * Judge one package.
 * @param {PackageRef} ref
 * @param {{ registry?: { lookup(eco: 'npm'|'pypi', name: string): Promise<RegistryInfo> }, now?: number | (() => number) }} [deps]
 * @returns {Promise<Verdict>}
 */
export async function judge(ref, { registry = createRegistry(), now = Date.now() } = {}) {
  const t = typeof now === 'function' ? now() : now;
  const checkedAt = new Date(t).toISOString();
  const eco = ref.ecosystem;
  const name = ref.name;
  /** @type {(verdict: Verdict['verdict'], score: number, signals: Signal[], suggestion: Verdict['suggestion'], info: RegistryInfo|null) => Verdict} */
  const done = (verdict, score, signals, suggestion, info) => ({ ref, verdict, score, signals, suggestion, registry: info, checkedAt });

  // 1. Curated list of known slopsquats.
  const known = findKnown(eco, name);
  if (known) {
    const info = await lookup(registry, ref);
    return done(
      info.status === 'missing' ? 'PHANTOM' : 'POSSESSED',
      9,
      [{ id: 'KNOWN_SLOPSQUAT', detail: known.note }],
      { name: known.alternative, reason: 'known', source: known.source },
      info,
    );
  }

  // 2. Popular packages are alive without a network call.
  const popular = getPopular(eco);
  if (popular.set.has(name)) {
    return done('ALIVE', 0, [{ id: 'POPULAR', detail: `rank ${(popular.rank.get(name) ?? 0) + 1}` }], null, null);
  }

  // 3. Ask the registry.
  const info = await lookup(registry, ref);
  if (info.status === 'missing') {
    if (ref.privateIndex) {
      return done('UNKNOWN', 0, [{ id: 'PRIVATE_INDEX', detail: 'installed from a non-default index; the public registry says nothing about it' }], null, info);
    }
    const near = nearestPopular(eco, name);
    return done('PHANTOM', 9, [{ id: 'MISSING', detail: `not found on ${eco === 'npm' ? 'npm' : 'PyPI'}` }], near ? { name: near.name, reason: 'nearest' } : null, info);
  }
  if (info.status === 'error') {
    return done('UNKNOWN', 0, [{ id: 'UNREACHABLE', detail: info.error ?? 'registry error' }], null, info);
  }

  // 4. The package exists: score the signals.
  /** @type {Signal[]} */
  const signals = [];
  let score = 0;
  /** @param {keyof typeof WEIGHT} id @param {string} detail */
  const add = (id, detail) => {
    signals.push({ id, detail });
    score += WEIGHT[id];
  };
  const created = info.created ? Date.parse(info.created) : NaN;
  if (!Number.isNaN(created) && t - created <= NEWBORN_DAYS * DAY_MS) {
    add('NEWBORN', `first published ${Math.max(0, Math.floor((t - created) / DAY_MS))} days ago`);
  }
  if (eco === 'npm' && info.weeklyDownloads !== null && info.weeklyDownloads < OBSCURE_NPM_WEEKLY) {
    add('OBSCURE', `${info.weeklyDownloads} downloads last week`);
  } else if (eco === 'pypi' && info.versions !== null && info.versions <= OBSCURE_PYPI_VERSIONS) {
    add('OBSCURE', `${info.versions} release${info.versions === 1 ? '' : 's'}`);
  }
  const near = nearestPopular(eco, name);
  // For LOOKALIKE the detail is the popular name it resembles; messages.js builds "LOOKALIKE of <name>" from it.
  if (near) add('LOOKALIKE', near.name);
  const placeholder = info.description ? PLACEHOLDER_RE.exec(info.description) : null;
  if (placeholder) add('PLACEHOLDER', placeholder[0]);
  if (eco === 'npm' && info.deprecated) add('DEPRECATED', 'the latest version is deprecated');

  const verdict = score >= 3 ? 'POSSESSED' : score >= 1 ? 'RESTLESS' : 'ALIVE';
  return done(verdict, score, signals, verdict === 'POSSESSED' && near ? { name: near.name, reason: 'nearest' } : null, info);
}

/**
 * Judge many packages: duplicates by `ecosystem:name` are judged once (first occurrence wins),
 * up to 6 at a time. Results keep the order of first occurrence.
 * @param {PackageRef[]} refs
 * @param {Parameters<typeof judge>[1]} [deps]
 * @returns {Promise<Verdict[]>}
 */
export async function judgeAll(refs, deps = {}) {
  const seen = new Set();
  /** @type {PackageRef[]} */
  const unique = [];
  for (const r of refs ?? []) {
    const key = `${r.ecosystem}:${r.name}`;
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(r);
    }
  }
  const shared = { ...deps, registry: deps.registry ?? createRegistry() };
  /** @type {Verdict[]} */
  const out = new Array(unique.length);
  let next = 0;
  const worker = async () => {
    while (next < unique.length) {
      const i = next++;
      try {
        out[i] = await judge(unique[i], shared);
      } catch (e) {
        // The guard must not crash the agent: report the package as unverified.
        out[i] = {
          ref: unique[i], verdict: 'UNKNOWN', score: 0, signals: [{ id: 'UNREACHABLE', detail: `internal error: ${String((e && /** @type {any} */ (e).message) || e)}` }],
          suggestion: null, registry: null, checkedAt: new Date().toISOString(),
        };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, unique.length) }, worker));
  return out;
}
