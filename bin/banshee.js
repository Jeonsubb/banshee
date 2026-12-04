#!/usr/bin/env node
// Banshee CLI. Exit codes: 0 ok or warning, 2 blocked, 1 usage error.
import { appendFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  createRegistry,
  createFixtureRegistry,
  inspectCommand,
  inspectManifest,
  inspectText,
  inspectTextLinks,
  extractCommandUrls,
  groupCommandUrls,
  judgeCommandGroups,
  classifyLinkBlocking,
  reportedSignals,
  manifestKind,
  formatTable,
} from '../core/index.js';
import { loadConfig, dropAllowedUrls } from '../lib/config.js';
import { createDiskCache, withDiskCache } from '../lib/disk-cache.js';
import { runHook, defaultReadFile } from '../lib/hook.js';
import { runCi, CiUsageError } from '../lib/ci.js';
import { detectFormat, toKiroPayload, renderResult, HOOK_FORMATS } from '../lib/hook-formats.js';

const HELP = `banshee: a guard against hallucinated and slopsquatted packages

Usage:
  banshee check <command...>   judge the packages and the links (curl | sh, git clone, pip install URL) a command would use
  banshee scan <file>          judge a manifest (package.json, requirements.txt, pyproject.toml) or any text file
  banshee text                 judge install commands and links found in text on stdin
  banshee hook [--format F]    PreToolUse hook for Kiro, Claude Code or Cursor: reads the payload on stdin, blocks with exit 2
                               (Cursor: a JSON answer). F is auto (default), kiro, claude or cursor
  banshee ci --base REF        judge the packages and links a pull request adds (git diff REF...HEAD); GitHub annotations + step summary
  banshee watch                local server for the Banshee Watch web app
  banshee mcp                  stdio MCP server (tools: inspect_packages, scan_text, inspect_links)

Options:
  --json         print verdicts as JSON (check, text: { "packages": [...], "links": [...] })
  --base REF     ci: the commit the change is compared with (required)
  --head REF     ci: the changed commit (default HEAD)
  --fail-on W    ci: block (default, exit 2 on a PHANTOM or POSSESSED finding), warn (also on warnings) or never
  --format F     hook: auto (default), kiro, claude or cursor
  --port N       watch: port (default 4666)
  --host H       watch: host (default 127.0.0.1)
  --help, -h     show this help

Exit codes: 0 ok or warning, 2 blocked (a PHANTOM or POSSESSED package, or a link a command would run or clone that is
PHANTOM, POSSESSED or dressed up as another site), 1 usage error. Links found by "text" never block.
Environment: BANSHEE_REGISTRY_FIXTURE=<json file> uses a fixture registry (offline); BANSHEE_MODE=block|warn;
BANSHEE_WATCH_URL, BANSHEE_TOKEN for the hook's event POST.
`;

const HOOK_STDIN_WAIT_MS = 2000;
const HOOK_STDIN_MAX_MS = 10_000;
const EVENT_TIMEOUT_MS = 300;

/**
 * Write to a stream and wait until it is flushed, so process.exit cannot truncate output.
 * @param {NodeJS.WriteStream} stream
 * @param {string} text
 */
function write(stream, text) {
  return new Promise((done) => {
    if (!text) return done(undefined);
    stream.write(text, () => done(undefined));
  });
}

/** @param {number} code */
async function finish(code) {
  await Promise.all([write(process.stdout, ''), write(process.stderr, '')]);
  process.exit(code);
}

/** @param {string} message */
async function usageError(message) {
  await write(process.stderr, `banshee: ${message}\nRun "banshee --help" for usage.\n`);
  return 1;
}

/**
 * The registry for this run, and a function that persists its cache.
 * A fixture registry (tests, offline demos) skips the disk cache.
 * @returns {{ registry: { lookup: Function }, flush: () => void }}
 */
function makeRegistry() {
  const file = process.env.BANSHEE_REGISTRY_FIXTURE;
  if (file) return { registry: createFixtureRegistry(JSON.parse(readFileSync(file, 'utf8'))), flush: () => {} };
  const cache = createDiskCache();
  return { registry: withDiskCache(createRegistry(), cache), flush: () => cache.flush() };
}

/**
 * Read all of stdin. With `idleMs`, give up (return '') when no byte arrives in time or when stdin is a TTY.
 * @param {{ idleMs?: number, maxMs?: number }} [opts]
 * @returns {Promise<string>}
 */
function readStdin({ idleMs, maxMs } = {}) {
  const stdin = process.stdin;
  if (idleMs !== undefined && stdin.isTTY) return Promise.resolve('');
  return new Promise((resolveText) => {
    const chunks = [];
    /** @type {NodeJS.Timeout|undefined} */
    let idle;
    /** @type {NodeJS.Timeout|undefined} */
    let max;
    const done = () => {
      clearTimeout(idle);
      clearTimeout(max);
      stdin.pause();
      resolveText(Buffer.concat(chunks).toString('utf8'));
    };
    if (idleMs !== undefined) idle = setTimeout(done, idleMs);
    if (maxMs !== undefined) max = setTimeout(done, maxMs);
    stdin.on('data', (c) => {
      clearTimeout(idle);
      chunks.push(c);
    });
    stdin.on('end', done);
    stdin.on('error', done);
  });
}

/**
 * @param {import('../core/judge.js').Verdict[]} verdicts
 * @param {boolean} json
 * @returns {Promise<number>}
 */
async function report(verdicts, json) {
  await write(process.stdout, (json ? JSON.stringify(verdicts, null, 2) : formatTable(verdicts)) + '\n');
  return verdicts.some((v) => v.verdict === 'PHANTOM' || v.verdict === 'POSSESSED') ? 2 : 0;
}

/**
 * Print packages and links as a table or as `{ packages, links }`, and say whether anything blocks.
 * A link entry in JSON is its verdict (`verdict`, `signals`, `suggestion`, ...) plus `name`, `kinds`, `urls` and `blocked`.
 * @param {import('../core/judge.js').Verdict[]} verdicts
 * @param {import('../core/links.js').LinkGroup[]} groups
 * @param {{ json: boolean, blocked?: Set<any> }} opts `blocked` is the set of groups that block
 * @returns {Promise<number>}
 */
async function reportWithLinks(verdicts, groups, { json, blocked = new Set() }) {
  if (json) {
    const links = groups.map((g) => ({ ...g.verdict, signals: reportedSignals(g.verdict), name: g.name, kinds: g.kinds, urls: g.urls.map((u) => u.url), blocked: blocked.has(g) }));
    await write(process.stdout, JSON.stringify({ packages: verdicts, links }, null, 2) + '\n');
  } else {
    await write(process.stdout, formatTable(verdicts, groups) + '\n');
  }
  const packagesBlock = verdicts.some((v) => v.verdict === 'PHANTOM' || v.verdict === 'POSSESSED');
  return packagesBlock || blocked.size > 0 ? 2 : 0;
}

/** @param {string} p */
function readLocal(p) {
  return defaultReadFile(resolve(process.cwd(), p));
}

/**
 * POST a verdict event to the watch server. Never throws; gives up after 300 ms.
 * @param {object} event
 * @param {string} url
 */
async function postEvent(event, url) {
  try {
    const target = new URL(url);
    if (target.protocol !== 'http:' && target.protocol !== 'https:') return;
    /** @type {Record<string, string>} */
    const headers = { 'content-type': 'application/json' };
    if (process.env.BANSHEE_TOKEN) headers['x-banshee-token'] = process.env.BANSHEE_TOKEN;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), EVENT_TIMEOUT_MS);
    try {
      const res = await fetch(target, { method: 'POST', headers, body: JSON.stringify(event), signal: ctl.signal });
      await res.body?.cancel();
    } finally {
      clearTimeout(timer);
    }
  } catch {
    // The watch server is optional.
  }
}

/**
 * @param {'auto'|import('../lib/hook-formats.js').HookFormat} requested `--format`; `auto` detects it from the payload
 * @returns {Promise<number>}
 */
async function hookCommand(requested) {
  const raw = await readStdin({ idleMs: HOOK_STDIN_WAIT_MS, maxMs: HOOK_STDIN_MAX_MS });
  if (!raw.trim()) return 0;
  /** @type {import('../lib/hook-formats.js').HookFormat} */
  let format = requested === 'auto' ? 'kiro' : requested;
  /**
   * Render a result for the agent and write it.
   * @param {{ exitCode: number, stdout: string, stderr: string }} result
   */
  const emit = async (result) => {
    const out = renderResult(result, format);
    await write(process.stdout, out.stdout ? out.stdout + '\n' : '');
    await write(process.stderr, out.stderr ? out.stderr + '\n' : '');
    return out.exitCode;
  };
  /** @param {string} text */
  const warn = (text) => emit({ exitCode: 0, stdout: text, stderr: text });
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    payload = null;
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return warn('banshee warning: unreadable hook payload');
  if (requested === 'auto') format = detectFormat(payload);
  const kiroPayload = toKiroPayload(payload, format);
  const cwd = typeof kiroPayload.cwd === 'string' && kiroPayload.cwd ? kiroPayload.cwd : process.cwd();
  let config;
  try {
    config = loadConfig(cwd);
  } catch {
    config = { allow: [], mode: 'block', failClosed: false, watchUrl: 'http://127.0.0.1:4666/event' };
  }
  let flush = () => {};
  try {
    const made = makeRegistry();
    flush = made.flush;
    const result = await runHook(kiroPayload, { registry: made.registry, config, readFile: defaultReadFile, now: Date.now() });
    flush();
    const code = await emit(result);
    if (result.event) await postEvent(result.event, config.watchUrl);
    return code;
  } catch (err) {
    flush();
    const reason = String(/** @type {any} */ (err)?.message ?? err).split('\n')[0].slice(0, 200);
    if (config.failClosed) {
      const text = `BANSHEE BLOCKED THIS TOOL CALL. Banshee failed (${reason}) and is set to fail closed. Ask the user.`;
      return emit({ exitCode: 2, stdout: '', stderr: text });
    }
    return warn(`banshee warning: Banshee failed (${reason}); the tool call was allowed unchecked.`);
  }
}

/** Options that take a value, by command. Other commands keep them as plain words (`banshee check npx serve --port 3000`). */
const VALUE_OPTIONS = {
  watch: ['--port', '--host'],
  hook: ['--format'],
  ci: ['--base', '--head', '--fail-on'],
};

/**
 * Parse `--json` (anywhere) and the value options of the command (`VALUE_OPTIONS`).
 * @param {string} command
 * @param {string[]} args
 * @returns {{ json: boolean, opts: Record<string, string>, rest: string[] } | { error: string }}
 */
function parseArgs(command, args) {
  let json = false;
  /** @type {Record<string, string>} */
  const opts = {};
  /** @type {string[]} */
  const rest = [];
  const names = /** @type {Record<string, string[]>} */ (VALUE_OPTIONS)[command] ?? [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') {
      rest.push(...args.slice(i + 1));
      break;
    }
    const eq = a.indexOf('=');
    const key = eq > 0 ? a.slice(0, eq) : a;
    if (a === '--json') json = true;
    else if (names.includes(key)) {
      const value = eq > 0 ? a.slice(eq + 1) : args[++i];
      if (value === undefined) return { error: `${a} needs a value` };
      opts[key.slice(2)] = value;
    } else rest.push(a);
  }
  return { json, opts, rest };
}

/** @param {string[]} argv */
async function main(argv) {
  const [command, ...args] = argv;
  if (command === undefined) {
    await write(process.stderr, HELP);
    return 1;
  }
  if (command === '--help' || command === '-h' || command === 'help' || (command !== 'check' && (args.includes('--help') || args.includes('-h'))) || (command === 'check' && (args[0] === '--help' || args[0] === '-h'))) {
    await write(process.stdout, HELP);
    return 0;
  }
  if (!['check', 'scan', 'text', 'hook', 'ci', 'watch', 'mcp'].includes(command)) {
    await write(process.stderr, `banshee: unknown command "${command}"\n\n${HELP}`);
    return 1;
  }

  const parsed = parseArgs(command, args);
  if ('error' in parsed) return usageError(/** @type {string} */ (parsed.error));
  const { json, opts, rest } = parsed;
  const { port, host } = opts;

  switch (command) {
    case 'hook': {
      const format = opts.format ?? 'auto';
      if (format !== 'auto' && !HOOK_FORMATS.includes(format)) return usageError(`invalid --format "${format}" (use auto, kiro, claude or cursor)`);
      return hookCommand(/** @type {any} */ (format));
    }
    case 'ci': {
      if (rest.length) return usageError(`ci takes no arguments, got "${rest[0]}"`);
      if (!opts.base) return usageError('ci needs --base <ref>, for example: banshee ci --base origin/main');
      const made = makeRegistry();
      try {
        const r = await runCi({ base: opts.base, head: opts.head ?? 'HEAD', failOn: /** @type {any} */ (opts['fail-on'] ?? 'block'), registry: /** @type {any} */ (made.registry) });
        await write(process.stdout, [...r.annotations, r.summaryLine].join('\n') + '\n');
        const summaryFile = process.env.GITHUB_STEP_SUMMARY;
        if (summaryFile) {
          try {
            appendFileSync(summaryFile, r.summary + '\n');
          } catch {
            await write(process.stderr, 'banshee warning: could not write the step summary\n');
          }
        } else {
          await write(process.stdout, '\n' + r.summary + '\n');
        }
        return r.exitCode;
      } catch (err) {
        if (err instanceof CiUsageError) return usageError(err.message);
        throw err;
      } finally {
        made.flush();
      }
    }
    case 'mcp': {
      const { startMcp } = await import('../mcp/server.js');
      await startMcp();
      return 0;
    }
    case 'watch': {
      let portNumber;
      if (port !== undefined) {
        portNumber = /^\d+$/.test(port) ? Number(port) : NaN;
        if (!(portNumber >= 0 && portNumber <= 65535)) return usageError(`invalid port "${port}"`);
      }
      const { startWatch } = await import('../server/watch.js');
      const watch = await startWatch({ ...(portNumber !== undefined ? { port: portNumber } : {}), ...(host ? { host } : {}) });
      await write(process.stdout, `Banshee Watch: ${watch.url}/web/\nPOST events to ${watch.url}/event. Press Ctrl+C to stop.\n`);
      const stop = () => watch.close().then(() => process.exit(0));
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
      return await new Promise(() => {}); // run until a signal
    }
    case 'check': {
      if (rest.length === 0) return usageError('check needs a command, for example: banshee check "npm install left-padd"');
      const command = rest.join(' ');
      // The same configuration as the hook: allow list for links, failClosed.
      const config = loadConfig(process.cwd());
      for (const w of config.warnings ?? []) await write(process.stderr, `banshee warning: ${w}\n`);
      const made = makeRegistry();
      try {
        const now = Date.now();
        const urls = dropAllowedUrls(extractCommandUrls(command), config.allow);
        const [verdicts, groups] = await Promise.all([
          inspectCommand(command, { registry: made.registry, readFile: readLocal, cwd: process.cwd(), now }),
          judgeCommandGroups(groupCommandUrls(urls), { registry: made.registry, now }),
        ]);
        const blocked = new Set(classifyLinkBlocking(groups, config).block);
        return await reportWithLinks(verdicts, groups, { json, blocked });
      } finally {
        made.flush();
      }
    }
    case 'scan': {
      if (rest.length !== 1) return usageError('scan needs exactly one file');
      let content;
      try {
        content = readFileSync(rest[0], 'utf8');
      } catch (err) {
        return usageError(`cannot read ${rest[0]}: ${/** @type {any} */ (err)?.code ?? 'error'}`);
      }
      const made = makeRegistry();
      try {
        const verdicts = manifestKind(rest[0])
          ? await inspectManifest(rest[0], content, { registry: made.registry })
          : await inspectText(content, { registry: made.registry });
        return await report(verdicts, json);
      } finally {
        made.flush();
      }
    }
    case 'text': {
      if (rest.length) return usageError('text takes no arguments; pipe the text on stdin');
      if (process.stdin.isTTY) return usageError('text reads stdin; pipe or redirect text into it');
      const text = await readStdin();
      const made = makeRegistry();
      try {
        const [verdicts, links] = await Promise.all([inspectText(text, { registry: made.registry }), inspectTextLinks({ text }, { registry: made.registry })]);
        if (links.skipped) await write(process.stderr, `banshee: checked the first ${links.groups.length} links; ${links.skipped} more were not checked\n`);
        // Links found in text have kind "text": they are shown, never blocked.
        return await reportWithLinks(verdicts, links.groups, { json });
      } finally {
        made.flush();
      }
    }
  }
  return 1;
}

main(process.argv.slice(2)).then(finish, async (err) => {
  await write(process.stderr, `banshee: ${/** @type {any} */ (err)?.message ?? err}\n`);
  await finish(1);
});
