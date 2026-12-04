// Banshee extension service worker: wires chrome messaging to the pure handler.
import { handle, setBlocklist } from './handler.js';
import { createKnownBad, ALARM_NAME, SETTING } from './known-bad.js';

// Optional OpenPhish list (setting `knownBad`, default off). The service worker forgets everything when it stops, so every
// message awaits ensureBlocklist(), which reads the stored list once per worker run.
const knownBad = createKnownBad({ sync: chrome.storage.sync, local: chrome.storage.local, setBlocklist });

const counts = new Map(); // tabId -> { links, linksFlagged, packages, packagesFlagged }

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === 'counts') {
    const id = sender.tab && sender.tab.id;
    if (id != null) counts.set(id, msg.counts);
    const flagged = (msg.counts.linksFlagged || 0) + (msg.counts.packagesFlagged || 0);
    if (id != null) {
      chrome.action.setBadgeText({ tabId: id, text: flagged ? String(flagged) : '' }).catch(() => {});
      chrome.action.setBadgeBackgroundColor({ tabId: id, color: '#c8372b' }).catch(() => {});
    }
    sendResponse({ ok: true });
    return false;
  }
  if (msg && msg.type === 'getCounts') {
    sendResponse({ ok: true, counts: counts.get(msg.tabId) || null });
    return false;
  }
  knownBad.ensureBlocklist().then(() => handle(msg)).then(sendResponse, (e) => sendResponse({ ok: false, error: String(e) }));
  return true; // async response
});

if (chrome.alarms && chrome.alarms.onAlarm) {
  chrome.alarms.onAlarm.addListener((alarm) => { if (alarm && alarm.name === ALARM_NAME) knownBad.refresh().catch(() => {}); });
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'sync' && changes[SETTING]) knownBad.settingChanged().then(() => knownBad.syncAlarm(chrome.alarms)).catch(() => {});
});
// On every worker start: load the stored list; it refreshes itself when older than 12 h.
knownBad.ensureBlocklist().then(() => knownBad.syncAlarm(chrome.alarms)).catch(() => {});

chrome.tabs.onRemoved.addListener((tabId) => counts.delete(tabId));
