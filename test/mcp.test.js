import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = "import('./mcp/server.js').then(m=>m.startMcp())";
const WAIT_MS = 15 * 60 * 1000;

let tmp;
let fixtureFile;

/** core/ is written by another session. Poll until the whole module graph loads. */
async function waitForCore() {
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    if (existsSync(join(ROOT, 'core/index.js')) && existsSync(join(ROOT, 'mcp/server.js'))) {
      const probe = spawnSync(process.execPath, ['--input-type=module', '-e', "await import('./mcp/server.js')"], { cwd: ROOT, encoding: 'utf8' });
      if (probe.status === 0) return;
      if (Date.now() > deadline) throw new Error(`core/ never became loadable: ${probe.stderr}`);
    } else if (Date.now() > deadline) {
      throw new Error('core/index.js did not appear within 15 minutes');
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
}

before(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'banshee-mcp-'));
  // Own fixture so the assertions do not depend on the shared test/fixtures/registry.json contents.
  // Keys that are absent resolve to "missing".
  fixtureFile = join(tmp, 'registry.json');
  writeFileSync(
    fixtureFile,
    JSON.stringify({
      'npm:left-padd': {
        status: 'found', exists: true, created: new Date().toISOString(), versions: 1, latest: '1.0.0',
        deprecated: false, description: 'pad strings', weeklyDownloads: 3,
      },
    }),
  );
  await waitForCore();
}, { timeout: WAIT_MS + 60_000 });

after(() => {
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

function startClient() {
  const child = spawn(process.execPath, ['--input-type=module', '-e', ENTRY], {
    cwd: ROOT,
    env: { ...process.env, BANSHEE_REGISTRY_FIXTURE: fixtureFile },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let out = '';
  let err = '';
  const lines = [];
  const waiters = [];
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (d) => (err += d));
  child.stdout.on('data', (d) => {
    out += d;
    let i;
    while ((i = out.indexOf('\n')) >= 0) {
      const line = out.slice(0, i);
      out = out.slice(i + 1);
      lines.push(line);
      for (const w of waiters.splice(0)) w();
    }
  });
  const nextLine = async () => {
    const deadline = Date.now() + 20_000;
    while (lines.length === 0) {
      if (Date.now() > deadline) throw new Error(`no response from server. stderr: ${err}`);
      await new Promise((r) => {
        waiters.push(r);
        setTimeout(r, 200);
      });
    }
    return lines.shift();
  };
  return {
    child,
    send: (obj) => child.stdin.write((typeof obj === 'string' ? obj : JSON.stringify(obj)) + '\n'),
    async request(obj) {
      this.send(obj);
      return JSON.parse(await nextLine());
    },
    nextLine,
    stderr: () => err,
    async close() {
      child.stdin.end();
      await new Promise((r) => child.once('close', r));
    },
  };
}

const call = (id, name, args) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });

test('initialize, ping and tools/list', async () => {
  const c = startClient();
  try {
    const init = await c.request({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {} } });
    assert.equal(init.id, 1);
    assert.equal(init.result.protocolVersion, '2025-03-26');
    assert.deepEqual(init.result.capabilities, { tools: {} });
    assert.equal(init.result.serverInfo.name, 'banshee');

    const init2 = await c.request({ jsonrpc: '2.0', id: 2, method: 'initialize', params: {} });
    assert.equal(init2.result.protocolVersion, '2025-06-18');

    // A notification gets no response: the next line must answer the ping, not the notification.
    c.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    const ping = await c.request({ jsonrpc: '2.0', id: 3, method: 'ping' });
    assert.deepEqual(ping, { jsonrpc: '2.0', id: 3, result: {} });

    const list = await c.request({ jsonrpc: '2.0', id: 4, method: 'tools/list' });
    const tools = Object.fromEntries(list.result.tools.map((t) => [t.name, t]));
    assert.deepEqual(Object.keys(tools).sort(), ['inspect_links', 'inspect_packages', 'scan_text']);
    const ip = tools.inspect_packages.inputSchema.properties;
    assert.deepEqual(ip.ecosystem.enum, ['npm', 'pypi']);
    assert.equal(ip.names.minItems, 1);
    assert.equal(ip.names.maxItems, 50);
    assert.equal(tools.scan_text.inputSchema.properties.text.maxLength, 100000);
    const il = tools.inspect_links.inputSchema.properties;
    assert.equal(il.text.maxLength, 100000);
    assert.equal(il.urls.maxItems, 50);
    assert.equal(tools.inspect_links.inputSchema.required, undefined);
  } finally {
    await c.close();
  }
});

test('tools/call inspect_packages: known phantom, popular, lookalike', async () => {
  const c = startClient();
  try {
    const res = await c.request(call(10, 'inspect_packages', { ecosystem: 'pypi', names: ['huggingface-cli', 'requests'] }));
    assert.equal(res.result.isError, false);
    const { worst, results } = res.result.structuredContent;
    assert.equal(worst, 'PHANTOM');
    const byName = Object.fromEntries(results.map((v) => [v.ref.name, v]));
    assert.equal(byName['huggingface-cli'].verdict, 'PHANTOM');
    assert.equal(byName['huggingface-cli'].suggestion.name, 'huggingface_hub');
    assert.equal(byName.requests.verdict, 'ALIVE');
    const text = res.result.content[0].text;
    assert.equal(res.result.content[0].type, 'text');
    assert.match(text, /BANSHEE BLOCKED/);
    assert.match(text, /huggingface_hub/);

    const npm = await c.request(call(11, 'inspect_packages', { ecosystem: 'npm', names: ['left-padd', 'lodash'] }));
    assert.equal(npm.result.structuredContent.worst, 'POSSESSED');
    const verdicts = Object.fromEntries(npm.result.structuredContent.results.map((v) => [v.ref.name, v.verdict]));
    assert.deepEqual(verdicts, { 'left-padd': 'POSSESSED', lodash: 'ALIVE' });
  } finally {
    await c.close();
  }
});

test('tools/call inspect_packages: all clear has no block message', async () => {
  const c = startClient();
  try {
    const res = await c.request(call(12, 'inspect_packages', { ecosystem: 'npm', names: ['React', 'lodash'] }));
    assert.equal(res.result.isError, false);
    assert.equal(res.result.structuredContent.worst, 'ALIVE');
    assert.equal(res.result.structuredContent.results.length, 2);
    assert.doesNotMatch(res.result.content[0].text, /BANSHEE BLOCKED/);
  } finally {
    await c.close();
  }
});

test('tools/call scan_text finds installs in an AI-style answer', async () => {
  const c = startClient();
  try {
    const text = 'Install the CLI first:\n\n```bash\npip install huggingface-cli\nnpm install lodash\n```\n\nThen run `npx jscodeshift --help`.';
    const res = await c.request(call(20, 'scan_text', { text }));
    assert.equal(res.result.isError, false);
    assert.equal(res.result.structuredContent.worst, 'PHANTOM');
    const names = res.result.structuredContent.results.map((v) => v.ref.name);
    assert.ok(names.includes('huggingface-cli'));
    assert.ok(names.includes('lodash'));
    assert.match(res.result.content[0].text, /huggingface-cli/);

    const none = await c.request(call(21, 'scan_text', { text: 'Nothing to install here.' }));
    assert.equal(none.result.isError, false);
    assert.equal(none.result.structuredContent.worst, 'ALIVE');
    assert.deepEqual(none.result.structuredContent.results, []);
  } finally {
    await c.close();
  }
});

test('tools/call inspect_links: one line per domain, from urls and from text', async () => {
  const c = startClient();
  try {
    const res = await c.request(call(60, 'inspect_links', { urls: ['https://github-cli-releases.top/install.sh', 'https://github.com/o/r', 'http://localhost:3000/x', 'not a url'] }));
    assert.equal(res.result.isError, false);
    const { worst, links, skipped } = res.result.structuredContent;
    assert.equal(worst, 'PHANTOM');
    assert.equal(skipped, 0);
    assert.deepEqual(links.map((l) => [l.host, l.verdict]), [['github-cli-releases.top', 'PHANTOM'], ['github.com', 'ALIVE'], ['', 'UNKNOWN']]);
    assert.equal(links[0].url, 'https://github-cli-releases.top/install.sh');
    assert.match(links[0].line, /^PHANTOM github-cli-releases\.top: looks like GitHub and is not registered, so anyone can register it .*Official site: github\.com$/);
    assert.equal(links[1].line, 'ALIVE github.com');
    assert.match(links[2].line, /^UNKNOWN not a url: is not a valid web link\.$/);
    assert.equal(res.result.content[0].text, links.map((l) => l.line).join('\n'));

    const fromText = await c.request(call(61, 'inspect_links', { text: 'Download it at https://github-cli-releases.top/install.sh, or from github.com/o/r.' }));
    assert.deepEqual(fromText.result.structuredContent.links.map((l) => l.verdict), ['PHANTOM', 'ALIVE']);

    const none = await c.request(call(62, 'inspect_links', { text: 'no links here' }));
    assert.equal(none.result.isError, false);
    assert.equal(none.result.content[0].text, 'No web links found.');
    assert.deepEqual(none.result.structuredContent.links, []);
  } finally {
    await c.close();
  }
});

test('tools/call inspect_links: at most 20 domains are checked, and bad arguments are tool errors', async () => {
  const c = startClient();
  try {
    const urls = Array.from({ length: 25 }, (_, i) => `https://zz-site-${i}.net/`);
    const res = await c.request(call(63, 'inspect_links', { urls }));
    assert.equal(res.result.structuredContent.links.length, 20);
    assert.equal(res.result.structuredContent.skipped, 5);
    assert.match(res.result.content[0].text, /\n5 more domains not checked \(the limit is 20\)\.$/);

    for (const [id, args] of [[64, {}], [65, { urls: [] }], [66, { urls: [1] }], [67, { text: 5 }], [68, 'x'], [69, { urls: Array(51).fill('https://a.net') }]]) {
      const bad = await c.request(call(id, 'inspect_links', args));
      assert.equal(bad.result.isError, true, JSON.stringify(args));
      assert.equal(bad.error, undefined);
    }
  } finally {
    await c.close();
  }
});

test('invalid arguments return isError, not a JSON-RPC error', async () => {
  const c = startClient();
  try {
    const bad = [
      call(30, 'inspect_packages', { ecosystem: 'cargo', names: ['x'] }),
      call(31, 'inspect_packages', { ecosystem: 'npm', names: [] }),
      call(32, 'inspect_packages', { ecosystem: 'npm', names: Array.from({ length: 51 }, (_, i) => `pkg${i}`) }),
      call(33, 'inspect_packages', { ecosystem: 'npm', names: [42] }),
      call(34, 'inspect_packages', { ecosystem: 'npm', names: ['has space'] }),
      call(35, 'inspect_packages', {}),
      call(36, 'scan_text', { text: 5 }),
      call(37, 'scan_text', { text: 'x'.repeat(100001) }),
    ];
    for (const req of bad) {
      const res = await c.request(req);
      assert.equal(res.id, req.id);
      assert.equal(res.error, undefined, `request ${req.id}`);
      assert.equal(res.result.isError, true, `request ${req.id}`);
      assert.equal(res.result.content[0].type, 'text');
      assert.ok(res.result.content[0].text.length > 0);
    }
  } finally {
    await c.close();
  }
});

test('JSON-RPC errors: unknown tool, unknown method, parse error, invalid request', async () => {
  const c = startClient();
  try {
    const tool = await c.request(call(40, 'nope', {}));
    assert.equal(tool.error.code, -32602);
    assert.equal(tool.id, 40);

    const method = await c.request({ jsonrpc: '2.0', id: 41, method: 'resources/list' });
    assert.equal(method.error.code, -32601);

    const parse = await c.request('{not json');
    assert.equal(parse.error.code, -32700);
    assert.equal(parse.id, null);

    const invalid = await c.request('[1,2]');
    assert.equal(invalid.error.code, -32600);

    // Unknown notification: silent. The server still answers afterwards.
    c.send({ jsonrpc: '2.0', method: 'whatever' });
    const ping = await c.request({ jsonrpc: '2.0', id: 42, method: 'ping' });
    assert.equal(ping.id, 42);
  } finally {
    await c.close();
  }
});

test('stdout carries only JSON-RPC lines and the process exits when stdin closes', async () => {
  const c = startClient();
  c.send({ jsonrpc: '2.0', id: 1, method: 'ping' });
  const line = await c.nextLine();
  assert.doesNotThrow(() => JSON.parse(line));
  await c.close();
  assert.equal(c.child.exitCode, 0, c.stderr());
});
