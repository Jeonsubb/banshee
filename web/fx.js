// Visual effects for the wail: red flash, screen shake, a ghost rising from a row,
// and the full-screen takeover used by Live Watch.

import { wail } from './audio.js';

const reducedQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
export const prefersReduced = () => reducedQuery.matches || document.documentElement.dataset.reduced === '1';

let fogRef = null;
export function bindFog(fog) {
  fogRef = fog;
}

const GHOST_SVG = `
<svg viewBox="0 0 120 150" aria-hidden="true">
  <path class="ghost-body" d="M60 6c-28 0-46 22-46 52v74l12-10 11 12 11-12 12 12 12-12 11 12 11-12 12 10V58C106 28 88 6 60 6z"/>
  <ellipse class="ghost-eye" cx="44" cy="58" rx="7" ry="11"/>
  <ellipse class="ghost-eye" cx="76" cy="58" rx="7" ry="11"/>
  <ellipse class="ghost-mouth" cx="60" cy="92" rx="10" ry="16"/>
</svg>`;

/** A ghost rises out of an element and dissolves. */
export function raiseGhost(fromEl, { label } = {}) {
  if (!fromEl) return;
  const r = fromEl.getBoundingClientRect();
  const g = document.createElement('div');
  g.className = 'ghost-rise';
  g.innerHTML = GHOST_SVG + (label ? `<span class="ghost-tag">${escapeHtml(label)}</span>` : '');
  g.style.left = `${r.left + Math.min(r.width * 0.25, 160)}px`;
  g.style.top = `${r.top + window.scrollY - 40}px`;
  document.body.appendChild(g);
  if (prefersReduced()) g.classList.add('still');
  setTimeout(() => g.remove(), 2600);
}

/** Flash + shake + fog surge + sound. */
export function wailFx({ intensity = 1 } = {}) {
  const played = wail({ intensity });
  fogRef?.surge(1);
  const body = document.body;
  body.classList.remove('wailing');
  void body.offsetWidth;
  body.classList.add('wailing');
  if (!prefersReduced()) {
    body.classList.add('shake');
    setTimeout(() => body.classList.remove('shake'), 1500);
  }
  setTimeout(() => body.classList.remove('wailing'), 2400);
  return played;
}

let takeoverTimer = 0;
/**
 * Full-screen takeover: "THE BANSHEE WAILS".
 * @param {{ headline?: string, pkg: string, detail?: string, action?: string, suggestion?: string, ms?: number }} info
 */
export function takeover(info) {
  let ov = document.getElementById('takeover');
  if (!ov) {
    ov = document.createElement('div');
    ov.id = 'takeover';
    ov.setAttribute('role', 'alertdialog');
    ov.setAttribute('aria-live', 'assertive');
    document.body.appendChild(ov);
    ov.addEventListener('click', () => hideTakeover());
  }
  ov.innerHTML = `
    <div class="to-inner">
      <div class="to-ghost">${GHOST_SVG}</div>
      <p class="to-kicker">PreToolUse hook · tool call blocked</p>
      <h2 class="to-head glitch" data-text="${escapeHtml(info.headline ?? 'THE BANSHEE WAILS')}">${escapeHtml(info.headline ?? 'THE BANSHEE WAILS')}</h2>
      <p class="to-pkg"><span class="stamp stamp-phantom">${escapeHtml(info.verdict ?? 'PHANTOM')}</span> <code>${escapeHtml(info.pkg)}</code></p>
      ${info.action ? `<p class="to-action">agent tried: <code>${escapeHtml(info.action)}</code></p>` : ''}
      ${info.detail ? `<p class="to-detail">${escapeHtml(info.detail)}</p>` : ''}
      ${info.suggestion ? `<p class="to-fix">use instead → <code>${escapeHtml(info.suggestion)}</code></p>` : ''}
      <p class="to-dismiss">click to dismiss</p>
    </div>`;
  ov.classList.remove('show');
  void ov.offsetWidth;
  ov.classList.add('show');
  wailFx({ intensity: 1 });
  clearTimeout(takeoverTimer);
  takeoverTimer = setTimeout(hideTakeover, info.ms ?? 3600);
}

export function hideTakeover() {
  const ov = document.getElementById('takeover');
  if (ov) ov.classList.remove('show');
}

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}
