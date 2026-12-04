// Banshee extension: message handler. Pure module (no chrome.* calls) so it can run in the
// service worker and, for demos and tests, directly in a page or in Node.
import * as core from './core/index.js';

let registry = null;
/** Swap the registry (tests, offline demos). */
export function setRegistry(r) { registry = r; }

let blocklist = null;
/** Set the optional list of reported phishing URLs (or null). A list older than 72 h is ignored by the engine. */
export function setBlocklist(list) { blocklist = list || null; }
function reg() {
  if (!registry) registry = core.createRegistry({ timeoutMs: 6000 });
  return registry;
}

function compact(v) {
  if (!v) return null;
  const ref = v.ref || {};
  let warning = null;
  if (ref.ecosystem === 'web' && typeof core.formatLinkWarning === 'function') {
    try { warning = core.formatLinkWarning(v); } catch { warning = null; }
  }
  return {
    eco: ref.ecosystem,
    name: ref.name,
    raw: ref.raw,
    text: ref.text ?? null,
    verdict: v.verdict,
    score: v.score,
    signals: (v.signals || []).map((s) => ({ id: s.id, detail: s.detail ?? '' })),
    suggestion: v.suggestion ? { name: v.suggestion.name, reason: v.suggestion.reason, source: v.suggestion.source ?? null } : null,
    created: v.registry?.created ?? null,
    warning,
  };
}

function registrableOf(href) {
  try {
    if (typeof core.parseHost === 'function') return core.parseHost(href)?.registrable ?? null;
    return new URL(href).hostname.replace(/^www\./, '');
  } catch { return null; }
}

/**
 * Messages:
 *  { type: 'judgePackages', text }            -> { ok, verdicts }
 *  { type: 'judgeLinks', anchors: [{href,text}] } -> { ok, results: [verdict|null] aligned with anchors }
 *  { type: 'ping' }                           -> { ok: true, links: boolean }
 */
export async function handle(msg) {
  try {
    if (!msg || typeof msg !== 'object') return { ok: false, error: 'bad message' };
    if (msg.type === 'ping') return { ok: true, links: typeof core.inspectLinks === 'function' };
    if (msg.type === 'judgePackages') {
      const text = String(msg.text || '').slice(0, 60000);
      const vs = await core.inspectText(text, { registry: reg() });
      return { ok: true, verdicts: vs.map(compact) };
    }
    if (msg.type === 'judgeLinks') {
      if (typeof core.inspectLinks !== 'function') return { ok: false, error: 'links engine not available' };
      const anchors = (Array.isArray(msg.anchors) ? msg.anchors : []).slice(0, 120)
        .filter((a) => a && typeof a.href === 'string' && /^https?:/i.test(a.href))
        .map((a) => ({ href: a.href, text: String(a.text || '').slice(0, 300) }));
      const vs = await core.inspectLinks(anchors, { registry: reg(), blocklist });
      const results = anchors.map((a) => {
        const r = registrableOf(a.href);
        // A REPORTED verdict belongs to the one link that was listed: another link to the same domain must not inherit it.
        const mine = typeof core.normalizeUrl === 'function' ? core.normalizeUrl(a.href) : a.href;
        const same = vs.filter((v) => v?.ref?.name === r
          && (!(v.signals || []).some((s) => s.id === 'REPORTED') || (mine !== '' && mine === core.normalizeUrl(v.ref.raw))));
        const exact = same.find((v) => v.ref.raw === a.href && (v.ref.text ?? '') === a.text)
          || same.find((v) => (v.ref.text ?? '') === a.text)
          || same.find((v) => !(v.signals || []).some((s) => s.id === 'TEXT_MISMATCH'))
          || same[0] || null;
        return compact(exact);
      });
      return { ok: true, results };
    }
    return { ok: false, error: `unknown message type ${msg.type}` };
  } catch (e) {
    return { ok: false, error: String(e && e.message || e) };
  }
}
