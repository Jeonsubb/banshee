import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startWatch } from '../server/watch.js';

let tmp;
let root;
let watch;
let base;

before(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'banshee-watch-'));
  root = join(tmp, 'site');
  mkdirSync(join(root, 'web'), { recursive: true });
  writeFileSync(join(root, 'web', 'index.html'), '<h1>banshee</h1>');
  writeFileSync(join(root, 'web', 'app.js'), 'export {}');
  writeFileSync(join(root, 'web', 'data.json'), '{}');
  writeFileSync(join(root, '.secret'), 'nope');
  writeFileSync(join(tmp, 'outside.txt'), 'outside the root');
  symlinkSync(join(tmp, 'outside.txt'), join(root, 'web', 'link.txt'));
  watch = await startWatch({ port: 0, root, allowedOrigins: ['https://example.test'], keepaliveMs: 50 });
  base = `http://127.0.0.1:${watch.port}`;
});

after(async () => {
  await watch?.close();
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

const post = (body, headers = {}) =>
  fetch(`${base}/event`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

/** Raw request so the path and Host header are sent exactly as given. */
function raw(path, { method = 'GET', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: watch.port, path, method, headers }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (d) => (body += d));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

/** Open /events and collect parsed messages until `stop` is called. */
async function openStream(headers = {}) {
  const ctrl = new AbortController();
  const res = await fetch(`${base}/events`, { headers, signal: ctrl.signal });
  const messages = [];
  const comments = [];
  const waiters = [];
  const decoder = new TextDecoder();
  let buf = '';
  (async () => {
    try {
      for await (const chunk of res.body) {
        buf += decoder.decode(chunk, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          if (block.startsWith(':')) comments.push(block);
          else {
            const m = {};
            for (const line of block.split('\n')) {
              const j = line.indexOf(': ');
              m[line.slice(0, j)] = line.slice(j + 2);
            }
            messages.push(m);
          }
          for (const w of waiters.splice(0)) w();
        }
      }
    } catch {
      /* aborted */
    }
  })();
  const until = async (pred) => {
    const deadline = Date.now() + 5000;
    while (!pred()) {
      if (Date.now() > deadline) throw new Error('timeout waiting for SSE data');
      await new Promise((r) => {
        waiters.push(r);
        setTimeout(r, 50);
      });
    }
  };
  return { res, messages, comments, until, stop: () => ctrl.abort() };
}

test('POST /event is relayed on /events with id, event name and JSON data', async () => {
  const s = await openStream();
  try {
    assert.equal(s.res.status, 200);
    assert.match(s.res.headers.get('content-type'), /^text\/event-stream/);
    assert.match(s.res.headers.get('cache-control'), /no-cache/);

    const event = { type: 'verdict', tool: 'execute_bash', action: 'pip install huggingface-cli', blocked: true, results: [{ name: 'huggingface-cli', verdict: 'PHANTOM' }] };
    const r = await post(event);
    assert.equal(r.status, 202);
    const { id } = await r.json();

    await s.until(() => s.messages.some((m) => m.id === String(id)));
    const msg = s.messages.find((m) => m.id === String(id));
    assert.equal(msg.event, 'verdict');
    const data = JSON.parse(msg.data);
    assert.equal(data.action, event.action);
    assert.equal(data.blocked, true);
    assert.equal(data.id, id);
  } finally {
    s.stop();
  }
});

test('ids increase, /api/recent lists events, new clients get the last 20 replayed', async () => {
  const before = await (await fetch(`${base}/api/recent`)).json();
  const startId = (before.at(-1)?.id ?? 0) + 1;
  for (let i = 0; i < 25; i++) assert.equal((await post({ n: i })).status, 202);

  const recent = await (await fetch(`${base}/api/recent`)).json();
  assert.ok(Array.isArray(recent));
  assert.equal(recent.at(-1).id, startId + 24);
  assert.deepEqual(recent.slice(-25).map((e) => e.n), Array.from({ length: 25 }, (_, i) => i));

  const s = await openStream();
  try {
    await s.until(() => s.messages.length >= 20);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(s.messages.length, 20);
    assert.equal(s.messages[0].id, String(startId + 5));
    assert.equal(s.messages.at(-1).id, String(startId + 24));
  } finally {
    s.stop();
  }
});

test('only the last 200 events are kept', async () => {
  for (let i = 0; i < 210; i++) await post({ bulk: i });
  const recent = await (await fetch(`${base}/api/recent`)).json();
  assert.equal(recent.length, 200);
  assert.equal(recent.at(-1).bulk, 209);
});

test('keepalive comments are sent', async () => {
  const s = await openStream();
  try {
    await s.until(() => s.comments.some((c) => c.includes('keepalive')));
  } finally {
    s.stop();
  }
});

test('origin handling on POST /event', async () => {
  const evil = await post({ a: 1 }, { origin: 'https://evil.example' });
  assert.equal(evil.status, 403);
  assert.equal(evil.headers.get('access-control-allow-origin'), null);

  for (const origin of ['http://localhost:5173', 'http://127.0.0.1:8080', 'http://localhost', 'https://jeonsubb.github.io', 'https://example.test']) {
    const ok = await post({ a: 1 }, { origin });
    assert.equal(ok.status, 202, origin);
    assert.equal(ok.headers.get('access-control-allow-origin'), origin);
  }

  for (const origin of ['http://localhost.evil.example', 'https://localhost:3000', 'http://127.0.0.1.evil.example', 'null']) {
    assert.equal((await post({ a: 1 }, { origin })).status, 403, origin);
  }

  // No Origin header (the hook, curl): accepted.
  assert.equal((await post({ a: 1 })).status, 202);
});

test('CORS headers on /events and /api/recent only for allowed origins', async () => {
  const ok = await fetch(`${base}/api/recent`, { headers: { origin: 'http://localhost:3000' } });
  assert.equal(ok.headers.get('access-control-allow-origin'), 'http://localhost:3000');
  const evil = await fetch(`${base}/api/recent`, { headers: { origin: 'https://evil.example' } });
  assert.equal(evil.headers.get('access-control-allow-origin'), null);
});

test('OPTIONS preflight returns 204 with private network access', async () => {
  const ok = await fetch(`${base}/event`, {
    method: 'OPTIONS',
    headers: {
      origin: 'https://jeonsubb.github.io',
      'access-control-request-method': 'POST',
      'access-control-request-private-network': 'true',
    },
  });
  assert.equal(ok.status, 204);
  assert.equal(ok.headers.get('access-control-allow-origin'), 'https://jeonsubb.github.io');
  assert.equal(ok.headers.get('access-control-allow-private-network'), 'true');
  assert.match(ok.headers.get('access-control-allow-methods'), /POST/);

  const evil = await fetch(`${base}/event`, { method: 'OPTIONS', headers: { origin: 'https://evil.example' } });
  assert.equal(evil.status, 204);
  assert.equal(evil.headers.get('access-control-allow-origin'), null);
  assert.equal(evil.headers.get('access-control-allow-private-network'), null);
});

test('body validation: invalid JSON, non-object, oversized', async () => {
  assert.equal((await post('{nope')).status, 400);
  assert.equal((await post('[1]')).status, 400);
  assert.equal((await post('null')).status, 400);
  assert.equal((await post('"str"')).status, 400);

  const big = await post({ pad: 'x'.repeat(70 * 1024) });
  assert.equal(big.status, 413);

  const edge = await post({ pad: 'x'.repeat(60 * 1024) });
  assert.equal(edge.status, 202);
});

test('method and path routing', async () => {
  assert.equal((await fetch(`${base}/event`)).status, 405);
  assert.equal((await fetch(`${base}/nope.txt`)).status, 404);
  assert.equal((await fetch(`${base}/api/recent`, { method: 'POST', body: '{}' })).status, 405);
});

test('GET / redirects to /web/ and static files are served', async () => {
  const root302 = await fetch(`${base}/`, { redirect: 'manual' });
  assert.equal(root302.status, 302);
  assert.equal(root302.headers.get('location'), '/web/');

  const index = await fetch(`${base}/web/`);
  assert.equal(index.status, 200);
  assert.match(index.headers.get('content-type'), /^text\/html/);
  assert.equal(await index.text(), '<h1>banshee</h1>');

  const dir = await fetch(`${base}/web`, { redirect: 'manual' });
  assert.equal(dir.status, 302);
  assert.equal(dir.headers.get('location'), '/web/');

  const js = await fetch(`${base}/web/app.js?v=1`);
  assert.equal(js.status, 200);
  assert.match(js.headers.get('content-type'), /javascript/);

  const json = await fetch(`${base}/web/data.json`);
  assert.match(json.headers.get('content-type'), /application\/json/);
});

test('static serving cannot leave the root', async () => {
  for (const p of ['/web/../../outside.txt', '/../outside.txt', '/web/%2e%2e/%2e%2e/outside.txt', '/web/..%2f..%2foutside.txt', '/web/link.txt', '/.secret', '/web/%00']) {
    const res = await raw(p);
    assert.equal(res.status, 404, p);
    assert.doesNotMatch(res.body, /outside the root|nope/, p);
  }
});

test('requests with a foreign Host header are refused (DNS rebinding)', async () => {
  const res = await raw('/api/recent', { headers: { host: 'evil.example:80' } });
  assert.equal(res.status, 403);
  const ok = await raw('/api/recent', { headers: { host: `localhost:${watch.port}` } });
  assert.equal(ok.status, 200);
});

test('EADDRINUSE prints a message and exits 1', async () => {
  const codes = [];
  const origWrite = process.stderr.write;
  let written = '';
  process.stderr.write = (chunk, ...rest) => {
    written += chunk;
    return true;
  };
  try {
    await assert.rejects(startWatch({ port: watch.port, root, exit: (c) => codes.push(c) }), { code: 'EADDRINUSE' });
  } finally {
    process.stderr.write = origWrite;
  }
  assert.deepEqual(codes, [1]);
  assert.match(written, /already in use/);
});
