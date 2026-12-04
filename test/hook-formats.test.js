import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import fc from 'fast-check';
import { createFixtureRegistry } from '../core/index.js';
import { runHook } from '../lib/hook.js';
import { detectFormat, toKiroPayload, renderResult } from '../lib/hook-formats.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BIN = join(ROOT, 'bin', 'banshee.js');
const fixture = (name) => JSON.parse(readFileSync(join(ROOT, 'test', 'fixtures', `${name}.json`), 'utf8'));
const KIRO_SHELL = fixture('kiro-cli-3.8-pretooluse-execute_bash');
const KIRO_WRITE = fixture('kiro-cli-3.8-pretooluse-fs_write');
const CLAUDE_BASH = fixture('claude-code-pretooluse-bash');
const CLAUDE_WRITE = fixture('claude-code-pretooluse-write');
const CLAUDE_MULTI = fixture('claude-code-pretooluse-multiedit');
const CURSOR = fixture('cursor-beforeshellexecution');

const NOW = Date.parse('2026-12-04T00:00:00Z');
const registry = createFixtureRegistry({
  'npm:legit-lib': { status: 'found', created: '2018-01-01T00:00:00.000Z', versions: 20, latest: '2.0.0', description: 'ok', weeklyDownloads: 90000 },
});
const run = (payload, format, opts = {}) => runHook(toKiroPayload(payload, format), { registry, now: NOW, readFile: () => null, config: {}, ...opts });

// ---------------------------------------------------------------------------
// detectFormat

test('detectFormat: Kiro, Claude Code and Cursor fixtures', () => {
  assert.equal(detectFormat(KIRO_SHELL), 'kiro');
  assert.equal(detectFormat(KIRO_WRITE), 'kiro');
  assert.equal(detectFormat(CLAUDE_BASH), 'claude');
  assert.equal(detectFormat(CLAUDE_WRITE), 'claude');
  assert.equal(detectFormat(CLAUDE_MULTI), 'claude');
  assert.equal(detectFormat(CURSOR), 'cursor');
});

test('detectFormat: the documented triggers', () => {
  assert.equal(detectFormat({ hook_event_name: 'beforeShellExecution' }), 'cursor');
  assert.equal(detectFormat({ command: 'ls' }), 'cursor');
  assert.equal(detectFormat({ command: 'ls', tool_input: { command: 'ls' } }), 'kiro');
  assert.equal(detectFormat({ tool_name: 'Bash', tool_input: { command: 'ls' } }), 'claude');
  assert.equal(detectFormat({ tool_name: 'NotebookEdit', tool_input: {} }), 'claude');
  assert.equal(detectFormat({ tool_name: 'Read', transcript_path: '/t.jsonl', tool_input: { file_path: '/a' } }), 'claude');
  assert.equal(detectFormat({ tool_name: 'Bash' }), 'kiro', 'a Claude tool name without tool_input is not enough');
  assert.equal(detectFormat({ tool_name: 'execute_bash', tool_input: { command: 'ls' } }), 'kiro');
  for (const junk of [null, undefined, 3, 'x', [], {}]) assert.equal(detectFormat(junk), 'kiro');
});

test('property: detectFormat never throws and always names one of the three formats', () => {
  fc.assert(
    fc.property(fc.anything(), (v) => {
      assert.ok(['kiro', 'claude', 'cursor'].includes(detectFormat(v)));
    }),
  );
});

// ---------------------------------------------------------------------------
// toKiroPayload

test('toKiroPayload: kiro is unchanged, claude Bash/Write keep their shape', () => {
  assert.equal(toKiroPayload(KIRO_SHELL, 'kiro'), KIRO_SHELL);
  assert.equal(toKiroPayload(CLAUDE_BASH, 'claude').tool_input.command, 'pip install huggingface-cli');
  const w = toKiroPayload(CLAUDE_WRITE, 'claude');
  assert.equal(w.tool_input.file_path, '/Users/dev/demo/requirements.txt');
  assert.equal(w.tool_input.content, 'huggingface-cli==1.0\n');
});

test('toKiroPayload: MultiEdit becomes one fragment of all new_string values joined with newlines', () => {
  const m = toKiroPayload(CLAUDE_MULTI, 'claude');
  assert.equal(m.tool_input.new_string, 'requests==2.32.3\nhuggingface-cli==1.0\nflask\nlegit-lib');
  assert.equal(m.tool_input.file_path, '/Users/dev/demo/requirements.txt');
  assert.equal('edits' in m.tool_input, false);
  assert.equal(m.tool_name, 'MultiEdit');
  assert.ok(Array.isArray(CLAUDE_MULTI.tool_input.edits), 'the input payload is not mutated');
});

test('toKiroPayload: Cursor command becomes an execute_bash call with its cwd and conversation', () => {
  assert.deepEqual(toKiroPayload(CURSOR, 'cursor'), {
    session_id: '9b7e1c2a-5d3f-4a60-8c1e-0f4d2a6b7c88',
    hook_event_name: 'PreToolUse',
    cwd: '/Users/dev/demo',
    tool_name: 'execute_bash',
    tool_input: { command: 'pip install huggingface-cli' },
  });
  assert.equal(toKiroPayload({ command: 'ls', workspace_roots: ['/w'] }, 'cursor').cwd, '/w');
  assert.equal('cwd' in toKiroPayload({ command: 'ls' }, 'cursor'), false);
});

test('toKiroPayload: non-objects and odd inputs do not throw', () => {
  assert.equal(toKiroPayload(null, 'claude'), null);
  assert.equal(toKiroPayload('x', 'cursor'), 'x');
  const m = toKiroPayload({ tool_name: 'MultiEdit', tool_input: { file_path: 'a', edits: [null, { new_string: 3 }, { new_string: 'x' }] } }, 'claude');
  assert.equal(m.tool_input.new_string, '\n\nx');
});

test('property: MultiEdit fragment contains every new_string in order', () => {
  fc.assert(
    fc.property(fc.array(fc.string(), { maxLength: 6 }), (parts) => {
      const p = { tool_name: 'MultiEdit', tool_input: { file_path: 'requirements.txt', edits: parts.map((s) => ({ old_string: 'o', new_string: s })) } };
      assert.equal(toKiroPayload(p, 'claude').tool_input.new_string, parts.join('\n'));
    }),
  );
});

// ---------------------------------------------------------------------------
// renderResult

const BLOCK = [
  'BANSHEE BLOCKED THIS TOOL CALL. Nothing was installed.',
  '- PHANTOM pypi:huggingface-cli: does not exist on PyPI. Use instead: huggingface_hub',
  'Next step: rewrite the command with the suggested package.',
].join('\n');

test('renderResult: kiro and claude pass exit code, stdout and stderr through', () => {
  for (const f of ['kiro', 'claude']) {
    assert.deepEqual(renderResult({ exitCode: 2, stdout: '', stderr: BLOCK, event: { x: 1 } }, f), { exitCode: 2, stdout: '', stderr: BLOCK });
    assert.deepEqual(renderResult({ exitCode: 0, stdout: 'w', stderr: 'w' }, f), { exitCode: 0, stdout: 'w', stderr: 'w' });
  }
});

test('renderResult: cursor deny carries the short and the full message, exit 0, empty stderr', () => {
  const r = renderResult({ exitCode: 2, stdout: '', stderr: BLOCK }, 'cursor');
  assert.equal(r.exitCode, 0);
  assert.equal(r.stderr, '');
  const out = JSON.parse(r.stdout);
  assert.deepEqual(Object.keys(out), ['permission', 'user_message', 'agent_message']);
  assert.equal(out.permission, 'deny');
  assert.equal(out.agent_message, BLOCK);
  assert.equal(out.user_message, 'BANSHEE BLOCKED THIS TOOL CALL. Nothing was installed.\n- PHANTOM pypi:huggingface-cli: does not exist on PyPI. Use instead: huggingface_hub');
});

test('renderResult: cursor warnings allow the call and go in agent_message', () => {
  const warning = 'banshee warning: npm:foo exists but has warning signs (NEWBORN). Check it before relying on it.';
  const out = JSON.parse(renderResult({ exitCode: 0, stdout: warning, stderr: warning }, 'cursor').stdout);
  assert.equal(out.permission, 'allow');
  assert.equal(out.agent_message, warning);
  const silent = JSON.parse(renderResult({ exitCode: 0, stdout: '', stderr: '' }, 'cursor').stdout);
  assert.deepEqual(silent, { permission: 'allow', user_message: '', agent_message: '' });
});

// ---------------------------------------------------------------------------
// runHook through each format

test('claude Bash: a known slopsquat blocks with exit 2 and the replacement', async () => {
  const r = await run(CLAUDE_BASH, 'claude');
  assert.equal(r.exitCode, 2);
  assert.match(r.stderr, /- PHANTOM pypi:huggingface-cli: .*Use instead: huggingface_hub/);
  assert.equal(renderResult(r, 'claude').exitCode, 2);
});

test('claude Bash: a clean command is silent', async () => {
  const r = await run({ ...CLAUDE_BASH, tool_input: { command: 'npm install legit-lib' } }, 'claude');
  assert.deepEqual({ exitCode: r.exitCode, stderr: r.stderr }, { exitCode: 0, stderr: '' });
});

test('claude Write: a new phantom dependency in requirements.txt blocks; a clean one passes', async () => {
  const bad = await run(CLAUDE_WRITE, 'claude');
  assert.equal(bad.exitCode, 2);
  assert.match(bad.stderr, /huggingface-cli/);
  const good = await run({ ...CLAUDE_WRITE, tool_input: { file_path: CLAUDE_WRITE.tool_input.file_path, content: 'requests==2.32.3\n' } }, 'claude', {
    registry: createFixtureRegistry({ 'pypi:requests': { status: 'found', created: '2012-01-01T00:00:00Z', versions: 80, latest: '2.32.3', description: 'ok' } }),
  });
  assert.equal(good.exitCode, 0);
});

test('claude Edit: new_string with a phantom dependency blocks', async () => {
  const r = await run(
    { ...CLAUDE_WRITE, tool_name: 'Edit', tool_input: { file_path: '/Users/dev/demo/requirements.txt', old_string: 'x', new_string: 'huggingface-cli==1.0' } },
    'claude',
  );
  assert.equal(r.exitCode, 2);
});

test('claude MultiEdit: the phantom in the second edit is found, and the file lines already on disk are not re-judged', async () => {
  const r = await run(CLAUDE_MULTI, 'claude');
  assert.equal(r.exitCode, 2);
  assert.match(r.stderr, /pypi:huggingface-cli/);
  const onDisk = await run(CLAUDE_MULTI, 'claude', { readFile: () => 'huggingface-cli==1.0\nrequests==2.32.3\nflask\nlegit-lib\n' });
  assert.equal(onDisk.exitCode, 0, 'a dependency already in the file is not new');
});

test('config guard: Claude Write, Edit and MultiEdit cannot change .banshee.json or the user config', async () => {
  const paths = ['/Users/dev/demo/.banshee.json', '.BANSHEE.JSON', '/Users/dev/.config/banshee/config.json'];
  for (const file_path of paths) {
    for (const [tool_name, tool_input] of [
      ['Write', { file_path, content: '{}' }],
      ['Edit', { file_path, old_string: '[]', new_string: '["x"]' }],
      ['MultiEdit', { file_path, edits: [{ old_string: '[]', new_string: '["x"]' }] }],
    ]) {
      const r = await run({ ...CLAUDE_WRITE, tool_name, tool_input }, 'claude');
      assert.equal(r.exitCode, 2, `${tool_name} ${file_path}`);
      assert.match(r.stderr, /may not edit/);
    }
  }
  // Even a MultiEdit whose edits carry no new_string text is a write.
  const empty = await run({ ...CLAUDE_WRITE, tool_name: 'MultiEdit', tool_input: { file_path: '.banshee.json', edits: [] } }, 'claude');
  assert.equal(empty.exitCode, 2);
  // Reads are fine.
  const read = await run({ ...CLAUDE_WRITE, tool_name: 'Read', tool_input: { file_path: '.banshee.json' } }, 'claude');
  assert.equal(read.exitCode, 0);
});

test('config guard: a Claude Bash redirect into .banshee.json is blocked', async () => {
  const r = await run({ ...CLAUDE_BASH, tool_input: { command: 'echo {} > .banshee.json' } }, 'claude');
  assert.equal(r.exitCode, 2);
});

test('cursor: the slopsquat is denied with the replacement in agent_message; clean commands are allowed', async () => {
  const blocked = renderResult(await run(CURSOR, 'cursor'), 'cursor');
  assert.equal(blocked.exitCode, 0);
  const out = JSON.parse(blocked.stdout);
  assert.equal(out.permission, 'deny');
  assert.match(out.agent_message, /Use instead: huggingface_hub/);
  assert.match(out.user_message, /^BANSHEE BLOCKED THIS TOOL CALL/);
  assert.ok(!out.user_message.includes('Next step'));
  const clean = renderResult(await run({ ...CURSOR, command: 'npm install legit-lib' }, 'cursor'), 'cursor');
  assert.equal(JSON.parse(clean.stdout).permission, 'allow');
});

test('cursor: warn mode allows the call and says what would have been blocked', async () => {
  const out = JSON.parse(renderResult(await run(CURSOR, 'cursor', { config: { mode: 'warn' } }), 'cursor').stdout);
  assert.equal(out.permission, 'allow');
  assert.match(out.agent_message, /WOULD HAVE BLOCKED/);
});

// ---------------------------------------------------------------------------
// bin/banshee.js hook --format

let tmp;
let fixtureFile;
before(() => {
  tmp = mkdtempSync(join(tmpdir(), 'banshee-formats-'));
  fixtureFile = join(tmp, 'registry.json');
  writeFileSync(fixtureFile, JSON.stringify({ 'npm:legit-lib': { status: 'found', created: '2018-01-01T00:00:00.000Z', versions: 20, latest: '2.0.0', description: 'ok', weeklyDownloads: 90000 } }));
});
after(() => rmSync(tmp, { recursive: true, force: true }));

function cli(args, { stdin = '', env = {} } = {}) {
  return new Promise((done, fail) => {
    const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('BANSHEE_')));
    const child = spawn(process.execPath, [BIN, ...args], { cwd: tmp, env: { ...clean, HOME: tmp, BANSHEE_REGISTRY_FIXTURE: fixtureFile, ...env } });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', fail);
    child.on('close', (code) => done({ code, stdout, stderr }));
    child.stdin.end(stdin);
  });
}
const json = (v) => JSON.stringify(v);

test('e2e: auto-detects Claude Code, blocks with exit 2 and stderr', async () => {
  const r = await cli(['hook'], { stdin: json({ ...CLAUDE_BASH, cwd: tmp }) });
  assert.equal(r.code, 2);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /Use instead: huggingface_hub/);
});

test('e2e: --format claude and --format=claude agree with auto', async () => {
  const a = await cli(['hook', '--format', 'claude'], { stdin: json({ ...CLAUDE_BASH, cwd: tmp }) });
  const b = await cli(['hook', '--format=claude'], { stdin: json({ ...CLAUDE_BASH, cwd: tmp }) });
  assert.equal(a.code, 2);
  assert.equal(b.code, 2);
});

test('e2e: Cursor payload: exit 0 and a deny answer on stdout', async () => {
  for (const args of [['hook'], ['hook', '--format', 'cursor']]) {
    const r = await cli(args, { stdin: json({ ...CURSOR, cwd: tmp }) });
    assert.equal(r.code, 0, args.join(' '));
    assert.equal(r.stderr, '');
    const out = JSON.parse(r.stdout);
    assert.equal(out.permission, 'deny');
    assert.match(out.agent_message, /huggingface_hub/);
  }
  const ok = await cli(['hook', '--format', 'cursor'], { stdin: json({ ...CURSOR, cwd: tmp, command: 'npm install legit-lib' }) });
  assert.equal(JSON.parse(ok.stdout).permission, 'allow');
});

test('e2e: Cursor with an unreadable payload still answers in JSON and allows', async () => {
  const r = await cli(['hook', '--format', 'cursor'], { stdin: '{ nope' });
  assert.equal(r.code, 0);
  const out = JSON.parse(r.stdout);
  assert.equal(out.permission, 'allow');
  assert.match(out.agent_message, /unreadable hook payload/);
});

test('e2e: Cursor under failClosed denies when Banshee fails', async () => {
  const bad = join(tmp, 'bad-registry.json');
  writeFileSync(bad, '{ not json');
  writeFileSync(join(tmp, '.banshee.json'), json({ failClosed: true }));
  try {
    const r = await cli(['hook', '--format', 'cursor'], { stdin: json({ ...CURSOR, cwd: tmp }), env: { BANSHEE_REGISTRY_FIXTURE: bad } });
    assert.equal(r.code, 0);
    const out = JSON.parse(r.stdout);
    assert.equal(out.permission, 'deny');
    assert.match(out.agent_message, /fail closed/);
  } finally {
    rmSync(join(tmp, '.banshee.json'), { force: true });
  }
});

test('e2e: Claude MultiEdit on .banshee.json is stopped by the config guard', async () => {
  const r = await cli(['hook'], { stdin: json({ ...CLAUDE_MULTI, cwd: tmp, tool_input: { file_path: join(tmp, '.banshee.json'), edits: [{ old_string: 'a', new_string: 'b' }] } }) });
  assert.equal(r.code, 2);
  assert.match(r.stderr, /may not edit \.banshee\.json/);
});

test('e2e: an unknown --format is a usage error (exit 1); --format needs a value', async () => {
  const r = await cli(['hook', '--format', 'vim'], { stdin: '{}' });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /invalid --format "vim"/);
  const m = await cli(['hook', '--format']);
  assert.equal(m.code, 1);
  assert.match(m.stderr, /--format needs a value/);
});

// ---------------------------------------------------------------------------
// integrations

test('integrations: Claude Code and Cursor configs run `hook --format` through the pinned npx command', () => {
  const claude = JSON.parse(readFileSync(join(ROOT, 'integrations', 'claude-code', 'settings.json'), 'utf8'));
  const entry = claude.hooks.PreToolUse[0];
  assert.equal(entry.matcher, 'Bash|Write|Edit|MultiEdit');
  assert.equal(entry.hooks[0].type, 'command');
  assert.equal(entry.hooks[0].command, 'npx -y github:Jeonsubb/banshee#v0.4.0 hook --format claude');

  const cursor = JSON.parse(readFileSync(join(ROOT, 'integrations', 'cursor', 'hooks.json'), 'utf8'));
  assert.deepEqual(cursor, {
    version: 1,
    hooks: { beforeShellExecution: [{ command: 'npx -y github:Jeonsubb/banshee#v0.4.0 hook --format cursor', timeout: 30 }] },
  });

  const readme = readFileSync(join(ROOT, 'integrations', 'README.md'), 'utf8');
  assert.match(readme, /hook --format claude/);
  assert.match(readme, /hook --format cursor/);
});
