# Design: Banshee Guardian

Feature spec and evidence: `docs/designs/banshee.md` (v2, after Goldfish review). This file is the implementation contract. Everything here is decided; if something is not covered, choose the simplest behavior that keeps the agent unblocked and note it in a code comment.

## Constraints

- Node >= 18, ESM (`"type": "module"`), plain JavaScript with JSDoc types. Zero runtime dependencies. `fast-check` is the only dev dependency.
- `core/` must run unchanged in Node and in browsers: only `fetch`, `URL`, `AbortController`, `Map`, `Set`, `JSON`, regex. No `node:` imports in `core/`.
- Every async function in `core/` takes injectable dependencies (`fetch`, `now`) for deterministic tests.

## File map

```
core/names.js            normalizeName, isValidName, squash, damerauLevenshtein
core/parse-command.js    tokenize, splitCommands, parseSpec, extractFromCommand
core/parse-manifest.js   extractFromManifest, scanText, manifestKind
core/known.js            KNOWN, findKnown
core/popular/npm.js      export const NPM_TOP = [...]   (generated, rank order)
core/popular/pypi.js     export const PYPI_TOP = [...]  (generated, normalized, rank order)
core/popular/index.js    getPopular(ecosystem) -> { list, set, rank }
core/registry.js         createRegistry, createFixtureRegistry
core/judge.js            judge, judgeAll, nearestPopular, VERDICT_ORDER, worstVerdict
core/messages.js         formatBlockMessage, formatWarnMessage, formatTable
core/index.js            re-exports + inspectCommand, inspectText, inspectManifest
bin/banshee.js           CLI entry (check, scan, text, hook, watch, mcp)
lib/hook.js              runHook(payload, opts) -> { exitCode, stdout, stderr, event }
lib/config.js            loadConfig(cwd)
lib/disk-cache.js        file cache for registry results (Node only)
mcp/server.js            startMcp({ stdin, stdout })
server/watch.js          startWatch({ port, host, root, allowedOrigins })
scripts/build-popular.mjs  builds core/popular/*.js from scripts/ snapshots
test/*.test.js           node:test + fast-check
test/fixtures/           real Kiro CLI 3.8 PreToolUse payloads, registry fixture map
```

## Data shapes

```js
/** @typedef {'npm'|'pypi'} Ecosystem */
/** @typedef {{ ecosystem: Ecosystem, name: string, raw: string, source: 'command'|'manifest'|'text', origin: string, privateIndex?: boolean }} PackageRef */
/** @typedef {{ status: 'found'|'missing'|'error', exists: boolean|null, created: string|null, versions: number|null,
 *   latest: string|null, deprecated: boolean, description: string|null, weeklyDownloads: number|null, error?: string }} RegistryInfo */
/** @typedef {{ id: 'KNOWN_SLOPSQUAT'|'POPULAR'|'MISSING'|'NEWBORN'|'OBSCURE'|'LOOKALIKE'|'PLACEHOLDER'|'DEPRECATED'|'UNREACHABLE'|'PRIVATE_INDEX', detail: string }} Signal */
/** @typedef {{ ref: PackageRef, verdict: 'ALIVE'|'UNKNOWN'|'RESTLESS'|'POSSESSED'|'PHANTOM', score: number, signals: Signal[],
 *   suggestion: { name: string, reason: 'known'|'nearest', source?: string } | null, registry: RegistryInfo|null, checkedAt: string }} Verdict */
```

`VERDICT_ORDER = ['ALIVE','UNKNOWN','RESTLESS','POSSESSED','PHANTOM']`. `worstVerdict(verdicts)` returns the highest by this order, or `'ALIVE'` for an empty list.

## core/names.js

- `normalizeName(eco, name)`: trim, strip surrounding quotes. npm: lowercase. pypi: lowercase, replace `/[-_.]+/g` with `-`. Returns `''` when the result is not valid.
- `isValidName(eco, name)`: npm `^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$`, length <= 214. pypi `^[a-z0-9]([a-z0-9._-]*[a-z0-9])?$` (case-insensitive).
- `squash(name)`: lowercase, remove `-`, `_`, `.`.
- `damerauLevenshtein(a, b, max = Infinity)`: optimal string alignment distance. If the length difference exceeds `max`, or every cell of a row exceeds `max`, return `max + 1`.

## core/parse-command.js

- `tokenize(cmd)` -> `Array<{ t: 'word'|'op', v: string }>`. Rules: whitespace separates words; single quotes are literal; double quotes allow `\"`; backslash outside quotes escapes the next char; `\` + newline is removed; operators `&&`, `||`, `;`, `|`, `&`, `(`, `)`, newline become `op` tokens; `$(...)` and backticks are copied into the current word without parsing; an unterminated quote ends the word at end of input. Never throws.
- `splitCommands(tokens)` -> `string[][]` (words of each simple command, empty commands dropped).
- `parseSpec(eco, spec)` -> `string|null` (normalized name or null when skipped):
  - common skip: empty, starts with `.`, `/`, `~`, `-`, contains `://`, starts with `file:`, `link:`, `workspace:`, `git+`, `git:`, `github:`, `http`, ends with `.tgz`, `.tar.gz`, `.whl`, `.zip`.
  - npm: `alias@npm:real@range` -> `real`; scoped `@s/n@r` -> `@s/n`; unscoped `n@r` -> `n`; `user/repo` (contains `/`, not starting with `@`) -> skip.
  - pypi: drop everything after `;`; if the spec contains ` @ ` (PEP 508 direct reference) -> skip; drop `[extras]`; cut at the first of `===`, `==`, `>=`, `<=`, `~=`, `!=`, `<`, `>`, `=`, `@`, whitespace.
  - return `normalizeName(eco, name) || null`.
- `extractFromCommand(cmd, { readFile, cwd } = {})` -> `PackageRef[]`. `readFile(path) -> string|null` is synchronous and optional; relative paths resolve against `cwd` by the caller's reader. For each simple command:
  1. Drop leading `VAR=value` words, and wrappers `sudo` (plus its flags; `-u`/`-g` consume a value), `env`, `time`, `nohup`, `exec`, `command`, `noglob`.
  2. If the command is `bash|sh|zsh -c <string>` (or `-lc`), recurse into the string.
  3. Match (first word basename, so `/usr/bin/pip3` works; `pip3.12`, `python3.11` also match):
     - `npm` with verb in `install i in ins inst insta instal isnt isnta isntal isntall add` -> npm specs from positionals. `npm exec`/`npx` -> executor rules. `pnpm add|install|i`, `yarn add`, `bun add|install|i|a` -> specs. `pnpm dlx`, `yarn dlx`, `bunx` -> executor.
     - executor rules: `--package <p>`/`--package=<p>`/`-p <p>` are specs; flags skipped; the first positional is a spec and everything after it is its arguments (stop).
     - `pip`/`pip3`/`python -m pip`/`py -m pip`/`uv pip` with `install`; `uv add`; `poetry add`; `pipx install`; `uv tool install` -> pypi specs. `pipx run`, `uvx` -> pypi executor (first positional only; `--from <spec>` is a spec).
  4. Value flags (consume the next token unless written `--flag=value`): pip `-r --requirement -c --constraint -e --editable -i --index-url --extra-index-url -t --target -f --find-links --prefix --root --src --python-version --platform --implementation --abi --progress-bar --cache-dir --log --proxy --retries --timeout --trusted-host --report --python -p`(uv) ; npm `--registry --prefix -w --workspace --tag --cache --userconfig --omit --include --scope`. `--` ends flag parsing.
  5. `-r <file>` / `--requirement <file>`: when `readFile` returns content, add `extractFromManifest('requirements.txt', content)` refs with `origin` = the file path.
  6. If the command has `-i`, `--index-url`, `--extra-index-url`, or `--registry`, set `privateIndex: true` on its refs.
  7. `source: 'command'`, `origin`: the original full command string, `raw`: the spec token.
  - Duplicate `ecosystem:name` pairs are removed (first wins).

## core/parse-manifest.js

- `manifestKind(path)` -> `'package.json'|'requirements'|'pyproject'|null` by basename: `package.json`; `/^requirements.*\.(txt|in)$/` or `/\.txt$/` inside a `requirements/` dir; `pyproject.toml`.
- `extractFromManifest(path, content)` -> `PackageRef[]` (`source: 'manifest'`, `origin: path`). Invalid content -> `[]`.
  - package.json: the four dependency maps; skip values by `parseSpec` common skip rules applied to the value (paths, URLs, `workspace:` ...), and also values matching `^[\w.-]+\/[\w.-]+(#.*)?$` (GitHub shorthand); `npm:` alias values resolve to the real name.
  - requirements: strip ` #...` comments, skip empty lines and lines starting with `-`, `parseSpec('pypi', line)`.
  - pyproject: line-based. Track the current `[table]`. In `[project]`, read the `dependencies = [ ... ]` array (may span lines) and in `[project.optional-dependencies]` every array; collect quoted strings and `parseSpec` them. In `[tool.poetry.dependencies]` and `[tool.poetry.group.<g>.dependencies]` read `name = ...` keys except `python`.
- `scanText(text)` -> `PackageRef[]` (`source: 'text'`): split into lines; for each line take the line itself plus every inline code span (single backticks); strip leading `$ `, `> `, `% `, `# `; keep only candidates matching `/\b(npm|npx|pnpm|yarn|bunx?|pip3?|python3?|py|uvx?|poetry|pipx)\b/`; run `extractFromCommand`; dedupe.

## core/known.js

`KNOWN` is an array of `{ ecosystem, name, alternative, note, source }` (names normalized). Initial entries:

| eco | name | alternative | note | source |
| --- | --- | --- | --- | --- |
| pypi | huggingface-cli | huggingface_hub | Invented by LLMs. An empty package under this name got 30,000+ downloads in three months and was in an Alibaba README. | https://www.lasso.security/blog/ai-package-hallucinations |
| npm | react-codeshift | jscodeshift | Invented by LLMs; spread through 237 repositories via AI-generated agent skills. Now a placeholder. | https://labs.cloudsecurityalliance.org/research/csa-research-note-slopsquatting-ai-supply-chain-20260419 |
| npm | arangodb | arangojs | ChatGPT recommended this non-existent package; a researcher registered it to prove the attack. | https://www.theregister.com/2024/03/28/ai_bots_hallucinate_software_packages |

`findKnown(eco, name)` returns the entry or `null`. The census may append entries (generated file `core/known-census.js`, same shape, merged by `findKnown`).

## core/popular

`scripts/build-popular.mjs` reads the committed snapshots `scripts/top-pypi-packages.min.json` (hugovk/top-pypi-packages, `rows[].project`, 2026-12-01, 15,000 rows) and `scripts/npm-high-impact-top.js` (wooorm/npm-high-impact 1.13.0, `export const top`, 17,338 names) and writes `core/popular/npm.js` and `core/popular/pypi.js` as `export const NPM_TOP = [...]` / `export const PYPI_TOP = [...]` (one JSON string per line, rank order, PyPI names normalized). `getPopular(eco)` builds lazily and caches `{ list, set: Set, rank: Map<name, index> }`.

## core/registry.js

`createRegistry({ fetch = globalThis.fetch, timeoutMs = 2500, cache = new Map() } = {})` -> `{ lookup(eco, name): Promise<RegistryInfo> }`. Caches the promise per `eco:name` in `cache` (a Map-like with `get/set`).
- npm: `GET https://registry.npmjs.org/${name.replace('/', '%2f')}` with `Accept: application/json`.
  - 404 -> `{ status: 'missing', exists: false, ... nulls }`.
  - 200: if `versions` is empty or missing and `time.unpublished` exists -> missing. Else `created = time.created`, `versions = Object.keys(versions).length`, `latest = dist-tags.latest`, `deprecated = Boolean(versions[latest]?.deprecated)`, `description = description ?? versions[latest]?.description ?? null`. Then `GET https://api.npmjs.org/downloads/point/last-week/${name}`; `weeklyDownloads = body.downloads` or `null` on any failure.
  - other status, network error, abort, invalid JSON -> `{ status: 'error', exists: null, error }`.
- pypi: `GET https://pypi.org/pypi/${name}/json`.
  - 404 -> missing. 200: `created` = earliest `upload_time_iso_8601` over all files in `releases`; `versions` = count of releases with at least one file; `latest = info.version`; `description = info.summary`; `deprecated = false`; `weeklyDownloads = null`.
  - errors as above.
- `createFixtureRegistry(map)` -> same interface, returns `map['eco:name']` or `{ status: 'missing', ... }`. Used by tests and by the hook when `BANSHEE_REGISTRY_FIXTURE` points to a JSON file.

## core/judge.js

`judge(ref, { registry, now = Date.now() })` -> `Promise<Verdict>`:
1. `known = findKnown(ref.ecosystem, ref.name)`. If found: `info = await registry.lookup(...)`; verdict `PHANTOM` if `info.status === 'missing'` else `POSSESSED`; score 9; signals `[KNOWN_SLOPSQUAT: note]`; suggestion `{ name: known.alternative, reason: 'known', source: known.source }`.
2. If `getPopular(eco).set.has(name)`: `ALIVE`, score 0, signal `POPULAR: rank N`, registry null. No network.
3. `info = await registry.lookup(...)`.
   - `missing`: if `ref.privateIndex` -> `UNKNOWN` with `PRIVATE_INDEX`; else `PHANTOM`, score 9, signal `MISSING`, suggestion `nearestPopular`.
   - `error`: `UNKNOWN`, signal `UNREACHABLE: <error>`.
4. Signals for found packages:
   - NEWBORN +2: `created` within 30 days of `now`.
   - OBSCURE +1: npm `weeklyDownloads !== null && weeklyDownloads < 500`; pypi `versions !== null && versions <= 2`.
   - LOOKALIKE +2: `nearestPopular(eco, name)` is non-null.
   - PLACEHOLDER +3: description matches `/placeholder|security holding|prevent(s|ing)? dependency confusion|name is reserved|reserved (for|by)|do not use|malicious/i`.
   - DEPRECATED +1: npm `deprecated`.
   - score >= 3 -> `POSSESSED`; 1..2 -> `RESTLESS`; 0 -> `ALIVE`. Suggestion for `POSSESSED` = `nearestPopular` result (reason `nearest`) when present.
- `nearestPopular(eco, name)`: compare against `getPopular(eco).list.slice(0, 5000)`, skipping the identical name. Max distance: 0 if `name.length < 4`, 1 if `name.length <= 6`, else 2; also match when `squash(a) === squash(b)`. Return `{ name, distance, rank }` with the smallest distance, ties by rank; `null` if none.
- `judgeAll(refs, deps)`: dedupe by `eco:name`, run with concurrency 6, return verdicts in input order.

## core/messages.js

- `formatBlockMessage(verdicts)`:
```
BANSHEE BLOCKED THIS TOOL CALL. Nothing was installed.
- PHANTOM pypi:huggingface-cli: does not exist on PyPI. Known AI-invented name: an empty package under this name got 30,000+ downloads (Lasso Security). Use instead: huggingface_hub
- POSSESSED npm:left-padd: exists but looks like a slopsquat (NEWBORN, OBSCURE, LOOKALIKE of left-pad). Use instead: left-pad
Next step: rewrite the command with the suggested package. If you are sure the package is right, ask the user to add it to "allow" in .banshee.json.
```
  Wording rule: a `known` suggestion is written `Use instead: <name>`. A `nearest` suggestion is only lexically close, so it is written `Closest real package by name (verify it fits): <name>`. Every line names the cause (the signal ids and the known note), never just the verdict.
- `formatWarnMessage(verdicts)`: one line per RESTLESS/UNKNOWN verdict prefixed `banshee warning:`.
- `formatTable(verdicts)`: fixed-width columns `VERDICT  ECO   NAME  NOTE`.

## lib/hook.js

`runHook(payload, { registry, config, readFile, now })` -> `{ exitCode, stdout, stderr, event }`. Pure apart from injected functions; `bin/banshee.js hook` wires stdin, disk cache, and the event POST.
- Shell detection: `tool_input` has a string `command`, `cmd`, or `script` key (any tool name). Each is passed to `extractFromCommand` with `readFile` resolving against `payload.cwd`.
- Write detection: `tool_input.path` (or `file_path`, `filePath`) whose `manifestKind` is non-null. Full content from `text`, `content`, `file_text`; fragments from `new_str`, `newStr`, `new_string`. Full content: refs of new content minus refs of the current file on disk. Fragment: wrap and parse per kind (package.json: lines matching `/"([^"]+)"\s*:\s*"([^"]+)"/` -> name/value; requirements: lines; pyproject: quoted strings) minus refs on disk.
- Config guard: a write tool whose path basename is `.banshee.json` -> block with message `The agent may not edit .banshee.json. Ask the user.` (exit 2).
- Allowlist: drop refs whose normalized name is in `config.allow`.
- Decision: `blocking = verdicts in {PHANTOM, POSSESSED}` plus `UNKNOWN` when `config.failClosed`. If `config.mode === 'warn'`, never exit 2 (block text goes to stdout prefixed with `banshee warning:`).
- Output: blocking -> stderr `formatBlockMessage`, exit 2. Else warnings -> stdout `formatWarnMessage` (stderr gets the same text, because Kiro CLI may not surface PreToolUse stdout), exit 0. No refs -> exit 0 silently.
- `event` = `{ type: 'verdict', at, session: payload.session_id, tool: payload.tool_name, action: <redacted command string or "edit <basename>">, blocked: boolean, results: [{ ecosystem, name, verdict, signals: [ids], suggestion: name|null }] }`. Events are produced only when there was at least one ref. Redaction before the event leaves the process: env assignments whose name matches `/(TOKEN|KEY|SECRET|PASS|AUTH)/i` become `NAME=***`, `user:password@` in URLs becomes `***@`, and the action is cut to 300 chars.
- `bin/banshee.js hook`: read stdin to end (if stdin is a TTY or nothing arrives within 2 s -> exit 0); invalid JSON -> stdout `banshee warning: unreadable hook payload`, exit 0; uncaught error -> warning, exit 0 (exit 2 if `failClosed`). POST the event to `config.watchUrl` (default `http://127.0.0.1:4666/event`, env `BANSHEE_WATCH_URL`) with a 300 ms timeout, header `x-banshee-token` from env `BANSHEE_TOKEN` if set; ignore failures.

## lib/config.js

`loadConfig(cwd, { home })` reads the user-level `~/.config/banshee/config.json` (authoritative, the agent cannot reach it through the workspace) and then `<cwd>/.banshee.json`; `allow` lists are merged (entries may be `name` or `eco:name`), and `mode`/`failClosed` from the user-level file win; defaults `{ allow: [], mode: 'block', failClosed: false, watchUrl: 'http://127.0.0.1:4666/event' }`; invalid JSON -> defaults plus `warnings: ['invalid .banshee.json']`. Env `BANSHEE_MODE` overrides `mode`.

## lib/disk-cache.js

`createDiskCache({ file = join(os.tmpdir(), 'banshee-cache.json'), ttlMs = 3600_000 })` -> Map-like `{ get, set, flush }` storing settled RegistryInfo values (not promises) keyed `eco:name`; only `found`/`missing` are stored. `bin/banshee.js` wraps it so `registry.lookup` checks the disk cache first and flushes on exit. Corrupt file -> start empty.

## bin/banshee.js

Hand-rolled argv. `banshee <command> [args] [--json] [--port N] [--host H]`.
- `check <cmd...>`: args joined with spaces -> `inspectCommand`. `scan <file>`: `manifestKind` -> `inspectManifest`, else `inspectText`. `text`: stdin -> `inspectText`.
- Output: `formatTable` or JSON array of verdicts with `--json`. Exit 2 if any PHANTOM/POSSESSED, 0 otherwise, 1 for usage errors (unknown command prints help to stderr).
- `hook`, `watch`, `mcp` as described. `--help` prints usage, exit 0.
- `BANSHEE_REGISTRY_FIXTURE=<json file>` swaps in `createFixtureRegistry` (tests, offline demos).

## mcp/server.js

Newline-delimited JSON-RPC 2.0 over stdio; logs only to stderr.
- `initialize` -> `{ protocolVersion: params.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'banshee', version } }`.
- `ping` -> `{}`. Notifications (no `id`) -> no response.
- `tools/list` -> `inspect_packages` `{ ecosystem: { enum: ['npm','pypi'] }, names: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 50 } }` and `scan_text` `{ text: { type: 'string', maxLength: 100000 } }`.
- `tools/call` -> `{ content: [{ type: 'text', text: <table + block/warn message> }], structuredContent: { worst, results: <verdicts> }, isError: false }`; invalid arguments -> `{ content: [{type:'text', text: message}], isError: true }`; unknown tool -> JSON-RPC error `-32602`; unknown method -> `-32601`; unparsable line -> `-32700` with `id: null`.

## server/watch.js

`startWatch({ port = 4666, host = '127.0.0.1', root, allowedOrigins })`.
- Allowed origins: `http://localhost:*`, `http://127.0.0.1:*`, and `https://jeonsubb.github.io`, plus `BANSHEE_ORIGINS` (comma list). CORS headers are sent only for allowed origins; `Access-Control-Allow-Private-Network: true` on preflight.
- `OPTIONS *` -> 204. `POST /event`: rejected (403) when an `Origin` header is present and not allowed; body <= 64 KB JSON else 400/413; assign incrementing `id`, keep the last 200, broadcast; 202.
- `GET /events`: SSE (`text/event-stream`, no-cache), replay the last 20 events, then live; each message `id: <n>\nevent: verdict\ndata: <json>\n\n`; `: keepalive` every 15 s.
- `GET /api/recent` -> JSON array. `GET /` -> 302 to `/web/`. Other GETs serve static files under `root` (resolved path must stay inside `root`; MIME map for html, js, mjs, css, json, svg, png, ico, woff2); 404 otherwise.
- `EADDRINUSE` -> stderr message and exit 1.

## Tests (node:test)

- `test/names.test.js`: PBT: distance symmetric, `d(a,a)=0`, `d(a,b)=0` iff equal, `d <= max(len)`; `normalizeName` idempotent; `squash` idempotent.
- `test/parse-command.test.js`: table of examples (each command form in this file, chains, `bash -c`, wrappers, value flags, skipped specs, `-r` with a fake reader, private index). PBT: `extractFromCommand` never throws on arbitrary strings and every name satisfies `isValidName`; reordering boolean flags (`-U`, `-D`, `--save-dev`, `-g`, `-q`) does not change the result.
- `test/parse-manifest.test.js`: package.json/requirements/pyproject examples, `scanText` on an AI-style markdown answer.
- `test/judge.test.js`: fixture registry + fixed `now`: known, popular fast path, missing -> PHANTOM with suggestion, private index -> UNKNOWN, error -> UNKNOWN, NEWBORN+OBSCURE -> POSSESSED, PLACEHOLDER -> POSSESSED, single OBSCURE -> RESTLESS. PBT: for any score the verdict mapping is monotone.
- `test/hook.test.js`: `runHook` on the real Kiro CLI 3.8 fixtures (`test/fixtures/kiro-cli-3.8-pretooluse-*.json`) with commands swapped in; plus one end-to-end spawn of `bin/banshee.js hook` with `BANSHEE_REGISTRY_FIXTURE` asserting exit code 2 and stderr text.
- `test/mcp.test.js`: spawn `bin/banshee.js mcp` with the fixture registry, run initialize, tools/list, tools/call.
- `test/watch.test.js`: start on port 0, POST an event, read it from `/events`, check origin rejection.
