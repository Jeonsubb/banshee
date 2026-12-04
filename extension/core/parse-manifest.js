// Extract package references from manifests (package.json, requirements*.txt, pyproject.toml) and free text.
// Isomorphic, never throws.
import { normalizeName } from './names.js';
import { parseSpec, extractFromCommand, isNonRegistryValue, dedupeRefs } from './parse-command.js';

/** @typedef {import('./names.js').Ecosystem} Ecosystem */
/** @typedef {import('./parse-command.js').PackageRef} PackageRef */

/**
 * Which kind of manifest a path is, judged by its file name.
 * @param {string} path
 * @returns {'package.json'|'requirements'|'pyproject'|null}
 */
export function manifestKind(path) {
  if (typeof path !== 'string') return null;
  const parts = path.split(/[\\/]/);
  const base = parts[parts.length - 1];
  const dir = parts.length > 1 ? parts[parts.length - 2] : '';
  if (base === 'package.json') return 'package.json';
  if (base === 'pyproject.toml') return 'pyproject';
  if (/^requirements.*\.(txt|in)$/.test(base)) return 'requirements';
  if (dir === 'requirements' && /\.txt$/.test(base)) return 'requirements';
  return null;
}

/**
 * @param {string} path
 * @param {string} content
 * @returns {PackageRef[]}
 */
export function extractFromManifest(path, content) {
  try {
    if (typeof content !== 'string') return [];
    const kind = manifestKind(path);
    /** @type {PackageRef[]} */
    let refs = [];
    if (kind === 'package.json') refs = fromPackageJson(path, content);
    else if (kind === 'requirements') refs = fromRequirements(path, content);
    else if (kind === 'pyproject') refs = fromPyproject(path, content);
    return dedupeRefs(refs);
  } catch {
    return [];
  }
}

const NPM_DEP_MAPS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];

/**
 * @param {string} path
 * @param {string} content
 * @returns {PackageRef[]}
 */
function fromPackageJson(path, content) {
  /** @type {PackageRef[]} */
  const refs = [];
  let json;
  try {
    json = JSON.parse(content);
  } catch {
    return refs;
  }
  if (!json || typeof json !== 'object' || Array.isArray(json)) return refs;
  for (const field of NPM_DEP_MAPS) {
    const map = json[field];
    if (!map || typeof map !== 'object' || Array.isArray(map)) continue;
    for (const [key, val] of Object.entries(map)) {
      if (typeof val !== 'string') continue;
      let name;
      if (val.trim().startsWith('npm:')) name = parseSpec('npm', val.trim()); // alias: the real name is what gets installed
      else if (isNonRegistryValue(val)) continue;
      else name = normalizeName('npm', key) || null;
      if (name) refs.push({ ecosystem: 'npm', name, raw: `${key}@${val}`, source: 'manifest', origin: path });
    }
  }
  return refs;
}

/**
 * @param {string} path
 * @param {string} content
 * @returns {PackageRef[]}
 */
function fromRequirements(path, content) {
  /** @type {PackageRef[]} */
  const refs = [];
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.replace(/(^|\s)#.*$/, '').replace(/\\\s*$/, '').trim();
    if (!line || line.startsWith('-')) continue;
    const name = parseSpec('pypi', line);
    if (name) refs.push({ ecosystem: 'pypi', name, raw: line, source: 'manifest', origin: path });
  }
  return refs;
}

/**
 * Read a TOML value that starts at `col` of `lines[start]`, following arrays and inline tables across lines.
 * Returns the quoted strings found inside brackets, the raw text, and the index of the last line used.
 * @param {string[]} lines
 * @param {number} start
 * @param {number} col
 */
function readValue(lines, start, col) {
  /** @type {string[]} */
  const strings = [];
  let text = '';
  let depth = 0;
  let i = start;
  for (; i < lines.length; i++) {
    const line = i === start ? lines[i].slice(col) : lines[i];
    let j = 0;
    while (j < line.length) {
      const c = line[j];
      if (c === '"' || c === "'") {
        let k = j + 1;
        let str = '';
        while (k < line.length && line[k] !== c) {
          if (c === '"' && line[k] === '\\' && k + 1 < line.length) {
            str += line[k + 1];
            k += 2;
          } else str += line[k++];
        }
        if (depth >= 1) strings.push(str);
        text += line.slice(j, k + 1);
        j = k + 1;
      } else if (c === '#') break;
      else {
        if (c === '[' || c === '{') depth++;
        else if (c === ']' || c === '}') depth--;
        text += c;
        j++;
      }
    }
    text += '\n';
    if (depth <= 0) break;
  }
  return { strings, text, end: Math.min(i, lines.length - 1) };
}

/**
 * @param {string} path
 * @param {string} content
 * @returns {PackageRef[]}
 */
function fromPyproject(path, content) {
  /** @type {PackageRef[]} */
  const refs = [];
  const lines = content.split(/\r?\n/);
  let table = '';
  /** @param {string} spec */
  const addSpec = (spec) => {
    const name = parseSpec('pypi', spec);
    if (name) refs.push({ ecosystem: 'pypi', name, raw: spec, source: 'manifest', origin: path });
  };
  for (let i = 0; i < lines.length; i++) {
    const hdr = /^\s*\[\[?\s*([^[\],]+?)\s*\]\]?\s*(?:#.*)?$/.exec(lines[i]);
    if (hdr) {
      table = hdr[1].replace(/["'\s]/g, '');
      continue;
    }
    const kv = /^\s*("[^"]+"|'[^']+'|[A-Za-z0-9_.-]+)\s*=/.exec(lines[i]);
    if (!kv) continue;
    const key = kv[1].replace(/^["']|["']$/g, '');
    const v = readValue(lines, i, kv[0].length);
    i = v.end;
    if (table === 'project' && key === 'dependencies') {
      v.strings.forEach(addSpec);
    } else if (table === 'project.optional-dependencies') {
      v.strings.forEach(addSpec);
    } else if (/^tool\.poetry\.(group\.[^.]+\.)?dependencies$/.test(table)) {
      if (key.toLowerCase() === 'python') continue;
      if (/\b(path|git|url)\s*=/.test(v.text)) continue; // not from the registry
      const name = normalizeName('pypi', key);
      if (name) refs.push({ ecosystem: 'pypi', name, raw: key, source: 'manifest', origin: path });
    }
  }
  return refs;
}

const INSTALLER = /\b(npm|npx|pnpm|yarn|bunx?|pip3?|python3?|py|uvx?|poetry|pipx)\b/;

/**
 * Find install commands in free text (an AI answer, a README) and return the packages they name.
 * @param {string} text
 * @returns {PackageRef[]}
 */
export function scanText(text) {
  try {
    if (typeof text !== 'string') return [];
    /** @type {PackageRef[]} */
    const refs = [];
    for (const line of text.split(/\r?\n/)) {
      const candidates = [line];
      for (const m of line.matchAll(/`([^`\n]+)`/g)) candidates.push(m[1]);
      for (let c of candidates) {
        c = c.trim().replace(/^(?:[-*+]|\d+[.)])\s+/, '');
        let prev;
        do {
          prev = c;
          c = c.replace(/^(?:[$>%#])\s+/, '');
        } while (c !== prev);
        c = c.replace(/[.,;:!?]+$/, '').trim();
        if (!c || !INSTALLER.test(c)) continue;
        for (const r of extractFromCommand(c)) refs.push({ ...r, source: 'text' });
      }
    }
    return dedupeRefs(refs);
  } catch {
    return [];
  }
}
