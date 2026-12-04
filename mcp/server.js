// Banshee MCP server: newline-delimited JSON-RPC 2.0 over stdio.
// stdout carries protocol messages only. All logs go to stderr.
import { readFileSync } from 'node:fs';
import {
  createRegistry,
  createFixtureRegistry,
  inspectText,
  inspectTextLinks,
  formatLinkWarning,
  judgeAll,
  normalizeName,
  worstVerdict,
  formatBlockMessage,
  formatWarnMessage,
  formatTable,
} from '../core/index.js';

const DEFAULT_PROTOCOL = '2025-06-18';
const MAX_NAMES = 50;
const MAX_TEXT = 100000;

const TOOLS = [
  {
    name: 'inspect_packages',
    description:
      'Check whether package names exist and are safe to install. Returns a verdict per package: ALIVE, UNKNOWN, RESTLESS, POSSESSED (likely slopsquat) or PHANTOM (does not exist). Call this before running an install command for a package you are not certain about.',
    inputSchema: {
      type: 'object',
      properties: {
        ecosystem: { type: 'string', enum: ['npm', 'pypi'] },
        names: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: MAX_NAMES },
      },
      required: ['ecosystem', 'names'],
      additionalProperties: false,
    },
  },
  {
    name: 'scan_text',
    description:
      'Find install commands (npm, pnpm, yarn, bun, pip, uv, poetry, pipx) in free text such as an AI answer or README, and check every package they install.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', maxLength: MAX_TEXT },
      },
      required: ['text'],
      additionalProperties: false,
    },
  },
  {
    name: 'inspect_links',
    description:
      'Check web links for look-alike, unregistered or newly registered domains before you tell the user to open them or before you fetch from them. Give the text of an answer, a list of URLs, or both. Returns a verdict per domain (ALIVE, UNKNOWN, RESTLESS, POSSESSED, PHANTOM) and a one-line explanation, with the official site when the link imitates a known brand. Checks at most 20 domains.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', maxLength: MAX_TEXT },
        urls: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: MAX_NAMES },
      },
      additionalProperties: false,
    },
  },
];

function packageVersion() {
  try {
    return JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

function log(...args) {
  process.stderr.write(`banshee-mcp: ${args.join(' ')}\n`);
}

/** Registry from BANSHEE_REGISTRY_FIXTURE when set (tests, offline demos), else the live one. */
function defaultRegistry() {
  const file = process.env.BANSHEE_REGISTRY_FIXTURE;
  if (file) return createFixtureRegistry(JSON.parse(readFileSync(file, 'utf8')));
  return createRegistry();
}

const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
const rpcResult = (id, result) => ({ jsonrpc: '2.0', id, result });
const toolError = (message) => ({ content: [{ type: 'text', text: message }], isError: true });

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function renderResult(verdicts) {
  const worst = worstVerdict(verdicts.map((v) => v.verdict));
  if (verdicts.length === 0) {
    return { content: [{ type: 'text', text: 'No package installs found.' }], structuredContent: { worst, results: [] }, isError: false };
  }
  const blocking = verdicts.some((v) => v.verdict === 'PHANTOM' || v.verdict === 'POSSESSED');
  const message = blocking ? formatBlockMessage(verdicts) : formatWarnMessage(verdicts);
  const text = [formatTable(verdicts), message].filter(Boolean).join('\n\n');
  return { content: [{ type: 'text', text }], structuredContent: { worst, results: verdicts }, isError: false };
}

async function callInspectPackages(args, deps) {
  if (!isPlainObject(args)) return toolError('arguments must be an object with "ecosystem" and "names".');
  const { ecosystem, names } = args;
  if (ecosystem !== 'npm' && ecosystem !== 'pypi') return toolError('"ecosystem" must be "npm" or "pypi".');
  if (!Array.isArray(names) || names.length < 1 || names.length > MAX_NAMES || names.some((n) => typeof n !== 'string')) {
    return toolError(`"names" must be an array of 1 to ${MAX_NAMES} strings.`);
  }
  const refs = [];
  const invalid = [];
  for (const raw of names) {
    const name = normalizeName(ecosystem, raw);
    if (!name) invalid.push(raw);
    else refs.push({ ecosystem, name, raw, source: 'text', origin: 'mcp:inspect_packages' });
  }
  if (invalid.length) {
    return toolError(`Not a valid ${ecosystem} package name: ${invalid.map((n) => JSON.stringify(n)).join(', ')}.`);
  }
  return renderResult(await judgeAll(refs, deps));
}

async function callScanText(args, deps) {
  if (!isPlainObject(args) || typeof args.text !== 'string') return toolError('arguments must be an object with a string "text".');
  if (args.text.length > MAX_TEXT) return toolError(`"text" is longer than ${MAX_TEXT} characters.`);
  return renderResult(await inspectText(args.text, deps));
}

async function callInspectLinks(args, deps) {
  if (!isPlainObject(args)) return toolError('arguments must be an object with "text", "urls", or both.');
  const { text, urls } = args;
  if (text !== undefined && typeof text !== 'string') return toolError('"text" must be a string.');
  if (typeof text === 'string' && text.length > MAX_TEXT) return toolError(`"text" is longer than ${MAX_TEXT} characters.`);
  if (urls !== undefined && (!Array.isArray(urls) || urls.length < 1 || urls.length > MAX_NAMES || urls.some((u) => typeof u !== 'string'))) {
    return toolError(`"urls" must be an array of 1 to ${MAX_NAMES} strings.`);
  }
  if (text === undefined && urls === undefined) return toolError('give "text", "urls", or both.');
  const { groups, skipped, invalid } = await inspectTextLinks({ text, urls }, deps);
  const links = groups.map((g) => ({
    url: g.urls[0].url,
    host: g.host,
    verdict: g.verdict.verdict,
    line: formatLinkWarning(g.verdict) || `ALIVE ${g.host}`,
  }));
  for (const url of invalid) links.push({ url, host: '', verdict: 'UNKNOWN', line: `UNKNOWN ${url.slice(0, 80)}: is not a valid web link.` });
  const lines = links.map((l) => l.line);
  if (skipped) lines.push(`${skipped} more domain${skipped === 1 ? '' : 's'} not checked (the limit is 20).`);
  const worst = worstVerdict(links.map((l) => l.verdict));
  return {
    content: [{ type: 'text', text: lines.length ? lines.join('\n') : 'No web links found.' }],
    structuredContent: { worst, links, skipped },
    isError: false,
  };
}

/** Tool name -> handler. */
const HANDLERS = new Map([
  ['inspect_packages', callInspectPackages],
  ['scan_text', callScanText],
  ['inspect_links', callInspectLinks],
]);

/**
 * Start the MCP server. Resolves when the input stream ends and in-flight requests are done.
 * @param {{ stdin?: NodeJS.ReadableStream, stdout?: NodeJS.WritableStream, registry?: object }} [opts]
 */
export function startMcp({ stdin = process.stdin, stdout = process.stdout, registry } = {}) {
  let deps = null;
  const getDeps = () => (deps ??= { registry: registry ?? defaultRegistry() });
  const version = packageVersion();

  const send = (msg) => stdout.write(JSON.stringify(msg) + '\n');

  async function handleRequest(msg) {
    const { id, method, params } = msg;
    const isNotification = !('id' in msg);
    if (isNotification) return null;
    switch (method) {
      case 'initialize':
        return rpcResult(id, {
          protocolVersion: (isPlainObject(params) && params.protocolVersion) || DEFAULT_PROTOCOL,
          capabilities: { tools: {} },
          serverInfo: { name: 'banshee', version },
        });
      case 'ping':
        return rpcResult(id, {});
      case 'tools/list':
        return rpcResult(id, { tools: TOOLS });
      case 'tools/call': {
        const tool = isPlainObject(params) ? TOOLS.find((t) => t.name === params.name) : undefined;
        if (!tool) return rpcError(id, -32602, `Unknown tool: ${isPlainObject(params) ? String(params.name) : 'missing params'}`);
        try {
          const run = HANDLERS.get(tool.name);
          if (!run) return rpcError(id, -32602, `Unknown tool: ${tool.name}`);
          return rpcResult(id, await run(params.arguments ?? {}, getDeps()));
        } catch (err) {
          log('tool failed:', err?.message ?? err);
          return rpcResult(id, toolError(`banshee could not complete the check: ${err?.message ?? err}`));
        }
      }
      default:
        return rpcError(id, -32601, `Method not found: ${method}`);
    }
  }

  async function handleLine(line) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      send(rpcError(null, -32700, 'Parse error'));
      return;
    }
    if (!isPlainObject(msg) || typeof msg.method !== 'string') {
      // A response or malformed message. Responses to us are ignored (we send no requests).
      if (isPlainObject(msg) && ('result' in msg || 'error' in msg)) return;
      send(rpcError(isPlainObject(msg) && 'id' in msg ? msg.id : null, -32600, 'Invalid Request'));
      return;
    }
    try {
      const reply = await handleRequest(msg);
      if (reply) send(reply);
    } catch (err) {
      log('internal error:', err?.message ?? err);
      if ('id' in msg) send(rpcError(msg.id, -32603, 'Internal error'));
    }
  }

  return new Promise((resolve) => {
    const pending = new Set();
    let buf = '';
    let ended = false;
    const dispatch = (line) => {
      if (!line.trim()) return;
      const p = handleLine(line).finally(() => {
        pending.delete(p);
        if (ended && pending.size === 0) resolve();
      });
      pending.add(p);
    };
    stdin.setEncoding?.('utf8');
    stdin.on('data', (chunk) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        dispatch(buf.slice(0, i));
        buf = buf.slice(i + 1);
      }
    });
    stdin.on('end', () => {
      dispatch(buf);
      buf = '';
      ended = true;
      if (pending.size === 0) resolve();
    });
    stdin.on('error', (err) => {
      log('stdin error:', err.message);
      ended = true;
      if (pending.size === 0) resolve();
    });
  });
}
