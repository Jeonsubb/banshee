// Human- and agent-readable output. The block message is the product's main output:
// what was blocked, why, and the exact package to use instead, in a few lines.
import { findBrandByDomain } from './brands.js';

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

/**
 * The text sent to the agent when a tool call is blocked.
 * Lists PHANTOM and POSSESSED verdicts (and UNKNOWN ones, which only block under `failClosed`).
 * Returns '' when there is nothing to block.
 * @param {Verdict[]} verdicts
 * @returns {string}
 */
export function formatBlockMessage(verdicts) {
  const bad = (verdicts ?? []).filter((v) => v.verdict === 'PHANTOM' || v.verdict === 'POSSESSED' || v.verdict === 'UNKNOWN');
  if (bad.length === 0) return '';
  const lines = ['BANSHEE BLOCKED THIS TOOL CALL. Nothing was installed.'];
  for (const v of bad) {
    let line = `- ${v.verdict} ${label(v)}: ${why(v)}`;
    if (v.verdict !== 'UNKNOWN') {
      if (!v.suggestion) line += ' No replacement found. Ask the user which package they meant.';
      else if (v.suggestion.reason === 'nearest') line += ` Closest real package by name (verify it fits): ${v.suggestion.name}`;
      else line += ` Use instead: ${v.suggestion.name}`;
    }
    lines.push(line);
  }
  lines.push('Next step: rewrite the command with the suggested package. If you are sure the package is right, ask the user to add it to "allow" in .banshee.json.');
  return lines.join('\n');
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
 * @param {Verdict[]} verdicts
 * @returns {string}
 */
export function formatTable(verdicts) {
  if (!verdicts || verdicts.length === 0) return 'no packages found';
  const rows = verdicts.map((v) => {
    const notes = v.signals.map((s) => (s.id === 'POPULAR' || s.id === 'UNREACHABLE' ? `${s.id}: ${s.detail}` : s.id));
    if (v.suggestion) notes.push(`use ${v.suggestion.name}`);
    return [v.verdict, v.ref.ecosystem, v.ref.name, notes.join(', ')];
  });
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
