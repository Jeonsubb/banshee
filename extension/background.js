// Banshee extension service worker: wires chrome messaging to the pure handler.
import { handle } from './handler.js';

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
  handle(msg).then(sendResponse, (e) => sendResponse({ ok: false, error: String(e) }));
  return true; // async response
});

chrome.tabs.onRemoved.addListener((tabId) => counts.delete(tabId));
