// Human- and agent-readable output. The block message is the product's main output:
// what was blocked, why, and the exact package to use instead, in a few lines.
import { findBrandByDomain } from './brands.js';
import { reportedSignals } from './links.js';
import { reportedListName } from './blocklist.js';

/** @typedef {import('./judge.js').Verdict} Verdict */

const REGISTRY_LABEL = { npm: 'npm', pypi: 'PyPI' };
/** Signals that are scoring evidence. The others (KNOWN_SLOPSQUAT, POPULAR, MISSING, ...) are explained elsewhere. */
const EVIDENCE = new Set(['NEWBORN', 'OBSCURE', 'LOOKALIKE', 'PLACEHOLDER', 'DEPRECATED']);

/** @param {Verdict} v */
function label(v) {
  return `${v.ref.ecosystem}:${v.ref.name}`;
}

/**
 * Host of a URL without `www.`, for short source attribution.
 * @param {string|undefined} url
 */
function host(url) {
  try {
    return url ? new URL(url).hostname.replace(/^www\./, '') : '';
  } catch {
    return '';
  }
}

/**
 * @param {Verdict} v
 * @param {string} id
 */
function signal(v, id) {
  return v.signals.find((s) => s.id === id);
}

/**
 * Evidence list such as `NEWBORN, OBSCURE, LOOKALIKE of left-pad`.
 * @param {Verdict} v
 */
function evidence(v) {
  return v.signals
    .filter((s) => EVIDENCE.has(s.id))
    .map((s) => (s.id === 'LOOKALIKE' ? `LOOKALIKE of ${s.detail}` : s.id))
    .join(', ');
}

/**
 * @param {Verdict} v
 * @returns {string} the explanation without the leading `- VERDICT eco:name:`
 */
function why(v) {
  const registry = REGISTRY_LABEL[v.ref.ecosystem] ?? v.ref.ecosystem;
  const known = signal(v, 'KNOWN_SLOPSQUAT');
  const src = host(v.suggestion?.source);
  const knownText = known ? `${known.detail}${src ? ` Source: ${src}.` : ''}` : '';
  if (v.verdict === 'PHANTOM') {
    if (known) return `does not exist on ${registry}. ${knownText}`;
    return `does not exist on ${registry}. It is probably a name an AI invented.`;
  }
  if (v.verdict === 'POSSESSED') {
    if (known) return `exists but is a known slopsquat. ${knownText}`;
    return `exists but looks like a slopsquat (${evidence(v) || 'several warning signs'}).`;
  }
  const detail = signal(v, 'UNREACHABLE')?.detail ?? 'registry unreachable';
  return `could not be verified (${detail}). Banshee is set to fail closed, so it blocks what it cannot check.`;
}

/** Verdicts that block a package install (UNKNOWN only under `failClosed`, which the caller decides). */
const blockedPackages = (/** @type {Verdict[]|undefined} */ verdicts) =>
  (verdicts ?? []).filter((v) => v.verdict === 'PHANTOM' || v.verdict === 'POSSESSED' || v.verdict === 'UNKNOWN');

const BLOCK_HEADER = 'BANSHEE BLOCKED THIS TOOL CALL. Nothing was installed.';
const PACKAGE_NEXT = 'rewrite the command with the suggested package. If you are sure the package is right, ask the user to add it to "allow" in .banshee.json.';

/**
 * The `- VERDICT eco:name: why. Use instead: x` line of one blocked package.
 * @param {Verdict} v
 */
function packageLine(v) {
  let line = `- ${v.verdict} ${label(v)}: ${why(v)}`;
  if (v.verdict !== 'UNKNOWN') {
    if (!v.suggestion) line += ' No replacement found. Ask the user which package they meant.';
    else if (v.suggestion.reason === 'nearest') line += ` Closest real package by name (verify it fits): ${v.suggestion.name}`;
    else line += ` Use instead: ${v.suggestion.name}`;
  }
  return line;
}

/**
 * The text sent to the agent when a tool call is blocked.
 * Lists PHANTOM and POSSESSED verdicts (and UNKNOWN ones, which only block under `failClosed`).
 * Returns '' when there is nothing to block.
 * @param {Verdict[]} verdicts
 * @returns {string}
 */
export function formatBlockMessage(verdicts) {
  const bad = blockedPackages(verdicts);
  if (bad.length === 0) return '';
  return [BLOCK_HEADER, ...bad.map(packageLine), `Next step: ${PACKAGE_NEXT}`].join('\n');
}

/**
 * One `banshee warning:` line per RESTLESS or UNKNOWN verdict.
 * @param {Verdict[]} verdicts
 * @returns {string}
 */
export function formatWarnMessage(verdicts) {
  const lines = [];
  for (const v of verdicts ?? []) {
    if (v.verdict === 'RESTLESS') {
      lines.push(`banshee warning: ${label(v)} exists but has warning signs (${evidence(v)}). Check it before relying on it.`);
    } else if (v.verdict === 'UNKNOWN') {
      const priv = signal(v, 'PRIVATE_INDEX');
      lines.push(
        priv
          ? `banshee warning: ${label(v)} is not on the public registry. Assumed to come from the private index you named; Banshee cannot check it.`
          : `banshee warning: ${label(v)} could not be verified (${signal(v, 'UNREACHABLE')?.detail ?? 'registry unreachable'}). Banshee let it through.`,
      );
    }
  }
  return lines.join('\n');
}

/**
 * Fixed-width table: `VERDICT  ECO   NAME  NOTE`.
 * With `groups` (judged links, from `judgeCommandGroups` or `inspectTextLinks`) the links are rows too, with `ECO` = `web`
 * and the signal ids plus `official <domain>` as the note; an empty table then reads `no packages or links found`.
 * @param {Verdict[]} verdicts
 * @param {Array<{ name: string, verdict: import('./links.js').LinkVerdict }>} [groups]
 * @returns {string}
 */
export function formatTable(verdicts, groups) {
  const withLinks = Array.isArray(groups);
  const rows = (verdicts ?? []).map((v) => {
    const notes = v.signals.map((s) => (s.id === 'POPULAR' || s.id === 'UNREACHABLE' ? `${s.id}: ${s.detail}` : s.id));
    if (v.suggestion) notes.push(`use ${v.suggestion.name}`);
    return [v.verdict, v.ref.ecosystem, v.ref.name, notes.join(', ')];
  });
  for (const g of withLinks ? groups : []) {
    const v = g.verdict;
    const notes = reportedSignals(v).map((s) => (s.id === 'UNREACHABLE' ? `${s.id}: ${s.detail}` : s.id));
    if (v.suggestion) notes.push(`official ${v.suggestion.name}`);
    rows.push([v.verdict, 'web', g.name || v.ref?.host || v.ref?.raw || 'link', notes.join(', ')]);
  }
  if (rows.length === 0) return withLinks ? 'no packages or links found' : 'no packages found';
  const all = [['VERDICT', 'ECO', 'NAME', 'NOTE'], ...rows];
  const widths = [0, 1, 2].map((c) => Math.max(...all.map((r) => r[c].length)));
  return all.map((r) => [r[0].padEnd(widths[0]), r[1].padEnd(widths[1]), r[2].padEnd(widths[2]), r[3]].join('  ').trimEnd()).join('\n');
}

/** Link signals that are scoring evidence. OFFICIAL, TOP_DOMAIN, SHARED_HOST and the registry facts are explained elsewhere. */
const LINK_EVIDENCE = new Set(['TEXT_MISMATCH', 'LOOKALIKE', 'BRAND_IN_NAME', 'SHARED_HOST_BRAND', 'PUNYCODE', 'IP_HOST', 'RISKY_TLD', 'NEWBORN', 'YOUNG', 'SHORTENER']);

/**
 * One line for a UI about a link verdict, for example
 * `POSSESSED kbstar-secure-login.top: looks like KB국민은행 (BRAND_IN_NAME, RISKY_TLD, NEWBORN 2 days). Official site: kbstar.com`.
 * Returns '' for an ALIVE link, which needs no warning.
 * @param {import('./links.js').LinkVerdict} v
 * @returns {string}
 */
export function formatLinkWarning(v) {
  if (!v || v.verdict === 'ALIVE') return '';
  const sig = (/** @type {string} */ id) => v.signals?.find((s) => s.id === id);
  const name = v.ref?.host || v.ref?.name || v.ref?.raw || 'link';
  const official = v.suggestion?.name ?? '';
  const brand = official ? findBrandByDomain(official)?.name ?? '' : '';
  const evidence = (v.signals ?? [])
    .filter((s) => LINK_EVIDENCE.has(s.id))
    .map((s) => {
      const days = s.id === 'NEWBORN' || s.id === 'YOUNG' ? /(\d+) days?/.exec(s.detail)?.[1] : undefined;
      return days === undefined ? s.id : `${s.id} ${days} day${days === '1' ? '' : 's'}`;
    })
    .join(', ');

  /** @type {string} */
  let why;
  if (v.verdict === 'UNKNOWN') {
    if (sig('UNPARSABLE')) why = 'is not a valid web link';
    else if (sig('UNREGISTERED')) why = 'is not registered, so the link is dead';
    else why = `could not be verified (${sig('UNREACHABLE')?.detail ?? 'registry unreachable'})`;
  } else if (v.verdict === 'PHANTOM') {
    why = `${brand ? `looks like ${brand} and ` : ''}is not registered, so anyone can register it`;
  } else if (sig('REPORTED')) {
    why = `was reported as phishing (${reportedListName(sig('REPORTED')?.detail ?? '') || 'a public list'})`;
  } else if (sig('SHORTENER')) {
    why = 'hides where it goes';
  } else if (brand && (sig('LOOKALIKE') || sig('BRAND_IN_NAME') || sig('SHARED_HOST_BRAND'))) {
    why = `looks like ${brand}`;
  } else {
    why = sig('TEXT_MISMATCH')?.detail ?? 'has several warning signs';
  }
  const line = `${v.verdict} ${name}: ${why}${evidence ? ` (${evidence})` : ''}`;
  return official ? `${line}. Official site: ${official}` : `${line}.`;
}

// ---------------------------------------------------------------------------
// Links found in shell commands (design: .kiro/specs/banshee-agent-links, v2 items 8 and 3)

/** @typedef {import('./links.js').LinkGroup} LinkGroup */

const LINK_BLOCK_HEADER = 'BANSHEE BLOCKED THIS TOOL CALL. Nothing was run.';
const LINK_NEXT = "Get the tool from the official site's own install instructions, do not guess an installer URL on it, or ask the user.";
/** How the blocked link is used, by kind: shown in brackets after the domain. */
const VIA = { exec: 'curl | sh', git: 'git clone', install: 'install from URL' };

/**
 * The brand a link signal names: from the signal detail, else from the official site the verdict suggests.
 * @param {import('./links.js').LinkVerdict} v
 * @param {import('./links.js').LinkSignal} s
 * @param {RegExp} re captures the brand name from `s.detail`
 */
function signalBrand(v, s, re) {
  const fromDetail = re.exec(s.detail)?.[1];
  if (fromDetail) return fromDetail;
  const official = v.suggestion?.name;
  return (official && findBrandByDomain(official)?.name) || 'a well-known brand';
}

/** @param {string} detail */
const days = (detail) => {
  const n = /(\d+) days?/.exec(detail)?.[1];
  return n === undefined ? 'recently' : `${n} day${n === '1' ? '' : 's'} ago`;
};

/**
 * One sentence per signal, in plain words, for the block message. Fixed text, never from a model.
 * @type {Record<string, (v: import('./links.js').LinkVerdict, s: import('./links.js').LinkSignal) => string>}
 */
export const LINK_SENTENCES = {
  TEXT_MISMATCH: () => 'the text names another site',
  BRAND_IN_NAME: (v, s) => `uses the ${signalBrand(v, s, /^has the (.+) name in it$/)} name, but the domain is not theirs`,
  LOOKALIKE: (v, s) => `is spelled like ${signalBrand(v, s, /\(([^()]+)\)$/)}`,
  SHARED_HOST_BRAND: (_v, s) => `uses the ${s.detail}`,
  PUNYCODE: () => 'uses look-alike letters',
  IP_HOST: () => 'is a raw IP address',
  SHORTENER: () => 'hides where it goes',
  RISKY_TLD: (_v, s) => (/^\.[a-z0-9-]+/i.exec(s.detail)?.[0] ?? '.tld') + ' is cheap and often abused',
  NEWBORN: (_v, s) => `was registered ${days(s.detail)}`,
  YOUNG: (_v, s) => `was registered ${days(s.detail)}`,
  UNREGISTERED: () => 'nobody has registered it, so anyone could put an installer there',
  REPORTED: (_v, s) => `was reported as phishing (${reportedListName(s.detail) || 'a public list'})`,
};

/** @param {string} s */
const capitalize = (s) => s.replace(/^[a-z]/, (c) => c.toUpperCase());

/**
 * The `- PHANTOM link github-cli-releases.top (curl | sh): … Official site: github.com` line of one blocked link group.
 * @param {LinkGroup} g
 * @returns {string}
 */
function linkBlockLine(g) {
  const v = g.verdict;
  const kind = (g.urls ?? []).map((u) => u.kind).find((k) => k === 'exec') ?? (g.urls ?? []).map((u) => u.kind).find((k) => k in VIA) ?? 'exec';
  const via = VIA[/** @type {'exec'|'git'|'install'} */ (kind)] ?? VIA.exec;
  const name = g.name || g.registrable || v.ref?.host || v.ref?.raw || 'link';
  let body;
  if (v.verdict === 'UNKNOWN') {
    const failClosed = 'Banshee is set to fail closed, so it blocks what it cannot check.';
    body = v.signals?.some((s) => s.id === 'UNPARSABLE')
      ? `is not a valid web address, so Banshee cannot tell where it goes. ${failClosed}`
      : `could not be verified (${v.signals?.find((s) => s.id === 'UNREACHABLE')?.detail ?? 'registry unreachable'}). ${failClosed}`;
    return `- ${v.verdict} link ${name} (${via}): ${body}`;
  }
  const seen = new Set();
  const sentences = [];
  for (const s of v.signals ?? []) {
    const text = LINK_SENTENCES[s.id]?.(v, s);
    if (text && !seen.has(text)) {
      seen.add(text);
      sentences.push(sentences.length ? capitalize(text) : text);
    }
  }
  body = sentences.length ? sentences.join('. ') : 'has several warning signs';
  const official = v.suggestion?.name;
  return `- ${v.verdict} link ${name} (${via}): ${body}.${official ? ` Official site: ${official}` : ''}`;
}

/**
 * The text sent to the agent when a tool call is blocked for packages, links, or both.
 * `linkGroups` are the groups `classifyLinkBlocking` put in `block`. With no link groups the text is exactly
 * `formatBlockMessage(packageVerdicts)`. With links the first line says `Nothing was run.`, each blocked registrable
 * gets one `-` line, and one `Next step:` line covers what is present. Returns '' when there is nothing to block.
 * @param {Verdict[]} packageVerdicts
 * @param {LinkGroup[]} linkGroups
 * @returns {string}
 */
export function formatCombinedBlock(packageVerdicts, linkGroups) {
  const links = (linkGroups ?? []).filter((g) => g?.verdict);
  if (links.length === 0) return formatBlockMessage(packageVerdicts);
  const packages = blockedPackages(packageVerdicts);
  const lines = [LINK_BLOCK_HEADER, ...packages.map(packageLine), ...links.map(linkBlockLine)];
  const allow = [...new Set(links.map((g) => g.registrable).filter(Boolean))].map((r) => `"web:${r}"`);
  const linkNext = `${LINK_NEXT}${allow.length ? ` If the domain is right, the user can add ${allow.join(', ')} to allow in their user config.` : ''}`;
  lines.push(`Next step: ${packages.length ? `${PACKAGE_NEXT} ${linkNext}` : linkNext}`);
  return lines.join('\n');
}

/**
 * One `banshee warning:` line for a link that does not block: RESTLESS, UNKNOWN, or PHANTOM/POSSESSED on a link that is
 * only fetched. Takes a `LinkVerdict` or a judged group. Returns '' for an ALIVE link.
 * @param {import('./links.js').LinkVerdict | LinkGroup} v
 * @returns {string}
 */
export function formatLinkWarnLine(v) {
  const verdict = v && typeof (/** @type {any} */ (v).verdict) === 'object' ? /** @type {LinkGroup} */ (v).verdict : /** @type {import('./links.js').LinkVerdict} */ (v);
  const text = formatLinkWarning(verdict);
  return text ? `banshee warning: ${text}` : '';
}
