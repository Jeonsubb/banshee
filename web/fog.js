// Drifting ground fog on a low-resolution canvas, plus a film-grain texture applied with CSS.
// Cheap on purpose: ~16 soft blobs at half resolution, ~30 fps, paused when the tab is hidden.

export function startFog(canvas, { reduced = false } = {}) {
  const ctx = canvas.getContext('2d');
  const scale = 0.5;
  let w = 0;
  let h = 0;
  let raf = 0;
  let last = 0;
  let surge = 0; // 0..1, set by the wail to tint the fog red

  function resize() {
    w = Math.max(1, Math.floor(window.innerWidth * scale));
    h = Math.max(1, Math.floor(window.innerHeight * scale));
    canvas.width = w;
    canvas.height = h;
  }
  resize();
  window.addEventListener('resize', resize);

  const blobs = Array.from({ length: 16 }, (_, i) => ({
    x: Math.random(),
    y: 0.45 + Math.random() * 0.6,
    r: 0.18 + Math.random() * 0.28,
    vx: (Math.random() - 0.5) * 0.012,
    vy: (Math.random() - 0.5) * 0.004,
    a: 0.05 + Math.random() * 0.06,
    phase: i * 0.7,
  }));

  function frame(t) {
    raf = requestAnimationFrame(frame);
    if (t - last < 33) return;
    const dt = Math.min(0.1, (t - last) / 1000);
    last = t;
    ctx.clearRect(0, 0, w, h);
    ctx.globalCompositeOperation = 'lighter';
    for (const b of blobs) {
      if (!reduced) {
        b.x += b.vx * dt;
        b.y += b.vy * dt + Math.sin(t / 4000 + b.phase) * 0.00025;
        if (b.x < -0.3) b.x = 1.3;
        if (b.x > 1.3) b.x = -0.3;
      }
      const x = b.x * w;
      const y = b.y * h;
      const r = b.r * Math.max(w, h);
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      const red = Math.round(150 + 105 * surge);
      const gb = Math.round(165 - 120 * surge);
      g.addColorStop(0, `rgba(${red}, ${gb}, ${gb + 10}, ${b.a * (1 + surge)})`);
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
    }
    ctx.globalCompositeOperation = 'source-over';
    if (surge > 0) surge = Math.max(0, surge - dt * 0.6);
  }
  raf = requestAnimationFrame(frame);

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) cancelAnimationFrame(raf);
    else raf = requestAnimationFrame(frame);
  });

  return {
    surge(v = 1) {
      surge = Math.max(surge, v);
    },
  };
}

/** Builds a tileable grain texture once and exposes it as a CSS variable. */
export function installGrain(root = document.documentElement) {
  const size = 160;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const g = c.getContext('2d');
  const img = g.createImageData(size, size);
  for (let i = 0; i < img.data.length; i += 4) {
    const v = Math.random() * 255;
    img.data[i] = v;
    img.data[i + 1] = v;
    img.data[i + 2] = v;
    img.data[i + 3] = Math.random() * 38;
  }
  g.putImageData(img, 0, 0);
  root.style.setProperty('--grain', `url(${c.toDataURL('image/png')})`);
}
