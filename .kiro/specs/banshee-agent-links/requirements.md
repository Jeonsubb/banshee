# Requirements: Banshee for agent links (v0.3)

## Introduction

v0.1 stops an agent from installing a package name that was never registered. v0.2 stops a person from clicking a look-alike link. v0.3 closes the gap between them: an agent that follows AI-written setup notes can also run `curl https://<look-alike>/install.sh | sh` or `git clone` from a domain that impersonates a brand. The same link judge (`core/links.js`, RDAP plus public lists, never a model) now runs inside the PreToolUse hook, the CLI and the MCP server.

## Requirements

### Requirement 1: find the links a shell command would use

**User story:** As a developer letting an agent run commands, I want Banshee to see every remote location a command fetches from, so that a look-alike domain cannot hide inside a one-liner.

1. WHEN a shell command contains an http(s) URL, a `git+https://` / `git+ssh://` URL, or an scp-like git address (`git@host:owner/repo`), THE system SHALL extract it with the host and a `kind`.
2. THE system SHALL classify `kind` as `exec` when the fetched content is piped or substituted into an interpreter (`| sh`, `| bash`, `| zsh`, `| python`, `| node`, `| iex`, `bash <(curl …)`, `sh -c "$(curl …)"`), `git` for `git clone` / `git submodule add` / `git remote add` / `git pull <url>`, `install` for a URL given to `pip`, `uv pip`, `pipx`, `npm`, `pnpm`, `yarn`, `bun` or `npx`, `fetch` for `curl`, `wget`, `Invoke-WebRequest`, `iwr`, `irm` without an interpreter, and `other` for any other URL.
3. THE system SHALL ignore loopback, private and link-local addresses (`localhost`, `127.0.0.0/8`, `::1`, `0.0.0.0`, `10/8`, `172.16/12`, `192.168/16`, `169.254/16`) and the reserved names `.local`, `.localhost`, `.internal`, `.test`, `.example`, `.invalid`.
4. THE extractor SHALL never throw, for any input string.

### Requirement 2: judge and block in the hook

1. WHEN a PreToolUse shell command has extracted links, THE hook SHALL judge them with `judgeLinks` (the same judge as the extension).
2. IF a link of kind `exec`, `git` or `install` is PHANTOM or POSSESSED and the mode is `block`, THEN THE hook SHALL exit with code 2 and a message that names the domain, the reasons in plain words, the official site when one is known, and the next step.
3. IF a link of kind `fetch` or `other` is PHANTOM or POSSESSED, THEN THE hook SHALL let the call run and print a `banshee warning:` line.
4. WHEN a link is RESTLESS or UNKNOWN, THE hook SHALL print a warning and let the call run, except that UNKNOWN on an `exec` link SHALL block when `failClosed` is true.
5. WHERE `.banshee.json` lists `web:<registrable domain>` in `allow`, THE hook SHALL skip that domain.
6. WHEN both packages and links are blocked in one command, THE hook SHALL send one message that lists both.
7. THE live-watch event SHALL include link verdicts with `ecosystem: 'web'`.

### Requirement 3: cache and latency

1. THE CLI and hook SHALL cache RDAP results in the existing disk cache (key `web:<domain>`, same TTL), so repeated commands do not repeat lookups.
2. Links to the top 50,000 domains and official brand domains SHALL be judged without a network call (existing fast path).

### Requirement 4: CLI and MCP

1. `banshee check "<command>"` SHALL print link rows (`ECO` = `web`) next to package rows and exit 2 when the hook would block.
2. THE MCP server SHALL expose `inspect_links` (input: `text` or `urls`) returning one verdict per link with the same plain-language line as the extension (`formatLinkWarning`).
