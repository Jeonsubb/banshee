// Banshee popup: per-tab counts and settings.
const DEFAULTS = { packages: true, links: true, sound: true };
chrome.storage.sync.get(DEFAULTS, (s) => {
  for (const k of Object.keys(DEFAULTS)) {
    const el = document.getElementById('t-' + k);
    el.checked = !!s[k];
    el.addEventListener('change', () => chrome.storage.sync.set({ [k]: el.checked }));
  }
});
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
