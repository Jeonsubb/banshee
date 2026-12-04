import { test } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { formatBlockMessage, formatWarnMessage, formatTable, formatCombinedBlock, formatLinkWarnLine, LINK_SENTENCES } from '../core/messages.js';

const ref = (ecosystem, name) => ({ ecosystem, name, raw: name, source: 'command', origin: name });
const mk = (verdict, r, signals = [], suggestion = null) => ({ ref: r, verdict, score: 0, signals, suggestion, registry: null, checkedAt: '2026-12-04T00:00:00.000Z' });

const KNOWN_PHANTOM = mk('PHANTOM', ref('pypi', 'huggingface-cli'), [{ id: 'KNOWN_SLOPSQUAT', detail: 'Invented by LLMs. An empty package got 30,000+ downloads.' }], {
  name: 'huggingface_hub', reason: 'known', source: 'https://www.lasso.security/blog/ai-package-hallucinations',
});
const POSSESSED = mk('POSSESSED', ref('npm', 'expresss'), [{ id: 'NEWBORN', detail: 'x' }, { id: 'OBSCURE', detail: 'y' }, { id: 'LOOKALIKE', detail: 'express' }], { name: 'express', reason: 'nearest' });
const PLAIN_PHANTOM = mk('PHANTOM', ref('npm', 'made-up-widget-kit'), [{ id: 'MISSING', detail: 'not found on npm' }], null);
const NEAR_PHANTOM = mk('PHANTOM', ref('npm', 'expresz'), [{ id: 'MISSING', detail: '' }], { name: 'express', reason: 'nearest' });
const RESTLESS = mk('RESTLESS', ref('npm', 'quiet-niche-lib'), [{ id: 'OBSCURE', detail: '40 downloads last week' }]);
const UNKNOWN = mk('UNKNOWN', ref('npm', 'flaky'), [{ id: 'UNREACHABLE', detail: 'HTTP 503' }]);
const PRIVATE = mk('UNKNOWN', ref('pypi', 'acme-internal'), [{ id: 'PRIVATE_INDEX', detail: '' }]);
const ALIVE = mk('ALIVE', ref('npm', 'react'), [{ id: 'POPULAR', detail: 'rank 441' }]);

test('block message: header, one line per blocked package, replacement, next step', () => {
  const msg = formatBlockMessage([KNOWN_PHANTOM, POSSESSED, ALIVE, RESTLESS]);
  const lines = msg.split('\n');
  assert.equal(lines[0], 'BANSHEE BLOCKED THIS TOOL CALL. Nothing was installed.');
  assert.equal(lines.length, 4);
  assert.match(lines[1], /^- PHANTOM pypi:huggingface-cli: does not exist on PyPI\. .*Source: lasso\.security\. Use instead: huggingface_hub$/);
  assert.equal(lines[2], '- POSSESSED npm:expresss: exists but looks like a slopsquat (NEWBORN, OBSCURE, LOOKALIKE of express). Closest real package by name (verify it fits): express');
  assert.equal(lines[3], 'Next step: rewrite the command with the suggested package. If you are sure the package is right, ask the user to add it to "allow" in .banshee.json.');
});

test('block message: known POSSESSED says so; a missing name names the closest real package', () => {
  const known = mk('POSSESSED', ref('npm', 'arangodb'), [{ id: 'KNOWN_SLOPSQUAT', detail: 'A researcher registered it.' }], { name: 'arangojs', reason: 'known', source: 'https://www.theregister.com/x' });
  assert.match(formatBlockMessage([known]), /- POSSESSED npm:arangodb: exists but is a known slopsquat\. A researcher registered it\. Source: theregister\.com\. Use instead: arangojs\n/);
  assert.match(formatBlockMessage([NEAR_PHANTOM]), /does not exist on npm\. It is probably a name an AI invented\. Closest real package by name \(verify it fits\): express\n/);
});

test('block message: without a replacement it tells the agent to ask the user', () => {
  assert.match(formatBlockMessage([PLAIN_PHANTOM]), /- PHANTOM npm:made-up-widget-kit: does not exist on npm\. .* No replacement found\. Ask the user which package they meant\.\n/);
});

test('block message: UNKNOWN verdicts are listed (they block only under failClosed)', () => {
  const msg = formatBlockMessage([UNKNOWN]);
  assert.match(msg, /- UNKNOWN npm:flaky: could not be verified \(HTTP 503\)\./);
  assert.ok(!/Use instead/.test(msg));
});

test('block message is empty when nothing blocks', () => {
  assert.equal(formatBlockMessage([]), '');
  assert.equal(formatBlockMessage([ALIVE, RESTLESS]), '');
});

test('warn message: one line per RESTLESS or UNKNOWN verdict', () => {
  const msg = formatWarnMessage([ALIVE, RESTLESS, UNKNOWN, PRIVATE, POSSESSED]);
  const lines = msg.split('\n');
  assert.equal(lines.length, 3);
  assert.ok(lines.every((l) => l.startsWith('banshee warning: ')));
  assert.match(lines[0], /npm:quiet-niche-lib .*\(OBSCURE\)/);
  assert.match(lines[1], /npm:flaky could not be verified \(HTTP 503\)\. Banshee let it through\./);
  assert.match(lines[2], /pypi:acme-internal is not on the public registry/);
  assert.equal(formatWarnMessage([ALIVE]), '');
  assert.equal(formatWarnMessage([]), '');
});

test('table: fixed-width columns with a header', () => {
  const lines = formatTable([KNOWN_PHANTOM, POSSESSED, ALIVE]).split('\n');
  assert.equal(lines.length, 4);
  assert.match(lines[0], /^VERDICT {4}ECO {3}NAME {13}NOTE$/);
  const col = lines[0].indexOf('NAME');
  assert.equal(lines[1].indexOf('huggingface-cli'), col);
  assert.equal(lines[2].indexOf('expresss'), col);
  assert.equal(lines[3].indexOf('react'), col);
  assert.match(lines[1], /^PHANTOM {4}pypi {2}huggingface-cli {2}KNOWN_SLOPSQUAT, use huggingface_hub$/);
  assert.match(lines[3], /POPULAR: rank 441$/);
  assert.equal(formatTable([]), 'no packages found');
});

// ---------------------------------------------------------------------------
// Links in commands: formatCombinedBlock, the sentence map, formatLinkWarnLine

const linkVerdict = (verdict, host, ids, suggestion = null) => ({
  ref: { ecosystem: 'web', name: host, raw: `https://${host}/`, source: 'command', origin: `https://${host}/`, host },
  verdict, score: 0, signals: ids.map(([id, detail]) => ({ id, detail })), suggestion, registry: null, checkedAt: '2026-12-04T00:00:00.000Z',
});
const linkGroup = (host, kinds, verdict, extra = {}) => ({
  registrable: host, name: host, host, urls: kinds.map((kind) => ({ url: `https://${host}/i.sh`, host, kind })), verdict, ...extra,
});
const OFFICIAL_GITHUB = { name: 'github.com', reason: 'official' };
const PHANTOM_LINK = linkGroup('github-cli-releases.top', ['exec'], linkVerdict('PHANTOM', 'github-cli-releases.top', [
  ['BRAND_IN_NAME', 'has the GitHub name in it'],
  ['UNREGISTERED', 'nobody owns this domain; anyone can register it'],
], OFFICIAL_GITHUB));

test('link block message: the exact example from the design', () => {
  assert.equal(
    formatCombinedBlock([], [PHANTOM_LINK]),
    [
      'BANSHEE BLOCKED THIS TOOL CALL. Nothing was run.',
      '- PHANTOM link github-cli-releases.top (curl | sh): uses the GitHub name, but the domain is not theirs. Nobody has registered it, so anyone could put an installer there. Official site: github.com',
      'Next step: Get the tool from the official site\'s own install instructions, do not guess an installer URL on it, or ask the user. If the domain is right, the user can add "web:github-cli-releases.top" to allow in their user config.',
    ].join('\n'),
  );
});

test('link block message: signals become sentences in signal order, each said once', () => {
  const g = linkGroup('kbstar.top', ['git'], linkVerdict('POSSESSED', 'kbstar.top', [
    ['LOOKALIKE', 'resembles kbstar.com (KB국민은행)'], ['RISKY_TLD', '.top is cheap and often abused'], ['NEWBORN', 'registered 3 days ago'], ['NEWBORN', 'registered 3 days ago'],
  ], { name: 'kbstar.com', reason: 'official' }));
  assert.equal(
    formatCombinedBlock([], [g]).split('\n')[1],
    '- POSSESSED link kbstar.top (git clone): is spelled like KB국민은행. .top is cheap and often abused. Was registered 3 days ago. Official site: kbstar.com',
  );
});

test('link block message: no official site, no sentence map hit', () => {
  const g = linkGroup('x.dev', ['install'], linkVerdict('POSSESSED', 'x.dev', [['OFFICIAL', 'x']]));
  assert.equal(formatCombinedBlock([], [g]).split('\n')[1], '- POSSESSED link x.dev (install from URL): has several warning signs.');
  const ip = linkGroup('8.8.8.8', ['exec'], linkVerdict('RESTLESS', '8.8.8.8', [['IP_HOST', 'a raw IP address instead of a name']]));
  assert.equal(formatCombinedBlock([], [ip]).split('\n')[1], '- RESTLESS link 8.8.8.8 (curl | sh): is a raw IP address.');
});

test('link block message: every sentence in the map', () => {
  const v = linkVerdict('POSSESSED', 'x.dev', [], { name: 'github.com', reason: 'official' });
  const say = (id, detail) => LINK_SENTENCES[id](v, { id, detail });
  assert.equal(say('TEXT_MISMATCH', ''), 'the text names another site');
  assert.equal(say('BRAND_IN_NAME', 'has the Naver name in it'), 'uses the Naver name, but the domain is not theirs');
  assert.equal(say('BRAND_IN_NAME', ''), 'uses the GitHub name, but the domain is not theirs'); // brand from the official site
  assert.equal(say('LOOKALIKE', 'resembles github.com (GitHub)'), 'is spelled like GitHub');
  assert.equal(say('SHARED_HOST_BRAND', 'GitHub name on vercel.app'), 'uses the GitHub name on vercel.app');
  assert.equal(say('PUNYCODE', ''), 'uses look-alike letters');
  assert.equal(say('IP_HOST', ''), 'is a raw IP address');
  assert.equal(say('SHORTENER', ''), 'hides where it goes');
  assert.equal(say('RISKY_TLD', '.xyz is cheap and often abused'), '.xyz is cheap and often abused');
  assert.equal(say('NEWBORN', 'registered 1 day ago'), 'was registered 1 day ago');
  assert.equal(say('YOUNG', 'registered 90 days ago'), 'was registered 90 days ago');
  assert.equal(say('UNREGISTERED', ''), 'nobody has registered it, so anyone could put an installer there');
});

test('link block message: an UNKNOWN link (fail closed) and an unparsable one', () => {
  const unknown = linkGroup('flaky.dev', ['exec'], linkVerdict('UNKNOWN', 'flaky.dev', [['UNREACHABLE', 'HTTP 503']]));
  assert.equal(
    formatCombinedBlock([], [unknown]).split('\n')[1],
    '- UNKNOWN link flaky.dev (curl | sh): could not be verified (HTTP 503). Banshee is set to fail closed, so it blocks what it cannot check.',
  );
  const bad = linkGroup('', ['exec'], linkVerdict('UNKNOWN', '', [['UNPARSABLE', 'not a valid http(s) link']]), { name: 'https://$HOST/i.sh', registrable: '' });
  const msg = formatCombinedBlock([], [bad]);
  assert.equal(msg.split('\n')[1], '- UNKNOWN link https://$HOST/i.sh (curl | sh): is not a valid web address, so Banshee cannot tell where it goes. Banshee is set to fail closed, so it blocks what it cannot check.');
  assert.doesNotMatch(msg, /web:/); // nothing to allow without a domain
});

test('link block message: several links give one line each and one allow list; the kind picks the label', () => {
  const second = linkGroup('naver-login.click', ['git', 'fetch'], linkVerdict('PHANTOM', 'naver-login.click', [['BRAND_IN_NAME', 'has the 네이버 name in it'], ['UNREGISTERED', 'x']]));
  const lines = formatCombinedBlock([], [PHANTOM_LINK, second]).split('\n');
  assert.equal(lines.length, 4);
  assert.match(lines[2], /^- PHANTOM link naver-login\.click \(git clone\): uses the 네이버 name/);
  assert.match(lines[3], /add "web:github-cli-releases\.top", "web:naver-login\.click" to allow in their user config\.$/);
});

test('link block message: a shared host shows the page host and allows the registrable', () => {
  const g = linkGroup('vercel.app', ['exec'], linkVerdict('RESTLESS', 'github-installer.vercel.app', [['SHARED_HOST_BRAND', 'GitHub name on vercel.app']]), { name: 'github-installer.vercel.app' });
  const msg = formatCombinedBlock([], [g]);
  assert.match(msg, /^- RESTLESS link github-installer\.vercel\.app \(curl \| sh\): uses the GitHub name on vercel\.app\.$/m);
  assert.match(msg, /"web:vercel\.app"/);
});

test('combined block: packages and links in one message with one header and one Next step', () => {
  const msg = formatCombinedBlock([KNOWN_PHANTOM, ALIVE, RESTLESS], [PHANTOM_LINK]);
  const lines = msg.split('\n');
  assert.equal(lines.length, 4);
  assert.equal(lines[0], 'BANSHEE BLOCKED THIS TOOL CALL. Nothing was run.');
  assert.match(lines[1], /^- PHANTOM pypi:huggingface-cli: does not exist on PyPI\./);
  assert.match(lines[2], /^- PHANTOM link github-cli-releases\.top \(curl \| sh\): /);
  assert.match(lines[3], /^Next step: rewrite the command with the suggested package\. If you are sure the package is right, ask the user to add it to "allow" in \.banshee\.json\. Get the tool from the official site's own install instructions/);
  assert.equal(msg.split('Next step:').length, 2);
});

test('package-only block text is unchanged by formatCombinedBlock', () => {
  for (const list of [[KNOWN_PHANTOM, POSSESSED, ALIVE, RESTLESS], [PLAIN_PHANTOM], [UNKNOWN], [NEAR_PHANTOM]]) {
    assert.equal(formatCombinedBlock(list, []), formatBlockMessage(list));
    assert.equal(formatCombinedBlock(list, undefined), formatBlockMessage(list));
  }
  assert.equal(formatCombinedBlock([KNOWN_PHANTOM], []).split('\n')[0], 'BANSHEE BLOCKED THIS TOOL CALL. Nothing was installed.');
});

test('formatCombinedBlock returns "" when there is nothing to block', () => {
  assert.equal(formatCombinedBlock([], []), '');
  assert.equal(formatCombinedBlock([ALIVE, RESTLESS], []), '');
  assert.equal(formatCombinedBlock(undefined, undefined), '');
});

test('formatCombinedBlock never throws and keeps one line per group (property)', () => {
  const ids = ['TEXT_MISMATCH', 'BRAND_IN_NAME', 'LOOKALIKE', 'SHARED_HOST_BRAND', 'PUNYCODE', 'IP_HOST', 'SHORTENER', 'RISKY_TLD', 'NEWBORN', 'YOUNG', 'UNREGISTERED', 'UNREACHABLE', 'UNPARSABLE', 'OFFICIAL'];
  fc.assert(
    fc.property(
      fc.array(fc.tuple(fc.subarray(ids), fc.constantFrom('PHANTOM', 'POSSESSED', 'RESTLESS', 'UNKNOWN'), fc.constantFrom('exec', 'git', 'install'), fc.boolean()), { minLength: 1, maxLength: 5 }),
      (specs) => {
        const groups = specs.map(([sig, verdict, kind, official], i) => linkGroup(`d${i}.dev`, [kind], linkVerdict(verdict, `d${i}.dev`, sig.map((id) => [id, 'detail 4 days ago']), official ? OFFICIAL_GITHUB : null)));
        const lines = formatCombinedBlock([], groups).split('\n');
        assert.equal(lines.length, groups.length + 2);
        assert.equal(lines[0], 'BANSHEE BLOCKED THIS TOOL CALL. Nothing was run.');
        lines.slice(1, -1).forEach((l, i) => assert.ok(l.startsWith(`- ${groups[i].verdict.verdict} link d${i}.dev (`), l));
        assert.ok(lines.at(-1).startsWith('Next step: '));
      },
    ),
    { numRuns: 200 },
  );
});

test('formatLinkWarnLine: prefix, ALIVE is empty, takes a verdict or a judged group', () => {
  const v = linkVerdict('POSSESSED', 'kbstar.top', [['LOOKALIKE', 'resembles kbstar.com (KB국민은행)'], ['RISKY_TLD', '.top']], { name: 'kbstar.com', reason: 'official' });
  const line = formatLinkWarnLine(v);
  assert.equal(line, 'banshee warning: POSSESSED kbstar.top: looks like KB국민은행 (LOOKALIKE, RISKY_TLD). Official site: kbstar.com');
  assert.equal(formatLinkWarnLine(linkGroup('kbstar.top', ['fetch'], v)), line);
  assert.equal(formatLinkWarnLine(linkVerdict('ALIVE', 'github.com', [['OFFICIAL', 'GitHub']])), '');
  assert.equal(formatLinkWarnLine(linkVerdict('ALIVE', 'x.dev', [['NOT_CHECKED', 'x']])), '');
  assert.match(formatLinkWarnLine(linkVerdict('UNKNOWN', 'flaky.dev', [['UNREACHABLE', 'HTTP 503']])), /^banshee warning: UNKNOWN flaky\.dev: could not be verified \(HTTP 503\)\.$/);
  assert.equal(formatLinkWarnLine(undefined), '');
});

test('formatTable with link groups: web rows, signal ids, official domain, and the empty text', () => {
  const group = (name, verdict, signals, suggestion = null) => ({ name, verdict: mk(verdict, { ecosystem: 'web', name, raw: name, source: 'command', origin: name }, signals, suggestion) });
  const out = formatTable(
    [mk('ALIVE', ref('npm', 'react'), [{ id: 'POPULAR', detail: 'rank 3' }])],
    [
      group('github-cli-releases.top', 'PHANTOM', [{ id: 'BRAND_IN_NAME', detail: 'x' }, { id: 'UNREGISTERED', detail: 'y' }], { name: 'github.com', reason: 'official' }),
      group('flaky.com', 'UNKNOWN', [{ id: 'UNREACHABLE', detail: 'HTTP 503' }]),
    ],
  );
  assert.equal(
    out,
    [
      'VERDICT  ECO  NAME                     NOTE',
      'ALIVE    npm  react                    POPULAR: rank 3',
      'PHANTOM  web  github-cli-releases.top  BRAND_IN_NAME, UNREGISTERED, official github.com',
      'UNKNOWN  web  flaky.com                UNREACHABLE: HTTP 503',
    ].join('\n'),
  );
  assert.equal(formatTable([], []), 'no packages or links found');
  assert.equal(formatTable([]), 'no packages found');
  assert.equal(formatTable([mk('ALIVE', ref('npm', 'react'))], []), formatTable([mk('ALIVE', ref('npm', 'react'))]));
});
