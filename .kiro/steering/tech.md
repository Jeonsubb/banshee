---
inclusion: always
---
# Tech conventions

- Node >= 18, ESM, plain JavaScript with JSDoc types. No TypeScript build step.
- Zero runtime dependencies. `fast-check` is the only dev dependency.
- `core/` is isomorphic: it runs unchanged in Node and in the browser. No `node:` imports, no `process`, no `Buffer` in `core/`. Only `fetch`, `URL`, `AbortController`, and plain JS.
- Inject side effects (`fetch`, `now`, `readFile`) so tests are deterministic and offline.
- Tests use `node:test` and `node:assert/strict`. Every parser and scoring rule gets example tests and, where a law exists, a property-based test.
- Before adding any dependency to this repo, run `node bin/banshee.js check "npm install <name>"` and act on the verdict. (The Banshee hook in `.kiro/hooks/` enforces this for agent installs.)
- Exit codes: 0 ok or warning, 2 blocked, 1 usage error.
