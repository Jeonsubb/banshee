# Design Critic + Structural report: banshee.md lines 1-178 (Mode: REVIEW)

Standard: feature-spec-standard.md. Checked: Kiro hook docs (kiro.dev/docs/hooks, /cli/hooks, /cli/reference/exit-codes) and live registry responses (curl).

## Verified by quick checks
- registry.npmjs.org, api.npmjs.org and pypi.org/pypi/*/json all return `access-control-allow-origin: *`; 404 for nonexistent names on npm and PyPI. The browser-side registry design is feasible.
- Kiro: exit 2 blocks PreToolUse and returns stderr, in both IDE and CLI. Other non-zero codes differ: IDE blocks, CLI v3 only warns and proceeds. On CLI v3, stdout on exit 0 is ignored for most triggers (added to context only for SessionStart/UserPromptSubmit). Kiro Web stores hooks but does not run them.

## Blockers

### B1. No Alternatives section (Alternatives Rule: automatic fail)
Scope: whole spec. The doc proposes one path (hook + MCP + web app, registry-based). No rejected options with reasons. Candidates that must be weighed: (a) MCP-only/steering-only (no enforcement), (b) wrapping pip/npm via shell shim or PATH wrapper (catches `bash -c`, scripts, Makefiles that a command parser misses), (c) `npm/pip` config-level controls (min-release-age, allowlist proxy such as Artifactory/Verdaccio), (d) reuse of existing scanners (Socket, OSV, pip-audit) at pre-install time, (e) PostToolUse/CI-only. Also: why a hook parser rather than intercepting at the package manager. Add a section with concrete technical rejections, no unattributed "maintainer said" claims.

### B2. Live Watch cannot work as specified: port 6666 is browser-blocked
Scope: §2.3, §7.1, §7.4. Chrome and Firefox refuse fetch/EventSource to ports 6665-6669 (IRC ports, ERR_UNSAFE_PORT). Hook POSTs from Node work; the web app's `GET /events` does not. The hosted-page demo, the headline "wail" feature, fails. Pick an unrestricted port (e.g. 47600). Also state mixed-content/Local Network Access behaviour: an https-hosted page calling http://127.0.0.1 gets a permission prompt in Chrome and is blocked in Safari. Test on each browser before committing.

### B3. Watch server is an open local data leak
Scope: §7.4, §9. `Access-Control-Allow-Origin: *` on an unauthenticated server means any website the developer visits can read the SSE stream and POST forged events. Events contain the raw `command`, which can hold secrets (`TOKEN=x npm i`, `--index-url https://user:pw@host`, `-e` paths, project names). §9 claims nothing leaves the machine; this contradicts it. Fix: do not post raw commands (post parsed package refs + verdicts only); strip URL credentials and env assignments; per-run random token the hosted page must supply; restrict Origin to the hosted site and localhost; reject forged POSTs (require the token from the hook's config).

### B4. Hook contract is mis-stated; warnings will not reach the agent on CLI
Scope: §2 table, §4 "Exit codes", §7.1. Doc says Kiro blocks on any non-zero exit and that stdout on exit 0 reaches the agent's context. Per Kiro docs: only exit 2 blocks consistently; on CLI v3 other non-zero codes just warn, and PreToolUse stdout is ignored. Consequences: (1) `RESTLESS`/`UNKNOWN` "add a warning to the agent's context" does not happen on CLI; the whole middle tier is invisible. (2) `failClosed` must exit exactly 2. (3) "Kiro (IDE, CLI, Web)" is false for Web (hooks not run). Fix: restate the contract per surface, drop the Web claim for the hook (web app/MCP only), and decide how warnings reach the agent (e.g. block-once-with-message-and-allow-on-retry, or rely on the `inspect_packages` MCP skill, or `permissionDecision`-style output if documented for PreToolUse). Record a fixture per surface, not one "Kiro CLI 3.8" payload.

## Major

### M1. Scoring produces false-positive blocks that §10 says are mitigated
Scope: §6.4-5, §10. NEWBORN(2)+OBSCURE(1)=3 -> `POSSESSED` -> hard block. Nearly every legitimately new small package (user's own fresh release, a new framework plugin) scores 3 and is blocked. LOOKALIKE(2)+OBSCURE(1) also blocks. §10 says single weak signals only warn, but two weak signals block. Also: Damerau-Levenshtein 1-2 on short names matches almost everything (`ws`, `pg`, `vue`, `ora`); no minimum length. A package with 5M weekly downloads that is merely a few days old in your view still gets NEWBORN. Fix: require a strong signal (known list, PLACEHOLDER, or LOOKALIKE with distance 1, min length 5, plus low downloads) to block; weak combinations cap at `RESTLESS`; make established downloads/dependents veto LOOKALIKE. No thresholds are justified or tested. Specify a labelled evaluation set (known slopsquats, known-good new packages) and target precision/recall.

### M2. No success metrics, latency/cost budget, or evaluation plan
Scope: §2, §10. Missing: false-positive/false-negative targets, p95 hook latency, user-visible success criterion for the demo. Hook latency math: npm needs two serial requests (packument + downloads), 2.5 s timeout each, so up to 5 s per package on every shell call, inside a 60 s Kiro hook timeout. Say so and set a budget. Goals and Non-goals are not their own section; Goals is product description, non-goals is one sentence.

### M3. Per-process cache is useless for a hook
Scope: §6 last para. The hook is a new process per tool call, so "cached per process" means zero cache across calls. Every `npm install` hits registries cold; PyPI/npm rate-limits and load are unquantified. Add an on-disk TTL cache (e.g. `~/.cache/banshee`, 1h positive, 5 min negative) and a note on PyPI's request to be a polite client (User-Agent). Also: npm full packument for obscure packages can be large; consider the abbreviated packument or `/<name>/latest`, noting what fields each lacks.

### M4. Private registries / mirrors produce hard blocks on legitimate installs
Scope: §2 non-goal "private registries", §5.1, §7.1. Parser skips `--index-url` values but still checks the package names against public PyPI/npm. `pip install internal-lib --extra-index-url ...`, `@corp/pkg` with a scoped registry in `.npmrc`, or a corporate proxy that returns 404 all become `PHANTOM` and are blocked. Non-goal does not mean "break". Fix: if the command or `.npmrc`/`pip.conf`/`PIP_INDEX_URL`/`npm_config_registry` selects a non-default index, or the scope has a custom registry, return `UNKNOWN`/skip. Also a name present on the public registry while an internal index is configured is dependency confusion, a separate case worth naming.

### M5. Parser coverage gaps = silent bypass; no statement of what is out of scope
Scope: §5.1, §5.3. Not handled: `bash -c "pip install x"`, `sh -c`, `$(...)`/backticks, heredocs, `xargs`, `env`/`time`/`nohup`/`command` prefixes, `uvx`, `npm exec`, `pnpm exec`, `npm create`, `pip install --requirement`, `--flag=value` forms, `yarn workspace x add`, `pnpm --filter x add`, `npx -p a b` (first non-flag arg is the command, not the package), `npx tsc` (bin name vs package name: package `tsc` exists as an unrelated deprecated stub, so `npx tsc` would be flagged), install scripts in Makefile/shell files the agent wrote then runs. `pip install -r file` reads a file the same command may be creating. Versions are never checked (`requests==99.0`, `pkg@9.9.9` pass). Add an explicit "known bypasses" list in Risks and decide whether the guard is best-effort. This is also the strongest argument for alternative B1(b).

### M6. The guarded agent can edit the guard's allowlist
Scope: §7.1 Config. `.banshee.json` sits in the project root with `allow` and `mode: warn`. A prompt-injected or merely stubborn agent writes the allowlist then installs. Allow entries are also not ecosystem-qualified. Fix: user-level config outside the workspace is authoritative; treat writes to `.banshee.json` as hook-checked events; qualify entries `pypi:name`.

### M7. Suggested "real package" can be wrong or misleading
Scope: §2 table, §6.6. Closest-name-by-edit-distance cannot produce `huggingface_hub[cli]` from `huggingface-cli`; only the hand curated list can. For all other PHANTOMs the agent is told a "real package" that is merely lexically near (`fastjson-utils` -> `fastjson`), and acts on it in the same turn. Word it as a candidate, require the agent to verify purpose, and report how often the suggestion is right in the census. Also top-5,000 for suggestion/lookalike vs top-15,000/17,338 for fast path: unexplained mismatch.

### M8. Evidence has no links; core claims unverifiable by a fresh reader
Scope: §1. Five sources named without URLs/DOIs (arXiv 2605.17062, TOSEM, CSA, Lasso). The Spracklen figures and the Lasso `huggingface-cli` story match what I know; the "$496", "35.2% from developers", "237 repositories" figures I could not confirm. Link each, and mark figures not independently checked.

### M9. Ghost Census methodology and masking
Scope: §2.2, §8. Number of models, prompts, runs, temperature unspecified, so "how many names are still unclaimed" has no denominator. Masking (first 3 chars + length) is weak: hallucinations repeat across runs, so an attacker can regenerate them; and the live "still unclaimed" count is itself a target list signal. Non-existence also conflates never-existed with removed malware and private names. `kiro-cli chat --no-interactive --model <id>` with "tools disabled" is asserted, not verified, and consumes Kiro credits (cost unstated). Add: sample sizes, cost, and a responsible-disclosure approach (e.g. pre-register or report names to registries before publication, or publish aggregates only).

### M10. Install path of the guard itself is an unpinned supply-chain risk
Scope: §4, §7.5. `npx -y github:<owner>/banshee mcp` runs the head of a GitHub branch on every launch, in a tool about supply-chain safety. Pin to a commit/tag or publish a versioned package with provenance; for the hook use a locally installed path, not a network fetch per call (also affects latency, M2). Also confirm the Power layout: Kiro Powers are documented around `POWER.md` + `mcp.json` + steering; `plugin.json`/`dev.kiro/` is not something I verified. Cite the source.

### M11. Write-tool path is under-specified
Scope: §7.1. Edit tools (`str_replace`, `new_str`) pass fragments, not whole files; parsing a fragment as package.json/TOML fails. Spec the fallback (apply the edit to disk content in memory, or parse the diff lines). "Only packages not already in the current file" compares names, so an alias change (`"foo": "npm:evil@1"`) or a name moved between dependency groups is missed.

## Nits / Structural
- N1. Template mapping: Problem OK; "Goal" (§2) is a product tour, not goals. Make "Goals" and "Non-Goals" separate H2 with bullets and measurable targets. Web app (Seance/Graveyard/Live Watch) has no architecture section, only three bullets and a diagram line: data flow, hosting, CORS handling, bundle size of 30k-name datasets are absent.
- N2. Risks (§10) is three bullets; §9 Security and §10 Risks overlap and neither covers: bypasses (M5), config tamper (M6), local leak (B3), port (B2), dependency confusion, stale datasets (bundled snapshot with date; who refreshes), PyPI/npm outage, 429 handling (is 429 `UNKNOWN`? table says only "unreachable").
- N3. §2 and §4 say fast-path names are `ALIVE` with no network call; deprecated/yanked/compromised popular packages stay `ALIVE`. State it as a limit (matches the malware non-goal).
- N4. Verdict table: `POSSESSED` merges three different causes with one hook behaviour; the report to the agent must name the cause. PHANTOM on 404 for a package unpublished by its maintainer is not distinguished.
- N5. Two code fences (§4 diagram, §6 verdict object) have no language tag. Heading hierarchy is otherwise sequential (H1, H2 numbered, H3 for 5.x/7.x). Header lines 1-5 mix status, owner, method; fine, but "Elephant draft" jargon is unexplained for a fresh reader.
- N6. No "Open questions" section; several items above are open (warning delivery, port, config location).

## Priority order for the Elephant
B4 (hook contract) and B2/B3 (watch server) change the design; B1 is a standard failure; M1 and M4 decide whether users keep the hook enabled; M5 decides whether a parser or a PATH shim is the right mechanism.
