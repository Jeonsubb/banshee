# Requirements: Banshee Guardian

Banshee stops an AI coding agent from installing a package that does not exist (PHANTOM) or that is a known or likely slopsquat (POSSESSED), at the moment the agent tries to run the install. Background and evidence: `docs/designs/banshee.md`. Goldfish review history: `docs/egm/`.

Glossary:
- **PackageRef**: one package an action would pull in: `{ ecosystem: 'npm' | 'pypi', name, raw, source, origin }`.
- **Verdict**: `ALIVE`, `UNKNOWN`, `RESTLESS`, `POSSESSED`, `PHANTOM` (ascending severity).
- **Kiro hook**: a JSON file in `.kiro/hooks/` that runs a shell command on an agent event. A `PreToolUse` command hook that exits non-zero blocks the tool call and its stderr is sent to the agent.
- **Kiro Power**: an installable plugin directory (Agent Plugins spec: `plugin.json`, `mcp.json`, `skills/`, `dev.kiro/`).

## Requirement 1: Extract packages from shell commands

**User story:** As a developer letting an agent run installs, I want every package in a shell command found, so that nothing slips past the guard.

1. WHEN a command contains `npm|pnpm|yarn|bun` install/add verbs, or `npx|pnpm dlx|yarn dlx|bunx`, THE SYSTEM SHALL return one npm PackageRef per package spec.
2. WHEN a command contains `pip|pip3|python -m pip|uv pip` install, `uv add`, `poetry add`, `pipx install|run`, `uv tool install`, or `uvx`, THE SYSTEM SHALL return one pypi PackageRef per package spec.
3. WHEN commands are chained with `&&`, `||`, `;`, `|`, `&`, or newlines, THE SYSTEM SHALL inspect every simple command.
4. WHEN a spec is a local path, URL, VCS reference, tarball/wheel, `workspace:`/`link:`/`file:` spec, or a GitHub `user/repo` shorthand, THE SYSTEM SHALL skip it.
5. WHEN a pip command has `-r <file>` and a file reader is provided, THE SYSTEM SHALL read and parse that requirements file.
6. THE SYSTEM SHALL never throw on any input string.

## Requirement 2: Extract packages from manifests and free text

1. WHEN given `package.json`, THE SYSTEM SHALL return refs for `dependencies`, `devDependencies`, `optionalDependencies`, `peerDependencies`, resolving `npm:` aliases to the real name.
2. WHEN given `requirements*.txt`, THE SYSTEM SHALL return one ref per requirement line, ignoring comments and option lines.
3. WHEN given `pyproject.toml`, THE SYSTEM SHALL return refs from `[project] dependencies`, `[project.optional-dependencies]`, and Poetry dependency tables except `python`.
4. WHEN given arbitrary text (an AI answer, a README), THE SYSTEM SHALL find install commands in plain lines, `$ `-prefixed lines, fenced blocks, and inline code spans, and return deduplicated refs.

## Requirement 3: Judge each package against registry truth

1. WHEN a name is on the curated known-slopsquat list, THE SYSTEM SHALL return `POSSESSED` (or `PHANTOM` if the registry reports it missing) with the curated alternative and its source.
2. WHEN a name is in the popularity dataset and not on the known list, THE SYSTEM SHALL return `ALIVE` without a network call.
3. WHEN the registry returns 404 (or an npm document that is fully unpublished), THE SYSTEM SHALL return `PHANTOM` with the closest popular name as a suggestion when one is within edit distance 2.
4. WHEN the registry cannot be reached, times out, or returns 429/5xx, THE SYSTEM SHALL return `UNKNOWN`.
5. WHEN the package exists, THE SYSTEM SHALL score signals NEWBORN (+2), OBSCURE (+1), LOOKALIKE (+2), PLACEHOLDER (+3), DEPRECATED (+1) and return `POSSESSED` at score >= 3, `RESTLESS` at 1-2, `ALIVE` at 0.
6. THE SYSTEM SHALL produce the same verdict for the same registry responses and the same clock (injectable `now`).

## Requirement 4: Guard Kiro agent tool calls

1. WHEN Kiro sends a `PreToolUse` event for a shell tool (Kiro CLI 3.8: `execute_bash`, `tool_input.command`), THE SYSTEM SHALL inspect the command.
2. WHEN Kiro sends a `PreToolUse` event for a write tool (Kiro CLI 3.8: `fs_write`, `tool_input.path` + `tool_input.text`) targeting a manifest, THE SYSTEM SHALL inspect only packages that are not already in the file on disk.
3. WHEN any inspected package is `PHANTOM` or `POSSESSED` and mode is `block`, THE SYSTEM SHALL write an agent-readable explanation with the replacement to stderr and exit with code 2.
4. WHEN results include `RESTLESS` or `UNKNOWN` only, THE SYSTEM SHALL print a warning to stdout and exit 0.
5. IF the payload is unreadable or an internal error occurs, THEN THE SYSTEM SHALL print a warning and exit 0, unless `failClosed` is set.
6. THE SYSTEM SHALL honor `.banshee.json` (`allow`, `mode`, `failClosed`) in the project root.
7. THE SYSTEM SHALL post every verdict to the local watch server without delaying the agent by more than 300 ms when the server is absent.

## Requirement 5: Offer the guard to any agent

1. THE SYSTEM SHALL provide a stdio MCP server with tools `inspect_packages` and `scan_text`.
2. THE SYSTEM SHALL provide a CLI: `check`, `scan`, `text`, `hook`, `watch`, `mcp`, with `--json`.
3. THE SYSTEM SHALL ship as a Kiro Power that activates on dependency-related keywords.

## Requirement 6: Make the danger visible

1. THE SYSTEM SHALL provide a local watch server that relays verdict events over Server-Sent Events to the web app, bound to 127.0.0.1 on a browser-safe port (default 4666).
2. THE SYSTEM SHALL provide a static web app that judges pasted commands live in the browser, shows the Ghost Census graveyard with live registry re-checks, and plays a synthesized wail when an agent is blocked.
3. THE SYSTEM SHALL mask invented names that are still unregistered in public output.
