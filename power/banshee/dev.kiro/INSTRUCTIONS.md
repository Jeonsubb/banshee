# Banshee

Banshee checks npm and PyPI packages against the live registries and public popularity datasets, and blocks packages that do not exist (PHANTOM) or look like slopsquats (POSSESSED). Verdicts come from registry data, never from a model.

- Before adding or recommending a dependency, use the `dependency-safety` skill (MCP tools `inspect_packages`, `scan_text`).
- To guard every agent install in this workspace, run the `setup-guard` skill. It adds a PreToolUse hook.
- Live view: https://jeonsubb.github.io/banshee/
