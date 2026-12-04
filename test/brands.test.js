import { test } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { BRANDS, findBrandByDomain, brandKeywordsIn } from '../core/brands.js';
import { parseHost } from '../core/domains.js';
import { getTopDomains, TOP_DOMAINS } from '../core/popular/domains.js';

const GENERIC = ['bank', 'post', 'mail', 'secure', 'login', 'pay', 'card', 'gov', 'shop', 'delivery'];

test('BRANDS: shape, uniqueness, and every official domain parses as its own registrable', () => {
  assert.ok(BRANDS.length >= 40 && BRANDS.length <= 50, `about 45 brands, got ${BRANDS.length}`);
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
