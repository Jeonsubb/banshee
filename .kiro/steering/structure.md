---
inclusion: always
---
# Structure

- `core/` isomorphic engine (names, parse-command, parse-manifest, known, popular, registry, judge, messages, index)
- `lib/` Node-only helpers for the hook (config, disk cache, hook logic)
- `bin/banshee.js` CLI entry: check, scan, text, hook, watch, mcp
- `mcp/` stdio MCP server
- `server/` local watch server (SSE) for the web app
- `web/` Banshee Watch static web app (imports `../core/index.js`)
- `power/banshee/` Kiro Power (Agent Plugins layout)
- `census/` Ghost Census runner and results
- `docs/designs/` EGM design documents; `docs/egm/` Goldfish review reports and resolutions
- `.kiro/specs/banshee-guardian/` the Kiro spec (requirements, design, tasks)
