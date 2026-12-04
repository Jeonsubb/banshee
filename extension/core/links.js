// Judge links the way judge.js judges packages: with registry data (RDAP) and public lists, never with a model.
// Isomorphic: no node: imports. Side effects (registry, now) are injected.
import { damerauLevenshtein, squash } from './names.js';
import { extractUrls, parseHost } from './domains.js';
import { BRANDS, findBrandByDomain, brandKeywordsIn } from './brands.js';
import { getTopDomains } from './popular/domains.js';
import { createRegistry } from './registry.js';

/** @typedef {import('./domains.js').ParsedHost} ParsedHost */
/** @typedef {import('./brands.js').Brand} Brand */
/** @typedef {import('./registry.js').RegistryInfo} RegistryInfo */
/**
 * `text` is the visible anchor text when known.
 * @typedef {{ ecosystem: 'web', name: string, raw: string, source: 'link'|'text', origin: string, host?: string, text?: string }} LinkRef
 */
/** @typedef {{ id: string, detail: string }} LinkSignal */
/**
 * Same shape as a package Verdict; `ref` is a LinkRef and the suggestion is an official domain.
 * @typedef {{ ref: LinkRef, verdict: 'ALIVE'|'UNKNOWN'|'RESTLESS'|'POSSESSED'|'PHANTOM', score: number, signals: LinkSignal[],
 *   suggestion: { name: string, reason: 'official' } | null, registry: RegistryInfo|null, checkedAt: string }} LinkVerdict
 */
/** @typedef {{ registry?: { lookupDomain(registrable: string): Promise<RegistryInfo> }, now?: number | (() => number) }} LinkDeps */

/** User content on reputable platforms: the platform is fine, the page may not be. */
export const SHARED_HOSTS = new Set(
  (
    'sites.google.com docs.google.com forms.gle notion.site github.io vercel.app netlify.app pages.dev web.app firebaseapp.com ' +
    'blogspot.com wixsite.com weebly.com glitch.me replit.app herokuapp.com azurewebsites.net s3.amazonaws.com r2.dev workers.dev ' +
    'ngrok-free.app trycloudflare.com'
  ).split(' '),
);

/** URL shorteners: the destination is hidden. */
export const SHORTENERS = new Set(
  'bit.ly han.gl me2.kr url.kr vo.la t.ly tinyurl.com is.gd buly.kr c11.kr abit.ly goo.gl ow.ly cutt.ly rebrand.ly shorturl.at t.co lrl.kr zrr.kr'.split(' '),
);

/** TLDs that are cheap and heavily used for abuse. One weak signal, never enough alone. */
export const RISKY_TLDS = new Set(
  'top xyz icu cyou sbs cfd buzz click shop rest monster live store online site vip lol quest bond cc tk ml ga cf gq work fit bar'.split(' '),
);

const DAY_MS = 86_400_000;
const NEWBORN_DAYS = 30;
const YOUNG_DAYS = 180;
const CONCURRENCY = 6;
/** Edit-distance matching needs enough letters to mean something. */
const LOOKALIKE_MIN_LEN = 5;
/** Same name under another TLD (`kbstar.top`) is flagged from this length on. */
const SAME_LABEL_MIN_LEN = 4;

/** Score for each signal (design.md, judgeLink steps 4 to 7). */
const WEIGHT = {
  TEXT_MISMATCH: 3, SHARED_HOST_BRAND: 2, PUNYCODE: 2, IP_HOST: 2, RISKY_TLD: 1, LOOKALIKE: 2, BRAND_IN_NAME: 2, NEWBORN: 2, YOUNG: 1,
};
/** Signals that say the link dresses up as something else. An unregistered domain with one of these is PHANTOM. */
const IMPERSONATION = new Set(['TEXT_MISMATCH', 'PUNYCODE', 'LOOKALIKE', 'BRAND_IN_NAME', 'SHARED_HOST_BRAND']);

/**
 * Verdict for a score: 3 or more POSSESSED, 1 or 2 RESTLESS, 0 ALIVE.
 * @param {number} score
 * @returns {'ALIVE'|'RESTLESS'|'POSSESSED'}
 */
export function verdictForScore(score) {
  return score >= 3 ? 'POSSESSED' : score >= 1 ? 'RESTLESS' : 'ALIVE';
}

/**
 * @param {Set<string>} set
 * @param {string} host
 * @returns {string} the set entry that equals the host or is a parent domain of it, or ''
 */
function matchHost(set, host) {
  if (set.has(host)) return host;
  for (let i = host.indexOf('.'); i >= 0; i = host.indexOf('.', i + 1)) {
    const parent = host.slice(i + 1);
    if (set.has(parent)) return parent;
  }
  return '';
}

/**
 * Lowercased path, query and fragment of a URL or bare link.
 * @param {string} raw
 * @returns {string}
 */
function pathOf(raw) {
  const rest = String(raw).trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/^\/\//, '');
  const i = rest.search(/[/?#]/);
  const path = i < 0 ? '' : rest.slice(i);
  try {
    return decodeURIComponent(path).toLowerCase();
  } catch {
    return path.toLowerCase();
  }
}

/**
 * The first host shown in the link text whose registrable domain differs from the link target's.
 * @param {unknown} text
 * @param {ParsedHost} target
 * @returns {ParsedHost|null}
 */
function claimedHost(text, target) {
  if (typeof text !== 'string' || text === '') return null;
  for (const { url } of extractUrls(text)) {
    const shown = parseHost(url);
    if (shown && shown.registrable !== target.registrable) return shown;
  }
  return null;
}

/** @type {Array<{ brand: Brand, target: string }>|null} */
let targets = null;

/** Squashed names a link can imitate: brand keywords and the labels of official domains. */
function brandTargets() {
  if (!targets) {
    targets = [];
    for (const brand of BRANDS) {
      const names = new Set(brand.keywords);
      for (const d of brand.domains) {
        const label = parseHost(d)?.label;
        if (label) names.add(label);
      }
      for (const n of names) targets.push({ brand, target: squash(n) });
    }
  }
  return targets;
}

/**
 * Does this label imitate a brand? The same name under another domain (`kbstar.top`), or a typo of it
 * (edit distance 1 for labels up to 6 letters, 2 above).
 * @param {string} label
 * @param {string} registrable
 * @returns {Brand|null}
 */
function findLookalike(label, registrable) {
  const mine = squash(label);
  /** @type {Brand|null} */
  let best = null;
  let bestDistance = Infinity;
  for (const { brand, target } of brandTargets()) {
    if (brand.domains.includes(registrable)) continue;
    let d = Infinity;
    if (mine === target) {
      if (target.length >= SAME_LABEL_MIN_LEN) d = 0;
    } else if (target.length >= LOOKALIKE_MIN_LEN && mine.length >= LOOKALIKE_MIN_LEN) {
      const max = mine.length <= 6 ? 1 : 2;
      const dist = damerauLevenshtein(mine, target, max);
      if (dist <= max) d = dist;
    }
    if (d < bestDistance) {
      best = brand;
      bestDistance = d;
    }
  }
  return best;
}

/**
 * @param {{ lookupDomain?(registrable: string): Promise<RegistryInfo> }} registry
 * @param {string} registrable
 * @returns {Promise<RegistryInfo>}
 */
async function lookup(registry, registrable) {
  try {
    if (typeof registry?.lookupDomain !== 'function') throw new Error('registry cannot look up domains');
    return await registry.lookupDomain(registrable);
  } catch (e) {
    return { status: 'error', exists: null, created: null, versions: null, latest: null, deprecated: false, description: null, weeklyDownloads: null, error: String((e && /** @type {any} */ (e).message) || e) };
  }
}

/**
 * The top-domain test. Tranco lists some domains under suffixes that `MULTI_SUFFIXES` does not know
 * (`google.co.id`), so the last three labels are checked as well.
 * @param {ParsedHost} p
 * @returns {number} 0-based rank, or -1
 */
function topRank(p) {
  const { rank } = getTopDomains();
  const direct = rank.get(p.registrable);
  if (direct !== undefined) return direct;
  const labels = p.host.split('.');
  if (labels.length >= 3) {
    const r = rank.get(labels.slice(-3).join('.'));
    if (r !== undefined) return r;
  }
  return -1;
}

/**
 * Judge one link.
 * @param {LinkRef} ref
 * @param {LinkDeps} [deps]
 * @returns {Promise<LinkVerdict>}
 */
export async function judgeLink(ref, { registry = createRegistry(), now = Date.now() } = {}) {
  const t = typeof now === 'function' ? now() : now;
  const checkedAt = new Date(t).toISOString();
  /** @type {(verdict: LinkVerdict['verdict'], score: number, signals: LinkSignal[], brand: Brand|null, info: RegistryInfo|null) => LinkVerdict} */
  const done = (verdict, score, signals, brand, info) => ({
    ref, verdict, score, signals, suggestion: brand ? { name: brand.domains[0], reason: 'official' } : null, registry: info, checkedAt,
  });

  // 1. Parse.
  const p = parseHost(ref?.raw);
  if (!p) return done('UNKNOWN', 0, [{ id: 'UNPARSABLE', detail: 'not a valid http(s) link' }], null, null);

  /** @type {LinkSignal[]} */
  const signals = [];
  let score = 0;
  /** @param {keyof typeof WEIGHT} id @param {string} detail */
  const add = (id, detail) => {
    signals.push({ id, detail });
    score += WEIGHT[id];
  };
  const shown = claimedHost(ref.text, p);
  const shownBrand = shown ? findBrandByDomain(shown.registrable) : null;
  /** The brand a warning points to. The brand the text claims comes first. */
  let brand = shownBrand;
  /** @param {Brand|null} b */
  const involve = (b) => {
    brand ??= b;
  };
  const addMismatch = () => {
    if (shown) add('TEXT_MISMATCH', `the text shows ${shown.registrable} but the link goes to ${p.registrable}`);
  };

  // 2. Official domain of a known brand: alive without a network call. User content on a platform's own hosts
  // (sites.google.com) is not the brand's own, so shared hosts skip this step.
  const sharedBase = matchHost(SHARED_HOSTS, p.host);
  const official = sharedBase ? null : findBrandByDomain(p.registrable);
  if (official) {
    signals.push({ id: 'OFFICIAL', detail: official.name });
    addMismatch();
    return done(verdictForScore(score), score, signals, brand, null);
  }

  // 3. Shortener: the destination is hidden.
  if (!p.isIp && matchHost(SHORTENERS, p.host)) {
    return done('RESTLESS', 1, [{ id: 'SHORTENER', detail: 'destination hidden' }], null, null);
  }

  // 4. The text shows one domain, the link goes to another. Applies to top domains too.
  addMismatch();

  // 5a. Shared hosting: fine unless it carries a brand name.
  if (sharedBase) {
    signals.push({ id: 'SHARED_HOST', detail: `user content on ${sharedBase}` });
    const subdomain = p.host.slice(0, Math.max(0, p.host.length - sharedBase.length - 1));
    const parts = [subdomain, ...pathOf(ref.raw).split('/')];
    const hit = parts.map((part) => brandKeywordsIn(part, p.registrable)[0]).find(Boolean);
    if (hit) {
      add('SHARED_HOST_BRAND', `${hit.name} name on ${sharedBase}`);
      involve(hit);
    }
    return done(verdictForScore(score), score, signals, brand, null);
  }

  // 5b. Top domain: alive without a network call.
  if (!p.isIp) {
    const rank = topRank(p);
    if (rank >= 0) {
      signals.push({ id: 'TOP_DOMAIN', detail: `rank ${rank + 1}` });
      return done(verdictForScore(score), score, signals, brand, null);
    }
  }

  // 6. Static signals.
  if (!p.isIp) {
    const lookalike = findLookalike(p.label, p.registrable);
    if (lookalike) {
      add('LOOKALIKE', `resembles ${lookalike.domains[0]} (${lookalike.name})`);
      involve(lookalike);
    } else {
      const named = brandKeywordsIn(p.label, p.registrable)[0];
      if (named) {
        add('BRAND_IN_NAME', `has the ${named.name} name in it`);
        involve(named);
      }
    }
  }
  if (p.punycode) add('PUNYCODE', 'xn-- label: may mix look-alike characters');
  if (p.isIp) add('IP_HOST', 'a raw IP address instead of a name');
  if (RISKY_TLDS.has(p.tld)) add('RISKY_TLD', `.${p.tld} is cheap and often abused`);
  if (p.isIp) return done(verdictForScore(score), score, signals, brand, null);

  // 7. Ask RDAP.
  const info = await lookup(registry, p.registrable);
  if (info.status === 'missing') {
    if (signals.some((s) => IMPERSONATION.has(s.id))) {
      signals.push({ id: 'UNREGISTERED', detail: 'nobody owns this domain; anyone can register it' });
      return done('PHANTOM', 9, signals, brand, info);
    }
    signals.push({ id: 'UNREGISTERED', detail: 'not registered; the link is dead' });
    return done('UNKNOWN', score, signals, brand, info);
  }
  if (info.status === 'error') {
    signals.push({ id: 'UNREACHABLE', detail: info.error ?? 'registry error' });
    // Fail open and say so: nothing was learned about a link that scored 0.
    return done(score > 0 ? verdictForScore(score) : 'UNKNOWN', score, signals, brand, info);
  }
  const created = info.created ? Date.parse(info.created) : NaN;
  if (!Number.isNaN(created)) {
    const days = Math.max(0, Math.floor((t - created) / DAY_MS));
    if (t - created <= NEWBORN_DAYS * DAY_MS) add('NEWBORN', `registered ${days} day${days === 1 ? '' : 's'} ago`);
    else if (t - created <= YOUNG_DAYS * DAY_MS) add('YOUNG', `registered ${days} days ago`);
  }
  return done(verdictForScore(score), score, signals, brand, info);
}

/**
 * Two links are judged once when they have the same registrable domain and the same text claim.
 * User content on a shared host is judged per page, because the subdomain and path carry the brand name.
 * @param {LinkRef} ref
 * @returns {string}
 */
function dedupeKey(ref) {
  const p = parseHost(ref?.raw);
  if (!p) return `raw:${ref?.raw}`;
  const shared = matchHost(SHARED_HOSTS, p.host) ? `${p.host}${pathOf(ref.raw)}` : p.registrable;
  return `${shared}|${claimedHost(ref.text, p)?.registrable ?? ''}`;
}

/**
 * Judge many links, up to 6 at a time. Duplicates (same registrable domain and same text claim) are judged once;
 * results keep the order of first occurrence.
 * @param {LinkRef[]} refs
 * @param {LinkDeps} [deps]
 * @returns {Promise<LinkVerdict[]>}
 */
export async function judgeLinks(refs, deps = {}) {
  const seen = new Set();
  /** @type {LinkRef[]} */
  const unique = [];
  for (const r of refs ?? []) {
    if (!r || typeof r !== 'object') continue;
    const key = dedupeKey(r);
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(r);
    }
  }
  const shared = { ...deps, registry: deps.registry ?? createRegistry() };
  /** @type {LinkVerdict[]} */
  const out = new Array(unique.length);
  let next = 0;
  const worker = async () => {
    while (next < unique.length) {
      const i = next++;
      try {
        out[i] = await judgeLink(unique[i], shared);
      } catch (e) {
        // The guard must not crash its host: report the link as unverified.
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

/**
 * Find and judge links. `input` is text (an SMS, an email, an AI answer: links are extracted with `extractUrls`)
 * or an array of anchors `{ href, text }`. Anchors whose href is not an http(s) link (mailto:, javascript:, #top) are skipped.
 * @param {string | Array<{ href: string, text?: string }>} input
 * @param {LinkDeps} [deps]
 * @returns {Promise<LinkVerdict[]>}
 */
export function inspectLinks(input, deps = {}) {
  /** @type {LinkRef[]} */
  const refs = [];
  if (typeof input === 'string') {
    for (const { url } of extractUrls(input)) {
      const p = parseHost(url);
      if (p) refs.push({ ecosystem: 'web', name: p.registrable, raw: url, source: 'text', origin: url, host: p.host });
    }
  } else if (Array.isArray(input)) {
    for (const a of input) {
      const href = typeof a?.href === 'string' ? a.href : '';
      const p = parseHost(href);
      if (!p) continue;
      /** @type {LinkRef} */
      const ref = { ecosystem: 'web', name: p.registrable, raw: href, source: 'link', origin: href, host: p.host };
      if (typeof a.text === 'string' && a.text.trim()) ref.text = a.text.trim();
      refs.push(ref);
    }
  }
  return judgeLinks(refs, deps);
}
