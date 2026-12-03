import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import * as banshee from '../core/index.js';

const NOW = Date.parse('2026-12-04T00:00:00Z');
const registry = banshee.createFixtureRegistry(JSON.parse(readFileSync(new URL('./fixtures/registry.json', import.meta.url), 'utf8')));
const keys = (vs) => vs.map((v) => `${v.ref.ecosystem}:${v.ref.name}=${v.verdict}`);

test('core/index.js re-exports the whole public API', () => {
  const expected = [
    'normalizeName', 'isValidName', 'squash', 'damerauLevenshtein',
    'tokenize', 'splitCommands', 'parseSpec', 'extractFromCommand',
    'manifestKind', 'extractFromManifest', 'scanText',
    'KNOWN', 'findKnown', 'getPopular', 'createRegistry', 'createFixtureRegistry',
    'judge', 'judgeAll', 'nearestPopular', 'VERDICT_ORDER', 'worstVerdict',
    'formatBlockMessage', 'formatWarnMessage', 'formatTable',
    'inspectCommand', 'inspectText', 'inspectManifest',
  ];
  for (const name of expected) assert.ok(name in banshee, `missing export ${name}`);
});

test('inspectCommand = extract + judgeAll', async () => {
  const vs = await banshee.inspectCommand('pip install huggingface-cli && npm i react expresss', { registry, now: NOW });
  assert.deepEqual(keys(vs), ['pypi:huggingface-cli=PHANTOM', 'npm:react=ALIVE', 'npm:expresss=POSSESSED']);
  assert.match(banshee.formatBlockMessage(vs), /^BANSHEE BLOCKED THIS TOOL CALL/);
  assert.deepEqual(await banshee.inspectCommand('ls -la', { registry, now: NOW }), []);
});

test('inspectCommand passes readFile and cwd through to -r handling', async () => {
  const seen = [];
  const readFile = (p) => (seen.push(p), 'steady-lib\nrequestz\n');
  const vs = await banshee.inspectCommand('pip install -r requirements.txt', { registry, now: NOW, readFile, cwd: '/proj' });
  assert.deepEqual(keys(vs), ['pypi:steady-lib=ALIVE', 'pypi:requestz=RESTLESS']);
  assert.deepEqual(seen, ['requirements.txt']);
});

test('inspectText finds commands in prose and judges them', async () => {
  const text = 'Install it with:\n\n```bash\npip install huggingface-cli\n```\n\nor `npm install expresss`.';
  const vs = await banshee.inspectText(text, { registry, now: NOW });
  assert.deepEqual(keys(vs), ['pypi:huggingface-cli=PHANTOM', 'npm:expresss=POSSESSED']);
});

test('inspectManifest judges each dependency', async () => {
  const pkg = JSON.stringify({ dependencies: { react: '^18', expresss: '1.0.0' }, devDependencies: { 'retired-lib': '*' } });
  const vs = await banshee.inspectManifest('package.json', pkg, { registry, now: NOW });
  assert.deepEqual(keys(vs), ['npm:react=ALIVE', 'npm:expresss=POSSESSED', 'npm:retired-lib=RESTLESS']);
  assert.deepEqual(keys(await banshee.inspectManifest('requirements.txt', 'huggingface-cli\n', { registry, now: NOW })), ['pypi:huggingface-cli=PHANTOM']);
  assert.deepEqual(await banshee.inspectManifest('notes.md', 'npm i x', { registry, now: NOW }), []);
});

test('inspect* calls the registry once per distinct package', async () => {
  const calls = [];
  const counting = { lookup: (eco, name) => (calls.push(`${eco}:${name}`), registry.lookup(eco, name)) };
  await banshee.inspectCommand('npm i expresss && npm i expresss', { registry: counting, now: NOW });
  assert.deepEqual(calls, ['npm:expresss']);
});

test('core/ is isomorphic: no node: imports, process or Buffer', () => {
  const root = new URL('../core/', import.meta.url).pathname;
  const files = [];
  (function walk(dir) {
    for (const f of readdirSync(dir)) {
      const p = join(dir, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (p.endsWith('.js')) files.push(p);
    }
  })(root);
  assert.ok(files.length >= 10);
  for (const f of files) {
    // generated name lists are plain strings; skip them so a package called "process" does not trip the check
    if (/core[\\/]popular[\\/](npm|pypi)\.js$/.test(f)) continue;
    const src = readFileSync(f, 'utf8').replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.ok(!/from\s+['"]node:/.test(src) && !/require\(/.test(src), `${f} imports node:`);
    assert.ok(!/\bprocess\./.test(src), `${f} uses process`);
    assert.ok(!/\bBuffer\b/.test(src), `${f} uses Buffer`);
  }
});
