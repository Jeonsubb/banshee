// Public API of the Banshee core. Isomorphic: runs unchanged in Node and in the browser.
import { extractFromCommand } from './parse-command.js';
import { extractFromManifest, scanText } from './parse-manifest.js';
import { judgeAll } from './judge.js';

export * from './names.js';
export * from './parse-command.js';
export * from './parse-manifest.js';
export * from './known.js';
export * from './popular/index.js';
export * from './registry.js';
export * from './judge.js';
export * from './messages.js';
export * from './domains.js';
export * from './brands.js';
export * from './popular/domains.js';
export * from './links.js';
export * from './blocklist.js';
export * from './command-urls.js';

/**
 * @typedef {{ registry?: { lookup(eco: 'npm'|'pypi', name: string): Promise<import('./registry.js').RegistryInfo> },
 *   now?: number | (() => number), readFile?: (path: string) => string|null, cwd?: string }} InspectDeps
 */

/**
 * Extract the packages a shell command would install, then judge them.
 * @param {string} cmd
 * @param {InspectDeps} [deps]
 * @returns {Promise<import('./judge.js').Verdict[]>}
 */
export function inspectCommand(cmd, deps = {}) {
  return judgeAll(extractFromCommand(cmd, { readFile: deps.readFile, cwd: deps.cwd }), deps);
}

/**
 * Extract install commands from free text (an AI answer, a README), then judge the packages.
 * @param {string} text
 * @param {InspectDeps} [deps]
 * @returns {Promise<import('./judge.js').Verdict[]>}
 */
export function inspectText(text, deps = {}) {
  return judgeAll(scanText(text), deps);
}

/**
 * Extract the dependencies of a manifest (package.json, requirements*.txt, pyproject.toml), then judge them.
 * @param {string} path
 * @param {string} content
 * @param {InspectDeps} [deps]
 * @returns {Promise<import('./judge.js').Verdict[]>}
 */
export function inspectManifest(path, content, deps = {}) {
  return judgeAll(extractFromManifest(path, content), deps);
}
