#!/usr/bin/env node
// Copies the isomorphic engine (core/) into extension/core/ so the extension is self-contained
// and can be loaded unpacked from the repository. Run after any change under core/.
import { cpSync, rmSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'core');
const dst = join(root, 'extension', 'core');
rmSync(dst, { recursive: true, force: true });
mkdirSync(dst, { recursive: true });
let n = 0;
function copy(dir, out) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) { mkdirSync(join(out, name), { recursive: true }); copy(p, join(out, name)); }
    else if (name.endsWith('.js')) { cpSync(p, join(out, name)); n++; }
  }
}
copy(src, dst);
console.log(`copied ${n} engine files into extension/core/`);
