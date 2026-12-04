// Banshee demo harness: run the extension's content script on a page WITHOUT installing the extension
// (for recordings and quick tests). Two modes:
//  - direct: set window.__BANSHEE_BASE = 'http://127.0.0.1:<port>/extension/' and the page imports handler.js
//    from there (works on pages without a strict CSP).
//  - relay: set window.__BANSHEE_RELAY = true. Messages are queued in window.__bansheeOutbox and an
//    outside driver (e.g. Playwright) answers them with window.__bansheeDeliver(id, response).
//    Use this on CSP-protected sites (Gmail, ChatGPT, Gemini): the driver runs handler.js in another tab.
// Then evaluate content.js in the page.
(function () {
  if (window.__bansheeShim) return;
  window.__bansheeShim = true;
  window.__BANSHEE_DEMO = true;
  const pending = new Map();
  let seq = 0;
  window.__bansheeOutbox = [];
  window.__bansheeDeliver = (id, res) => { const p = pending.get(id); if (p) { pending.delete(id); p(res); } };
  let handlerP = null;
  function viaImport(msg) {
    if (!handlerP) handlerP = import(window.__BANSHEE_BASE + 'handler.js');
    return handlerP.then((m) => m.handle(msg));
  }
  function viaRelay(msg) {
    return new Promise((resolve) => { const id = ++seq; pending.set(id, resolve); window.__bansheeOutbox.push({ id, msg }); });
  }
  const store = { packages: true, links: true, sound: true };
  const shim = {
    runtime: {
      id: 'banshee-demo',
      lastError: null,
      sendMessage(msg, cb) {
        if (msg && (msg.type === 'counts' || msg.type === 'getCounts')) { const r = { ok: true }; cb && cb(r); return Promise.resolve(r); }
        const p = (window.__BANSHEE_RELAY || !window.__BANSHEE_BASE ? viaRelay(msg) : viaImport(msg)).catch((e) => ({ ok: false, error: String(e) }));
        if (cb) { p.then(cb); return undefined; }
        return p;
      },
    },
    storage: {
      sync: { get(defs, cb) { cb({ ...defs, ...store }); }, set(o) { Object.assign(store, o); } },
      onChanged: { addListener() {} },
    },
  };
  // Content scripts see `chrome`; in a page we provide the same surface on a private name and alias it.
  window.__bansheeChrome = shim;
  if (!window.chrome || !window.chrome.runtime || !window.chrome.runtime.id) {
    try { window.chrome = Object.assign(window.chrome || {}, shim); } catch { /* read-only on some pages */ }
  }
})();
