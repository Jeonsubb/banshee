import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getPopular } from '../core/popular/index.js';
import { normalizeName } from '../core/names.js';

test('getPopular returns list, set and rank for both ecosystems', () => {
  for (const eco of ['npm', 'pypi']) {
    const p = getPopular(eco);
    assert.ok(p.list.length >= 10000, `${eco} list size`);
    assert.equal(p.set.size, p.list.length, `${eco} has no duplicates`);
    assert.equal(p.rank.size, p.list.length);
    assert.equal(p.rank.get(p.list[0]), 0);
    assert.equal(p.rank.get(p.list[41]), 41);
  }
});

test('getPopular caches the built structure', () => {
  assert.equal(getPopular('npm'), getPopular('npm'));
});

test('getPopular rejects unknown ecosystems', () => {
  assert.throws(() => getPopular('gem'), RangeError);
});

test('every popular name is already normalized', () => {
  for (const eco of ['npm', 'pypi']) {
    for (const n of getPopular(eco).list) assert.equal(normalizeName(eco, n), n, `${eco}:${n}`);
  }
});

test('well-known packages are present', () => {
  assert.ok(getPopular('npm').set.has('react'));
  assert.ok(getPopular('npm').set.has('lodash'));
  assert.ok(getPopular('pypi').set.has('requests'));
  assert.ok(getPopular('pypi').set.has('boto3'));
});

test('known slopsquats are not in the popularity datasets', () => {
  assert.equal(getPopular('pypi').set.has('huggingface-cli'), false);
  assert.equal(getPopular('npm').set.has('react-codeshift'), false);
});
