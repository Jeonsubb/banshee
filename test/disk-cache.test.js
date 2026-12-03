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
