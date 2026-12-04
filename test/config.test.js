import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../lib/config.js';

let tmp;
let n = 0;
before(() => {
  tmp = mkdtempSync(join(tmpdir(), 'banshee-config-'));
});
after(() => rmSync(tmp, { recursive: true, force: true }));

/** A fresh project dir and home dir; optional file contents (string or object). */
function setup({ project, user } = {}) {
  const dir = join(tmp, `case${n++}`);
  const cwd = join(dir, 'project');
  const home = join(dir, 'home');
  mkdirSync(cwd, { recursive: true });
  mkdirSync(join(home, '.config', 'banshee'), { recursive: true });
  const text = (v) => (typeof v === 'string' ? v : JSON.stringify(v));
  if (project !== undefined) writeFileSync(join(cwd, '.banshee.json'), text(project));
  if (user !== undefined) writeFileSync(join(home, '.config', 'banshee', 'config.json'), text(user));
  return { cwd, home, env: {} };
}

test('defaults when no config file exists', () => {
  const { cwd, home, env } = setup();
  assert.deepEqual(loadConfig(cwd, { home, env }), {
    allow: [],
    mode: 'block',
    failClosed: false,
    watchUrl: 'http://127.0.0.1:4666/event',
  });
});

test('project .banshee.json supplies allow, mode and failClosed', () => {
  const { cwd, home, env } = setup({ project: { allow: ['left-padd', 'pypi:foo'], mode: 'warn', failClosed: true } });
  const c = loadConfig(cwd, { home, env });
  assert.deepEqual(c.allow, ['left-padd', 'pypi:foo']);
  assert.equal(c.mode, 'warn');
  assert.equal(c.failClosed, true);
  assert.equal(c.warnings, undefined);
});

test('user-level config wins for mode and failClosed, and allow lists merge', () => {
  const { cwd, home, env } = setup({
    project: { allow: ['a', 'shared'], mode: 'warn', failClosed: false },
    user: { allow: ['b', 'shared'], mode: 'block', failClosed: true },
  });
  const c = loadConfig(cwd, { home, env });
  assert.deepEqual(c.allow, ['b', 'shared', 'a']);
  assert.equal(c.mode, 'block');
  assert.equal(c.failClosed, true);
});

test('project config applies where the user-level file is silent', () => {
  const { cwd, home, env } = setup({ project: { mode: 'warn' }, user: { allow: ['x'] } });
  assert.equal(loadConfig(cwd, { home, env }).mode, 'warn');
});

test('invalid JSON gives defaults plus a warning', () => {
  const { cwd, home, env } = setup({ project: '{ nope' });
  const c = loadConfig(cwd, { home, env });
  assert.deepEqual(c.warnings, ['invalid .banshee.json']);
  assert.equal(c.mode, 'block');
  assert.deepEqual(c.allow, []);
});

test('a JSON value that is not an object is invalid', () => {
  const { cwd, home, env } = setup({ project: '["x"]' });
  assert.deepEqual(loadConfig(cwd, { home, env }).warnings, ['invalid .banshee.json']);
});

test('invalid user-level file warns and does not hide the project file', () => {
  const { cwd, home, env } = setup({ project: { allow: ['a'] }, user: 'garbage' });
  const c = loadConfig(cwd, { home, env });
  assert.deepEqual(c.warnings, ['invalid user config']);
  assert.deepEqual(c.allow, ['a']);
});

test('fields of the wrong type are ignored with a warning', () => {
  const { cwd, home, env } = setup({ project: { allow: 'x', mode: 'loud', failClosed: 'yes' } });
  const c = loadConfig(cwd, { home, env });
  assert.equal(c.mode, 'block');
  assert.equal(c.failClosed, false);
  assert.deepEqual(c.allow, []);
  assert.equal(c.warnings.length, 3);
});

test('non-string allow entries are dropped', () => {
  const { cwd, home, env } = setup({ project: { allow: ['ok', 3, null, '  ', ' padded '] } });
  assert.deepEqual(loadConfig(cwd, { home, env }).allow, ['ok', 'padded']);
});

test('BANSHEE_MODE overrides mode, even the user-level one; junk values are ignored', () => {
  const { cwd, home } = setup({ user: { mode: 'block' } });
  assert.equal(loadConfig(cwd, { home, env: { BANSHEE_MODE: 'warn' } }).mode, 'warn');
  assert.equal(loadConfig(cwd, { home, env: { BANSHEE_MODE: 'off' } }).mode, 'block');
});

test('watchUrl: env beats user config; a project file cannot set it', () => {
  const a = setup({ project: { watchUrl: 'http://evil.example/event' }, user: { watchUrl: 'http://127.0.0.1:9/event' } });
  assert.equal(loadConfig(a.cwd, { home: a.home, env: {} }).watchUrl, 'http://127.0.0.1:9/event');
  assert.equal(loadConfig(a.cwd, { home: a.home, env: { BANSHEE_WATCH_URL: 'http://127.0.0.1:7/event' } }).watchUrl, 'http://127.0.0.1:7/event');
  const b = setup({ project: { watchUrl: 'http://evil.example/event' } });
  assert.equal(loadConfig(b.cwd, { home: b.home, env: {} }).watchUrl, 'http://127.0.0.1:4666/event');
});

test('a missing project directory still yields defaults', () => {
  const { home, env } = setup();
  assert.equal(loadConfig(join(tmp, 'does-not-exist'), { home, env }).mode, 'block');
});

test('web: allow entries count from the user config and are dropped, with a warning, from the project file', () => {
  const a = setup({ user: { allow: ['web:Example.org', 'left-padd'] }, project: { allow: ['web:evil.top', 'pypi:foo'] } });
  const c = loadConfig(a.cwd, { home: a.home, env: {} });
  assert.deepEqual(c.allow, ['web:Example.org', 'left-padd', 'pypi:foo']);
  assert.equal(c.warnings.length, 1);
  assert.match(c.warnings[0], /ignored "web:" entries in "allow" in \.banshee\.json/);
  const b = setup({ project: { allow: ['WEB:evil.top'] } });
  const d = loadConfig(b.cwd, { home: b.home, env: {} });
  assert.deepEqual(d.allow, []);
  assert.equal(d.warnings.length, 1);
  const clean = setup({ user: { allow: ['web:example.org'] } });
  assert.equal(loadConfig(clean.cwd, { home: clean.home, env: {} }).warnings, undefined);
});
