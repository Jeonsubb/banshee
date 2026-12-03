import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { accessSync, constants, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BIN = join(ROOT, 'bin', 'banshee.js');

let tmp;
let fixtureFile;
before(() => {
  tmp = mkdtempSync(join(tmpdir(), 'banshee-cli-'));
  fixtureFile = join(tmp, 'registry.json');
  writeFileSync(
    fixtureFile,
    JSON.stringify({
      'npm:expresss': { status: 'found', created: new Date().toISOString(), versions: 1, latest: '1.0.0', description: 'x', weeklyDownloads: 3 },
    }),
  );
});
after(() => rmSync(tmp, { recursive: true, force: true }));

/** Run the CLI with the fixture registry. */
function cli(args, { stdin, env = {} } = {}) {
  return new Promise((done, fail) => {
    const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('BANSHEE_')));
    const child = spawn(process.execPath, [BIN, ...args], { cwd: tmp, env: { ...clean, HOME: tmp, BANSHEE_REGISTRY_FIXTURE: fixtureFile, ...env } });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', fail);
    child.on('close', (code) => done({ code, stdout, stderr }));
    child.stdin.end(stdin ?? '');
  });
}

test('bin/banshee.js is executable and starts with a node shebang', () => {
  accessSync(BIN, constants.X_OK);
  assert.equal(readFileSync(BIN, 'utf8').split('\n')[0], '#!/usr/bin/env node');
});

test('--help prints usage and exits 0; no command and unknown command exit 1 with usage on stderr', async () => {
  const help = await cli(['--help']);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /banshee check/);
  const sub = await cli(['scan', '--help']);
  assert.equal(sub.code, 0);
  const none = await cli([]);
  assert.equal(none.code, 1);
  assert.match(none.stderr, /Usage:/);
  const unknown = await cli(['frobnicate']);
  assert.equal(unknown.code, 1);
  assert.match(unknown.stderr, /unknown command "frobnicate"/);
  assert.equal(unknown.stdout, '');
});

test('check: table output, exit 2 for PHANTOM, 0 for ALIVE', async () => {
  const bad = await cli(['check', 'pip install huggingface-cli requests']);
  assert.equal(bad.code, 2);
  assert.match(bad.stdout, /^VERDICT {2}ECO {3}NAME/);
  assert.match(bad.stdout, /PHANTOM {2}pypi {2}huggingface-cli/);
  assert.match(bad.stdout, /ALIVE {4}pypi {2}requests/);
  const ok = await cli(['check', 'npm', 'install', 'react']);
  assert.equal(ok.code, 0);
});

test('check: arguments are joined, and flags inside the command are left alone', async () => {
  const r = await cli(['check', 'npm', 'install', '--save-dev', 'expresss']);
  assert.equal(r.code, 2);
  assert.match(r.stdout, /POSSESSED {2}npm {2}expresss/);
});

test('check --json prints the verdict array', async () => {
  const r = await cli(['check', '--json', 'pip install huggingface-cli']);
  assert.equal(r.code, 2);
  const out = JSON.parse(r.stdout);
  assert.equal(out.length, 1);
  assert.equal(out[0].verdict, 'PHANTOM');
  assert.equal(out[0].ref.name, 'huggingface-cli');
});

test('check without a command is a usage error', async () => {
  const r = await cli(['check']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /check needs a command/);
});

test('scan: manifests by name, other files as text, missing file is a usage error', async () => {
  writeFileSync(join(tmp, 'requirements.txt'), 'requests\nhuggingface-cli\n');
  const manifest = await cli(['scan', 'requirements.txt']);
  assert.equal(manifest.code, 2);
  assert.match(manifest.stdout, /huggingface-cli/);
  writeFileSync(join(tmp, 'answer.md'), 'Run:\n\n```\nnpm install expresss\n```\n');
  const text = await cli(['scan', 'answer.md', '--json']);
  assert.equal(text.code, 2);
  assert.equal(JSON.parse(text.stdout)[0].ref.name, 'expresss');
  const missing = await cli(['scan', 'nope.json']);
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /cannot read nope\.json/);
  assert.equal((await cli(['scan'])).code, 1);
});

test('text reads stdin; no packages found exits 0', async () => {
  const r = await cli(['text'], { stdin: 'First `pip install huggingface-cli`, then done.' });
  assert.equal(r.code, 2);
  assert.match(r.stdout, /huggingface-cli/);
  const none = await cli(['text'], { stdin: 'nothing to install here' });
  assert.equal(none.code, 0);
  assert.equal(none.stdout, 'no packages found\n');
});

test('a bad fixture path is reported, not thrown as a stack trace', async () => {
  const r = await cli(['check', 'pip install x'], { env: { BANSHEE_REGISTRY_FIXTURE: join(tmp, 'nope.json') } });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /^banshee: /);
});

test('watch rejects a bad port', async () => {
  const r = await cli(['watch', '--port', 'abc']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /invalid port/);
});

test('watch starts on a free port, prints its URL, and serves /api/recent', async () => {
  const child = spawn(process.execPath, [BIN, 'watch', '--port', '0'], { cwd: tmp });
  try {
    const url = await new Promise((resolve, reject) => {
      let out = '';
      child.stdout.on('data', (d) => {
        out += d;
        const m = /Banshee Watch: (http:\/\/[^\s/]+)\/web\//.exec(out);
        if (m) resolve(m[1]);
      });
      child.on('close', () => reject(new Error(`exited early: ${out}`)));
    });
    const res = await fetch(`${url}/api/recent`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), []);
  } finally {
    child.kill('SIGINT');
    await new Promise((r) => child.on('close', r));
  }
});

test('mcp answers initialize over stdio and exits when stdin closes', async () => {
  const r = await cli(['mcp'], { stdin: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) + '\n' });
  assert.equal(r.code, 0);
  const reply = JSON.parse(r.stdout.trim());
  assert.equal(reply.result.serverInfo.name, 'banshee');
});
