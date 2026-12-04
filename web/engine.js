// Loads the shared Banshee engine (../core/index.js) and exposes one browser registry.
// The same modules run inside the Kiro hook, the CLI and the MCP server.

let corePromise = null;
let registry = null;

export function loadCore() {
  if (!corePromise) {
    corePromise = import('../core/index.js')
      .then((m) => m)
      .catch((err) => {
        console.warn('[banshee] core engine not available:', err?.message ?? err);
        return null;
      });
  }
  return corePromise;
}

const OFFLINE = new URLSearchParams(location.search).get('offline') === '1';
export const isOffline = () => OFFLINE;

// Canned registry answers for ?offline=1 (deterministic recordings). Values are the real
// registry responses captured on 2026-12-04; anything not listed answers 404 (missing).
const F = (o) => ({ status: 'found', exists: true, created: null, versions: null, latest: null, deprecated: false, description: null, weeklyDownloads: null, ...o });
export const OFFLINE_FIXTURES = {
  'npm:react-codeshift': F({ created: '2026-01-14T21:02:51.762Z', versions: 1, latest: '1.0.0', description: '🚫 Placeholder to prevent dependency confusion.', weeklyDownloads: 18 }),
  'npm:arangodb': F({ created: '2024-10-28T02:48:11.133Z', versions: 1, latest: '0.0.1-security', description: 'security holding package', weeklyDownloads: 12 }),
  'npm:create-react-app': F({ created: '2016-07-17T14:18:51.006Z', versions: 105, latest: '5.1.0', description: 'Create React apps with no build configuration.', weeklyDownloads: 34920 }),
  'npm:arangojs': F({ created: '2014-03-11T00:00:00.000Z', versions: 150, latest: '10.1.2', description: 'The official ArangoDB JavaScript driver.', weeklyDownloads: 90000 }),
  'npm:@notionhq/client': F({ created: '2021-05-12T00:00:00.000Z', versions: 60, latest: '5.0.0', description: 'A simple and easy to use client for the Notion API', weeklyDownloads: 900000 }),
  'web:cjlogistics.com': F({ created: '2004-03-02T00:00:00Z' }),
  'pypi:pyhwp': F({ created: '2012-05-25T07:55:58.575Z', versions: 21, latest: '0.1b15', description: 'hwp file format parser' }),
};

export async function getRegistry() {
  const core = await loadCore();
  if (!core) return null;
  if (!registry) {
    if (OFFLINE && core.createFixtureRegistry) {
      const fixture = core.createFixtureRegistry(OFFLINE_FIXTURES);
      // small artificial latency so the meter still hunts on camera (driven by setTimeout → vclock-safe)
      const later = (v) => new Promise((r) => setTimeout(() => r(v), 320));
      registry = {
        lookup: (eco, name) => later(fixture.lookup(eco, name)),
        lookupDomain: (d) => later(fixture.lookupDomain ? fixture.lookupDomain(d) : fixture.lookup('web', d)),
      };
    } else {
      registry = core.createRegistry({ fetch: window.fetch.bind(window), timeoutMs: 4000 });
    }
  }
  return registry;
}

export const VERDICTS = ['ALIVE', 'UNKNOWN', 'RESTLESS', 'POSSESSED', 'PHANTOM'];

export function severity(v) {
  const i = VERDICTS.indexOf(v);
  return i < 0 ? 0 : i;
}

export function isBlocking(v) {
  return v === 'PHANTOM' || v === 'POSSESSED';
}

/** Fallback normalization when core is missing (mirrors core/names.js). */
export function normalizeLoose(eco, name) {
  let n = String(name ?? '').trim().replace(/^["']|["']$/g, '');
  n = n.replace(/\[.*$/, '').replace(/(===|==|>=|<=|~=|!=|<|>|@\d).*$/, '');
  n = n.toLowerCase();
  if (eco === 'pypi') n = n.replace(/[-_.]+/g, '-');
  return n;
}

export async function normalize(eco, name) {
  const core = await loadCore();
  if (core?.normalizeName) {
    const base = String(name ?? '').replace(/\[.*$/, '');
    return core.normalizeName(eco, base) || normalizeLoose(eco, name);
  }
  return normalizeLoose(eco, name);
}

const SIGNAL_TEXT = {
  KNOWN_SLOPSQUAT: 'known AI-invented name',
  POPULAR: 'established package',
  MISSING: 'not on the registry',
  NEWBORN: 'brand new',
  OBSCURE: 'almost nobody uses it',
  LOOKALIKE: 'looks like a popular package',
  PLACEHOLDER: 'placeholder / squat',
  DEPRECATED: 'deprecated',
  UNREACHABLE: 'registry unreachable',
  PRIVATE_INDEX: 'private index, cannot verify',
  // links
  OFFICIAL: 'official site',
  TOP_DOMAIN: 'well-known site',
  UNREGISTERED: 'nobody owns this domain',
  YOUNG: 'registered this year',
  BRAND_IN_NAME: 'uses a brand it does not own',
  TEXT_MISMATCH: 'link text points elsewhere',
  RISKY_TLD: 'abuse-heavy ending',
  PUNYCODE: 'look-alike characters',
  IP_HOST: 'raw IP address',
  SHORTENER: 'destination hidden',
  SHARED_HOST_BRAND: 'brand on free hosting',
  UNPARSABLE: 'not a web address',
};

const DETAIL_ONLY = new Set(['BRAND_IN_NAME', 'TEXT_MISMATCH', 'RISKY_TLD', 'LOOKALIKE', 'UNREGISTERED', 'SHARED_HOST_BRAND', 'PUNYCODE', 'IP_HOST', 'NEWBORN', 'YOUNG', 'OFFICIAL']);
export function signalText(sig) {
  if (DETAIL_ONLY.has(sig?.id) && sig?.detail) return String(sig.detail);
  const base = SIGNAL_TEXT[sig?.id] ?? String(sig?.id ?? '').toLowerCase();
  const detail = sig?.detail ? String(sig.detail) : '';
  if (!detail) return base;
  if (sig.id === 'KNOWN_SLOPSQUAT') return base;
  return `${base}: ${detail}`;
}

export const WEB_BLURB = {
  ALIVE: 'real, established site',
  UNKNOWN: 'could not verify',
  RESTLESS: 'be careful',
  POSSESSED: 'impersonation',
  PHANTOM: 'unregistered look-alike',
};

export const VERDICT_BLURB = {
  ALIVE: 'real, established',
  UNKNOWN: 'could not verify',
  RESTLESS: 'exists, but something is off',
  POSSESSED: 'exists, but it is a squat or lookalike',
  PHANTOM: 'does not exist',
};
