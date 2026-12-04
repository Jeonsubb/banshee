// Judge links the way judge.js judges packages: with registry data (RDAP) and public lists, never with a model.
// Isomorphic: no node: imports. Side effects (registry, now) are injected.
import { damerauLevenshtein, squash } from './names.js';
import { extractUrls, parseHost } from './domains.js';
import { BRANDS, findBrandByDomain, brandKeywordsIn } from './brands.js';
import { getTopDomains } from './popular/domains.js';
import { createRegistry } from './registry.js';
import { normalizeRemote, isLocalHost } from './command-urls.js';
import { isBlocklistFresh, normalizeUrl, reportedDetail } from './blocklist.js';

/** @typedef {import('./domains.js').ParsedHost} ParsedHost */
/** @typedef {import('./brands.js').Brand} Brand */
/** @typedef {import('./registry.js').RegistryInfo} RegistryInfo */
/** @typedef {import('./command-urls.js').CommandUrl} CommandUrl */
/** @typedef {import('./command-urls.js').UrlKind} UrlKind */
/**
 * `text` is the visible anchor text when known. `kind` is set for links found in a shell command (`source: 'command'`).
 * @typedef {{ ecosystem: 'web', name: string, raw: string, source: 'link'|'text'|'command', origin: string, host?: string, text?: string, kind?: UrlKind|'text' }} LinkRef
 */
/** @typedef {{ id: string, detail: string }} LinkSignal */
/**
 * Same shape as a package Verdict; `ref` is a LinkRef and the suggestion is an official domain.
 * @typedef {{ ref: LinkRef, verdict: 'ALIVE'|'UNKNOWN'|'RESTLESS'|'POSSESSED'|'PHANTOM', score: number, signals: LinkSignal[],
 *   suggestion: { name: string, reason: 'official' } | null, registry: RegistryInfo|null, checkedAt: string }} LinkVerdict
 */
/** @typedef {import('./blocklist.js').Blocklist} Blocklist */
/**
 * `blocklist` is optional: URLs reported as phishing. A list older than 72 hours is ignored.
 * @typedef {{ registry?: { lookupDomain(registrable: string): Promise<RegistryInfo> }, now?: number | (() => number), blocklist?: Blocklist|null }} LinkDeps
 */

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
  // A label with the brand's keyword as a whole word (`homebrew-sh`) is a brand name in a longer name, not a typo of it:
  // BRAND_IN_NAME describes it better, so a nearby edit distance does not count for that brand.
  const words = new Set(label.toLowerCase().split(/[^a-z]+/).filter(Boolean));
  const named = new Set(brandKeywordsIn(label, registrable).filter((b) => b.keywords.some((k) => words.has(k))));
  /** @type {Brand|null} */
  let best = null;
  let bestDistance = Infinity;
  for (const { brand, target } of brandTargets()) {
    if (brand.domains.includes(registrable)) continue;
    let d = Infinity;
    if (mine === target) {
      if (target.length >= SAME_LABEL_MIN_LEN) d = 0;
    } else if (!named.has(brand) && target.length >= LOOKALIKE_MIN_LEN && mine.length >= LOOKALIKE_MIN_LEN) {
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
export async function judgeLink(ref, { registry = createRegistry(), now = Date.now(), blocklist = null } = {}) {
  const t = typeof now === 'function' ? now() : now;
  const list = isBlocklistFresh(blocklist, t) ? blocklist : null;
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
  /** A link on a reported-phishing list is POSSESSED whatever else is known. */
  const reported = () => done('POSSESSED', 10, [{ id: 'REPORTED', detail: reportedDetail(/** @type {Blocklist} */ (list)) }], brand, null);

  // 1b. The exact URL is on the list: before the official-domain step, so a reported page on a big site still counts.
  if (list?.hasUrl(ref.raw)) return reported();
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

  // 5c. Listed host or path: only for registrables that are not official, not top domains and not shared hosts.
  if (list?.matchesHost(ref.raw)) return reported();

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
 * A URL the blocklist lists, or whose host or path it lists, is judged on its own: `|url:<normalized raw>` is appended,
 * so two links to one top domain, one of them listed, never share a verdict.
 * @param {LinkRef} ref
 * @param {Blocklist|null} [list] a fresh blocklist
 * @returns {string}
 */
function dedupeKey(ref, list = null) {
  const p = parseHost(ref?.raw);
  if (!p) return `raw:${ref?.raw}`;
  const shared = matchHost(SHARED_HOSTS, p.host) ? `${p.host}${pathOf(ref.raw)}` : p.registrable;
  const listed = list && (list.hasUrl(ref.raw) || list.matchesHost(ref.raw)) ? `|url:${normalizeUrl(ref.raw)}` : '';
  return `${shared}|${claimedHost(ref.text, p)?.registrable ?? ''}${listed}`;
}

/**
 * Judge many links, up to 6 at a time. Duplicates (same registrable domain and same text claim) are judged once;
 * results keep the order of first occurrence.
 * @param {LinkRef[]} refs
 * @param {LinkDeps} [deps]
 * @returns {Promise<LinkVerdict[]>}
 */
export async function judgeLinks(refs, deps = {}) {
  const t = typeof deps.now === 'function' ? deps.now() : (deps.now ?? Date.now());
  const list = isBlocklistFresh(deps.blocklist, t) ? /** @type {Blocklist} */ (deps.blocklist) : null;
  const seen = new Set();
  /** @type {LinkRef[]} */
  const unique = [];
  for (const r of refs ?? []) {
    if (!r || typeof r !== 'object') continue;
    const key = dedupeKey(r, list);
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

// ---------------------------------------------------------------------------
// Links found in shell commands (design: .kiro/specs/banshee-agent-links, v2 items 5 and 6)

/**
 * One registrable domain (or one page on a shared host) that a command uses, with every URL that points at it.
 * `name` is what messages show: the registrable domain, the full host on a shared host, or the URL when it has no host.
 * `networked` is true when a URL has kind `exec`, `git` or `install`: only those are worth an RDAP lookup.
 * @typedef {{ registrable: string, name: string, host: string, urls: CommandUrl[], kinds: UrlKind[], networked: boolean, ref: LinkRef }} LinkTarget
 */
/** A `LinkTarget` after judging. @typedef {LinkTarget & { verdict: LinkVerdict }} LinkGroup */

/** From strongest to weakest. */
const KIND_ORDER = ['exec', 'install', 'git', 'fetch', 'other', 'text'];
/** Kinds whose content or code ends up on the machine. */
const BLOCKING_KINDS = new Set(['exec', 'git', 'install']);
/** On an `exec` link, RESTLESS with one of these signals is still a block: the link dresses up as something else or hides itself. */
const EXEC_RESTLESS_SIGNALS = new Set(['TEXT_MISMATCH', 'PUNYCODE', 'LOOKALIKE', 'BRAND_IN_NAME', 'SHARED_HOST_BRAND', 'IP_HOST', 'SHORTENER']);
/** URLs longer than this are judged by their host alone. */
const MAX_RAW = 2000;

/**
 * The strongest of some kinds (`exec` over `install` over `git` over `fetch` over `other`).
 * @param {Iterable<string>} kinds
 * @returns {UrlKind|'text'|''}
 */
export function strongestKind(kinds) {
  let best = -1;
  for (const k of kinds) {
    const i = KIND_ORDER.indexOf(k);
    if (i >= 0 && (best < 0 || i < best)) best = i;
  }
  return best < 0 ? '' : /** @type {any} */ (KIND_ORDER[best]);
}

/**
 * The `LinkRef` the judge needs for a URL found in a command. Git remotes (`git@host:o/r`, `ssh://`, `git+https://`) are
 * judged as `https://<host>/`; the URL as written stays in `origin`.
 * @param {CommandUrl} cu
 * @returns {LinkRef}
 */
export function commandLinkRef(cu) {
  const p = cu.unparsable ? null : parseHost(cu.host);
  const remote = normalizeRemote(cu.url);
  let raw = remote ?? cu.url;
  if (p && raw.length > MAX_RAW) raw = `https://${p.host}/`;
  return { ecosystem: 'web', name: p?.registrable ?? cu.url, raw, source: 'command', origin: cu.url, host: p?.host ?? '', kind: cu.kind };
}

/**
 * Group the URLs of a command the way the judge dedupes links: one group per registrable domain, except that user content on a
 * shared host (`*.vercel.app`) is one group per page, because the subdomain and path carry the brand name.
 * A group is judged once, but blocks when any of its URLs has a blocking kind.
 * @param {CommandUrl[]} urls
 * @returns {LinkTarget[]}
 */
export function groupCommandUrls(urls) {
  /** @type {Map<string, { urls: CommandUrl[], refs: LinkRef[] }>} */
  const byKey = new Map();
  for (const cu of urls ?? []) {
    if (!cu || typeof cu.url !== 'string') continue;
    const ref = commandLinkRef(cu);
    const key = dedupeKey(ref);
    const entry = byKey.get(key) ?? { urls: [], refs: [] };
    entry.urls.push(cu);
    entry.refs.push(ref);
    byKey.set(key, entry);
  }
  /** @type {LinkTarget[]} */
  const out = [];
  for (const { urls: list, refs } of byKey.values()) {
    const kinds = [.../** @type {Set<UrlKind>} */ (new Set(list.map((u) => u.kind)))].sort((a, b) => KIND_ORDER.indexOf(a) - KIND_ORDER.indexOf(b));
    const ref = refs[list.findIndex((u) => u.kind === kinds[0])];
    const p = parseHost(ref.raw);
    const shared = p ? Boolean(matchHost(SHARED_HOSTS, p.host)) : false;
    out.push({
      registrable: p?.registrable ?? '',
      name: p ? (shared ? p.host : p.registrable) : list[0].url.slice(0, 80),
      host: p?.host ?? '',
      urls: list,
      kinds,
      networked: kinds.some((k) => BLOCKING_KINDS.has(k)),
      ref: { ...ref, kind: kinds[0] },
    });
  }
  return out;
}

/** A registry that never answers: the same scorer then keeps only the static signals. */
const OFFLINE_REGISTRY = {
  lookupDomain: /** @returns {Promise<RegistryInfo>} */ async () => ({
    status: 'error', exists: null, created: null, versions: null, latest: null, deprecated: false, description: null, weeklyDownloads: null, error: 'not checked',
  }),
};

/**
 * Judge a link without any network call: the official-domain, shortener, top-domain, shared-host and look-alike checks of `judgeLink`,
 * with no RDAP lookup, so no NEWBORN, YOUNG or UNREGISTERED. For links that are only fetched or mentioned.
 * A link with no static signal at all comes back ALIVE with the signal `NOT_CHECKED`, so it does not raise a warning.
 * @param {LinkRef} ref
 * @param {{ now?: number | (() => number) }} [deps]
 * @returns {Promise<LinkVerdict>}
 */
export async function judgeLinkStatic(ref, { now = Date.now() } = {}) {
  const v = await judgeLink(ref, { registry: OFFLINE_REGISTRY, now });
  if (v.verdict === 'UNKNOWN' && v.score === 0 && v.signals.length === 1 && v.signals[0].id === 'UNREACHABLE') {
    return { ...v, verdict: 'ALIVE', signals: [{ id: 'NOT_CHECKED', detail: 'no domain lookup for a link that is only fetched' }], registry: null };
  }
  return v;
}

/**
 * The signals of a link verdict that are worth showing. A static judgement carries `UNREACHABLE: not checked` from its offline
 * registry; that is not a finding, so it is left out.
 * @param {LinkVerdict} v
 * @returns {LinkSignal[]}
 */
export function reportedSignals(v) {
  return (v?.signals ?? []).filter((s) => !(s.id === 'UNREACHABLE' && s.detail === 'not checked'));
}

/**
 * Which judged groups stop the tool call, and which only warn. A group blocks when
 * - one of its URLs has kind `exec`, `git` or `install` and the verdict is PHANTOM or POSSESSED, or
 * - one URL is `exec` and the verdict is RESTLESS with `TEXT_MISMATCH`, `PUNYCODE`, `LOOKALIKE`, `BRAND_IN_NAME`, `SHARED_HOST_BRAND`,
 *   `IP_HOST` or `SHORTENER`, or
 * - one URL is `exec`, the verdict is UNKNOWN (or the URL is unparsable) and `cfg.failClosed` is set.
 * Kinds `fetch`, `other` and `text` never block. Every other group that is not ALIVE warns.
 * @param {Array<{ urls: CommandUrl[], verdict: LinkVerdict }>} groups
 * @param {{ failClosed?: boolean }} [cfg]
 * @returns {{ block: any[], warn: any[] }} the same group objects, in order
 */
export function classifyLinkBlocking(groups, cfg = {}) {
  const block = [];
  const warn = [];
  for (const g of Array.isArray(groups) ? groups : []) {
    const v = g?.verdict;
    if (!v) continue;
    const urls = Array.isArray(g.urls) ? g.urls : [];
    const kinds = new Set(urls.map((u) => u.kind));
    const exec = kinds.has('exec');
    const strong = [...kinds].some((k) => BLOCKING_KINDS.has(k));
    const unparsable = urls.some((u) => u.unparsable);
    const blocked =
      (strong && (v.verdict === 'PHANTOM' || v.verdict === 'POSSESSED')) ||
      (exec && v.verdict === 'RESTLESS' && (v.signals ?? []).some((s) => EXEC_RESTLESS_SIGNALS.has(s.id))) ||
      (exec && Boolean(cfg?.failClosed) && (v.verdict === 'UNKNOWN' || unparsable));
    if (blocked) block.push(g);
    else if (v.verdict !== 'ALIVE') warn.push(g);
  }
  return { block, warn };
}

// ---------------------------------------------------------------------------
// Judging the groups of a command (design v2 item 5)

/** Most registrable domains that get an RDAP lookup for one command. */
export const MAX_NETWORKED = 8;
/** One deadline for all lookups of one command. */
export const LINK_DEADLINE_MS = 3000;

/**
 * An UNKNOWN verdict for a link that could not be checked.
 * @param {LinkRef} ref
 * @param {string} detail
 * @param {number|(() => number)} now
 * @returns {LinkVerdict}
 */
function unchecked(ref, detail, now) {
  const t = typeof now === 'function' ? now() : now;
  return { ref, verdict: 'UNKNOWN', score: 0, signals: [{ id: 'UNREACHABLE', detail }], suggestion: null, registry: null, checkedAt: new Date(t).toISOString() };
}

/**
 * Judge the groups of a command. Groups with an `exec`, `git` or `install` URL are judged like links on a page (RDAP included);
 * the others are judged statically, with no network call. Over the whole call:
 * - at most `maxNetworked` RDAP lookups are made; a registrable domain past the limit is UNKNOWN (`UNREACHABLE: skipped, too many links`),
 *   and official and top domains never use a lookup;
 * - one deadline of `deadlineMs` applies; a group still waiting at that point is UNKNOWN (`UNREACHABLE: no answer within …`).
 * The groups run concurrently. Never throws.
 * @param {LinkTarget[]} targets from `groupCommandUrls`
 * @param {LinkDeps & { maxNetworked?: number, deadlineMs?: number }} [deps]
 * @returns {Promise<LinkGroup[]>} the targets with their verdicts, in order
 */
export async function judgeCommandGroups(targets, { registry, now = Date.now(), maxNetworked = MAX_NETWORKED, deadlineMs = LINK_DEADLINE_MS } = {}) {
  const list = Array.isArray(targets) ? targets : [];
  let lookups = 0;
  const limited = {
    /** @param {string} registrable */
    async lookupDomain(registrable) {
      if (++lookups > maxNetworked) {
        return { status: /** @type {const} */ ('error'), exists: null, created: null, versions: null, latest: null, deprecated: false, description: null, weeklyDownloads: null, error: 'skipped, too many links' };
      }
      if (typeof registry?.lookupDomain !== 'function') throw new Error('registry cannot look up domains');
      return registry.lookupDomain(registrable);
    },
  };
  /** @type {ReturnType<typeof setTimeout>|undefined} */
  let timer;
  const late = new Promise((resolve) => {
    timer = setTimeout(resolve, deadlineMs);
  });
  try {
    return await Promise.all(
      list.map(async (t) => {
        /** @type {LinkVerdict} */
        let verdict;
        try {
          if (!t.networked) verdict = await judgeLinkStatic(t.ref, { now });
          else {
            verdict = await Promise.race([
              judgeLink(t.ref, { registry: limited, now }),
              late.then(() => unchecked(t.ref, `no answer within ${deadlineMs} ms`, now)),
            ]);
          }
        } catch (e) {
          verdict = unchecked(t.ref, `internal error: ${String((e && /** @type {any} */ (e).message) || e)}`, now);
        }
        return { ...t, verdict };
      }),
    );
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// Links in prose (`banshee text`, MCP `inspect_links`; design v2 item 11)

/** Most distinct registrable domains checked in one `inspectTextLinks` call. */
export const MAX_TEXT_LINKS = 20;

/**
 * Find and judge the links of a text and of a list of URLs, with kind `text`: they are judged like links on a page (RDAP included),
 * but a `text` link never blocks. Local and private hosts are skipped. Links are grouped by registrable domain, and only the first
 * `max` groups are judged; `skipped` counts the rest. `invalid` lists the `urls` entries that are not web links.
 * @param {{ text?: string, urls?: string[] }} input
 * @param {LinkDeps} [deps]
 * @param {number} [max]
 * @returns {Promise<{ groups: LinkGroup[], skipped: number, invalid: string[] }>}
 */
export async function inspectTextLinks(input, deps = {}, max = MAX_TEXT_LINKS) {
  /** @type {CommandUrl[]} */
  const found = [];
  /** @type {string[]} */
  const invalid = [];
  /** @param {string} url */
  const add = (url) => {
    const p = parseHost(url);
    if (!p) {
      // `localhost` and private addresses are not web links to judge; they are skipped without a word.
      try {
        return isLocalHost(new URL(url).hostname);
      } catch {
        return false;
      }
    }
    if (!isLocalHost(p.host)) found.push({ url, host: p.host, kind: /** @type {any} */ ('text') });
    return true;
  };
  if (typeof input?.text === 'string') for (const { url } of extractUrls(input.text)) add(url);
  for (const u of Array.isArray(input?.urls) ? input.urls : []) {
    const t = typeof u === 'string' ? u.trim() : '';
    if (!t || !add(/^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `https://${t}`)) invalid.push(String(u));
  }
  const all = groupCommandUrls(found);
  const targets = all.slice(0, Math.max(0, max)).map((g) => ({ ...g, ref: { ...g.ref, source: /** @type {const} */ ('text'), kind: /** @type {const} */ ('text') } }));
  const verdicts = await judgeLinks(targets.map((g) => g.ref), deps);
  return { groups: targets.map((g, i) => ({ ...g, verdict: verdicts[i] })), skipped: all.length - targets.length, invalid };
}
