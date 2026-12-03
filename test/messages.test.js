import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatBlockMessage, formatWarnMessage, formatTable } from '../core/messages.js';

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
