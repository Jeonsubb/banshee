// Accuracy check for the link judge (core/links.js) on public data.
//
//   node eval/links-eval.mjs
//
// Positives: the OpenPhish community feed (live phishing URLs).
// Negatives: a seeded random sample of Tranco ranks 50,001-100,000, i.e. real, mostly harmless sites that are
//            NOT in Banshee's top-50k allow list, so every one of them goes through the full scorer and RDAP.
// Only URL strings are judged. No phishing page is ever fetched; the only network calls are RDAP lookups.
// Raw inputs live in eval/raw/ (git-ignored). eval/results.json keeps aggregates only.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRegistry, judgeLinks, parseHost, getTopDomains, SHARED_HOSTS } from '../core/index.js';

const here = dirname(fileURLToPath(import.meta.url));
const RAW = join(here, 'raw');
const N_LEGIT = Number(process.env.N_LEGIT || 400);
const SEED = 20261204;

// --- inputs -------------------------------------------------------------------------------------------------
const phishUrls = readFileSync(join(RAW, 'openphish.txt'), 'utf8').split('\n').map((s) => s.trim()).filter((s) => /^https?:\/\//.test(s));
const tranco = readFileSync(join(RAW, 'top-1m.csv'), 'utf8').split('\n');
const band = tranco.slice(50000, 100000).map((l) => l.split(',')[1]?.trim()).filter(Boolean);
function mulberry32(a) { return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const rnd = mulberry32(SEED);
const top = getTopDomains().set;
const legitDomains = [];
const pool = band.slice();
while (legitDomains.length < N_LEGIT && pool.length) {
  const d = pool.splice(Math.floor(rnd() * pool.length), 1)[0];
  const p = parseHost(d);
  if (p && !top.has(p.registrable)) legitDomains.push(d);
}

// --- registry with a file cache so reruns do not hammer rdap.org --------------------------------------------
const cacheFile = join(RAW, 'rdap-cache.json');
const cache = existsSync(cacheFile) ? JSON.parse(readFileSync(cacheFile, 'utf8')) : {};
const base = createRegistry({ timeoutMs: 8000 });
// rdap.org rate-limits bursts, so lookups go one at a time with a small gap and retry with backoff.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let chain = Promise.resolve();
const throttled = (fn) => { const p = chain.then(fn); chain = p.catch(() => {}).then(() => sleep(250)); return p; };
let errors = 0;
const registry = {
  lookup: (eco, name) => base.lookup(eco, name),
  async lookupDomain(d) {
    if (cache[d]) return cache[d];
    let info;
    for (let attempt = 0; attempt < 4; attempt++) {
      info = await throttled(() => base.lookupDomain(d));
      if (info.status !== 'error') break;
      await sleep(1500 * (attempt + 1));
    }
    if (info.status !== 'error') cache[d] = info; else errors++;
    return info;
  },
};

const ref = (url) => { const p = parseHost(url); return p ? { ecosystem: 'web', name: p.registrable, raw: url, source: 'text', origin: url, host: p.host } : null; };

function summarize(verdicts) {
  const counts = { ALIVE: 0, RESTLESS: 0, POSSESSED: 0, PHANTOM: 0, UNKNOWN: 0 };
  const signals = {};
  for (const v of verdicts) {
    counts[v.verdict]++;
    for (const s of v.signals) signals[s.id] = (signals[s.id] || 0) + 1;
  }
  const n = verdicts.length;
  const pct = (x) => Math.round((1000 * x) / Math.max(1, n)) / 10;
  return { n, counts, blockedPct: pct(counts.POSSESSED + counts.PHANTOM), flaggedPct: pct(counts.RESTLESS + counts.POSSESSED + counts.PHANTOM), unknownPct: pct(counts.UNKNOWN), signals };
}

const onPlatform = (v) => {
  const host = v.ref.host || '';
  const shared = [...SHARED_HOSTS].some((h) => host === h || host.endsWith('.' + h));
  return shared || top.has(v.ref.name);
};

// --- run ------------------------------------------------------------------------------------------------------
const t0 = Date.now();
const phishRefs = phishUrls.map(ref).filter(Boolean);
const phish = await judgeLinks(phishRefs, { registry });
// judgeLinks dedupes; keep one verdict per registrable domain for the domain-level view as well.
const legit = await judgeLinks(legitDomains.map((d) => ref('https://' + d + '/')).filter(Boolean), { registry });
writeFileSync(cacheFile, JSON.stringify(cache));

const platform = phish.filter(onPlatform);
const own = phish.filter((v) => !onPlatform(v));
const falseBlocks = legit.filter((v) => v.verdict === 'POSSESSED' || v.verdict === 'PHANTOM');

const results = {
  generatedAt: new Date().toISOString(),
  seconds: Math.round((Date.now() - t0) / 1000),
  rdapErrorsAfterRetries: errors,
  sources: {
    phishing: 'OpenPhish community feed (openphish.com/feed.txt), fetched ' + new Date().toISOString().slice(0, 10),
    legit: `Tranco list ranks 50,001-100,000, seeded random sample (seed ${SEED}), excluding Banshee's top-50k allow list`,
  },
  phishing: {
    urls: phishUrls.length,
    all: summarize(phish),
    onPopularOrSharedPlatform: summarize(platform),
    ownDomain: summarize(own),
  },
  legit: {
    ...summarize(legit),
    falseBlocks: falseBlocks.map((v) => ({ domain: v.ref.host, verdict: v.verdict, signals: v.signals.map((s) => s.id) })),
  },
};
writeFileSync(join(here, 'results.json'), JSON.stringify(results, null, 2) + '\n');
console.log(JSON.stringify({ phishing: { all: results.phishing.all, platform: results.phishing.onPopularOrSharedPlatform.n, own: results.phishing.ownDomain }, legit: { ...results.legit, falseBlocks: results.legit.falseBlocks.length } }, null, 1));
