# Design: Banshee for agent links (v0.3), revision 2

Revision 2 folds in the Goldfish review (`docs/egm/agent-links-critic.md`, resolutions in `docs/egm/agent-links-resolution.md`). Where this section and the v1 text below disagree, **this section wins**.

## v2 decisions (authoritative)

1. **Kinds.** `exec`, `git`, `install`, `fetch`, `other`, and `text` (prose from `banshee text` / MCP). Interpreters for `exec`: `sh bash zsh dash ksh fish python python3 python3.* perl ruby php node deno bun pwsh powershell iex Invoke-Expression`, plus consumers `eval`, `source`, `.` of a `$( … )` / `<( … )` that fetches. Pipe stages skip wrappers `sudo` (and its flags), `env` (and `VAR=val`), `command`, `exec`, `nohup`, `time`; compare `baseName` of the stage head.
2. **Pipeline-aware scan.** Do not use `splitCommands` (it drops `|`). Walk `tokenize()` output, split on `&& || ; \n` into segments and on `|` into stages. Recurse into `$( … )`, backticks and `<( … )` words. If any stage of any segment is an exec consumer of a fetcher, **every** URL in the whole command is `exec` (covers `U=https://…; curl $U | sh`). `curl -o F URL` / `wget -O F URL` followed in a later segment of the same command by an interpreter or `chmod +x F && ./F` on the same file name makes that URL `exec`.
3. **Hosts.** `normalizeRemote(u)` turns `ssh://[user@]host[:port]/…`, `git://…`, `git+https://…`, `git+ssh://…`, `git+git://…` and scp-like `[user@]host:path` into `https://<host>/`. Cut any URL at the end of the authority before `parseHost`. Scheme-less first positional argument of `curl`/`wget`/`iwr`/`irm` is accepted when `parseHost` succeeds and it has a dot and no `/` before the host. Do **not** run `extractUrls` on commands. An `http(s)://` token whose host still fails to parse is kept as `{ host: '', kind, unparsable: true }`.
4. **Local hosts ignored** (`isLocalHost(parsedHost.host)`): `localhost` and `*.localhost`, `127.0.0.0/8`, `0.0.0.0`, `10/8`, `172.16/12`, `192.168/16`, `169.254/16`, `100.64/10`, `::1`, `[::1]`, `fc00::/7`, `fe80::/10`, IPv4-mapped loopback, and the suffixes `.local .localhost .internal .test .example .invalid .lan .corp .home .intranet .home.arpa .private`.
5. **Judging.** Group CommandUrls by registrable. Network (RDAP via `judgeLinks`) only for registrables that have at least one `exec`, `git` or `install` URL; others are judged statically (the same scorer with a registry that answers `{status:'error'}` instantly, so no `NEWBORN`/`UNREGISTERED`, and the verdict can only come from static signals). At most 8 networked registrables per hook call (the rest UNKNOWN with `UNREACHABLE: skipped, too many links`), one overall 3 s deadline (late ones UNKNOWN), run concurrently with `judgeAll` for packages.
6. **Blocking** (`classifyLinkBlocking(groups, cfg)` in `core/links.js`, used by hook, CLI and MCP): a registrable blocks when one of its URLs has kind `exec`/`git`/`install` and the verdict is PHANTOM or POSSESSED; or kind `exec` and the verdict is RESTLESS with any of `TEXT_MISMATCH PUNYCODE LOOKALIKE BRAND_IN_NAME SHARED_HOST_BRAND IP_HOST SHORTENER`; or kind `exec` and (UNKNOWN or unparsable) with `cfg.failClosed`. `fetch`/`other`/`text` never block; they warn when not ALIVE.
7. **Allow.** `web:<domain>` entries are lowercased, `www.` stripped, reduced to the registrable, and compared to the link's registrable. Bare entries never match links. `web:` entries are honored only from the user config (`~/.config/banshee/config.json` path used by `lib/config.js`), never from the project `.banshee.json` (a cloned repo must not allow its own domain); `loadConfig` drops them from the project file with a warning.
8. **Messages.** `formatCombinedBlock(packageVerdicts, linkGroups)`: first line `BANSHEE BLOCKED THIS TOOL CALL. Nothing was run.`; package `-` lines as today; one `-` line per blocked registrable: `- PHANTOM link github-cli-releases.top (curl | sh): <sentences>. Official site: github.com`; then one `Next step:` line covering what is present: for packages the existing text; for links `Get the tool from the official site's own install instructions, do not guess an installer URL on it, or ask the user. If the domain is right, the user can add "web:<registrable>" to allow in their user config.` Sentences come from a fixed map: TEXT_MISMATCH -> "the text names another site", BRAND_IN_NAME -> "uses the <brand> name, but the domain is not theirs", LOOKALIKE -> "is spelled like <brand>", PUNYCODE -> "uses look-alike letters", IP_HOST -> "is a raw IP address", SHORTENER -> "hides where it goes", RISKY_TLD -> ".<tld> is cheap and often abused", NEWBORN -> "was registered <n> days ago", YOUNG -> "was registered <n> days ago", UNREGISTERED -> "nobody has registered it, so anyone could put an installer there". Package-only blocks keep the old first line exactly (`Nothing was installed.`) so existing tests and transcripts stay valid.
9. **Cache.** `withDiskCache` wraps `lookupDomain` (key `web:<registrable>`), stores `found`/`missing` with the normal TTL and `error` for 60 s.
10. **Events and privacy.** Link events set `action` to the redacted command. `redactAction` also hides `Authorization: …`/`-H 'Authorization…'`, `-u user:pass`, `--user user:pass`, and query params named `token key secret sig signature password X-Amz-Signature access_token`. README states that registrable domains of URLs in agent commands are sent to rdap.org.
11. **CLI / MCP.** `check` loads the same config as the hook and exits 2 under `classifyLinkBlocking`; `text` and MCP `inspect_links` use kind `text` (never block), cap 20 distinct registrables; MCP dispatch uses a name -> handler map; `--json` output becomes `{ packages, links }`; empty table text becomes `no packages or links found`.
13. **Developer brands** (agents fetch installers, so impersonation of developer tools matters most here). Append to `BRANDS` in `core/brands.js`, domains only where certain: GitLab `gitlab.com` [gitlab]; Docker `docker.com docker.io` [docker, dockerhub]; Rust `rust-lang.org rustup.rs crates.io` [rustup]; Node.js `nodejs.org` [nodejs]; NodeSource `nodesource.com` [nodesource]; npm `npmjs.com npmjs.org` [npmjs]; Python/PyPI `python.org pypi.org` [] (no keyword: `pypi` is one letter from PyPy); Homebrew `brew.sh` [homebrew]; Hugging Face `huggingface.co` [huggingface]; Ollama `ollama.com` [ollama]; Anaconda `anaconda.com anaconda.org` [anaconda]; Anthropic `anthropic.com claude.ai claude.com` [anthropic]; OpenAI `openai.com chatgpt.com` [openai, chatgpt]; NVIDIA `nvidia.com` [nvidia]. Tests: each official domain is ALIVE with no network call; `docker-install.top`, `rustup-init.click`, `homebrew-sh.xyz`, `nvidia-drivers.top` get BRAND_IN_NAME; top-50k domains near a keyword (for example `llama.com` if present in the list) stay ALIVE.
14. **Heredoc and here-string bodies are data unless an interpreter reads them** (task 6). `core/command-urls.js` cuts `<<WORD`, `<<-WORD`, `<<'WORD'` and `<<"WORD"` bodies out of the command (outside single quotes and comments, only when the terminator line exists; otherwise the text is scanned as before) and treats them like a here-string `<<< word`. The body is scanned as commands when the stage that reads it is an interpreter or consumer that takes its program from stdin (`bash`, `sudo bash`, `sh -s`, `python3 -`, `source /dev/stdin`; same test as pipe stages), or when a later stage of the same pipeline is one (`cat <<EOF | sh`). Otherwise its URLs get kind `other`, and the body never sets "exec" for the whole command. Command substitutions in an unquoted heredoc body and in a here-string still run, so they are always walked.
12. **Out of scope:** `--index-url`/`--registry`/`npm config set registry` and manifest URL dependencies; inline interpreters (`python -c`, `node -e`); scripts fetched in one tool call and run in a later one; abuse of trusted hosts (top-50k domains such as `raw.githubusercontent.com`, `gist.github.com`, `pastebin.com`, and shared hosts such as `*.vercel.app` unless a brand keyword hits); `links: off|static` config.

## v1 text (superseded where it conflicts)


Same rules as `.kiro/steering/tech.md`: `core/` stays isomorphic (no `node:` imports), side effects are injected, verdicts never come from a model.

## Contract

### `core/command-urls.js` (new)

```js
/** @typedef {'exec'|'git'|'install'|'fetch'|'other'} UrlKind */
/** @typedef {{ url: string, host: string, kind: UrlKind }} CommandUrl */
export function extractCommandUrls(command) // -> CommandUrl[]
export function isLocalHost(host)           // -> boolean (Req 1.3)
```

- Split the command into segments on `&&`, `||`, `;` and newlines, keeping pipes inside a segment. Reuse the tokenizer in `core/parse-command.js` if it exposes one; otherwise a quote-aware split is enough.
- `exec`: the segment contains `curl`/`wget`/`iwr`/`irm`/`Invoke-WebRequest` and a later pipe stage starts with `sh|bash|zsh|dash|python|python3|node|iex|Invoke-Expression`, or the URL sits inside `<( … )` or `$( … )` passed to `sh|bash|zsh -c` or as a process substitution argument to those shells.
- `git`: `git clone|submodule add|remote add|pull|fetch` followed by a URL or scp-like address (`git@github.com:owner/repo.git` -> host `github.com`).
- `install`: the URL is an argument of a package-manager install command (`pip install`, `pip3 install`, `uv pip install`, `uv add`, `pipx install`, `npm i|install|add`, `pnpm add|i`, `yarn add`, `bun add|i`, `npx`). `git+https://` and `git+ssh://` prefixes are stripped before host parsing.
- `fetch` / `other`: as in requirements.
- Hosts are parsed with `parseHost` from `core/domains.js`; URLs that do not parse are dropped. Dedupe by `url` + `kind` (keep the strongest kind for the same URL: exec > install > git > fetch > other).
- Never throws: wrap the body and return `[]` on any internal error.

### `core/links.js`

- `LinkRef.source` gains `'command'`; `LinkRef` gains optional `kind` (copied from `CommandUrl`). No scoring change.

### `core/messages.js`

```js
export function formatLinkBlockMessage(verdicts) // verdicts: LinkVerdict[] to block -> string
```

Shape (the first line matches the package message so Kiro reads one format):

```
BANSHEE BLOCKED THIS TOOL CALL. Nothing was run.
- PHANTOM link github-cli-releases.top (curl … | sh): uses the GitHub name, but the domain is not theirs. Nobody has registered it, so anyone could put an installer there. Official site: github.com
Next step: get the tool from the official site or ask the user. If this domain is right, ask the user to add "web:github-cli-releases.top" to "allow" in .banshee.json.
```

- One `-` line per verdict: verdict, `link`, host, the command fragment (`curl … | sh`, `git clone`, `pip install`), the reasons from `formatLinkWarning` evidence in plain words, `Official site:` when `suggestion` exists.
- `formatLinkWarnLine(v)` returns `banshee warning: <formatLinkWarning(v)>` for RESTLESS / UNKNOWN / non-blocking kinds.
- When packages are also blocked, `runHook` prints the package block message first, then the link lines without repeating the first line.

### `lib/hook.js`

- After package extraction, for each shell command string: `extractCommandUrls(cmd)`, drop `isAllowed({ ecosystem: 'web', name: registrable }, cfg.allow)`, build `LinkRef`s, `await judgeLinks(refs, { registry, now })`.
- Blocking set: `(PHANTOM|POSSESSED) && kind in {exec, git, install}`, plus `UNKNOWN && kind === 'exec' && cfg.failClosed`.
- Warn mode (`cfg.mode === 'warn'`) behaves like packages: same text prefixed with `BANSHEE WOULD HAVE BLOCKED …`.
- Event `results` gain entries `{ ecosystem: 'web', name: host, verdict, signals, suggestion }`.
- `refs.length === 0` early return must not skip link checks: return early only when there are neither packages nor links.

### `lib/disk-cache.js`

- `withDiskCache` also wraps `lookupDomain` with key `web:<registrable>`; same TTL; settled results only (status `found` or `missing`), never `error`.

### `bin/banshee.js` and `mcp/server.js`

- `check` and `text` print link rows in the same table (`ECO` = `web`, `NOTE` = signal ids and `official <domain>`), exit 2 under the same blocking rule as the hook.
- MCP tool `inspect_links`: `{ text?: string, urls?: string[] }`; returns `{ links: [{ url, host, verdict, line }] }` where `line = formatLinkWarning(v) || 'ALIVE <host>'`.

## Tests

- `test/command-urls.test.js`: a table of at least 20 commands (curl|sh, wget -qO- | bash, bash <(curl …), sh -c "$(curl -fsSL …)", iwr … | iex, git clone https, git clone scp-like, git+https in pip and npm, pip install https://…/x.whl, npm i https://…/x.tgz, plain curl, localhost and 10.x ignored, quoted URLs, URLs with ports and paths) with expected `{ host, kind }`; property: never throws and every result has a parseable host that is not local.
- `test/hook.test.js`: fixture registry with `web:` keys. Cases: exec on PHANTOM look-alike blocks (exit 2, message lines); git clone from github.com runs with no network call (registry spy); fetch-only POSSESSED warns; `allow: ["web:…"]` skips; failClosed + UNKNOWN exec blocks; package + link blocked together give one message.
- `test/disk-cache.test.js`: `lookupDomain` cached; errors not cached.
- `test/mcp.test.js`: `inspect_links` returns lines.

## Out of scope

Scripts downloaded in one step and run in a later tool call (`curl -o x.sh …` then `sh x.sh`) only get the `fetch` warning. Redirect chains and URL shorteners are not followed.
