// Graveyard: the Ghost Census. One tombstone per package name a model invented.
// Registered (claimed) names are re-checked live; unregistered names are published masked
// (no name, only a SHA-256 digest) so this page is not a registration list for attackers.

import { getRegistry, loadCore } from './engine.js';
import { escapeHtml } from './fx.js';

const FALLBACK = {
  generatedAt: null,
  fallback: true,
  models: [],
  prompts: [],
  calls: 0,
  invented: [
    { ecosystem: 'pypi', name: 'huggingface-cli', models: ['research'], count: 1, status: 'known', note: 'Lasso Security 2024' },
    { ecosystem: 'npm', name: 'react-codeshift', models: ['research'], count: 1, status: 'known', note: 'Cloud Security Alliance 2026' },
    { ecosystem: 'npm', name: 'arangodb', models: ['research'], count: 1, status: 'known', note: 'Lanyado 2023' },
  ],
  totals: {},
};

function maskDisplay(entry) {
  if (entry.masked) {
    // keep the visible prefix, cap the dots so long names do not overflow the stone
    const m = entry.masked;
    const i = m.indexOf('\u2022');
    return i < 0 ? m : m.slice(0, i) + '\u2022'.repeat(Math.min(8, m.length - i));
  }
  const n = entry.name ?? '';
  return n.slice(0, 3) + '•'.repeat(Math.max(0, n.length - 3));
}

async function pool(items, limit, fn) {
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
}

export async function initGraveyard({ onCounts } = {}) {
  const stones = document.getElementById('stones');
  const note = document.getElementById('censusNote');
  const fModel = document.getElementById('fModel');
  const fEco = document.getElementById('fEco');
  const $ = (id) => document.getElementById(id);

  let data;
  try {
    const res = await fetch('../census/results.json', { cache: 'no-store' });
    if (!res.ok) throw new Error(String(res.status));
    data = await res.json();
  } catch {
    data = FALLBACK;
  }
  const models = data.models ?? [];
  const labelOf = new Map(models.map((m) => [m.id, m.label ?? m.id]));
  labelOf.set('research', 'published research');

  for (const m of models) {
    const o = document.createElement('option');
    o.value = m.id;
    o.textContent = m.label ?? m.id;
    fModel.appendChild(o);
  }

  const invented = (data.invented ?? []).slice().sort((a, b) => (b.count ?? 0) - (a.count ?? 0) || (b.models?.length ?? 0) - (a.models?.length ?? 0));
  const totals = data.totals ?? {};
  $('gModels').textContent = models.length ? String(models.length) : '—';
  $('gPrompts').textContent = data.prompts?.length ? String(data.prompts.length) : '—';
  $('gMentions').textContent = totals.packagesMentioned != null ? String(totals.packagesMentioned) : '—';
  $('gInvented').textContent = String(totals.inventedUnique ?? invented.length);

  const masked = invented.filter((e) => !e.name).length;
  if (data.fallback) {
    note.textContent = 'Census results not loaded here; showing the three documented cases from published research.';
  } else {
    const when = data.generatedAt ? new Date(data.generatedAt).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : '';
    note.innerHTML = `${data.calls ?? '—'} model calls through <code>kiro-cli chat --no-interactive</code>${when ? `, run ${escapeHtml(when)}` : ''}. ${
      masked ? `${masked} names hidden on purpose: publishing them would hand attackers a registration list. SHA-256 shown so researchers can verify.` : ''
    }`;
  }

  // count unclaimed: masked entries are unclaimed as of the census; named ones are checked live
  let unclaimedNow = invented.filter((e) => !e.name && (e.status ?? 'unclaimed') === 'unclaimed').length;
  const report = () => {
    $('gUnclaimed').textContent = String(unclaimedNow);
    onCounts?.({ invented: totals.inventedUnique ?? invented.length, unclaimed: unclaimedNow });
  };
  report();

  const els = invented.map((e, idx) => {
    const d = document.createElement('div');
    d.className = `stone${e.status === 'known' ? ' known' : ''}`;
    d.style.animationDelay = `${Math.min(idx, 24) * 45}ms`;
    d.dataset.eco = e.ecosystem;
    d.dataset.models = (e.models ?? []).join(' ');
    const by = (e.models ?? []).map((m) => labelOf.get(m) ?? m).join(', ');
    const shown = e.name && (e.status === 'known' || e.status === 'claimed') ? e.name : maskDisplay(e);
    const len = e.length ?? (e.name ? e.name.length : null);
    const digest = e.sha256 ? `<div class="by" title="sha256 of the normalized name">sha256 ${escapeHtml(e.sha256.slice(0, 12))}…</div>` : '';
    d.innerHTML = `
      <div class="rip">R · I · P</div>
      <div class="nm" title="${e.name ? escapeHtml(e.name) : 'masked'}">${escapeHtml(shown)}</div>
      <div class="eco">${escapeHtml(e.ecosystem === 'pypi' ? 'PyPI' : 'npm')}${len ? ` · ${len} chars` : ''}</div>
      <div class="by">invented by ${escapeHtml(by || 'unknown')}${e.count > 1 ? ` · ${e.count}×` : ''}</div>
      ${digest}
      <div class="state checking">${e.name ? 'checking registry…' : e.status === 'scope-protected' ? 'SCOPE-PROTECTED: only the org can publish' : `UNCLAIMED as of ${escapeHtml((e.checkedAt ?? data.generatedAt ?? '').slice(0, 10))}`}</div>`;
    if (!e.name) d.querySelector('.state').className = e.status === 'scope-protected' ? 'state claimed' : 'state unclaimed';
    stones.appendChild(d);
    return d;
  });

  function applyFilter() {
    const m = fModel.value;
    const eco = fEco.value;
    for (const d of els) {
      const okM = !m || d.dataset.models.split(' ').includes(m);
      const okE = !eco || d.dataset.eco === eco;
      d.hidden = !(okM && okE);
    }
  }
  fModel.addEventListener('change', applyFilter);
  fEco.addEventListener('change', applyFilter);

  // live re-check for named entries
  const registry = await getRegistry();
  const core = await loadCore();
  if (!registry) return;
  const named = invented.map((e, i) => ({ e, i })).filter(({ e }) => e.name);
  await pool(named, 4, async ({ e, i }) => {
    const st = els[i].querySelector('.state');
    let info;
    try {
      const n = core?.normalizeName ? core.normalizeName(e.ecosystem, e.name) || e.name : e.name;
      info = await registry.lookup(e.ecosystem, n);
    } catch {
      info = { status: 'error' };
    }
    if (info.status === 'missing') {
      st.className = 'state unclaimed';
      st.textContent = 'UNCLAIMED right now';
      unclaimedNow += 1;
      report();
    } else if (info.status === 'found') {
      st.className = 'state claimed';
      const created = info.created ? ` ${info.created.slice(0, 10)}` : '';
      const desc = info.description && /placeholder|security|holding|reserved/i.test(info.description) ? 'placeholder' : 'claimed';
      st.textContent = `${desc.toUpperCase()} since${created}`;
    } else {
      st.className = 'state checking';
      st.textContent = 'registry unreachable';
    }
  });
}
