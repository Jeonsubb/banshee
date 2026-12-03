# Banshee Watch (web/)

Static web app. No bundler, no dependencies. It imports the same engine the Kiro hook uses: `../core/index.js`.
Serve the **repo root** (not `web/`), because `web/` imports `../core/` and `../census/results.json`.

```bash
python3 -m http.server 8787          # then open http://127.0.0.1:8787/web/
# or
node bin/banshee.js watch            # serves the repo root on http://127.0.0.1:4666 and streams hook events
```

Hosted: https://jeonsubb.github.io/banshee/ (root `index.html` redirects to `web/`).

## Sections

| Section | What it does |
| --- | --- |
| Hero | Pitch, analog EMF meter, "Hear the Banshee" (needs a click: browsers only start audio after a gesture). Counters come from the census. |
| Séance | Paste a command, `package.json`, `requirements.txt`, `pyproject.toml`, or an AI answer. Each package is judged live in the browser against registry.npmjs.org / pypi.org (both allow CORS). PHANTOM / POSSESSED trigger the wail: synthesized scream, red flash, shake, a ghost rising from the row, and the exorcism line with the real package. |
| Graveyard | Ghost Census from `../census/results.json`. Named entries are re-checked live (concurrency 4). Unregistered names ship masked (no name, SHA-256 only) and show "UNCLAIMED as of <date>". Falls back to the three published cases if the file is missing. |
| Live Watch | `EventSource` on `http://127.0.0.1:4666/events` (event `verdict`). Blocked events open the full-screen takeover; a later allowed install of the suggested package shows "EXORCISED · Agent self-corrected". Without a watcher, "Replay recorded Kiro CLI session" plays `replay/kiro-session.json` and labels it as a replay. |
| Install | Power, hook, MCP and CLI snippets; verdict key; evidence with links. |

## URL parameters (for recording)

| Param | Effect |
| --- | --- |
| `scene=hero\|seance\|graveyard\|watch\|install` | Scrolls to the scene and shows only that scene (focus mode). Add `focus=0` to keep the full page. |
| `cmd=<urlencoded>` | Prefills the Séance console. |
| `auto=1` | Types `cmd` (or `pip install huggingface-cli`) like a person and runs it. |
| `replay=1` | Starts the recorded Kiro CLI replay in Live Watch. |
| `connect=1` | Connects to the local watcher immediately. |
| `offline=1` | Séance uses canned registry answers (`OFFLINE_FIXTURES` in `engine.js`, captured 2026-12-04) through `createFixtureRegistry`, so recordings are deterministic. |
| `sound=1` | Turns sound on at the first gesture (and immediately when the browser allows autoplay). |
| `fast=1` | Shorter dwell times. |
| `reduced=1` | Forces the reduced-motion path (no shake, no rising ghost; red state still shown). |
| `vclock=1` | Virtual clock (`vclock.js`, loaded first) for frame-exact capture. All motion here runs on rAF / timers / `performance.now` / `Date.now` / CSS animations. |

Examples:

```
web/?scene=seance&cmd=pip%20install%20huggingface-cli&auto=1&offline=1
web/?scene=graveyard
web/?scene=watch&replay=1
```

## Files

- `index.html`, `styles.css`: layout and the instrument look (IBM Plex Mono, IM Fell English).
- `app.js`: entry, params, sound toggle, hero.
- `engine.js`: loads `../core/index.js`, browser registry, offline fixtures, signal wording.
- `seance.js`, `graveyard.js`, `watch.js`: the three live sections.
- `meter.js`: SVG EMF meter with a spring-damped needle.
- `fx.js`: wail flash, shake, rising ghost, full-screen takeover.
- `audio.js`: the wail and the settle chime, synthesized with WebAudio (two detuned voices through sweeping vowel formants, breath noise, generated reverb, compressor, capped master gain). No recorded audio.
- `fog.js`: drifting fog canvas and film grain.
- `replay/kiro-session.json`: replay events (same shape the hook posts to the watch server).
