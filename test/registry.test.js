import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRegistry, createFixtureRegistry } from '../core/registry.js';

const json = (status, body) => ({ status, json: async () => body });

/** Fake fetch driven by a url -> response (or function) table. Records every call. */
function fakeFetch(table) {
  const calls = [];
  const f = async (url, init = {}) => {
    calls.push({ url, init });
    const r = table[url];
    if (r === undefined) return json(404, null);
    return typeof r === 'function' ? r(url, init) : r;
  };
  f.calls = calls;
  return f;
}

const NPM_DOC = {
  description: 'Left pad',
  'dist-tags': { latest: '1.3.0' },
  time: { created: '2014-03-14T00:00:00.000Z' },
  versions: { '1.0.0': {}, '1.3.0': { deprecated: 'use String.prototype.padStart', description: 'v desc' } },
};

test('npm: found, with created, versions, latest, deprecated and weekly downloads', async () => {
  const fetch = fakeFetch({
    'https://registry.npmjs.org/left-pad': json(200, NPM_DOC),
    'https://api.npmjs.org/downloads/point/last-week/left-pad': json(200, { downloads: 1234 }),
  });
  const info = await createRegistry({ fetch }).lookup('npm', 'left-pad');
  assert.deepEqual(info, {
    status: 'found', exists: true, created: '2014-03-14T00:00:00.000Z', versions: 2, latest: '1.3.0',
    deprecated: true, description: 'Left pad', weeklyDownloads: 1234,
  });
  assert.equal(fetch.calls[0].init.headers.accept, 'application/json');
  assert.ok(fetch.calls[0].init.signal);
});

test('npm: description falls back to the latest version; deprecated defaults to false', async () => {
  const doc = { 'dist-tags': { latest: '1.0.0' }, time: {}, versions: { '1.0.0': { description: 'from version' } } };
  const fetch = fakeFetch({ 'https://registry.npmjs.org/x': json(200, doc), 'https://api.npmjs.org/downloads/point/last-week/x': json(200, { downloads: 5 }) });
  const info = await createRegistry({ fetch }).lookup('npm', 'x');
  assert.equal(info.description, 'from version');
  assert.equal(info.deprecated, false);
  assert.equal(info.created, null);
});

test('npm: scoped names encode the slash in the registry URL only', async () => {
  const fetch = fakeFetch({
    'https://registry.npmjs.org/@types%2fnode': json(200, NPM_DOC),
    'https://api.npmjs.org/downloads/point/last-week/@types/node': json(200, { downloads: 9 }),
  });
  const info = await createRegistry({ fetch }).lookup('npm', '@types/node');
  assert.equal(info.status, 'found');
  assert.equal(info.weeklyDownloads, 9);
});

test('npm: 404 is missing', async () => {
  const info = await createRegistry({ fetch: fakeFetch({}) }).lookup('npm', 'nope-nope');
  assert.deepEqual(info, {
    status: 'missing', exists: false, created: null, versions: null, latest: null, deprecated: false, description: null, weeklyDownloads: null,
  });
});

test('npm: a fully unpublished document is missing', async () => {
  const doc = { name: 'gone', time: { created: '2020-01-01', unpublished: { time: '2020-02-01' } } };
  const info = await createRegistry({ fetch: fakeFetch({ 'https://registry.npmjs.org/gone': json(200, doc) }) }).lookup('npm', 'gone');
  assert.equal(info.status, 'missing');
  assert.equal(info.exists, false);
});

test('npm: a document without versions and without unpublished is found with zero versions', async () => {
  const fetch = fakeFetch({ 'https://registry.npmjs.org/empty': json(200, { time: {} }), 'https://api.npmjs.org/downloads/point/last-week/empty': json(200, { downloads: 0 }) });
  const info = await createRegistry({ fetch }).lookup('npm', 'empty');
  assert.equal(info.status, 'found');
  assert.equal(info.versions, 0);
});

test('npm: weekly downloads are null when the downloads API fails in any way', async () => {
  const base = { 'https://registry.npmjs.org/x': json(200, NPM_DOC) };
  const dl = 'https://api.npmjs.org/downloads/point/last-week/x';
  for (const r of [json(500, null), json(404, null), json(200, { downloads: 'many' }), json(200, {}), () => { throw new Error('boom'); }]) {
    const info = await createRegistry({ fetch: fakeFetch({ ...base, [dl]: r }) }).lookup('npm', 'x');
    assert.equal(info.status, 'found');
    assert.equal(info.weeklyDownloads, null);
  }
});

test('errors: 429, 5xx, network failure and invalid JSON give status error', async () => {
  const url = 'https://registry.npmjs.org/x';
  const cases = [
    [json(429, null), /HTTP 429/],
    [json(500, null), /HTTP 500/],
    [json(503, null), /HTTP 503/],
    [json(403, null), /HTTP 403/],
    [() => { throw new TypeError('fetch failed'); }, /fetch failed/],
    [{ status: 200, json: async () => { throw new SyntaxError('Unexpected token'); } }, /Unexpected token/],
    [json(200, null), /invalid response/],
  ];
  for (const [r, re] of cases) {
    const info = await createRegistry({ fetch: fakeFetch({ [url]: r }) }).lookup('npm', 'x');
    assert.equal(info.status, 'error');
    assert.equal(info.exists, null);
    assert.match(info.error, re);
  }
});

test('timeout: a hanging request is aborted and reported as error', async () => {
  const fetch = (url, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
  const info = await createRegistry({ fetch, timeoutMs: 20 }).lookup('pypi', 'slow');
  assert.equal(info.status, 'error');
  assert.match(info.error, /timeout after 20ms/);
});

test('timeout: also covers reading a body that never arrives', async () => {
  const fetch = (url, { signal }) => Promise.resolve({ status: 200, json: () => new Promise((_, reject) => signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))) });
  const info = await createRegistry({ fetch, timeoutMs: 20 }).lookup('pypi', 'slow');
  assert.equal(info.status, 'error');
});

test('invalid names never reach the network', async () => {
  const fetch = fakeFetch({});
  const reg = createRegistry({ fetch });
  for (const n of ['../etc', 'a b', '']) assert.equal((await reg.lookup('npm', n)).status, 'error');
  assert.equal(fetch.calls.length, 0);
});

const PYPI_DOC = {
  info: { version: '2.0.0', summary: 'HTTP for humans' },
  releases: {
    '1.0': [{ upload_time_iso_8601: '2012-05-01T10:00:00.000000Z' }, { upload_time_iso_8601: '2012-05-01T09:00:00.000000Z' }],
    '1.1': [{ upload_time_iso_8601: '2013-01-01T00:00:00.000000Z' }],
    '1.2': [],
    '2.0.0': [{ upload_time_iso_8601: '2020-01-01T00:00:00.000000Z' }],
  },
};

test('pypi: found, earliest upload time, releases with files, latest, summary', async () => {
  const fetch = fakeFetch({ 'https://pypi.org/pypi/requests/json': json(200, PYPI_DOC) });
  const info = await createRegistry({ fetch }).lookup('pypi', 'requests');
  assert.deepEqual(info, {
    status: 'found', exists: true, created: '2012-05-01T09:00:00.000000Z', versions: 3, latest: '2.0.0',
    deprecated: false, description: 'HTTP for humans', weeklyDownloads: null,
  });
});

test('pypi: 404 is missing; 5xx is error; no releases key falls back to urls', async () => {
  const reg = (r) => createRegistry({ fetch: fakeFetch({ 'https://pypi.org/pypi/x/json': r }) });
  assert.equal((await reg(json(404, null)).lookup('pypi', 'x')).status, 'missing');
  assert.equal((await reg(json(502, null)).lookup('pypi', 'x')).status, 'error');
  const info = await reg(json(200, { info: { version: '1' }, urls: [{ upload_time_iso_8601: '2021-01-01T00:00:00Z' }] })).lookup('pypi', 'x');
  assert.equal(info.created, '2021-01-01T00:00:00Z');
  assert.equal(info.versions, null);
});

test('cache: one fetch per eco:name, concurrent lookups share the promise', async () => {
  const fetch = fakeFetch({ 'https://pypi.org/pypi/requests/json': json(200, PYPI_DOC) });
  const reg = createRegistry({ fetch });
  const [a, b] = await Promise.all([reg.lookup('pypi', 'requests'), reg.lookup('pypi', 'requests')]);
  const c = await reg.lookup('pypi', 'requests');
  assert.equal(a, b);
  assert.equal(a, c);
  assert.equal(fetch.calls.length, 1);
});

test('cache: eco is part of the key; a shared Map-like cache is honored', async () => {
  const fetch = fakeFetch({});
  const cache = new Map();
  const reg = createRegistry({ fetch, cache });
  await reg.lookup('npm', 'dup');
  await reg.lookup('pypi', 'dup');
  assert.equal(fetch.calls.length, 2);
  assert.deepEqual([...cache.keys()], ['npm:dup', 'pypi:dup']);
  const other = createRegistry({ fetch, cache });
  await other.lookup('npm', 'dup');
  assert.equal(fetch.calls.length, 2);
});

test('cache: a settled value in the cache is returned as is', async () => {
  const settled = { status: 'found', exists: true };
  const reg = createRegistry({ fetch: fakeFetch({}), cache: new Map([['npm:x', settled]]) });
  assert.equal(await reg.lookup('npm', 'x'), settled);
});

test('cache: failed lookups are retried', async () => {
  let n = 0;
  const fetch = async () => (++n === 1 ? json(503, null) : json(404, null));
  const reg = createRegistry({ fetch });
  assert.equal((await reg.lookup('npm', 'x')).status, 'error');
  await new Promise((r) => setImmediate(r));
  assert.equal((await reg.lookup('npm', 'x')).status, 'missing');
});

test('fixture registry: listed entries are completed, unlisted names are missing', async () => {
  const reg = createFixtureRegistry({
    'npm:a': { status: 'found', versions: 3 },
    'npm:b': { status: 'error', error: 'HTTP 503' },
    'npm:c': { status: 'missing' },
  });
  assert.deepEqual(await reg.lookup('npm', 'a'), {
    status: 'found', exists: true, created: null, versions: 3, latest: null, deprecated: false, description: null, weeklyDownloads: null,
  });
  const b = await reg.lookup('npm', 'b');
  assert.equal(b.status, 'error');
  assert.equal(b.exists, null);
  assert.equal(b.error, 'HTTP 503');
  assert.equal((await reg.lookup('npm', 'c')).exists, false);
  assert.equal((await reg.lookup('npm', 'zzz')).status, 'missing');
  assert.equal((await reg.lookup('pypi', 'a')).status, 'missing');
  assert.equal((await createFixtureRegistry(/** @type {any} */ (null)).lookup('npm', 'a')).status, 'missing');
  assert.equal((await reg.lookup('npm', 'constructor')).status, 'missing');
});

test('fixtures/registry.json loads and has the shapes the judge tests rely on', async () => {
  const map = JSON.parse(readFileSync(new URL('./fixtures/registry.json', import.meta.url), 'utf8'));
  const reg = createFixtureRegistry(map);
  assert.equal((await reg.lookup('pypi', 'huggingface-cli')).status, 'missing');
  assert.equal((await reg.lookup('npm', 'expresss')).versions, 1);
  assert.equal((await reg.lookup('npm', 'retired-lib')).deprecated, true);
  assert.equal((await reg.lookup('npm', 'flaky-registry')).status, 'error');
});

// --- RDAP domain lookups (banshee-links, task 3) ---

const RDAP_URL = (d) => `https://rdap.org/domain/${d}`;
const RDAP_DOC = {
  ldhName: 'KBSTAR-SECURE.TOP',
  status: ['client transfer prohibited', 'active'],
  events: [
    { eventAction: 'last changed', eventDate: '2026-12-02T00:00:00Z' },
    { eventAction: 'registration', eventDate: '2026-12-01T10:20:30Z' },
    { eventAction: 'expiration', eventDate: '2027-12-01T10:20:30Z' },
  ],
};

test('lookupDomain: 200 gives created, expires and domainStatus from the RDAP events', async () => {
  const fetch = fakeFetch({ [RDAP_URL('kbstar-secure.top')]: json(200, RDAP_DOC) });
  const info = await createRegistry({ fetch }).lookupDomain('kbstar-secure.top');
  assert.equal(info.status, 'found');
  assert.equal(info.exists, true);
  assert.equal(info.created, '2026-12-01T10:20:30Z');
  assert.equal(info.expires, '2027-12-01T10:20:30Z');
  assert.deepEqual(info.domainStatus, ['client transfer prohibited', 'active']);
  assert.equal(fetch.calls[0].url, 'https://rdap.org/domain/kbstar-secure.top');
  assert.match(fetch.calls[0].init.headers.accept, /rdap\+json/);
  assert.ok(fetch.calls[0].init.signal);
});

test('lookupDomain: 404 is missing; other statuses and failures are errors', async () => {
  const url = RDAP_URL('x-y.top');
  const reg = (r) => createRegistry({ fetch: fakeFetch({ [url]: r }) });
  const missing = await reg(json(404, null)).lookupDomain('x-y.top');
  assert.equal(missing.status, 'missing');
  assert.equal(missing.exists, false);
  assert.equal(missing.created, null);
  for (const [r, re] of [[json(429, null), /HTTP 429/], [json(503, null), /HTTP 503/], [() => { throw new TypeError('fetch failed'); }, /fetch failed/],
    [{ status: 200, json: async () => { throw new SyntaxError('bad json'); } }, /bad json/], [json(200, null), /invalid response/]]) {
    const info = await reg(r).lookupDomain('x-y.top');
    assert.equal(info.status, 'error');
    assert.equal(info.exists, null);
    assert.match(info.error, re);
  }
});

test('lookupDomain: a document without events or status still counts as found', async () => {
  const info = await createRegistry({ fetch: fakeFetch({ [RDAP_URL('a-b.top')]: json(200, { ldhName: 'a-b.top', events: 'nope', status: [1, 'ok'] }) }) }).lookupDomain('a-b.top');
  assert.equal(info.status, 'found');
  assert.equal(info.created, null);
  assert.equal(info.expires, null);
  assert.deepEqual(info.domainStatus, ['ok']);
});

test('lookupDomain: timeout is an error', async () => {
  const fetch = (_url, { signal }) => new Promise((_, rej) => signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
  const info = await createRegistry({ fetch, timeoutMs: 10 }).lookupDomain('slow.top');
  assert.equal(info.status, 'error');
  assert.match(info.error, /timeout after 10ms/);
});

test('lookupDomain: invalid names never reach the network; input is lowercased', async () => {
  const fetch = fakeFetch({ [RDAP_URL('kbstar.top')]: json(200, RDAP_DOC) });
  const reg = createRegistry({ fetch });
  for (const bad of ['', 'localhost', 'a b.com', 'a/b.com', '../x.com', '-a.com', 'a..com', '192.168.0.1', 'x.com/../y', undefined, null, 42]) {
    const info = await reg.lookupDomain(bad);
    assert.equal(info.status, 'error', String(bad));
    assert.match(info.error, /invalid domain/);
  }
  assert.equal(fetch.calls.length, 0);
  assert.equal((await reg.lookupDomain('KBSTAR.top')).status, 'found');
  assert.equal(fetch.calls.length, 1);
});

test('lookupDomain: cached under web:<registrable>, concurrent lookups share, failures are retried', async () => {
  const fetch = fakeFetch({ [RDAP_URL('kbstar.top')]: json(200, RDAP_DOC) });
  const cache = new Map();
  const reg = createRegistry({ fetch, cache });
  const [a, b] = await Promise.all([reg.lookupDomain('kbstar.top'), reg.lookupDomain('kbstar.top')]);
  assert.equal(a, b);
  assert.equal(await reg.lookup('web', 'kbstar.top'), a, 'lookup("web", d) is the same lookup');
  assert.equal(fetch.calls.length, 1);
  assert.deepEqual([...cache.keys()], ['web:kbstar.top']);

  let n = 0;
  const flaky = createRegistry({ fetch: async () => (++n === 1 ? json(503, null) : json(404, null)) });
  assert.equal((await flaky.lookupDomain('x-y.top')).status, 'error');
  await new Promise((r) => setImmediate(r));
  assert.equal((await flaky.lookupDomain('x-y.top')).status, 'missing');
});

test('lookupDomain: package lookups are unchanged and share the cache without collisions', async () => {
  const fetch = fakeFetch({
    'https://registry.npmjs.org/left-pad': json(200, NPM_DOC),
    'https://api.npmjs.org/downloads/point/last-week/left-pad': json(200, { downloads: 5 }),
    [RDAP_URL('left-pad.top')]: json(404, null),
  });
  const reg = createRegistry({ fetch });
  assert.equal((await reg.lookup('npm', 'left-pad')).status, 'found');
  assert.equal((await reg.lookupDomain('left-pad.top')).status, 'missing');
  assert.equal(fetch.calls[0].init.headers.accept, 'application/json');
});

test('fixture registry: web:<registrable> keys are served by lookupDomain and lookup("web", ...)', async () => {
  const reg = createFixtureRegistry({
    'web:kbstar.top': { status: 'found', created: '2026-12-01T00:00:00Z', expires: '2027-12-01T00:00:00Z', domainStatus: ['active'] },
    'web:err.top': { status: 'error', error: 'HTTP 503' },
    'npm:kbstar.top': { status: 'found', versions: 1 },
  });
  const a = await reg.lookupDomain('kbstar.top');
  assert.equal(a.status, 'found');
  assert.equal(a.created, '2026-12-01T00:00:00Z');
  assert.equal(a.expires, '2027-12-01T00:00:00Z');
  assert.deepEqual(a.domainStatus, ['active']);
  assert.equal(a.versions, null, 'the npm: entry is not used for a domain');
  assert.equal((await reg.lookup('web', 'kbstar.top')).created, a.created);
  assert.equal((await reg.lookupDomain('err.top')).error, 'HTTP 503');
  const gone = await reg.lookupDomain('nobody.top');
  assert.equal(gone.status, 'missing');
  assert.equal(gone.exists, false);
  assert.equal((await reg.lookupDomain('constructor')).status, 'missing');
});

test('lookupDomain: a TLD without RDAP service is an error, not an unregistered domain', async () => {
  const { createRegistry } = await import('../core/registry.js');
  const fakeFetch = async () => ({ status: 404, json: async () => ({ errorCode: 404, title: 'No RDAP service is available for this resource' }) });
  const info = await createRegistry({ fetch: fakeFetch }).lookupDomain('example.io');
  assert.equal(info.status, 'error');
});
