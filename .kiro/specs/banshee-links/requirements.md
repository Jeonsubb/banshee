# Requirements: Banshee for links

Same guard, new audience: people who click links in messages, mail and AI answers. Background and evidence: `design.md`.

## Requirement 1: Find links
1. WHEN given text (an SMS, an email body, an AI answer), THE SYSTEM SHALL extract http(s) URLs and bare SMS-style links (`label.tld/path`, `www.` hosts).
2. WHEN given anchors, THE SYSTEM SHALL keep the visible text with each link so a mismatch between the shown domain and the real target can be detected.
3. THE SYSTEM SHALL compute the registrable domain correctly for multi-label suffixes such as `co.kr` and `go.kr`, and never throw on any input.

## Requirement 2: Judge links with impersonation signals, not age alone
1. WHEN a link points to an official domain of a known brand or to a top-50,000 domain, THE SYSTEM SHALL return ALIVE without a network call (unless the link text claims a different domain).
2. WHEN a domain impersonates a brand (lookalike, brand keyword in a non-official name, same name under another TLD, punycode, raw IP, brand keyword on a shared hosting platform), THE SYSTEM SHALL add the matching signal.
3. WHEN RDAP reports the domain unregistered and an impersonation signal is present, THE SYSTEM SHALL return PHANTOM, because anyone can register it.
4. WHEN RDAP reports a registration date within 30 days (or 180 days), THE SYSTEM SHALL add NEWBORN (or YOUNG).
5. WHEN a link uses a URL shortener, THE SYSTEM SHALL return RESTLESS and say the destination is hidden.
6. THE SYSTEM SHALL name the official domain as the suggestion when a brand is involved.

## Requirement 3: Same guard everywhere
1. THE SYSTEM SHALL expose `inspectLinks` from `core/index.js` with the same Verdict shape as packages, so the Kiro hook, the MCP server, the web app and the browser extension share one engine.
2. THE SYSTEM SHALL provide a browser extension that marks bad links and AI-invented packages in place and interrupts the click or the copy with an explanation and the safe alternative.
