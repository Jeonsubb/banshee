import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const ext = join(root, 'extension');

test('manifest is MV3 with a module service worker, a content script and icons', () => {
  const m = JSON.parse(readFileSync(join(ext, 'manifest.json'), 'utf8'));
  assert.equal(m.manifest_version, 3);
  assert.equal(m.background.service_worker, 'background.js');
  assert.equal(m.background.type, 'module');
  assert.deepEqual(m.content_scripts[0].js, ['content.js']);
  for (const p of Object.values(m.icons)) assert.ok(existsSync(join(ext, p)), p);
  for (const f of ['background.js', 'handler.js', 'content.js', 'content.css', 'popup.html', 'popup.js', 'core/index.js']) assert.ok(existsSync(join(ext, f)), f);
});

test('content.js is a classic script (no import/export) so Chrome can inject it', () => {
  const src = readFileSync(join(ext, 'content.js'), 'utf8');
  assert.ok(!/^\s*(import|export)\s/m.test(src));
});

test('extension/core is in sync with core/', () => {
  for (const f of ['index.js', 'judge.js', 'registry.js', 'parse-command.js', 'links.js', 'blocklist.js', 'messages.js']) {
    assert.equal(readFileSync(join(ext, 'core', f), 'utf8'), readFileSync(join(root, 'core', f), 'utf8'), `run node scripts/build-extension.mjs (${f})`);
  }
});

test('handler judges packages in an AI answer with a fixture registry', async () => {
  const { handle, setRegistry } = await import('../extension/handler.js');
  const core = await import('../extension/core/index.js');
  setRegistry(core.createFixtureRegistry({}));
  const res = await handle({ type: 'judgePackages', text: 'Run:\n```bash\npip install requests huggingface-cli\n```' });
  assert.equal(res.ok, true);
  const by = Object.fromEntries(res.verdicts.map((v) => [v.name, v]));
  assert.equal(by['requests'].verdict, 'ALIVE');
  assert.equal(by['huggingface-cli'].verdict, 'PHANTOM');
  assert.equal(by['huggingface-cli'].suggestion.name, 'huggingface_hub');
});

test('handler rejects unknown messages without throwing', async () => {
  const { handle } = await import('../extension/handler.js');
  assert.equal((await handle(null)).ok, false);
  assert.equal((await handle({ type: 'nope' })).ok, false);
  assert.equal((await handle({ type: 'ping' })).ok, true);
});

test('handler aligns link verdicts with anchors when the links engine is present', async (t) => {
  const core = await import('../extension/core/index.js');
  if (typeof core.inspectLinks !== 'function') return t.skip('links engine not built yet');
  const { handle, setRegistry } = await import('../extension/handler.js');
  setRegistry(core.createFixtureRegistry({}));
  const anchors = [
    { href: 'https://www.naver.com/', text: 'Naver' },
    { href: 'https://kbstar-secure-login.top/verify', text: '본인 확인' },
  ];
  const res = await handle({ type: 'judgeLinks', anchors });
  assert.equal(res.ok, true);
  assert.equal(res.results.length, 2);
  assert.equal(res.results[0].verdict, 'ALIVE');
  assert.ok(['PHANTOM', 'POSSESSED'].includes(res.results[1].verdict));
});
