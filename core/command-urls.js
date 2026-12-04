// Find the remote locations a shell command fetches from or runs code from. Isomorphic, never throws.
// Design: .kiro/specs/banshee-agent-links/design.md, "v2 decisions", items 1 to 4.
import { tokenize } from './parse-command.js';
import { parseHost, COMMON_TLDS } from './domains.js';

/** @typedef {'exec'|'git'|'install'|'fetch'|'other'} UrlKind */
/**
 * `url` is the text as written (cut nowhere), `host` the parsed host without `www.`, port and userinfo.
 * `unparsable` marks an http(s) URL whose host could not be parsed (`https://$HOST/x.sh`); its `host` is ''.
 * @typedef {{ url: string, host: string, kind: UrlKind, unparsable?: true }} CommandUrl
 */

/** @typedef {{ words: string[], subs: Sub[], docs: Doc[] }} Stage */
/** A heredoc or here-string body read from standard input by the stage it belongs to. `expand` means `$( )` in it runs. @typedef {{ body: string, expand: boolean }} Doc */
/** @typedef {Stage[][]} Group segments (split on `&& || ; newline &`) of pipeline stages (split on `|`) */
/** `at` is the index in `words` of the word the substitution belongs to. @typedef {{ group: Group, at: number }} Sub */
/** @typedef {{ head: string, headWord: string, i: number, args: string[] }} StageInfo */
/** @typedef {{ url: string, host: string, kind: UrlKind, unparsable?: true }} Found */

const MAX_DEPTH = 5;
const KIND_RANK = { exec: 5, install: 4, git: 3, fetch: 2, other: 1 };

// ---------------------------------------------------------------------------
// Hosts

/**
 * @param {string} h dotted quad
 * @returns {number[]|null}
 */
function ipv4Parts(h) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!m) return null;
  const p = m.slice(1).map(Number);
  return p.every((n) => n <= 255) ? p : null;
}

/** @param {number[]} ip first two octets are enough */
function isLocalV4([a, b]) {
  return (
    a === 127 || a === 10 || (a === 0 && b === 0) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127)
  );
}

/**
 * Eight 16-bit groups of an IPv6 address, or null.
 * @param {string} h without brackets
 * @returns {number[]|null}
 */
function ipv6Groups(h) {
  let s = h;
  const dot = s.lastIndexOf('.');
  if (dot >= 0) {
    const colon = s.lastIndexOf(':');
    const v4 = ipv4Parts(s.slice(colon + 1));
    if (!v4) return null;
    s = `${s.slice(0, colon + 1)}${((v4[0] << 8) | v4[1]).toString(16)}:${((v4[2] << 8) | v4[3]).toString(16)}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  /** @param {string} part */
  const toGroups = (part) => (part === '' ? [] : part.split(':'));
  const head = toGroups(halves[0]);
  const tail = halves.length === 2 ? toGroups(halves[1]) : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const all = [...head, ...Array(halves.length === 2 ? missing : 0).fill('0'), ...tail];
  if (all.length !== 8 || !all.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null;
  return all.map((g) => parseInt(g, 16));
}

/** @param {string} h */
function isLocalV6(h) {
  const g = ipv6Groups(h);
  if (!g) return false;
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return isLocalV4([g[6] >> 8, g[6] & 255]); // IPv4-mapped
  if (g.slice(0, 7).every((x) => x === 0) && g[7] <= 1) return true; // :: and ::1
  return (g[0] & 0xfe00) === 0xfc00 || (g[0] & 0xffc0) === 0xfe80; // fc00::/7, fe80::/10
}

const LOCAL_SUFFIXES = ['.local', '.localhost', '.internal', '.test', '.example', '.invalid', '.lan', '.corp', '.home', '.intranet', '.home.arpa', '.private'];

/**
 * Is this host the user's own machine or network, not the internet? (design v2 item 4)
 * Accepts a bare host, an IP, or a bracketed IPv6 literal. Never throws.
 * @param {unknown} host
 * @returns {boolean}
 */
export function isLocalHost(host) {
  try {
    if (typeof host !== 'string') return false;
    let h = host.trim().toLowerCase();
    if (h.startsWith('[')) h = h.slice(1, h.indexOf(']') < 0 ? undefined : h.indexOf(']'));
    else if (/^[^:]+:\d+$/.test(h)) h = h.slice(0, h.lastIndexOf(':'));
    h = h.replace(/\.$/, '');
    if (!h) return false;
    if (h.includes(':')) return isLocalV6(h);
    const v4 = ipv4Parts(h);
    if (v4) return isLocalV4(v4);
    if (h === 'localhost') return true;
    return LOCAL_SUFFIXES.some((s) => h.endsWith(s) || h === s.slice(1));
  } catch {
    return false;
  }
}

/**
 * Host part of an authority (`user:pw@host:port`), lowercased; IPv6 keeps its brackets.
 * @param {string} authority
 * @returns {string}
 */
function hostOfAuthority(authority) {
  let a = authority.slice(authority.lastIndexOf('@') + 1);
  if (a.startsWith('[')) {
    const close = a.indexOf(']');
    return (close < 0 ? a : a.slice(0, close + 1)).toLowerCase();
  }
  const colon = a.lastIndexOf(':');
  if (colon >= 0 && /^:\d*$/.test(a.slice(colon))) a = a.slice(0, colon);
  return a.toLowerCase();
}

/**
 * Text between `://` and the first `/`, `?`, `#` or backslash.
 * @param {string} url
 * @returns {string}
 */
function authorityOf(url) {
  const rest = url.slice(url.indexOf('://') + 3);
  const end = rest.search(/[/?#\\]/);
  return end < 0 ? rest : rest.slice(0, end);
}

const SCP_RE = /^(?:([^\s@/:]+)@)?(\[[0-9a-f:.]+\]|[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?):(?!\/\/)(.+)$/i;
const REMOTE_SCHEME_RE = /^(?:git\+(?:https?|ssh|git)|ssh|git):\/\//i;

/**
 * Turn a git remote into the plain `https://<host>/` that `parseHost` and the link judge understand:
 * `ssh://[user@]host[:port]/…`, `git://…`, `git+https://…`, `git+ssh://…`, `git+git://…` and scp-like `[user@]host:path`.
 * A plain `http(s)://` URL is returned unchanged. Returns null for anything else (local paths, `C:\x`, `HEAD:file`).
 * An scp-like address needs a `user@` or a dot in the host, so `main:main` is not a remote.
 * @param {unknown} u
 * @returns {string|null}
 */
export function normalizeRemote(u) {
  try {
    if (typeof u !== 'string') return null;
    const s = u.trim();
    if (!s) return null;
    if (/^https?:\/\//i.test(s)) return s;
    if (REMOTE_SCHEME_RE.test(s)) {
      const host = hostOfAuthority(authorityOf(s));
      return host ? `https://${host}/` : null;
    }
    if (s.includes('://')) return null;
    const m = SCP_RE.exec(s);
    if (!m || !(m[1] || m[2].includes('.'))) return null;
    return `https://${m[2].toLowerCase()}/`;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Parsing a command into segments, pipeline stages and substitutions

/**
 * Index of the `)` that closes the `(` at `i`, or the end of the string.
 * @param {string} s
 * @param {number} i
 */
function matchParen(s, i) {
  let depth = 0;
  for (let j = i; j < s.length; j++) {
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
      if (depth === 0) return j;
    }
  }
  return s.length;
}

/** @returns {Stage} */
const newStage = () => ({ words: [], subs: [], docs: [] });

// Heredoc bodies are cut out of the text before it is tokenized and replaced by `<<< \u0001N\u0001`, so a body is never read as commands
// by accident. `docs[N]` holds the body. Callers strip `\u0001` from the user's text first.
const DOC_MARK = /^\u0001(\d+)\u0001$/;

/**
 * @param {string} s
 * @param {number} i index of the opening backtick
 * @returns {number} index just past the closing backtick
 */
function skipTicks(s, i) {
  for (let j = i + 1; j < s.length; j++) {
    if (s[j] === '\\') j++;
    else if (s[j] === '`') return j + 1;
  }
  return s.length;
}

/**
 * Read the delimiter word after `<<` or `<<-` at `j`.
 * @param {string} s
 * @param {number} j
 * @returns {{ delim: string, quoted: boolean, end: number }|null} null when it does not look like a heredoc delimiter (`1<<2`)
 */
function readDelimiter(s, j) {
  const start = j;
  let delim = '';
  let quoted = false;
  while (j < s.length && !/[\s;&|<>()]/.test(s[j])) {
    const c = s[j];
    if (c === "'" || c === '"') {
      const e = s.indexOf(c, j + 1);
      if (e < 0) return null;
      delim += s.slice(j + 1, e);
      quoted = true;
      j = e + 1;
    } else if (c === '\\') {
      if (j + 1 >= s.length) return null;
      delim += s[j + 1];
      quoted = true;
      j += 2;
    } else if (c === '$' || c === '`') {
      return null;
    } else {
      delim += c;
      j++;
    }
  }
  if (!/^[A-Za-z_]/.test(delim) || !/^[A-Za-z_'"\\]/.test(s[start])) return null;
  return { delim, quoted, end: j };
}

/**
 * Cut heredoc bodies out of a command. Only a heredoc whose terminator line exists is cut; otherwise the text stays as it was.
 * @param {string} s
 * @param {Doc[]} docs receives the bodies; the placeholder carries the index
 * @returns {string}
 */
function cutHeredocs(s, docs) {
  if (!s.includes('<<')) return s;
  /** @type {Array<{ delim: string, strip: boolean, index: number }>} */
  let pending = [];
  /** @type {Array<{ k: 'c'|'q', d: number, sub: boolean }>} */
  const stack = [{ k: 'c', d: 0, sub: false }];
  let out = '';
  let last = 0;
  let i = 0;
  while (i < s.length) {
    const top = stack[stack.length - 1];
    const c = s[i];
    if (top.k === 'q') {
      if (c === '\\') i += 2;
      else if (c === '"') {
        stack.pop();
        i++;
      } else if (c === '$' && s[i + 1] === '(') {
        stack.push({ k: 'c', d: 0, sub: true });
        i += 2;
      } else if (c === '`') i = skipTicks(s, i);
      else i++;
    } else if (c === '\\') i += 2;
    else if (c === "'") {
      const e = s.indexOf("'", i + 1);
      i = e < 0 ? s.length : e + 1;
    } else if (c === '"') {
      stack.push({ k: 'q', d: 0, sub: false });
      i++;
    } else if (c === '`') i = skipTicks(s, i);
    else if (c === '#' && (i === 0 || /[\s;&|(]/.test(s[i - 1]))) {
      const e = s.indexOf('\n', i);
      i = e < 0 ? s.length : e;
    } else if (c === '(') {
      top.d++;
      i++;
    } else if (c === ')') {
      if (top.d > 0) top.d--;
      else if (top.sub && stack.length > 1) stack.pop();
      i++;
    } else if (c === '<' && s[i + 1] === '<') {
      if (s[i + 2] === '<') {
        i += 3; // here-string, handled when the tokens are walked
        continue;
      }
      const strip = s[i + 2] === '-';
      let j = i + (strip ? 3 : 2);
      while (s[j] === ' ' || s[j] === '\t') j++;
      const d = readDelimiter(s, j);
      if (!d) {
        i += 2;
        continue;
      }
      const index = docs.length;
      docs.push({ body: '', expand: !d.quoted });
      pending.push({ delim: d.delim, strip, index });
      out += `${s.slice(last, i)} <<< \u0001${index}\u0001 `;
      last = d.end;
      i = d.end;
    } else if (c === '\n' && pending.length) {
      let pos = i + 1;
      /** @type {string[]} */
      const bodies = [];
      for (const h of pending) {
        /** @type {string[]} */
        const lines = [];
        let closed = false;
        while (pos < s.length) {
          const e = s.indexOf('\n', pos);
          const line = s.slice(pos, e < 0 ? s.length : e).replace(/\r$/, '');
          pos = e < 0 ? s.length : e + 1;
          if ((h.strip ? line.replace(/^\t+/, '') : line) === h.delim) {
            closed = true;
            break;
          }
          lines.push(line);
        }
        if (!closed) break;
        bodies.push(lines.join('\n'));
      }
      const closedAll = bodies.length === pending.length; // otherwise leave every body in the text, as before
      if (closedAll) pending.forEach((h, k) => (docs[h.index].body = bodies[k]));
      pending = [];
      out += s.slice(last, i + 1);
      last = closedAll ? pos : i + 1;
      i = last;
    } else i++;
  }
  return out + s.slice(last);
}


/**
 * Add the `$( … )` and backtick substitutions inside one word as subs of the stage.
 * @param {Stage} stage
 * @param {string} w
 * @param {number} at
 * @param {number} depth
 * @param {Doc[]} docs
 */
function addWordSubs(stage, w, at, depth, docs) {
  if (!w.includes('$(') && !w.includes('`')) return;
  for (let i = 0; i < w.length; i++) {
    if (w[i] === '$' && w[i + 1] === '(') {
      const end = matchParen(w, i + 1);
      stage.subs.push({ group: parseText(w.slice(i + 2, end), depth + 1, docs), at });
      i = end;
    } else if (w[i] === '`') {
      let end = i + 1;
      while (end < w.length && w[end] !== '`') end += w[end] === '\\' ? 2 : 1;
      stage.subs.push({ group: parseText(w.slice(i + 1, Math.min(end, w.length)), depth + 1, docs), at });
      i = end;
    } else if (w[i] === '\\') i++;
  }
}

/**
 * @param {string} text
 * @param {number} depth
 * @param {Doc[]} docs heredoc bodies of the whole command; this text may add more
 * @returns {Group}
 */
function parseText(text, depth, docs) {
  return depth > MAX_DEPTH ? [] : parseTokens(tokenize(cutHeredocs(text, docs)), { i: 0 }, depth, false, docs);
}

/**
 * Walk tokens. `|` splits stages; `&& || ; newline &` split segments; `( … )`, `<( … )` and `$( … )` become subs.
 * @param {import('./parse-command.js').Token[]} tokens
 * @param {{ i: number }} cur
 * @param {number} depth
 * @param {boolean} inParen
 * @param {Doc[]} docs
 * @returns {Group}
 */
function parseTokens(tokens, cur, depth, inParen, docs) {
  /** @type {Group} */
  const group = [];
  /** @type {Stage[]} */
  let stages = [];
  let stage = newStage();
  const endStage = () => {
    if (stage.words.length || stage.subs.length || stage.docs.length) stages.push(stage);
    stage = newStage();
  };
  const endSegment = () => {
    endStage();
    if (stages.length) group.push(stages);
    stages = [];
  };
  while (cur.i < tokens.length) {
    const tok = tokens[cur.i++];
    if (tok.t === 'word') {
      const here = /^\d*<<<(.*)$/s.exec(tok.v);
      if (here) {
        // `<<< word`, or the placeholder of a cut heredoc: a body the stage reads from stdin, not one of its words
        let body = here[1];
        if (body === '' && tokens[cur.i]?.t === 'word') body = tokens[cur.i++].v;
        const mark = DOC_MARK.exec(body);
        const doc = mark && docs[Number(mark[1])] ? docs[Number(mark[1])] : { body, expand: true };
        stage.docs.push(doc);
        if (doc.expand) addWordSubs(stage, doc.body, stage.words.length, depth, docs);
        continue;
      }
      stage.words.push(tok.v);
      addWordSubs(stage, tok.v, stage.words.length - 1, depth, docs);
    } else if (tok.v === '(') {
      if (depth >= MAX_DEPTH) {
        endSegment(); // too deep: read the rest flat instead of recursing
        continue;
      }
      const prev = tokens[cur.i - 2];
      const proc = prev?.t === 'word' && /[<>]$/.test(prev.v) && stage.words.length > 0; // <( ... ) and >( ... )
      const at = proc ? stage.words.length - 1 : stage.words.length;
      stage.subs.push({ group: parseTokens(tokens, cur, depth + 1, true, docs), at });
    } else if (tok.v === ')') {
      if (inParen) break;
    } else if (tok.v === '|') {
      endStage();
      if (tokens[cur.i]?.t === 'op' && tokens[cur.i].v === '&') cur.i++; // |&
    } else {
      endSegment();
    }
  }
  endSegment();
  return group;
}

// ---------------------------------------------------------------------------
// Program classification

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const LEADING = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', '{', 'time']);
const PLAIN_WRAPPERS = new Set(['command', 'exec', 'nohup', 'noglob', 'builtin']);
const SUDO_VALUE = new Set(['-u', '-g', '-h', '-p', '-C', '-D', '-R', '-T', '-U', '-r', '-t', '--user', '--group', '--host', '--prompt', '--chdir', '--role', '--type']);

const FETCHERS = new Set(['curl', 'wget', 'iwr', 'irm', 'invoke-webrequest', 'invoke-restmethod']);
const SHELLS = /^(?:sh|bash|zsh|dash|ksh|fish)$/;
const PYTHON = /^python(?:\d+(?:\.\d+)*)?$/;
const OTHER_INTERPRETERS = new Set(['perl', 'ruby', 'php', 'node', 'deno', 'bun', 'pwsh', 'powershell', 'iex', 'invoke-expression']);
const SOURCERS = new Set(['eval', 'source', '.']);
const STDIN_PATHS = new Set(['/dev/stdin', '/dev/fd/0', '/proc/self/fd/0']);
/** `(New-Object Net.WebClient).DownloadString('https://…')` fetches like curl does. */
const DOWNLOAD_WORD = /download(?:string|data|file)/i;

/** @param {string} w */
function baseName(w) {
  return w.slice(w.lastIndexOf('/') + 1).replace(/\.(exe|cmd|bat)$/i, '').toLowerCase();
}

/**
 * The program a stage runs, after assignments, `sudo`, `env`, `command`, `exec`, `nohup`, `time` and friends.
 * @param {string[]} words
 * @returns {StageInfo}
 */
function stageInfo(words) {
  let i = 0;
  for (;;) {
    const w = words[i];
    if (w === undefined) return { head: '', headWord: '', i: words.length, args: [] };
    if (ASSIGNMENT.test(w) || LEADING.has(w)) {
      i++;
      continue;
    }
    const b = baseName(w);
    if (b === 'sudo' || b === 'doas') {
      i++;
      while (i < words.length && words[i].startsWith('-')) {
        const f = words[i++];
        if (SUDO_VALUE.has(f)) i++;
      }
      continue;
    }
    if (b === 'env') {
      i++;
      while (i < words.length && (words[i].startsWith('-') || ASSIGNMENT.test(words[i]))) {
        const f = words[i++];
        if (f === '-u' || f === '-C' || f === '-S') i++;
      }
      continue;
    }
    if (b === 'timeout' || b === 'nice') {
      i++;
      while (i < words.length && words[i].startsWith('-')) {
        const f = words[i++];
        if (f === '-k' || f === '-s' || f === '-n') i++;
      }
      if (b === 'timeout' && /^\d+(?:\.\d+)?[smhd]?$/.test(words[i] ?? '')) i++;
      continue;
    }
    if (PLAIN_WRAPPERS.has(b)) {
      i++;
      while (i < words.length && words[i].startsWith('-')) i++;
      continue;
    }
    return { head: b, headWord: w, i, args: words.slice(i + 1) };
  }
}

/** @param {string} head */
function isInterpreter(head) {
  return SHELLS.test(head) || PYTHON.test(head) || OTHER_INTERPRETERS.has(head);
}

/** @param {string} head */
function isConsumer(head) {
  return isInterpreter(head) || SOURCERS.has(head);
}

/** @param {string} w */
const isRedirectWord = (w) => /^\d*[<>]+&?\d*$/.test(w);

/**
 * Does this interpreter take its program from standard input? `python3 -m json.tool`, `node -e`, `bash script.sh`
 * and `perl -ne` read data from the pipe; `bash`, `bash -s --`, `sh -`, `python3 -` and `iex` run it.
 * @param {StageInfo} info
 * @returns {boolean}
 */
function readsStdinAsCode(info) {
  const { head, args } = info;
  if (args.some((a) => STDIN_PATHS.has(a))) return true;
  if (head === 'iex' || head === 'invoke-expression') return true;
  if (head === 'deno' || head === 'bun') return args.includes('-');
  if (head === 'pwsh' || head === 'powershell') {
    const k = args.findIndex((a) => /^-(?:c|co|com|comm|comma|comman|command|f|fi|fil|file|e|ec|enc|encodedcommand)$/i.test(a));
    return k < 0 || args[k + 1] === '-';
  }
  /** @type {{ code: string, value: string, shell?: boolean, longCode?: string[], longValue?: string[] }} */
  let fam;
  if (SHELLS.test(head)) fam = { code: 'c', value: 'oO', shell: true };
  else if (PYTHON.test(head)) fam = { code: 'cm', value: 'WXQ' };
  else if (head === 'perl') fam = { code: 'eE', value: 'MmIdDVxC' };
  else if (head === 'ruby') fam = { code: 'e', value: 'IrCKxWE' };
  else if (head === 'php') fam = { code: 'rRBEFf', value: '' };
  else if (head === 'node') fam = { code: 'ep', value: 'r', longCode: ['--eval', '--print'], longValue: ['--require', '--import', '--loader', '--experimental-loader', '--input-type'] };
  else return false; // eval, source and . only read stdin through /dev/stdin, handled above
  let sawS = false;
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (a === '-') return true;
    if (a === '--') return sawS || k + 1 >= args.length;
    if (a.startsWith('--')) {
      const name = a.split('=')[0];
      if (fam.longCode?.includes(name)) return false;
      if (fam.longValue?.includes(name) && !a.includes('=')) k++;
      continue;
    }
    if (/^-[A-Za-z]+$/.test(a)) {
      const letters = a.slice(1);
      for (let q = 0; q < letters.length; q++) {
        const ch = letters[q];
        if (fam.code.includes(ch)) return false;
        if (fam.shell && ch === 's') sawS = true;
        if (fam.value.includes(ch)) {
          if (q === letters.length - 1) k++;
          break;
        }
      }
      continue;
    }
    if (a.startsWith('-') || isRedirectWord(a)) continue;
    return sawS; // the first positional is a script file
  }
  return true;
}

/**
 * Strings a stage runs as a command of its own: `sh -c '…'`, `eval '…'`, `su -c '…'`.
 * @param {StageInfo} info
 * @returns {string[]}
 */
function nestedCommands(info) {
  const { head, args } = info;
  if (head === 'eval') return args.length ? [args.join(' ')] : [];
  if (!SHELLS.test(head) && head !== 'su') return [];
  const k = args.findIndex((a) => /^-[A-Za-z]*c[A-Za-z]*$/.test(a) || a === '--command');
  return k >= 0 && typeof args[k + 1] === 'string' ? [args[k + 1]] : [];
}

/**
 * Is a substitution at word `at` the program or code the interpreter runs (`bash <(curl …)`, `sh -c "$(curl …)"`,
 * `eval "$(curl …)"`), as opposed to data for a script (`node app.js "$(curl …)"`)?
 * @param {Stage} stage
 * @param {StageInfo} info
 * @param {Sub} sub
 */
function isCodeSub(stage, info, sub) {
  if (sub.at <= info.i) return false;
  for (let k = info.i + 1; k < sub.at; k++) {
    const w = stage.words[k];
    if (!w.startsWith('-') && !isRedirectWord(w)) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Fetch programs: arguments, positionals, output file

const CURL_SHORT_VALUE = 'AbcCdeEFHKmoPrTuUwxXyYz';
const WGET_SHORT_VALUE = 'OoaPtTwUeiBlQAIRXD';
const CURL_LONG_VALUE = new Set([
  '--connect-timeout', '--max-time', '--retry', '--retry-delay', '--retry-max-time', '--header', '--data', '--data-raw', '--data-binary',
  '--data-urlencode', '--user', '--user-agent', '--referer', '--request', '--proxy', '--output', '--cookie', '--cookie-jar', '--cacert',
  '--cert', '--key', '--form', '--upload-file', '--write-out', '--limit-rate', '--resolve', '--config', '--dump-header', '--range',
  '--oauth2-bearer', '--interface', '--max-redirs', '--proxy-user', '--noproxy', '--connect-to', '--max-filesize', '--speed-limit',
]);
const WGET_LONG_VALUE = new Set([
  '--output-document', '--output-file', '--append-output', '--directory-prefix', '--tries', '--timeout', '--wait', '--user-agent', '--header',
  '--post-data', '--post-file', '--user', '--password', '--http-user', '--http-password', '--referer', '--execute', '--input-file', '--base',
  '--level', '--quota', '--limit-rate', '--ca-certificate', '--certificate', '--bind-address', '--proxy-user', '--proxy-password',
  '--save-cookies', '--load-cookies', '--accept', '--reject', '--domains', '--read-timeout', '--connect-timeout', '--dns-timeout',
]);
const PS_VALUE = new Set([
  '-outfile', '-headers', '-method', '-body', '-contenttype', '-useragent', '-timeoutsec', '-credential', '-infile', '-proxy',
  '-maximumredirection', '-websession', '-sessionvariable', '-token', '-authentication', '-certificate', '-certificatethumbprint',
  '-maximumretrycount', '-retryintervalsec', '-transferencoding', '-form', '-uri',
]);

/**
 * @param {string} head
 * @param {string[]} args
 * @returns {{ positionals: string[], out: string|null, remoteName: boolean }}
 */
function parseFetchArgs(head, args) {
  /** @type {string[]} */
  const positionals = [];
  /** @type {string|null} */
  let out = null;
  let remoteName = false;
  let rest = false;
  const wget = head === 'wget';
  const ps = head !== 'curl' && !wget;
  const shortValue = wget ? WGET_SHORT_VALUE : CURL_SHORT_VALUE;
  const longValue = wget ? WGET_LONG_VALUE : CURL_LONG_VALUE;
  const outLetter = wget ? 'O' : 'o';
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (rest || !a.startsWith('-') || a === '-') {
      if (!isRedirectWord(a)) positionals.push(a);
      else if (/^\d*[<>]+$/.test(a)) k++;
      continue;
    }
    if (a === '--') {
      rest = true;
      continue;
    }
    if (ps) {
      const name = a.toLowerCase();
      if (PS_VALUE.has(name)) {
        const v = args[++k];
        if (name === '-outfile') out = v ?? null;
        else if (name === '-uri' && v !== undefined) positionals.push(v);
      }
      continue;
    }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const name = eq > 0 ? a.slice(0, eq) : a;
      const glued = eq > 0;
      if (name === '--output' || name === '--output-document') out = glued ? a.slice(eq + 1) : (args[k + 1] ?? null);
      if (name === '--remote-name' || name === '--remote-name-all') remoteName = true;
      if (!glued && longValue.has(name)) k++;
      continue;
    }
    const letters = a.slice(1);
    for (let q = 0; q < letters.length; q++) {
      const ch = letters[q];
      if (shortValue.includes(ch)) {
        const glued = letters.slice(q + 1);
        const value = glued || args[k + 1] || '';
        if (!glued) k++;
        if (ch === outLetter) out = value;
        break;
      }
      if (!wget && ch === 'O') remoteName = true;
    }
  }
  return { positionals, out, remoteName };
}

/**
 * File name a URL downloads to by default (`install.sh`).
 * @param {string} url
 */
function remoteFileName(url) {
  const path = url.replace(/^[a-z+]+:\/\//i, '').split(/[?#]/)[0];
  const slash = path.indexOf('/');
  const last = slash < 0 ? '' : path.slice(path.lastIndexOf('/') + 1);
  return last || '';
}

/** @param {string} p */
const normPath = (p) => p.replace(/^(?:\.\/)+/, '');

// ---------------------------------------------------------------------------
// URL candidates in the words of one stage

const SCHEME_ANY = /^(?:git\+)?(?:https?|ssh|git):\/\//i;
const SCHEME_WEB = /^(?:https?|git\+(?:https?|ssh|git)):\/\//i;
const AMBIGUOUS_TLDS = new Set(['in', 'is', 'it', 'as', 'at', 'be', 'by', 'no', 'so', 'to', 'my', 'us', 'me', 'la', 'ly']);

/**
 * The URL a word carries, after a `NAME=` or `--flag=` prefix, and for installs after `name@` or `name @ `.
 * @param {string} word
 * @param {boolean} anyScheme git and install commands also take ssh:// and git://
 * @param {boolean} install
 * @returns {string|null}
 */
function urlOfWord(word, anyScheme, install) {
  let s = word;
  const prefix = /^(?:[A-Za-z_][A-Za-z0-9_]*|--?[A-Za-z][\w-]*)=/.exec(s);
  if (prefix) s = s.slice(prefix[0].length);
  const scheme = anyScheme ? SCHEME_ANY : SCHEME_WEB;
  if (install && !scheme.test(s)) {
    const at = /^\S*?\s*@\s*(?=(?:git\+)?(?:https?|ssh|git):\/\/)/.exec(s);
    if (at) s = s.slice(at[0].length);
  }
  return scheme.test(s) ? s : null;
}

/**
 * @param {string} url
 * @param {UrlKind} kind
 * @returns {Found|null} null for a local or non-internet host, or when there is no host at all
 */
function entryFor(url, kind) {
  const web = /^(?:git\+)?https?:\/\//i.test(url);
  const authority = authorityOf(url);
  if (authority === '') return null; // a bare `https://` is text, not a link
  const host = hostOfAuthority(authority);
  if (isLocalHost(host)) return null;
  const target = /^https?:\/\//i.test(url) ? `${url.slice(0, url.indexOf('://') + 3)}${authority}` : normalizeRemote(url);
  const p = target ? parseHost(target) : null;
  if (p) return isLocalHost(p.host) ? null : { url, host: p.host, kind };
  if (!web) return null;
  if (/^[a-z0-9-]+$/i.test(host)) return null; // a single-label name is on the user's own network
  return { url, host: '', kind, unparsable: true };
}

/**
 * A scheme-less first argument of curl or wget (`curl example.com/i.sh`).
 * @param {string} w
 * @returns {Found|null}
 */
function bareFetchEntry(w) {
  if (!/^[A-Za-z0-9]/.test(w) || w.includes('://') || w.includes('$')) return null;
  const authority = w.split(/[/?#]/, 1)[0];
  const host = hostOfAuthority(authority);
  if (!host.includes('.')) return null;
  const p = parseHost(w);
  if (!p) return null;
  if (!p.isIp) {
    if (!COMMON_TLDS.has(p.tld)) return null;
    if (AMBIGUOUS_TLDS.has(p.tld) && !/[/?#]/.test(w)) return null;
  }
  return isLocalHost(p.host) ? null : { url: w, host: p.host, kind: 'fetch' };
}

const GIT_GLOBAL_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--super-prefix']);
const GIT_VALUE = new Set([
  '-b', '--branch', '-o', '--origin', '-c', '--config', '--depth', '--reference', '--reference-if-able', '-j', '--jobs', '--template',
  '--separate-git-dir', '--filter', '--server-option', '-u', '--upload-pack', '--shallow-since', '--shallow-exclude', '--name', '--ref-format',
  '-t', '-m', '--track', '--master', '--bundle-uri',
]);

/**
 * @param {string[]} args
 * @param {number} from
 * @returns {string[]} words that are not flags or flag values
 */
function gitPositionals(args, from) {
  /** @type {string[]} */
  const out = [];
  for (let k = from; k < args.length; k++) {
    const a = args[k];
    if (a === '--') {
      out.push(...args.slice(k + 1));
      break;
    }
    if (a.startsWith('-') && a.length > 1) {
      if (GIT_VALUE.has(a)) k++;
      continue;
    }
    out.push(a);
  }
  return out;
}

/**
 * `git clone|submodule add|remote add|pull|fetch`: the word that holds the repository, or '' when the command has none.
 * @param {string[]} args words after `git`
 * @returns {{ repo: string }|null} null when this is not one of those git commands
 */
function gitPlan(args) {
  let k = 0;
  while (k < args.length && args[k].startsWith('-')) {
    const f = args[k++];
    if (GIT_GLOBAL_VALUE.has(f)) k++;
  }
  const sub = args[k];
  if (sub === undefined) return null;
  const pos = gitPositionals(args, k + 1);
  if (sub === 'clone' || sub === 'pull' || sub === 'fetch') return { repo: pos[0] ?? '' };
  if (sub === 'submodule' && pos[0] === 'add') return { repo: pos[1] ?? '' };
  if (sub === 'remote' && pos[0] === 'add') return { repo: pos[2] ?? '' };
  return null;
}

const INSTALL_VERBS = new Set(['install', 'i', 'in', 'ins', 'inst', 'insta', 'instal', 'isnt', 'isnta', 'isntal', 'isntall', 'add', 'dlx', 'exec', 'x', 'run']);
const EXECUTORS = new Set(['npx', 'bunx', 'uvx', 'pnpx']);
const PACKAGE_MANAGERS = new Set(['pipx', 'uv', 'poetry', 'npm', 'pnpm', 'yarn', 'bun']);

/**
 * Does this command install or run a package (so a URL argument is a package source)?
 * @param {string} head
 * @param {string[]} args
 */
function isInstallCommand(head, args) {
  if (EXECUTORS.has(head)) return true;
  const verbIn = (/** @type {string[]} */ list) => list.filter((a) => !a.startsWith('-')).slice(0, 3).some((a) => INSTALL_VERBS.has(a));
  if (/^pip(?:\d+(?:\.\d+)*)?$/.test(head) || PACKAGE_MANAGERS.has(head)) return verbIn(args);
  if (PYTHON.test(head)) {
    const m = args.indexOf('-m');
    return m >= 0 && /^pipx?$/.test(args[m + 1] ?? '') && verbIn(args.slice(m + 2));
  }
  return false;
}

// ---------------------------------------------------------------------------
// The walk

/**
 * @typedef {{ found: Found[], exec: boolean, docs: Doc[] }} State
 * @typedef {{ file: string, objs: Found[] }} Download
 */

/**
 * @param {Stage} stage
 * @param {StageInfo} info
 * @returns {boolean}
 */
function stageFetches(stage, info) {
  return FETCHERS.has(info.head) || stage.words.some((w) => DOWNLOAD_WORD.test(w)) || stage.subs.some((s) => groupFetches(s.group));
}

/** @param {Group} group */
function groupFetches(group) {
  return group.some((segment) => segment.some((stage) => stageFetches(stage, stageInfo(stage.words))));
}

/**
 * URLs in text that is only written or passed on (a heredoc or here-string no interpreter runs): kind `other`, so they never block.
 * @param {string} body
 * @param {State} st
 */
function addDataUrls(body, st) {
  for (const m of body.matchAll(/(?:git\+)?https?:\/\/[^\s'"`<>)\]},;]*/gi)) {
    const e = entryFor(m[0], 'other');
    if (e) st.found.push(e);
  }
}

/**
 * Collect the URLs of one stage into `st.found`.
 * @param {Stage} stage
 * @param {StageInfo} info
 * @param {State} st
 * @returns {{ objs: Found[], file: string|null }} the URLs found here and, for a download, the file it writes
 */
function collectStage(stage, info, st) {
  /** @type {Found[]} */
  const objs = [];
  /** @param {Found|null} e */
  const add = (e) => {
    if (e) {
      objs.push(e);
      st.found.push(e);
    }
  };
  const { head, args } = info;
  /** @type {UrlKind} */
  let kind = 'other';
  let anyScheme = false;
  let install = false;
  /** @type {string|null} */
  let file = null;
  /** @type {string|null} */
  let scp = null;
  if (FETCHERS.has(head)) {
    kind = 'fetch';
  } else if (head === 'git') {
    const plan = gitPlan(args);
    if (plan) {
      kind = 'git';
      anyScheme = true;
      scp = plan.repo;
    }
  } else if (isInstallCommand(head, args)) {
    kind = 'install';
    anyScheme = true;
    install = true;
  }
  for (const w of stage.words) {
    const u = urlOfWord(w, anyScheme, install);
    if (u) add(entryFor(u, kind));
  }
  if (kind === 'git' && scp && !SCHEME_ANY.test(scp)) {
    const remote = normalizeRemote(scp);
    const p = remote ? parseHost(remote) : null;
    if (p && !isLocalHost(p.host)) add({ url: scp, host: p.host, kind });
  }
  if (kind === 'fetch') {
    const parsed = parseFetchArgs(head, args);
    const first = parsed.positionals[0];
    if (first !== undefined) add(bareFetchEntry(first));
    const primary = objs[0]?.url;
    if (parsed.out !== null && parsed.out !== '-' && parsed.out !== '') file = normPath(parsed.out);
    else if (primary && (parsed.remoteName || head === 'wget') && parsed.out === null) file = remoteFileName(primary) || null;
  }
  return { objs, file };
}

/**
 * @param {Group} group
 * @param {State} st
 * @param {number} depth
 */
function walk(group, st, depth) {
  /** @type {Download[]} */
  const downloads = [];
  for (const segment of group) {
    /** @type {Download[]} */
    const fresh = [];
    let fetchedEarlier = false;
    const infos = segment.map((stage) => stageInfo(stage.words));
    for (let n = 0; n < segment.length; n++) {
      const stage = segment[n];
      const info = infos[n];
      const { objs, file } = collectStage(stage, info, st);
      for (const sub of stage.subs) walk(sub.group, st, depth + 1);
      if (depth < MAX_DEPTH) for (const text of nestedCommands(info)) walk(parseText(text, depth + 1, st.docs), st, depth + 1);
      if (stage.docs.length) {
        const runs = infos.slice(n).some((inf) => isConsumer(inf.head) && readsStdinAsCode(inf)); // this stage or a later one in the pipeline
        for (const doc of stage.docs) {
          if (!runs) addDataUrls(doc.body, st);
          else if (depth < MAX_DEPTH) walk(parseText(doc.body, depth + 1, st.docs), st, depth + 1);
        }
      }

      if (isConsumer(info.head)) {
        if (stage.words.some((w) => DOWNLOAD_WORD.test(w))) st.exec = true;
        if (stage.subs.some((sub) => isCodeSub(stage, info, sub) && groupFetches(sub.group))) st.exec = true;
        if (fetchedEarlier && readsStdinAsCode(info)) st.exec = true;
      }
      for (const d of downloads) {
        const runs = normPath(info.headWord) === d.file || ((isInterpreter(info.head) || SOURCERS.has(info.head)) && info.args.some((a) => normPath(a) === d.file));
        if (runs) for (const o of d.objs) o.kind = 'exec';
      }
      if (file && objs.length) fresh.push({ file, objs });
      if (stageFetches(stage, info)) fetchedEarlier = true;
    }
    downloads.push(...fresh);
  }
}

/**
 * Find every http(s), `git+…`, ssh/git and scp-like remote a shell command fetches from, with how it is used:
 * `exec` (the content is run: `curl … | sh`, `bash <(curl …)`, `sh -c "$(curl …)"`, `eval`, `iex`, download then run),
 * `install` (a package manager is given the URL), `git` (clone, submodule add, remote add, pull, fetch),
 * `fetch` (curl, wget, iwr, irm without running) or `other`.
 * When any part of the command runs fetched content, every URL in the command is `exec`.
 * Local and private hosts are skipped. An http(s) URL whose host cannot be parsed is kept with `unparsable: true`.
 * The same URL is listed once, with its strongest kind. Never throws.
 * @param {string} command
 * @returns {CommandUrl[]}
 */
export function extractCommandUrls(command) {
  try {
    if (typeof command !== 'string' || command === '') return [];
    /** @type {State} */
    const st = { found: [], exec: false, docs: [] };
    walk(parseText(command.replace(/\u0001/g, ' '), 0, st.docs), st, 0);
    /** @type {Map<string, CommandUrl>} */
    const byUrl = new Map();
    for (const f of st.found) {
      /** @type {CommandUrl} */
      const out = { url: f.url, host: f.host, kind: st.exec ? 'exec' : f.kind };
      if (f.unparsable) out.unparsable = true;
      const prev = byUrl.get(out.url);
      if (!prev) byUrl.set(out.url, out);
      else if (KIND_RANK[out.kind] > KIND_RANK[prev.kind]) prev.kind = out.kind;
    }
    return [...byUrl.values()];
  } catch {
    return [];
  }
}
