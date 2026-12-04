import { test } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { parseHost, extractUrls, MULTI_SUFFIXES, COMMON_TLDS } from '../core/domains.js';

/** @param {string} input @param {Record<string, unknown>} want */
function check(input, want) {
  const got = parseHost(input);
  assert.ok(got, `expected a host for ${input}`);
  for (const [k, v] of Object.entries(want)) assert.deepEqual(got[k], v, `${input}: ${k}`);
}

test('MULTI_SUFFIXES and COMMON_TLDS are populated', () => {
  assert.equal(MULTI_SUFFIXES.size, 41);
  for (const s of ['co.kr', 'go.kr', 'or.kr', 'seoul.kr', 'co.uk', 'com.au']) assert.ok(MULTI_SUFFIXES.has(s), s);
  assert.ok(COMMON_TLDS.size >= 200);
  for (const t of ['com', 'kr', 'top', 'xyz', 'click']) assert.ok(COMMON_TLDS.has(t), t);
});

test('parseHost: plain, www, subdomains, ports', () => {
  check('https://kbstar.com', { host: 'kbstar.com', registrable: 'kbstar.com', label: 'kbstar', tld: 'com', sub: '', isIp: false, punycode: false });
  check('https://www.KBSTAR.com:8443/a/b?c=d#e', { host: 'kbstar.com', registrable: 'kbstar.com', sub: '' });
  check('http://login.secure.kbstar.com/x', { host: 'login.secure.kbstar.com', registrable: 'kbstar.com', sub: 'login.secure' });
  check('https://kbstar.com./x', { host: 'kbstar.com', registrable: 'kbstar.com' });
  check('https://user:pw@kbstar.com/x', { host: 'kbstar.com' });
  check('//kbstar.com/x', { host: 'kbstar.com' });
});

test('parseHost: multi-label suffixes', () => {
  check('https://m.kakao.co.kr/x', { registrable: 'kakao.co.kr', label: 'kakao', tld: 'kr', sub: 'm' });
  check('https://www.hometax.go.kr', { host: 'hometax.go.kr', registrable: 'hometax.go.kr', label: 'hometax' });
  check('https://bbc.co.uk', { registrable: 'bbc.co.uk', label: 'bbc' });
  check('https://a.b.seoul.kr', { registrable: 'b.seoul.kr', label: 'b', sub: 'a' });
  check('https://www.gov.uk/', { host: 'gov.uk', registrable: 'gov.uk', label: 'gov', sub: '' }); // a suffix that is also a site
});

test('parseHost: bare SMS links', () => {
  check('kbstar-secure.top/abc', { host: 'kbstar-secure.top', registrable: 'kbstar-secure.top', label: 'kbstar-secure', tld: 'top' });
  check('www.naver-login.click', { host: 'naver-login.click', registrable: 'naver-login.click' });
  check('kbstar.com:8080/x', { host: 'kbstar.com', registrable: 'kbstar.com' });
});

test('parseHost: punycode and unicode hosts', () => {
  check('https://xn--80ak6aa92e.com/', { punycode: true, label: 'xn--80ak6aa92e' });
  const uni = parseHost('https://국민은행.com/');
  assert.equal(uni?.punycode, true);
  assert.ok(uni?.host.startsWith('xn--'));
  assert.equal(parseHost('https://kbstar.com')?.punycode, false);
});

test('parseHost: IP hosts', () => {
  check('http://192.168.0.1/login', { host: '192.168.0.1', registrable: '192.168.0.1', isIp: true, sub: '', tld: '' });
  check('http://[2001:db8::1]:8080/x', { host: '[2001:db8::1]', isIp: true });
  check('http://3232235777/x', { host: '192.168.1.1', isIp: true }); // decimal form, normalized
  assert.equal(parseHost('http://999.1.1.1/'), null);
});

test('parseHost: non-web schemes and invalid hosts are null', () => {
  for (const bad of [
    'mailto:a@kbstar.com', 'javascript:alert(1)', 'tel:0212345678', 'ftp://kbstar.com', 'data:text/html,hi', 'sms:010',
    '', '   ', 'localhost', 'http://', 'https://-bad-.com', 'https://a..com', 'https://exa mple.com', 'https://kbstar.com:abc/',
    'http://[::1', 'not a url', 'http://a.b.123',
  ]) assert.equal(parseHost(bad), null, JSON.stringify(bad));
  for (const bad of [undefined, null, 42, {}, [], Symbol.iterator]) assert.equal(parseHost(/** @type {any} */ (bad)), null);
});

test('parseHost: userinfo trick resolves to the real host', () => {
  check('https://naver.com@evil-login.top/x', { host: 'evil-login.top', registrable: 'evil-login.top' });
});

const SMISHING = [
  '[Web발신] 고객님의 택배가 주소 불일치로 보류되었습니다.',
  '주소 확인: https://han.gl/aB3xZ, 또는 cjlogistics-delivery.xyz/track?id=1234.',
  'KB국민은행 보안 인증(www.kbstar-secure.top)에서 확인하세요.',
  '문의 help@kbstar.com / https://www.kbstar.com/ 는 공식 사이트입니다http://bit.ly/zzz에서',
  '중복 https://han.gl/aB3xZ',
].join('\n');

test('extractUrls: Korean smishing text', () => {
  const got = extractUrls(SMISHING);
  assert.deepEqual(got.map((u) => u.url), [
    'https://han.gl/aB3xZ',
    'https://cjlogistics-delivery.xyz/track?id=1234',
    'https://www.kbstar-secure.top',
    'https://www.kbstar.com/',
    'http://bit.ly/zzz',
  ]);
  assert.equal(got[1].raw, 'cjlogistics-delivery.xyz/track?id=1234');
  assert.equal(got[0].raw, 'https://han.gl/aB3xZ');
});

test('extractUrls: trailing punctuation, quotes and brackets are trimmed', () => {
  const t = 'see (https://a-b.top/x), "https://c-d.top/y". [https://e-f.top/z] <https://g-h.top/w>; \'https://i-j.top/v\'';
  assert.deepEqual(extractUrls(t).map((u) => u.url), [
    'https://a-b.top/x', 'https://c-d.top/y', 'https://e-f.top/z', 'https://g-h.top/w', 'https://i-j.top/v',
  ]);
});

test('extractUrls: what is not a link', () => {
  assert.deepEqual(extractUrls('mail me@naver.com, open index.html, run node.js, v1.2.3, Thanks.In the end'), []);
  assert.deepEqual(extractUrls('mailto:a@b.com javascript:alert(1)'), []);
  assert.deepEqual(extractUrls(''), []);
  assert.deepEqual(extractUrls(/** @type {any} */ (null)), []);
  assert.deepEqual(extractUrls('example.com.evil.xyzzy/x'), [], 'last label is not a TLD');
});

test('extractUrls: ambiguous TLDs need a path; www. hosts accept any TLD', () => {
  assert.deepEqual(extractUrls('see naver.me/abcd and toss.im').map((u) => u.url), ['https://naver.me/abcd', 'https://toss.im']);
  assert.deepEqual(extractUrls('is that so.me or it.is').map((u) => u.url), []);
  assert.deepEqual(extractUrls('www.example.zzz').map((u) => u.url), ['https://www.example.zzz']);
});

test('extractUrls: dedupes by url, keeps first position', () => {
  assert.deepEqual(extractUrls('a.top/x b.top/y a.top/x').map((u) => u.url), ['https://a.top/x', 'https://b.top/y']);
});

test('PBT: parseHost never throws, on any input', () => {
  fc.assert(fc.property(fc.anything(), (x) => {
    parseHost(/** @type {any} */ (x));
  }), { numRuns: 500 });
  fc.assert(fc.property(fc.fullUnicodeString({ maxLength: 120 }), (s) => {
    parseHost(s);
    parseHost(`https://${s}`);
    extractUrls(s);
  }), { numRuns: 500 });
});

test('PBT: registrable is a suffix of host, and host = sub + registrable', () => {
  const label = fc.stringMatching(/^[a-z0-9]([a-z0-9-]{0,10}[a-z0-9])?$/);
  const tld = fc.constantFrom('com', 'kr', 'co.kr', 'go.kr', 'top', 'co.uk', 'xyz', 'seoul.kr');
  fc.assert(fc.property(fc.array(label, { minLength: 1, maxLength: 4 }), tld, fc.boolean(), (labels, t, scheme) => {
    const input = `${scheme ? 'https://' : ''}${labels.join('.')}.${t}/path?q=1`;
    const p = parseHost(input);
    if (p === null) return; // all-numeric last labels etc. may be rejected
    assert.ok(p.host.endsWith(p.registrable), `${p.host} / ${p.registrable}`);
    assert.ok(p.host === p.registrable || p.host.endsWith(`.${p.registrable}`));
    assert.equal(p.sub ? `${p.sub}.${p.registrable}` : p.registrable, p.host);
    assert.ok(p.registrable.startsWith(`${p.label}.`));
  }), { numRuns: 500 });
});

test('PBT: parseHost is idempotent on its own host', () => {
  fc.assert(fc.property(fc.webUrl(), (u) => {
    const p = parseHost(u);
    if (!p) return;
    assert.deepEqual(parseHost(p.host), p);
  }), { numRuns: 300 });
});
