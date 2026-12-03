# EGM resolution log: banshee.md v1 -> v2

Three Goldfish reviews ran in fresh contexts with Google EGM personas (github.com/google/elephant-goldfish-model, Apache-2.0): Comprehension (`comprehension_report.md`), Design Critic + Structural (`critic_report.md`), Implementation Readiness (`implementation_readiness_report.md`). None of them saw the conversation that produced the draft. The Elephant (author) classified every finding below. FIX items are folded into `docs/designs/banshee.md` (v2 sections 11-13) and into the Kiro spec `.kiro/specs/banshee-guardian/design.md`, which is decision-complete for the implementation.

| # | Finding (source) | Class | Resolution |
| --- | --- | --- | --- |
| 1 | Port 6666 is on the browser unsafe-port list (comprehension 5, critic B2) | FIX | Default port 4666. Static root is the repo root so `web/` can import `../core/`. |
| 2 | Watch server open to any website, events carry raw commands (critic B3) | FIX | CORS only for localhost and the GitHub Pages origin; POST rejected when an untrusted Origin is present; secrets redacted from actions; bound to 127.0.0.1. |
| 3 | Hook contract mis-stated; warnings may not reach the agent on CLI (critic B4) | FIX | Block with exit 2 only. Warnings go to stdout and stderr on exit 0. Real Kiro CLI 3.8 payloads recorded as fixtures (`execute_bash.command`, `fs_write.path/text`). |
| 3b | "Kiro Web does not run hooks" (critic B4) | CONTEST | kiro.dev/docs/hooks/types lists Pre Tool Use for Web. Kept as supported; flagged as unverified by us. |
| 4 | No Alternatives section (critic B1) | FIX | v2 section 11: steering-only, PATH shim, registry proxy, lockfile scanners, LLM self-check. |
| 5 | Verdict table and scoring disagree; UNKNOWN never assigned (comprehension 1-2) | FIX | Table now says "young or obscure lookalike"; UNKNOWN assigned on timeout, 429, 5xx, invalid JSON, private index. |
| 6 | NEWBORN + OBSCURE blocks legitimate new packages (critic M1) | CONTEST | That pair is exactly the slopsquat profile: a name registered recently that nobody uses. Blocking it is the point. The block message names the cause and how to allow it; the user-level allow list is the escape hatch. |
| 7 | Short names match as lookalikes of everything (critic M1) | FIX | Distance budget by length: 0 below 4 chars, 1 up to 6, 2 above; squash-equality kept. |
| 8 | Private indexes blocked as PHANTOM (critic M4) | FIX | Commands with `-i/--index-url/--extra-index-url/--registry` mark refs `privateIndex`; missing becomes UNKNOWN. |
| 9 | Parser gaps: `bash -c`, wrappers, `npm exec`, `uvx`, `--flag=value` (critic M5, readiness 12) | FIX | All added to the contract and the test table. Remaining gaps (heredocs, xargs, Makefiles) listed as known limits; a PATH shim is the documented next step. |
| 10 | Agent can edit `.banshee.json` (critic M6) | FIX | Hook blocks agent writes to `.banshee.json`; user-level `~/.config/banshee/config.json` is authoritative. |
| 11 | Nearest-name suggestion can mislead (critic M7) | FIX | Nearest suggestions are worded "Closest real package by name (verify it fits)"; only curated entries say "Use instead". |
| 12 | Per-process cache useless in a hook (critic M3) | FIX | Disk cache in the OS temp dir, 1 h TTL, found/missing only. |
| 13 | Unpinned `npx github:` in a supply-chain tool (critic M10) | FIX | Power and hook docs pin `#v0.1.0`; README recommends a local clone path for the hook. |
| 14 | No success metrics or latency budget (critic M2) | FIX | v2 section 12. |
| 15 | Evidence without links (critic M8, comprehension 12) | FIX | v2 section 13 lists the URL for each figure. |
| 16 | Census method and masking thin (critic M9, comprehension 8) | FIX | v2 section 8 addendum: 6 models x 24 questions, one run each, tools off, scratch workspace; masking kept and its limit stated. |
| 17 | Implementation plan fails Zero-Decision Rule (readiness 1-11, 13-22) | FIX | `.kiro/specs/banshee-guardian/design.md` gives file map, signatures, data shapes, exit codes, MCP and SSE contracts, test plan; `tasks.md` is phased with a green test suite after each phase. |
| 18 | Kiro terms undefined (comprehension 4) | FIX | Glossary added to the Kiro requirements with links in the design doc. |
| 19 | Popular packages pass even if compromised (critic N3) | DECLINE | Out of scope by design (malware analysis is a non-goal); stated as a limit. |
| 20 | Version pinning not checked (critic M5) | DECLINE | Names only in v1. |
