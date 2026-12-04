import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDiskCache, withDiskCache } from '../lib/disk-cache.js';

let tmp;
before(() => {
  tmp = mkdtempSync(join(tmpdir(), 'banshee-cache-'));
});
after(() => rmSync(tmp, { recursive: true, force: true }));

const found = { status: 'found', exists: true, created: null, versions: 3, latest: '1.0.0', deprecated: false, description: 'x', weeklyDownloads: 9 };
const missing = { status: 'missing', exists: false, created: null, versions: null, latest: null, deprecated: false, description: null, weeklyDownloads: null };
const failed = { status: 'error', exists: null, error: 'timeout' };

test('values survive flush and reload; errors are never stored', () => {
  const file = join(tmp, 'a.json');
  const a = createDiskCache({ file });
  a.set('npm:foo', found);
  a.set('pypi:bar', missing);
  a.set('npm:down', failed);
  assert.deepEqual(a.get('npm:foo'), found);
  assert.equal(a.get('npm:down'), undefined);
  a.flush();
  const b = createDiskCache({ file });
  assert.deepEqual(b.get('npm:foo'), found);
  assert.deepEqual(b.get('pypi:bar'), missing);
  assert.equal(b.get('npm:down'), undefined);
});

test('entries expire after the ttl', () => {
  const file = join(tmp, 'ttl.json');
  let t = 1_000_000;
  const a = createDiskCache({ file, ttlMs: 1000, now: () => t });
  a.set('npm:foo', found);
  a.flush();
  t += 999;
  assert.ok(createDiskCache({ file, ttlMs: 1000, now: () => t }).get('npm:foo'));
  t += 2;
  assert.equal(createDiskCache({ file, ttlMs: 1000, now: () => t }).get('npm:foo'), undefined);
});

test('a corrupt or foreign-shaped file starts empty and is replaced on flush', () => {
  const file = join(tmp, 'bad.json');
  writeFileSync(file, '{ not json');
  const a = createDiskCache({ file });
  assert.equal(a.get('npm:foo'), undefined);
  a.set('npm:foo', found);
  a.flush();
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8'))['npm:foo'].info, found);
  writeFileSync(file, JSON.stringify({ 'npm:x': { at: Date.now(), info: { status: 'error' } }, 'npm:y': 5 }));
  assert.equal(createDiskCache({ file }).get('npm:x'), undefined);
});

test('flush merges entries that another process wrote meanwhile', () => {
  const file = join(tmp, 'merge.json');
  const a = createDiskCache({ file });
  const b = createDiskCache({ file });
  a.set('npm:one', found);
  b.set('npm:two', found);
  a.flush();
  b.flush();
  const c = createDiskCache({ file });
  assert.ok(c.get('npm:one'));
  assert.ok(c.get('npm:two'));
});

test('an unwritable location does not throw', () => {
  const a = createDiskCache({ file: join(tmp, 'a.json', 'nested', 'x.json') });
  a.set('npm:foo', found);
  assert.doesNotThrow(() => a.flush());
});

test('withDiskCache serves repeat lookups from the cache and retries errors', async () => {
  const cache = createDiskCache({ file: join(tmp, 'wrap.json') });
  const calls = [];
  const replies = [failed, found, found];
  const registry = withDiskCache({ async lookup(eco, name) { calls.push(`${eco}:${name}`); return replies.shift(); } }, cache);
  assert.equal((await registry.lookup('npm', 'foo')).status, 'error');
  assert.equal((await registry.lookup('npm', 'foo')).status, 'found');
  assert.equal((await registry.lookup('npm', 'foo')).status, 'found');
  assert.deepEqual(calls, ['npm:foo', 'npm:foo']);
});

test('withDiskCache caches lookupDomain under web:<registrable>; an error is kept for 60 s only', async () => {
  const file = join(tmp, 'domain.json');
  let t = 5_000_000;
  const cache = createDiskCache({ file, now: () => t });
  const calls = [];
  const replies = { 'old.com': [found, found], 'gone.top': [missing, missing], 'flaky.net': [failed, found, found] };
  const inner = { async lookup() { return found; }, async lookupDomain(d) { calls.push(d); return replies[d].shift(); } };
  const registry = withDiskCache(inner, cache);
  assert.equal((await registry.lookupDomain('Old.com')).status, 'found');
  assert.equal((await registry.lookupDomain('old.com')).status, 'found');
  assert.equal((await registry.lookupDomain('gone.top')).status, 'missing');
  assert.equal((await registry.lookupDomain('gone.top')).status, 'missing');
  assert.equal((await registry.lookupDomain('flaky.net')).status, 'error');
  assert.equal((await registry.lookupDomain('flaky.net')).status, 'error'); // inside 60 s: the failure is served from the cache
  assert.deepEqual(calls, ['old.com', 'gone.top', 'flaky.net']);
  assert.equal(cache.get('web:old.com').status, 'found');
  cache.flush();
  // Another process sees the same entries, including the failure.
  const other = createDiskCache({ file, now: () => t });
  assert.equal(other.get('web:flaky.net').status, 'error');
  t += 59_000;
  assert.equal(createDiskCache({ file, now: () => t }).get('web:flaky.net').status, 'error');
  t += 2_000;
  const later = createDiskCache({ file, now: () => t });
  assert.equal(later.get('web:flaky.net'), undefined);
  assert.equal(later.get('web:old.com').status, 'found'); // found and missing keep the normal one-hour lifetime
  assert.equal(await withDiskCache(inner, later).lookupDomain('flaky.net').then((r) => r.status), 'found');
});

test('package lookups still never store an error, and a registry without lookupDomain gets no lookupDomain', async () => {
  const cache = createDiskCache({ file: join(tmp, 'pkg-error.json') });
  cache.set('npm:down', failed);
  cache.set('web:down.com', failed);
  assert.equal(cache.get('npm:down'), undefined);
  assert.equal(cache.get('web:down.com'), undefined);
  const registry = withDiskCache({ async lookup() { return found; } }, cache);
  assert.equal(registry.lookupDomain, undefined);
});

test('an error entry with a missing or long lifetime in the file is ignored', () => {
  const file = join(tmp, 'forged-error.json');
  const at = Date.now();
  writeFileSync(file, JSON.stringify({
    'web:a.com': { at, info: failed },
    'web:b.com': { at, ttl: 3_600_000, info: failed },
    'web:c.com': { at, ttl: 60_000, info: failed },
  }));
  const cache = createDiskCache({ file });
  assert.equal(cache.get('web:a.com'), undefined);
  assert.equal(cache.get('web:b.com'), undefined);
  assert.equal(cache.get('web:c.com').status, 'error');
});
