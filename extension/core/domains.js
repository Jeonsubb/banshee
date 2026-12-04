// Domain parsing for links. Isomorphic: plain JS and `URL` only, no node: imports.

/**
 * @typedef {{ host: string, registrable: string, label: string, tld: string, sub: string, isIp: boolean, punycode: boolean }} ParsedHost
 */

/** Two-label public suffixes. A registrable domain under one of these has three labels (`kakao.co.kr`). */
export const MULTI_SUFFIXES = new Set(
  (
    'co.kr or.kr go.kr ac.kr ne.kr re.kr pe.kr mil.kr hs.kr ms.kr es.kr sc.kr kg.kr seoul.kr busan.kr ' +
    'co.uk org.uk ac.uk gov.uk me.uk com.au net.au org.au edu.au co.jp ne.jp or.jp ac.jp go.jp ' +
    'com.cn net.cn org.cn com.tw com.hk com.sg com.br co.in co.nz co.za com.mx com.tr'
  ).split(' '),
);

/** Common TLDs. A bare `label.tld/path` in free text counts as a link only when the TLD is listed here. */
export const COMMON_TLDS = new Set(
  (
    // generic and legacy
    'com net org info biz edu gov mil int mobi name pro asia tel xxx aero coop museum jobs travel cat ' +
    // new generic
    'xyz top icu cyou sbs cfd buzz click shop rest monster live store online site vip lol quest bond work fit bar ' +
    'cloud tech link page blog club fun space website app dev ai io co tv cc ws wiki help life world today news ' +
    'email group company agency solutions services digital network systems media studio design art guru ninja ' +
    'expert tools zone center city team love one red blue pink black gold best win bid date loan men party ' +
    'review trade stream download racing science host press moe run bio eco casino bet poker games fashion ' +
    'photo video music radio academy bank money pay finance capital cash credit cards market ' +
    // country codes
    'kr jp cn tw hk sg in uk us ca au nz de fr it es nl be ch at se no dk fi pl cz ru ua by kz tr gr pt ie hu ' +
    'ro bg sk si hr rs lt lv ee is lu mt cy il ae sa qa kw eg za ng ke ma tn br ar cl pe mx ve ec uy th vn my ' +
    'id ph pk bd lk np kh mn ir im tk ml ga cf gq to so la ly gg je ac me ee'
  ).split(' '),
);

/** TLDs that are also ordinary words or file endings in prose. A bare host with one of these needs a path to count as a link. */
const AMBIGUOUS_TLDS = new Set(['in', 'is', 'it', 'as', 'at', 'be', 'by', 'no', 'so', 'to', 'my', 'us', 'me', 'la', 'ly']);

const LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const MAX_INPUT = 4096;

/**
 * @param {string} host lowercase, no brackets
 * @returns {boolean}
 */
function isIpv4(host) {
  const m = IPV4_RE.exec(host);
  return Boolean(m) && m.slice(1).every((p) => Number(p) <= 255);
}

/**
 * Let the platform normalize unusual hosts: unicode (to punycode), percent-escapes, and number-style IPs
 * such as `3232235777` or `0xc0.168.1.1`. Returns '' on failure.
 * @param {string} host
 * @returns {string}
 */
function platformHost(host) {
  try {
    return new URL(`http://${host}/`).hostname.toLowerCase();
  } catch {
    return '';
  }
}

/**
 * @param {string} input
 * @returns {ParsedHost|null}
 */
function parse(input) {
  if (typeof input !== 'string') return null;
  let s = input.trim();
  if (!s || s.length > MAX_INPUT || /[\u0000-\u001f\u007f\s]/.test(s)) return null;
  s = s.replace(/\\/g, '/');

  // A scheme is `name:` that is not `host:port`.
  const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(s) && !/^[^/?#:@]+:\d+(?:[/?#]|$)/.test(s);
  if (hasScheme) {
    if (!/^https?:\/\//i.test(s)) return null;
    s = s.replace(/^https?:\/\//i, '');
  } else if (s.startsWith('//')) {
    s = s.slice(2);
  }

  let authority = s.split(/[/?#]/, 1)[0];
  const at = authority.lastIndexOf('@');
  if (at >= 0) authority = authority.slice(at + 1);

  let host;
  if (authority.startsWith('[')) {
    const close = authority.indexOf(']');
    if (close < 0) return null;
    const port = authority.slice(close + 1);
    if (port !== '' && !/^:\d{0,5}$/.test(port)) return null;
    host = authority.slice(0, close + 1).toLowerCase();
    const inner = host.slice(1, -1);
    if (!/^[0-9a-f:.]+$/.test(inner) || (inner.match(/:/g) ?? []).length < 2) return null;
    const norm = platformHost(host);
    if (!norm.startsWith('[') || !norm.endsWith(']')) return null;
    return { host: norm, registrable: norm, label: norm, tld: '', sub: '', isIp: true, punycode: false };
  }
  const colon = authority.lastIndexOf(':');
  if (colon >= 0) {
    if (!/^:\d{0,5}$/.test(authority.slice(colon))) return null;
    host = authority.slice(0, colon);
  } else {
    host = authority;
  }
  host = host.toLowerCase().replace(/\.$/, '');
  if (!host) return null;

  // Anything that is not plain ASCII letters, digits, dots and hyphens, or whose last label looks numeric, is normalized by the platform.
  const lastLabel = host.slice(host.lastIndexOf('.') + 1);
  if (!/^[a-z0-9.-]+$/.test(host) || /^(?:\d+|0x[0-9a-f]*)$/.test(lastLabel)) {
    host = platformHost(host).replace(/\.$/, '');
    if (!host) return null;
  }
  if (host.startsWith('www.') && host.indexOf('.', 4) > 0) host = host.slice(4);
  if (host.length > 253) return null;

  if (isIpv4(host)) return { host, registrable: host, label: host, tld: '', sub: '', isIp: true, punycode: false };

  const labels = host.split('.');
  if (labels.length < 2 || !labels.every((l) => LABEL_RE.test(l))) return null;
  if (/^\d+$/.test(labels[labels.length - 1])) return null;

  const last2 = labels.slice(-2).join('.');
  // A host that is exactly a two-label suffix (`gov.uk`, `co.kr`) is its own registrable domain: `www.gov.uk` is a real site.
  const take = MULTI_SUFFIXES.has(last2) && labels.length >= 3 ? 3 : 2;
  const regLabels = labels.slice(-take);
  return {
    host,
    registrable: regLabels.join('.'),
    label: regLabels[0],
    tld: labels[labels.length - 1],
    sub: labels.slice(0, -take).join('.'),
    isIp: false,
    punycode: labels.some((l) => l.startsWith('xn--')),
  };
}

/**
 * Parse a URL or a bare host (`kbstar-secure.top/abc`).
 * Lowercases; strips `www.`, port, userinfo and a trailing dot. Returns null for non-http(s) schemes
 * (mailto, javascript, tel) and invalid hosts. Never throws.
 * @param {unknown} input
 * @returns {ParsedHost|null}
 */
export function parseHost(input) {
  try {
    return parse(/** @type {string} */ (input));
  } catch {
    return null;
  }
}

const TRAILING = new Set(['.', ',', ')', ']', '}', '>', "'", '"']);

/**
 * Cut at the first character that cannot belong to a URL in prose, then trim trailing punctuation.
 * @param {string} s
 * @returns {string}
 */
function cleanUrl(s) {
  const cut = s.search(/[<>"'`]/);
  let out = cut >= 0 ? s.slice(0, cut) : s;
  while (out && TRAILING.has(out[out.length - 1])) out = out.slice(0, -1);
  return out;
}

const HTTP_RE = /https?:\/\/[\x21-\x7e]+/gi;
const BARE_RE = /(?<![A-Za-z0-9@._%+\/:-])((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z](?:[a-z0-9-]*[a-z0-9])?)((?::\d{1,5})?(?:[/?#][\x21-\x7e]*)?)/gi;

/**
 * Find links in free text: http(s) URLs and bare SMS-style links (`label.tld/path`, or `www.` hosts).
 * Bare links use `https://` in `url`. Results keep the order of appearance and are deduplicated by `url`.
 * Only ASCII is read after the scheme, so Korean text glued to a link does not become part of it.
 * @param {unknown} text
 * @returns {Array<{ url: string, raw: string }>}
 */
export function extractUrls(text) {
  if (typeof text !== 'string' || text.length === 0) return [];
  try {
    /** @type {Array<{ at: number, url: string, raw: string }>} */
    const found = [];
    let rest = text;
    for (const m of text.matchAll(HTTP_RE)) {
      const raw = cleanUrl(m[0]);
      rest = rest.slice(0, m.index) + ' '.repeat(m[0].length) + rest.slice(m.index + m[0].length);
      if (parseHost(raw)) found.push({ at: m.index ?? 0, url: raw, raw });
    }
    for (const m of rest.matchAll(BARE_RE)) {
      const host = m[1].toLowerCase();
      const tld = host.slice(host.lastIndexOf('.') + 1);
      const www = host.startsWith('www.');
      const tail = m[2];
      if (!www && !COMMON_TLDS.has(tld)) continue;
      if (!www && AMBIGUOUS_TLDS.has(tld) && !/^(?::\d+)?[/?#]/.test(tail)) continue;
      // A trailing `.` plus letters means the host continues into a word that is not a TLD; the regex already stopped there.
      const raw = cleanUrl(m[1] + tail);
      if (!raw) continue;
      const url = `https://${raw}`;
      if (parseHost(url)) found.push({ at: m.index ?? 0, url, raw });
    }
    found.sort((a, b) => a.at - b.at);
    const seen = new Set();
    /** @type {Array<{ url: string, raw: string }>} */
    const out = [];
    for (const f of found) {
      if (seen.has(f.url)) continue;
      seen.add(f.url);
      out.push({ url: f.url, raw: f.raw });
    }
    return out;
  } catch {
    return [];
  }
}
