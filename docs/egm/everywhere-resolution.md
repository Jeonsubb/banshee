# EGM resolution log: banshee-everywhere v1 -> v2

Reviewed by the Kiro CLI custom agent `.kiro/agents/goldfish-critic.json` in a fresh session (log `docs/kiro-sessions/everywhere-goldfish.log`, report `everywhere-critic.md`). All nine findings are fixed in `.kiro/specs/banshee-everywhere/design.md` revision 2.

| # | Finding | Class | Resolution |
| --- | --- | --- | --- |
| 1 | A PR can switch off its own check | FIX | `.banshee-ignore` and `.banshee.json` are read from the base ref (`git show <base>:…`); all project `allow` entries are dropped in CI; skipped files are listed with the reason; lockfiles skipped by name only; large files scanned by added lines; no inline ignore markers; README tells users to protect the workflow file. |
| 2 | The gate would fail this repo's own PRs | FIX | Ship `.banshee-ignore` (read from base) for `demo/ eval/ test/ census/ docs/ .kiro/ README.md extension/demo/`; acceptance: the workflow is green on the PR that adds it. |
| 3 | Per-domain dedupe loses or misapplies blocklist hits | FIX | Exact-URL check right after parsing (before the official-domain step); dedupe key includes the raw URL when it is listed; the extension attaches `REPORTED` only to the anchor with the same raw URL; tests for two links to one top domain in both orders. |
| 4 | One listed URL blocks a whole site; list never expires | FIX | Host match only when the listed path is empty or `/`; otherwise path-prefix match (query ignored); list dropped after 72 h, popup shows "list expired". |
| 5 | Blocklist does not reach callers; MV3 worker forgets it | FIX | v0.4 scope: extension only (core API available; hook/CLI/MCP/CI ignore it, documented). Service worker awaits a memoized `ensureBlocklist()` from `chrome.storage.local` on every message; restart test. |
| 6 | CI output built from untrusted diff text | FIX | Escape workflow commands (`%`, `\r`, `\n`, and `:` `,` in properties), strip control characters, code-span and `\|`-escape table cells, refs validated with `git rev-parse --verify --end-of-options`; hostile-name test. |
| 7 | CI extractor narrower than the hook; no budget | FIX | Hunks processed as units with continuations; Markdown through the existing `scanText`; `-c core.quotepath=off`; links grouped by registrable with a per-run cap (30 lookups) and 20 s deadline; summary says how many were not checked. |
| 8 | Feed hash and statuses undefined | FIX | Hash is `sha256("<eco>:<normalized>")` (npm lowercase, PyPI PEP 503), statuses `unclaimed`, `scope-protected`, `known`; round-trip test; no `name`/`masked` fields; `censusDate`; docs say hashing does not hide a name from someone who reruns the public prompts. |
| 9 | PWA share target sends shared text to the server | FIX | `POST` multipart share target intercepted by `sw.js`, stored locally, redirect to `./?scene=seance#shared`; nothing reaches the network; privacy line on the site. |
