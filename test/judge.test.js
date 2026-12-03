import { test } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { readFileSync } from 'node:fs';
import { judge, judgeAll, nearestPopular, VERDICT_ORDER, worstVerdict } from '../core/judge.js';
import { createFixtureRegistry } from '../core/registry.js';
import { getPopular } from '../core/popular/index.js';

const NOW = Date.parse('2026-12-04T00:00:00Z');
const FIXTURE = JSON.parse(readFileSync(new URL('./fixtures/registry.json', import.meta.url), 'utf8'));

/** A fixture registry that records every lookup. */
function recording(map = FIXTURE) {
  const inner = createFixtureRegistry(map);
  const calls = [];
  return { calls, lookup: (eco, name) => (calls.push(`${eco}:${name}`), inner.lookup(eco, name)) };
}
const ref = (ecosystem, name, extra = {}) => ({ ecosystem, name, raw: name, source: 'command', origin: `install ${name}`, ...extra });
const ids = (v) => v.signals.map((s) => s.id);

test('VERDICT_ORDER and worstVerdict', () => {
  assert.deepEqual(VERDICT_ORDER, ['ALIVE', 'UNKNOWN', 'RESTLESS', 'POSSESSED', 'PHANTOM']);
  assert.equal(worstVerdict([]), 'ALIVE');
  assert.equal(worstVerdict([{ verdict: 'RESTLESS' }, { verdict: 'UNKNOWN' }]), 'RESTLESS');
  assert.equal(worstVerdict([{ verdict: 'POSSESSED' }, { verdict: 'PHANTOM' }, { verdict: 'ALIVE' }]), 'PHANTOM');
  assert.equal(worstVerdict(['UNKNOWN', 'POSSESSED']), 'POSSESSED');
});

test('PBT: worstVerdict is the maximum by VERDICT_ORDER', () => {
  const v = fc.constantFrom(...VERDICT_ORDER);
  fc.assert(
    fc.property(fc.array(v), (vs) => {
      const w = worstVerdict(vs.map((verdict) => ({ verdict })));
      const expected = vs.length ? Math.max(...vs.map((x) => VERDICT_ORDER.indexOf(x))) : 0;
      return VERDICT_ORDER.indexOf(w) === expected;
    }),
  );
});

test('known slopsquat that does not exist: PHANTOM with the curated alternative', async () => {
  const v = await judge(ref('pypi', 'huggingface-cli'), { registry: recording(), now: NOW });
  assert.equal(v.verdict, 'PHANTOM');
  assert.equal(v.score, 9);
  assert.deepEqual(ids(v), ['KNOWN_SLOPSQUAT']);
  assert.equal(v.suggestion.name, 'huggingface_hub');
  assert.equal(v.suggestion.reason, 'known');
  assert.match(v.suggestion.source, /lasso\.security/);
  assert.equal(v.registry.status, 'missing');
  assert.equal(v.checkedAt, '2026-12-04T00:00:00.000Z');
});

test('known slopsquat that has been registered: POSSESSED', async () => {
  for (const [eco, name, alt] of [['npm', 'react-codeshift', 'jscodeshift'], ['npm', 'arangodb', 'arangojs']]) {
    const v = await judge(ref(eco, name), { registry: recording(), now: NOW });
    assert.equal(v.verdict, 'POSSESSED', name);
    assert.equal(v.score, 9);
    assert.equal(v.suggestion.name, alt);
  }
});

test('known slopsquat with an unreachable registry is still POSSESSED', async () => {
  const registry = createFixtureRegistry({ 'npm:arangodb': { status: 'error', error: 'HTTP 503' } });
  assert.equal((await judge(ref('npm', 'arangodb'), { registry, now: NOW })).verdict, 'POSSESSED');
});

test('popular names are ALIVE without a network call', async () => {
  const registry = recording();
  const v = await judge(ref('npm', 'react'), { registry, now: NOW });
  assert.equal(v.verdict, 'ALIVE');
  assert.equal(v.score, 0);
  assert.equal(v.registry, null);
  assert.equal(v.suggestion, null);
  assert.match(v.signals[0].detail, /^rank \d+$/);
  assert.equal(v.signals[0].id, 'POPULAR');
  assert.equal((await judge(ref('pypi', 'requests'), { registry, now: NOW })).verdict, 'ALIVE');
  assert.deepEqual(registry.calls, []);
});

test('missing name: PHANTOM with the closest popular name within the distance limit', async () => {
  const registry = createFixtureRegistry({});
  const v = await judge(ref('npm', 'expresss'), { registry, now: NOW });
  assert.equal(v.verdict, 'PHANTOM');
  assert.equal(v.score, 9);
  assert.deepEqual(ids(v), ['MISSING']);
  assert.deepEqual(v.suggestion, { name: 'express', reason: 'nearest' });
  const far = await judge(ref('npm', 'made-up-widget-kit'), { registry, now: NOW });
  assert.equal(far.verdict, 'PHANTOM');
  assert.equal(far.suggestion, null);
});

test('missing name from a private index is UNKNOWN, not PHANTOM', async () => {
  const v = await judge(ref('pypi', 'acme-internal', { privateIndex: true }), { registry: recording(), now: NOW });
  assert.equal(v.verdict, 'UNKNOWN');
  assert.deepEqual(ids(v), ['PRIVATE_INDEX']);
  assert.equal(v.suggestion, null);
  const found = await judge(ref('npm', 'sturdy-old-lib', { privateIndex: true }), { registry: recording(), now: NOW });
  assert.equal(found.verdict, 'ALIVE'); // found packages are scored as usual
});

test('registry error is UNKNOWN with the error text', async () => {
  const v = await judge(ref('npm', 'flaky-registry'), { registry: recording(), now: NOW });
  assert.equal(v.verdict, 'UNKNOWN');
  assert.deepEqual(v.signals, [{ id: 'UNREACHABLE', detail: 'HTTP 503' }]);
  const thrown = await judge(ref('npm', 'x-y-z'), { registry: { lookup: async () => { throw new Error('socket hang up'); } }, now: NOW });
  assert.equal(thrown.verdict, 'UNKNOWN');
  assert.match(thrown.signals[0].detail, /socket hang up/);
});

test('NEWBORN + OBSCURE + LOOKALIKE: POSSESSED with the lookalike as suggestion', async () => {
  const v = await judge(ref('npm', 'expresss'), { registry: recording(), now: NOW });
  assert.equal(v.verdict, 'POSSESSED');
  assert.equal(v.score, 5);
  assert.deepEqual(ids(v), ['NEWBORN', 'OBSCURE', 'LOOKALIKE']);
  assert.equal(v.signals[2].detail, 'express');
  assert.deepEqual(v.suggestion, { name: 'express', reason: 'nearest' });
});

test('NEWBORN + OBSCURE on PyPI reaches POSSESSED without a lookalike', async () => {
  const v = await judge(ref('pypi', 'tiny-fresh-lib'), { registry: recording(), now: NOW });
  assert.equal(v.verdict, 'POSSESSED');
  assert.equal(v.score, 3);
  assert.deepEqual(ids(v), ['NEWBORN', 'OBSCURE']);
  assert.equal(v.suggestion, null);
});

test('PLACEHOLDER alone is POSSESSED', async () => {
  const v = await judge(ref('npm', 'holding-pkg'), { registry: recording(), now: NOW });
  assert.equal(v.verdict, 'POSSESSED');
  assert.equal(v.score, 3);
  assert.deepEqual(ids(v), ['PLACEHOLDER']);
});

test('a single OBSCURE, LOOKALIKE or DEPRECATED signal is RESTLESS', async () => {
  const registry = recording();
  const obscure = await judge(ref('npm', 'quiet-niche-lib'), { registry, now: NOW });
  assert.equal(obscure.verdict, 'RESTLESS');
  assert.equal(obscure.score, 1);
  assert.deepEqual(ids(obscure), ['OBSCURE']);
  const lookalike = await judge(ref('pypi', 'requestz'), { registry, now: NOW });
  assert.equal(lookalike.verdict, 'RESTLESS');
  assert.equal(lookalike.score, 2);
  assert.deepEqual(ids(lookalike), ['LOOKALIKE']);
  assert.equal(lookalike.suggestion, null);
  const deprecated = await judge(ref('npm', 'retired-lib'), { registry, now: NOW });
  assert.equal(deprecated.verdict, 'RESTLESS');
  assert.deepEqual(ids(deprecated), ['DEPRECATED']);
});

test('no signals: ALIVE', async () => {
  const registry = recording();
  for (const [eco, name] of [['npm', 'sturdy-old-lib'], ['pypi', 'steady-lib']]) {
    const v = await judge(ref(eco, name), { registry, now: NOW });
    assert.equal(v.verdict, 'ALIVE', name);
    assert.equal(v.score, 0);
    assert.deepEqual(v.signals, []);
  }
});

test('NEWBORN boundary: 30 days is new, 31 days is not', async () => {
  const day = 86_400_000;
  const made = (ageDays) => createFixtureRegistry({ 'npm:aged-lib': { status: 'found', created: new Date(NOW - ageDays * day).toISOString(), weeklyDownloads: 100000, versions: 9 } });
  assert.deepEqual(ids(await judge(ref('npm', 'aged-lib'), { registry: made(30), now: NOW })), ['NEWBORN']);
  assert.deepEqual(ids(await judge(ref('npm', 'aged-lib'), { registry: made(31), now: NOW })), []);
});

test('OBSCURE rules: npm needs known downloads under 500, PyPI needs at most 2 releases', async () => {
  const v = (eco, name, fields) => judge(ref(eco, name), { registry: createFixtureRegistry({ [`${eco}:${name}`]: { status: 'found', created: '2015-01-01T00:00:00Z', ...fields } }), now: NOW });
  assert.deepEqual(ids(await v('npm', 'aa-bb-cc', { weeklyDownloads: 499 })), ['OBSCURE']);
  assert.deepEqual(ids(await v('npm', 'aa-bb-cc', { weeklyDownloads: 500 })), []);
  assert.deepEqual(ids(await v('npm', 'aa-bb-cc', { weeklyDownloads: null, versions: 1 })), []);
  assert.deepEqual(ids(await v('pypi', 'aa-bb-cc', { versions: 2 })), ['OBSCURE']);
  assert.deepEqual(ids(await v('pypi', 'aa-bb-cc', { versions: 3 })), []);
  assert.deepEqual(ids(await v('pypi', 'aa-bb-cc', { versions: null })), []);
});

test('PLACEHOLDER descriptions', async () => {
  const phrases = ['placeholder', 'Security holding package', 'prevents dependency confusion', 'preventing dependency confusion', 'The name is reserved', 'Reserved for future use', 'reserved by npm', 'DO NOT USE', 'contains malicious code'];
  for (const description of phrases) {
    const registry = createFixtureRegistry({ 'npm:desc-test': { status: 'found', created: '2015-01-01T00:00:00Z', weeklyDownloads: 99999, description } });
    assert.deepEqual(ids(await judge(ref('npm', 'desc-test'), { registry, now: NOW })), ['PLACEHOLDER'], description);
  }
  const clean = createFixtureRegistry({ 'npm:desc-test': { status: 'found', created: '2015-01-01T00:00:00Z', weeklyDownloads: 99999, description: 'A parser for reserved words' } });
  assert.deepEqual(ids(await judge(ref('npm', 'desc-test'), { registry: clean, now: NOW })), []);
});

test('same registry responses and same clock give the same verdict', async () => {
  const a = await judge(ref('npm', 'expresss'), { registry: recording(), now: NOW });
  const b = await judge(ref('npm', 'expresss'), { registry: recording(), now: NOW });
  assert.deepEqual(a, b);
  const later = await judge(ref('npm', 'expresss'), { registry: recording(), now: NOW + 60 * 86_400_000 });
  assert.deepEqual(ids(later), ['OBSCURE', 'LOOKALIKE']); // the package is no longer newborn
  assert.equal(later.verdict, 'POSSESSED');
});

test('now may be a function', async () => {
  const v = await judge(ref('npm', 'sturdy-old-lib'), { registry: recording(), now: () => NOW });
  assert.equal(v.checkedAt, '2026-12-04T00:00:00.000Z');
});

test('nearestPopular: distance limits by name length', () => {
  assert.equal(nearestPopular('npm', 'expresss')?.name, 'express');
  assert.equal(nearestPopular('npm', 'expresss')?.distance, 1);
  assert.equal(nearestPopular('pypi', 'requestz')?.name, 'requests');
  assert.equal(nearestPopular('pypi', 'reqeusts')?.distance, 1); // transposition
  assert.equal(nearestPopular('pypi', 'reqeusts')?.name, 'requests');
  assert.equal(nearestPopular('npm', 'reactt')?.name, 'react'); // 6 chars: distance 1 allowed
});

test('nearestPopular: short names need a separator match, long names allow distance 2', () => {
  // under 4 characters the edit-distance limit is 0
  assert.equal(nearestPopular('npm', 'qz'), null);
  assert.equal(nearestPopular('npm', 'zzq'), null);
  assert.deepEqual(nearestPopular('npm', 'q-s'), { name: 'qs', distance: 1, rank: getPopular('npm').rank.get('qs') });
  // 7 or more characters: distance 2 matches
  const two = nearestPopular('npm', 'exprezzs');
  assert.equal(two?.name, 'express');
  assert.equal(two?.distance, 2);
  assert.equal(nearestPopular('npm', 'reacttt')?.name, 'react');
  assert.equal(nearestPopular('npm', 'reactttt'), null);
});

test('nearestPopular: skips the identical name and breaks ties by rank', () => {
  const express = nearestPopular('npm', 'express');
  assert.notEqual(express?.name, 'express');
  const hit = nearestPopular('npm', 'expresss');
  assert.equal(hit?.rank, getPopular('npm').rank.get(hit.name));
});

test('nearestPopular: only the top 5,000 count', () => {
  const list = getPopular('npm').list;
  const beyond = list[5200];
  const near = nearestPopular('npm', beyond + 'x');
  assert.ok(!near || near.rank < 5000);
});

test('nearestPopular: separator and case differences match regardless of length', () => {
  const hyphenated = getPopular('pypi').list.slice(0, 5000).find((n) => n.includes('-') && n.length > 8);
  assert.ok(hyphenated);
  const squashed = hyphenated.replace(/-/g, '');
  const m = nearestPopular('pypi', squashed);
  assert.ok(m, `${squashed} should match something`);
  assert.ok(m.distance <= 2);
});

test('judgeAll: dedupes by ecosystem:name, keeps first-occurrence order, shares one pass', async () => {
  const registry = recording();
  const refs = [ref('npm', 'expresss'), ref('pypi', 'huggingface-cli'), ref('npm', 'expresss', { raw: 'again' }), ref('pypi', 'expresss')];
  const vs = await judgeAll(refs, { registry, now: NOW });
  assert.deepEqual(vs.map((v) => `${v.ref.ecosystem}:${v.ref.name}:${v.verdict}`), ['npm:expresss:POSSESSED', 'pypi:huggingface-cli:PHANTOM', 'pypi:expresss:PHANTOM']);
  assert.equal(vs[0].ref.raw, 'expresss');
  assert.equal(registry.calls.filter((c) => c === 'npm:expresss').length, 1);
  assert.deepEqual(await judgeAll([], { registry }), []);
});

test('judgeAll: at most 6 lookups in flight, results in input order', async () => {
  let inFlight = 0;
  let peak = 0;
  const registry = {
    async lookup(eco, name) {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 5 + (name.length % 3) * 3));
      inFlight--;
      return { status: 'missing', exists: false, created: null, versions: null, latest: null, deprecated: false, description: null, weeklyDownloads: null };
    },
  };
  const refs = Array.from({ length: 30 }, (_, i) => ref('npm', `zz-unlisted-${'q'.repeat(i)}-pkg`));
  const vs = await judgeAll(refs, { registry, now: NOW });
  assert.equal(vs.length, 30);
  assert.deepEqual(vs.map((v) => v.ref.name), refs.map((r) => r.name));
  assert.ok(peak <= 6 && peak > 1, `peak ${peak}`);
});

test('judgeAll: an unexpected internal error becomes UNKNOWN instead of rejecting', async () => {
  const vs = await judgeAll([ref('gem', 'x')], { registry: createFixtureRegistry({}), now: NOW });
  assert.equal(vs.length, 1);
  assert.equal(vs[0].verdict, 'UNKNOWN');
  assert.match(vs[0].signals[0].detail, /internal error/);
});

/** The verdict mapping from a score, as specified: >= 3 POSSESSED, 1..2 RESTLESS, 0 ALIVE. */
test('PBT: verdict is a monotone function of the score', async () => {
  const weights = { NEWBORN: 2, OBSCURE: 1, LOOKALIKE: 2, PLACEHOLDER: 3, DEPRECATED: 1 };
  const day = 86_400_000;
  // Build registry facts that switch signals on and off. Names are chosen so LOOKALIKE can be toggled.
  const scenario = fc.record({ newborn: fc.boolean(), obscure: fc.boolean(), placeholder: fc.boolean(), deprecated: fc.boolean(), lookalike: fc.boolean() });
  const run = async (s) => {
    const name = s.lookalike ? 'expresss' : 'quiet-zz-widget';
    const info = {
      status: 'found',
      created: new Date(NOW - (s.newborn ? 3 : 900) * day).toISOString(),
      weeklyDownloads: s.obscure ? 10 : 100000,
      versions: 20,
      deprecated: s.deprecated,
      description: s.placeholder ? 'a placeholder package' : 'a library',
    };
    const v = await judge(ref('npm', name), { registry: createFixtureRegistry({ [`npm:${name}`]: info }), now: NOW });
    const expected = (s.newborn ? weights.NEWBORN : 0) + (s.obscure ? weights.OBSCURE : 0) + (s.lookalike ? weights.LOOKALIKE : 0) + (s.placeholder ? weights.PLACEHOLDER : 0) + (s.deprecated ? weights.DEPRECATED : 0);
    return { v, expected };
  };
  const results = [];
  await fc.assert(
    fc.asyncProperty(scenario, async (s) => {
      const { v, expected } = await run(s);
      results.push({ score: v.score, rank: VERDICT_ORDER.indexOf(v.verdict) });
      assert.equal(v.score, expected);
      assert.equal(v.verdict, expected >= 3 ? 'POSSESSED' : expected >= 1 ? 'RESTLESS' : 'ALIVE');
    }),
    { numRuns: 120 },
  );
  // monotone: a higher score never gives a lower severity
  for (const a of results) for (const b of results) if (a.score <= b.score) assert.ok(a.rank <= b.rank, `${a.score} -> ${a.rank} vs ${b.score} -> ${b.rank}`);
});
