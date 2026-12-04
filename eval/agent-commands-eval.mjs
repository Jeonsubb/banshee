// End-to-end check of the agent hook on real install one-liners.
//   node eval/agent-commands-eval.mjs
// Each command is sent to runHook as a Kiro CLI execute_bash PreToolUse payload with the default config
// (mode block, failClosed off) and the live registries. Nothing is executed and no URL is fetched; the hook only
// parses the command and asks RDAP (and npm/PyPI for packages).
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runHook } from '../lib/hook.js';
import { createRegistry } from '../core/index.js';

const here = dirname(fileURLToPath(import.meta.url));
const corpus = JSON.parse(readFileSync(join(here, 'agent-commands.json'), 'utf8'));
const registry = createRegistry({ timeoutMs: 8000 });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function run(cmd) {
  const t = Date.now();
  const r = await runHook({ hook_event_name: 'PreToolUse', cwd: here, tool_name: 'execute_bash', tool_input: { command: cmd } }, { registry, config: {} });
  const ms = Date.now() - t;
  await sleep(300); // be gentle with rdap.org
  const links = (r.event?.results || []).filter((x) => x.ecosystem === 'web');
  return { cmd, blocked: r.exitCode === 2, warned: r.exitCode !== 2 && /banshee warning/.test(r.stderr || ''), ms, links: links.map((l) => `${l.verdict} ${l.name} [${l.signals.join(',')}]`), message: r.exitCode === 2 ? r.stderr : undefined };
}

const out = { generatedAt: new Date().toISOString(), official: [], lookalike: [] };
for (const c of corpus.official) out.official.push(await run(c));
for (const c of corpus.lookalike) out.lookalike.push(await run(c));
const sum = (arr) => ({ n: arr.length, blocked: arr.filter((x) => x.blocked).length, warned: arr.filter((x) => x.warned).length, medianMs: arr.map((x) => x.ms).sort((a, b) => a - b)[Math.floor(arr.length / 2)], maxMs: Math.max(...arr.map((x) => x.ms)) });
out.summary = { official: sum(out.official), lookalike: sum(out.lookalike) };
writeFileSync(join(here, 'agent-commands-results.json'), JSON.stringify(out, null, 2) + '\n');
console.log(JSON.stringify(out.summary, null, 1));
for (const x of [...out.official.filter((x) => x.blocked || x.warned), ...out.lookalike.filter((x) => !x.blocked)]) console.log((x.blocked ? 'BLOCK ' : x.warned ? 'WARN  ' : 'PASS  ') + x.cmd.slice(0, 90) + '  ' + x.links.join(' | '));
