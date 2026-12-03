// Banshee Watch audio. Everything here is synthesized with WebAudio: no recorded samples.
// The wail: two detuned voices through sweeping vowel formants, a breathy noise layer,
// a generated reverb tail, and a compressor with a hard ceiling on the master gain.

const STORE_KEY = 'banshee:sound';

let ctx = null;
let master = null;
let reverb = null;
let droneNodes = null;
let enabled = false;
const listeners = new Set();

export function soundEnabled() {
  return enabled;
}

export function onSoundChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function emit() {
  for (const fn of listeners) fn(enabled);
}

export function savedPreference() {
  try {
    return localStorage.getItem(STORE_KEY) === 'on';
  } catch {
    return false;
  }
}

function persist() {
  try {
    localStorage.setItem(STORE_KEY, enabled ? 'on' : 'off');
  } catch {
    /* private mode */
  }
}

function makeImpulse(context, seconds = 2.6, decay = 2.8) {
  const rate = context.sampleRate;
  const length = Math.floor(rate * seconds);
  const buffer = context.createBuffer(2, length, rate);
  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / length, decay);
    }
  }
  return buffer;
}

function ensureContext() {
  if (ctx) return ctx;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  ctx = new AC();
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -18;
  comp.knee.value = 12;
  comp.ratio.value = 6;
  comp.attack.value = 0.004;
  comp.release.value = 0.25;
  master = ctx.createGain();
  master.gain.value = 0.55; // ceiling: never ear-splitting
  comp.connect(master).connect(ctx.destination);
  reverb = ctx.createConvolver();
  reverb.buffer = makeImpulse(ctx);
  const wet = ctx.createGain();
  wet.gain.value = 0.42;
  reverb.connect(wet).connect(comp);
  ctx._dry = comp;
  return ctx;
}

/** Must be called from a user gesture (click / key). */
export async function enableSound() {
  const c = ensureContext();
  if (!c) return false;
  try {
    if (c.state !== 'running') await c.resume();
  } catch {
    /* blocked by autoplay policy */
  }
  enabled = c.state === 'running';
  persist();
  emit();
  return enabled;
}

export function disableSound() {
  enabled = false;
  stopDrone();
  persist();
  emit();
}

export function toggleSound() {
  return enabled ? (disableSound(), false) : enableSound();
}

export function audioState() {
  return ctx ? ctx.state : 'uninitialized';
}

function noiseBuffer(c, seconds) {
  const buf = c.createBuffer(1, Math.floor(c.sampleRate * seconds), c.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return buf;
}

/**
 * The banshee wail, about 2.4 s.
 * @param {{ intensity?: number }} [opts] intensity 0.4..1 scales loudness and pitch reach
 */
export function wail(opts = {}) {
  if (!enabled || !ctx) return false;
  const c = ctx;
  const intensity = Math.max(0.4, Math.min(1, opts.intensity ?? 1));
  const t0 = c.currentTime + 0.02;
  const dur = 2.4;
  const out = c.createGain();
  out.gain.setValueAtTime(0.0001, t0);
  out.gain.exponentialRampToValueAtTime(0.5 * intensity, t0 + 0.35);
  out.gain.setValueAtTime(0.5 * intensity, t0 + 1.5);
  out.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  out.connect(c._dry);
  out.connect(reverb);

  // vibrato that deepens over time
  const lfo = c.createOscillator();
  lfo.frequency.setValueAtTime(5, t0);
  lfo.frequency.linearRampToValueAtTime(7, t0 + dur);
  const lfoDepth = c.createGain();
  lfoDepth.gain.setValueAtTime(4, t0);
  lfoDepth.gain.linearRampToValueAtTime(34 * intensity, t0 + dur * 0.8);
  lfo.connect(lfoDepth);

  // formant filters sweep from "oo" to "ee/aa"
  const f1 = c.createBiquadFilter();
  f1.type = 'bandpass';
  f1.Q.value = 7;
  f1.frequency.setValueAtTime(330, t0);
  f1.frequency.exponentialRampToValueAtTime(780, t0 + 1.1);
  f1.frequency.exponentialRampToValueAtTime(620, t0 + dur);
  const f2 = c.createBiquadFilter();
  f2.type = 'bandpass';
  f2.Q.value = 9;
  f2.frequency.setValueAtTime(870, t0);
  f2.frequency.exponentialRampToValueAtTime(2300, t0 + 1.0);
  f2.frequency.exponentialRampToValueAtTime(1500, t0 + dur);
  const voiceMix = c.createGain();
  voiceMix.gain.value = 0.9;
  f1.connect(voiceMix);
  f2.connect(voiceMix);
  voiceMix.connect(out);

  const top = 880 * (0.75 + 0.25 * intensity);
  const voices = [
    { type: 'sawtooth', detune: -9, gain: 0.32 },
    { type: 'triangle', detune: 11, gain: 0.55 },
  ].map(({ type, detune, gain }) => {
    const o = c.createOscillator();
    o.type = type;
    o.detune.value = detune;
    o.frequency.setValueAtTime(320, t0);
    o.frequency.exponentialRampToValueAtTime(top, t0 + 0.9);
    o.frequency.exponentialRampToValueAtTime(top * 0.93, t0 + 1.6);
    o.frequency.exponentialRampToValueAtTime(top * 0.62, t0 + dur);
    lfoDepth.connect(o.frequency);
    const g = c.createGain();
    g.gain.value = gain;
    o.connect(g);
    g.connect(f1);
    g.connect(f2);
    o.start(t0);
    o.stop(t0 + dur + 0.05);
    return o;
  });

  // breath
  const n = c.createBufferSource();
  n.buffer = noiseBuffer(c, dur);
  const nf = c.createBiquadFilter();
  nf.type = 'bandpass';
  nf.Q.value = 1.2;
  nf.frequency.setValueAtTime(1200, t0);
  nf.frequency.exponentialRampToValueAtTime(3200, t0 + 1.2);
  const ng = c.createGain();
  ng.gain.setValueAtTime(0.0001, t0);
  ng.gain.exponentialRampToValueAtTime(0.16 * intensity, t0 + 0.5);
  ng.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  n.connect(nf).connect(ng).connect(out);
  n.start(t0);
  n.stop(t0 + dur);

  lfo.start(t0);
  lfo.stop(t0 + dur + 0.05);
  void voices;
  return true;
}

/** A soft two-note settle for ALIVE results. */
export function settle() {
  if (!enabled || !ctx) return false;
  const c = ctx;
  const t0 = c.currentTime + 0.01;
  [523.25, 784].forEach((f, i) => {
    const o = c.createOscillator();
    o.type = 'sine';
    o.frequency.value = f;
    const g = c.createGain();
    const s = t0 + i * 0.09;
    g.gain.setValueAtTime(0.0001, s);
    g.gain.exponentialRampToValueAtTime(0.09, s + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, s + 0.9);
    o.connect(g);
    g.connect(c._dry);
    g.connect(reverb);
    o.start(s);
    o.stop(s + 1);
  });
  return true;
}

/** A dry click for the EMF meter ticking while lookups run. */
export function tick(strength = 0.5) {
  if (!enabled || !ctx) return;
  const c = ctx;
  const t0 = c.currentTime;
  const o = c.createOscillator();
  o.type = 'square';
  o.frequency.value = 1800 + Math.random() * 900;
  const g = c.createGain();
  g.gain.setValueAtTime(0.03 * strength, t0);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.03);
  o.connect(g).connect(c._dry);
  o.start(t0);
  o.stop(t0 + 0.04);
}

export function startDrone() {
  if (!enabled || !ctx || droneNodes) return;
  const c = ctx;
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, c.currentTime);
  g.gain.exponentialRampToValueAtTime(0.05, c.currentTime + 2.5);
  const lp = c.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = 220;
  const oscs = [55, 55.4, 82.4].map((f) => {
    const o = c.createOscillator();
    o.type = 'sawtooth';
    o.frequency.value = f;
    o.connect(lp);
    o.start();
    return o;
  });
  lp.connect(g);
  g.connect(c._dry);
  g.connect(reverb);
  droneNodes = { g, oscs };
}

export function stopDrone() {
  if (!droneNodes || !ctx) return;
  const { g, oscs } = droneNodes;
  g.gain.cancelScheduledValues(ctx.currentTime);
  g.gain.setTargetAtTime(0.0001, ctx.currentTime, 0.4);
  oscs.forEach((o) => o.stop(ctx.currentTime + 1.5));
  droneNodes = null;
}

export function droneOn() {
  return Boolean(droneNodes);
}

// ---------- offline rendering (used to make the soundtrack of the demo video) ----------
// Renders each cue with the exact same synthesis in its own OfflineAudioContext (so the cue
// starts at time zero, like a live call), then mixes the cues at their offsets into one WAV.
// cues: [{ t: seconds, type: 'wail'|'settle'|'tick'|'drone', intensity?, strength?, until? }]
async function renderCue(cue, sampleRate) {
  const saved = { ctx, master, reverb, droneNodes, enabled };
  const len = cue.type === 'drone' ? (cue.until - cue.t) + 2.5 : cue.type === 'wail' ? 5.5 : 3;
  const off = new OfflineAudioContext(2, Math.ceil(len * sampleRate), sampleRate);
  let vNow = 0;
  const proxy = new Proxy(off, {
    get(t, p) { if (p === 'currentTime') return vNow; const v = t[p]; return typeof v === 'function' ? v.bind(t) : v; },
    set(t, p, v) { t[p] = v; return true; },
  });
  try {
    droneNodes = null;
    const comp = proxy.createDynamicsCompressor();
    comp.threshold.value = -18; comp.knee.value = 12; comp.ratio.value = 6; comp.attack.value = 0.004; comp.release.value = 0.25;
    master = proxy.createGain(); master.gain.value = 0.55;
    comp.connect(master).connect(off.destination);
    reverb = proxy.createConvolver(); reverb.buffer = makeImpulse(proxy);
    const wet = proxy.createGain(); wet.gain.value = 0.42; reverb.connect(wet).connect(comp);
    proxy._dry = comp;
    ctx = proxy; enabled = true;
    if (cue.type === 'wail') wail({ intensity: cue.intensity ?? 1 });
    else if (cue.type === 'settle') settle();
    else if (cue.type === 'tick') tick(cue.strength ?? 0.5);
    else if (cue.type === 'drone') { startDrone(); vNow = cue.until - cue.t; stopDrone(); }
    return await off.startRendering();
  } finally {
    ({ ctx, master, reverb, droneNodes, enabled } = saved);
  }
}

export async function renderSoundtrack(cues, seconds, sampleRate = 44100) {
  const n = Math.ceil(seconds * sampleRate);
  const mix = [new Float32Array(n), new Float32Array(n)];
  for (const cue of cues) {
    const buf = await renderCue(cue, sampleRate);
    const off = Math.floor(cue.t * sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const src = buf.getChannelData(ch), dst = mix[ch];
      for (let i = 0; i < src.length && off + i < n; i++) dst[off + i] += src[i];
    }
  }
  const bytes = 44 + n * 4, ab = new ArrayBuffer(bytes), dv = new DataView(ab);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); dv.setUint32(4, bytes - 8, true); str(8, 'WAVE'); str(12, 'fmt ');
  dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 2, true); dv.setUint32(24, sampleRate, true);
  dv.setUint32(28, sampleRate * 4, true); dv.setUint16(32, 4, true); dv.setUint16(34, 16, true); str(36, 'data'); dv.setUint32(40, n * 4, true);
  let o = 44;
  for (let i = 0; i < n; i++) for (let ch = 0; ch < 2; ch++) { const s = Math.max(-1, Math.min(1, mix[ch][i])); dv.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true); o += 2; }
  return new Uint8Array(ab);
}
