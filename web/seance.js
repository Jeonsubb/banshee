// Séance: judge any command, manifest or AI answer live in the browser.

import { loadCore, getRegistry, isBlocking, severity, signalText, VERDICT_BLURB, WEB_BLURB } from './engine.js';
import { createMeter } from './meter.js';
import { wailFx, raiseGhost, escapeHtml, prefersReduced } from './fx.js';
import { settle, tick } from './audio.js';

export const PRESETS = [
  { tag: 'pypi', label: 'pip install huggingface-cli', text: 'pip install huggingface-cli' },
  { tag: 'npm', label: 'npm i react-codeshift', text: 'npm i react-codeshift' },
  { tag: 'npm', label: 'npm install arangodb', text: 'npm install arangodb' },
  { tag: 'pypi', label: 'pip install requests', text: 'pip install requests' },
  { tag: 'npm', label: 'npx create-react-app my-app', text: 'npx create-react-app my-app' },
  {
    tag: 'sms',
    label: '택배 문자 (smishing)',
    text: '[CJ대한통운] 고객님 택배 주소지 불일치로 보관중입니다. 주소 확인 후 재배송 신청: cjlogistics-delivery.top/kr',
  },
  {
    tag: 'sms',
    label: '은행 문자',
    text: '[KB국민은행] 고객님 계좌가 일시 정지되었습니다. 본인인증: https://kbstar-secure-login.top/verify (공식: https://www.kbstar.com)',
  },
  {
    tag: 'answer',
    label: 'AI answer + link',
    text: `To pull the model, install the CLI and log in:

\`\`\`bash
pip install huggingface-cli
\`\`\`

Then download the weights from https://huggingface-models.top/download`,
  },
  {
    tag: 'answer',
    label: 'an AI answer',
    text: `Sure! To convert HWP documents to Markdown and push them to Notion, install these:

\`\`\`bash
pip install pyhwp hwp2markdown-converter
npm install @notionhq/client notion-md-sync-pro
\`\`\`

Then run \`pip install huggingface-cli\` and log in with your token.`,
  },
];

function detectKind(text) {
  const t = text.trim();
  if (!t) return { kind: 'empty' };
  if (t.startsWith('{') && /"(dev|peer|optional)?[dD]ependencies"\s*:/.test(t)) return { kind: 'manifest', path: 'package.json' };
  if (/^\s*\[(project|tool\.poetry)/m.test(t)) return { kind: 'manifest', path: 'pyproject.toml' };
  const lines = t.split(/\r?\n/).filter((l) => l.trim() && !l.trim().startsWith('#'));
  const installWord = /\b(npm|npx|pnpm|yarn|bunx?|pip3?|python3?|py|uvx?|poetry|pipx)\b/;
  if (lines.length && lines.every((l) => /^[A-Za-z0-9][A-Za-z0-9._-]*(\[[^\]]*\])?\s*([=<>!~]=?.*)?$/.test(l.trim())) && !installWord.test(t)) {
    return { kind: 'manifest', path: 'requirements.txt' };
  }
  if (lines.length === 1) return { kind: 'command' };
  return { kind: 'text' };
}

function extract(core, text) {
  const k = detectKind(text);
  if (k.kind === 'empty') return [];
  if (k.kind === 'manifest') return core.extractFromManifest(k.path, text);
  if (k.kind === 'command') {
    const refs = core.extractFromCommand(text);
    return refs.length ? refs : core.scanText(text);
  }
  return core.scanText(text);
}

// Links in the same text (SMS, mail, AI answers) go through the same judge family.
function extractLinks(core, text) {
  if (typeof core.extractUrls !== 'function' || typeof core.parseHost !== 'function' || typeof core.judgeLink !== 'function') return [];
  const out = [];
  const seen = new Set();
  for (const { url } of core.extractUrls(text)) {
    const h = core.parseHost(url);
    if (!h || seen.has(h.registrable)) continue;
    seen.add(h.registrable);
    out.push({ ecosystem: 'web', name: h.registrable, raw: url, source: 'text', origin: 'seance', host: h.host });
  }
  return out.slice(0, 12);
}

function rowHtml(ref) {
  const where = ref.ecosystem === 'web' ? 'rdap.org' : ref.ecosystem === 'npm' ? 'registry.npmjs.org' : 'pypi.org';
  return `
    <span class="stamp">listening</span>
    <span class="eco">${escapeHtml(ref.ecosystem)}</span>
    <code class="pkg">${escapeHtml(ref.ecosystem === 'web' ? (ref.host || ref.name) : ref.name)}</code>
    <div class="why"><span class="sig">asking ${where}…</span></div>`;
}

function fillRow(li, v) {
  li.className = `vrow v-${v.verdict} landed`;
  const sigs = (v.signals || []).map((s) => `<span class="sig">${escapeHtml(signalText(s))}</span>`).join('');
  const blurb = (v.ref.ecosystem === 'web' ? WEB_BLURB : VERDICT_BLURB)[v.verdict] ?? '';
  const web = v.ref.ecosystem === 'web';
  const fix = v.suggestion?.name
    ? `<div class="fix">${web ? 'real site' : 'use instead'} → <code>${escapeHtml(v.suggestion.name)}</code>${v.suggestion.source ? ` · <a href="${escapeHtml(v.suggestion.source)}" target="_blank" rel="noopener">source</a>` : ''}</div>`
    : '';
  li.innerHTML = `
    <span class="stamp">${escapeHtml(v.verdict)}</span>
    <span class="eco">${escapeHtml(v.ref.ecosystem)}</span>
    <code class="pkg">${escapeHtml(web ? (v.ref.host || v.ref.name) : v.ref.name)}</code>
    <div class="why"><span class="blurb">${escapeHtml(blurb)}</span> ${sigs}${fix}</div>`;
}

export function initSeance({ fast = false } = {}) {
  const input = document.getElementById('seanceInput');
  const runBtn = document.getElementById('runBtn');
  const list = document.getElementById('verdicts');
  const exo = document.getElementById('exorcism');
  const readout = document.getElementById('seanceReadout');
  const status = document.getElementById('engineStatus');
  const chips = document.getElementById('chips');
  const meter = createMeter(document.getElementById('seanceMeter'), { reduced: prefersReduced(), onTick: (s) => tick(s) });
  let running = false;

  for (const p of PRESETS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip';
    b.innerHTML = `<span class="tag">${escapeHtml(p.tag)}</span>${escapeHtml(p.label)}`;
    b.addEventListener('click', () => {
      input.value = p.text;
      run();
    });
    chips.appendChild(b);
  }

  loadCore().then((core) => {
    if (core) {
      status.textContent = 'engine: core/ loaded · same code as the Kiro hook';
      status.className = 'engine-status ok';
    } else {
      status.textContent = 'engine: core/ not found (serve the repo root)';
      status.className = 'engine-status bad';
    }
  });

  async function run() {
    if (running) return;
    const text = input.value;
    const core = await loadCore();
    if (!core) return;
    const registry = await getRegistry();
    running = true;
    runBtn.disabled = true;
    exo.hidden = true;
    list.innerHTML = '';
    let refs = [];
    try {
      refs = extract(core, text);
    } catch (err) {
      console.error(err);
    }
    try {
      refs = refs.concat(extractLinks(core, text));
    } catch (err) {
      console.error(err);
    }
    if (!refs.length) {
      meter.calm('NOTHING TO JUDGE');
      readout.textContent = 'no install commands or packages found';
      running = false;
      runBtn.disabled = false;
      return;
    }
    const nLinks = refs.filter((r) => r.ecosystem === 'web').length;
    const nPkgs = refs.length - nLinks;
    readout.textContent = `${[nPkgs ? `${nPkgs} package${nPkgs > 1 ? 's' : ''}` : '', nLinks ? `${nLinks} link${nLinks > 1 ? 's' : ''}` : ''].filter(Boolean).join(' + ')} · querying registries`;
    meter.scan(true, 'LISTENING…');
    const rows = refs.map((ref) => {
      const li = document.createElement('li');
      li.className = 'vrow pending';
      li.innerHTML = rowHtml(ref);
      list.appendChild(li);
      return li;
    });

    // keep the console, the meter and the verdicts on screen together (matters at 1280x720)
    const last = rows[rows.length - 1].getBoundingClientRect();
    if (last.bottom > window.innerHeight - 20) {
      const grid = document.querySelector('.seance-grid').getBoundingClientRect();
      window.scrollTo({ top: window.scrollY + grid.top - 66, behavior: prefersReduced() ? 'auto' : 'smooth' });
    }
    const minDwell = fast ? 250 : 900;
    const started = performance.now();
    const results = await Promise.all(
      refs.map((ref) =>
        (ref.ecosystem === 'web' ? core.judgeLink(ref, { registry }) : core.judge(ref, { registry })).catch((err) => ({
          ref,
          verdict: 'UNKNOWN',
          score: 0,
          signals: [{ id: 'UNREACHABLE', detail: String(err?.message ?? err) }],
          suggestion: null,
          registry: null,
        })),
      ),
    );
    const wait = Math.max(0, minDwell - (performance.now() - started));
    await new Promise((r) => setTimeout(r, wait));

    // reveal one by one, worst last for drama
    const order = results.map((v, i) => ({ v, i })).sort((a, b) => severity(a.v.verdict) - severity(b.v.verdict));
    let worst = null;
    for (const { v, i } of order) {
      fillRow(rows[i], v);
      if (!worst || severity(v.verdict) > severity(worst.v.verdict)) worst = { v, i };
      if (isBlocking(v.verdict)) {
        meter.peg(v.verdict);
        wailFx({ intensity: v.verdict === 'PHANTOM' ? 1 : 0.8 });
        raiseGhost(rows[i], { label: v.verdict });
        await new Promise((r) => setTimeout(r, fast ? 400 : 1300));
      } else {
        if (v.verdict === 'ALIVE') settle();
        await new Promise((r) => setTimeout(r, fast ? 120 : 380));
      }
    }
    meter.scan(false);
    const blocked = results.filter((v) => isBlocking(v.verdict));
    if (blocked.length) {
      meter.peg(`${blocked.length} BLOCKED`);
      const fixes = blocked.map((v) => (v.suggestion?.name ? `<code>${escapeHtml(v.ref.ecosystem === 'web' ? (v.ref.host || v.ref.name) : v.ref.name)}</code> → <code>${escapeHtml(v.suggestion.name)}</code>` : `<code>${escapeHtml(v.ref.name)}</code> → <em>${v.ref.ecosystem === 'web' ? 'do not open' : 'no safe match; do not install'}</em>`)).join(' &nbsp;·&nbsp; ');
      const hasWeb = blocked.some((v) => v.ref.ecosystem === 'web');
      const hasPkg = blocked.some((v) => v.ref.ecosystem !== 'web');
      const where = hasWeb && hasPkg ? 'The browser extension stops the click and the copy; in Kiro the install is blocked before the shell runs it.' : hasWeb ? 'With the browser extension, this click would be stopped before the page opened.' : 'In Kiro, this tool call would be blocked before the shell ran it. The agent is told:';
      exo.className = 'exorcism';
      exo.innerHTML = `<b>EXORCISM</b> &nbsp; ${where} ${fixes}`;
      exo.hidden = false;
      readout.textContent = `${blocked.length} of ${results.length} would be stopped`;
    } else if (results.some((v) => v.verdict === 'RESTLESS' || v.verdict === 'UNKNOWN')) {
      meter.restless('RESTLESS');
      exo.className = 'exorcism';
      exo.innerHTML = `<b>WARNING</b> &nbsp; Allowed, but the agent is told what looked off.`;
      exo.hidden = false;
      readout.textContent = `${results.length} checked · warnings only`;
    } else {
      meter.calm('CALM');
      exo.className = 'exorcism clean';
      exo.innerHTML = `<b>CALM</b> &nbsp; Everything checked is real and established. Banshee stays silent.`;
      exo.hidden = false;
      readout.textContent = `${results.length} checked · all real`;
    }
    running = false;
    runBtn.disabled = false;
  }

  runBtn.addEventListener('click', run);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      run();
    }
  });

  /** Types text into the console like a person, then runs it. */
  async function autoType(text, { speed = 38 } = {}) {
    input.value = '';
    input.focus({ preventScroll: true });
    for (const ch of text) {
      input.value += ch;
      await new Promise((r) => setTimeout(r, fast ? 6 : speed + Math.random() * 30));
    }
    await new Promise((r) => setTimeout(r, fast ? 100 : 450));
    return run();
  }

  return { run, autoType, meter };
}
