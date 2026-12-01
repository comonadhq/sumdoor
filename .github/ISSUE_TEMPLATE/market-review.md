---
name: Market review
about: Clear one (country, provider) bank-connection route before its provider_routes row is enabled (DZ-78)
title: "Market review — <CC> via <provider>"
labels: market-review
assignees: ''
---

<!--
What: the review that clears one `(country, provider)` route for new bank Connections. Why: a `provider_routes`
row is enabled only when this issue records gates a–h (DZ-78); the row's `legal_review_ref` names this issue as
`comonadhq/sumdoor#<n>` (CHECK `^comonadhq/sumdoor#[1-9][0-9]*$`), and only one route per country is enabled. How: fill the
fields, tick each gate with a link to its evidence, then close the issue; the PR that flips the row runs
`provider_routes_set` (superadmin, scope `markets.admin`, confirm token, B32/S1b) and cites this issue (REVIEW.md §2.1).

Order of markets (DZ-78): 1 US → plaid · 2 IE, NL, DE → one EU route (saltedge eu180 only with Salt Edge's written
confirmation of its contracting EU entity and counsel's clearance, else plaid via Plaid B.V.) · 3 FR, ES, IT (EU route)
and CA → plaid, on their own reviews (DZ-86); their residents are invited only after B35 releases the copy locale;
CA also needs counsel on Quebec and Canadian accreditation · standby GB → plaid. One opinion may cover several countries. GB → saltedge keeps its own ref, T11 (#174).
Never paste the opinion's content here: the issue records where the signed opinion is kept, not what it says.
-->

## Route

- Country (ISO 3166-1 alpha-2):
- Provider: `saltedge` | `plaid`
- Consent kind: `uk90` | `eu180` | `plaid`

## Opinion

- Counsel:
- Opinion date:
- Private location of the signed opinion (never its content):
- Countries covered:
- Availability (gates d–f) done: yes / no — non-owner invitations go only to residents of countries whose gates d–f pass

## Gates

- [ ] a — Licence route: counsel's opinion on who provides AIS to the User, and Comonad's status
- [ ] b — The Provider contract names the market
- [ ] c — Connect, privacy and marketing wording approved
- [ ] d — Privacy notice, controller roles, transfer basis and, for the EEA, the GDPR Art 27 representative (T18)
- [ ] e — Consumer law and language cleared for the residents this route serves. Availability for FR, ES, IT or CA also needs the copy locale `released` in `packages/i18n/locales.json` (link the release PR) and the legal texts counsel-approved in it (DZ-86)
- [ ] f — Assistant AI disclosure live; allowance-headroom copy cleared or hidden
- [ ] g — Seeds verified and Institutions synced
- [ ] h — Preview dry run with `second-market.test.ts` green
