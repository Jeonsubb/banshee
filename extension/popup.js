// Banshee popup: per-tab counts and settings.
import { statusLine } from './known-bad-status.js';

const DEFAULTS = { packages: true, links: true, sound: true, knownBad: false };
const LIST_KEY = 'knownBadList';

function showStatus() {
  chrome.storage.sync.get({ knownBad: false }, (s) => {
    chrome.storage.local.get(LIST_KEY, (l) => {
      document.getElementById('kb-status').textContent = statusLine(!!s.knownBad, l && l[LIST_KEY], Date.now());
    });
  });
}

chrome.storage.sync.get(DEFAULTS, (s) => {
  for (const k of Object.keys(DEFAULTS)) {
    const el = document.getElementById('t-' + k);
    el.checked = !!s[k];
    el.addEventListener('change', () => chrome.storage.sync.set({ [k]: el.checked }));
  }
  showStatus();
});
// The list arrives a moment after the box is ticked.
chrome.storage.onChanged.addListener(() => showStatus());
chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
  const tab = tabs && tabs[0];
  if (!tab) return;
  chrome.runtime.sendMessage({ type: 'getCounts', tabId: tab.id }, (res) => {
    const c = res && res.counts;
    for (const k of ['links', 'linksFlagged', 'packages', 'packagesFlagged']) {
      document.getElementById(k).textContent = c ? String(c[k] || 0) : '0';
    }
  });
});
