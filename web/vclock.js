// Virtual clock for frame-exact video capture. Inactive unless the URL has ?vclock=1.
// Loaded as a classic script before every other script so it can patch timers.
// window.__vclock.advance(ms) runs due timers, rAF callbacks, and seeks CSS/Web animations.
(function () {
  if (!/[?&]vclock=1\b/.test(location.search)) return;
  const realNow = performance.now.bind(performance);
  const realDateNow = Date.now;
  const t0 = realNow();
  const d0 = realDateNow();
  let now = 0;
  let seq = 1;
  const timers = new Map(); // id -> { at, fn, args, every }
  let rafs = new Map();

  performance.now = () => t0 + now;
  Date.now = () => d0 + now;
  window.setTimeout = (fn, ms = 0, ...args) => { const id = seq++; timers.set(id, { at: now + Math.max(0, +ms || 0), fn, args }); return id; };
  window.setInterval = (fn, ms = 0, ...args) => { const id = seq++; const every = Math.max(1, +ms || 1); timers.set(id, { at: now + every, fn, args, every }); return id; };
  window.clearTimeout = window.clearInterval = (id) => { timers.delete(id); };
  window.requestAnimationFrame = (fn) => { const id = seq++; rafs.set(id, fn); return id; };
  window.cancelAnimationFrame = (id) => { rafs.delete(id); };

  const managed = new WeakSet();
  function seekAnimations(dt) {
    for (const a of document.getAnimations()) {
      if (!managed.has(a)) { managed.add(a); a.pause(); }
      else if (a.playState !== 'finished') a.currentTime = (a.currentTime || 0) + dt;
    }
  }

  function runTimersUntil(target) {
    for (;;) {
      let nextId = null, next = null;
      for (const [id, t] of timers) if (t.at <= target && (!next || t.at < next.at)) { next = t; nextId = id; }
      if (!next) break;
      now = next.at;
      if (next.every) next.at += next.every; else timers.delete(nextId);
      try { typeof next.fn === 'function' ? next.fn(...next.args) : eval(next.fn); } catch (e) { console.error(e); }
    }
    now = target;
  }

  window.__vclock = {
    get now() { return now; },
    advance(ms) {
      const target = now + ms;
      runTimersUntil(target);
      const batch = rafs; rafs = new Map();
      for (const fn of batch.values()) { try { fn(t0 + now); } catch (e) { console.error(e); } }
      seekAnimations(ms);
      return now;
    },
  };
})();
