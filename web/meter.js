// Analog EMF meter: an SVG dial with a spring-damped needle.
// level 0..1 maps to -58deg..+58deg. While scanning the needle hunts with noise.

const NS = 'http://www.w3.org/2000/svg';
const MIN = -58;
const MAX = 58;

function el(name, attrs = {}, parent) {
  const n = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  if (parent) parent.appendChild(n);
  return n;
}

function polar(cx, cy, r, deg) {
  const a = ((deg - 90) * Math.PI) / 180;
  return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
}

function arc(cx, cy, r, a0, a1) {
  const [x0, y0] = polar(cx, cy, r, a0);
  const [x1, y1] = polar(cx, cy, r, a1);
  const large = a1 - a0 > 180 ? 1 : 0;
  return `M ${x0} ${y0} A ${r} ${r} 0 ${large} 1 ${x1} ${y1}`;
}

/**
 * @param {HTMLElement} host
 * @param {{ label?: string, reduced?: boolean, onTick?: (s:number)=>void }} [opts]
 */
export function createMeter(host, opts = {}) {
  const reduced = Boolean(opts.reduced);
  const svg = el('svg', { viewBox: '0 0 320 210', class: 'meter-svg', role: 'img', 'aria-label': 'EMF meter' });
  const defs = el('defs', {}, svg);
  const glass = el('radialGradient', { id: `glass-${Math.random().toString(36).slice(2, 7)}`, cx: '50%', cy: '0%', r: '90%' }, defs);
  el('stop', { offset: '0%', 'stop-color': '#f4ecd2', 'stop-opacity': '0.10' }, glass);
  el('stop', { offset: '100%', 'stop-color': '#000', 'stop-opacity': '0' }, glass);

  // face
  el('rect', { x: 6, y: 6, width: 308, height: 198, rx: 10, class: 'meter-bezel' }, svg);
  el('rect', { x: 16, y: 16, width: 288, height: 178, rx: 6, class: 'meter-face' }, svg);
  const cx = 160;
  const cy = 182;
  // zones
  const zones = [
    { from: MIN, to: -12, cls: 'zone-calm' },
    { from: -12, to: 22, cls: 'zone-restless' },
    { from: 22, to: MAX, cls: 'zone-possessed' },
  ];
  for (const z of zones) el('path', { d: arc(cx, cy, 128, z.from, z.to), class: `meter-zone ${z.cls}` }, svg);
  // ticks
  for (let i = 0; i <= 50; i++) {
    const deg = MIN + ((MAX - MIN) * i) / 50;
    const major = i % 10 === 0;
    const [x0, y0] = polar(cx, cy, major ? 112 : 118, deg);
    const [x1, y1] = polar(cx, cy, 124, deg);
    el('line', { x1: x0, y1: y0, x2: x1, y2: y1, class: major ? 'tick major' : 'tick' }, svg);
    if (major) {
      const [tx, ty] = polar(cx, cy, 99, deg);
      const t = el('text', { x: tx, y: ty + 4, class: 'tick-label', 'text-anchor': 'middle' }, svg);
      t.textContent = String(i / 10);
    }
  }
  const zl = [
    ['CALM', -36],
    ['RESTLESS', 5],
    ['POSSESSED', 39],
  ];
  for (const [txt, deg] of zl) {
    const [tx, ty] = polar(cx, cy, 147, deg);
    const t = el('text', { x: tx, y: ty, class: 'zone-label', 'text-anchor': 'middle' }, svg);
    t.textContent = txt;
  }
  const title = el('text', { x: cx, y: 150, class: 'meter-title', 'text-anchor': 'middle' }, svg);
  title.textContent = opts.label ?? 'E.M.F.';
  const sub = el('text', { x: cx, y: 165, class: 'meter-sub', 'text-anchor': 'middle' }, svg);
  sub.textContent = 'PARANORMAL PACKAGE ACTIVITY';
  const readout = el('text', { x: 30, y: 186, class: 'meter-readout' }, svg);
  readout.textContent = 'IDLE';
  const lamp = el('circle', { cx: 290, cy: 182, r: 6, class: 'meter-lamp' }, svg);

  const needle = el('g', { class: 'needle' }, svg);
  el('line', { x1: cx, y1: cy, x2: cx, y2: cy - 132, class: 'needle-line' }, needle);
  el('circle', { cx, cy, r: 9, class: 'needle-hub' }, svg);
  el('rect', { x: 16, y: 16, width: 288, height: 178, rx: 6, fill: `url(#${glass.id})`, 'pointer-events': 'none' }, svg);
  host.appendChild(svg);

  let pos = 0; // current level 0..1
  let vel = 0;
  let target = 0;
  let scanning = false;
  let raf = 0;
  let lastTick = 0;

  function render() {
    const deg = MIN + (MAX - MIN) * Math.max(-0.04, Math.min(1.04, pos));
    needle.setAttribute('transform', `rotate(${deg} ${cx} ${cy})`);
  }

  function step(t) {
    raf = requestAnimationFrame(step);
    let goal = target;
    if (scanning) {
      goal = target + Math.sin(t / 130) * 0.08 + Math.sin(t / 47) * 0.05 + (Math.random() - 0.5) * 0.06;
      if (t - lastTick > 90 + Math.random() * 160) {
        lastTick = t;
        opts.onTick?.(Math.min(1, 0.3 + pos));
      }
    }
    if (reduced) {
      pos = goal;
    } else {
      const k = 0.085;
      const damp = 0.78;
      vel = (vel + (goal - pos) * k) * damp;
      pos += vel;
    }
    render();
  }
  raf = requestAnimationFrame(step);

  function setState(state) {
    svg.dataset.state = state;
  }

  return {
    set(level, text) {
      target = Math.max(0, Math.min(1, level));
      if (text) readout.textContent = text;
    },
    scan(on, text) {
      scanning = on;
      setState(on ? 'scanning' : svg.dataset.state === 'scanning' ? 'idle' : svg.dataset.state || 'idle');
      if (on) {
        target = 0.32;
        readout.textContent = text ?? 'LISTENING…';
        lamp.classList.add('blink');
      } else {
        lamp.classList.remove('blink');
      }
    },
    peg(text = 'WAILING') {
      scanning = false;
      target = 1.02;
      vel += 0.12;
      readout.textContent = text;
      setState('wail');
    },
    calm(text = 'CALM') {
      scanning = false;
      target = 0.06;
      readout.textContent = text;
      setState('calm');
    },
    restless(text = 'RESTLESS') {
      scanning = false;
      target = 0.55;
      readout.textContent = text;
      setState('restless');
    },
    destroy() {
      cancelAnimationFrame(raf);
      svg.remove();
    },
  };
}
