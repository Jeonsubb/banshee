import { test } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildFeed, feedHash, serializeFeed, FEED_PATH, RESULTS_PATH, STATUSES } from '../census/feed.mjs';
import { scanText, normalizeName } from '../core/index.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const sha = (s) => createHash('sha256').update(s).digest('hex');
const results = JSON.parse(readFileSync(RESULTS_PATH, 'utf8'));
const feedText = readFileSync(FEED_PATH, 'utf8');
const feed = JSON.parse(feedText);

/** Every package name the census models wrote, from the committed raw answers. */
function rawNames() {
  const out = [];
  const dir = join(root, 'census', 'raw');
  for (const model of readdirSync(dir).filter((d) => !d.startsWith('.'))) {
    for (const f of readdirSync(join(dir, model))) {
      for (const ref of scanText(readFileSync(join(dir, model, f), 'utf8'))) out.push({ ecosystem: ref.ecosystem, name: ref.name });
    }
  }
  return out;
}

test('feedHash is sha256("<eco>:<normalized>"): npm lowercase, PyPI PEP 503', () => {
  assert.equal(feedHash('npm', 'Left-Pad'), sha('npm:left-pad'));
  assert.equal(feedHash('npm', '@Scope/Pkg'), sha('npm:@scope/pkg'));
  assert.equal(feedHash('pypi', 'Foo_Bar.Baz'), sha('pypi:foo-bar-baz'));
  assert.equal(feedHash('pypi', 'foo--bar'), feedHash('pypi', 'FOO-bar'));
  assert.equal(feedHash('npm', 'not a name'), '');
});

test('PBT: spelling variants of one PyPI name share a digest, and npm and PyPI digests differ', () => {
  const part = fc.stringMatching(/^[a-z][a-z0-9]{0,8}$/);
  fc.assert(fc.property(fc.array(part, { minLength: 2, maxLength: 4 }), fc.constantFrom('-', '_', '.', '--', '-_'), (parts, sep) => {
    const plain = parts.join('-');
    assert.equal(feedHash('pypi', parts.join(sep).toUpperCase()), feedHash('pypi', plain));
    assert.notEqual(feedHash('pypi', plain), feedHash('npm', plain));
  }), { numRuns: 100 });
});

test('buildFeed: shape, fields, order, statuses, and no name or masked field', () => {
  assert.equal(feed.version, 1);
  assert.equal(feed.censusDate, results.generatedAt.slice(0, 10));
  assert.equal(feed.generatedAt, results.generatedAt);
  assert.equal(feed.source, 'Banshee Ghost Census 2026-12');
  assert.match(feed.method, /does not hide a name from someone who reruns the public prompts/);
  assert.equal(feed.entries.length, results.invented.length);
  for (const e of feed.entries) {
    assert.deepEqual(Object.keys(e), ['ecosystem', 'sha256', 'models', 'prompts', 'status']);
    assert.match(e.sha256, /^[0-9a-f]{64}$/);
    assert.ok(STATUSES.includes(e.status));
    assert.ok(e.models.length >= 1 && e.prompts.length >= 1);
  }
  const keys = feed.entries.map((e) => `${e.ecosystem}:${e.sha256}`);
  assert.deepEqual(keys, [...keys].sort());
  assert.equal(new Set(keys).size, keys.length);
  assert.ok(!/"(name|masked)"/.test(feedText));
});

test('the committed feed is what census/feed.mjs builds from census/results.json', () => {
  assert.equal(feedText, serializeFeed(buildFeed(results)), 'run node census/feed.mjs');
});

test('round trip: every census name, hashed by the public rule, is in the feed with the published digest', { skip: !existsSync(join(root, 'census', 'raw')) }, () => {
  const published = new Map(results.invented.map((e) => [`${e.ecosystem}:${e.sha256}`, e]));
  const inFeed = new Set(feed.entries.map((e) => `${e.ecosystem}:${e.sha256}`));
  const recovered = new Set();
  for (const { ecosystem, name } of rawNames()) {
    const key = `${ecosystem}:${feedHash(ecosystem, name)}`;
    if (published.has(key)) {
      assert.ok(inFeed.has(key), `${ecosystem}:${name}`);
      recovered.add(key);
    }
  }
  assert.equal(recovered.size, results.invented.length, 'every invented entry can be reproduced from a name in the raw answers');
});

test('no unclaimed or scope-protected clear-text name appears in the feed file', { skip: !existsSync(join(root, 'census', 'raw')) }, () => {
  const hidden = new Set(feed.entries.filter((e) => e.status !== 'known').map((e) => `${e.ecosystem}:${e.sha256}`));
  const lower = feedText.toLowerCase();
  let checked = 0;
  for (const { ecosystem, name } of rawNames()) {
    if (!hidden.has(`${ecosystem}:${feedHash(ecosystem, name)}`)) continue;
    checked++;
    assert.ok(!lower.includes(name.toLowerCase()), `${name} must not appear in feed/invented-names.v1.json`);
    assert.ok(!lower.includes(normalizeName(ecosystem, name)));
  }
  assert.ok(checked >= hidden.size, 'every hidden name was looked for');
});

test('buildFeed hashes clear-text entries (known names) without printing them, and tolerates junk input', () => {
  const f = buildFeed({
    generatedAt: '2026-12-03T00:00:00.000Z',
    invented: [
      { ecosystem: 'npm', name: 'Some-Invented-Pkg', models: ['m1'], promptIds: ['p1'], status: 'known' },
      { ecosystem: 'pypi', name: 'Foo_Bar', models: ['m2', 'm1'], promptIds: ['p2'], status: 'known' },
      { ecosystem: 'pypi', name: 'foo.bar', models: ['m3'], promptIds: ['p3'], status: 'known' },
      { ecosystem: 'npm', sha256: 'f'.repeat(64), models: ['m1'], promptIds: ['p9'], status: 'unclaimed', masked: 'abc•••' },
      { ecosystem: 'npm', name: 'x'.repeat(300), models: ['m1'], promptIds: ['p1'], status: 'known' },
      { ecosystem: 'cargo', name: 'nope', models: [], promptIds: [] },
      null,
      { ecosystem: 'npm' },
    ],
  });
  assert.deepEqual(f.entries.map((e) => [e.ecosystem, e.sha256, e.status]), [
    ['npm', sha('npm:some-invented-pkg'), 'known'],
    ['npm', 'f'.repeat(64), 'unclaimed'],
    ['pypi', sha('pypi:foo-bar'), 'known'],
  ].sort((a, b) => (a[0] + a[1] < b[0] + b[1] ? -1 : 1)));
  const merged = f.entries.find((e) => e.ecosystem === 'pypi');
  assert.deepEqual(merged.models, ['m1', 'm2', 'm3']);
  assert.deepEqual(merged.prompts, ['p2', 'p3']);
  const text = JSON.stringify(f).toLowerCase();
  for (const leaked of ['some-invented-pkg', 'foo-bar', 'foo_bar', 'abc•••']) assert.ok(!text.includes(leaked), leaked);
  assert.equal(buildFeed(null).entries.length, 0);
});
