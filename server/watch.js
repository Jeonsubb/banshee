// Banshee watch server: receives verdict events from the hook (POST /event) and relays them
// to the web app over Server-Sent Events (GET /events). Standalone: does not import core/.
import http from 'node:http';
import { promises as fs, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_BODY = 64 * 1024;
const KEEP = 200;
const REPLAY = 20;
const LOCAL_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

/**
 * @param {{ port?: number, host?: string, root?: string, allowedOrigins?: string[], keepaliveMs?: number,
 *   exit?: (code: number) => void }} [opts]
 * `allowedOrigins` adds exact origins to the built-in list. `keepaliveMs` and `exit` exist for tests.
 * @returns {Promise<{ server: http.Server, port: number, host: string, url: string, close: () => Promise<void> }>}
 */
export function startWatch({
  port = 4666,
  host = '127.0.0.1',
  root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'),
  allowedOrigins = [],
  keepaliveMs = 15000,
  exit = (code) => process.exit(code),
} = {}) {
  const extraOrigins = new Set([
    'https://jeonsubb.github.io',
    ...allowedOrigins,
    ...(process.env.BANSHEE_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
  ]);
  const originAllowed = (origin) => LOCAL_ORIGIN.test(origin) || extraOrigins.has(origin);

  let rootReal = path.resolve(root);
  try {
    rootReal = realpathSync(rootReal);
  } catch {
    /* a missing root just yields 404s */
  }

  /** @type {Array<object>} */
  const recent = [];
  let nextId = 1;
  /** @type {Set<http.ServerResponse>} */
  const clients = new Set();

  const sse = (ev) => `id: ${ev.id}\nevent: verdict\ndata: ${JSON.stringify(ev)}\n\n`;

  function broadcast(ev) {
    const msg = sse(ev);
    for (const res of clients) res.write(msg);
  }

  function cors(req, res) {
    const origin = req.headers.origin;
    if (origin && originAllowed(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }
  }

  function send(res, status, body, headers = {}) {
    res.writeHead(status, { 'Cache-Control': 'no-store', ...headers });
    res.end(body);
  }

  const sendJson = (res, status, obj) =>
    send(res, status, JSON.stringify(obj), { 'Content-Type': 'application/json; charset=utf-8' });

  function readBody(req) {
    return new Promise((resolve, reject) => {
      const declared = Number(req.headers['content-length']);
      if (declared > MAX_BODY) return reject(Object.assign(new Error('too large'), { status: 413 }));
      const chunks = [];
      let size = 0;
      req.on('data', (c) => {
        size += c.length;
        if (size > MAX_BODY) {
          chunks.length = 0;
          reject(Object.assign(new Error('too large'), { status: 413 }));
          req.resume();
          return;
        }
        chunks.push(c);
      });
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });
  }

  async function handleEvent(req, res) {
    const origin = req.headers.origin;
    if (origin !== undefined && !originAllowed(origin)) return sendJson(res, 403, { error: 'origin not allowed' });
    let text;
    try {
      text = await readBody(req);
    } catch (err) {
      return sendJson(res, err.status ?? 400, { error: err.status === 413 ? 'body too large' : 'unreadable body' });
    }
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      return sendJson(res, 400, { error: 'invalid JSON' });
    }
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      return sendJson(res, 400, { error: 'event must be a JSON object' });
    }
    const ev = { ...body, id: nextId++ };
    recent.push(ev);
    if (recent.length > KEEP) recent.splice(0, recent.length - KEEP);
    broadcast(ev);
    sendJson(res, 202, { id: ev.id });
  }

  function handleStream(req, res) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(': connected\n\n');
    for (const ev of recent.slice(-REPLAY)) res.write(sse(ev));
    clients.add(res);
    req.on('close', () => clients.delete(res));
  }

  async function handleStatic(req, res, pathname) {
    let rel;
    try {
      rel = decodeURIComponent(pathname);
    } catch {
      return send(res, 400, 'bad request');
    }
    if (rel.includes('\0') || rel.split(/[\\/]/).some((seg) => seg.startsWith('.'))) return send(res, 404, 'not found');
    let file = path.resolve(rootReal, '.' + rel);
    const inside = (p) => p === rootReal || p.startsWith(rootReal + path.sep);
    if (!inside(file)) return send(res, 404, 'not found');
    try {
      let real = await fs.realpath(file);
      if (!inside(real)) return send(res, 404, 'not found');
      let st = await fs.stat(real);
      if (st.isDirectory()) {
        if (!pathname.endsWith('/')) return send(res, 302, '', { Location: pathname + '/' });
        file = path.join(real, 'index.html');
        real = await fs.realpath(file);
        if (!inside(real)) return send(res, 404, 'not found');
        st = await fs.stat(real);
      }
      if (!st.isFile()) return send(res, 404, 'not found');
      const type = MIME[path.extname(real).toLowerCase()] ?? 'application/octet-stream';
      const headers = { 'Content-Type': type, 'Content-Length': st.size, 'Cache-Control': 'no-cache' };
      if (req.method === 'HEAD') return send(res, 200, '', headers);
      return send(res, 200, await fs.readFile(real), headers);
    } catch {
      return send(res, 404, 'not found');
    }
  }

  async function handler(req, res) {
    try {
      // DNS-rebinding guard: when bound to loopback, only loopback Host names are served.
      if (LOOPBACK_HOSTS.has(host)) {
        const hostname = String(req.headers.host ?? '').replace(/:\d+$/, '');
        if (!LOOPBACK_HOSTS.has(hostname)) return sendJson(res, 403, { error: 'host not allowed' });
      }
      cors(req, res);
      const url = new URL(req.url ?? '/', 'http://localhost');
      const { pathname } = url;

      if (req.method === 'OPTIONS') {
        const origin = req.headers.origin;
        if (origin && originAllowed(origin)) {
          res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
          res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-banshee-token');
          res.setHeader('Access-Control-Allow-Private-Network', 'true');
          res.setHeader('Access-Control-Max-Age', '600');
        }
        res.writeHead(204);
        return res.end();
      }
      if (pathname === '/event') {
        if (req.method !== 'POST') return sendJson(res, 405, { error: 'use POST' });
        return await handleEvent(req, res);
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'method not allowed' });
      if (pathname === '/events') return handleStream(req, res);
      if (pathname === '/api/recent') return sendJson(res, 200, recent);
      if (pathname === '/') return send(res, 302, '', { Location: '/web/' });
      return await handleStatic(req, res, pathname);
    } catch (err) {
      process.stderr.write(`banshee-watch: ${err?.stack ?? err}\n`);
      if (!res.headersSent) sendJson(res, 500, { error: 'internal error' });
      else res.end();
    }
  }

  const server = http.createServer(handler);
  const keepalive = setInterval(() => {
    for (const res of clients) res.write(': keepalive\n\n');
  }, keepaliveMs);
  keepalive.unref();

  return new Promise((resolve, reject) => {
    server.once('error', (err) => {
      clearInterval(keepalive);
      if (err.code === 'EADDRINUSE') {
        process.stderr.write(`banshee watch: port ${port} on ${host} is already in use. Pick another with --port.\n`);
        exit(1);
      }
      reject(err);
    });
    server.listen(port, host, () => {
      const addr = server.address();
      const boundPort = typeof addr === 'object' && addr ? addr.port : port;
      const urlHost = host.includes(':') ? `[${host}]` : host;
      resolve({
        server,
        port: boundPort,
        host,
        url: `http://${urlHost}:${boundPort}`,
        close: () =>
          new Promise((done) => {
            clearInterval(keepalive);
            for (const res of clients) res.end();
            clients.clear();
            server.close(() => done());
            server.closeAllConnections?.();
          }),
      });
    });
  });
}
