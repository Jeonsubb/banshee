import { test } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { BRANDS, findBrandByDomain, brandKeywordsIn } from '../core/brands.js';
import { parseHost } from '../core/domains.js';
import { judgeLink } from '../core/links.js';
import { createFixtureRegistry } from '../core/registry.js';
import { getTopDomains, TOP_DOMAINS } from '../core/popular/domains.js';

const GENERIC = ['bank', 'post', 'mail', 'secure', 'login', 'pay', 'card', 'gov', 'shop', 'delivery'];

test('BRANDS: shape, uniqueness, and every official domain parses as its own registrable', () => {
  assert.ok(BRANDS.length >= 40 && BRANDS.length <= 65, `about 60 brands, got ${BRANDS.length}`);
  const ids = new Set();
  const domains = new Set();
  for (const b of BRANDS) {
    assert.ok(b.id && b.name && Array.isArray(b.domains) && b.domains.length > 0 && Array.isArray(b.keywords), b.id);
    assert.ok(!ids.has(b.id), `duplicate id ${b.id}`);
    ids.add(b.id);
    for (const d of b.domains) {
      assert.ok(!domains.has(d), `domain listed twice: ${d}`);
      domains.add(d);
      assert.equal(parseHost(d)?.registrable, d, d);
    }
    for (const k of b.keywords) {
      assert.ok(/^[a-z0-9]+$/.test(k), `keyword ${k}`);
      assert.ok(!GENERIC.includes(k), `generic keyword ${k}`);
    }
  }
});

test('BRANDS: the design.md families are present', () => {
  for (const d of ['kbstar.com', 'kbcard.com', 'shinhan.com', 'wooribank.com', 'hanacard.co.kr', 'nonghyup.com', 'ibk.co.kr', 'kakaobank.com', 'toss.im',
    'kbanknow.com', 'naver.com', 'kakao.com', 'daum.net', 'coupang.com', 'baemin.com', 'cjlogistics.com', 'epost.go.kr', 'hanjin.com', 'lotteglogis.com',
    'gov.kr', 'hometax.go.kr', 'nhis.or.kr', 'police.go.kr', 'spo.go.kr', 'fss.or.kr', 'kisa.or.kr', 'wetax.go.kr', 'tworld.co.kr', 'kt.com', 'uplus.co.kr',
    'google.com', 'apple.com', 'icloud.com', 'microsoft.com', 'live.com', 'office.com', 'amazon.com', 'paypal.com', 'netflix.com', 'github.com',
    'facebook.com', 'instagram.com', 'dhl.com', 'fedex.com', 'ups.com', 'usps.com']) {
    assert.ok(findBrandByDomain(d), d);
  }
});

test('findBrandByDomain: exact registrable only', () => {
  assert.equal(findBrandByDomain('kbstar.com')?.name, 'KB국민은행');
  assert.equal(findBrandByDomain('kbcard.com')?.id, 'kb');
  assert.equal(findBrandByDomain('KBSTAR.com')?.id, 'kb');
  assert.equal(findBrandByDomain('epost.go.kr')?.id, 'epost');
  assert.equal(findBrandByDomain('kbstar.top'), null);
  assert.equal(findBrandByDomain('login.kbstar.com'), null, 'a subdomain is not a registrable domain');
  assert.equal(findBrandByDomain(''), null);
  assert.equal(findBrandByDomain(/** @type {any} */ (null)), null);
  assert.equal(findBrandByDomain('constructor'), null);
});

test('brandKeywordsIn: whole tokens, affixes, digits and hyphens', () => {
  const ids = (label, reg) => brandKeywordsIn(label, reg).map((b) => b.id);
  assert.deepEqual(ids('kbstar-secure-login'), ['kb']);
  assert.deepEqual(ids('cjlogistics-delivery'), ['cjlogistics']);
  assert.deepEqual(ids('naverlogin'), ['naver'], 'long keyword as a prefix');
  assert.deepEqual(ids('secure-paypal'), ['paypal']);
  assert.deepEqual(ids('kbstar2024'), ['kb'], 'digits split tokens');
  assert.deepEqual(ids('toss-event'), ['toss']);
  assert.deepEqual(ids('cointoss'), [], 'short keyword must be a whole token');
  assert.deepEqual(ids('ups-tracking'), ['ups']);
  assert.deepEqual(ids('groups'), []);
  assert.deepEqual(ids('bank-secure-login'), [], 'generic words are not keywords');
  assert.deepEqual(ids('example'), []);
  assert.deepEqual(ids(''), []);
});

test('brandKeywordsIn: the brand own domains are excluded, longest keyword first', () => {
  assert.deepEqual(brandKeywordsIn('kbstar', 'kbstar.com'), []);
  assert.deepEqual(brandKeywordsIn('kbstar', 'kbstar.top').map((b) => b.id), ['kb']);
  assert.deepEqual(brandKeywordsIn('kbcard', 'kbstar.com'), [], 'any of the brand domains excludes the brand');
  assert.deepEqual(brandKeywordsIn('kakaobank-login').map((b) => b.id), ['kakaobank', 'kakao']);
});

test('PBT: brandKeywordsIn never throws and only returns brands with a keyword in the label', () => {
  fc.assert(fc.property(fc.fullUnicodeString({ maxLength: 60 }), (s) => {
    const hits = brandKeywordsIn(s, 'example.top');
    for (const b of hits) assert.ok(b.keywords.some((k) => s.toLowerCase().includes(k)), `${s} -> ${b.id}`);
  }), { numRuns: 500 });
});

test('TOP_DOMAINS: Tranco snapshot in rank order, valid and unique', () => {
  const top = getTopDomains();
  assert.equal(top.list, TOP_DOMAINS);
  assert.ok(TOP_DOMAINS.length >= 49_900 && TOP_DOMAINS.length <= 50_000, String(TOP_DOMAINS.length));
  assert.equal(top.set.size, TOP_DOMAINS.length, 'no duplicates');
  assert.equal(getTopDomains(), top, 'cached');
  assert.equal(TOP_DOMAINS[0], 'google.com');
  assert.equal(top.rank.get('google.com'), 0);
  assert.ok(top.set.has('naver.com') && top.set.has('github.io'));
  assert.ok(!top.set.has('kbstar-secure-login.top'));
  for (const d of TOP_DOMAINS.slice(0, 3000)) assert.ok(parseHost(d), d);
  assert.ok(!TOP_DOMAINS.includes('_wildcard_.ph'));
});

// ---------------------------------------------------------------------------
// Developer brands (design v2 item 13)

const DEV_BRANDS = {
  gitlab: [['gitlab.com'], ['gitlab']],
  docker: [['docker.com', 'docker.io'], ['docker', 'dockerhub']],
  rust: [['rust-lang.org', 'rustup.rs', 'crates.io'], ['rustup']],
  nodejs: [['nodejs.org'], ['nodejs']],
  nodesource: [['nodesource.com'], ['nodesource']],
  npm: [['npmjs.com', 'npmjs.org'], ['npmjs']],
  python: [['python.org', 'pypi.org'], []],
  homebrew: [['brew.sh'], ['homebrew']],
  huggingface: [['huggingface.co'], ['huggingface']],
  ollama: [['ollama.com'], ['ollama']],
  anaconda: [['anaconda.com', 'anaconda.org'], ['anaconda']],
  anthropic: [['anthropic.com', 'claude.ai', 'claude.com'], ['anthropic']],
  openai: [['openai.com', 'chatgpt.com'], ['openai', 'chatgpt']],
  nvidia: [['nvidia.com'], ['nvidia']],
};

const NOW = Date.parse('2026-12-04T00:00:00Z');
const webLink = (raw) => ({ ecosystem: 'web', name: parseHost(raw)?.registrable ?? raw, raw, source: 'command', origin: raw });
/** A registry that records lookups and answers "not registered". */
const recording = () => {
  const inner = createFixtureRegistry({});
  const calls = [];
  return { calls, lookupDomain: (d) => (calls.push(d), inner.lookupDomain(d)) };
};

test('developer brands: the domains and keywords of design v2 item 13', () => {
  for (const [id, [domains, keywords]] of Object.entries(DEV_BRANDS)) {
    const b = BRANDS.find((x) => x.id === id);
    assert.ok(b, id);
    assert.deepEqual(b.domains, domains, id);
    assert.deepEqual(b.keywords, keywords, id);
    for (const d of domains) assert.equal(findBrandByDomain(d), b, d);
  }
  assert.equal(findBrandByDomain('pypi.org')?.name, 'Python');
});

test('developer brands: every official domain, and its installer subdomains, is ALIVE without a network call', async () => {
  const urls = [];
  for (const [domains] of Object.values(DEV_BRANDS)) for (const d of domains) urls.push(`https://${d}/`, `https://get.${d}/install.sh`);
  urls.push('https://sh.rustup.rs', 'https://deb.nodesource.com/setup_20.x', 'https://repo.anaconda.com/miniconda/x.sh', 'https://registry.npmjs.org/left-pad');
  const registry = recording();
  for (const raw of urls) {
    const v = await judgeLink(webLink(raw), { registry, now: NOW });
    assert.equal(v.verdict, 'ALIVE', raw);
    assert.ok(v.signals.some((s) => s.id === 'OFFICIAL' || s.id === 'TOP_DOMAIN'), raw);
  }
  assert.deepEqual(registry.calls, []);
});

test('developer brands: look-alike installer domains carry BRAND_IN_NAME and are PHANTOM when unregistered', async () => {
  for (const [raw, brand] of [
    ['https://docker-install.top/get.sh', 'Docker'],
    ['https://rustup-init.click/sh', 'Rust'],
    ['https://homebrew-sh.xyz/install.sh', 'Homebrew'],
    ['https://nvidia-drivers.top/setup', 'NVIDIA'],
    ['https://ollama-download.top/i', 'Ollama'],
    ['https://openai-api-keys.xyz/', 'OpenAI'],
    ['https://anthropic-console.click/', 'Anthropic'],
    ['https://gitlab-runner-setup.top/', 'GitLab'],
  ]) {
    const v = await judgeLink(webLink(raw), { registry: recording(), now: NOW });
    assert.ok(v.signals.some((s) => s.id === 'BRAND_IN_NAME'), raw);
    assert.equal(v.verdict, 'PHANTOM', raw);
    assert.equal(v.suggestion?.reason, 'official');
    assert.equal(findBrandByDomain(v.suggestion.name)?.name, brand, raw);
  }
});

test('developer brands: a typo of a developer tool is a LOOKALIKE', async () => {
  for (const raw of ['https://dockr.top/', 'https://ollamma.top/', 'https://nodesourse.com/']) {
    const v = await judgeLink(webLink(raw), { registry: recording(), now: NOW });
    assert.ok(v.signals.some((s) => s.id === 'LOOKALIKE'), `${raw}: ${v.signals.map((s) => s.id)}`);
  }
});

test('developer brands: the python brand has no keyword, so pypy and pypi-like names are not claimed', () => {
  assert.deepEqual(brandKeywordsIn('pypy'), []);
  assert.deepEqual(brandKeywordsIn('pypi-mirror'), []);
  assert.deepEqual(brandKeywordsIn('python-docs'), []);
});

test('developer brands: top-50k domains near a keyword stay ALIVE, and no lookup is made for them', async () => {
  const top = getTopDomains();
  // Every top domain that carries a developer brand keyword in its name, plus llama.com when the list has it.
  const near = TOP_DOMAINS.filter((d) => {
    const p = parseHost(d);
    return p && !findBrandByDomain(d) && brandKeywordsIn(p.label, d).some((b) => b.id in DEV_BRANDS);
  });
  assert.ok(near.includes('nvidia.net') && near.includes('openai.org'), 'the list has near-brand domains to test with');
  const registry = recording();
  for (const d of [...near, ...(top.set.has('llama.com') ? ['llama.com'] : [])]) {
    const v = await judgeLink(webLink(`https://${d}/`), { registry, now: NOW });
    assert.equal(v.verdict, 'ALIVE', d);
    assert.ok(v.signals.some((s) => s.id === 'TOP_DOMAIN'), d);
  }
  assert.deepEqual(registry.calls, []);
});
