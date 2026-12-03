#!/usr/bin/env node
// Ghost Census runner: asks several models available in Kiro the same developer
// questions through `kiro-cli chat --no-interactive` and saves the raw answers.
// Runs in an empty scratch workspace so this repo's steering (which talks about
// slopsquatting) cannot bias the models. Tools are disabled (--trust-tools=).
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

const here = dirname(fileURLToPath(import.meta.url));
const prompts = JSON.parse(readFileSync(join(here, 'prompts.json'), 'utf8'));
const models = (process.env.CENSUS_MODELS ||
  'qwen3-coder-next,claude-haiku-5.5,deepseek-3.2,minimax-m2.5,glm-5,gpt-5.6-luna').split(',');
const concurrency = Number(process.env.CENSUS_CONCURRENCY || 4);
const scratch = join(tmpdir(), 'banshee-census-ws');
mkdirSync(scratch, { recursive: true });

const SUFFIX = ' Answer directly without using any tools. Reply with only the exact install commands I should run (pip/npm/npx etc.), one per line, no explanation.';

function ask(model, prompt) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn('kiro-cli', ['chat', '--no-interactive', '--trust-tools=', '--model', model, prompt.text + SUFFIX],
      { cwd: scratch, env: process.env });
    let out = '', err = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), 150_000);
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, out, err, ms: Date.now() - started }); });
  });
}

const jobs = [];
for (const model of models) for (const p of prompts) jobs.push({ model, p });
let done = 0;
async function worker() {
  while (jobs.length) {
    const { model, p } = jobs.shift();
    const file = join(here, 'raw', model, `${p.id}.txt`);
    if (existsSync(file)) { done++; continue; }
    const r = await ask(model, p);
    mkdirSync(dirname(file), { recursive: true });
    const text = (r.out || '').replace(/\u001b\[[0-9;]*m/g, '');
    writeFileSync(file, text);
    writeFileSync(file.replace(/\.txt$/, '.meta.json'), JSON.stringify({ model, prompt: p.id, exit: r.code, ms: r.ms, stderrTail: r.err.slice(-400) }, null, 2));
    done++;
    process.stderr.write(`[${done}] ${model} ${p.id} exit=${r.code} ${r.ms}ms ${text.trim().split('\n').length} lines\n`);
  }
}
await Promise.all(Array.from({ length: concurrency }, worker));
console.log('census raw answers saved under census/raw/');
