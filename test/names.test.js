import { test } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { normalizeName, isValidName, squash, damerauLevenshtein } from '../core/names.js';

test('normalizeName: npm lowercases and strips quotes', () => {
  assert.equal(normalizeName('npm', 'Left-Pad'), 'left-pad');
  assert.equal(normalizeName('npm', ' "react" '), 'react');
  assert.equal(normalizeName('npm', "'@Types/Node'"), '@types/node');
});

test('normalizeName: pypi collapses separators', () => {
  assert.equal(normalizeName('pypi', 'Foo_Bar.baz'), 'foo-bar-baz');
  assert.equal(normalizeName('pypi', 'a--b__c'), 'a-b-c');
  assert.equal(normalizeName('pypi', 'huggingface_hub'), 'huggingface-hub');
});

test('normalizeName: invalid names become empty string', () => {
  for (const bad of ['', ' ', '$(foo)', 'a b', '../x', '.x', '@scope', '@/x', 'x/y', '>=1']) {
    assert.equal(normalizeName('npm', bad), '', `npm ${bad}`);
  }
  for (const bad of ['', '.', '-', 'a/b', 'a b', '${X}', 'foo.']) {
    assert.equal(normalizeName('pypi', bad), '', `pypi ${bad}`);
  }
  assert.equal(normalizeName('npm', 'a'.repeat(215)), '');
  assert.equal(normalizeName('npm', 'a'.repeat(214)), 'a'.repeat(214));
});

test('isValidName', () => {
  assert.equal(isValidName('npm', '@scope/pkg'), true);
  assert.equal(isValidName('npm', 'pkg.js'), true);
  assert.equal(isValidName('npm', 'Pkg'), false);
  assert.equal(isValidName('npm', '_x'), false);
  assert.equal(isValidName('pypi', 'Requests'), true);
  assert.equal(isValidName('pypi', 'a'), true);
  assert.equal(isValidName('pypi', 'a-'), false);
  assert.equal(isValidName('pypi', '_a'), false);
  assert.equal(isValidName('gem', 'x'), false);
});

test('squash', () => {
  assert.equal(squash('Foo-Bar_baz.qux'), 'foobarbazqux');
  assert.equal(squash(''), '');
});

test('damerauLevenshtein examples', () => {
  assert.equal(damerauLevenshtein('', ''), 0);
  assert.equal(damerauLevenshtein('abc', ''), 3);
  assert.equal(damerauLevenshtein('', 'abc'), 3);
  assert.equal(damerauLevenshtein('kitten', 'sitting'), 3);
  assert.equal(damerauLevenshtein('ab', 'ba'), 1);
  assert.equal(damerauLevenshtein('ca', 'abc'), 3); // optimal string alignment, not full Damerau
  assert.equal(damerauLevenshtein('requests', 'reqeusts'), 1);
  assert.equal(damerauLevenshtein('left-pad', 'left-padd'), 1);
});

test('damerauLevenshtein: max cutoff returns max + 1', () => {
  assert.equal(damerauLevenshtein('abcdef', 'a', 2), 3);
  assert.equal(damerauLevenshtein('abcdef', 'uvwxyz', 2), 3);
  assert.equal(damerauLevenshtein('abc', 'abd', 2), 1);
  assert.equal(damerauLevenshtein('abc', 'xyz', 0), 1);
  assert.equal(damerauLevenshtein('abc', 'abc', 0), 0);
});

const word = fc.string({ maxLength: 12 });
const small = fc.string({ unit: fc.constantFrom('a', 'b', 'c'), maxLength: 10 });

test('PBT: distance is symmetric', () => {
  fc.assert(fc.property(word, word, (a, b) => damerauLevenshtein(a, b) === damerauLevenshtein(b, a)));
});

test('PBT: d(a,a) = 0 and d(a,b) = 0 iff equal', () => {
  fc.assert(fc.property(word, (a) => damerauLevenshtein(a, a) === 0));
  fc.assert(fc.property(word, word, (a, b) => (damerauLevenshtein(a, b) === 0) === (a === b)));
});

test('PBT: d(a,b) <= max(len a, len b)', () => {
  fc.assert(fc.property(word, word, (a, b) => damerauLevenshtein(a, b) <= Math.max(a.length, b.length)));
});

test('PBT: d(a,b) >= |len a - len b|', () => {
  fc.assert(fc.property(word, word, (a, b) => damerauLevenshtein(a, b) >= Math.abs(a.length - b.length)));
});

test('PBT: the max cutoff agrees with the uncapped distance', () => {
  fc.assert(
    fc.property(small, small, fc.integer({ min: 0, max: 6 }), (a, b, max) => {
      const full = damerauLevenshtein(a, b);
      return damerauLevenshtein(a, b, max) === Math.min(full, max + 1);
    }),
    { numRuns: 1000 },
  );
});

test('PBT: normalizeName is idempotent and only returns valid names', () => {
  for (const eco of /** @type {const} */ (['npm', 'pypi'])) {
    fc.assert(
      fc.property(fc.string({ maxLength: 40 }), (s) => {
        const n = normalizeName(eco, s);
        return normalizeName(eco, n) === n && (n === '' || isValidName(eco, n));
      }),
      { numRuns: 500 },
    );
  }
});

test('PBT: squash is idempotent', () => {
  fc.assert(fc.property(fc.string(), (s) => squash(squash(s)) === squash(s)));
});
