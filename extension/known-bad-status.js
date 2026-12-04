// Banshee popup: the line under the OpenPhish checkbox. A tiny module so the popup does not load the whole engine.
import { BLOCKLIST_MAX_AGE_MS } from './core/blocklist.js';

/**
 * What the popup shows under the checkbox. `rec` is the stored record or null.
 * @param {boolean} on the setting
 * @param {{ fetchedAt: number, size: number }|null|undefined} rec
 * @param {number} t now in ms
 * @returns {string} '' when the setting is off
 */
export function statusLine(on, rec, t) {
  if (!on) return '';
  if (!rec || !Number.isFinite(rec.fetchedAt)) return 'list: not downloaded yet';
  if (t - rec.fetchedAt > BLOCKLIST_MAX_AGE_MS) return 'list expired';
  const when = new Date(rec.fetchedAt).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
  return `list: ${rec.size} URLs, updated ${when}`;
}
