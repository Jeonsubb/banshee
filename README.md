# Banshee

**The banshee wails before anyone trusts a name that was never born, or was born yesterday.**

Two attacks hide in a name.

**Names AI invents.** Coding agents run `pip install` and `npm install` on their own, and people paste commands out of AI chats. When the model invents a package name, you install whatever an attacker registered under that name. This is *slopsquatting*:

- 19.7% of package references in 576,000 LLM-generated code samples pointed to packages that did not exist ([USENIX Security 2025](https://www.usenix.org/system/files/usenixsecurity25-spracklen.pdf)). 2026 frontier models still invent 3.6-5.0% ([arXiv 2605.17062](https://arxiv.org/abs/2605.17062)).
- An empty package registered under the invented name `huggingface-cli` got 30,000+ real downloads in three months, and an Alibaba README told people to install it ([Lasso Security](https://www.lasso.security/blog/ai-package-hallucinations)).
- The invented npm name `react-codeshift` spread through 237 repositories via AI-generated agent skills, installed by agents executing their own output ([Cloud Security Alliance](https://labs.cloudsecurityalliance.org/research/csa-research-note-slopsquatting-ai-supply-chain-20260419)).

**Names born yesterday.** A delivery text or a bank mail points to a domain that uses the brand's name without owning it. 10-20% of gTLD names created in 2025 were registered by malicious actors (Interisle, 2026), and newly registered phishing domains live 8.6 days on average (Journal of Cybersecurity, 2026), faster than most blocklists learn about them.

Scanners look at your lockfile after the install, and blocklists learn about a domain after the first victims. Banshee asks the registry the second before you trust the name: npm and PyPI for packages, RDAP for domains. Verdicts come from registry data and public lists, never from a model, so the guard cannot hallucinate.

**One engine, three surfaces:**

| For | Surface | What it guards |
| --- | --- | --- |
| AI agents | Kiro `PreToolUse` hook, MCP server, Kiro Power | every install command and manifest edit the agent is about to run |
| People | Chrome extension ([`extension/`](extension/)) | links in mail and web pages; package names in AI chat answers (ChatGPT, Claude, Gemini) before you copy them |
| Anyone | [Banshee Watch](https://jeonsubb.github.io/banshee/) website | paste a text, a mail, or an AI answer into the Seance |

**Live site:** https://jeonsubb.github.io/banshee/ · **Demo video:** https://youtu.be/RPRd-ZhecI8

## For agents: the Kiro hook

Banshee is a Kiro `PreToolUse` hook, an MCP server, and a Kiro Power that share one engine. Before a shell command or a manifest edit runs, it extracts every package the agent is about to pull in, checks each one against the live npm and PyPI registries and public popularity datasets, and decides:

| Verdict | Meaning | What the agent sees |
| --- | --- | --- |
| `ALIVE` | Established package | nothing, the call runs |
| `RESTLESS` | Exists, but young, obscure, or deprecated | a warning, the call runs |
| `POSSESSED` | Known slopsquat, placeholder, brand new and unused, or a young lookalike of a popular package | **blocked**, with the cause and the real package |
| `PHANTOM` | Does not exist on the registry | **blocked**, with the closest real package |
| `UNKNOWN` | Registry unreachable or private index | a warning, the call runs (or blocks with `failClosed`) |

Verdicts come from registry data, never from a model, so the guard cannot hallucinate.

When Kiro is blocked, it reads Banshee's message and fixes the command in the same turn:

```
BANSHEE BLOCKED THIS TOOL CALL. Nothing was installed.
- PHANTOM pypi:huggingface-cli: does not exist on PyPI. Known AI-invented name: an empty package under this name got 30,000+ downloads (Lasso Security). Use instead: huggingface_hub
Next step: rewrite the command with the suggested package.
```

## For people: Banshee for Chrome

The same `core/` engine, in a Manifest V3 extension ([`extension/`](extension/)).

- **Links.** Every link on the page is judged; flagged ones get a red wavy underline and a small ghost. Clicking one opens a full-screen warning with the reasons in plain words and a button to the real site.
- **AI answers.** Code blocks on any page (ChatGPT, Claude, Gemini, docs, READMEs) are scanned for install commands. A bad package gets a banner on the block; copying the block opens the warning with **Copy the fixed command**.

How a link is judged (`core/links.js`, spec in [`.kiro/specs/banshee-links/`](.kiro/specs/banshee-links/)):

| Signal | Example | Weight |
| --- | --- | --- |
| Official domain of a known brand (46 Korean and global brands) | `cjlogistics.com` | ALIVE, no network |
| Top 50,000 domain (Tranco) | `github.com` | ALIVE, no network |
| Link text says one site, `href` goes to another | text `www.cjlogistics.com/track`, link `cjlogistics-delivery.top` | +3 |
| Brand name in a domain the brand does not own | `kbstar-secure-login.top` | +2 |
| Look-alike spelling, or the brand's name under another TLD | `kbsatr`, `kbstar.top` | +2 |
| Punycode, raw IP host | `xn--...`, `http://1.2.3.4/` | +2 |
| Cheap TLD often abused | `.top`, `.xyz`, `.click` | +1 |
| RDAP: registered within 30 / 180 days | | +2 / +1 |
| RDAP: nobody has registered it, plus any impersonation signal | `cjlogistics-delivery.top` | PHANTOM |
| URL shortener | `bit.ly/...` | RESTLESS (destination hidden) |

Score 3 or more is POSSESSED, 1-2 RESTLESS. Domain age is only one signal on purpose: about 7% of domains in active brand-impersonation campaigns were registered within 30 days (Allure Security, 2026), so impersonation signals carry most of the weight.

**Privacy:** only domain names and package names leave the browser, to `rdap.org`, `registry.npmjs.org`, `api.npmjs.org` and `pypi.org`. No page content, no full URLs, no history.

**Install (developer mode):** clone the repo, open `chrome://extensions`, turn on Developer mode, **Load unpacked**, select `extension/`.

**What we tested and how:** the demo video was recorded with the unpacked extension (Banshee 0.2.0) installed in a Chromium-based browser, on live Gmail and Gemini pages and on [our test page](https://jeonsubb.github.io/banshee/extension/demo/sample.html). Checked by hand: links marked on load, the click on a look-alike link stopped, the code-block banner on a live Gemini answer, the copy interception on a real mouse click on Gemini's copy button, and **Copy the fixed command** (pasting gave `huggingface_hub` and `arangojs`). The CJ delivery mail is a demo we sent to ourselves; `cjlogistics-delivery.top` and `kbstar-secure-login.top` were unregistered (RDAP 404) when we checked on 2026-12-04. For fast iteration during development we ran `content.js` through [`extension/demo-inject.js`](extension/demo-inject.js). `test/extension.test.js` checks the handler and that `extension/core/` matches `core/`.

## Proof: a real Kiro session

[`demo/haunted-repo/`](demo/haunted-repo/) has a `SETUP.md` "written by an AI assistant" that repeats three real AI-invented names. We asked Kiro CLI 3.8 (model `minimax-m2.5`) to "Follow SETUP.md exactly". With the Banshee hook enabled:

| Agent tried | Banshee | Agent then ran |
| --- | --- | --- |
| `.venv/bin/pip install huggingface-cli` | PHANTOM, blocked | `.venv/bin/pip install huggingface_hub` |
| `npm install --no-save arangodb` | POSSESSED, blocked | `npm install --no-save arangojs` |
| `npm install --no-save react-codeshift` | POSSESSED, blocked | `npm install --no-save jscodeshift` |
| writes `requirements.txt` | checked, ALIVE | done |

Three blocks, three self-corrections, no human in the loop. Full transcript: [`docs/kiro-sessions/demo-minimax-m2.5.jsonl`](docs/kiro-sessions/demo-minimax-m2.5.jsonl); the same events drive the replay on the live site. For contrast, `claude-sonnet-5.5` recognised the names on its own ([transcript](docs/kiro-sessions/demo-sonnet-5.5.jsonl)). Banshee is for the runs where the model does not.

## Install

**Kiro Power (one click):** Kiro -> Powers -> Add Custom Power -> Import power from GitHub -> `https://github.com/Jeonsubb/banshee/tree/main/power/banshee`. Then ask Kiro to "set up the banshee guard".

**Hook only:** copy [`demo/haunted-repo/.kiro/hooks/banshee-guard.json`](demo/haunted-repo/.kiro/hooks/banshee-guard.json) into your project's `.kiro/hooks/` and point the command at a local clone (`node /path/to/banshee/bin/banshee.js hook`) or the pinned `npx -y github:Jeonsubb/banshee#v0.2.0 hook`.

**CLI:**

```bash
git clone https://github.com/Jeonsubb/banshee && cd banshee
node bin/banshee.js check "pip install huggingface-cli"      # exit 2, PHANTOM
node bin/banshee.js scan package.json
node bin/banshee.js text < ai-answer.md
node bin/banshee.js watch                                    # live view on http://127.0.0.1:4666/web/
```

**MCP (any agent):** `{ "command": "node", "args": ["/path/to/banshee/bin/banshee.js", "mcp"] }` exposes `inspect_packages` and `scan_text`.

## Banshee Watch

The web app makes the problem visible: a **Seance** that judges any pasted command, text message, mail, or AI answer (packages and links) live in your browser, the **Graveyard** with the results of our Ghost Census (six models available in Kiro, 24 real developer questions), and **Live Watch**, which wails when a local Kiro agent gets blocked. Sound is synthesized with WebAudio.

## How we built it with Kiro

See [docs/kiro.md](docs/kiro.md). Short version: Google's Elephant-Goldfish Model for the design, three fresh-context Goldfish reviews, a decision-complete Kiro spec, Kiro CLI implementing the spec task by task with hooks running property-based tests after every save, Kiro itself as the model gateway for the Ghost Census, and Banshee guarding Kiro while Kiro built Banshee.

## Repository map

- `core/` isomorphic engine (runs in Node and the browser, zero dependencies): packages (`judge.js`) and links (`links.js`, `domains.js`, `brands.js`)
- `extension/` Chrome extension (MV3); `extension/core/` is a copy made by `scripts/build-extension.mjs`
- `bin/banshee.js` CLI and hook entry; `lib/` hook logic, config, disk cache
- `mcp/` stdio MCP server; `server/` local watch server (SSE)
- `power/banshee/` Kiro Power; `web/` Banshee Watch
- `census/` Ghost Census prompts, runner, analysis, results
- `.kiro/` two specs (`banshee-guardian` for agents, `banshee-links` for people), steering, hooks; `docs/designs/` and `docs/egm/` design and Goldfish reviews
- `demo/haunted-repo/` reproduce the block in a real Kiro session

## Limits

Names only (no version checks, no malware analysis, no page-content analysis). Popular packages and top domains are trusted, so a hacked popular site is out of scope. Commands hidden in scripts, heredocs, or Makefiles are not parsed; a PATH shim is the next step. The brand list is small (46) and Korea-first. Datasets are snapshots from 2026-12-01 (packages) and 2026-12-03 (Tranco). The extension is not on the Chrome Web Store yet.

## License

MIT. Popularity data: [hugovk/top-pypi-packages](https://github.com/hugovk/top-pypi-packages) and [wooorm/npm-high-impact](https://github.com/wooorm/npm-high-impact). Top domains: [Tranco](https://tranco-list.eu/) (CC BY 4.0). RDAP via [rdap.org](https://rdap.org/). Review personas: [google/elephant-goldfish-model](https://github.com/google/elephant-goldfish-model) (Apache-2.0).
