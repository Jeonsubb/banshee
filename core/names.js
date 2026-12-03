// Package-name helpers. Isomorphic: no node: imports.

/** @typedef {'npm'|'pypi'} Ecosystem */

const NPM_NAME = /^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/;
const PYPI_NAME = /^[a-z0-9]([a-z0-9._-]*[a-z0-9])?$/i;

/**
 * Trim, strip one pair of surrounding quotes, and normalize per ecosystem.
 * Returns '' when the result is not a valid package name.
 * @param {Ecosystem} eco
 * @param {string} name
 * @returns {string}
 */
export function normalizeName(eco, name) {
  if (typeof name !== 'string') return '';
  let n = name.trim();
  const q = /^(["'])(.*)\1$/s.exec(n);
  if (q) n = q[2].trim();
  n = n.toLowerCase();
  if (eco === 'pypi') n = n.replace(/[-_.]+/g, '-');
  return isValidName(eco, n) ? n : '';
}

/**
 * @param {Ecosystem} eco
 * @param {string} name
 * @returns {boolean}
 */
export function isValidName(eco, name) {
  if (typeof name !== 'string') return false;
  if (eco === 'npm') return name.length <= 214 && NPM_NAME.test(name);
  if (eco === 'pypi') return PYPI_NAME.test(name);
  return false;
}

/**
 * Lowercase and remove `-`, `_`, `.` so that `foo-bar`, `foo_bar` and `foobar` compare equal.
 * @param {string} name
 * @returns {string}
 */
export function squash(name) {
  return String(name).toLowerCase().replace(/[-_.]/g, '');
}

/**
 * Optimal string alignment distance (Damerau-Levenshtein with adjacent transpositions).
 * Returns `max + 1` as soon as the distance is known to exceed `max`.
 * @param {string} a
 * @param {string} b
 * @param {number} [max]
 * @returns {number}
 */
export function damerauLevenshtein(a, b, max = Infinity) {
  const s = String(a);
  const t = String(b);
  const m = s.length;
  const n = t.length;
  if (Math.abs(m - n) > max) return max + 1;
  if (m === 0) return n > max ? max + 1 : n;
  if (n === 0) return m > max ? max + 1 : m;

  let prev2 = new Array(n + 1).fill(0);
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  let prevMin = 0; // minimum of the previous row (row 0 holds 0)
  for (let i = 1; i <= m; i++) {
    const cur = new Array(n + 1);
    cur[0] = i;
    let rowMin = i;
    for (let j = 1; j <= n; j++) {
      const cost = s.charCodeAt(i - 1) === t.charCodeAt(j - 1) ? 0 : 1;
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && s.charCodeAt(i - 1) === t.charCodeAt(j - 2) && s.charCodeAt(i - 2) === t.charCodeAt(j - 1)) {
        v = Math.min(v, prev2[j - 2] + 1);
      }
      cur[j] = v;
      if (v < rowMin) rowMin = v;
    }
    // A transposition jumps over one row, so give up only when two consecutive rows exceed max.
    if (rowMin > max && prevMin > max) return max + 1;
    prev2 = prev;
    prev = cur;
    prevMin = rowMin;
  }
  const d = prev[n];
  return d > max ? max + 1 : d;
}
