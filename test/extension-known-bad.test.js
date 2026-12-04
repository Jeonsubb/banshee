import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const ext = join(root, 'extension');
const HOUR = 3_600_000;
const BAD = 'https://www.google.com/amp/evil-page';
const GOOD = 'https://www.google.com/maps';
const FEED = `# OpenPhish\n${BAD}\nhttps://pay-evil.example/login?x=1\n`;

/** A promise-based stand-in for a chrome.storage area. */
function area(initial = {}) {
  const data = { ...initial };
  return {
    data,
    async get(keys) {
      if (typeof keys === 'string') return keys in data ? { [keys]: data[keys] } : {};
      return Object.fromEntries(Object.entries(keys).map(([k, d]) => [k, k in data ? data[k] : d]));
    },
    async set(items) { Object.assign(data, items); },
    async remove(k) { delete data[k]; },
  };
}
const feedFetch = (text = FEED, calls = []) => async (url, opts) => { calls.push({ url, opts }); return { ok: true, status: 200, text: async () => text }; };

async function engine() {
  const core = await import('../extension/core/index.js');
  const handler = await import('../extension/handler.js');
  const kb = await import('../extension/known-bad.js');
  handler.setRegistry(core.createFixtureRegistry({}));
  handler.setBlocklist(null);
  return { core, handler, kb };
}

test('handler: two links to one top domain, one listed, each get their own verdict in either order', async () => {
  const { handler, core } = await engine();
  try {
    handler.setBlocklist(core.createBlocklist([BAD], { name: 'OpenPhish', fetchedAt: Date.now() - HOUR }));
    for (const anchors of [
      [{ href: BAD, text: 'Maps' }, { href: GOOD, text: 'Maps' }],
      [{ href: GOOD, text: 'Maps' }, { href: BAD, text: 'Maps' }],
    ]) {
      const res = await handler.handle({ type: 'judgeLinks', anchors });
      assert.equal(res.ok, true);
      assert.deepEqual(res.results.map((r) => r.verdict), anchors.map((a) => (a.href === BAD ? 'POSSESSED' : 'ALIVE')));
      const bad = res.results[anchors.findIndex((a) => a.href === BAD)];
      assert.deepEqual(bad.signals.map((s) => s.id), ['REPORTED']);
      assert.match(bad.warning, /was reported as phishing \(OpenPhish\)/);
      assert.deepEqual(res.results[anchors.findIndex((a) => a.href === GOOD)].signals.map((s) => s.id).includes('REPORTED'), false);
    }
    // A listed link that is the only one of its domain, and one link to a listed domain's other page, both keep their own raw URL.
    const only = await handler.handle({ type: 'judgeLinks', anchors: [{ href: BAD, text: 'x' }] });
    assert.equal(only.results[0].raw, BAD);
    handler.setBlocklist(null);
    const none = await handler.handle({ type: 'judgeLinks', anchors: [{ href: BAD, text: 'x' }] });
    assert.equal(none.results[0].verdict, 'ALIVE');
  } finally {
    handler.setBlocklist(null);
  }
});

test('known-bad: refresh downloads the feed from OpenPhish, stores it, and builds the list', async () => {
  const { kb } = await engine();
  const calls = [];
  const sync = area({ knownBad: true });
  const local = area();
  let current = null;
  const t = Date.UTC(2026, 11, 4, 12);
  const k = kb.createKnownBad({ sync, local, setBlocklist: (l) => { current = l; }, fetch: feedFetch(FEED, calls), now: () => t });
  assert.equal(await k.refresh(), true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://raw.githubusercontent.com/openphish/public_feed/refs/heads/main/feed.txt');
  assert.equal(current.size, 2);
  assert.equal(current.name, 'OpenPhish');
  assert.equal(current.hasUrl(BAD), true);
  assert.equal(local.data.knownBadList.fetchedAt, t);
  assert.equal(local.data.knownBadList.size, 2);
  assert.equal(kb.statusLine(true, local.data.knownBadList, t), 'list: 2 URLs, updated 2026-12-04 12:00 UTC');
});

test('known-bad: a restarted worker still has the list (new instance, same storage)', async () => {
  const { kb, handler } = await engine();
  const sync = area({ knownBad: true });
  const local = area();
  const calls = [];
  const first = kb.createKnownBad({ sync, local, setBlocklist: () => {}, fetch: feedFetch(FEED, calls) });
  assert.equal(await first.refresh(), true);
  // The worker stops: all memory is gone. A message arrives and the handler starts from nothing.
  handler.setBlocklist(null);
  const second = kb.createKnownBad({ sync, local, setBlocklist: handler.setBlocklist, fetch: feedFetch(FEED, calls) });
  try {
    await second.ensureBlocklist();
    const res = await handler.handle({ type: 'judgeLinks', anchors: [{ href: BAD, text: 'Maps' }, { href: GOOD, text: 'Maps' }] });
    assert.deepEqual(res.results.map((r) => r.verdict), ['POSSESSED', 'ALIVE']);
    assert.equal(calls.length, 1, 'a fresh stored list is not downloaded again');
    assert.equal(second.ensureBlocklist(), second.ensureBlocklist(), 'memoized');
  } finally {
    handler.setBlocklist(null);
  }
});

test('known-bad: a stored list older than 72 h is absent; one older than 12 h is refreshed', async () => {
  const { kb } = await engine();
  const t = Date.UTC(2026, 11, 10);
  const stale = { text: BAD, fetchedAt: t - 73 * HOUR, size: 1 };
  {
    const calls = [];
    let current = 'unset';
    const k = kb.createKnownBad({ sync: area({ knownBad: true }), local: area({ knownBadList: stale }), setBlocklist: (l) => { current = l; }, fetch: feedFetch(FEED, calls), now: () => t });
    assert.equal(await k.ensureBlocklist(), null);
    assert.equal(current, null, 'a list older than 72 h is not used');
    await k.refresh();
    assert.equal(current.size, 2, 'the refresh replaced it');
  }
  {
    // 13 h old: still used, and a refresh is started.
    const calls = [];
    const old = { text: BAD, fetchedAt: t - 13 * HOUR, size: 1 };
    let current = null;
    const k = kb.createKnownBad({ sync: area({ knownBad: true }), local: area({ knownBadList: old }), setBlocklist: (l) => { current = l; }, fetch: feedFetch(FEED, calls), now: () => t });
    const first = await k.ensureBlocklist();
    assert.equal(first.size, 1);
    assert.equal(first.hasUrl(BAD), true);
    await k.refresh();
    assert.equal(calls.length, 1, 'the refresh started by the load and this call share one download');
    assert.equal(current.size, 2);
  }
  assert.equal(kb.statusLine(true, stale, t), 'list expired');
  assert.equal(kb.statusLine(true, null, t), 'list: not downloaded yet');
  assert.equal(kb.statusLine(false, stale, t), '');
});

test('known-bad: on a failed download the old list stays', async () => {
  const { kb } = await engine();
  const t = Date.UTC(2026, 11, 4, 12);
  const old = { text: BAD, fetchedAt: t - 13 * HOUR, size: 1 };
  const failures = [
    async () => { throw new Error('offline'); },
    async () => ({ ok: false, status: 503, text: async () => 'down' }),
    async () => ({ ok: true, status: 200, text: async () => '# nothing here\nnot a url\n' }),
    async () => ({ ok: true, status: 200, text: async () => { throw new Error('reset'); } }),
  ];
  for (const f of failures) {
    const local = area({ knownBadList: old });
    let current = null;
    const k = kb.createKnownBad({ sync: area({ knownBad: true }), local, setBlocklist: (l) => { current = l; }, fetch: f, now: () => t });
    assert.equal(await k.ensureBlocklist() !== null, true);
    assert.equal(await k.refresh(), false);
    assert.equal(local.data.knownBadList, old);
    assert.equal(current.size, 1);
  }
});

test('known-bad: with the setting off nothing is downloaded or loaded, and turning it off clears the list', async () => {
  const { kb } = await engine();
  const calls = [];
  const sync = area();
  const local = area({ knownBadList: { text: BAD, fetchedAt: Date.now(), size: 1 } });
  let current = 'unset';
  const k = kb.createKnownBad({ sync, local, setBlocklist: (l) => { current = l; }, fetch: feedFetch(FEED, calls) });
  assert.equal(await k.ensureBlocklist(), null);
  assert.equal(current, null);
  assert.equal(await k.refresh(), false);
  assert.equal(calls.length, 0);
  // Turn it on: the list is downloaded.
  sync.data.knownBad = true;
  delete local.data.knownBadList;
  await k.settingChanged();
  assert.equal(calls.length, 1);
  assert.equal(current.size, 2);
  // Turn it off: the list is dropped from memory and from storage.
  sync.data.knownBad = false;
  await k.settingChanged();
  assert.equal(current, null);
  assert.equal('knownBadList' in local.data, false);
});

test('known-bad: the alarm runs every 12 h while the setting is on, and is cleared when off', async () => {
  const { kb } = await engine();
  const log = [];
  const alarms = { create: (n, o) => log.push(['create', n, o]), clear: (n) => log.push(['clear', n]) };
  const sync = area({ knownBad: true });
  const k = kb.createKnownBad({ sync, local: area(), setBlocklist: () => {}, fetch: feedFetch() });
  await k.syncAlarm(alarms);
  sync.data.knownBad = false;
  await k.syncAlarm(alarms);
  await k.syncAlarm(undefined);
  assert.deepEqual(log, [['create', 'banshee-known-bad', { periodInMinutes: 720 }], ['clear', 'banshee-known-bad']]);
});

test('extension wiring: alarms permission, popup checkbox and status, service worker awaits the list, overlay reason', () => {
  const m = JSON.parse(readFileSync(join(ext, 'manifest.json'), 'utf8'));
  assert.ok(m.permissions.includes('alarms'));
  const html = readFileSync(join(ext, 'popup.html'), 'utf8');
  assert.match(html, /id="t-knownBad"/);
  assert.match(html, /Also use OpenPhish's list of reported phishing \(personal, non-commercial use\)/);
  assert.match(html, /id="kb-status"/);
  const popup = readFileSync(join(ext, 'popup.js'), 'utf8');
  assert.match(popup, /knownBad: false/);
  const bg = readFileSync(join(ext, 'background.js'), 'utf8');
  assert.match(bg, /ensureBlocklist\(\)\.then\(\(\) => handle\(msg\)\)/);
  const content = readFileSync(join(ext, 'content.js'), 'utf8');
  assert.match(content, /case 'REPORTED'/);
  assert.match(content, /This page was reported as phishing/);
  assert.ok(!/^\s*(import|export)\s/m.test(content), 'content.js stays a classic script');
});
