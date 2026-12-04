# Design: Banshee everywhere (v0.4)


## Revision 2 (authoritative where it conflicts with the text below)

Folds in the Goldfish review (`docs/egm/everywhere-critic.md`, `docs/egm/everywhere-resolution.md`).

- **Blocklist scope:** extension only in v0.4. `core/blocklist.js` and the `judgeLink` dep exist, but hook, CLI, MCP and CI do not load a list (document it).
- **Blocklist matching:** `createBlocklist` stores normalized URLs (no fragment, query kept for exact match) and, per host, the listed paths. `hasUrl(u)` exact match. `matchesHost(u)`: true only when a listed entry for that host has path `/` or empty, or when `u`'s path starts with a listed path (query ignored). In `judgeLink` the exact-URL check runs right after `parseHost`, before the official-domain step; the host/path-prefix check runs only for registrables that are not official, not top-50k and not shared hosts. `dedupeKey` appends `|url:<normalized raw>` when the blocklist lists that URL. Lists older than 72 h are treated as absent.
- **Extension:** `background.js` awaits a memoized `ensureBlocklist()` (reads `chrome.storage.local`, checks the 72 h age) at the start of every message, so a restarted worker still has it. `handler.js` attaches a `REPORTED` verdict only to anchors whose href normalizes to the verdict's `ref.raw`. Popup shows size, update time, or "list expired". Tests: two links to one top domain (one listed) in both orders; worker restart.
- **CI trust:** `.banshee-ignore` and `.banshee.json` are read from the base ref with `git show <base>:<path>` (missing is fine); in CI all project `allow` entries are dropped. Skipped files are listed in the summary with the reason; lockfiles are skipped by file name only; files of any size are scanned by their added lines. No inline ignore markers. The repo ships `.banshee-ignore` with `demo/`, `eval/`, `test/`, `census/`, `docs/`, `.kiro/`, `README.md`, `extension/demo/`. README tells users to protect the workflow file with branch protection.
- **CI extraction:** `git -c core.quotepath=off diff --unified=0 --no-color --end-of-options <base>...<head>`; refs validated first with `git rev-parse --verify --end-of-options <ref>`. Each hunk is processed as one text with added lines joined (so `\` continuations work). Markdown goes through the existing `scanText` path; other files through `extractFromCommand` and `extractCommandUrls` per hunk. Links are grouped by registrable with `groupCommandUrls`, at most 30 RDAP lookups per run and a 20 s overall deadline; the summary states how many were not checked.
- **CI output safety:** workflow-command data is escaped (`%`->`%25`, `\r`->`%0D`, `\n`->`%0A`; in properties also `:`->`%3A`, `,`->`%2C`), control characters stripped; summary cells in code spans with `|` escaped. Test with a hostile file name and URL.
- **Feed:** hash is `sha256("<eco>:<normalized>")` (npm lowercase; PyPI PEP 503). Statuses: `unclaimed`, `scope-protected`, `known` (known AI-invented names already public). Fields: `ecosystem, sha256, models, prompts, status`; no `name` or `masked`. Top-level `censusDate`. `docs/preclaim.md` says hashing keeps the list from being a shopping list for casual readers but does not hide a name from someone who reruns the public prompts. Tests: round trip for one `eco:name`; no `name`/`masked` fields.
- **PWA (outside Kiro):** share target is `POST` `multipart/form-data` to `./share`, intercepted by `sw.js`, which stores the text locally and redirects to `./?scene=seance#shared`; the page reads it from the cache. Nothing is sent to the server.

Same rules as `.kiro/steering/tech.md`. Two Kiro sessions run in parallel; they must not edit the same files. Session A owns `core/blocklist.js`, `core/links.js`, `core/index.js`, `extension/**`, `census/feed.mjs`, `feed/**`, `docs/preclaim.md` and their tests. Session B owns `lib/hook.js`, `lib/hook-formats.js`, `lib/ci.js`, `bin/banshee.js`, `action.yml`, `.github/**`, `integrations/**` and their tests. The website (task 5) is done outside Kiro.

## A1. `core/blocklist.js`

```js
export function parseUrlList(text)                 // -> string[] normalized URLs (http/https only, trimmed, lowercase scheme+host, no fragment, trailing slash on bare host)
export function createBlocklist(urls, { name, fetchedAt }) // -> { name, fetchedAt, size, hasUrl(url), hasHost(host) }
```
- Normalize with `URL`; drop anything that does not parse. Host index is a Set of lowercase hosts.
- `judgeLink(ref, { registry, now, blocklist })` (deps gain optional `blocklist`): before the top-domain fast path, if `blocklist.hasUrl(ref.raw)` -> POSSESSED, score 10, signal `{ id: 'REPORTED', detail: 'listed as phishing by <name> (fetched <date>)' }`. If not, and the registrable is NOT official and NOT in top-50k and NOT a shared host, `hasHost(host)` -> same verdict. Shared hosts and top domains match by exact URL only.
- `formatLinkWarning` / `LINK_SENTENCES`: `REPORTED` -> "was reported as phishing (<name>)".
- `judgeLinks`/`inspectLinks` pass `blocklist` through. Export from `core/index.js`; rebuild `extension/core/`.

## A2. Extension

- `extension/handler.js`: keeps an optional in-memory blocklist; `setBlocklist(list|null)`.
- `extension/background.js`: setting `knownBad` (default false) in `chrome.storage.sync`. When true: on startup and every 12 h (`chrome.alarms` if available, else on each service-worker start when older than 12 h), `fetch('https://raw.githubusercontent.com/openphish/public_feed/refs/heads/main/feed.txt')`, store `{ text, fetchedAt }` in `chrome.storage.local`, build the blocklist. On failure keep the old one. Add `"alarms"` to permissions only if used.
- `extension/popup.html|js`: checkbox "Also use OpenPhish's list of reported phishing (personal, non-commercial use)" plus "list: <size> URLs, updated <time>" when on.
- `content.js` overlay: a `REPORTED` reason line reads "This page was reported as phishing (OpenPhish)."
- Tests: blocklist unit tests (normalization, host vs URL matching, shared host and top-domain protection), handler test with a blocklist set.

## A3. `census/feed.mjs` and `docs/preclaim.md`

- Read `census/results.json`; for each invented name use the SHA-256 already published there (or hash the normalized name when only clear text exists for registered or scope names). Output `{ version: 1, generatedAt, source: 'Banshee Ghost Census 2026-12', method, entries: [{ ecosystem, sha256, models, prompts, status }] }` sorted by ecosystem then hash. Test that no unclaimed clear-text name appears in the file.

## B1. `lib/hook-formats.js`

```js
export function detectFormat(payload)               // -> 'kiro' | 'claude' | 'cursor'
export function toKiroPayload(payload, format)      // -> the shape runHook already understands
export function renderResult(result, format)        // -> { exitCode, stdout, stderr }
```
- Claude Code: `tool_name` in `Bash Write Edit MultiEdit NotebookEdit` and a `tool_input` object, or `transcript_path` present. Map `MultiEdit` to a fragment made of all `edits[].new_string` joined with newlines. Rendering equals Kiro (exit 2 + stderr). `lib/hook.js` `isWriteCall` treats `Write Edit MultiEdit` as write tools for the config guard.
- Cursor: `hook_event_name === 'beforeShellExecution'` or a top-level string `command` with no `tool_input`. Map to `{ tool_name: 'execute_bash', tool_input: { command }, cwd }`. Render: stdout `JSON.stringify({ permission: blocked ? 'deny' : 'allow', user_message, agent_message })`, exit 0, stderr empty. `user_message` is the first line plus the `-` lines; `agent_message` the full block text. Warnings go in `agent_message` with `permission: 'allow'`.
- `bin/banshee.js hook [--format auto|kiro|claude|cursor]`.
- `integrations/claude-code/settings.json`: PreToolUse matcher `Bash|Write|Edit|MultiEdit`, command `npx -y github:Jeonsubb/banshee#v0.4.0 hook --format claude`. `integrations/cursor/hooks.json`: `{ "version": 1, "hooks": { "beforeShellExecution": [{ "command": "npx -y github:Jeonsubb/banshee#v0.4.0 hook --format cursor", "timeout": 30 }] } }`. `integrations/README.md` with both.
- Tests with fixture payloads for each format (block and allow), including MultiEdit and the config guard.

## B2. `lib/ci.js` and `banshee ci`

- `git diff --unified=0 --no-color <base>...<head>` via `child_process.execFileSync` (injectable for tests). Parse `+++ b/<path>` and `@@ -a,b +c,d @@` to map added lines to file line numbers. Skip binary and files larger than 1 MB, `node_modules/`, lockfiles, and `.banshee-ignore` globs if present.
- Markdown (`.md`, `.mdx`): collect added lines inside fenced code blocks (track fences across the whole new file, so read the new file content for fence state), inline code spans, and lines starting with `$ `. Other files: every added line.
- Packages: `extractFromCommand` per line (plus `extractFromManifest` for added lines of manifests by re-reading the file). Links: `extractCommandUrls`; in docs a URL piped to an interpreter is `exec`.
- Judge with the same judges and `classifyLinkBlocking`. Output annotations and the step summary table (file, line, verdict, name, why, use instead). Exit codes per `--fail-on`.
- `action.yml` at repo root: inputs `fail-on` (default block), `base` (default PR base sha); runs `node "$GITHUB_ACTION_PATH/bin/banshee.js" ci --base "$BASE" --head HEAD --fail-on "$FAIL_ON"` after `actions/setup-node@v4` (node 20). `.github/workflows/banshee.yml`: on `pull_request`, checkout with `fetch-depth: 0`, then `uses: ./`.
- Tests with a fixture diff and a fake git runner: a README adding `pip install huggingface-cli` and `curl … github-cli-releases.top … | sh` gives two `::error` lines with correct line numbers; an added `git clone https://github.com/…` gives nothing.

## 5. Website PWA (outside Kiro)

`web/manifest.webmanifest` with `share_target: { action: "./", method: "GET", params: { title: "title", text: "text", url: "url" } }`, icons, `web/sw.js` (network-first shell cache), registration in `app.js`; Séance reads params.
