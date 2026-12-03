---
inclusion: always
---
# Product: Banshee

Banshee is a guard for AI coding agents. It wails (blocks the tool call and explains) before an agent installs a package that does not exist (PHANTOM) or that is a known or likely slopsquat (POSSESSED).

- Users: developers who let Kiro run installs; teams that want the same check in other agents via MCP; anyone checking an AI answer in the web app.
- The agent-facing block message is the product's main output. It must say what was blocked, why, and the exact package to use instead, in a few lines.
- Verdicts come from registry responses and public datasets, never from an LLM. The guard itself must not hallucinate.
- Fail open and say so (UNKNOWN) when a registry cannot be reached, unless the project sets `failClosed`.
- Public output masks invented names that are still unregistered, so we do not hand attackers a registration list.
