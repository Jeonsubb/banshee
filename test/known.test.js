import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KNOWN, findKnown } from '../core/known.js';
import { CENSUS_KNOWN } from '../core/known-census.js';
import { normalizeName } from '../core/names.js';
import { getPopular } from '../core/popular/index.js';

test('KNOWN has the three documented entries', () => {
  assert.deepEqual(KNOWN.map((e) => `${e.ecosystem}:${e.name}`), ['pypi:huggingface-cli', 'npm:react-codeshift', 'npm:arangodb']);
});

test('findKnown returns the entry with alternative, note and source', () => {
  const e = findKnown('pypi', 'huggingface-cli');
  assert.equal(e?.alternative, 'huggingface_hub');
  assert.match(e?.source ?? '', /^https:\/\/www\.lasso\.security\//);
  assert.equal(findKnown('npm', 'react-codeshift')?.alternative, 'jscodeshift');
  assert.equal(findKnown('npm', 'arangodb')?.alternative, 'arangojs');
});

test('findKnown normalizes the name and respects the ecosystem', () => {
  assert.equal(findKnown('pypi', 'HuggingFace_CLI')?.name, 'huggingface-cli');
  assert.equal(findKnown('npm', 'React-Codeshift')?.name, 'react-codeshift');
  assert.equal(findKnown('npm', 'huggingface-cli'), null);
  assert.equal(findKnown('pypi', 'react-codeshift'), null);
});

test('findKnown returns null for unknown or invalid names', () => {
  assert.equal(findKnown('npm', 'react'), null);
  assert.equal(findKnown('npm', ''), null);
  assert.equal(findKnown('npm', '$(x)'), null);
});

test('entries are normalized, complete, and not in the popularity lists', () => {
  for (const e of [...KNOWN, ...CENSUS_KNOWN]) {
    assert.equal(normalizeName(e.ecosystem, e.name), e.name);
    assert.ok(e.alternative && e.note && /^https:\/\//.test(e.source), e.name);
    assert.equal(getPopular(e.ecosystem).set.has(e.name), false, e.name);
  }
});

test('the census list exists and is an array', () => {
  assert.ok(Array.isArray(CENSUS_KNOWN));
});
