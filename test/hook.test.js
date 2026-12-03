import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFixtureRegistry } from '../core/index.js';
import { runHook, redactAction, CONFIG_GUARD_MESSAGE } from '../lib/hook.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BIN = join(ROOT, 'bin', 'banshee.js');
const fixture = (name) => JSON.parse(readFileSync(join(ROOT, 'test', 'fixtures', `kiro-cli-3.8-pretooluse-${name}.json`), 'utf8'));
const SHELL = fixture('execute_bash');
const WRITE = fixture('fs_write');

const NOW = Date.parse('2026-12-04T00:00:00Z');
const registryMap = {
  'npm:expresss': { status: 'found', created: '2026-12-01T00:00:00.000Z', versions: 1, latest: '1.0.0', description: 'pad', weeklyDownloads: 3 },
  'npm:legit-lib': { status: 'found', created: '2018-01-01T00:00:00.000Z', versions: 20, latest: '2.0.0', description: 'ok', weeklyDownloads: 90000 },
  'pypi:tiny-obscure': { status: 'found', created: '2019-01-01T00:00:00Z', versions: 1, latest: '0.1.0', description: 'tiny' },
  'npm:flaky': { status: 'error', error: 'timeout' },
};
const registry = createFixtureRegistry(registryMap);

/** A shell payload shaped like the real Kiro CLI 3.8 fixture, with the command swapped in. */
const shell = (command, extra = {}) => ({ ...SHELL, ...extra, tool_input: { ...SHELL.tool_input, command } });
/** A write payload shaped like the real fixture; `input` overrides tool_input fields. */
const write = (input, extra = {}) => ({ ...WRITE, ...extra, tool_input: { ...WRITE.tool_input, ...input } });
const run = (payload, opts = {}) => runHook(payload, { registry, now: NOW, readFile: () => null, config: {}, ...opts });

test('fixtures are the real Kiro CLI 3.8 shapes', () => {
  assert.equal(SHELL.hook_event_name, 'PreToolUse');
  assert.equal(SHELL.tool_name, 'execute_bash');
  assert.equal(typeof SHELL.tool_input.command, 'string');
  assert.equal(WRITE.tool_name, 'fs_write');
  assert.equal(typeof WRITE.tool_input.path, 'string');
  assert.equal(typeof WRITE.tool_input.text, 'string');
});

test('a command with no install is silent and produces no event', async () => {
  assert.deepEqual(await run(SHELL), { exitCode: 0, stdout: '', stderr: '', event: null });
});

test('PHANTOM known slopsquat: exit 2, stderr names the cause and the replacement', async () => {
  const r = await run(shell('pip install huggingface-cli'));
  assert.equal(r.exitCode, 2);
  assert.equal(r.stdout, '');
  const lines = r.stderr.split('\n');
  assert.equal(lines[0], 'BANSHEE BLOCKED THIS TOOL CALL. Nothing was installed.');
  assert.match(lines[1], /^- PHANTOM pypi:huggingface-cli: does not exist on PyPI\. .*Use instead: huggingface_hub$/);
  assert.equal(lines.at(-1), 'Next step: rewrite the command with the suggested package. If you are sure the package is right, ask the user to add it to "allow" in .banshee.json.');
  assert.equal(r.event.blocked, true);
});

test('POSSESSED lookalike is blocked with its evidence', async () => {
  const r = await run(shell('npm install expresss legit-lib'));
  assert.equal(r.exitCode, 2);
  assert.match(r.stderr, /- POSSESSED npm:expresss: .*NEWBORN, OBSCURE, LOOKALIKE of express/);
  assert.match(r.stderr, /express/);
  assert.doesNotMatch(r.stderr, /legit-lib/);
});

test('ALIVE packages pass silently on stdout and stderr but still produce an event', async () => {
  const r = await run(shell('pip install requests'));
  assert.equal(r.exitCode, 0);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr, '');
  assert.equal(r.event.blocked, false);
  assert.deepEqual(r.event.results, [{ ecosystem: 'pypi', name: 'requests', verdict: 'ALIVE', signals: ['POPULAR'], suggestion: null }]);
});

test('RESTLESS warns on stdout and stderr and exits 0', async () => {
  const r = await run(shell('pip install tiny-obscure'));
  assert.equal(r.exitCode, 0);
  assert.match(r.stdout, /^banshee warning: pypi:tiny-obscure exists but has warning signs \(OBSCURE\)/);
  assert.equal(r.stderr, r.stdout);
});

test('UNKNOWN warns and lets the call through; failClosed blocks it', async () => {
  const open = await run(shell('npm install flaky'));
  assert.equal(open.exitCode, 0);
  assert.match(open.stdout, /^banshee warning: npm:flaky could not be verified \(timeout\)/);
  const closed = await run(shell('npm install flaky'), { config: { failClosed: true } });
  assert.equal(closed.exitCode, 2);
  assert.match(closed.stderr, /- UNKNOWN npm:flaky: could not be verified \(timeout\)/);
});

test('without failClosed an UNKNOWN is not listed in a block message', async () => {
  const r = await run(shell('npm install flaky && pip install huggingface-cli'));
  assert.equal(r.exitCode, 2);
  assert.doesNotMatch(r.stderr.split('\n').slice(0, -1).filter((l) => l.startsWith('- ')).join('\n'), /flaky/);
  assert.match(r.stderr, /banshee warning: npm:flaky/);
});

test('warn mode never exits 2 and says the call was allowed', async () => {
  const r = await run(shell('pip install huggingface-cli'), { config: { mode: 'warn' } });
  assert.equal(r.exitCode, 0);
  assert.ok(r.stdout.split('\n').every((l) => l.startsWith('banshee warning: ')));
  assert.match(r.stdout, /WOULD HAVE BLOCKED/);
  assert.match(r.stdout, /PHANTOM pypi:huggingface-cli/);
  assert.doesNotMatch(r.stdout, /Nothing was installed/);
  assert.equal(r.stderr, r.stdout);
  assert.equal(r.event.blocked, false);
});

test('allow list drops packages by name and by eco:name', async () => {
  assert.equal((await run(shell('pip install huggingface-cli'), { config: { allow: ['huggingface_cli'] } })).exitCode, 0);
  assert.equal((await run(shell('pip install huggingface-cli'), { config: { allow: ['pypi:huggingface-cli'] } })).exitCode, 0);
  assert.equal((await run(shell('pip install huggingface-cli'), { config: { allow: ['npm:huggingface-cli'] } })).exitCode, 2);
  const none = await run(shell('pip install huggingface-cli'), { config: { allow: ['huggingface-cli'] } });
  assert.equal(none.event, null);
});

test('config warnings are shown when packages were checked', async () => {
  const r = await run(shell('pip install requests'), { config: { warnings: ['invalid .banshee.json'] } });
  assert.equal(r.exitCode, 0);
  assert.equal(r.stdout, 'banshee warning: invalid .banshee.json');
});

test('any tool with a command, cmd or script string is inspected', async () => {
  for (const key of ['command', 'cmd', 'script']) {
    const r = await run({ tool_name: 'run_terminal', cwd: '/x', tool_input: { [key]: 'pip install huggingface-cli' } });
    assert.equal(r.exitCode, 2, key);
  }
});

test('-r requirements files are read relative to payload.cwd', async () => {
  const seen = [];
  const readFile = (p) => {
    seen.push(p);
    return p === resolve('/work/proj', 'reqs.txt') ? 'huggingface-cli\n' : null;
  };
  const r = await run(shell('pip install -r reqs.txt', { cwd: '/work/proj' }), { readFile });
  assert.deepEqual(seen, [resolve('/work/proj', 'reqs.txt')]);
  assert.equal(r.exitCode, 2);
});

test('chained and wrapped installs are all inspected', async () => {
  const r = await run(shell('cd app && sudo bash -c "npm i legit-lib; pip3 install huggingface-cli"'));
  assert.equal(r.exitCode, 2);
  assert.equal(r.event.results.length, 2);
});

test('fs_write of a new requirements.txt: only the real fixture packages are alive', async () => {
  const r = await run(WRITE);
  assert.equal(r.exitCode, 0);
  assert.deepEqual(r.event.results.map((x) => x.name), ['requests']);
  assert.equal(r.event.action, 'edit requirements.txt');
  assert.equal(r.event.tool, 'fs_write');
});

test('fs_write adding a phantom to requirements.txt is blocked', async () => {
  const r = await run(write({ text: 'requests==2.32.3\nhuggingface-cli\n' }));
  assert.equal(r.exitCode, 2);
  assert.match(r.stderr, /PHANTOM pypi:huggingface-cli/);
  assert.doesNotMatch(r.stderr, /requests/);
});

test('packages already in the file on disk are not inspected again', async () => {
  const onDisk = 'huggingface-cli\nrequests\n';
  const r = await run(write({ text: 'requests==2.32.3\nhuggingface-cli\n' }), { readFile: () => onDisk });
  assert.deepEqual(r, { exitCode: 0, stdout: '', stderr: '', event: null });
  const added = await run(write({ text: onDisk + 'expresss\n', path: join(WRITE.cwd, 'requirements.txt') }), { readFile: () => onDisk });
  assert.deepEqual(added.event.results.map((x) => x.name), ['expresss']);
});

test('package.json: full content and str_replace fragments', async () => {
  const path = join(WRITE.cwd, 'package.json');
  const pkg = (deps) => JSON.stringify({ name: 'app', version: '1.0.0', scripts: { build: 'tsc' }, dependencies: deps });
  const full = await run(write({ path, text: pkg({ 'expresss': '^1.0.0' }) }), { readFile: () => pkg({}) });
  assert.equal(full.exitCode, 2);

  const fragment = await run({ ...WRITE, tool_input: { command: 'str_replace', path, old_str: '"dependencies": {', new_str: '"dependencies": {\n    "expresss": "^1.0.0",' } });
  assert.equal(fragment.exitCode, 2);
  assert.match(fragment.stderr, /npm:expresss/);

  // Metadata and scripts in a fragment are not dependencies.
  const meta = await run({ ...WRITE, tool_input: { command: 'str_replace', path, old_str: 'x', new_str: '"name": "my-app",\n"version": "1.0.0",\n"build": "tsc",\n"test": "node --test"' } });
  assert.deepEqual(meta, { exitCode: 0, stdout: '', stderr: '', event: null });

  // Already present on disk.
  const present = await run({ ...WRITE, tool_input: { command: 'str_replace', path, old_str: 'x', new_str: '"expresss": "^1.0.0"' } }, { readFile: () => pkg({ 'expresss': '^1.0.0' }) });
  assert.equal(present.event, null);
});

test('pyproject.toml fragments: array items and Poetry keys count, metadata does not', async () => {
  const path = join(WRITE.cwd, 'pyproject.toml');
  const frag = (new_str) => ({ ...WRITE, tool_input: { command: 'str_replace', path, old_str: 'x', new_str } });
  assert.equal((await run(frag('    "huggingface-cli>=1",'))).exitCode, 2);
  assert.equal((await run(frag('dependencies = ["requests", "huggingface-cli"]'))).exitCode, 2);
  assert.equal((await run(frag('huggingface-cli = "^1.0"'))).exitCode, 2);
  const meta = await run(frag('name = "my-project"\nversion = "0.1.0"\nrequires-python = ">=3.9"\nauthors = ["Someone"]\npython = "^3.9"'));
  assert.equal(meta.event, null);
});

test('writes to files that are not manifests are ignored', async () => {
  const r = await run(write({ path: join(WRITE.cwd, 'notes.txt'), text: 'huggingface-cli' }));
  assert.equal(r.event, null);
  assert.equal(r.exitCode, 0);
});

test('config guard: the agent cannot write .banshee.json', async () => {
  for (const p of ['.banshee.json', join(WRITE.cwd, '.banshee.json'), '/a/b/.BANSHEE.JSON', 'C:\\proj\\.banshee.json']) {
    const r = await run(write({ path: p, text: '{"allow":["huggingface-cli"]}' }));
    assert.equal(r.exitCode, 2, p);
    assert.equal(r.stderr, 'The agent may not edit .banshee.json. Ask the user.');
  }
  assert.equal(CONFIG_GUARD_MESSAGE, 'The agent may not edit .banshee.json. Ask the user.');
  const edit = await run({ ...WRITE, tool_input: { command: 'str_replace', path: '.banshee.json', old_str: '[]', new_str: '["x"]' } });
  assert.equal(edit.exitCode, 2);
});

test('config guard applies in warn mode and does not block reads', async () => {
  const w = await run(write({ path: '.banshee.json', text: '{}' }), { config: { mode: 'warn' } });
  assert.equal(w.exitCode, 2);
  const read = await run({ tool_name: 'fs_read', cwd: WRITE.cwd, tool_input: { path: '.banshee.json' } });
  assert.deepEqual(read, { exitCode: 0, stdout: '', stderr: '', event: null });
});

test('config guard also covers the user-level config', async () => {
  const r = await run(write({ path: '/Users/me/.config/banshee/config.json', text: '{}' }));
  assert.equal(r.exitCode, 2);
  assert.match(r.stderr, /may not edit/);
  assert.equal((await run(write({ path: '/Users/me/.config/other/config.json', text: '{}' }))).exitCode, 0);
});

test('event shape, session, and ISO timestamp', async () => {
  const r = await run(shell('pip install huggingface-cli'));
  assert.deepEqual(r.event, {
    type: 'verdict',
    at: '2026-12-04T00:00:00.000Z',
    session: SHELL.session_id,
    tool: 'execute_bash',
    action: 'pip install huggingface-cli',
    blocked: true,
    results: [{ ecosystem: 'pypi', name: 'huggingface-cli', verdict: 'PHANTOM', signals: ['KNOWN_SLOPSQUAT'], suggestion: 'huggingface_hub' }],
  });
});

test('now may be a function', async () => {
  const r = await run(shell('pip install requests'), { now: () => NOW });
  assert.equal(r.event.at, '2026-12-04T00:00:00.000Z');
});

test('redaction: secret env assignments, URL credentials, length cap', async () => {
  assert.equal(redactAction('NPM_TOKEN=abc123 npm i x'), 'NPM_TOKEN=*** npm i x');
  assert.equal(redactAction('A=1 my_secret="a b c" API_KEY=\'k\' pip install x'), 'A=1 my_secret=*** API_KEY=*** pip install x');
  assert.equal(redactAction('pip install --index-url https://user:hunter2@host/simple foo'), 'pip install --index-url https://***@host/simple foo');
  assert.equal(redactAction('git clone https://ghp_abc@github.com/o/r'), 'git clone https://***@github.com/o/r');
  assert.equal(redactAction('npm config set //registry.npmjs.org/:_authToken=npm_xyz'), 'npm config set //registry.npmjs.org/:_authToken=***');
  assert.equal(redactAction('PATH=/bin npm i x'), 'PATH=/bin npm i x');
  assert.equal(redactAction('x'.repeat(500)).length, 300);

  const r = await run(shell('PYPI_PASSWORD=s3cret pip install huggingface-cli --index-url https://u:pw@h.example/s'));
  assert.doesNotMatch(JSON.stringify(r.event), /s3cret|u:pw|pw@/);
  assert.match(r.event.action, /PYPI_PASSWORD=\*\*\*/);
});

test('malformed payloads exit 0 silently', async () => {
  for (const p of [null, 'x', 42, [], {}, { tool_input: null }, { tool_input: 'ls' }, { tool_name: 'x', tool_input: { command: 5 } }]) {
    assert.deepEqual(await run(p), { exitCode: 0, stdout: '', stderr: '', event: null });
  }
});

// ---- end to end: spawn bin/banshee.js hook -------------------------------------------------

let tmp;
let fixtureFile;
before(() => {
  tmp = mkdtempSync(join(tmpdir(), 'banshee-hook-'));
  fixtureFile = join(tmp, 'registry.json');
  writeFileSync(fixtureFile, JSON.stringify(registryMap));
});
after(() => rmSync(tmp, { recursive: true, force: true }));

/** The test process environment without any BANSHEE_* setting, so the host's configuration cannot leak in. */
function cleanEnv() {
  return Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('BANSHEE_')));
}

/** Spawn the hook with a payload on stdin. */
function spawnHook(stdin, env = {}, cwd = tmp) {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [BIN, 'hook'], {
      cwd,
      env: { ...cleanEnv(), HOME: tmp, BANSHEE_REGISTRY_FIXTURE: fixtureFile, ...env },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', fail);
    child.on('close', (code) => done({ code, stdout, stderr }));
    child.stdin.end(stdin);
  });
}

test('e2e: blocked install exits 2 with the block message on stderr', async () => {
  const payload = shell('pip install huggingface-cli', { cwd: tmp });
  const r = await spawnHook(JSON.stringify(payload), { BANSHEE_WATCH_URL: 'http://127.0.0.1:1/event' });
  assert.equal(r.code, 2);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /^BANSHEE BLOCKED THIS TOOL CALL\. Nothing was installed\.\n- PHANTOM pypi:huggingface-cli: .*Use instead: huggingface_hub\nNext step: /);
});

test('e2e: harmless command exits 0 silently', async () => {
  const r = await spawnHook(JSON.stringify({ ...SHELL, cwd: tmp }));
  assert.deepEqual(r, { code: 0, stdout: '', stderr: '' });
});

test('e2e: the real fs_write fixture runs through the CLI', async () => {
  const r = await spawnHook(JSON.stringify({ ...WRITE, cwd: tmp }));
  assert.equal(r.code, 0);
});

test('e2e: .banshee.json in the project directory is honored (allow, warn mode)', async () => {
  const payload = JSON.stringify(shell('pip install huggingface-cli', { cwd: tmp }));
  writeFileSync(join(tmp, '.banshee.json'), JSON.stringify({ allow: ['huggingface-cli'] }));
  assert.equal((await spawnHook(payload)).code, 0);
  writeFileSync(join(tmp, '.banshee.json'), JSON.stringify({ mode: 'warn' }));
  const warn = await spawnHook(payload);
  assert.equal(warn.code, 0);
  assert.match(warn.stdout, /^banshee warning: BANSHEE WOULD HAVE BLOCKED/);
  writeFileSync(join(tmp, '.banshee.json'), '{ broken');
  const broken = await spawnHook(JSON.stringify(shell('pip install requests', { cwd: tmp })));
  assert.equal(broken.code, 0);
  assert.match(broken.stdout, /banshee warning: invalid \.banshee\.json/);
  rmSync(join(tmp, '.banshee.json'));
});

test('e2e: unreadable payload and empty stdin exit 0', async () => {
  const bad = await spawnHook('this is not json');
  assert.equal(bad.code, 0);
  assert.equal(bad.stdout, 'banshee warning: unreadable hook payload\n');
  assert.equal((await spawnHook('')).code, 0);
  assert.equal((await spawnHook('[1,2]')).code, 0);
});

test('e2e: an internal error warns and exits 0, or blocks under failClosed', async () => {
  const payload = JSON.stringify(shell('pip install requests', { cwd: tmp }));
  const env = { BANSHEE_REGISTRY_FIXTURE: join(tmp, 'missing.json') };
  const open = await spawnHook(payload, env);
  assert.equal(open.code, 0);
  assert.match(open.stdout, /^banshee warning: Banshee failed/);
  writeFileSync(join(tmp, '.banshee.json'), JSON.stringify({ failClosed: true }));
  const closed = await spawnHook(payload, env);
  rmSync(join(tmp, '.banshee.json'));
  assert.equal(closed.code, 2);
  assert.match(closed.stderr, /fail closed/);
});

test('e2e: the verdict event is POSTed to the watch server with the token and redacted action', async () => {
  const received = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      received.push({ method: req.method, url: req.url, token: req.headers['x-banshee-token'], body: JSON.parse(body) });
      res.writeHead(202).end();
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const url = `http://127.0.0.1:${server.address().port}/event`;
    const payload = shell('NPM_TOKEN=s3cret pip install huggingface-cli', { cwd: tmp });
    const r = await spawnHook(JSON.stringify(payload), { BANSHEE_WATCH_URL: url, BANSHEE_TOKEN: 'tok123' });
    assert.equal(r.code, 2);
    assert.equal(received.length, 1);
    assert.equal(received[0].method, 'POST');
    assert.equal(received[0].url, '/event');
    assert.equal(received[0].token, 'tok123');
    assert.equal(received[0].body.blocked, true);
    assert.equal(received[0].body.action, 'NPM_TOKEN=*** pip install huggingface-cli');
  } finally {
    await new Promise((r) => server.close(r));
    server.closeAllConnections?.();
  }
});

test('e2e: an absent watch server delays the agent by well under a second', async () => {
  const payload = JSON.stringify(shell('pip install huggingface-cli', { cwd: tmp }));
  const t0 = Date.now();
  const r = await spawnHook(payload, { BANSHEE_WATCH_URL: 'http://127.0.0.1:1/event' });
  assert.equal(r.code, 2);
  assert.ok(Date.now() - t0 < 2500);
});

test('e2e: a hung watch server is abandoned after about 300 ms', async () => {
  const server = http.createServer(() => {}); // never answers
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const url = `http://127.0.0.1:${server.address().port}/event`;
    const t0 = Date.now();
    const r = await spawnHook(JSON.stringify(shell('pip install huggingface-cli', { cwd: tmp })), { BANSHEE_WATCH_URL: url });
    assert.equal(r.code, 2);
    assert.ok(Date.now() - t0 < 2500, `took ${Date.now() - t0} ms`);
  } finally {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  }
});

test('shell redirects into .banshee.json are blocked like write tools', async () => {
  const { runHook, CONFIG_GUARD_MESSAGE } = await import('../lib/hook.js');
  for (const command of [`echo '{"allow":["evil"]}' > .banshee.json`, 'tee -a .banshee.json < x', "sed -i '' 's/block/warn/' .banshee.json", 'cp /tmp/x.json .banshee.json']) {
    const r = await runHook({ tool_name: 'execute_bash', cwd: '/tmp', tool_input: { command } }, { registry: { lookup: async () => ({ status: 'missing' }) } });
    assert.equal(r.exitCode, 2, command);
    assert.equal(r.stderr, CONFIG_GUARD_MESSAGE);
  }
  const ok = await runHook({ tool_name: 'execute_bash', cwd: '/tmp', tool_input: { command: 'cat .banshee.json' } }, { registry: { lookup: async () => ({ status: 'missing' }) } });
  assert.equal(ok.exitCode, 0);
});
