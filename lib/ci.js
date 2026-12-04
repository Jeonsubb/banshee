// `banshee ci`: judge what a pull request adds. Node only.
//
// Reads `git diff` between a base and a head, takes the added lines of each file, finds the packages and links they
// name, judges them with the same judges as the hook, and reports GitHub annotations plus a step summary.
// Everything that reaches a workflow command or the summary is escaped (see escapeData, escapeProperty, mdCode).
//
// Trust: the PR author controls the head. `.banshee-ignore` and `.banshee.json` are read from the base ref, project
// `allow` entries are never honoured, and there are no inline ignore markers.
import { execFileSync } from 'node:child_process';
import {
  extractFromCommand,
  extractFromManifest,
  manifestKind,
  scanText,
  judge,
  formatBlockMessage,
  formatWarnMessage,
  formatCombinedBlock,
  formatLinkWarning,
  extractCommandUrls,
  groupCommandUrls,
  judgeCommandGroups,
  classifyLinkBlocking,
} from '../core/index.js';

/**
 * @typedef {import('../core/parse-command.js').PackageRef} PackageRef
 * @typedef {import('../core/command-urls.js').CommandUrl} CommandUrl
 * @typedef {(args: string[]) => string} GitRunner runs `git <args>` and returns stdout; throws when git fails
 * @typedef {{ file: string, line: number, level: 'error'|'warning', kind: 'package'|'link', verdict: string, name: string, why: string, instead: string }} Finding
 * @typedef {{ path: string, reason: string }} Skipped
 */

/** Most distinct packages judged in one run. */
export const MAX_PACKAGES = 150;
/** Most RDAP domain lookups in one run. */
export const MAX_LINK_LOOKUPS = 30;
/** One deadline for all lookups of one run. */
export const CI_DEADLINE_MS = 20_000;
const PACKAGE_CONCURRENCY = 6;
const MAX_IGNORE_BYTES = 64 * 1024;
const MAX_IGNORE_PATTERNS = 500;
const MAX_LISTED = 50;
const MAX_CELL = 300;

export const FAIL_ON = ['block', 'warn', 'never'];

const LOCKFILES = new Set([
  'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lock', 'bun.lockb', 'poetry.lock', 'Pipfile.lock',
  'uv.lock', 'pdm.lock', 'Cargo.lock', 'Gemfile.lock', 'composer.lock', 'go.sum', 'flake.lock',
]);

// ---------------------------------------------------------------------------
// Escaping

/** C0 control characters except tab, LF and CR, plus DEL and the C1 range. */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u2028\u2029]/g;

/**
 * Escape the data part of a workflow command (`::error ...::<data>`). Control characters are removed first.
 * @param {unknown} value
 * @returns {string}
 */
export function escapeData(value) {
  return String(value ?? '').replace(CONTROL, '').replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}

/**
 * Escape a property value of a workflow command (`file=`, `title=`): as data, plus `:` and `,`.
 * @param {unknown} value
 * @returns {string}
 */
export function escapeProperty(value) {
  return escapeData(value).replace(/:/g, '%3A').replace(/,/g, '%2C');
}

/**
 * Text for a plain log line: no control characters and no line breaks, so a value cannot start a workflow command line.
 * @param {unknown} value
 * @returns {string}
 */
export function plain(value) {
  return String(value ?? '').replace(/[\r\n\t]+/g, ' ').replace(CONTROL, '');
}

/**
 * A Markdown table cell that is a code span: `|` is escaped, line breaks are gone, the span is long enough to hold any backticks.
 * @param {unknown} value
 * @returns {string}
 */
export function mdCode(value) {
  let text = plain(value);
  if (text.length > MAX_CELL) text = `${text.slice(0, MAX_CELL)}...`;
  if (!text) return '';
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = '`'.repeat(longest + 1);
  const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${text.replace(/\|/g, '\\|')}${pad}${fence}`;
}

// ---------------------------------------------------------------------------
// Diff parsing

/**
 * Decode a path from a diff header. Git quotes paths with special characters in C style (`"a\tb"`, `"\303\251"`).
 * @param {string} s
 * @returns {string}
 */
function unquotePath(s) {
  if (!(s.length >= 2 && s.startsWith('"') && s.endsWith('"'))) return s;
  /** @type {number[]} */
  const bytes = [];
  const body = s.slice(1, -1);
  const simple = /** @type {Record<string, number>} */ ({ a: 7, b: 8, f: 12, n: 10, r: 13, t: 9, v: 11, '\\': 92, '"': 34 });
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c !== '\\') {
      bytes.push(...Buffer.from(c, 'utf8'));
      continue;
    }
    const oct = /^[0-7]{1,3}/.exec(body.slice(i + 1));
    if (oct) {
      bytes.push(parseInt(oct[0], 8) & 255);
      i += oct[0].length;
    } else if (body[i + 1] in simple) {
      bytes.push(simple[body[i + 1]]);
      i++;
    } else bytes.push(92);
  }
  return Buffer.from(bytes).toString('utf8');
}

/**
 * The path of the `diff --git a/<p> b/<p>` header when both sides are the same (no rename).
 * @param {string} rest text after `diff --git `
 * @returns {string|null}
 */
function pathFromGitHeader(rest) {
  const m = /^"a\/(.*)" "b\/(.*)"$/.exec(rest);
  if (m) return unquotePath(`"${m[2]}"`);
  const n = (rest.length - 5) / 2;
  if (Number.isInteger(n) && n > 0 && rest.startsWith('a/') && rest.slice(2 + n, 5 + n) === ' b/' && rest.slice(2, 2 + n) === rest.slice(5 + n)) return rest.slice(5 + n);
  return null;
}

/**
 * @typedef {{ n: number, text: string }} AddedLine
 * @typedef {{ path: string, binary: boolean, hunks: AddedLine[][] }} DiffFile one entry per file; each hunk is its added lines
 */

/**
 * Parse the output of `git diff --unified=0` (with `--src-prefix=a/ --dst-prefix=b/`).
 * Hunk bodies are read by the line counts in their `@@` header, so an added line that looks like a header (`++ b/x`) stays content.
 * @param {string} diff
 * @returns {DiffFile[]}
 */
export function parseDiff(diff) {
  const lines = String(diff ?? '').split('\n');
  /** @type {DiffFile[]} */
  const files = [];
  /** @type {DiffFile|null} */
  let cur = null;
  let deleted = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('diff --git ')) {
      cur = { path: pathFromGitHeader(line.slice(11)) ?? '', binary: false, hunks: [] };
      deleted = false;
      files.push(cur);
    } else if (!cur) {
      continue;
    } else if (line.startsWith('rename to ')) {
      cur.path = unquotePath(line.slice(10));
    } else if (line.startsWith('deleted file mode')) {
      deleted = true;
    } else if (line.startsWith('Binary files ') || line === 'GIT binary patch') {
      cur.binary = true;
    } else if (line.startsWith('+++ ')) {
      const raw = line.slice(4).replace(/\t$/, '');
      if (raw === '/dev/null') deleted = true;
      else {
        const p = unquotePath(raw);
        cur.path = p.startsWith('b/') ? p.slice(2) : p;
      }
    } else if (line.startsWith('@@ ')) {
      const m = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (!m) continue;
      let oldLeft = m[1] === undefined ? 1 : Number(m[1]);
      let newLeft = m[3] === undefined ? 1 : Number(m[3]);
      let n = Number(m[2]);
      /** @type {AddedLine[]} */
      const added = [];
      while ((oldLeft > 0 || newLeft > 0) && i + 1 < lines.length) {
        const body = lines[++i];
        if (body.startsWith('+')) {
          added.push({ n: n++, text: body.slice(1).replace(/\r$/, '') });
          newLeft--;
        } else if (body.startsWith('-')) oldLeft--;
        else if (body.startsWith('\\')) continue;
        else if (body.startsWith(' ')) {
          oldLeft--;
          newLeft--;
          n++;
        } else break;
      }
      if (added.length && !deleted) cur.hunks.push(added);
    }
  }
  return files.filter((f) => f.path);
}

// ---------------------------------------------------------------------------
// `.banshee-ignore`

/**
 * Compile `.banshee-ignore` into matchers. One glob per line; `#` starts a comment. Globs match from the repository root:
 * `*` stays inside a path segment, `**` crosses `/`, `?` is one character, and a glob also matches everything below it
 * (`docs/` and `docs` ignore the same files). A leading `/` is allowed. Negation (`!`) is not supported and the line is dropped.
 * @param {string|null|undefined} text
 * @returns {RegExp[]}
 */
export function parseIgnore(text) {
  if (typeof text !== 'string' || text.length > MAX_IGNORE_BYTES) return [];
  /** @type {RegExp[]} */
  const out = [];
  for (const raw of text.split(/\r?\n/)) {
    let g = raw.trim();
    if (!g || g.startsWith('#') || g.startsWith('!')) continue;
    g = g.replace(/^\/+/, '').replace(/\/+$/, '');
    if (!g) continue;
    let re = '';
    for (let i = 0; i < g.length; i++) {
      const c = g[i];
      if (c === '*' && g[i + 1] === '*') {
        i++;
        if (g[i + 1] === '/') {
          i++;
          re += '(?:.*/)?';
        } else re += '.*';
      } else if (c === '*') re += '[^/]*';
      else if (c === '?') re += '[^/]';
      else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
    out.push(new RegExp(`^${re}(?:/.*)?$`));
    if (out.length >= MAX_IGNORE_PATTERNS) break;
  }
  return out;
}

/**
 * @param {string} path
 * @param {RegExp[]} patterns
 */
export function isIgnored(path, patterns) {
  return patterns.some((re) => re.test(path));
}

/**
 * Why a file is not scanned, or null. Lockfiles are recognised by file name only.
 * @param {string} path
 * @param {boolean} binary
 * @param {RegExp[]} ignore
 * @returns {string|null}
 */
export function skipReason(path, binary, ignore) {
  const parts = path.split('/');
  if (isIgnored(path, ignore)) return 'listed in .banshee-ignore';
  if (parts.includes('node_modules')) return 'node_modules';
  if (LOCKFILES.has(parts[parts.length - 1])) return 'lockfile';
  if (binary) return 'binary';
  return null;
}

// ---------------------------------------------------------------------------
// Which added lines to read

const MARKDOWN = /\.(?:md|mdx|markdown)$/i;

/**
 * The line numbers (1-based) of a Markdown file that are inside a fenced code block. The fence lines themselves are not.
 * Fences may be indented or inside a block quote; a fence closes with the same character, at least as long, and nothing else on the line.
 * @param {string} content
 * @returns {Set<number>}
 */
export function fencedLines(content) {
  /** @type {Set<number>} */
  const inside = new Set();
  /** @type {{ ch: string, len: number }|null} */
  let open = null;
  const lines = String(content).split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/\r$/, '');
    const m = /^[ \t]*(?:>[ \t]*)*(`{3,}|~{3,})(.*)$/.exec(line);
    if (open) {
      if (m && m[1][0] === open.ch && m[1].length >= open.len && m[2].trim() === '') open = null;
      else inside.add(i + 1);
    } else if (m && !(m[1][0] === '`' && m[2].includes('`'))) {
      open = { ch: m[1][0], len: m[1].length };
    }
  }
  return inside;
}

/**
 * @typedef {{ text: string, lines: AddedLine[] }} Unit a piece of text to look at, with the added lines it came from
 */

/**
 * Pieces of text to search for commands in one hunk.
 * - Line pass: each added line, with `\` continuations joined, as its own unit. A stray quote or heredoc on one line cannot hide a command on another.
 * - Hunk pass: all added lines as one text, for constructs that span lines (heredocs, multi-line quotes).
 * In Markdown only code is read: lines inside fenced blocks (when `fenced` is known), inline code spans, and lines starting with `$ `.
 * @param {AddedLine[]} hunk
 * @param {Set<number>|null} fenced null for files that are not Markdown (or whose fences are unknown): every line counts
 * @returns {{ line: Unit[], hunk: Unit[] }}
 */
export function unitsOfHunk(hunk, fenced) {
  /** @type {Unit[]} */
  const lineUnits = [];
  /** @type {Unit[]} */
  const hunkUnits = [];
  if (!fenced) {
    for (let i = 0; i < hunk.length; i++) {
      const group = [hunk[i]];
      while (hunk[i].text.endsWith('\\') && i + 1 < hunk.length) group.push(hunk[++i]);
      lineUnits.push({ text: group.map((l) => l.text).join('\n'), lines: group });
    }
    hunkUnits.push({ text: hunk.map((l) => l.text).join('\n'), lines: hunk });
    return { line: lineUnits, hunk: hunkUnits };
  }
  /** @type {AddedLine[]} */
  let run = [];
  const flush = () => {
    if (!run.length) return;
    for (let i = 0; i < run.length; i++) {
      const group = [run[i]];
      while (run[i].text.endsWith('\\') && i + 1 < run.length) group.push(run[++i]);
      lineUnits.push({ text: group.map((l) => l.text).join('\n'), lines: group });
    }
    hunkUnits.push({ text: run.map((l) => l.text).join('\n'), lines: run });
    run = [];
  };
  for (const l of hunk) {
    if (fenced.has(l.n)) {
      run.push(l);
      continue;
    }
    flush();
    for (const m of l.text.matchAll(/`([^`\n]+)`/g)) lineUnits.push({ text: m[1], lines: [l] });
    if (/^\s*(?:(?:[-*+]|\d+[.)])\s+)?\$\s/.test(l.text)) lineUnits.push({ text: l.text, lines: [l] });
  }
  flush();
  return { line: lineUnits, hunk: hunkUnits };
}

/**
 * Lines of a unit that mention `token`; the first line of the unit when none does.
 * @param {Unit} unit
 * @param {string[]} tokens strings to look for, best first
 * @returns {number[]}
 */
function linesFor(unit, tokens) {
  for (const t of tokens) {
    if (!t) continue;
    const hit = unit.lines.filter((l) => l.text.includes(t));
    if (hit.length) return hit.map((l) => l.n);
  }
  return [unit.lines[0].n];
}

// ---------------------------------------------------------------------------
// Running git

/**
 * A git runner for a directory.
 * @param {string} cwd
 * @returns {GitRunner}
 */
export function createGit(cwd) {
  return (args) =>
    execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      maxBuffer: 512 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_PAGER: 'cat' },
    });
}

/**
 * Resolve a ref to a commit id. The ref must not look like an option and is passed after `--end-of-options`.
 * @param {GitRunner} git
 * @param {unknown} ref
 * @param {string} label
 * @returns {string}
 */
function resolveRef(git, ref, label) {
  if (typeof ref !== 'string' || !ref.trim() || ref.startsWith('-') || /[\0\r\n]/.test(ref)) throw new CiUsageError(`invalid ${label} ref`);
  try {
    const sha = git(['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`]).trim();
    if (/^[0-9a-f]{40,64}$/i.test(sha)) return sha;
  } catch {
    // reported below
  }
  throw new CiUsageError(`cannot resolve ${label} ref "${plain(ref).slice(0, 80)}" (does the checkout have full history? use fetch-depth: 0)`);
}

/**
 * Text of `<ref>:<path>`, or null when the file does not exist there.
 * @param {GitRunner} git
 * @param {string} ref a commit id
 * @param {string} path
 * @returns {string|null}
 */
function showFile(git, ref, path) {
  try {
    return git(['show', `${ref}:${path}`]);
  } catch {
    return null;
  }
}

export class CiUsageError extends Error {}

/**
 * Project settings that CI honours, read from the base ref: only `failClosed`. Everything else, `allow` above all, is ignored.
 * @param {string|null} text content of `.banshee.json` at the base
 * @returns {{ failClosed: boolean, droppedAllow: number }}
 */
export function readBaseConfig(text) {
  try {
    const raw = text === null ? null : JSON.parse(text);
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      return {
        failClosed: raw.failClosed === true,
        droppedAllow: Array.isArray(raw.allow) ? raw.allow.filter((s) => typeof s === 'string' && s.trim()).length : 0,
      };
    }
  } catch {
    // an unreadable config is the same as none
  }
  return { failClosed: false, droppedAllow: 0 };
}

// ---------------------------------------------------------------------------
// The run

const BLOCKING_PACKAGE = new Set(['PHANTOM', 'POSSESSED']);

/**
 * @param {PackageRef[]} refs
 * @param {{ registry: any, now: number, deadlineMs: number }} deps
 * @returns {Promise<Array<import('../core/judge.js').Verdict|undefined>>} `undefined` for a package that was not checked
 */
async function judgePackages(refs, { registry, now, deadlineMs }) {
  /** @type {Array<import('../core/judge.js').Verdict|undefined>} */
  const results = new Array(refs.length).fill(undefined);
  let next = 0;
  let late = false;
  /** @type {ReturnType<typeof setTimeout>|undefined} */
  let timer;
  const deadline = new Promise((resolve) => {
    timer = setTimeout(() => {
      late = true;
      resolve(undefined);
    }, deadlineMs);
  });
  const worker = async () => {
    while (!late && next < refs.length) {
      const i = next++;
      try {
        const v = await judge(refs[i], { registry, now });
        if (!late) results[i] = v;
      } catch {
        // left unchecked
      }
    }
  };
  try {
    await Promise.race([Promise.all(Array.from({ length: Math.min(PACKAGE_CONCURRENCY, refs.length) }, worker)), deadline]);
  } finally {
    clearTimeout(timer);
  }
  late = true;
  return results;
}

/** @param {import('../core/links.js').LinkVerdict} v */
const isUnchecked = (v) => v.signals.some((s) => s.id === 'UNREACHABLE' && /^(skipped, too many links|no answer within)/.test(s.detail));

/** @param {string} line `- VERDICT name: why. Use instead: x` */
function splitInstead(line) {
  const m = /\s*(?:Use instead|Official site): (.+)$/.exec(line);
  return m ? { why: line.slice(0, m.index).replace(/\.$/, ''), instead: m[1] } : { why: line.replace(/\.$/, ''), instead: '' };
}

/**
 * Judge what a pull request adds.
 * @param {{ base: string, head?: string, failOn?: 'block'|'warn'|'never', cwd?: string, git?: GitRunner,
 *   registry: { lookup: Function, lookupDomain: Function }, now?: number, deadlineMs?: number }} opts
 * @returns {Promise<{ exitCode: number, annotations: string[], summaryLine: string, summary: string, findings: Finding[],
 *   skipped: Skipped[], checkedFiles: number, notChecked: number, blocked: number, warnings: number }>}
 * @throws {CiUsageError} for a bad ref or `failOn`
 */
export async function runCi({ base, head = 'HEAD', failOn = 'block', cwd = process.cwd(), git = createGit(cwd), registry, now = Date.now(), deadlineMs = CI_DEADLINE_MS }) {
  if (!FAIL_ON.includes(failOn)) throw new CiUsageError(`invalid --fail-on "${plain(failOn)}" (use block, warn or never)`);
  const baseSha = resolveRef(git, base, 'base');
  const headSha = resolveRef(git, head, 'head');

  // Trusted settings come from the base: the PR cannot weaken the rules that judge it.
  const ignore = parseIgnore(showFile(git, baseSha, '.banshee-ignore'));
  const config = readBaseConfig(showFile(git, baseSha, '.banshee.json'));

  let diff;
  try {
    diff = git([
      '-c', 'core.quotepath=off', 'diff', '--unified=0', '--no-color', '--no-ext-diff', '--no-textconv',
      '--src-prefix=a/', '--dst-prefix=b/', '--end-of-options', `${baseSha}...${headSha}`,
    ]);
  } catch (err) {
    throw new CiUsageError(`git diff failed: ${plain(/** @type {any} */ (err)?.message ?? err).split(' ').slice(0, 30).join(' ')}`);
  }

  /** @type {Skipped[]} */
  const skipped = [];
  let checkedFiles = 0;
  /** @type {Map<string, PackageRef>} */
  const refByKey = new Map();
  /** @type {Array<{ key: string, file: string, line: number }>} */
  const refHits = [];
  /** @type {Array<{ cu: CommandUrl, file: string, line: number }>} */
  const urlHits = [];
  const seen = new Set();

  /** @param {string} file @param {number} line @param {PackageRef} ref */
  const addRef = (file, line, ref) => {
    const key = `${ref.ecosystem}:${ref.name}`;
    const id = `p|${file}|${line}|${key}`;
    if (seen.has(id)) return;
    seen.add(id);
    if (!refByKey.has(key)) refByKey.set(key, ref);
    refHits.push({ key, file, line });
  };
  /** @param {string} file @param {number} line @param {CommandUrl} cu */
  const addUrl = (file, line, cu) => {
    const id = `u|${file}|${line}|${cu.url}`;
    if (seen.has(id)) return;
    seen.add(id);
    urlHits.push({ cu, file, line });
  };

  for (const file of parseDiff(diff)) {
    const why = skipReason(file.path, file.binary, ignore);
    if (why) {
      skipped.push({ path: file.path, reason: why });
      continue;
    }
    if (!file.hunks.length) continue;
    checkedFiles++;
    const markdown = MARKDOWN.test(file.path);
    let fenced = null;
    if (markdown) {
      const content = showFile(git, headSha, file.path);
      fenced = content === null ? null : fencedLines(content);
    }

    for (const hunk of file.hunks) {
      const { line, hunk: whole } = unitsOfHunk(hunk, fenced);
      for (const unit of [...line, ...whole]) {
        /** @type {PackageRef[]} */
        let refs = extractFromCommand(unit.text);
        if (markdown) refs = [...refs, ...scanText(unit.text)];
        for (const ref of refs) for (const n of linesFor(unit, [ref.raw, ref.name])) addRef(file.path, n, ref);
        for (const cu of extractCommandUrls(unit.text)) for (const n of linesFor(unit, [cu.url, cu.host])) addUrl(file.path, n, cu);
      }
    }

    // Manifests: dependencies the head has and the base did not.
    if (manifestKind(file.path)) {
      const headText = showFile(git, headSha, file.path);
      if (headText !== null) {
        const before = new Set(extractFromManifest(file.path, showFile(git, baseSha, file.path) ?? '').map((r) => `${r.ecosystem}:${r.name}`));
        const added = file.hunks.flat();
        for (const ref of extractFromManifest(file.path, headText)) {
          if (before.has(`${ref.ecosystem}:${ref.name}`)) continue;
          const hit = added.find((l) => l.text.includes(ref.raw) || l.text.includes(ref.name)) ?? added[0];
          if (hit) addRef(file.path, hit.n, ref);
        }
      }
    }
  }

  // Judge.
  const allRefs = [...refByKey.values()];
  const refs = allRefs.slice(0, MAX_PACKAGES);
  const targets = groupCommandUrls(urlHits.map((h) => h.cu));
  const [packageResults, groups] = await Promise.all([
    judgePackages(refs, { registry, now, deadlineMs }),
    judgeCommandGroups(targets, { registry, now, maxNetworked: MAX_LINK_LOOKUPS, deadlineMs }),
  ]);
  let notChecked = allRefs.length - refs.length + packageResults.filter((v) => v === undefined).length + groups.filter((g) => isUnchecked(g.verdict)).length;

  /** @type {Finding[]} */
  const findings = [];
  const added = new Set();
  /** @param {Finding} f */
  const push = (f) => {
    const id = `${f.file}|${f.line}|${f.kind}|${f.name}`;
    if (added.has(id)) return;
    added.add(id);
    findings.push(f);
  };

  /** @type {Map<string, import('../core/judge.js').Verdict>} */
  const verdictByKey = new Map();
  refs.forEach((r, i) => {
    const v = packageResults[i];
    if (v) verdictByKey.set(`${r.ecosystem}:${r.name}`, v);
  });
  for (const hit of refHits) {
    const v = verdictByKey.get(hit.key);
    if (!v || v.verdict === 'ALIVE') continue;
    const blocking = BLOCKING_PACKAGE.has(v.verdict) || (config.failClosed && v.verdict === 'UNKNOWN');
    const text = blocking ? formatBlockMessage([v]).split('\n')[1] : formatWarnMessage([v]);
    if (!text) continue;
    const line = text.replace(/^- /, '').replace(/^banshee warning: /, '');
    const { why, instead } = splitInstead(line);
    push({ file: hit.file, line: hit.line, level: blocking ? 'error' : 'warning', kind: 'package', verdict: v.verdict, name: `${v.ref.ecosystem}:${v.ref.name}`, why, instead: instead || v.suggestion?.name || '' });
  }

  const groupOf = new Map();
  for (const g of groups) for (const cu of g.urls) groupOf.set(cu, g);
  for (const hit of urlHits) {
    const g = groupOf.get(hit.cu);
    if (!g || g.verdict.verdict === 'ALIVE') continue;
    const one = { ...g, urls: [hit.cu] };
    const { block, warn } = classifyLinkBlocking([one], config);
    let text = '';
    let level = /** @type {'error'|'warning'} */ ('warning');
    if (block.length) {
      text = formatCombinedBlock([], [one]).split('\n')[1].replace(/^- /, '');
      level = 'error';
    } else if (warn.length) text = formatLinkWarning(g.verdict);
    if (!text) continue;
    const { why, instead } = splitInstead(text);
    push({ file: hit.file, line: hit.line, level, kind: 'link', verdict: g.verdict.verdict, name: g.name, why, instead: instead || g.verdict.suggestion?.name || '' });
  }

  findings.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line));
  const blocked = findings.filter((f) => f.level === 'error').length;
  const warnings = findings.length - blocked;
  notChecked = Math.max(0, notChecked);

  const annotations = findings.map(
    (f) => `::${f.level} file=${escapeProperty(f.file)},line=${f.line},title=${escapeProperty(`Banshee ${f.verdict}`)}::${escapeData(f.instead ? `${f.why}. Use instead: ${f.instead}` : f.why)}`,
  );
  const summaryLine = `banshee ci: ${blocked} blocked, ${warnings} warning${warnings === 1 ? '' : 's'} (${checkedFiles} file${checkedFiles === 1 ? '' : 's'} checked, ${skipped.length} skipped, ${notChecked} not checked)`;

  let exitCode = 0;
  if (failOn === 'block' && blocked > 0) exitCode = 2;
  if (failOn === 'warn' && blocked + warnings > 0) exitCode = 2;

  return {
    exitCode,
    annotations,
    summaryLine,
    summary: renderSummary({ findings, skipped, checkedFiles, notChecked, blocked, warnings, droppedAllow: config.droppedAllow }),
    findings,
    skipped,
    checkedFiles,
    notChecked,
    blocked,
    warnings,
  };
}

/**
 * The step summary, as Markdown.
 * @param {{ findings: Finding[], skipped: Skipped[], checkedFiles: number, notChecked: number, blocked: number, warnings: number, droppedAllow: number }} r
 * @returns {string}
 */
export function renderSummary({ findings, skipped, checkedFiles, notChecked, blocked, warnings, droppedAllow }) {
  const out = ['## Banshee', ''];
  out.push(
    findings.length
      ? `${blocked} blocked, ${warnings} warning${warnings === 1 ? '' : 's'} in ${checkedFiles} file${checkedFiles === 1 ? '' : 's'}.`
      : `No phantom, possessed or look-alike packages or links in the ${checkedFiles} file${checkedFiles === 1 ? '' : 's'} checked.`,
    '',
  );
  if (findings.length) {
    out.push('| File | Line | Verdict | Name | Why | Use instead |', '| --- | --- | --- | --- | --- | --- |');
    for (const f of findings) {
      out.push(`| ${mdCode(f.file)} | ${f.line} | ${f.level === 'error' ? 'blocked: ' : ''}${f.verdict} | ${mdCode(f.name)} | ${mdCode(f.why)} | ${mdCode(f.instead)} |`);
    }
    out.push('');
  }
  if (notChecked > 0) {
    out.push(`${notChecked} package${notChecked === 1 ? '' : 's'} or link${notChecked === 1 ? '' : 's'} could not be checked (limit of ${MAX_PACKAGES} packages and ${MAX_LINK_LOOKUPS} domain lookups, or the ${CI_DEADLINE_MS / 1000} s deadline). Banshee let ${notChecked === 1 ? 'it' : 'them'} through.`, '');
  }
  if (droppedAllow > 0) {
    out.push(`Ignored ${droppedAllow} "allow" entr${droppedAllow === 1 ? 'y' : 'ies'} in .banshee.json: CI does not honour project allow lists.`, '');
  }
  if (skipped.length) {
    out.push(`### Skipped files (${skipped.length})`, '');
    for (const s of skipped.slice(0, MAX_LISTED)) out.push(`- ${mdCode(s.path)}: ${s.reason}`);
    if (skipped.length > MAX_LISTED) out.push(`- and ${skipped.length - MAX_LISTED} more`);
    out.push('');
  }
  return out.join('\n');
}
