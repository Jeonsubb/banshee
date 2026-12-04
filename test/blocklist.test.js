import { test } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import {
  parseUrlList, createBlocklist, normalizeUrl, isBlocklistFresh, reportedListName, BLOCKLIST_MAX_AGE_MS,
  judgeLink, judgeLinks, inspectLinks, formatLinkWarning, createFixtureRegistry, parseHost, VERDICT_ORDER, SHARED_HOSTS, getTopDomains,
} from '../core/index.js';

const NOW = Date.parse('2026-12-04T00:00:00Z');
const HOUR = 3_600_000;
const link = (raw, extra = {}) => ({ ecosystem: 'web', name: parseHost(raw)?.registrable ?? raw, raw, source: 'link', origin: raw, ...extra });
const list = (urls, extra = {}) => createBlocklist(urls, { name: 'OpenPhish', fetchedAt: NOW - HOUR, ...extra });
const recording = () => {
  const inner = createFixtureRegistry({});
  const calls = [];
  return { calls, lookupDomain: (d) => (calls.push(d), inner.lookupDomain(d)), lookup: (e, n) => inner.lookup(e, n) };
};
const ids = (v) => v.signals.map((s) => s.id);

test('parseUrlList normalizes, skips comments and non-http lines, and removes duplicates', () => {
  const text = [
    '\uFEFF# a comment',
    '',
    '  HTTP://Evil.EXAMPLE.com  ',
    'https://evil.example.com/a/b?x=1#frag',
    'https://evil.example.com/a/b?x=1',
    'ftp://evil.example.com/x',
    'javascript:alert(1)',
    'not a url',
    'https://',
    'https://ok.example.org\r',
  ].join('\n');
  assert.deepEqual(parseUrlList(text), ['http://evil.example.com/', 'https://evil.example.com/a/b?x=1', 'https://ok.example.org/']);
  assert.deepEqual(parseUrlList(undefined), []);
  assert.deepEqual(parseUrlList(42), []);
});

test('normalizeUrl: lowercase host, no fragment, query kept, bare host gets a slash', () => {
  assert.equal(normalizeUrl('HTTPS://Example.COM'), 'https://example.com/');
  assert.equal(normalizeUrl('https://example.com/A?Q=1#top'), 'https://example.com/A?Q=1');
  for (const bad of ['', 'example.com', 'mailto:a@b.c', 'ftp://a.b/', null, 5]) assert.equal(normalizeUrl(bad), '');
});

test('PBT: normalizeUrl is idempotent', () => {
  fc.assert(fc.property(fc.webUrl({ withFragments: true, withQueryParameters: true }), (u) => {
    const n = normalizeUrl(u);
    assert.notEqual(n, '');
    assert.equal(normalizeUrl(n), n);
    assert.ok(!n.includes('#'));
  }), { numRuns: 200 });
});

test('hasUrl matches the exact URL (query kept, fragment ignored), not its neighbours', () => {
  const l = list(['https://evil.example.com/login?id=7']);
  assert.equal(l.size, 1);
  assert.equal(l.hasUrl('https://EVIL.example.com/login?id=7#x'), true);
  assert.equal(l.hasUrl('https://evil.example.com/login?id=8'), false);
  assert.equal(l.hasUrl('https://evil.example.com/login'), false);
  assert.equal(l.hasUrl('https://evil.example.com/'), false);
  assert.equal(l.hasUrl('nonsense'), false);
});

test('matchesHost: a listed path "/" covers the host; a deeper path covers only itself and what is below it', () => {
  const whole = list(['https://evil.example.com/', 'https://deep.example.net/a/b.html?x=1']);
  assert.equal(whole.matchesHost('https://evil.example.com/anything?q=1'), true);
  assert.equal(whole.matchesHost('https://other.example.com/'), false);
  // `https://host` without a path is the same as `/`.
  assert.equal(list(['https://bare.example.org']).matchesHost('https://bare.example.org/x/y'), true);
  // Path entries: equal path (query ignored) and below; not siblings, not another segment with the same prefix.
  assert.equal(whole.matchesHost('https://deep.example.net/a/b.html'), true);
  assert.equal(whole.matchesHost('https://deep.example.net/a/b.html?y=2'), true);
  assert.equal(whole.matchesHost('https://deep.example.net/a/c.html'), false);
  assert.equal(whole.matchesHost('https://deep.example.net/'), false);
  const dir = list(['https://deep.example.net/kit']);
  assert.equal(dir.matchesHost('https://deep.example.net/kit/index.php'), true);
  assert.equal(dir.matchesHost('https://deep.example.net/kitchen'), false);
  assert.equal(dir.matchesHost('https://sub.deep.example.net/kit'), false);
  assert.equal(whole.hasHost('evil.example.com'), true);
  assert.equal(whole.hasHost('nope.example.com'), false);
});

test('isBlocklistFresh: usable up to 72 h, absent after', () => {
  assert.equal(BLOCKLIST_MAX_AGE_MS, 72 * HOUR);
  assert.equal(isBlocklistFresh(list([], { fetchedAt: NOW - 72 * HOUR }), NOW), true);
  assert.equal(isBlocklistFresh(list([], { fetchedAt: NOW - 72 * HOUR - 1 }), NOW), false);
  assert.equal(isBlocklistFresh(null, NOW), false);
  assert.equal(isBlocklistFresh(createBlocklist([], { name: 'x', fetchedAt: '2026-12-03T00:00:00Z' }), NOW), true);
});

test('judgeLink: a listed URL is POSSESSED with REPORTED, no registry call, and the warning names the list', async () => {
  const registry = recording();
  const raw = 'https://totally-unknown-site.example/pay';
  const v = await judgeLink(link(raw), { registry, now: NOW, blocklist: list([raw]) });
  assert.equal(v.verdict, 'POSSESSED');
  assert.equal(v.score, 10);
  assert.deepEqual(ids(v), ['REPORTED']);
  assert.equal(v.signals[0].detail, 'listed as phishing by OpenPhish (fetched 2026-12-03)');
  assert.equal(reportedListName(v.signals[0].detail), 'OpenPhish');
  assert.deepEqual(registry.calls, []);
  assert.equal(formatLinkWarning(v), 'POSSESSED totally-unknown-site.example: was reported as phishing (OpenPhish).');
  // Without the list the same link is just unregistered.
  const plain = await judgeLink(link(raw), { registry: createFixtureRegistry({}), now: NOW });
  assert.notEqual(plain.verdict, 'POSSESSED');
});

test('judgeLink: a reported page on a top domain, an official domain or a shared host matches by exact URL only', async () => {
  const registry = createFixtureRegistry({});
  const cases = [
    ['https://www.google.com/amp/evil-page', 'https://www.google.com/other'],
    ['https://www.kbstar.com/phish.html', 'https://www.kbstar.com/other.html'],
    ['https://sites.google.com/view/fake-bank', 'https://sites.google.com/view/fine'],
  ];
  assert.ok(getTopDomains().rank.has('google.com'));
  assert.ok(SHARED_HOSTS.has('google.com') === false);
  for (const [listed, other] of cases) {
    // Listing the whole host as well must not reach the other URL.
    const l = list([listed, new URL(listed).origin + '/']);
    const hit = await judgeLink(link(listed), { registry, now: NOW, blocklist: l });
    assert.equal(hit.verdict, 'POSSESSED', listed);
    assert.deepEqual(ids(hit), ['REPORTED']);
    const miss = await judgeLink(link(other), { registry, now: NOW, blocklist: l });
    assert.ok(!ids(miss).includes('REPORTED'), other);
    assert.notEqual(miss.verdict, 'POSSESSED', other);
  }
});

test('judgeLink: a listed host or path on an ordinary domain matches by host or path prefix', async () => {
  const registry = createFixtureRegistry({ 'web:plain-shop.example': { status: 'found', created: '2012-01-01T00:00:00Z' } });
  const whole = list(['https://plain-shop.example/']);
  for (const raw of ['https://plain-shop.example/', 'https://plain-shop.example/a/b?c=d']) {
    assert.equal((await judgeLink(link(raw), { registry, now: NOW, blocklist: whole })).verdict, 'POSSESSED', raw);
  }
  const kit = list(['https://plain-shop.example/kit/login.html']);
  assert.equal((await judgeLink(link('https://plain-shop.example/kit/login.html?x=1'), { registry, now: NOW, blocklist: kit })).verdict, 'POSSESSED');
  assert.equal((await judgeLink(link('https://plain-shop.example/'), { registry, now: NOW, blocklist: kit })).verdict, 'ALIVE');
  assert.equal((await judgeLink(link('https://plain-shop.example/kit'), { registry, now: NOW, blocklist: kit })).verdict, 'ALIVE');
});

test('judgeLink: a list older than 72 h is ignored', async () => {
  const registry = createFixtureRegistry({});
  const raw = 'https://www.google.com/amp/evil-page';
  const fresh = await judgeLink(link(raw), { registry, now: NOW, blocklist: list([raw], { fetchedAt: NOW - 71 * HOUR }) });
  assert.equal(fresh.verdict, 'POSSESSED');
  const old = await judgeLink(link(raw), { registry, now: NOW, blocklist: list([raw], { fetchedAt: NOW - 73 * HOUR }) });
  assert.equal(old.verdict, 'ALIVE');
  const [viaMany] = await judgeLinks([link(raw)], { registry, now: NOW, blocklist: list([raw], { fetchedAt: NOW - 73 * HOUR }) });
  assert.equal(viaMany.verdict, 'ALIVE');
});

test('judgeLinks: two links to one top domain, one of them listed, get their own verdicts in either order', async () => {
  const registry = createFixtureRegistry({});
  const bad = 'https://www.google.com/amp/evil-page';
  const good = 'https://www.google.com/maps';
  const l = list([bad]);
  for (const order of [[bad, good], [good, bad]]) {
    const out = await judgeLinks(order.map((r) => link(r)), { registry, now: NOW, blocklist: l });
    assert.equal(out.length, 2);
    assert.deepEqual(out.map((v) => v.ref.raw), order);
    assert.deepEqual(out.map((v) => v.verdict), order.map((r) => (r === bad ? 'POSSESSED' : 'ALIVE')));
  }
  // Same link text on both: the text claim is the same, only the URL differs.
  const out = await judgeLinks([link(good, { text: 'Maps' }), link(bad, { text: 'Maps' })], { registry, now: NOW, blocklist: l });
  assert.deepEqual(out.map((v) => v.verdict), ['ALIVE', 'POSSESSED']);
  // Without a list the two still dedupe to one.
  assert.equal((await judgeLinks([link(good), link(bad)], { registry, now: NOW })).length, 1);
});

test('judgeLinks: URLs under one listed path are judged on their own, so an unlisted sibling does not hide them', async () => {
  const registry = createFixtureRegistry({ 'web:plain-shop.example': { status: 'found', created: '2012-01-01T00:00:00Z' } });
  const l = list(['https://plain-shop.example/kit']);
  const urls = ['https://plain-shop.example/home', 'https://plain-shop.example/kit/a.html'];
  const out = await judgeLinks(urls.map((r) => link(r)), { registry, now: NOW, blocklist: l });
  assert.deepEqual(out.map((v) => v.verdict), ['ALIVE', 'POSSESSED']);
});

test('inspectLinks passes the blocklist through', async () => {
  const raw = 'https://www.google.com/amp/evil-page';
  const out = await inspectLinks([{ href: raw, text: 'click' }], { registry: createFixtureRegistry({}), now: NOW, blocklist: list([raw]) });
  assert.equal(out[0].verdict, 'POSSESSED');
  assert.equal(out[0].ref.text, 'click');
});

test('a listed link keeps the brand the text claims as the suggestion', async () => {
  const raw = 'https://www.google.com/amp/evil-page';
  const v = await judgeLink(link(raw, { text: 'https://www.kbstar.com/' }), { registry: createFixtureRegistry({}), now: NOW, blocklist: list([raw]) });
  assert.equal(v.verdict, 'POSSESSED');
  assert.equal(v.suggestion?.name, 'kbstar.com');
});

test('PBT: a blocklist only changes a verdict to POSSESSED, and never makes a blocking verdict milder', async () => {
  const registry = createFixtureRegistry({});
  const hosts = ['www.google.com', 'kbstar-login.top', 'plain-shop.example', 'sites.google.com', 'www.naver.com'];
  await fc.assert(fc.asyncProperty(fc.constantFrom(...hosts), fc.constantFrom('', '/', '/a', '/a/b?x=1'), fc.constantFrom('', '/', '/a'), async (host, path, listedPath) => {
    const raw = `https://${host}${path}`;
    const l = list([`https://${host}${listedPath}`]);
    const without = await judgeLink(link(raw), { registry, now: NOW });
    const withList = await judgeLink(link(raw), { registry, now: NOW, blocklist: l });
    if (withList.verdict !== without.verdict) assert.equal(withList.verdict, 'POSSESSED');
    // PHANTOM and POSSESSED both block; no other verdict may replace them.
    if (['PHANTOM', 'POSSESSED'].includes(without.verdict)) assert.ok(['PHANTOM', 'POSSESSED'].includes(withList.verdict));
    assert.ok(VERDICT_ORDER.indexOf(withList.verdict) >= VERDICT_ORDER.indexOf(without.verdict) || without.verdict === 'PHANTOM');
  }), { numRuns: 60 });
});
