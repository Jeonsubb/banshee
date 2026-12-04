import { test } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import {
  judgeLink, judgeLinks, inspectLinks, verdictForScore, SHARED_HOSTS, SHORTENERS, RISKY_TLDS,
  formatLinkWarning, VERDICT_ORDER, createFixtureRegistry, getTopDomains, judge, parseHost,
  extractCommandUrls, groupCommandUrls, judgeCommandGroups, MAX_NETWORKED, inspectTextLinks, classifyLinkBlocking, judgeLinkStatic, reportedSignals,
} from '../core/index.js';

const NOW = Date.parse('2026-12-04T00:00:00Z');
const daysAgo = (n) => new Date(NOW - n * 86_400_000).toISOString();
const rank = (v) => VERDICT_ORDER.indexOf(v.verdict);
const ids = (v) => v.signals.map((s) => s.id);

const FIXTURE = {
  'web:kbstar.top': { status: 'found', created: daysAgo(3), expires: daysAgo(-362), domainStatus: ['active'] },
  'web:kbstar-secure-login.top': { status: 'missing' },
  'web:cjlogistics-delivery.xyz': { status: 'found', created: daysAgo(2) },
  'web:naver-login.click': { status: 'found', created: daysAgo(9) },
  'web:kbstar-secure.top': { status: 'found', created: daysAgo(2) },
  'web:old-company.com': { status: 'found', created: '2009-05-17T00:00:00Z' },
  'web:flaky-company.com': { status: 'error', error: 'HTTP 503' },
};

/** A fixture registry that records every lookup. */
function recording(map = FIXTURE) {
  const inner = createFixtureRegistry(map);
  const calls = [];
  return { calls, lookupDomain: (d) => (calls.push(d), inner.lookupDomain(d)), lookup: (e, n) => inner.lookup(e, n) };
}
const link = (raw, extra = {}) => ({ ecosystem: 'web', name: parseHost(raw)?.registrable ?? raw, raw, source: 'link', origin: raw, ...extra });
async function run(raw, extra = {}, map = FIXTURE) {
  const registry = recording(map);
  const v = await judgeLink(link(raw, extra), { registry, now: NOW });
  return { v, calls: registry.calls };
}

test('constants: shared hosts, shorteners and risky TLDs', () => {
  assert.equal(SHARED_HOSTS.size, 22);
  assert.equal(SHORTENERS.size, 19);
  assert.equal(RISKY_TLDS.size, 28);
  assert.ok(SHARED_HOSTS.has('github.io') && SHORTENERS.has('han.gl') && RISKY_TLDS.has('top'));
});

test('official domain -> ALIVE without a network call', async () => {
  for (const url of ['https://kbstar.com/', 'https://www.kbstar.com/login?x=1', 'https://m.hometax.go.kr/', 'https://epost.go.kr', 'kakao.com/x']) {
    const { v, calls } = await run(url);
    assert.equal(v.verdict, 'ALIVE', url);
    assert.equal(v.score, 0);
    assert.equal(v.signals[0].id, 'OFFICIAL');
    assert.equal(v.suggestion, null);
    assert.equal(v.registry, null);
    assert.deepEqual(calls, []);
  }
  assert.equal((await run('https://kbstar.com/')).v.signals[0].detail, 'KB국민은행');
});

test('verdict shape matches the package Verdict', async () => {
  const link1 = link('https://kbstar-secure.top/');
  const registry = createFixtureRegistry(FIXTURE);
  const v = await judgeLink(link1, { registry, now: () => NOW });
  assert.deepEqual(Object.keys(v).sort(), ['checkedAt', 'ref', 'registry', 'score', 'signals', 'suggestion', 'verdict']);
  assert.equal(v.ref, link1);
  assert.equal(v.checkedAt, new Date(NOW).toISOString());
  assert.ok(VERDICT_ORDER.includes(v.verdict));
  assert.equal(v.registry.status, 'found');
  const pkg = await judge({ ecosystem: 'npm', name: 'react', raw: 'react', source: 'command', origin: 'x' }, { registry: createFixtureRegistry({}), now: NOW });
  assert.deepEqual(Object.keys(pkg).sort(), Object.keys(v).sort());
});

test('brand name in an unregistered domain -> PHANTOM, with the official site', async () => {
  const { v, calls } = await run('https://kbstar-secure-login.top/verify');
  assert.equal(v.verdict, 'PHANTOM');
  assert.equal(v.score, 9);
  assert.deepEqual(ids(v), ['BRAND_IN_NAME', 'RISKY_TLD', 'UNREGISTERED']);
  assert.deepEqual(v.suggestion, { name: 'kbstar.com', reason: 'official' });
  assert.equal(v.registry.status, 'missing');
  assert.deepEqual(calls, ['kbstar-secure-login.top']);
});

test('same name under another TLD, registered 3 days ago -> POSSESSED', async () => {
  const { v } = await run('http://kbstar.top');
  assert.equal(v.verdict, 'POSSESSED');
  assert.deepEqual(ids(v), ['LOOKALIKE', 'RISKY_TLD', 'NEWBORN']);
  assert.equal(v.score, 5);
  assert.deepEqual(v.suggestion, { name: 'kbstar.com', reason: 'official' });
  assert.match(v.signals[2].detail, /3 days/);
});

test('courier name + risky TLD + newborn -> POSSESSED', async () => {
  const { v } = await run('https://cjlogistics-delivery.xyz/track');
  assert.equal(v.verdict, 'POSSESSED');
  assert.deepEqual(ids(v), ['BRAND_IN_NAME', 'RISKY_TLD', 'NEWBORN']);
  assert.equal(v.suggestion.name, 'cjlogistics.com');
});

test('lookalike by typo: distance 1 up to 6 letters, 2 above, not for short names', async () => {
  const map = { 'web:kbstor.com': { created: '2010-01-01T00:00:00Z' }, 'web:coupangg.net': { created: '2010-01-01T00:00:00Z' } };
  assert.ok(!getTopDomains().set.has('kbstor.com') && !getTopDomains().set.has('coupangg.net'));
  const a = (await run('https://kbstor.com', {}, map)).v;
  assert.deepEqual(ids(a), ['LOOKALIKE']);
  assert.equal(a.verdict, 'RESTLESS');
  assert.equal(a.suggestion.name, 'kbstar.com');
  assert.deepEqual(ids((await run('https://coupangg.net', {}, map)).v), ['LOOKALIKE']);
  const none = (await run('https://kbstxx.com', {}, { 'web:kbstxx.com': { created: '2010-01-01T00:00:00Z' } })).v; // distance 2, 6 letters
  assert.deepEqual(ids(none), []);
  const l7 = (await run('https://lotteglogs.com', {}, { 'web:lotteglogs.com': { created: '2010-01-01T00:00:00Z' } })).v; // 1 edit, longer label
  assert.deepEqual(ids(l7), ['LOOKALIKE']);
});

test('shortener -> RESTLESS, score 1, destination hidden, no network', async () => {
  for (const url of ['https://bit.ly/3abc', 'han.gl/aB3xZ', 'https://www.tinyurl.com/x', 'https://t.co/abc', 'http://abc.bit.ly/x']) {
    const { v, calls } = await run(url);
    assert.equal(v.verdict, 'RESTLESS', url);
    assert.equal(v.score, 1);
    assert.deepEqual(v.signals, [{ id: 'SHORTENER', detail: 'destination hidden' }]);
    assert.deepEqual(calls, []);
  }
});

test('anchor text shows another domain: TEXT_MISMATCH +3 -> POSSESSED', async () => {
  const { v } = await run('https://naver-login.click/auth', { source: 'link', text: 'www.naver.com' });
  assert.equal(v.verdict, 'POSSESSED');
  assert.ok(ids(v).includes('TEXT_MISMATCH'));
  assert.equal(ids(v)[0], 'TEXT_MISMATCH');
  assert.deepEqual(v.suggestion, { name: 'naver.com', reason: 'official' });
});

test('TEXT_MISMATCH also applies to top and official domains, without a network call', async () => {
  const top = await run('https://www.wikipedia.org/', { text: 'Log in at kbstar.com' });
  assert.equal(top.v.verdict, 'POSSESSED');
  assert.equal(top.v.score, 3);
  assert.deepEqual(ids(top.v), ['TEXT_MISMATCH', 'TOP_DOMAIN']);
  assert.deepEqual(top.v.suggestion, { name: 'kbstar.com', reason: 'official' });
  assert.deepEqual(top.calls, []);
  const off = await run('https://www.naver.com/', { text: 'kbstar.com' });
  assert.equal(off.v.verdict, 'POSSESSED');
  assert.deepEqual(ids(off.v), ['OFFICIAL', 'TEXT_MISMATCH']);
  assert.deepEqual(off.calls, []);
});

test('TEXT_MISMATCH is not raised for the same registrable domain or for text without a host', async () => {
  assert.equal((await run('https://www.naver.com/x', { text: 'www.naver.com' })).v.verdict, 'ALIVE');
  assert.equal((await run('https://m.naver.com/x', { text: 'https://naver.com/home' })).v.verdict, 'ALIVE');
  assert.equal((await run('https://www.naver.com/x', { text: '네이버 로그인' })).v.verdict, 'ALIVE');
  assert.equal((await run('https://www.naver.com/x', { text: undefined })).v.verdict, 'ALIVE');
  assert.equal((await run('https://www.naver.com/x', { text: /** @type {any} */ (42) })).v.verdict, 'ALIVE');
});

test('shared host with a brand name in the subdomain or path -> RESTLESS or worse', async () => {
  const sub = await run('https://paypal-login.github.io/');
  assert.ok(rank(sub.v) >= VERDICT_ORDER.indexOf('RESTLESS'));
  assert.deepEqual(ids(sub.v), ['SHARED_HOST', 'SHARED_HOST_BRAND']);
  assert.deepEqual(sub.v.suggestion, { name: 'paypal.com', reason: 'official' });
  assert.deepEqual(sub.calls, []);
  const path = await run('https://sites.google.com/view/kbstar-login');
  assert.equal(path.v.verdict, 'RESTLESS', 'sites.google.com is user content, not the official google.com');
  assert.equal(path.v.suggestion.name, 'kbstar.com');
  const clean = await run('https://octocat.github.io/blog');
  assert.equal(clean.v.verdict, 'ALIVE');
  assert.deepEqual(ids(clean.v), ['SHARED_HOST']);
  assert.equal((await run('https://my-app.vercel.app/')).v.verdict, 'ALIVE');
  assert.equal((await run('https://docs.google.com/forms/d/e/abc')).v.verdict, 'ALIVE');
  assert.equal((await run('https://x.netlify.app/', { text: 'kbstar.com' })).v.verdict, 'POSSESSED');
});

test('unrelated old domain -> ALIVE; top domain -> ALIVE without a network call', async () => {
  const old = await run('https://old-company.com/about');
  assert.equal(old.v.verdict, 'ALIVE');
  assert.equal(old.v.score, 0);
  assert.deepEqual(old.v.suggestion, null);
  assert.deepEqual(old.calls, ['old-company.com']);
  assert.equal(old.v.registry.status, 'found');
  for (const url of ['https://www.wikipedia.org/', 'https://news.ycombinator.com/item?id=1', 'https://www.google.co.id/search']) {
    const top = await run(url);
    assert.equal(top.v.verdict, 'ALIVE', url);
    assert.equal(top.v.signals[0].id, 'TOP_DOMAIN');
    assert.deepEqual(top.calls, []);
  }
});

test('registration age: NEWBORN within 30 days, YOUNG within 180, boundaries', async () => {
  const at = async (days) => (await run('https://some-shop.com/', {}, { 'web:some-shop.com': { created: daysAgo(days) } })).v;
  assert.deepEqual(ids(await at(0)), ['NEWBORN']);
  assert.equal((await at(0)).verdict, 'RESTLESS');
  assert.deepEqual(ids(await at(30)), ['NEWBORN']);
  assert.deepEqual(ids(await at(31)), ['YOUNG']);
  assert.deepEqual(ids(await at(180)), ['YOUNG']);
  assert.deepEqual(ids(await at(181)), []);
  assert.equal((await at(31)).score, 1);
  assert.equal((await at(31)).verdict, 'RESTLESS');
  assert.equal((await at(400)).verdict, 'ALIVE');
  const future = (await run('https://some-shop.com/', {}, { 'web:some-shop.com': { created: daysAgo(-5) } })).v;
  assert.deepEqual(ids(future), ['NEWBORN'], 'a registration date in the future counts as new');
  assert.match((await at(1)).signals[0].detail, /1 day ago/);
  const nodate = (await run('https://some-shop.com/', {}, { 'web:some-shop.com': { status: 'found' } })).v;
  assert.equal(nodate.verdict, 'ALIVE');
});

test('unregistered without impersonation is a dead link (UNKNOWN), not PHANTOM', async () => {
  const plain = (await run('https://nobody-lives-here.com/')).v;
  assert.equal(plain.verdict, 'UNKNOWN');
  assert.deepEqual(ids(plain), ['UNREGISTERED']);
  assert.match(plain.signals[0].detail, /dead/);
  const risky = (await run('https://nobody-lives-here.top/')).v;
  assert.equal(risky.verdict, 'UNKNOWN');
  assert.equal(risky.score, 1, 'a risky TLD alone is not impersonation');
});

test('unregistered punycode or text-mismatch domains are PHANTOM', async () => {
  assert.equal((await run('https://xn--kbstr-9ua.com/')).v.verdict, 'PHANTOM');
  const m = (await run('https://nobody-lives-here.com/', { text: 'naver.com' })).v;
  assert.equal(m.verdict, 'PHANTOM');
  assert.equal(m.suggestion.name, 'naver.com');
});

test('registered punycode and raw IP hosts', async () => {
  const pu = (await run('https://xn--kbstr-9ua.com/', {}, { 'web:xn--kbstr-9ua.com': { created: '2012-01-01T00:00:00Z' } })).v;
  assert.deepEqual(ids(pu), ['PUNYCODE']);
  assert.equal(pu.verdict, 'RESTLESS');
  const ip = await run('http://203.0.113.9/kbstar/login');
  assert.deepEqual(ids(ip.v), ['IP_HOST']);
  assert.equal(ip.v.verdict, 'RESTLESS');
  assert.deepEqual(ip.calls, [], 'an IP has no registrable domain to look up');
});

test('RDAP unreachable: fail open and say so (UNKNOWN), unless there is evidence already', async () => {
  const flaky = (await run('https://flaky-company.com/')).v;
  assert.equal(flaky.verdict, 'UNKNOWN');
  assert.deepEqual(ids(flaky), ['UNREACHABLE']);
  assert.equal(flaky.signals[0].detail, 'HTTP 503');
  const evidence = (await run('https://kbstar-login.top/', {}, { 'web:kbstar-login.top': { status: 'error', error: 'timeout after 2500ms' } })).v;
  assert.equal(evidence.verdict, 'POSSESSED', 'brand name + risky TLD = 3');
  assert.deepEqual(ids(evidence), ['BRAND_IN_NAME', 'RISKY_TLD', 'UNREACHABLE']);
  const throwing = await judgeLink(link('https://x-y-z.com/'), { registry: { lookupDomain: async () => { throw new Error('boom'); } }, now: NOW });
  assert.equal(throwing.verdict, 'UNKNOWN');
  assert.match(throwing.signals[0].detail, /boom/);
  const noDomainSupport = await judgeLink(link('https://x-y-z.com/'), { registry: /** @type {any} */ ({}), now: NOW });
  assert.equal(noDomainSupport.verdict, 'UNKNOWN');
});

test('unparsable links -> UNKNOWN UNPARSABLE', async () => {
  for (const raw of ['mailto:a@b.com', 'javascript:alert(1)', '', 'not a link', undefined, null, 5]) {
    const v = await judgeLink(/** @type {any} */ ({ ecosystem: 'web', name: 'x', raw, source: 'link', origin: '' }), { registry: createFixtureRegistry({}), now: NOW });
    assert.equal(v.verdict, 'UNKNOWN');
    assert.deepEqual(ids(v), ['UNPARSABLE']);
  }
  assert.equal((await judgeLink(/** @type {any} */ (null), { registry: createFixtureRegistry({}), now: NOW })).verdict, 'UNKNOWN');
});

test('verdictForScore: 3+ POSSESSED, 1-2 RESTLESS, 0 ALIVE', () => {
  assert.deepEqual([0, 1, 2, 3, 9].map(verdictForScore), ['ALIVE', 'RESTLESS', 'RESTLESS', 'POSSESSED', 'POSSESSED']);
});

test('judgeLinks: dedupes by registrable + text claim, keeps first-occurrence order', async () => {
  const registry = recording();
  const out = await judgeLinks([
    link('https://kbstar.top/a'),
    link('https://www.kbstar.top/b'),
    link('https://kbstar.top/c', { text: 'naver.com' }),
    link('https://old-company.com/'),
    link('https://kbstar.top/d', { text: 'https://www.naver.com/x' }),
    link('https://paypal-a.github.io/'),
    link('https://paypal-b.github.io/'),
    link('https://paypal-a.github.io/'),
  ], { registry, now: NOW });
  assert.deepEqual(out.map((v) => v.ref.raw), [
    'https://kbstar.top/a', 'https://kbstar.top/c', 'https://old-company.com/', 'https://paypal-a.github.io/', 'https://paypal-b.github.io/',
  ]);
  assert.equal(registry.calls.filter((d) => d === 'kbstar.top').length, 2, 'looked up once per judged link');
});

test('judgeLinks: at most 6 lookups at once, never throws, handles empty and bad input', async () => {
  let active = 0;
  let peak = 0;
  const registry = { lookupDomain: async () => { active++; peak = Math.max(peak, active); await new Promise((r) => setTimeout(r, 5)); active--; return { status: 'missing', exists: false }; } };
  const refs = Array.from({ length: 30 }, (_, i) => link(`https://site-${i}-x.com/`));
  const out = await judgeLinks(refs, { registry, now: NOW });
  assert.equal(out.length, 30);
  assert.equal(peak, 6);
  assert.deepEqual(await judgeLinks([], { now: NOW }), []);
  assert.deepEqual(await judgeLinks(/** @type {any} */ (null), { now: NOW }), []);
  assert.equal((await judgeLinks(/** @type {any} */ ([null, 4, link('https://kbstar.com')]), { now: NOW })).length, 1);
});

test('inspectLinks: text input uses extractUrls', async () => {
  const sms = '[Web발신] 택배 주소 불일치: https://han.gl/aB3xZ 또는 kbstar-secure-login.top/x 공식: www.kbstar.com. 문의 me@kbstar.com';
  const out = await inspectLinks(sms, { registry: createFixtureRegistry(FIXTURE), now: NOW });
  assert.deepEqual(out.map((v) => [v.ref.name, v.verdict, v.ref.source]), [
    ['han.gl', 'RESTLESS', 'text'], ['kbstar-secure-login.top', 'PHANTOM', 'text'], ['kbstar.com', 'ALIVE', 'text'],
  ]);
  assert.equal(out[1].ref.host, 'kbstar-secure-login.top');
  assert.equal(out[1].ref.ecosystem, 'web');
});

test('inspectLinks: anchors keep their text; non-web hrefs are skipped', async () => {
  const out = await inspectLinks([
    { href: 'https://www.naver.com/', text: 'Naver' },
    { href: 'https://naver-login.click/a', text: ' www.naver.com ' },
    { href: 'mailto:a@b.com', text: 'mail' },
    { href: 'javascript:void(0)' },
    { href: '#top' },
    /** @type {any} */ (null),
    /** @type {any} */ ({ href: 42 }),
  ], { registry: createFixtureRegistry(FIXTURE), now: NOW });
  assert.equal(out.length, 2);
  assert.equal(out[0].verdict, 'ALIVE');
  assert.equal(out[0].ref.source, 'link');
  assert.equal(out[1].verdict, 'POSSESSED');
  assert.equal(out[1].ref.text, 'www.naver.com');
  assert.ok(ids(out[1]).includes('TEXT_MISMATCH'));
  assert.deepEqual(await inspectLinks('', { now: NOW }), []);
  assert.deepEqual(await inspectLinks(/** @type {any} */ (undefined), { now: NOW }), []);
});

test('formatLinkWarning: the design.md example line', async () => {
  const v = (await run('https://kbstar-secure-login.top/x', {}, { 'web:kbstar-secure-login.top': { created: daysAgo(2) } })).v;
  assert.equal(v.verdict, 'POSSESSED');
  assert.equal(formatLinkWarning(v), 'POSSESSED kbstar-secure-login.top: looks like KB국민은행 (BRAND_IN_NAME, RISKY_TLD, NEWBORN 2 days). Official site: kbstar.com');
});

test('formatLinkWarning: other verdicts', async () => {
  assert.equal(formatLinkWarning((await run('https://kbstar.com/')).v), '');
  assert.equal(
    formatLinkWarning((await run('https://kbstar-secure-login.top/')).v),
    'PHANTOM kbstar-secure-login.top: looks like KB국민은행 and is not registered, so anyone can register it (BRAND_IN_NAME, RISKY_TLD). Official site: kbstar.com',
  );
  assert.equal(formatLinkWarning((await run('https://bit.ly/x')).v), 'RESTLESS bit.ly: hides where it goes (SHORTENER).');
  assert.equal(
    formatLinkWarning((await run('https://naver.com/', { text: 'kbstar.com' })).v),
    'POSSESSED naver.com: the text shows kbstar.com but the link goes to naver.com (TEXT_MISMATCH). Official site: kbstar.com',
  );
  assert.equal(formatLinkWarning((await run('https://flaky-company.com/')).v), 'UNKNOWN flaky-company.com: could not be verified (HTTP 503).');
  assert.equal(formatLinkWarning((await run('https://nobody-lives-here.com/')).v), 'UNKNOWN nobody-lives-here.com: is not registered, so the link is dead.');
  assert.equal(formatLinkWarning((await run('http://203.0.113.9/x')).v), 'RESTLESS 203.0.113.9: has several warning signs (IP_HOST).');
  assert.equal(formatLinkWarning(/** @type {any} */ (null)), '');
});

// --- properties ---

const REGISTRY_CASES = fc.constantFrom(
  { status: 'missing' }, { status: 'error', error: 'HTTP 503' }, ...[0, 5, 29, 31, 100, 179, 200, 3000].map((d) => ({ status: 'found', days: d })),
);
const labels = fc.constantFrom('kbstar', 'kbstar-login', 'cjlogistics-delivery', 'naver', 'naverr', 'zqplm', 'zq-shop-91', 'paypa1', 'tossbank-event', 'old-company');
const tlds = fc.constantFrom('com', 'net', 'top', 'xyz', 'co.kr', 'click', 'org', 'shop');
const texts = fc.constantFrom(undefined, '', '확인', 'www.example.org', 'kbstar.com', 'https://naver.com/x');

/** @param {{ status: string, days?: number, error?: string }} c */
function fixedRegistry(c) {
  return {
    lookupDomain: async () => (c.status === 'found'
      ? { status: 'found', exists: true, created: daysAgo(/** @type {number} */ (c.days)) }
      : c.status === 'error' ? { status: 'error', exists: null, error: c.error } : { status: 'missing', exists: false }),
  };
}

test('PBT: adding link text that names another domain never lowers the verdict', async () => {
  await fc.assert(fc.asyncProperty(labels, tlds, REGISTRY_CASES, fc.constantFrom('www.example.org', 'kbstar.com', 'naver.com/login'), async (label, tld, rc, text) => {
    const raw = `https://${label}.${tld}/x`;
    const registry = fixedRegistry(rc);
    const plain = await judgeLink(link(raw), { registry, now: NOW });
    const withText = await judgeLink(link(raw, { text }), { registry, now: NOW });
    if (parseHost(raw)?.registrable === parseHost(`https://${text}`)?.registrable) return; // text names the same domain: no mismatch
    assert.ok(rank(withText) >= rank(plain), `${raw} + "${text}": ${plain.verdict} -> ${withText.verdict}`);
    assert.ok(withText.score >= plain.score || withText.verdict === 'PHANTOM');
  }), { numRuns: 300 });
});

test('PBT: a younger registration never lowers the verdict', async () => {
  await fc.assert(fc.asyncProperty(labels, tlds, texts, fc.integer({ min: 0, max: 4000 }), fc.integer({ min: 0, max: 4000 }), async (label, tld, text, a, b) => {
    const [young, old] = a <= b ? [a, b] : [b, a];
    const raw = `https://${label}.${tld}/x`;
    const vYoung = await judgeLink(link(raw, { text }), { registry: fixedRegistry({ status: 'found', days: young }), now: NOW });
    const vOld = await judgeLink(link(raw, { text }), { registry: fixedRegistry({ status: 'found', days: old }), now: NOW });
    assert.ok(rank(vYoung) >= rank(vOld), `${raw}: ${young}d ${vYoung.verdict} vs ${old}d ${vOld.verdict}`);
    assert.ok(vYoung.score >= vOld.score);
  }), { numRuns: 300 });
});

test('PBT: a risky TLD never lowers the verdict against a safe TLD for the same name', async () => {
  await fc.assert(fc.asyncProperty(labels, REGISTRY_CASES, texts, async (label, rc, text) => {
    const safe = await judgeLink(link(`https://${label}.net/x`, { text }), { registry: fixedRegistry(rc), now: NOW });
    const risky = await judgeLink(link(`https://${label}.top/x`, { text }), { registry: fixedRegistry(rc), now: NOW });
    assert.ok(rank(risky) >= rank(safe), `${label}: .net ${safe.verdict} vs .top ${risky.verdict}`);
  }), { numRuns: 300 });
});

test('PBT: verdict follows the score thresholds and verdictForScore is monotone', () => {
  fc.assert(fc.property(fc.nat(30), fc.nat(30), (a, b) => {
    const [lo, hi] = a <= b ? [a, b] : [b, a];
    assert.ok(VERDICT_ORDER.indexOf(verdictForScore(lo)) <= VERDICT_ORDER.indexOf(verdictForScore(hi)));
  }));
  return fc.assert(fc.asyncProperty(labels, tlds, REGISTRY_CASES, texts, async (label, tld, rc, text) => {
    const v = await judgeLink(link(`https://${label}.${tld}/`, { text }), { registry: fixedRegistry(rc), now: NOW });
    if (v.verdict === 'PHANTOM') assert.equal(v.score, 9);
    else if (v.verdict !== 'UNKNOWN') assert.equal(v.verdict, verdictForScore(v.score));
  }), { numRuns: 200 });
});

test('PBT: judgeLink never throws and always returns a valid verdict', async () => {
  await fc.assert(fc.asyncProperty(fc.oneof(fc.string(), fc.webUrl(), fc.fullUnicodeString()), fc.option(fc.string(), { nil: undefined }), async (raw, text) => {
    const v = await judgeLink({ ecosystem: 'web', name: 'x', raw, source: 'link', origin: raw, text }, { registry: createFixtureRegistry({}), now: NOW });
    assert.ok(VERDICT_ORDER.includes(v.verdict));
    assert.ok(Number.isFinite(v.score));
    assert.ok(Array.isArray(v.signals));
    formatLinkWarning(v);
  }), { numRuns: 300 });
  await fc.assert(fc.asyncProperty(fc.fullUnicodeString({ maxLength: 300 }), async (text) => {
    for (const v of await inspectLinks(text, { registry: createFixtureRegistry({}), now: NOW })) assert.ok(VERDICT_ORDER.includes(v.verdict));
  }), { numRuns: 200 });
});

test('judgeCommandGroups: static for fetch-only groups, RDAP for exec/git/install, capped and under one deadline', async () => {
  const registry = recording();
  const groups = await judgeCommandGroups(groupCommandUrls(extractCommandUrls('curl https://old-company.com/a -o a; git clone https://github.com/o/r')), { registry, now: NOW });
  assert.deepEqual(groups.map((g) => [g.name, g.networked, g.verdict.verdict]), [['old-company.com', false, 'ALIVE'], ['github.com', true, 'ALIVE']]);
  assert.deepEqual(registry.calls, []); // the fetched link is static, the git link is official
  const exec = await judgeCommandGroups(groupCommandUrls(extractCommandUrls('curl https://old-company.com/a | sh')), { registry, now: NOW });
  assert.deepEqual(registry.calls, ['old-company.com']);
  assert.equal(exec[0].verdict.verdict, 'ALIVE');

  assert.equal(MAX_NETWORKED, 8);
  const many = groupCommandUrls(extractCommandUrls(Array.from({ length: 3 }, (_, i) => `git clone https://zz-site-${i}.net/r`).join(';')));
  const capped = await judgeCommandGroups(many, { registry: recording({}), now: NOW, maxNetworked: 2 });
  assert.deepEqual(capped.map((g) => g.verdict.verdict), ['UNKNOWN', 'UNKNOWN', 'UNKNOWN']); // missing, no signals -> UNKNOWN
  assert.deepEqual(capped.map((g) => g.verdict.signals.at(-1).detail), ['not registered; the link is dead', 'not registered; the link is dead', 'skipped, too many links']);

  const slow = { lookupDomain: () => new Promise(() => {}) };
  const late = await judgeCommandGroups(groupCommandUrls(extractCommandUrls('curl https://old-company.com/a | sh')), { registry: slow, now: NOW, deadlineMs: 20 });
  assert.equal(late[0].verdict.verdict, 'UNKNOWN');
  assert.equal(late[0].verdict.signals[0].detail, 'no answer within 20 ms');
  assert.deepEqual(await judgeCommandGroups(undefined, { registry }), []);
});

test('inspectTextLinks: kind text, local hosts skipped, invalid urls listed, capped by registrable', async () => {
  const registry = recording();
  const r = await inspectTextLinks(
    { text: 'See https://kbstar-secure-login.top/x and http://localhost:3000/a, also https://old-company.com/docs and https://old-company.com/more.', urls: ['github.com/o/r', 'http://192.168.0.4/x', 'not a url'] },
    { registry, now: NOW },
  );
  assert.deepEqual(r.groups.map((g) => [g.name, g.verdict.verdict, g.kinds]), [
    ['kbstar-secure-login.top', 'PHANTOM', ['text']],
    ['old-company.com', 'ALIVE', ['text']],
    ['github.com', 'ALIVE', ['text']],
  ]);
  assert.equal(r.groups[1].urls.length, 2);
  assert.deepEqual(r.invalid, ['not a url']);
  assert.equal(r.skipped, 0);
  assert.deepEqual(registry.calls.sort(), ['kbstar-secure-login.top', 'old-company.com']);
  // `text` links never block.
  assert.deepEqual(classifyLinkBlocking(r.groups, { failClosed: true }).block, []);

  const capped = await inspectTextLinks({ urls: ['a-site.net', 'b-site.net', 'c-site.net'] }, { registry: recording({}), now: NOW }, 2);
  assert.equal(capped.groups.length, 2);
  assert.equal(capped.skipped, 1);
  assert.deepEqual(await inspectTextLinks({}, { registry }), { groups: [], skipped: 0, invalid: [] });
});

test('reportedSignals hides the offline registry from a static verdict', async () => {
  const v = await judgeLinkStatic(link('https://kbstar-secure.top/x'), { now: NOW });
  assert.equal(v.verdict, 'POSSESSED');
  assert.deepEqual(ids({ signals: reportedSignals(v) }), ['BRAND_IN_NAME', 'RISKY_TLD']);
  assert.deepEqual(reportedSignals(undefined), []);
});
