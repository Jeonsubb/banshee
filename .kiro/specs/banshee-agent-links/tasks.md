# Implementation Plan: Banshee for agent links (design v2 is authoritative)

Run `node scripts/build-extension.mjs` at the end of every task that touches `core/`, then `npm test`; the suite must be green after each task.

- [x] 1. Command URL extraction
  - Create `core/command-urls.js`: `extractCommandUrls`, `isLocalHost`, `normalizeRemote` (design v2 items 1-4). Export from `core/index.js`.
  - `test/command-urls.test.js`: table of at least 30 commands (exec forms with sudo/env wrappers, eval/source/process substitution, variables, one-line download-then-run, git https/ssh/scp-like/git+ssh, pip/npm URL installs, scheme-less curl, localhost/private/.lan ignored, quoted and long URLs, unparsable) and the never-throws property.
  - _Requirements: 1.1-1.4_
- [x] 2. Link blocking rule and messages
  - `classifyLinkBlocking` and a static (no-network) judging helper in `core/links.js`; `formatCombinedBlock`, link sentence map and `formatLinkWarnLine` in `core/messages.js`. Package-only block text unchanged. Unit tests including the exact example message.
  - _Requirements: 2.2-2.4, 2.6_
- [x] 3. Hook, config, cache, redaction
  - `runHook`: link groups, network cap 8 and 3 s deadline, concurrent with packages, allow `web:` (user config only, `lib/config.js` drops project `web:` with a warning), events with redacted action. `withDiskCache` wraps `lookupDomain` (errors 60 s). Extend `redactAction`.
  - Tests: hook cases (exec PHANTOM look-alike blocks; git clone github.com runs with zero network calls; fetch-only POSSESSED warns; RESTLESS brand-in-name exec blocks; allow from user config works and from project is ignored; failClosed UNKNOWN exec blocks; package + link combined message), a negative corpus from `docs/kiro-sessions/*.jsonl` commands and common developer commands with zero blocks and zero network calls, disk cache and redaction tests.
  - _Requirements: 2.1-2.7, 3.1, 3.2_
- [x] 4. CLI and MCP
  - `check` / `text` link rows and exit codes, `--json` `{ packages, links }`, MCP `inspect_links` with a name -> handler dispatch map, help text, `power/banshee` tool list. Tests.
  - _Requirements: 4.1, 4.2_
- [x] 5. Developer brands
  - Add the developer brands in design v2 item 13 to `core/brands.js` with tests in `test/brands.test.js`; rebuild the extension core.
  - _Requirements: 2.2_
- [x] 6. Heredoc bodies are data unless an interpreter reads them
  - Found in use: while Kiro implemented task 3, the workspace's own Banshee hook blocked a `cat > test.js <<'EOF'` whose body contained a fake `curl … | sh` line. The body is written to a file, not run.
  - In `core/command-urls.js`, detect heredocs (`<<WORD`, `<<-WORD`, `<<'WORD'`, `<<"WORD"`). When the command that reads the heredoc is an interpreter from design v2 item 1 (`bash <<EOF`, `sh -s <<EOF`, `python3 - <<EOF`, `sudo bash <<EOF`), scan the body as commands as today. Otherwise URLs in the body get kind `other` (static, never blocks). Same for here-strings (`<<<`). Tests for both, plus the exact command that was blocked.
  - _Requirements: 1.2, 2.3_
