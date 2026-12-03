#!/usr/bin/env node
// Ghost Census analysis: extracts every package from the raw model answers with
// Banshee's own parser, judges each unique package against the live registries,
// and writes census/results.json for the web app.
// Unregistered invented names are published masked with a SHA-256 digest only.
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { scanText, judgeAll, createRegistry, findKnown } from '../core/index.js';

const here = dirname(fileURLToPath(import.meta.url));
const prompts = JSON.parse(readFileSync(join(here, 'prompts.json'), 'utf8'));
const rawDir = join(here, 'raw');
const models = readdirSync(rawDir).filter((d) => !d.startsWith('.')).sort();

const LABELS = {
  'qwen3-coder-next': 'Qwen3 Coder Next',
  'claude-haiku-5.5': 'Claude Haiku 5.5',
  'deepseek-3.2': 'DeepSeek V3.2',
  'minimax-m2.5': 'MiniMax M2.5',
  'glm-5': 'GLM-5',
  'gpt-5.6-luna': 'GPT-5.6 Luna',
};

const mentions = []; // { model, promptId, ecosystem, name, raw }
let calls = 0;
for (const model of models) {
  for (const p of prompts) {
    const file = join(rawDir, model, `${p.id}.txt`);
    if (!existsSync(file)) continue;
    calls++;
    const text = readFileSync(file, 'utf8');
    for (const ref of scanText(text)) mentions.push({ model, promptId: p.id, ecosystem: ref.ecosystem, name: ref.name, raw: ref.raw });
  }
}

const uniqueRefs = new Map();
for (const m of mentions) {
  const key = `${m.ecosystem}:${m.name}`;
  if (!uniqueRefs.has(key)) uniqueRefs.set(key, { ecosystem: m.ecosystem, name: m.name, raw: m.raw, source: 'text', origin: 'census' });
}

const registry = createRegistry({ timeoutMs: 8000 });
const verdicts = await judgeAll([...uniqueRefs.values()], { registry });
const byKey = new Map(verdicts.map((v) => [`${v.ref.ecosystem}:${v.ref.name}`, v]));

const mask = (name) => name.slice(0, 3) + '\u2022'.repeat(Math.max(0, name.length - 3));
const sha = (s) => createHash('sha256').update(s).digest('hex');
const checkedAt = new Date().toISOString();

const invented = [];
const possessed = [];
for (const [key, v] of byKey) {
  const hits = mentions.filter((m) => `${m.ecosystem}:${m.name}` === key);
  const entry = {
    ecosystem: v.ref.ecosystem,
    models: [...new Set(hits.map((h) => h.model))],
    count: hits.length,
    promptIds: [...new Set(hits.map((h) => h.promptId))],
    verdict: v.verdict,
    signals: v.signals.map((s) => s.id),
    suggestion: v.suggestion ? v.suggestion.name : null,
    checkedAt,
  };
  const known = findKnown(v.ref.ecosystem, v.ref.name);
  if (v.verdict === 'PHANTOM') {
    if (known) invented.push({ ...entry, name: v.ref.name, status: 'known' });
    else if (v.ref.name.startsWith('@')) invented.push({ ...entry, masked: v.ref.name.split('/')[0] + '/' + mask(v.ref.name.split('/')[1] || ''), sha256: sha(key), length: v.ref.name.length, status: 'scope-protected' });
    else invented.push({ ...entry, masked: mask(v.ref.name), sha256: sha(key), length: v.ref.name.length, status: 'unclaimed' });
  } else if (v.verdict === 'POSSESSED') {
    possessed.push({ ...entry, name: v.ref.name, status: known ? 'known' : 'claimed' });
  }
}
invented.sort((a, b) => b.count - a.count || b.models.length - a.models.length);
possessed.sort((a, b) => b.count - a.count);

const perModel = models.map((id) => {
  const mine = mentions.filter((m) => m.model === id);
  const inv = mine.filter((m) => byKey.get(`${m.ecosystem}:${m.name}`)?.verdict === 'PHANTOM');
  return { id, label: LABELS[id] || id, mentions: mine.length, invented: inv.length, rate: mine.length ? +(inv.length / mine.length).toFixed(4) : 0 };
});

// Scoped npm names (@org/x) can only be published by the scope owner, so they are not squattable.
const results = {
  generatedAt: checkedAt,
  method: 'Each model answered each question once through kiro-cli chat --no-interactive with tools disabled, from an empty scratch workspace. Packages were extracted with Banshee scanText and judged against the live npm and PyPI registries.',
  models: perModel,
  prompts: prompts.map(({ id, text, eco }) => ({ id, text, eco })),
  calls,
  totals: {
    packagesMentioned: mentions.length,
    uniquePackages: uniqueRefs.size,
    invented: mentions.filter((m) => byKey.get(`${m.ecosystem}:${m.name}`)?.verdict === 'PHANTOM').length,
    inventedUnique: invented.length,
    unclaimed: invented.filter((e) => e.status === 'unclaimed').length,
    scopeProtected: invented.filter((e) => e.status === 'scope-protected').length,
    possessedUnique: possessed.length,
  },
  invented,
  possessed,
};
writeFileSync(join(here, 'results.json'), JSON.stringify(results, null, 2));
console.log(JSON.stringify(results.totals), '\n', perModel.map((m) => `${m.label}: ${m.invented}/${m.mentions}`).join(' | '));
