# Requirements: Banshee everywhere (v0.4)

## Introduction

Banshee is one layer of defense: it checks names an AI hands you (packages, install URLs, links in answers) against registries the second before you or your agent act. v0.4 does two things. It sits next to the layers that already exist instead of pretending to replace them (an opt-in list of already-reported phishing URLs), and it reaches the places where AI-written names are trusted but no guard sits yet: other coding agents (Claude Code, Cursor), pull requests (a GitHub Action), the registries themselves (a hash-only feed of invented names), and phones (the website as an installable share target).

## Requirements

### 1. Known-bad layer (opt-in)
1. THE system SHALL accept a list of reported phishing URLs (plain text, one URL per line) and match links against it by exact URL (normalized) and by exact host.
2. WHEN a link matches, THE link verdict SHALL be POSSESSED with signal `REPORTED` naming the list and its fetch date, regardless of other scores; official brand domains and top-50k registrables still match only by exact URL, never by host (a reported page on a big platform must not block the platform).
3. THE Chrome extension SHALL offer this as an off-by-default setting "Also use OpenPhish's list of reported phishing (personal, non-commercial use)", fetch the community feed at most every 12 hours from the service worker, keep it in `chrome.storage.local`, and keep working when the fetch fails.
4. THE engine SHALL never send the user's URLs anywhere for this check; matching is local.

### 2. Other coding agents
1. THE hook SHALL accept Claude Code PreToolUse payloads (`tool_name` `Bash`, `Write`, `Edit`, `MultiEdit`) with the same behaviour as Kiro (exit 2 and stderr to block), including `MultiEdit` `edits[].new_string` and the config guard for those write tools.
2. THE hook SHALL accept Cursor `beforeShellExecution` payloads (`{ command, cwd, hook_event_name }`) and answer on stdout with `{ "permission": "allow" | "deny", "user_message", "agent_message" }`, exit 0.
3. `banshee hook --format auto|kiro|claude|cursor` SHALL select the protocol; `auto` SHALL detect it from the payload.
4. THE repository SHALL ship copy-paste configs for Claude Code (`.claude/settings.json`) and Cursor (`.cursor/hooks.json`).

### 3. Pull requests (CI)
1. `banshee ci --base <ref> [--head <ref>]` SHALL scan only lines added between the two refs, in text files, for install commands (packages) and command URLs, using the same judges.
2. In Markdown it SHALL scan fenced code blocks, inline code and lines starting with `$ `; in other files every added line. A `curl … | sh` in documentation counts as `exec` (people and agents run documented commands).
3. IT SHALL print GitHub annotations (`::error file=…,line=…::…` for blocking verdicts, `::warning …` for warnings), append a Markdown table to `$GITHUB_STEP_SUMMARY` when set, and exit 1 when anything blocks (`--fail-on block|warn|never`, default `block`).
4. THE repository SHALL ship `action.yml` (composite, Node 20) and use it on itself in `.github/workflows/banshee.yml` for pull requests.

### 4. Pre-claim feed for registries
1. `node census/feed.mjs` SHALL write `feed/invented-names.v1.json` from `census/results.json`: one entry per invented name with ecosystem, SHA-256 of the normalized name, how many models and prompts produced it, and whether it was unclaimed, scope-protected or already registered at census time. No clear-text name of an unclaimed entry.
2. `docs/preclaim.md` SHALL explain how a registry can use the feed (hash candidate names, reserve matches) and why it is hash-only.

### 5. Phones (website as share target)
1. THE website SHALL be an installable PWA with a Web Share Target, so on Android a text message can be shared to Banshee and judged in the Séance immediately.
2. Séance SHALL read `?text=`, `?url=` and `?title=` on load and run.
