# EGM resolution log: banshee-agent-links v1 -> v2

The review ran as a Kiro CLI custom agent, `.kiro/agents/goldfish-critic.json` (prompt adapted from the Elephant-Goldfish Model's Design Critic, Apache-2.0; tools limited to `fs_read`), in a fresh session that never saw the conversation that wrote the spec. Raw log: `docs/kiro-sessions/agent-links-goldfish.log`; report: `agent-links-critic.md`. Every finding is folded into `.kiro/specs/banshee-agent-links/design.md` v2 or listed as out of scope.

| # | Finding | Class | Resolution |
| --- | --- | --- | --- |
| 1 | Block decision read `ref.kind` after dedupe by domain | FIX | Judge unique registrables, map back to every CommandUrl; a domain blocks if any of its URLs has a blocking kind. One message line per domain with its kinds. |
| 2 | ssh / git / scp-like addresses do not parse | FIX | `normalizeRemote` in `command-urls.js` turns `ssh://`, `git://`, `git+*://`, `[user@]host:path` into `https://<host>/` for judging; the original stays in `url`. |
| 3 | `allow: ["web:…"]` can never match | FIX | `web:` branch compares registrables; bare entries never match links; messages print the registrable. |
| 4 | Exec detector cannot use `splitCommands` | FIX | New pipeline-aware pass over `tokenize()` that keeps `|`, skips `sudo`/`env`/`command`/`exec` wrappers, longer interpreter list, `eval`/`source`/`.` consumers, `$( )` and `<( )` scanned recursively. |
| 5 | Unparseable URLs dropped silently | FIX | Cut at the authority before parsing; an `http(s)://` token that still fails becomes UNKNOWN/UNPARSABLE, which blocks `exec` only under `failClosed`. |
| 6 | No latency budget; `other` URLs hit the network | FIX | Network only for `exec`/`git`/`install`; `fetch`/`other` judged statically. At most 8 distinct registrables per call, 3 s overall deadline, run in parallel with package checks, 60 s negative cache for errors. |
| 7 | Exec threshold too weak | FIX | On `exec`, RESTLESS with an impersonation signal, `IP_HOST` or `SHORTENER` also blocks. |
| 8 | Internal hosts | FIX (partly) | Ignore list extended (`.lan .corp .home .intranet .home.arpa .private`, CGNAT, IPv6 ULA/link-local, bracketed forms). `links: "off"/"static"` config deferred. |
| 9 | Block message contradicts design | FIX | `formatCombinedBlock` with one header, package and link lines, one Next step; signal-to-sentence map; "do not guess an installer URL". |
| 10 | CLI / MCP semantics undefined | FIX | Shared `classifyLinkBlocking`; prose links are kind `text` and never block; cap 20 domains for `text` and MCP; MCP dispatcher fixed. |
| 11 | Privacy claim and event redaction | FIX | README documents that registrable domains of command URLs go to rdap.org; `redactAction` also hides `Authorization:` headers, `-u user:pass` and secret query params. |
| 12 | A cloned repo can allow its own domain | FIX | `web:` entries are honored only from the user config, not from the project `.banshee.json`. |
| 13 | Index / registry URLs and manifest URL deps | DEFER | Listed under Out of scope. |
| 14 | Bypasses | FIX (partly) | Scheme-less first positional of `curl`/`wget`/`iwr`/`irm` accepted; if any stage pipes into an interpreter, every URL in the command is `exec` (covers variables); `curl -o f URL && sh f` on one line is `exec`. Inline `python -c` / `node -e` and trusted-host abuse listed as out of scope. |
| 15 | Tests miss false positives | FIX | Negative corpus from our Kiro transcripts and common commands asserts zero blocks and zero network calls. |
| minor | List drift, dedupe sentence, extension sync, JSDoc, docs | FIX | Lists unified in design v2; `build-extension.mjs` runs in every task that touches `core/`. |
