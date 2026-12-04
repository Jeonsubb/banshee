// Hook logic for Kiro PreToolUse events (Kiro CLI 3.8 payloads). Node only.
// runHook is pure apart from the injected `registry`, `readFile` and `now`.
// bin/banshee.js `hook` wires stdin, the disk cache and the event POST around it.
import { readFileSync, statSync } from 'node:fs';
import { basename, isAbsolute, resolve } from 'node:path';
import { dropAllowedUrls } from './config.js';
import {
  extractFromCommand,
  extractFromManifest,
  manifestKind,
  normalizeName,
  judgeAll,
  formatWarnMessage,
  extractCommandUrls,
  groupCommandUrls,
  judgeCommandGroups,
  classifyLinkBlocking,
  formatCombinedBlock,
  formatLinkWarnLine,
  reportedSignals,
} from '../core/index.js';

/**
 * @typedef {import('../core/judge.js').Verdict} Verdict
 * @typedef {import('../core/parse-command.js').PackageRef} PackageRef
 * @typedef {{ exitCode: number, stdout: string, stderr: string, event: object|null }} HookResult
 */

const SHELL_KEYS = ['command', 'cmd', 'script'];
const PATH_KEYS = ['path', 'file_path', 'filePath', 'notebook_path'];
const FULL_CONTENT_KEYS = ['text', 'content', 'file_text'];
const FRAGMENT_KEYS = ['new_str', 'newStr', 'new_string'];
/** Claude Code write tools (exact names). Other agents are caught by the content keys and the name pattern in `isWriteCall`. */
const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
const MAX_ACTION = 300;
const MAX_READ_BYTES = 2 * 1024 * 1024;

export const CONFIG_GUARD_MESSAGE = 'The agent may not edit .banshee.json. Ask the user.';
const USER_CONFIG_GUARD_MESSAGE = 'The agent may not edit the Banshee user config. Ask the user.';

/**
 * Read a text file for the hook. Returns null when it is missing, unreadable, or too large.
 * @param {string} path
 * @returns {string|null}
 */
export function defaultReadFile(path) {
  try {
    if (statSync(path).size > MAX_READ_BYTES) return null;
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

/** @param {unknown} v @returns {v is Record<string, any>} */
function isObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/**
 * First string value among `keys`.
 * @param {Record<string, any>} obj
 * @param {string[]} keys
 * @returns {string|undefined}
 */
function firstString(obj, keys) {
  for (const k of keys) if (typeof obj[k] === 'string') return obj[k];
  return undefined;
}

const SECRET_QUERY = /([?&](?:token|key|secret|sig|signature|password|x-amz-signature|access_token|api[-_]?key)=)[^&\s'"#;|)]*/gi;
const AUTH_HEADER = /([\w-]*(?:authorization|api-key|auth-token)["']?\s*:\s*)(?:(?:bearer|basic|digest|token)\s+)?[^\s'";&|]+/gi;
const BASIC_AUTH_FLAG = /(\s(?:-u|--user)(?:\s+|=)|\s-u(?=[^\s-]))("[^"]*:[^"]*"|'[^']*:[^']*'|[^\s:;&|'"]*:[^\s;&|]*)/g;

/**
 * Remove secrets from an action string before it leaves the process.
 * - `NAME=value` where NAME contains TOKEN, KEY, SECRET, PASS or AUTH (env assignments, `--token=...`,
 *   `_authToken=...`) becomes `NAME=***`.
 * - URL credentials (`user:password@`, `token@`) become `***@`.
 * - `Authorization: ...` headers (also `-H 'Authorization: ...'`), `-u user:pass` and `--user user:pass`
 *   lose their value.
 * - Query parameters named token, key, secret, sig, signature, password, X-Amz-Signature or access_token lose their value.
 * - The result is cut to 300 characters.
 * @param {string} text
 * @returns {string}
 */
export function redactAction(text) {
  return String(text)
    .replace(AUTH_HEADER, '$1***')
    .replace(BASIC_AUTH_FLAG, '$1***')
    .replace(SECRET_QUERY, '$1***')
    .replace(
      /(^|[\s;&|(])([^\s=;&|()'"]*(?:TOKEN|KEY|SECRET|PASS|AUTH)[^\s=;&|()'"]*)=("(?:[^"\\]|\\.)*"|'[^']*'|[^\s;&|()]*)/gi,
      '$1$2=***',
    )
    .replace(/(:\/\/)[^\s/@'"]+@/g, '$1***@')
    .slice(0, MAX_ACTION);
}

/** @param {string} p */
function slashed(p) {
  return p.replace(/\\/g, '/').toLowerCase();
}

/**
 * Is this path the project config or the user-level config?
 * Case-insensitive, because macOS and Windows file systems are.
 * @param {string} p
 * @returns {'project'|'user'|null}
 */
function configFileKind(p) {
  const s = slashed(p);
  if (s.split('/').pop() === '.banshee.json') return 'project';
  if (s.endsWith('/.config/banshee/config.json')) return 'user';
  return null;
}

/**
 * Does a tool call write to a file? `fs_write` carries a content key; other agents name tools
 * `write_file`, `edit`, `apply_patch` and so on. Read tools (`fs_read`) are not writes.
 * @param {string} toolName
 * @param {Record<string, any>} input
 */
function isWriteCall(toolName, input) {
  if (WRITE_TOOLS.has(toolName)) return true;
  if (Array.isArray(input.edits)) return true;
  if ([...FULL_CONTENT_KEYS, ...FRAGMENT_KEYS].some((k) => typeof input[k] === 'string')) return true;
  return /write|edit|create|replace|patch|append|insert/i.test(toolName);
}

/**
 * Is `ref` on the allow list? Entries are `name` or `eco:name`.
 * @param {PackageRef} ref
 * @param {string[]} allow
 */
function isAllowed(ref, allow) {
  for (const entry of allow) {
    const m = /^(npm|pypi):(.*)$/i.exec(entry);
    if (m && m[1].toLowerCase() !== ref.ecosystem) continue;
    if (normalizeName(ref.ecosystem, m ? m[2] : entry) === ref.name) return true;
  }
  return false;
}

const DEP_VALUE = /^(?:npm:.+|\*|latest|next|[\s~^<>=|.\-xX*]*v?\d[\w.\-+*xX<>=|~^\s]*)$/;
/** Top-level package.json keys that look like `"key": "1.2.3"` but are not dependencies. */
const NON_DEP_KEYS = new Set(['name', 'version']);
/** pyproject.toml keys that look like `key = "^1.2"` but are not dependencies. */
const NON_DEP_POETRY_KEYS = new Set(['python', 'version', 'requires-python']);

/**
 * Packages in a text fragment of a manifest (an edit that replaces part of the file).
 * A fragment is not valid JSON or TOML, so it is read line by line and wrapped into a minimal valid
 * manifest. Only lines that look like dependency entries count, so adding a script or a `name` does
 * not make Banshee look up the script name as a package.
 * @param {string} path
 * @param {'package.json'|'requirements'|'pyproject'} kind
 * @param {string} fragment
 * @returns {PackageRef[]}
 */
function refsFromFragment(path, kind, fragment) {
  if (kind === 'requirements') return extractFromManifest(path, fragment);
  if (kind === 'package.json') {
    /** @type {Array<[string, string]>} */
    const pairs = [];
    for (const m of fragment.matchAll(/"([^"]+)"\s*:\s*"([^"]+)"/g)) {
      if (NON_DEP_KEYS.has(m[1]) || !DEP_VALUE.test(m[2])) continue;
      pairs.push([m[1], m[2]]);
    }
    return extractFromManifest(path, JSON.stringify({ dependencies: Object.fromEntries(pairs) }));
  }
  // pyproject.toml: array items are PEP 508 strings. `key = "^1.2"` lines are Poetry dependencies.
  /** @type {string[]} */
  const requirements = [];
  /** @type {string[]} */
  const poetry = [];
  const NON_DEP_ARRAYS = /^(authors|maintainers|classifiers|keywords|license|license-files|packages|include|exclude|files)$/;
  for (const line of fragment.split(/\r?\n/)) {
    const assign = /^\s*([A-Za-z0-9_.-]+)\s*=\s*(.*)$/.exec(line);
    if (assign) {
      const [, key, value] = assign;
      if (value.trim().startsWith('[')) {
        if (!NON_DEP_ARRAYS.test(key)) for (const q of value.matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'/g)) requirements.push(q[1] ?? q[2]);
      } else {
        const q = /^"([^"]*)"|^'([^']*)'/.exec(value.trim());
        const v = q ? (q[1] ?? q[2]) : '';
        if (!NON_DEP_POETRY_KEYS.has(key) && /^[\^~<>=!*\d]/.test(v)) poetry.push(`${key} = ${JSON.stringify(v)}`);
      }
    } else {
      for (const q of line.matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'/g)) requirements.push(q[1] ?? q[2]);
    }
  }
  const toml = [
    '[project]',
    `dependencies = [${requirements.map((r) => JSON.stringify(r)).join(', ')}]`,
    '[tool.poetry.dependencies]',
    ...poetry,
  ].join('\n');
  return extractFromManifest(path, toml);
}

/**
 * Run the guard on one PreToolUse payload.
 * @param {unknown} payload parsed hook payload
 * @param {{ registry: { lookup(eco: 'npm'|'pypi', name: string): Promise<import('../core/registry.js').RegistryInfo> },
 *   config?: Partial<import('./config.js').BansheeConfig>, readFile?: (path: string) => string|null,
 *   now?: number | (() => number), linkDeadlineMs?: number }} deps
 * @returns {Promise<HookResult>}
 */
export async function runHook(payload, { registry, config = {}, readFile = defaultReadFile, now = Date.now(), linkDeadlineMs } = /** @type {any} */ ({})) {
  const none = { exitCode: 0, stdout: '', stderr: '', event: null };
  if (!isObject(payload) || !isObject(payload.tool_input)) return none;
  const input = payload.tool_input;
  const toolName = typeof payload.tool_name === 'string' ? payload.tool_name : '';
  const cwd = typeof payload.cwd === 'string' && payload.cwd ? payload.cwd : typeof input.cwd === 'string' ? input.cwd : process.cwd();
  /** @param {string} p */
  const resolvePath = (p) => (isAbsolute(p) ? p : resolve(cwd, p));
  /** @param {string} p */
  const read = (p) => readFile(resolvePath(p));

  const cfg = {
    allow: Array.isArray(config.allow) ? config.allow : [],
    mode: config.mode === 'warn' ? 'warn' : 'block',
    failClosed: config.failClosed === true,
    warnings: Array.isArray(config.warnings) ? config.warnings : [],
  };

  const path = firstString(input, PATH_KEYS);

  // Config guard: the agent may not change the rules that constrain it.
  if (path !== undefined && isWriteCall(toolName, input)) {
    const kind = configFileKind(path);
    if (kind) return { exitCode: 2, stdout: '', stderr: kind === 'project' ? CONFIG_GUARD_MESSAGE : USER_CONFIG_GUARD_MESSAGE, event: null };
  }

  // Shell writes to the config (redirects, tee, sed -i, cp/mv onto it) are blocked too.
  for (const key of SHELL_KEYS) {
    const cmd = input[key];
    if (typeof cmd === 'string' && /(>>?|\btee\b|\bsed\b[^|;&]*\s-i|\b(cp|mv|ln)\b)[^|;&]*\.banshee\.json\b/.test(cmd)) {
      return { exitCode: 2, stdout: '', stderr: CONFIG_GUARD_MESSAGE, event: null };
    }
  }

  /** @type {PackageRef[]} */
  let refs = [];
  /** @type {import('../core/command-urls.js').CommandUrl[]} */
  let urls = [];
  let action = '';

  // Shell detection: any tool with a command-like string.
  for (const key of SHELL_KEYS) {
    const cmd = input[key];
    if (typeof cmd !== 'string') continue;
    const found = extractFromCommand(cmd, { readFile: read, cwd });
    const remote = extractCommandUrls(cmd);
    if ((found.length || remote.length) && !action) action = cmd;
    refs.push(...found);
    urls.push(...remote);
  }

  // Write detection: manifest edits, minus what is already in the file.
  if (path !== undefined) {
    const kind = manifestKind(path);
    if (kind) {
      const full = firstString(input, FULL_CONTENT_KEYS);
      const fragment = firstString(input, FRAGMENT_KEYS);
      /** @type {PackageRef[]} */
      let added = [];
      if (full !== undefined) added.push(...extractFromManifest(path, full));
      if (fragment !== undefined) added.push(...refsFromFragment(path, kind, fragment));
      if (added.length) {
        const current = read(path);
        const onDisk = new Set((current ? extractFromManifest(path, current) : []).map((r) => `${r.ecosystem}:${r.name}`));
        added = added.filter((r) => !onDisk.has(`${r.ecosystem}:${r.name}`));
        if (added.length && !action) action = `edit ${basename(path.replace(/\\/g, '/'))}`;
        refs.push(...added);
      }
    }
  }

  refs = refs.filter((r) => !isAllowed(r, cfg.allow));
  urls = dropAllowedUrls(urls, cfg.allow);
  const targets = groupCommandUrls(urls);
  if (refs.length === 0 && targets.length === 0) return none;

  // Packages and links are judged at the same time.
  const [verdicts, groups] = await Promise.all([
    refs.length ? judgeAll(refs, { registry, now }) : [],
    targets.length ? judgeCommandGroups(targets, { registry, now, ...(linkDeadlineMs !== undefined ? { deadlineMs: linkDeadlineMs } : {}) }) : [],
  ]);
  const blocking = verdicts.filter((v) => v.verdict === 'PHANTOM' || v.verdict === 'POSSESSED' || (cfg.failClosed && v.verdict === 'UNKNOWN'));
  const rest = verdicts.filter((v) => !blocking.includes(v));
  const links = classifyLinkBlocking(groups, cfg);
  const warnLines = [formatWarnMessage(rest), ...links.warn.map(formatLinkWarnLine), ...cfg.warnings.map((w) => `banshee warning: ${w}`)]
    .filter(Boolean)
    .join('\n');
  const blockText = formatCombinedBlock(blocking, links.block);

  let exitCode = 0;
  let stdout = '';
  let stderr = '';
  if (blockText && cfg.mode === 'block') {
    exitCode = 2;
    stderr = [blockText, warnLines].filter(Boolean).join('\n');
  } else {
    let text = warnLines;
    if (blockText) {
      // warn mode: say what would have happened. The tool call goes ahead, so "Nothing was installed" would be false.
      const lines = blockText.split('\n');
      lines[0] = 'BANSHEE WOULD HAVE BLOCKED THIS TOOL CALL (mode is warn, so it was allowed).';
      text = [lines.map((l) => `banshee warning: ${l}`).join('\n'), warnLines].filter(Boolean).join('\n');
    }
    // Kiro CLI may not surface PreToolUse stdout, so the same text goes to stderr.
    stdout = text;
    stderr = text;
  }

  const t = typeof now === 'function' ? now() : now;
  const event = {
    type: 'verdict',
    at: new Date(t).toISOString(),
    session: typeof payload.session_id === 'string' ? payload.session_id : null,
    tool: toolName || null,
    action: redactAction(action),
    blocked: exitCode === 2,
    results: [
      ...verdicts.map((v) => ({
        ecosystem: v.ref.ecosystem,
        name: v.ref.name,
        verdict: v.verdict,
        signals: v.signals.map((s) => s.id),
        suggestion: v.suggestion ? v.suggestion.name : null,
      })),
      ...groups.map((g) => ({
        ecosystem: 'web',
        name: g.registrable ? g.name : redactAction(g.name),
        verdict: g.verdict.verdict,
        signals: reportedSignals(g.verdict).map((s) => s.id),
        suggestion: g.verdict.suggestion ? g.verdict.suggestion.name : null,
      })),
    ],
  };
  return { exitCode, stdout, stderr, event };
}
