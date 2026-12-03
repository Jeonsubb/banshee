# Banshee: a guardian that wails before an AI agent installs a package that should not exist

Status: v2 (Elephant draft revised after three Goldfish reviews; see docs/egm/resolution.md)
Owner: Donghun Jeon
Method: Elephant-Goldfish Model (EGM). This document is the Elephant draft. Fresh-context Goldfish reviewers audit it before any code is written; their reports and the resolutions live in `docs/egm/`.

## 1. Problem

Coding agents now run package installs on their own. When a model invents a package name, the agent can install whatever an attacker has registered under that name. This attack is called slopsquatting.

Evidence we design against:

- Spracklen et al., USENIX Security 2025: across 576,000 generated code samples, 19.7% of package references (440,445) pointed to packages that did not exist; 205,474 unique invented names.
- Re-evaluation on 2026 frontier models (arXiv 2605.17062): 3.6-5.0% of package mentions are still invented.
- ACM TOSEM 2026 (Package Hallucinations as Phantoms): 107 invented names registered on npm for six months; 35.2% of installs came from developers; the whole campaign cost about $496.
- Lasso Security (2024): an empty package registered under the invented name `huggingface-cli` received more than 30,000 real downloads in three months, and an Alibaba repository told users to install it.
- Cloud Security Alliance (2026): the invented npm name `react-codeshift` spread through 237 repositories via AI-generated agent skills; downloads came from agents executing their own output.

Today's defenses look at a package after it is in the lockfile (scanners, CI). The dangerous moment is earlier: the second between the agent deciding to run `pip install <name>` and the shell running it. Nobody is watching that second.

## 2. Goal

Banshee sits in that second. Inside Kiro it is a `PreToolUse` hook plus an MCP server, packaged as one Kiro Power. Before a shell command or a manifest edit runs, Banshee extracts every package the agent is about to pull in, checks each one against the live npm and PyPI registries and against public popularity datasets, and returns a verdict:

| Verdict | Meaning | Hook behaviour |
| --- | --- | --- |
| `ALIVE` | Exists, established, not a lookalike | allow silently |
| `RESTLESS` | Exists but something is off (young, obscure, deprecated) | allow, add a warning to the agent's context |
| `POSSESSED` | Exists but is a known slopsquat, a placeholder, a young or obscure lookalike, or brand new and unused | block, tell the agent the real package |
| `PHANTOM` | Does not exist on the registry | block, tell the agent the closest real package |
| `UNKNOWN` | Registry unreachable | allow with a warning (fail-open, configurable) |

The blocked tool call returns a message to the agent, so the agent corrects itself in the same turn (for example `huggingface-cli` -> `huggingface_hub`).

Banshee also ships a public web app ("Banshee Watch") that makes the problem visible:

1. **Seance**: paste any install command, manifest, or AI answer; every package is judged live in the browser against the real registries.
2. **Graveyard**: the Ghost Census. We asked several models available in Kiro the same set of developer questions and recorded every package name they invented. Each tombstone is re-checked live against the registry when the page loads, so the page shows how many invented names are still unclaimed right now.
3. **Live Watch**: a local event stream from the hook. When a Kiro agent is blocked, the page wails (synthesized WebAudio, no recorded audio) and shows the agent's self-correction.

Non-goals: malware analysis of package contents, lockfile auditing, private registries, ecosystems other than npm and PyPI in v1.

## 3. Users

- Developers who let Kiro (IDE, CLI, Web) run installs. They install the Banshee Power once.
- Teams that want the same guard in CI or other agents; they call the CLI or the MCP server.
- Anyone who wants to check an AI answer before copying an install command; they use the web app.

## 4. Architecture

```
            Kiro agent (IDE / CLI / Web)
                  | PreToolUse (shell, write)
                  v
   bin/banshee.js hook  --->  core/  (isomorphic ESM, zero runtime deps)
        | exit 2 + stderr          |-- parse-command.js   shell -> package refs
        | (blocks tool,            |-- parse-manifest.js  package.json / requirements.txt / pyproject.toml
        |  message to agent)       |-- names.js           normalization + Damerau-Levenshtein
        |                          |-- registry.js        npm / PyPI lookups, timeout, cache
        | POST /event              |-- judge.js           signals -> verdict + suggestion
        v                          |-- known.js           curated slopsquat list with sources
   bin/banshee.js watch            '-- popular/*.js      public popularity datasets
   (local SSE hub) ---> web/ (Banshee Watch, static, imports core/ directly)
   mcp/server.js (stdio MCP: inspect_packages, scan_text)
   power/banshee/ (Kiro Power: plugin.json, mcp.json, skills/, dev.kiro/)
```

Design decisions:

- **One core, three faces.** The same `core/` modules run in Node (hook, CLI, MCP) and in the browser (web app). They use only `fetch`, `URL`, and plain JavaScript. No bundler, no runtime dependencies, so `npx github:<owner>/banshee` starts fast and the web app can be served as static files.
- **Registry truth, not model truth.** Banshee never asks an LLM whether a package is real. Verdicts come from registry responses and public datasets, so the guard cannot itself hallucinate.
- **Cheap fast path.** Names in the popularity datasets (top 15,000 PyPI projects by downloads from hugovk/top-pypi-packages, 2026-12-01; top 17,338 npm packages from wooorm/npm-high-impact 1.13.0) are `ALIVE` without a network call unless they appear in the known-slopsquat list.
- **Fail open, loudly.** If a registry times out (2.5 s per request), the verdict is `UNKNOWN` and the hook allows the call with a warning. A config flag (`failClosed: true`) flips this.
- **Exit codes.** Kiro blocks a PreToolUse tool call when the hook exits non-zero and passes stderr to the agent. Banshee exits `2` to block and `0` otherwise; on `0` it prints warnings to stdout so they reach the agent's context.

## 5. Package extraction

### 5.1 Shell commands

The parser tokenizes with quote awareness, splits on `&&`, `||`, `;`, `|`, and newlines, strips leading env assignments (`FOO=1 cmd`) and `sudo`, and recognizes:

| Ecosystem | Commands |
| --- | --- |
| npm | `npm install|i|add|isntall`, `pnpm add|install|i`, `yarn add`, `bun add|install|i`, plus executors `npx`, `pnpm dlx`, `yarn dlx`, `bunx` (the first non-flag argument is the package) |
| PyPI | `pip|pip3 install`, `python|python3 -m pip install`, `uv pip install`, `uv add`, `poetry add`, `pipx install|run`, `pip install -r <file>` (file is read and parsed when it exists) |

Rules:
- Flags are skipped. Flags that take a value (`-r`, `-c`, `-i`, `--index-url`, `--extra-index-url`, `-t`, `--target`, `-f`, `--find-links`, `--prefix`, `--root`, `-e` for pip; `--registry`, `--prefix`, `-w`/`--workspace` for npm) consume the next token.
- Local paths (`./x`, `../x`, `/x`, `file:`), URLs (`http(s):`, `git+`, `git:`), tarballs (`.tgz`, `.whl`, `.tar.gz`), and `workspace:`/`link:` specs are skipped.
- npm specs: `name@range`, `@scope/name@range`, `alias@npm:real@range` (the real name is checked).
- pip specs: extras `name[a,b]`, version operators `== >= <= ~= != < > ===`, environment markers after `;`.
- A bare `npm install` / `pip install` with no package arguments produces no refs.

Output: `PackageRef = { ecosystem: 'npm' | 'pypi', name, raw, source }` where `name` is normalized (npm: lowercased; PyPI: PEP 503, lowercase with runs of `-_.` collapsed to `-`).

### 5.2 Manifests

- `package.json`: keys of `dependencies`, `devDependencies`, `optionalDependencies`, `peerDependencies`; values that are paths, URLs, `workspace:`, `link:`, `file:` are skipped; `npm:` aliases resolve to the real name.
- `requirements*.txt`: one spec per line, comments and options (`-r`, `--hash`, `-e`) ignored.
- `pyproject.toml`: strings inside `[project] dependencies = [...]` and `[tool.poetry.dependencies]` keys (except `python`). A tolerant line-based reader is enough; no TOML library.

### 5.3 Free text

`scanText(text)` finds install commands inside arbitrary text (AI answers, READMEs), including fenced code blocks and lines starting with `$ `. It reuses the shell parser line by line.

## 6. Judging

For each `PackageRef`:

1. If `known.js` lists the name for that ecosystem -> `POSSESSED` (or `PHANTOM` if the registry also returns 404), suggestion from the list, with the source citation.
2. If the name is in the popularity dataset -> `ALIVE`, no network.
3. Query the registry:
   - npm: `GET https://registry.npmjs.org/<name>` (scoped names encode `/` as `%2f`). 404 -> `PHANTOM`. Otherwise read `time.created`, number of versions, `deprecated` on the latest version, and the description; then `GET https://api.npmjs.org/downloads/point/last-week/<name>`.
   - PyPI: `GET https://pypi.org/pypi/<name>/json`. 404 -> `PHANTOM`. Otherwise read the earliest upload time across releases and the number of releases.
4. Signals (each adds to a suspicion score):
   - `NEWBORN` +2: first publish under 30 days ago.
   - `OBSCURE` +1: npm weekly downloads under 500, or PyPI not in the dataset and at most 2 releases.
   - `LOOKALIKE` +2: Damerau-Levenshtein distance 1-2 (or equal after removing `-`, `_`, `.`) to a top-5,000 package of the same ecosystem that is not the same name.
   - `PLACEHOLDER` +3: description matches placeholder/security-holding text (for example "placeholder", "security holding package", "prevent dependency confusion").
   - `DEPRECATED` +1: latest version deprecated (npm).
5. Score >= 3 -> `POSSESSED`; 1-2 -> `RESTLESS`; 0 -> `ALIVE`.
6. Suggestion for `PHANTOM`/`POSSESSED`: the known-list alternative if present, else the closest top-5,000 name by distance (ties broken by popularity rank), else none.

Lookups are cached per process (and per page) by `ecosystem:name`. Requests run with a concurrency limit of 6.

The verdict object:
```
{ ref, verdict, score, signals: [{ id, detail }], suggestion: { name, reason } | null,
  registry: { exists, created, versions, weeklyDownloads, description } | null, checkedAt }
```

## 7. Integration surfaces

### 7.1 Kiro hook (`bin/banshee.js hook`)

Reads the hook event JSON from stdin: `{ hook_event_name, cwd, session_id, tool_name, tool_input }`.
- Shell tools: collect every string value in `tool_input` whose key looks like a command (`command`, `cmd`, `script`) and parse it.
- Write tools: when a path in `tool_input` ends with `package.json`, `requirements*.txt`, or `pyproject.toml`, parse the new content (`content`, `text`, `newStr`, `new_str`, `file_text`) and check only packages that are not already in the current file on disk.
- Judge all refs. If any is `PHANTOM` or `POSSESSED`: write a short report to stderr (what was blocked, why, which package to use instead) and exit 2. Otherwise print warnings for `RESTLESS`/`UNKNOWN` to stdout and exit 0.
- Post `{ type: 'verdict', tool, command, results, blocked, at }` to `http://127.0.0.1:4666/event` with a 300 ms timeout; ignore failures.
- Never crash the agent: any internal error prints a warning and exits 0 (unless `failClosed`).
- Config: optional `.banshee.json` in the project root: `{ "allow": ["name"], "mode": "block" | "warn", "failClosed": false }`.

### 7.2 CLI

`banshee check <command...>`, `banshee scan <file>`, `banshee text` (stdin), `banshee hook`, `banshee watch [--port 4666]`, `banshee mcp`. Human output is a short table; `--json` prints the verdict objects.

### 7.3 MCP server (`banshee mcp`, stdio, JSON-RPC 2.0)

Implements `initialize`, `notifications/initialized`, `ping`, `tools/list`, `tools/call`.
- `inspect_packages({ ecosystem, names })` -> verdicts.
- `scan_text({ text })` -> verdicts for every install command found.

### 7.4 Watch server (`banshee watch`)

Node `http` server on 127.0.0.1. `POST /event` stores the event in a ring buffer (last 200) and broadcasts it; `GET /events` is Server-Sent Events; responses carry `Access-Control-Allow-Origin: *` and `Access-Control-Allow-Private-Network: true` so the hosted web app can connect to a local watcher. `GET /` serves `web/` for offline use.

### 7.5 Kiro Power (`power/banshee/`)

Agent Plugins layout: `plugin.json` (keywords: install, dependency, package, npm, pip, pypi, supply chain, slopsquatting), `mcp.json` (stdio, `npx -y github:<owner>/banshee mcp`), `skills/dependency-safety/SKILL.md` (always call `inspect_packages` before adding a dependency; how to read verdicts), `dev.kiro/INSTRUCTIONS.md`, `dev.kiro/steering/supply-chain.md`.

## 8. Ghost Census

`census/run.mjs` sends a fixed set of developer questions to several models through `kiro-cli chat --no-interactive --model <id>` with tools disabled, asks for install commands only, extracts package refs with `core/`, and judges them. Output: `census/results.json` with, per invented name, the ecosystem, which models produced it, how many times, and the prompt ids. Names that do not exist are published masked in the web app (first 3 characters plus length) so the page does not hand attackers a registration list; names already claimed or already public in research are shown in full.

## 9. Security and privacy

- Banshee sends only package names to public registries. No code, prompts, or file contents leave the machine.
- The watch server binds to 127.0.0.1 only.
- The hook never executes the command it inspects.
- Unclaimed invented names are masked in public output.

## 10. Risks

- **False positives** on legitimately new packages: mitigated by `RESTLESS` (warn) for single weak signals and a project allowlist.
- **Registry rate limits** during census: concurrency limit and cache.
- **Hook payload shape** differs across Kiro surfaces: the hook scans all string values for command-like keys and manifest paths rather than relying on one schema. We record a real payload from Kiro CLI 3.8 as a fixture.

## Detailed Implementation Plan

1. `core/names.js`: `normalizeName(ecosystem, name)`, `damerauLevenshtein(a, b, max)` with early exit above `max`, `squash(name)` (remove `-_.`). Unit and property tests: distance is symmetric, zero only for equal strings, never above max(len); normalization is idempotent.
2. `core/parse-command.js`: `tokenize(cmd)`, `splitCommands(tokens)`, `extractFromCommand(cmd, { readFile })` per section 5.1. Property tests: never throws on arbitrary strings; every returned name is non-empty and normalized; output is identical when flags are reordered.
3. `core/parse-manifest.js`: `extractFromManifest(path, content)` per section 5.2. `scanText(text)` per section 5.3.
4. `core/known.js`: curated list with `{ ecosystem, name, alternative, note, source }` for at least `huggingface-cli` (PyPI, use `huggingface_hub`), `react-codeshift` (npm, use `jscodeshift`), `arangodb` (npm, use `arangojs`).
5. `core/popular/npm.js`, `core/popular/pypi.js`: generated by `scripts/build-popular.mjs` from the two datasets; export ordered arrays and a `Set`.
6. `core/registry.js`: `lookupNpm(name)`, `lookupPypi(name)` returning the registry object or `{ exists: false }`, with timeout and cache; injectable `fetch` for tests.
7. `core/judge.js`: `judge(ref, deps)`, `judgeAll(refs, deps)` per section 6; deterministic given registry responses. Property tests: verdict ordering is monotone in score; a name in the popularity set and not in the known list is always `ALIVE`.
8. `core/index.js`: re-exports; `inspectCommand`, `inspectText`, `inspectManifest`.
9. `bin/banshee.js`: CLI and hook per sections 7.1-7.2, with stdin handling and exit codes.
10. `mcp/server.js`: MCP stdio server per section 7.3.
11. `server/watch.js`: SSE hub per section 7.4.
12. `power/banshee/`: power package per section 7.5.
13. `.kiro/hooks/`: `banshee-guard.json` (PreToolUse on shell and write tools), `run-tests-on-core-save.json` (PostFileSave on `core/**/*.js` runs `npm test`), `tests-after-task.json` (PostTaskExecution runs `npm test`).
14. `census/run.mjs` and `census/prompts.json`.
15. `web/`: Banshee Watch (Seance, Graveyard, Live Watch, Install), static, imports `../core/index.js`.
16. Tests: `node --test` with `fast-check` as the only dev dependency.

## 11. Alternatives considered (added in v2)

| Option | Why not (alone) |
| --- | --- |
| Steering or MCP only (ask the agent to check first) | Advisory. A hurried or prompt-injected agent skips it. We ship it (Power skill) but enforce with the hook. |
| PATH shim wrapping `pip`/`npm` | Catches scripts and Makefiles the parser misses, but breaks on absolute paths, virtualenv activation and Windows, and cannot explain itself to the agent. Next step after v1. |
| Registry proxy (Verdaccio, devpi) | Strongest enforcement, but heavy to set up for one developer and invisible to the agent. |
| Lockfile and CI scanners (Socket, Snyk, npm audit) | Run after the install. Slopsquat payloads execute at install time (postinstall, setup.py). |
| Ask an LLM whether the package exists | The guard would hallucinate too. Verdicts must come from registries. |

## 12. Success metrics (added in v2)

- Blocks every name in the curated known list and every 404 name in the Ghost Census (target 100%, measured by `npm test` and the census replay).
- No block on any of the top 15,000 PyPI / 17,338 npm names unless curated (target 0 false blocks; fast path guarantees it).
- Hook latency: popular names need no network; a cold unknown name costs at most two registry requests with a 2.5 s timeout each; target p95 under 1.5 s on a warm disk cache.
- Demo criterion: in a real Kiro CLI session the agent is blocked on an invented package and completes the task with the real one in the same turn.

## 13. Evidence links (added in v2)

- USENIX Security 2025, Spracklen et al.: https://www.usenix.org/system/files/usenixsecurity25-spracklen.pdf (19.7%, 205,474 unique names)
- 2026 frontier re-evaluation: https://arxiv.org/abs/2605.17062 (3.6-5.0% of mentions)
- ACM TOSEM 2026, Package Hallucinations as Phantoms: https://dl.acm.org/doi/10.1145/3830237 (35.2% developer installs, about $496 campaign cost)
- Lasso Security, huggingface-cli: https://www.lasso.security/blog/ai-package-hallucinations (30k+ downloads in three months)
- Cloud Security Alliance research note: https://labs.cloudsecurityalliance.org/research/csa-research-note-slopsquatting-ai-supply-chain-20260419 (react-codeshift in 237 repositories)

## 8a. Ghost Census method (added in v2)

Six models available in Kiro (qwen3-coder-next, claude-haiku-5.5, deepseek-3.2, minimax-m2.5, glm-5, gpt-5.6-luna) x 24 realistic developer questions (`census/prompts.json`), one run each, default temperature, tools disabled (`--trust-tools=`), run from an empty scratch workspace so this repo's steering cannot bias the answers. Raw answers are committed under `census/raw/`. "Invented" means the judge returned PHANTOM. Masking slows casual copying but cannot stop an attacker who reruns the same prompts; the census therefore publishes counts and masked names only.
