// Banshee Watch entry point.
import { startFog, installGrain } from './fog.js';
import { enableSound, toggleSound, onSoundChange, soundEnabled, savedPreference, tick, audioState } from './audio.js';
import { createMeter } from './meter.js';
import { bindFog, wailFx, prefersReduced } from './fx.js';
import { initSeance } from './seance.js';
import { initGraveyard } from './graveyard.js';
import { initWatch } from './watch.js';

const params = new URLSearchParams(location.search);
const fast = params.get('fast') === '1';
if (params.get('reduced') === '1') document.documentElement.dataset.reduced = '1';

installGrain();
const fog = startFog(document.getElementById('fog'), { reduced: prefersReduced() });
bindFog(fog);

// ---- sound toggle ----
const soundBtn = document.getElementById('soundToggle');
function paintSound(on) {
  soundBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
  soundBtn.querySelector('.label').textContent = on ? 'Sound on' : 'Sound off';
}
onSoundChange(paintSound);
soundBtn.addEventListener('click', () => toggleSound());
// Browsers only allow audio after a gesture: arm it on the first interaction if the user had it on.
const wantSound = params.get('sound') === '1' || savedPreference();
if (wantSound) {
  const arm = () => {
    enableSound();
    window.removeEventListener('pointerdown', arm);
    window.removeEventListener('keydown', arm);
  };
  window.addEventListener('pointerdown', arm);
  window.addEventListener('keydown', arm);
  // try right away too (works when autoplay is allowed, e.g. kiosk/recording browsers)
  enableSound();
}

// ---- hero ----
const heroMeter = createMeter(document.getElementById('heroMeter'), { reduced: prefersReduced(), onTick: (s) => tick(s) });
heroMeter.set(0.08, 'IDLE');
const heroReadout = document.getElementById('heroReadout');
let heroIdle = 0;
function heroDrift() {
  // a little ambient restlessness so the dial is never dead
  heroIdle = 0.06 + Math.random() * 0.12;
  heroMeter.set(heroIdle);
}
const driftTimer = setInterval(heroDrift, 2200);

document.getElementById('hearBtn').addEventListener('click', async () => {
  await enableSound();
  heroMeter.scan(true, 'SOMETHING IS HERE');
  heroReadout.textContent = 'Registry link: npm · PyPI · listening';
  setTimeout(() => {
    heroMeter.peg('WAILING');
    wailFx({ intensity: 1 });
    heroReadout.textContent = 'pypi:huggingface-cli · PHANTOM · blocked';
  }, fast ? 300 : 1100);
  setTimeout(() => {
    heroMeter.calm('IDLE');
    heroReadout.textContent = 'Registry link: npm · PyPI · idle';
  }, fast ? 2200 : 4200);
});

// ---- sections ----
const seance = initSeance({ fast });
const watch = initWatch({ fast });
initGraveyard({
  onCounts({ invented, unclaimed }) {
    document.getElementById('cInvented').textContent = String(invented);
    document.getElementById('cUnclaimed').textContent = String(unclaimed);
  },
});

// ---- copy buttons ----
for (const pre of document.querySelectorAll('pre[data-copy]')) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'copy';
  b.textContent = 'copy';
  b.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(pre.innerText.replace(/\ncopy$/, ''));
      b.textContent = 'copied';
    } catch {
      b.textContent = 'select + copy';
    }
    setTimeout(() => (b.textContent = 'copy'), 1500);
  });
  pre.appendChild(b);
}

// ---- nav highlight ----
const navLinks = [...document.querySelectorAll('.nav a')];
const io = new IntersectionObserver(
  (entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      const id = e.target.id;
      navLinks.forEach((a) => a.classList.toggle('active', a.getAttribute('href') === `#${id}`));
    }
  },
  { rootMargin: '-45% 0px -50% 0px' },
);
document.querySelectorAll('section.scene').forEach((s) => io.observe(s));

// ---- scene params for recording ----
// ?scene=hero|seance|graveyard|watch|install  &cmd=<text> &auto=1  &replay=1  &focus=1  &sound=1  &fast=1
const scene = params.get('scene');
if (scene) {
  const target = document.getElementById(scene);
  if (target) {
    if (params.get('focus') !== '0') {
      document.body.classList.add('focus');
      target.classList.add('focused');
    }
    requestAnimationFrame(() => target.scrollIntoView({ behavior: 'instant', block: 'start' }));
  }
}
const cmd = params.get('cmd');
if (cmd != null) {
  const input = document.getElementById('seanceInput');
  input.value = cmd;
}
if (params.get('auto') === '1' && (scene === 'seance' || cmd)) {
  const text = cmd ?? 'pip install huggingface-cli';
  setTimeout(() => seance.autoType(text), fast ? 200 : 1200);
}
if (params.get('replay') === '1') {
  setTimeout(() => watch.replay(), fast ? 200 : 1200);
}
if (params.get('connect') === '1') watch.connect();


// ---- installed app: share target (Android "Share -> Banshee") ----
if ('serviceWorker' in navigator && !params.has('vclock')) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
async function readShared() {
  try {
    const cache = await caches.open('banshee-share');
    const key = new URL('./__shared', location.href).href;
    const hit = await cache.match(key);
    if (!hit) return null;
    await cache.delete(key);
    const s = await hit.json();
    return [s.title, s.text, s.url].filter(Boolean).join('\n').trim() || null;
  } catch { return null; }
}
if (location.hash === '#shared') {
  readShared().then((text) => {
    history.replaceState(null, '', location.pathname + '?scene=seance');
    if (!text) return;
    document.getElementById('seance')?.scrollIntoView({ behavior: 'instant', block: 'start' });
    setTimeout(() => seance.autoType(text, { speed: 6 }), 300);
  });
}

window.banshee = { seance, watch, heroMeter, soundEnabled, audioState, wailFx, stopDrift: () => clearInterval(driftTimer) };
