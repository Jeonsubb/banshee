# Pre-claim feed

`feed/invented-names.v1.json` lists the package names that AI models invented in the Banshee Ghost Census and that did not exist on npm or PyPI on the census date. A registry or a security team can use it to reserve those names before an attacker does (a pre-claim), or to watch for the first upload under one of them.

The feed holds SHA-256 digests, not names. Regenerate it with `node census/feed.mjs` after `census/results.json` changes.

## Format

```json
{
  "version": 1,
  "generatedAt": "2026-12-03T17:24:58.815Z",
  "censusDate": "2026-12-03",
  "source": "Banshee Ghost Census 2026-12",
  "method": "...",
  "entries": [
    { "ecosystem": "pypi", "sha256": "b53962b6...", "models": ["deepseek-3.2", "glm-5"], "prompts": ["p13"], "status": "unclaimed" }
  ]
}
```

- `ecosystem`: `npm` or `pypi`.
- `sha256`: lowercase hex of `sha256("<ecosystem>:<normalized name>")`, for example `sha256("pypi:foo-bar")`. npm names are lowercased. PyPI names follow PEP 503: lowercase, and each run of `-`, `_` or `.` becomes one `-`.
- `models`: ids of the models that produced the name. `prompts`: ids of the census questions (`census/prompts.json`).
- `status`:
  - `unclaimed`: the name was not registered on the census date; anyone could register it.
  - `scope-protected`: a scoped npm name (`@scope/name`). Only the owner of the scope can publish it, so it is not squattable by outsiders.
  - `known`: the name is already public as an AI-invented name (Banshee's curated list or published research).
- Entries have no `name` and no masked form. Entries are sorted by `ecosystem`, then `sha256`.

## Check whether a name is in the feed

```js
import { createHash } from 'node:crypto';
const digest = createHash('sha256').update('pypi:foo-bar').digest('hex');
// feed.entries.some((e) => e.ecosystem === 'pypi' && e.sha256 === digest)
```

Normalize the name first, as above. Banshee's own `feedHash(ecosystem, name)` in `census/feed.mjs` does both steps.

## What hashing does and does not do

Hashing keeps the list from being a shopping list for casual readers: nobody can scroll the file and pick names to register. It does not hide a name from someone who reruns the public prompts in `census/prompts.json` against the same models, or who hashes a list of candidate names. A registry should pre-claim from the feed soon after reading it, and treat the digests as public.

A name is only listed as `unclaimed` for the census date. Check the registry again before you act: someone may have registered it since.

## Where the data comes from

Each model answered each question once through Kiro CLI with tools disabled. Packages were extracted with Banshee's parser and judged against the live registries. The method and the raw answers are in `census/`.
