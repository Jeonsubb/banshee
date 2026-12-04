# How well does the link judge do on public data?

`node eval/links-eval.mjs` runs `core/links.js` on two public sets and writes aggregates to [`results.json`](results.json). Only URL strings are judged; no phishing page is fetched. The only network calls are RDAP lookups (throttled, cached in `eval/raw/`, which is git-ignored together with the raw feeds).

Run of 2026-12-04:

| Set | What it is | Judged | Blocked (PHANTOM/POSSESSED) | Warned (RESTLESS) | No RDAP answer (UNKNOWN) |
| --- | --- | ---: | ---: | ---: | ---: |
| Legitimate | Tranco ranks 50,001-100,000, seeded random sample, outside Banshee's top-50k allow list, so every site goes through the full scorer and RDAP | 398 | **0 (0%)** | 22 (5.5%) | 128 (32%) |
| Phishing, own domain | OpenPhish community feed, URLs on a domain the attacker registered | 40 | 5 (12.5%) | 6 (15%) | 8 (20%) |
| Phishing, shared platform | OpenPhish URLs on popular or shared hosting (site builders, app hosting, top-50k domains) | 249 | 0 | 8 (3%) | 0 |

What this says, plainly:

- **Precision first.** Not one of 398 real, mid-popularity sites was blocked. The 22 warnings came from cheap TLDs (9 signals), domains registered in the last 180 days (10), and name-based signals (4: brand name in the domain, look-alike spelling, punycode). A guard that blocks real sites gets uninstalled, so this is the number we tuned for.
- **86% of live phishing URLs (249 of 289) sit on shared platforms** such as site builders and app hosting. A name check cannot see those pages; Banshee only flags them when a brand name appears in the subdomain (`SHARED_HOST_BRAND`, 8 cases). That is out of scope for a name guard, and blocklists and the platforms themselves cover it.
- **On attacker-owned domains, 1 in 8 is blocked and 1 in 4 is flagged.** Most of the rest are old domains (likely compromised sites) or country-code TLDs without an RDAP service (UNKNOWN, 20%).
- The feed URLs carry no link text, so `TEXT_MISMATCH`, the strongest signal in mail and texts (link text says `cjlogistics.com`, link goes elsewhere), never fires here. Our Gmail demo is exactly that case.
- **UNKNOWN is common** (32% of legitimate sites): many country-code TLDs have no RDAP service, and rdap.org rate-limits bursts. Banshee fails open on UNKNOWN by design (warning, no block), unless `failClosed` is set.

Banshee is a name guard, not a phishing blocklist: it catches names that are not who they say they are (look-alikes, a brand name in someone else's domain, link text that lies, domains nobody owns, domains born this week), and it is built to stay quiet on everything else.
