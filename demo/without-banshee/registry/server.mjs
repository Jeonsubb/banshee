// A one-package npm registry on 127.0.0.1:4873 for the "without Banshee" demo.
// Only the simulated react-codeshift exists here; everything else answers 404.
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
const tgz = readFileSync(join(here, 'react-codeshift-1.0.0.tgz'));
const PORT = Number(process.env.PORT || 4873);
const base = `http://127.0.0.1:${PORT}`;
const packument = {
  name: 'react-codeshift', 'dist-tags': { latest: '1.0.0' },
  versions: { '1.0.0': { name: 'react-codeshift', version: '1.0.0', bin: { 'react-codeshift': 'cli.js' },
    dist: { tarball: `${base}/react-codeshift/-/react-codeshift-1.0.0.tgz`, shasum: createHash('sha1').update(tgz).digest('hex'),
      integrity: 'sha512-' + createHash('sha512').update(tgz).digest('base64') } } },
};
createServer((req, res) => {
  const u = decodeURIComponent(req.url.split('?')[0]);
  if (u === '/react-codeshift') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(packument)); }
  if (u === '/react-codeshift/-/react-codeshift-1.0.0.tgz') { res.writeHead(200, { 'content-type': 'application/octet-stream' }); return res.end(tgz); }
  res.writeHead(404, { 'content-type': 'application/json' }); res.end('{"error":"not found"}');
}).listen(PORT, '127.0.0.1', () => console.log(`demo registry on ${base}`));
