// Banshee content script (classic script, no imports).
// 1) Marks links that impersonate brands, point to unregistered or newborn domains, or hide their target.
// 2) Marks AI-invented and slopsquatted packages inside code blocks (AI answers, READMEs).
// 3) Interrupts the click or the copy with a full-screen warning and the safe alternative.
// Everything is defensive: no errors may leak into the page.
(function () {
  'use strict';
  if (window.__bansheeLoaded) return;
  window.__bansheeLoaded = true;

  const DEFAULTS = { packages: true, links: true, sound: true };
  let settings = { ...DEFAULTS };
  const reduced = (() => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; } })();
  const BAD = new Set(['PHANTOM', 'POSSESSED']);
  const counts = { links: 0, linksFlagged: 0, packages: 0, packagesFlagged: 0 };

  // ---------- messaging ----------
  function send(msg) {
    return new Promise((resolve) => {
      try {
        const r = chrome.runtime.sendMessage(msg, (res) => {
          if (chrome.runtime.lastError) resolve(null); else resolve(res || null);
        });
        if (r && typeof r.then === 'function') r.then(resolve, () => resolve(null));
      } catch { resolve(null); }
    });
  }
  let countsTimer = 0;
  function reportCounts() {
    clearTimeout(countsTimer);
    countsTimer = setTimeout(() => { send({ type: 'counts', counts: { ...counts } }); }, 400);
  }

  // ---------- styles (demo mode only; the extension ships content.css) ----------
  const PAGE_CSS = `
  a.banshee-link-bad{ text-decoration: underline wavy #e5483a !important; text-decoration-thickness: 1.5px !important; text-underline-offset: 3px !important; }
  a.banshee-link-bad::after{ content:''; display:inline-block; width:15px; height:15px; margin-left:3px; vertical-align:-2px;
    background:no-repeat center/contain url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 26'><path d='M12 1C6.5 1 3 5.2 3 10.5V25l3-2.4 3 2.4 3-2.4 3 2.4 3-2.4 3 2.4V10.5C21 5.2 17.5 1 12 1z' fill='%23f3ecd8' stroke='%23c8372b' stroke-width='1.6'/><circle cx='9' cy='10' r='1.7' fill='%231a1a1a'/><circle cx='15' cy='10' r='1.7' fill='%231a1a1a'/><ellipse cx='12' cy='15.5' rx='1.8' ry='2.4' fill='%231a1a1a'/></svg>"); }
  a.banshee-link-warn{ text-decoration: underline dotted #d8a54a !important; text-decoration-thickness: 2px !important; text-underline-offset: 3px !important; }
  .banshee-code-banner{ all: initial; display:flex !important; align-items:flex-start; gap:10px; margin:8px 0 6px !important; padding:9px 12px !important;
    border:1px solid rgba(229,72,58,.55) !important; border-left:4px solid #e5483a !important; border-radius:8px !important; background:#1a0f0e !important; color:#f3ecd8 !important;
    font:500 13px/1.45 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace !important; box-shadow:0 6px 18px rgba(0,0,0,.25) !important; }
  .banshee-code-banner b{ color:#ff7a6c; font-weight:700; } .banshee-code-banner i{ color:#9fd3a8; font-style:normal; }
  .banshee-code-banner .banshee-ghost{ width:20px; height:22px; flex:0 0 auto; margin-top:1px; }
  `;
  function demoStyles() {
    if (!window.__BANSHEE_DEMO) return;
    try { const sheet = new CSSStyleSheet(); sheet.replaceSync(PAGE_CSS); document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]; } catch { /* ignore */ }
  }

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // DOM builders (no innerHTML: some sites enforce Trusted Types)
  function h(tag, props, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') e.className = v; else if (k === 'text') e.textContent = v; else e.setAttribute(k, v === true ? '' : String(v));
    }
    for (const kid of kids.flat(Infinity)) { if (kid == null || kid === false) continue; e.append(typeof kid === 'string' ? document.createTextNode(kid) : kid); }
    return e;
  }
  function ghost(cls) {
    const ns = 'http://www.w3.org/2000/svg';
    const s = document.createElementNS(ns, 'svg');
    s.setAttribute('viewBox', '0 0 24 26'); s.setAttribute('class', cls); s.setAttribute('aria-hidden', 'true');
    const add = (t, a) => { const n = document.createElementNS(ns, t); for (const k in a) n.setAttribute(k, a[k]); s.appendChild(n); };
    add('path', { d: 'M12 1C6.5 1 3 5.2 3 10.5V25l3-2.4 3 2.4 3-2.4 3 2.4 3-2.4 3 2.4V10.5C21 5.2 17.5 1 12 1z', fill: '#f3ecd8' });
    add('circle', { cx: 9, cy: 10, r: 1.7, fill: '#1a1a1a' }); add('circle', { cx: 15, cy: 10, r: 1.7, fill: '#1a1a1a' });
    add('ellipse', { cx: 12, cy: 15.5, rx: 1.8, ry: 2.4, fill: '#1a1a1a' });
    return s;
  }

  // ---------- plain-language reasons ----------
  function daysSince(iso) {
    const t = Date.parse(iso || '');
    if (!Number.isFinite(t)) return null;
    return Math.max(0, Math.floor((Date.now() - t) / 86400000));
  }
  const cap = (t) => { const x = String(t || '').trim().replace(/[.;]+$/, ''); return x ? x[0].toUpperCase() + x.slice(1) + '.' : ''; };
  function reasons(v) {
    const out = [];
    for (const s of v.signals || []) {
      const d = s.detail || '';
      switch (s.id) {
        case 'UNREGISTERED': out.push('Nobody owns this domain. Anyone can register it and put anything there.'); break;
        case 'MISSING': out.push(v.eco === 'web' ? 'This domain is not registered.' : `It does not exist on ${v.eco === 'pypi' ? 'PyPI' : 'npm'}. An AI probably invented the name.`); break;
        case 'NEWBORN': case 'YOUNG': {
          const n = daysSince(v.created);
          out.push(n != null ? `Registered ${n === 0 ? 'today' : n === 1 ? 'yesterday' : n + ' days ago'}.` : (cap(d) || 'Registered very recently.'));
          break;
        }
        case 'BRAND_IN_NAME': { const m = /has the (.+) name in it/.exec(d); out.push(m ? `Uses the ${m[1]} name, but the domain is not theirs.` : 'Uses a brand name on a domain the brand does not own.'); break; }
        case 'TEXT_MISMATCH': out.push(cap(d) || 'The link text shows a different address than where the link goes.'); break;
        case 'LOOKALIKE': out.push(cap(d) || 'Looks like a well-known name.'); break;
        case 'RISKY_TLD': out.push(cap(d) || 'Uses a domain ending heavily used for abuse.'); break;
        case 'PUNYCODE': out.push(cap(d) || 'Uses look-alike characters (punycode).'); break;
        case 'IP_HOST': out.push(cap(d) || 'Points to a raw IP address instead of a name.'); break;
        case 'SHORTENER': out.push('Shortened link: the real destination is hidden.'); break;
        case 'SHARED_HOST_BRAND': out.push(cap(d) || 'A brand name on a free hosting site.'); break;
        case 'REPORTED': { const m = /^listed as phishing by (.+) \(fetched/.exec(d); out.push(`This page was reported as phishing (${m ? m[1] : 'OpenPhish'}).`); break; }
        case 'KNOWN_SLOPSQUAT': out.push(cap(d) || 'A known AI-invented package name.'); break;
        case 'OBSCURE': out.push('Almost nobody uses it.'); break;
        case 'PLACEHOLDER': out.push('A placeholder or security-holding package.'); break;
        case 'POPULAR': case 'OFFICIAL': case 'TOP_DOMAIN': case 'UNREACHABLE': break;
        default: if (d) out.push(cap(d));
      }
    }
    return [...new Set(out.filter(Boolean))].slice(0, 5);
  }

  // ---------- the wail (WebAudio, synthesized; same recipe as the site) ----------
  let actx = null;
  function wail() {
    if (!settings.sound) return;
    try {
      const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return;
      actx = actx || new AC();
      const c = actx; if (c.state === 'suspended') c.resume();
      const t0 = c.currentTime + 0.02, dur = 2.4;
      const comp = c.createDynamicsCompressor(); comp.threshold.value = -18; comp.ratio.value = 6;
      const master = c.createGain(); master.gain.value = 0.45; comp.connect(master).connect(c.destination);
      const rv = c.createConvolver(); const len = Math.floor(c.sampleRate * 2.4); const ib = c.createBuffer(2, len, c.sampleRate);
      for (let ch = 0; ch < 2; ch++) { const d = ib.getChannelData(ch); for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.8); }
      rv.buffer = ib; const wet = c.createGain(); wet.gain.value = 0.4; rv.connect(wet).connect(comp);
      const out = c.createGain(); out.gain.setValueAtTime(0.0001, t0); out.gain.exponentialRampToValueAtTime(0.5, t0 + 0.35);
      out.gain.setValueAtTime(0.5, t0 + 1.5); out.gain.exponentialRampToValueAtTime(0.0001, t0 + dur); out.connect(comp); out.connect(rv);
      const lfo = c.createOscillator(); lfo.frequency.setValueAtTime(5, t0); lfo.frequency.linearRampToValueAtTime(7, t0 + dur);
      const ld = c.createGain(); ld.gain.setValueAtTime(4, t0); ld.gain.linearRampToValueAtTime(34, t0 + dur * 0.8); lfo.connect(ld);
      const f1 = c.createBiquadFilter(); f1.type = 'bandpass'; f1.Q.value = 7; f1.frequency.setValueAtTime(330, t0); f1.frequency.exponentialRampToValueAtTime(780, t0 + 1.1);
      const f2 = c.createBiquadFilter(); f2.type = 'bandpass'; f2.Q.value = 9; f2.frequency.setValueAtTime(870, t0); f2.frequency.exponentialRampToValueAtTime(2300, t0 + 1.0);
      const vm = c.createGain(); vm.gain.value = 0.9; f1.connect(vm); f2.connect(vm); vm.connect(out);
      for (const [type, det, g] of [['sawtooth', -9, 0.32], ['triangle', 11, 0.55]]) {
        const o = c.createOscillator(); o.type = type; o.detune.value = det;
        o.frequency.setValueAtTime(320, t0); o.frequency.exponentialRampToValueAtTime(880, t0 + 0.9); o.frequency.exponentialRampToValueAtTime(545, t0 + dur);
        ld.connect(o.frequency); const gg = c.createGain(); gg.gain.value = g; o.connect(gg); gg.connect(f1); gg.connect(f2); o.start(t0); o.stop(t0 + dur + 0.05);
      }
      lfo.start(t0); lfo.stop(t0 + dur + 0.05);
    } catch { /* audio is optional */ }
  }

  // ---------- full-screen overlay (Shadow DOM) ----------
  const OVERLAY_CSS = `
  :host{ all: initial; }
  .ov{ position:fixed; inset:0; z-index:2147483647; display:grid; place-items:center; background:radial-gradient(ellipse at 50% 40%, rgba(120,18,12,.94), rgba(14,4,3,.97) 70%);
       color:#f3ecd8; font:400 16px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; animation: in .25s ease-out; }
  @keyframes in{ from{ opacity:0 } to{ opacity:1 } }
  .box{ width:min(760px, 92vw); text-align:center; padding:28px 24px; }
  .ghost{ width:84px; height:92px; margin:0 auto 6px; filter: drop-shadow(0 0 24px rgba(255,190,170,.55)); animation: rise 1.6s ease-out both; }
  @keyframes rise{ from{ transform: translateY(26px) scale(.9); opacity:0 } to{ transform:none; opacity:1 } }
  .kick{ font:600 12px ui-monospace, Menlo, monospace; letter-spacing:.32em; color:#ff9b8e; text-transform:uppercase; }
  h1{ margin:8px 0 6px; text-transform: uppercase; font:400 clamp(38px, 6.4vw, 70px)/1.02 "IM Fell English SC", "Iowan Old Style", "Palatino Linotype", Georgia, serif; letter-spacing:.04em; color:#fff6ea;
      text-shadow: 0 0 28px rgba(229,72,58,.85), 3px 0 rgba(229,72,58,.55), -3px 0 rgba(120,200,255,.25); animation: glitch 1.1s steps(2) 2; }
  @keyframes glitch{ 0%{ transform: translate(0) } 25%{ transform: translate(-3px,1px) } 50%{ transform: translate(3px,-1px) } 75%{ transform: translate(-1px,2px) } 100%{ transform: translate(0) } }
  .what{ margin:14px 0 4px; font-size:15px; color:#f0d9cf; }
  .target{ display:inline-block; margin:6px 0 10px; padding:6px 12px; border-radius:6px; background:rgba(0,0,0,.45); border:1px solid rgba(255,255,255,.16); font-size:20px; color:#fff; word-break:break-all; }
  .stamp{ display:inline-block; padding:2px 10px; border:2px solid #ff6656; color:#ff6656; border-radius:4px; font-weight:700; letter-spacing:.18em; font-size:12px; transform:rotate(-3deg); margin-right:8px; vertical-align:2px; }
  ul{ list-style:none; padding:0; margin:10px auto 16px; max-width:640px; text-align:left; }
  li{ margin:6px 0; padding-left:22px; position:relative; color:#f3e6dd; font-size:14.5px; }
  li::before{ content:'✕'; position:absolute; left:0; color:#ff6656; font-weight:700; }
  .safe{ margin:4px 0 18px; color:#b9e6c2; font-size:15px; } .safe b{ color:#d7ffe0; }
  .rows{ text-align:left; max-width:640px; margin:12px auto 16px; }
  .row{ display:flex; gap:10px; align-items:center; margin:6px 0; font-size:15px; } .row .arrow{ color:#9fd3a8 } .row .real{ color:#d7ffe0; font-weight:600 }
  .btns{ display:flex; gap:12px; justify-content:center; flex-wrap:wrap; }
  button{ font:700 13px ui-monospace, Menlo, monospace; letter-spacing:.12em; text-transform:uppercase; padding:12px 18px; border-radius:6px; cursor:pointer; border:1px solid rgba(255,255,255,.25); background:transparent; color:#f3ecd8; }
  button.primary{ background:#e5483a; border-color:#e5483a; color:#fff; box-shadow:0 0 24px rgba(229,72,58,.45); }
  .anyway{ margin-top:14px; font-size:12px; color:#c9a79f; text-decoration:underline; cursor:pointer; background:none; border:0; letter-spacing:.06em; text-transform:none; padding:4px; }
  .brand{ margin-top:16px; font-size:11px; letter-spacing:.24em; color:#b98f86; text-transform:uppercase; }
  @media (prefers-reduced-motion: reduce){ .ov, .ghost, h1{ animation:none !important } }`;

  function overlay(content, onMount) {
    try {
      closeOverlay();
      const host = document.createElement('banshee-overlay');
      host.style.cssText = 'all:initial; position:fixed; inset:0; z-index:2147483647;';
      const root = host.attachShadow({ mode: 'open' });
      try { const sheet = new CSSStyleSheet(); sheet.replaceSync(OVERLAY_CSS); root.adoptedStyleSheets = [sheet]; }
      catch { const st = document.createElement('style'); st.textContent = OVERLAY_CSS; root.appendChild(st); }
      const wrap = h('div', { class: 'ov', role: 'alertdialog', 'aria-modal': 'true' },
        h('div', { class: 'box' }, ghost('ghost'), content, h('div', { class: 'brand', text: 'Banshee · registry-checked, not AI-guessed' })));
      root.appendChild(wrap);
      document.documentElement.appendChild(host);
      const onKey = (e) => { if (e.key === 'Escape') closeOverlay(); };
      document.addEventListener('keydown', onKey, true);
      host.__bansheeCleanup = () => document.removeEventListener('keydown', onKey, true);
      onMount && onMount(root);
      const primary = root.querySelector('button.primary'); primary && primary.focus();
    } catch (e) { try { console.debug('banshee overlay', e); } catch {} }
  }
  function closeOverlay() {
    for (const el of document.querySelectorAll('banshee-overlay')) { try { el.__bansheeCleanup && el.__bansheeCleanup(); } catch {} el.remove(); }
  }

  function linkOverlay(a, v) {
    const official = v.suggestion && v.suggestion.name;
    const host = (() => { try { return new URL(a.href).hostname; } catch { return v.name; } })();
    const why = reasons(v);
    const content = [
      h('div', { class: 'kick', text: 'Banshee · this link was stopped' }),
      h('h1', { text: 'The Banshee Wails' }),
      h('div', { class: 'what' }, h('span', { class: 'stamp', text: v.verdict }), 'You were about to open'),
      h('div', { class: 'target', text: host }),
      h('ul', null, why.map((w) => h('li', { text: w }))),
      official ? h('div', { class: 'safe' }, 'The real site is ', h('b', { text: official })) : null,
      h('div', { class: 'btns' },
        official ? h('button', { class: 'primary', 'data-act': 'official', text: `Take me to ${official}` }) : null,
        h('button', { class: official ? '' : 'primary', 'data-act': 'back', text: 'Go back' })),
      h('button', { class: 'anyway', 'data-act': 'anyway', text: 'Open anyway' }),
    ];
    overlay(content, (root) => {
      root.addEventListener('click', (e) => {
        const act = e.target && e.target.getAttribute && e.target.getAttribute('data-act');
        if (act === 'official') { closeOverlay(); window.open('https://' + official, '_blank', 'noopener'); }
        else if (act === 'back') closeOverlay();
        else if (act === 'anyway') { closeOverlay(); window.open(a.href, '_blank', 'noopener'); }
      });
    });
    wail();
  }

  function fixText(text, verdicts) {
    let out = text;
    for (const v of verdicts) {
      if (!BAD.has(v.verdict) || !v.suggestion) continue;
      const raw = v.raw || v.name;
      const re = new RegExp(`(^|[\\s"'=])${raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=$|[\\s"'@=<>~!;,])`, 'g');
      out = out.replace(re, `$1${v.suggestion.name}`);
    }
    return out;
  }

  function copyOverlay(text, verdicts) {
    const bad = verdicts.filter((v) => BAD.has(v.verdict));
    const fixed = fixText(text, bad);
    const canFix = fixed !== text;
    const content = [
      h('div', { class: 'kick', text: 'Banshee · clipboard check' }),
      h('h1', { text: 'The Banshee Wails' }),
      h('div', { class: 'what', text: `You just copied ${bad.length === 1 ? 'a package that should not be installed' : bad.length + ' packages that should not be installed'}` }),
      h('div', { class: 'rows' }, bad.map((v) => h('div', { class: 'row' },
        h('span', { class: 'stamp', text: v.verdict }), h('span', { text: `${v.eco}:${v.name}` }),
        v.suggestion ? [h('span', { class: 'arrow', text: '→' }), h('span', { class: 'real', text: v.suggestion.name })] : null))),
      h('ul', null, [...new Set(bad.flatMap(reasons))].slice(0, 4).map((w) => h('li', { text: w }))),
      h('div', { class: 'btns' },
        canFix ? h('button', { class: 'primary', 'data-act': 'fix', text: 'Copy the fixed command' }) : null,
        h('button', { class: canFix ? '' : 'primary', 'data-act': 'close', text: 'Close' })),
    ];
    overlay(content, (root) => {
      root.addEventListener('click', async (e) => {
        const act = e.target && e.target.getAttribute && e.target.getAttribute('data-act');
        if (act === 'fix') {
          try { await navigator.clipboard.writeText(fixed); e.target.textContent = 'Copied ✓'; } catch { e.target.textContent = 'Copy failed'; }
          setTimeout(closeOverlay, 900);
        } else if (act === 'close') closeOverlay();
      });
    });
    wail();
  }

  // ---------- links ----------
  const linkState = new WeakMap(); // anchor -> verdict
  const seenAnchors = new WeakSet();
  async function scanLinks() {
    if (!settings.links) return;
    const anchors = [];
    for (const a of document.querySelectorAll('a[href]')) {
      if (seenAnchors.has(a)) continue;
      let href = '';
      try { href = a.href; } catch { continue; }
      if (!/^https?:/i.test(href)) continue;
      try { if (new URL(href).hostname === location.hostname) continue; } catch { continue; }
      seenAnchors.add(a);
      anchors.push(a);
      if (anchors.length >= 120) break;
    }
    if (!anchors.length) return;
    // dedupe by href + text, cap 80 unique
    const key = (a) => a.href + '\u0000' + (a.textContent || '').trim().slice(0, 200);
    const uniq = new Map();
    for (const a of anchors) { const k = key(a); if (!uniq.has(k)) uniq.set(k, []); uniq.get(k).push(a); }
    const items = [...uniq.entries()].slice(0, 80);
    const res = await send({ type: 'judgeLinks', anchors: items.map(([k, as]) => ({ href: as[0].href, text: (as[0].textContent || '').trim().slice(0, 200) })) });
    if (!res || !res.ok || !Array.isArray(res.results)) return;
    res.results.forEach((v, i) => {
      if (!v) return;
      counts.links += items[i][1].length;
      for (const a of items[i][1]) {
        linkState.set(a, v);
        if (BAD.has(v.verdict)) {
          counts.linksFlagged++;
          a.classList.add('banshee-link-bad');
          a.title = `Banshee: ${v.verdict} ${v.name}. ${reasons(v).join(' ')}${v.suggestion ? ' Real site: ' + v.suggestion.name : ''}`;
        } else if (v.verdict === 'RESTLESS') {
          a.classList.add('banshee-link-warn');
          a.title = `Banshee: be careful. ${reasons(v).join(' ')}`;
        }
      }
    });
    reportCounts();
  }
  document.addEventListener('click', (e) => {
    try {
      const a = e.target && e.target.closest && e.target.closest('a[href]');
      if (!a) return;
      const v = linkState.get(a);
      if (!v || !BAD.has(v.verdict)) return;
      e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
      linkOverlay(a, v);
    } catch { /* ignore */ }
  }, true);
  document.addEventListener('auxclick', (e) => {
    try { const a = e.target.closest && e.target.closest('a[href]'); const v = a && linkState.get(a); if (v && BAD.has(v.verdict)) { e.preventDefault(); e.stopPropagation(); linkOverlay(a, v); } } catch {}
  }, true);

  // ---------- code blocks ----------
  const INSTALL_RE = /\b(npm|npx|pnpm|yarn|bunx?|pip3?|python3?\s+-m\s+pip|uvx?|poetry|pipx)\b/;
  const blockState = new WeakMap(); // pre -> { text, verdicts, banner, timer }
  function codeBlocks() {
    const out = [];
    for (const pre of document.querySelectorAll('pre')) out.push(pre);
    for (const code of document.querySelectorAll('code')) { if (!code.closest('pre')) out.push(code); }
    return out.slice(0, 200);
  }
  function scheduleBlock(el) {
    const text = (el.innerText || el.textContent || '').slice(0, 20000);
    if (!INSTALL_RE.test(text)) return;
    const st = blockState.get(el) || {};
    if (st.text === text && st.done) { ensureBanner(el, st); return; }
    st.text = text; st.done = false;
    clearTimeout(st.timer);
    st.timer = setTimeout(() => judgeBlock(el, st), 800); // wait until a streaming answer stops changing
    blockState.set(el, st);
  }
  async function judgeBlock(el, st) {
    if (!settings.packages) return;
    const text = st.text;
    const res = await send({ type: 'judgePackages', text: el.tagName === 'CODE' ? text : text });
    if (!res || !res.ok) return;
    if (st.text !== text) return; // changed while judging
    st.verdicts = res.verdicts || [];
    st.done = true;
    counts.packages += st.verdicts.length;
    const bad = st.verdicts.filter((v) => BAD.has(v.verdict));
    counts.packagesFlagged += bad.length;
    reportCounts();
    ensureBanner(el, st);
  }
  function ensureBanner(el, st) {
    const bad = (st.verdicts || []).filter((v) => BAD.has(v.verdict));
    if (!bad.length) { if (st.banner) { st.banner.remove(); st.banner = null; } return; }
    if (st.banner && st.banner.isConnected) return;
    if (el.tagName === 'CODE') {
      // inline code: mark it instead of inserting a block
      el.style.outline = '2px solid rgba(229,72,58,.8)'; el.style.outlineOffset = '1px'; el.style.borderRadius = '3px';
      el.title = 'Banshee: ' + bad.map((v) => `${v.name} ${v.verdict}${v.suggestion ? ' → ' + v.suggestion.name : ''}`).join(', ');
      return;
    }
    const items = [];
    bad.forEach((v, i) => {
      if (i) items.push('; ');
      items.push(h('b', { text: v.name }), ` ${v.verdict === 'PHANTOM' ? 'does not exist' : 'is a known or likely slopsquat'}`);
      if (v.suggestion) items.push(' → use ', h('i', { text: v.suggestion.name }));
    });
    const b = h('div', { class: 'banshee-code-banner', 'data-banshee': '1' }, ghost('banshee-ghost'),
      h('span', null, `Banshee: ${bad.length === 1 ? '1 package here should not be installed' : bad.length + ' packages here should not be installed'}. `, items));
    try { el.parentNode.insertBefore(b, el); st.banner = b; } catch { /* ignore */ }
  }
  function verdictsForText(text) {
    if (!text || !INSTALL_RE.test(text)) return null;
    for (const el of codeBlocks()) {
      const st = blockState.get(el);
      if (!st || !st.done) continue;
      const bad = (st.verdicts || []).filter((v) => BAD.has(v.verdict));
      if (!bad.length) continue;
      if (st.text.includes(text.trim()) || text.includes(st.text.trim()) || bad.some((v) => text.includes(v.raw || v.name))) {
        return { text: text.includes(st.text.trim()) ? text : (st.text.includes(text.trim()) ? text : st.text), verdicts: bad };
      }
    }
    return null;
  }
  document.addEventListener('copy', () => {
    try {
      if (!settings.packages) return;
      const sel = String(window.getSelection && window.getSelection());
      const hit = verdictsForText(sel);
      if (hit) setTimeout(() => copyOverlay(sel, hit.verdicts), 30);
    } catch { /* ignore */ }
  }, true);
  document.addEventListener('click', (e) => {
    try {
      if (!settings.packages) return;
      const btn = e.target && e.target.closest && e.target.closest('button, [role="button"]');
      if (!btn) return;
      const label = `${btn.getAttribute('aria-label') || ''} ${btn.getAttribute('title') || ''} ${btn.textContent || ''}`;
      if (!/copy|복사|コピー/i.test(label)) return;
      // nearest code block: inside the same container, or the closest preceding pre
      let container = btn; let pre = null;
      for (let i = 0; i < 6 && container && !pre; i++) { container = container.parentElement; pre = container && container.querySelector && container.querySelector('pre'); }
      if (!pre) return;
      const st = blockState.get(pre);
      const bad = st && st.done ? (st.verdicts || []).filter((v) => BAD.has(v.verdict)) : [];
      if (bad.length) setTimeout(() => copyOverlay(st.text, bad), 60);
    } catch { /* ignore */ }
  }, true);

  // ---------- scanning loop ----------
  let scanTimer = 0;
  function scanSoon(ms = 600) { clearTimeout(scanTimer); scanTimer = setTimeout(scanAll, ms); }
  function scanAll() {
    try { scanLinks(); } catch { /* ignore */ }
    try { if (settings.packages) for (const el of codeBlocks()) scheduleBlock(el); } catch { /* ignore */ }
  }
  function start() {
    demoStyles();
    scanSoon(300);
    try {
      new MutationObserver((muts) => {
        if (muts.every((m) => m.target && m.target.closest && m.target.closest('banshee-overlay, .banshee-code-banner'))) return;
        scanSoon(600);
      }).observe(document.documentElement, { childList: true, subtree: true, characterData: true });
    } catch { /* ignore */ }
  }

  // settings, then start (after every declaration above, so a synchronous callback is safe)
  let started = false;
  const go = () => { if (!started) { started = true; start(); } };
  try {
    chrome.storage.sync.get(DEFAULTS, (s) => { if (s) settings = { ...DEFAULTS, ...s }; setTimeout(go, 0); });
    chrome.storage.onChanged && chrome.storage.onChanged.addListener((ch) => {
      for (const k of Object.keys(ch)) settings[k] = ch[k].newValue;
    });
  } catch { setTimeout(go, 0); }
  setTimeout(go, 1500); // never stay silent if storage does not answer

  // test hooks (demo / recording)
  window.__banshee = { scanAll, linkOverlay, copyOverlay, counts, reasons };
})();
