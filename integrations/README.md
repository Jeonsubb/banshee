# Banshee in other agents

The same guard that runs as a Kiro hook also runs in Claude Code and Cursor. Banshee reads the agent's hook payload on stdin, checks the packages and links the tool call would use against registry data, and blocks the call with a message that names the package to use instead.

`banshee hook` detects the agent from the payload. `--format auto|kiro|claude|cursor` forces one. The configs below pin a release tag so a later change to the repository cannot change what your agent runs.

## Claude Code

Merge `claude-code/settings.json` into `.claude/settings.json` (this project) or `~/.claude/settings.json` (all projects):

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash|Write|Edit|MultiEdit",
        "hooks": [{ "type": "command", "command": "npx -y github:Jeonsubb/banshee#v0.4.0 hook --format claude", "timeout": 30 }]
      }
    ]
  }
}
```

- `Bash` calls are checked for install commands and for links the command would run or clone (`curl ... | sh`, `git clone`).
- `Write`, `Edit` and `MultiEdit` calls are checked for new dependencies in `package.json`, `requirements*.txt` and `pyproject.toml`. For `MultiEdit`, every edit's `new_string` is checked.
- The same calls cannot change `.banshee.json` or the Banshee user config.
- A block is exit code 2 with the message on stderr, which Claude Code hands back to the model.

## Cursor

Copy `cursor/hooks.json` to `.cursor/hooks.json` (this project) or `~/.cursor/hooks.json` (all projects):

```json
{
  "version": 1,
  "hooks": {
    "beforeShellExecution": [
      { "command": "npx -y github:Jeonsubb/banshee#v0.4.0 hook --format cursor", "timeout": 30 }
    ]
  }
}
```

- Only shell commands are checked. Cursor's `beforeShellExecution` hook does not see file edits.
- Banshee answers with JSON on stdout and exits 0: `{ "permission": "deny" | "allow", "user_message": "...", "agent_message": "..." }`. `user_message` is the first line and the `-` lines of the block message, `agent_message` is the full text. Warnings come back with `permission: "allow"`.

## GitHub Action (pull requests)

`banshee ci` judges what a pull request adds, so a phantom or look-alike package that an agent or a person put into a README, script or manifest fails the check. Add `.github/workflows/banshee.yml`:

```yaml
name: Banshee
on:
  pull_request:
permissions:
  contents: read
jobs:
  banshee:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: Jeonsubb/banshee@v0.4.0
```

Inputs: `fail-on` is `block` (default, exit 2 on a PHANTOM or POSSESSED package or a blocking link), `warn` (also on warnings) or `never` (annotations only); `base` defaults to the base commit of the pull request. Run it by hand with `npx -y github:Jeonsubb/banshee#v0.4.0 ci --base origin/main`.

What it reads:

- The added lines of each changed file (`git diff --unified=0 base...head`), in files of any size. In Markdown only fenced code, inline code and lines starting with `$ ` count. New dependencies in `package.json`, `requirements*.txt` and `pyproject.toml` are compared with the base version.
- Lockfiles (by file name), `node_modules/`, binary files and files matching `.banshee-ignore` are skipped, and the step summary lists each skipped file with its reason.
- At most 150 packages and 30 domain lookups per run, within 20 seconds. The summary says how many were not checked, and Banshee lets those through.

Trust rules, because the pull request author controls the head:

- `.banshee-ignore` and `.banshee.json` are read from the base commit. A pull request cannot add its own exceptions, and the first one that adds `.banshee-ignore` is scanned without it.
- Project `allow` entries are never honoured in CI. Only `failClosed` is taken from `.banshee.json`.
- There are no inline ignore markers.
- The workflow file itself decides whether Banshee runs. Protect `.github/workflows/` with a CODEOWNERS rule or branch protection (require the Banshee check and a review for changes to the workflow). In this repository `uses: ./` runs the code of the pull request, so the check is advisory for changes to Banshee itself.

`.banshee-ignore` has one glob per line, `#` for comments. Globs match from the repository root: `*` stays inside a path segment, `**` crosses `/`, and a glob also covers everything below it (`docs/` ignores the whole directory). Negation is not supported.

## Configuration

Both agents use the same `.banshee.json` and `~/.config/banshee/config.json` as the Kiro hook (`allow`, `mode`, `failClosed`). If Banshee cannot reach a registry it lets the call through and says so, unless `failClosed` is set.
