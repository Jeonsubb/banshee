// Extract package references from shell commands. Isomorphic, never throws.
import { normalizeName } from './names.js';
import { extractFromManifest } from './parse-manifest.js';

/** @typedef {import('./names.js').Ecosystem} Ecosystem */
/** @typedef {{ ecosystem: Ecosystem, name: string, raw: string, source: 'command'|'manifest'|'text', origin: string, privateIndex?: boolean }} PackageRef */
/** @typedef {{ t: 'word'|'op', v: string }} Token */

const MAX_DEPTH = 4;

// ---------------------------------------------------------------------------
// Tokenizer

/**
 * Index just past the `$(...)` that starts at `i`. Copes with nested parens and quotes.
 * @param {string} s
 * @param {number} i index of `$`
 */
function skipSubshell(s, i) {
  let depth = 0;
  let j = i + 1; // at '('
  for (; j < s.length; j++) {
    const c = s[j];
    if (c === '\\') j++;
    else if (c === "'") {
      const e = s.indexOf("'", j + 1);
      if (e < 0) return s.length;
      j = e;
    } else if (c === '"') {
      for (j++; j < s.length && s[j] !== '"'; j++) if (s[j] === '\\') j++;
    } else if (c === '(') depth++;
    else if (c === ')') {
      depth--;
      if (depth === 0) return j + 1;
    }
  }
  return s.length;
}

/**
 * Index just past the backtick span that starts at `i`.
 * @param {string} s
 * @param {number} i index of the opening backtick
 */
function skipBackticks(s, i) {
  for (let j = i + 1; j < s.length; j++) {
    if (s[j] === '\\') j++;
    else if (s[j] === '`') return j + 1;
  }
  return s.length;
}

/**
 * Split a shell command into words and operators. Never throws.
 * @param {string} cmd
 * @returns {Token[]}
 */
export function tokenize(cmd) {
  /** @type {Token[]} */
  const out = [];
  const s = typeof cmd === 'string' ? cmd : '';
  const n = s.length;
  let word = '';
  let inWord = false;
  const flush = () => {
    if (inWord) out.push({ t: 'word', v: word });
    word = '';
    inWord = false;
  };
  const op = (/** @type {string} */ v) => {
    flush();
    out.push({ t: 'op', v });
  };
  let i = 0;
  while (i < n) {
    const c = s[i];
    if (c === '\\') {
      if (s[i + 1] === '\n') i += 2;
      else if (s[i + 1] === '\r' && s[i + 2] === '\n') i += 3;
      else if (i + 1 < n) {
        word += s[i + 1];
        inWord = true;
        i += 2;
      } else i++;
    } else if (c === "'") {
      inWord = true;
      const e = s.indexOf("'", i + 1);
      if (e < 0) {
        word += s.slice(i + 1);
        i = n;
      } else {
        word += s.slice(i + 1, e);
        i = e + 1;
      }
    } else if (c === '"') {
      inWord = true;
      i++;
      while (i < n && s[i] !== '"') {
        const d = s[i];
        if (d === '\\' && i + 1 < n) {
          const nx = s[i + 1];
          if (nx === '\n') i += 2;
          else if (nx === '"' || nx === '\\' || nx === '$' || nx === '`') {
            word += nx;
            i += 2;
          } else {
            word += '\\';
            i++;
          }
        } else if (d === '$' && s[i + 1] === '(') {
          const e = skipSubshell(s, i);
          word += s.slice(i, e);
          i = e;
        } else if (d === '`') {
          const e = skipBackticks(s, i);
          word += s.slice(i, e);
          i = e;
        } else {
          word += d;
          i++;
        }
      }
      i++; // closing quote (or past the end when unterminated)
    } else if (c === '$' && s[i + 1] === '(') {
      inWord = true;
      const e = skipSubshell(s, i);
      word += s.slice(i, e);
      i = e;
    } else if (c === '`') {
      inWord = true;
      const e = skipBackticks(s, i);
      word += s.slice(i, e);
      i = e;
    } else if (c === ' ' || c === '\t' || c === '\r') {
      flush();
      i++;
    } else if (c === '\n') {
      op('\n');
      i++;
    } else if (c === '#' && !inWord) {
      while (i < n && s[i] !== '\n') i++; // comment
    } else if (c === '&' && s[i + 1] === '&') {
      op('&&');
      i += 2;
    } else if (c === '|' && s[i + 1] === '|') {
      op('||');
      i += 2;
    } else if (c === '&' && inWord && (word.endsWith('>') || word.endsWith('<'))) {
      word += c; // redirection such as 2>&1
      i++;
    } else if (c === ';' || c === '|' || c === '&' || c === '(' || c === ')') {
      op(c);
      i++;
    } else {
      word += c;
      inWord = true;
      i++;
    }
  }
  flush();
  return out;
}

/**
 * Group words into simple commands. Empty commands are dropped.
 * @param {Token[]} tokens
 * @returns {string[][]}
 */
export function splitCommands(tokens) {
  /** @type {string[][]} */
  const cmds = [];
  let cur = [];
  for (const tok of Array.isArray(tokens) ? tokens : []) {
    if (tok.t === 'word') cur.push(tok.v);
    else {
      if (cur.length) cmds.push(cur);
      cur = [];
    }
  }
  if (cur.length) cmds.push(cur);
  return cmds;
}

// ---------------------------------------------------------------------------
// Spec parsing

const SKIP_START = ['file:', 'link:', 'workspace:', 'git+', 'git:', 'github:', 'gitlab:', 'bitbucket:', 'jsr:', 'http:', 'https:'];
const SKIP_END = ['.tgz', '.tar.gz', '.whl', '.zip'];

/**
 * True when a registry-style value (a version range or a spec) points somewhere other than the registry.
 * Unlike the spec-level skip, `~1.2` and `-` are not treated as paths, so it is safe for version ranges.
 * @param {string} value
 * @returns {boolean}
 */
export function isNonRegistryValue(value) {
  const v = String(value).trim().toLowerCase();
  if (v.includes('://')) return true;
  if (SKIP_START.some((p) => v.startsWith(p))) return true;
  if (SKIP_END.some((e) => v.endsWith(e))) return true;
  if (v === '.' || v === '..' || v.startsWith('./') || v.startsWith('../') || v.startsWith('/') || v.startsWith('~/')) return true;
  return /^[\w.-]+\/[\w.-]+(#.*)?$/.test(v); // GitHub user/repo shorthand
}

/**
 * Common skip rules for a whole spec.
 * Note: design.md says "starts with `http`"; that would skip real packages such as `httpx` and
 * `http-server`, so this matches `http:` and `https:` (URLs are also caught by `://`).
 * @param {string} spec
 * @returns {boolean}
 */
function commonSkip(spec) {
  const s = spec.trim();
  if (!s) return true;
  if (/^[./~-]/.test(s)) return true;
  if (s.includes('://')) return true;
  const l = s.toLowerCase();
  return SKIP_START.some((p) => l.startsWith(p)) || SKIP_END.some((e) => l.endsWith(e));
}

/**
 * @param {string} spec
 * @returns {string|null}
 */
function parseNpmSpec(spec) {
  const s = spec.trim();
  if (s.startsWith('npm:')) return parseNpmSpec(s.slice(4)); // bare `npm:real@range`
  const at = s.indexOf('@', 1); // skips the scope marker of `@scope/name`
  let name = s;
  if (at > 0) {
    name = s.slice(0, at);
    const range = s.slice(at + 1);
    if (range.startsWith('npm:')) return parseNpmSpec(range.slice(4)); // alias@npm:real@range
    if (isNonRegistryValue(range)) return null;
  }
  if (!name.startsWith('@') && name.includes('/')) return null; // user/repo shorthand
  return normalizeName('npm', name) || null;
}

/**
 * @param {string} spec
 * @returns {string|null}
 */
function parsePypiSpec(spec) {
  const whole = spec.trim();
  if (whole.includes(' @ ')) return null; // PEP 508 direct reference
  let s = whole.split(';')[0].trim();
  s = s.replace(/\[[^\]]*\]/g, '');
  const m = /===|==|>=|<=|~=|!=|[<>=@\s]/.exec(s);
  if (m) s = s.slice(0, m.index);
  return normalizeName('pypi', s) || null;
}

/**
 * Reduce a package spec to a normalized package name, or null when it is not a registry package.
 * @param {Ecosystem} eco
 * @param {string} spec
 * @returns {string|null}
 */
export function parseSpec(eco, spec) {
  try {
    if (typeof spec !== 'string' || commonSkip(spec)) return null;
    if (eco === 'npm') return parseNpmSpec(spec);
    if (eco === 'pypi') return parsePypiSpec(spec);
    return null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Command extraction

const NPM_INSTALL_VERBS = new Set(['install', 'i', 'in', 'ins', 'inst', 'insta', 'instal', 'isnt', 'isnta', 'isntal', 'isntall', 'add']);

const NPM_VALUE = new Set(['--registry', '--prefix', '-w', '--workspace', '--tag', '--cache', '--userconfig', '--omit', '--include', '--scope']);
// pnpm, yarn and bun: `-w` is a boolean there, and they have their own directory/filter flags.
const JS_VALUE = new Set(['--registry', '--prefix', '--tag', '--cache', '--userconfig', '--omit', '--include', '--scope', '--filter', '-F', '--cwd', '-C', '--dir']);
const JS_EXEC_EXTRA = ['-c', '--call'];

const PIP_VALUE = new Set([
  '-r', '--requirement', '-c', '--constraint', '-e', '--editable', '-i', '--index-url', '--extra-index-url', '-t', '--target',
  '-f', '--find-links', '--prefix', '--root', '--src', '--python-version', '--platform', '--implementation', '--abi',
  '--progress-bar', '--cache-dir', '--log', '--proxy', '--retries', '--timeout', '--trusted-host', '--report', '--python', '-p',
  '--index', '--default-index',
]);
// uv add / poetry add / uv tool install / uvx / pipx run take more value flags; `--editable` is boolean for add.
const PY_EXTRA_VALUE = ['--group', '-G', '--optional', '--extra', '-E', '--extras', '--source', '--project', '--directory', '-C', '--package', '--rev', '--tag', '--branch', '--bounds', '--resolution', '--prerelease', '--constraints', '--requirements'];
const PY_VALUE = new Set([...PIP_VALUE, ...PY_EXTRA_VALUE]);
const PY_ADD_VALUE = new Set([...PY_VALUE].filter((f) => f !== '-e' && f !== '--editable'));

const REQ_FLAGS = new Set(['-r', '--requirement']);
const INDEX_FLAGS = new Set(['-i', '--index-url', '--extra-index-url', '--registry', '--index', '--default-index']);
const NPM_EXEC_SPEC_FLAGS = new Set(['-p', '--package']);
const PY_EXEC_SPEC_FLAGS = new Set(['--from', '--with', '--spec']);

const WRAPPERS_PLAIN = new Set(['time', 'nohup', 'exec', 'command', 'noglob']);
const LEADING_KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', '{']);
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

/** @param {string} w */
function baseName(w) {
  const b = w.slice(w.lastIndexOf('/') + 1);
  return b.replace(/\.(exe|cmd|bat)$/i, '');
}

/**
 * Index of the first positional word at or after `from`, skipping flags (and their values).
 * @param {string[]} args
 * @param {number} from
 * @param {Set<string>} valueFlags
 * @returns {number} -1 when there is none
 */
function nextPositional(args, from, valueFlags) {
  for (let k = from; k < args.length; k++) {
    const w = args[k];
    if (w === '--') return k + 1 < args.length ? k + 1 : -1;
    if (isRedirect(w)) {
      if (/^\d*(>>?|<)$/.test(w)) k++;
      continue;
    }
    if (w.startsWith('-') && w.length > 1) {
      if (!w.includes('=') && valueFlags.has(w)) k++;
      continue;
    }
    return k;
  }
  return -1;
}

/**
 * @param {string} flag
 * @param {boolean} py `-i` is only an index flag for Python tools
 */
function isIndexFlag(flag, py) {
  return INDEX_FLAGS.has(flag) && (py || flag !== '-i');
}

/** @param {string} w */
function isRedirect(w) {
  return /^\d*(>>?|<)/.test(w);
}

/**
 * Collect package specs from an argument list.
 * @param {string[]} args words after the verb
 * @param {{ valueFlags: Set<string>, executor?: boolean, specFlags?: Set<string>, py?: boolean }} o
 */
function collect(args, o) {
  /** @type {string[]} */
  const specs = [];
  /** @type {string[]} */
  const reqFiles = [];
  let privateIndex = false;
  let sawSpecFlag = false;
  let rest = false; // after `--`
  for (let k = 0; k < args.length; k++) {
    const w = args[k];
    if (!rest && w === '--') {
      rest = true;
      continue;
    }
    if (!rest && isRedirect(w)) {
      if (/^\d*(>>?|<)$/.test(w)) k++;
      continue;
    }
    if (!rest && w.startsWith('-') && w.length > 1) {
      let flag = w;
      /** @type {string|null} */
      let value = null;
      const eq = w.startsWith('--') ? w.indexOf('=') : -1;
      if (eq > 0) {
        flag = w.slice(0, eq);
        value = w.slice(eq + 1);
      } else if (o.py && /^-[ri]./.test(w)) {
        flag = w.slice(0, 2); // `-rrequirements.txt`, `-ihttps://...`
        value = w.slice(2);
      } else if (o.valueFlags.has(w) || o.specFlags?.has(w)) {
        value = k + 1 < args.length ? args[k + 1] : null;
        k++;
      }
      if (isIndexFlag(flag, !!o.py)) privateIndex = true;
      if (value !== null) {
        if (o.py && REQ_FLAGS.has(flag)) reqFiles.push(value);
        else if (o.specFlags?.has(flag)) {
          specs.push(value);
          sawSpecFlag = true;
        }
      }
      continue;
    }
    if (o.executor) {
      // The first positional is the package to run, unless -p/--from named the packages and this is the command.
      if (!sawSpecFlag) specs.push(w);
      break;
    }
    specs.push(w);
  }
  return { specs, reqFiles, privateIndex };
}

/**
 * @param {string[]} words one simple command
 * @param {{ readFile?: (path: string) => string|null, cwd?: string }} opts
 * @param {string} origin
 * @param {PackageRef[]} refs
 * @param {number} depth
 */
function processSimple(words, opts, origin, refs, depth) {
  let i = 0;
  for (;;) {
    const w = words[i];
    if (w === undefined) return;
    if (ASSIGNMENT.test(w) || LEADING_KEYWORDS.has(w)) {
      i++;
      continue;
    }
    const b = baseName(w);
    if (b === 'sudo' || b === 'doas') {
      i++;
      while (i < words.length && words[i].startsWith('-')) {
        const f = words[i++];
        if (f === '-u' || f === '-g' || f === '--user' || f === '--group') i++;
      }
      continue;
    }
    if (b === 'env') {
      i++;
      while (i < words.length && words[i].startsWith('-')) {
        const f = words[i++];
        if (f === '-u') i++;
      }
      continue;
    }
    if (WRAPPERS_PLAIN.has(b)) {
      i++;
      while (i < words.length && words[i].startsWith('-')) i++;
      continue;
    }
    break;
  }

  const prog = baseName(words[i]);
  const args = words.slice(i + 1);

  if (prog === 'bash' || prog === 'sh' || prog === 'zsh') {
    const c = args.findIndex((a) => /^-[A-Za-z]*c[A-Za-z]*$/.test(a));
    if (c >= 0 && typeof args[c + 1] === 'string' && depth < MAX_DEPTH) {
      extract(args[c + 1], opts, origin, refs, depth + 1);
    }
    return;
  }

  const plan = classify(prog, args);
  if (!plan) return;
  const eco = plan.eco;
  const got = collect(plan.args, plan);
  // Index flags written before the verb (`pnpm --registry X add foo`) also count.
  const pre = args.slice(0, args.length - plan.args.length);
  if (pre.some((a) => isIndexFlag(a.split('=')[0], eco === 'pypi'))) got.privateIndex = true;
  /** @param {PackageRef} r */
  const mark = (r) => {
    if (got.privateIndex) r.privateIndex = true;
    return r;
  };
  for (const raw of got.specs) {
    const name = parseSpec(eco, raw);
    if (name) refs.push(mark({ ecosystem: eco, name, raw, source: 'command', origin }));
  }
  if (eco === 'pypi' && typeof opts.readFile === 'function') {
    for (const file of got.reqFiles) {
      let content = null;
      try {
        content = opts.readFile(file);
      } catch {
        content = null;
      }
      if (typeof content !== 'string') continue;
      for (const r of extractFromManifest('requirements.txt', content)) refs.push(mark({ ...r, origin: file }));
    }
  }
}

/**
 * Decide whether a simple command installs packages, and which argument list holds the specs.
 * @param {string} prog basename of the program
 * @param {string[]} args
 * @returns {null | { eco: Ecosystem, args: string[], valueFlags: Set<string>, executor?: boolean, specFlags?: Set<string>, py?: boolean }}
 */
function classify(prog, args) {
  /** @type {(eco: Ecosystem, a: string[], valueFlags: Set<string>, extra?: object) => any} */
  const plan = (eco, a, valueFlags, extra = {}) => ({ eco, args: a, valueFlags, ...extra });
  const jsExec = (/** @type {string[]} */ a, /** @type {Set<string>} */ vf) =>
    plan('npm', a, new Set([...vf, ...JS_EXEC_EXTRA]), { executor: true, specFlags: NPM_EXEC_SPEC_FLAGS });
  const pyExec = (/** @type {string[]} */ a) =>
    plan('pypi', a, PY_VALUE, { executor: true, specFlags: PY_EXEC_SPEC_FLAGS, py: true });
  const pySpecs = (/** @type {string[]} */ a, /** @type {Set<string>} */ vf = PY_VALUE, withFlag = false) =>
    plan('pypi', a, vf, { py: true, specFlags: withFlag ? new Set(['--with']) : undefined });

  /** @param {string[]} a @param {Set<string>} vf */
  const verbOf = (a, vf) => {
    const k = nextPositional(a, 0, vf);
    return k < 0 ? null : { verb: a[k], rest: a.slice(k + 1), index: k };
  };

  if (prog === 'npm') {
    const v = verbOf(args, NPM_VALUE);
    if (!v) return null;
    if (NPM_INSTALL_VERBS.has(v.verb)) return plan('npm', v.rest, NPM_VALUE);
    if (v.verb === 'exec') return jsExec(v.rest, NPM_VALUE);
    return null;
  }
  if (prog === 'npx') return jsExec(args, NPM_VALUE);
  if (prog === 'pnpm') {
    const v = verbOf(args, JS_VALUE);
    if (!v) return null;
    if (v.verb === 'add' || v.verb === 'install' || v.verb === 'i') return plan('npm', v.rest, JS_VALUE);
    if (v.verb === 'dlx') return jsExec(v.rest, JS_VALUE);
    return null;
  }
  if (prog === 'yarn') {
    let v = verbOf(args, JS_VALUE);
    if (v && v.verb === 'global') v = verbOf(v.rest, JS_VALUE);
    if (!v) return null;
    if (v.verb === 'add') return plan('npm', v.rest, JS_VALUE);
    if (v.verb === 'dlx') return jsExec(v.rest, JS_VALUE);
    return null;
  }
  if (prog === 'bun') {
    const v = verbOf(args, JS_VALUE);
    if (v && ['add', 'install', 'i', 'a'].includes(v.verb)) return plan('npm', v.rest, JS_VALUE);
    return null;
  }
  if (prog === 'bunx') return jsExec(args, JS_VALUE);

  if (/^pip(\d+(\.\d+)*)?$/.test(prog)) return pipInstall(args);
  if (/^(python|py)(\d+(\.\d+)*)?$/.test(prog)) {
    for (let k = 0; k < args.length; k++) {
      if (args[k] === '-m') {
        const mod = args[k + 1];
        return mod && /^pip(\d+(\.\d+)*)?$/.test(mod) ? pipInstall(args.slice(k + 2)) : null;
      }
      if (!args[k].startsWith('-')) return null; // running a script, not a module
    }
    return null;
  }
  if (prog === 'uv') {
    const v = verbOf(args, PY_VALUE);
    if (!v) return null;
    if (v.verb === 'pip') return pipInstall(v.rest);
    if (v.verb === 'add') return pySpecs(v.rest, PY_ADD_VALUE);
    if (v.verb === 'tool') {
      const t = verbOf(v.rest, PY_VALUE);
      if (t && t.verb === 'install') return pySpecs(t.rest, PY_VALUE, true);
    }
    return null;
  }
  if (prog === 'poetry') {
    const v = verbOf(args, PY_ADD_VALUE);
    return v && v.verb === 'add' ? pySpecs(v.rest, PY_ADD_VALUE) : null;
  }
  if (prog === 'pipx') {
    const v = verbOf(args, PY_VALUE);
    if (!v) return null;
    if (v.verb === 'install') return pySpecs(v.rest, PY_VALUE);
    if (v.verb === 'run') return pyExec(v.rest);
    return null;
  }
  if (prog === 'uvx') return pyExec(args);
  return null;

  /** @param {string[]} a */
  function pipInstall(a) {
    const v = verbOf(a, PIP_VALUE);
    return v && v.verb === 'install' ? pySpecs(v.rest, PIP_VALUE) : null;
  }
}

/**
 * @param {string} cmd
 * @param {{ readFile?: (path: string) => string|null, cwd?: string }} opts
 * @param {string} origin
 * @param {PackageRef[]} refs
 * @param {number} depth
 */
function extract(cmd, opts, origin, refs, depth) {
  for (const words of splitCommands(tokenize(cmd))) {
    try {
      processSimple(words, opts, origin, refs, depth);
    } catch {
      // one malformed command must not hide the others
    }
  }
}

/**
 * Remove duplicate `ecosystem:name` pairs, first wins.
 * @param {PackageRef[]} refs
 * @returns {PackageRef[]}
 */
export function dedupeRefs(refs) {
  const seen = new Set();
  return refs.filter((r) => {
    const k = `${r.ecosystem}:${r.name}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/**
 * Find every package a shell command would install or run. Never throws.
 * `readFile(path)` is synchronous; the caller resolves relative paths against `cwd`.
 * @param {string} cmd
 * @param {{ readFile?: (path: string) => string|null, cwd?: string }} [opts]
 * @returns {PackageRef[]}
 */
export function extractFromCommand(cmd, opts = {}) {
  /** @type {PackageRef[]} */
  const refs = [];
  try {
    if (typeof cmd !== 'string') return [];
    extract(cmd, opts && typeof opts === 'object' ? opts : {}, cmd, refs, 0);
  } catch {
    // never throw
  }
  return dedupeRefs(refs);
}
