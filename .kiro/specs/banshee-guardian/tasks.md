# Implementation Plan: Banshee Guardian

Each phase leaves the repo with `npm test` passing. Follow `design.md` exactly; it is the contract.

## Phase 1: pure core (no network)

- [x] 1. Names and distance
  - Create `core/names.js` with `normalizeName`, `isValidName`, `squash`, `damerauLevenshtein` as specified.
  - Create `test/names.test.js` with the unit cases and the property-based tests (fast-check).
  - _Requirements: 1.6, 3.3, 3.5_

- [x] 2. Popularity datasets
  - Create `scripts/build-popular.mjs` that reads `scripts/top-pypi-packages.min.json` and `scripts/npm-high-impact-top.js` and writes `core/popular/npm.js` and `core/popular/pypi.js`.
  - Run it and commit the generated files. Create `core/popular/index.js` with `getPopular`.
  - _Requirements: 3.2, 3.3_

- [x] 3. Shell command extraction
  - Create `core/parse-command.js` (`tokenize`, `splitCommands`, `parseSpec`, `extractFromCommand`).
  - Create `test/parse-command.test.js` with the example table and the two property-based tests.
  - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6_

- [x] 4. Manifest and text extraction
  - Create `core/parse-manifest.js` (`manifestKind`, `extractFromManifest`, `scanText`) and `test/parse-manifest.test.js`.
  - _Requirements: 2.1, 2.2, 2.3, 2.4_

- [x] 5. Known slopsquats
  - Create `core/known.js` with the three documented entries and `findKnown`, merging `core/known-census.js` when it exists (create it with `export const CENSUS_KNOWN = []`).
  - _Requirements: 3.1_

## Phase 2: registry and judgment

- [x] 6. Registry client
  - Create `core/registry.js` with `createRegistry` and `createFixtureRegistry`.
  - Create `test/fixtures/registry.json` with fixture entries used by the tests.
  - _Requirements: 3.3, 3.4_

- [x] 7. Judge
  - Create `core/judge.js` (`judge`, `judgeAll`, `nearestPopular`, `VERDICT_ORDER`, `worstVerdict`) and `core/messages.js`.
  - Create `test/judge.test.js` including the monotonicity property test.
  - _Requirements: 3.1-3.6_

- [x] 8. Public API
  - Create `core/index.js` re-exporting everything plus `inspectCommand(cmd, deps)`, `inspectText(text, deps)`, `inspectManifest(path, content, deps)` (each = extract + `judgeAll`).
  - _Requirements: 5.2_

## Phase 3: Kiro hook and CLI

- [x] 9. Config and disk cache
  - Create `lib/config.js` and `lib/disk-cache.js`.
  - _Requirements: 4.6_

- [x] 10. Hook logic
  - Create `lib/hook.js` with `runHook` as specified, including the `.banshee.json` write guard.
  - Create `test/hook.test.js` using the real Kiro CLI 3.8 payload fixtures in `test/fixtures/`.
  - _Requirements: 4.1-4.7_

- [x] 11. CLI
  - Create `bin/banshee.js` (shebang `#!/usr/bin/env node`, executable) with `check`, `scan`, `text`, `hook`, `watch`, `mcp`, `--json`, `--help`, and `BANSHEE_REGISTRY_FIXTURE` support. Add the end-to-end hook spawn test.
  - _Requirements: 4.3, 4.4, 4.5, 5.2_

## Phase 4: MCP and watch server

- [x] 12. MCP server
  - Create `mcp/server.js` and `test/mcp.test.js`.
  - _Requirements: 5.1_

- [x] 13. Watch server
  - Create `server/watch.js` and `test/watch.test.js`.
  - _Requirements: 6.1_

## Phase 5: packaging and experience (done outside the core tasks)

- [ ] 14. Kiro hooks for this repo (`.kiro/hooks/`), Kiro Power (`power/banshee/`).
- [ ] 15. Ghost Census (`census/`).
- [ ] 16. Banshee Watch web app (`web/`).
