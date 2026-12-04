# Banshee for Chrome (for everyone)

The same engine as the Banshee Kiro hook, in your browser. It wails before you:

- **click a link that dresses up as someone else**: a domain that uses your bank's or courier's name without owning it, a look-alike spelling, a domain nobody has registered, one registered days ago, a raw IP, punycode, a shortened link, or a link whose text says one site and goes to another;
- **copy a package that should not exist** from an AI answer (ChatGPT, Claude, Gemini) or any page with code: invented names (PHANTOM) and known or likely slopsquats (POSSESSED).

Flagged links get a red wavy underline and a small ghost. Clicking one opens a full-screen warning with the reasons in plain words and a button to the real site. Code blocks with bad packages get a banner; copying one opens the warning with **Copy the fixed command**.

Verdicts come from registry data (RDAP for domains, npm and PyPI for packages) plus public lists (Tranco top domains, official brand domains, popularity datasets). No AI model decides anything.

## Install (developer mode)

1. Download or clone https://github.com/Jeonsubb/banshee
2. Open `chrome://extensions`, turn on **Developer mode**
3. **Load unpacked** and select the `extension/` folder

The engine in `extension/core/` is a copy of the repo's `core/`, made by `node scripts/build-extension.mjs`.

## Reported phishing (optional, off by default)

Tick **Also use OpenPhish's list of reported phishing (personal, non-commercial use)** in the popup. The extension then downloads OpenPhish's public feed (`raw.githubusercontent.com/openphish/public_feed`) at startup and every 12 hours, keeps it in `chrome.storage.local`, and matches links against it in the browser. A link whose exact URL is listed is POSSESSED ("This page was reported as phishing (OpenPhish)."). On a domain that is not official, not in the top 50,000 and not a shared host, a listed host or a listed path also counts. A list older than 72 hours is ignored and the popup says "list expired". If a download fails, the old list stays.

OpenPhish's terms limit the public feed to personal, non-commercial use. Only the browser extension uses a list in v0.4. The Kiro hook, CLI, MCP server and CI check do not load one.

## Privacy

Only domain names and package names leave the browser, to `rdap.org`, `registry.npmjs.org`, `api.npmjs.org` and `pypi.org`. No page content, no URLs with paths, no browsing history. Settings stay in `chrome.storage.sync`. With the OpenPhish option on, the extension also downloads the feed from `raw.githubusercontent.com`; nothing about your browsing is sent with that request.

## Files

- `manifest.json` (MV3), `background.js` (service worker, wires messages), `handler.js` (pure handler, also used in tests and demos)
- `content.js` + `content.css` (marks links and code blocks, the warning overlay, the synthesized wail)
- `popup.html` / `popup.js` (per-tab counts and toggles, the OpenPhish option and its list status)
- `known-bad.js` (downloads, stores and reloads the OpenPhish list; pure, storage and fetch are injected), `known-bad-status.js` (the popup status line)
- `demo-inject.js` (runs `content.js` on a page without installing the extension, for recordings)
