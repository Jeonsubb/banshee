# Implementation Plan: Banshee everywhere (v0.4) (design revision 2 is authoritative)

Run `npm test` until green after each task; session A also runs `node scripts/build-extension.mjs` after any `core/` change. Do not edit files owned by the other session.

Session A (owns core/blocklist.js, core/links.js, core/index.js, extension/**, census/feed.mjs, feed/**, docs/preclaim.md):
- [x] A1. Known-bad blocklist in core (`core/blocklist.js`, `judgeLink` integration, `REPORTED` sentence) with tests; rebuild extension core.
- [x] A2. Extension opt-in OpenPhish setting, fetch and storage, popup, overlay reason; tests.
- [x] A3. Pre-claim feed (`census/feed.mjs`, `feed/invented-names.v1.json`, `docs/preclaim.md`); test that no unclaimed clear-text name leaks.

Session B (owns lib/hook.js, lib/hook-formats.js, lib/ci.js, bin/banshee.js, action.yml, .github/**, integrations/**):
- [x] B1. Claude Code and Cursor hook formats (`lib/hook-formats.js`, `--format`, write-tool guard, integrations configs); tests.
- [x] B2. `banshee ci` and the GitHub Action (`lib/ci.js`, `action.yml`, `.github/workflows/banshee.yml`, `.banshee-ignore`); tests including base-ref config, escaping and the self-repo ignore list.

Outside Kiro:
- [x] 5. Website PWA share target (manifest, sw.js POST share target kept in the browser, Séance reads it; checked in a browser with a simulated share).
