// Banshee configuration. Node only.
//
// Two sources, merged:
//   1. User level: <home>/.config/banshee/config.json. Authoritative. The agent works inside the
//      workspace and cannot reach it, so it can neither weaken `mode`/`failClosed` nor extend `allow` there.
//   2. Project level: <cwd>/.banshee.json. The agent is blocked from editing it (see lib/hook.js),
//      but a cloned repository can ship one, so it is treated as less trusted:
//      its `watchUrl` is ignored, because it would let a repository choose where verdict events are sent,
//      and its `web:<domain>` allow entries are dropped with a warning, because a cloned repository
//      must not be able to allow its own domain.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseHost, commandLinkRef } from '../core/index.js';

export const DEFAULT_WATCH_URL = 'http://127.0.0.1:4666/event';

/**
 * @typedef {{ allow: string[], mode: 'block'|'warn', failClosed: boolean, watchUrl: string, warnings?: string[] }} BansheeConfig
 */

/**
 * Read and parse a JSON object file.
 * @param {string} file
 * @param {string} label used in warnings
 * @param {string[]} warnings
 * @returns {Record<string, any>|null} null when the file is absent or unusable
 */
function readJsonObject(file, label, warnings) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err) {
    if (/** @type {any} */ (err)?.code !== 'ENOENT' && /** @type {any} */ (err)?.code !== 'ENOTDIR') warnings.push(`unreadable ${label}`);
    return null;
  }
  try {
    const value = JSON.parse(text);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {
    // falls through to the warning
  }
  warnings.push(`invalid ${label}`);
  return null;
}

/**
 * Pick the valid fields of one config file.
 * @param {Record<string, any>|null} raw
 * @param {string} label
 * @param {string[]} warnings
 * @param {{ allowWeb?: boolean }} [opts] `allowWeb: false` drops `web:<domain>` allow entries (project config)
 */
function pick(raw, label, warnings, { allowWeb = true } = {}) {
  /** @type {{ allow: string[], mode?: 'block'|'warn', failClosed?: boolean, watchUrl?: string }} */
  const out = { allow: [] };
  if (!raw) return out;
  if (raw.allow !== undefined) {
    if (Array.isArray(raw.allow)) {
      out.allow = raw.allow.filter((s) => typeof s === 'string' && s.trim()).map((s) => s.trim());
      if (!allowWeb) {
        const web = out.allow.filter((s) => /^web:/i.test(s));
        if (web.length) {
          out.allow = out.allow.filter((s) => !/^web:/i.test(s));
          warnings.push(`ignored "web:" entries in "allow" in ${label}: allow a domain in the user config (~/.config/banshee/config.json)`);
        }
      }
    } else warnings.push(`invalid "allow" in ${label}`);
  }
  if (raw.mode !== undefined) {
    if (raw.mode === 'block' || raw.mode === 'warn') out.mode = raw.mode;
    else warnings.push(`invalid "mode" in ${label}`);
  }
  if (raw.failClosed !== undefined) {
    if (typeof raw.failClosed === 'boolean') out.failClosed = raw.failClosed;
    else warnings.push(`invalid "failClosed" in ${label}`);
  }
  if (typeof raw.watchUrl === 'string' && raw.watchUrl) out.watchUrl = raw.watchUrl;
  return out;
}

/**
 * Load the effective configuration for a project directory. Never throws.
 * `allow` entries are `name`, `eco:name`, or `web:<domain>` for links (user config only). Defaults:
 * `{ allow: [], mode: 'block', failClosed: false, watchUrl: 'http://127.0.0.1:4666/event' }`.
 * A `warnings` array is present only when something was wrong with a config file.
 * @param {string} cwd project root
 * @param {{ home?: string, env?: Record<string, string|undefined> }} [opts]
 * @returns {BansheeConfig}
 */
export function loadConfig(cwd, { home, env = process.env } = {}) {
  /** @type {string[]} */
  const warnings = [];
  let userFile = null;
  try {
    userFile = join(home ?? homedir(), '.config', 'banshee', 'config.json');
  } catch {
    // no home directory: project config only
  }
  const user = pick(userFile ? readJsonObject(userFile, 'user config', warnings) : null, 'user config', warnings);
  const project = pick(cwd ? readJsonObject(join(cwd, '.banshee.json'), '.banshee.json', warnings) : null, '.banshee.json', warnings, { allowWeb: false });

  const allow = [...new Set([...user.allow, ...project.allow])];
  let mode = user.mode ?? project.mode ?? 'block';
  if (env.BANSHEE_MODE === 'block' || env.BANSHEE_MODE === 'warn') mode = env.BANSHEE_MODE;
  const failClosed = user.failClosed ?? project.failClosed ?? false;
  const watchUrl = env.BANSHEE_WATCH_URL || user.watchUrl || DEFAULT_WATCH_URL;

  /** @type {BansheeConfig} */
  const config = { allow, mode, failClosed, watchUrl };
  if (warnings.length) config.warnings = warnings;
  return config;
}

/**
 * Is a link's registrable domain on the allow list? Only `web:<domain>` entries count; bare names are package names.
 * The entry is lowercased, loses `www.`, and is reduced to its registrable domain.
 * @param {string} registrable
 * @param {string[]} allow
 * @returns {boolean}
 */
export function isLinkAllowed(registrable, allow) {
  if (!registrable || !Array.isArray(allow)) return false;
  for (const entry of allow) {
    const m = /^web:(.*)$/i.exec(String(entry).trim());
    if (!m) continue;
    const host = m[1].trim().toLowerCase().replace(/^www\./, '');
    if ((parseHost(host)?.registrable ?? host) === registrable) return true;
  }
  return false;
}

/**
 * Drop the command URLs whose registrable domain is allowed with `web:<domain>`.
 * @param {import('../core/command-urls.js').CommandUrl[]} urls
 * @param {string[]} allow
 * @returns {import('../core/command-urls.js').CommandUrl[]}
 */
export function dropAllowedUrls(urls, allow) {
  return urls.filter((u) => !isLinkAllowed(parseHost(commandLinkRef(u).raw)?.registrable ?? '', allow));
}
