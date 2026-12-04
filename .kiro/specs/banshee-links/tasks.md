# Implementation Plan: Banshee for links

- [x] 1. Domain parsing
  - Create `core/domains.js` (`MULTI_SUFFIXES`, `parseHost`, `extractUrls`) and `test/domains.test.js` including the property-based tests.
  - _Requirements: 1.1, 1.3_
- [x] 2. Brand and domain datasets
  - Create `core/brands.js` (`BRANDS`, `findBrandByDomain`, `brandKeywordsIn`) with the brands listed in design.md.
  - Create `scripts/build-domains.mjs` reading `scripts/tranco-top50k.txt` and writing `core/popular/domains.js` (`TOP_DOMAINS`, `getTopDomains`). Run it.
  - _Requirements: 2.1, 2.2_
- [x] 3. RDAP lookup
  - Add `lookupDomain` to `core/registry.js` and `web:` keys to `createFixtureRegistry`; extend `test/registry.test.js`.
  - _Requirements: 2.3, 2.4_
- [x] 4. Link judge
  - Create `core/links.js` (`SHARED_HOSTS`, `SHORTENERS`, `RISKY_TLDS`, `judgeLink`, `judgeLinks`, `inspectLinks`) and `formatLinkWarning` in `core/messages.js`; export all from `core/index.js`.
  - Create `test/links.test.js` with the table and the monotonicity property.
  - _Requirements: 1.2, 2.1-2.6, 3.1_
