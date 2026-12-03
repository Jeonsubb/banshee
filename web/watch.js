// Live Watch: verdict events from the Banshee hook, streamed by `banshee watch` over SSE.

import { takeover, escapeHtml } from './fx.js';
import { settle } from './audio.js';
import { normalize, isBlocking } from './engine.js';

export function initWatch({ fast = false } = {}) {
  const lamp = document.getElementById('watchLamp');
  const status = document.getElementById('watchStatus');
  const urlInput = document.getElementById('watchUrl');
  const connectBtn = document.getElementById('connectBtn');
  const replayBtn = document.getElementById('replayBtn');
  const timeline = document.getElementById('timeline');
  const corrected = document.getElementById('corrected');
  let es = null;
  let replaying = false;
  /** suggestion (normalized) -> blocked package label */
  const pendingFixes = new Map();

  function setStatus(text, cls = '') {
    status.textContent = text;
    lamp.className = `lamp ${cls}`;
  }

  function clearEmpty() {
    const empty = timeline.querySelector('.empty');
    if (empty) empty.remove();
  }

  async function handle(ev, { replay = false } = {}) {
    if (!ev || ev.type !== 'verdict') return;
    clearEmpty();
    const li = document.createElement('li');
    const blocked = Boolean(ev.blocked);
    li.className = `tl ${blocked ? 'blocked' : 'allowed'}`;
    const when = ev.at ? new Date(ev.at).toLocaleTimeString('en-GB', { hour12: false }) : '';
    const results = ev.results ?? [];
    const res = results
      .map((r) => `<span class="stamp s-${escapeHtml(r.verdict)}">${escapeHtml(r.verdict)}</span> <code>${escapeHtml(r.ecosystem)}:${escapeHtml(r.name)}</code>${r.suggestion ? ` → <code>${escapeHtml(r.suggestion)}</code>` : ''}`)
      .join(' &nbsp; ');
    li.innerHTML = `
      <div class="meta"><span>${escapeHtml(when)}</span><span class="tool">${escapeHtml(ev.tool ?? 'tool')}</span><span>PreToolUse</span>${replay ? '<span class="replay-label">replay</span>' : ''}</div>
      <div class="act">${escapeHtml(ev.action ?? '')}</div>
      <div class="res">${res}</div>
      <div class="verdict-line">${blocked ? '<b>BLOCKED</b> · hook exited 2 · the agent received the reason and the real package' : '<b>ALLOWED</b> · the tool call ran'}</div>`;
    timeline.prepend(li);

    if (blocked) {
      const bad = results.find((r) => isBlocking(r.verdict)) ?? results[0];
      for (const r of results.filter((x) => isBlocking(x.verdict) && x.suggestion)) {
        pendingFixes.set(await normalize(r.ecosystem, r.suggestion), { from: r.name, to: r.suggestion });
      }
      takeover({
        pkg: bad ? `${bad.ecosystem}:${bad.name}` : 'unknown',
        verdict: bad?.verdict,
        action: ev.action,
        detail: bad?.signals?.length ? `signals: ${bad.signals.join(', ')}` : undefined,
        suggestion: bad?.suggestion ?? undefined,
        ms: fast ? 1800 : 3600,
      });
    } else {
      for (const r of results) {
        const key = await normalize(r.ecosystem, r.name);
        if (pendingFixes.has(key) && (r.verdict === 'ALIVE' || r.verdict === 'RESTLESS')) {
          const fix = pendingFixes.get(key);
          pendingFixes.delete(key);
          corrected.hidden = false;
          corrected.innerHTML = `<b>EXORCISED</b> · Agent self-corrected: <code>${escapeHtml(fix.from)}</code> → <code>${escapeHtml(fix.to)}</code>. Same turn, no human in the loop.`;
          settle();
        }
      }
    }
  }

  function connect() {
    if (es) es.close();
    const url = urlInput.value.trim();
    setStatus('connecting…');
    try {
      es = new EventSource(url);
    } catch {
      setStatus('cannot open that URL');
      return;
    }
    es.addEventListener('open', () => setStatus(`connected · ${url}`, 'on'));
    es.addEventListener('verdict', (m) => {
      try {
        handle(JSON.parse(m.data));
      } catch (err) {
        console.warn('bad event', err);
      }
    });
    es.addEventListener('message', (m) => {
      try {
        handle(JSON.parse(m.data));
      } catch {
        /* ignore */
      }
    });
    es.addEventListener('error', () => {
      if (es.readyState === EventSource.CLOSED) setStatus('watcher not reachable · start `banshee watch`, or replay below');
      else setStatus('waiting for watcher… (is `banshee watch` running?)');
    });
  }

  async function replay() {
    if (replaying) return;
    replaying = true;
    replayBtn.disabled = true;
    if (es) {
      es.close();
      es = null;
    }
    setStatus('Replay of a recorded Kiro CLI session', 'replay');
    timeline.innerHTML = '';
    corrected.hidden = true;
    pendingFixes.clear();
    let steps = [];
    try {
      const res = await fetch('./replay/kiro-session.json', { cache: 'no-store' });
      const json = await res.json();
      steps = Array.isArray(json) ? json : json.steps ?? [];
    } catch (err) {
      setStatus('replay file missing');
    }
    for (const step of steps) {
      await new Promise((r) => setTimeout(r, fast ? Math.min(400, step.delayMs ?? 0) : step.delayMs ?? 800));
      await handle({ ...step.event, at: new Date(Date.now()).toISOString() }, { replay: true });
    }
    replaying = false;
    replayBtn.disabled = false;
  }

  connectBtn.addEventListener('click', connect);
  replayBtn.addEventListener('click', replay);
  return { connect, replay };
}
