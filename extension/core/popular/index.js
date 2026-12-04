import { NPM_TOP } from './npm.js';
import { PYPI_TOP } from './pypi.js';

/** @typedef {{ list: string[], set: Set<string>, rank: Map<string, number> }} Popular */

/** @type {Partial<Record<'npm'|'pypi', Popular>>} */
const cache = {};

/**
 * Popularity dataset for an ecosystem, built on first use.
 * `rank` maps a name to its 0-based index in `list` (most popular first).
 * @param {'npm'|'pypi'} ecosystem
 * @returns {Popular}
 */
export function getPopular(ecosystem) {
  if (ecosystem !== 'npm' && ecosystem !== 'pypi') throw new RangeError(`unknown ecosystem: ${ecosystem}`);
  if (!cache[ecosystem]) {
    const list = ecosystem === 'npm' ? NPM_TOP : PYPI_TOP;
    cache[ecosystem] = { list, set: new Set(list), rank: new Map(list.map((n, i) => [n, i])) };
  }
  return cache[ecosystem];
}
