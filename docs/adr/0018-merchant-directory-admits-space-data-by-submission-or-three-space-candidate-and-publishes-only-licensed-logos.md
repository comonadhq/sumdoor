# 0018 — The Merchant directory admits Space data only through a Merchant submission or a three-Space Promotion candidate a Platform Admin approves, publishes only rights-holder or licensed logos, and a takedown removes logos, not names

- **Status:** Proposed · lands B18 (candidates B32)
- **Date:** 2026-10-08
- **Deciders:** Alex (owner; decided by delegation 2026-10-08)
- **Implements:** DZ-75 (G3, #154), D38, D34, D46 (hotlinks before the mirror), D68; I9, I9b
- **Amends:** 0009 — §D7's governance doors gain `merchants_update`, `merchants_retire`, `merchants_takedown` and `merchants_merge`, all with `confirm: true`, and read Space aliases only through `private.merchant_alias_candidates()` (§D1, §D8)
- **Builds on:** 0005 D3, D7 (logo writes through the API), 0006 D6, D7 (confirm token, error body), 0007 D5 (plain `<img>` logos and the Merchant logo order, amended in place by DZ-75), 0009 D2, D5, D6, D7 (the superadmin rung, the purpose rule, `merchants.admin`)
- **Landed:** in part · B18 — B18/S1 adds the directory, aliases and submissions (§D1), private overrides (§D5), the merge trigger (§D6) and bounds on proposal text (§D7). Platform publishes only approved Merchants. B18/S2 uses only approved Merchants and active global or own Space aliases (§D1, §D2). In B18/S3, Fly makes sure the Merchant has approval and the caller has access to the Space before Ledger writes the match (§D1, §D2, §D5). In B18/S4, Fly signs no private path during a takedown. The browser alone builds the Brandfetch URL. Fly examines the upload header and converts the image to WebP without metadata (§D3). In B18/S5, a correction and its Undo stay in the Space. A submission needs consent and a place in the quota. The reviewer gets the normalised description, name and optional domain (§D1, §D5, §D7). In B18/S6, a Platform Admin at AAL2 reviews proposals and confirms each decision. Only the private audit names the reviewer. Approval saves a global alias. A takedown removes public images and broadcasts to affected Spaces after commit. Erasure retains the import IDs to prevent reimport (§D1, §D3, §D4, §D7, §D8). B18/S7 applies the quota rules under a Space lock and checks the count, date and delay on all four Doors (§D7). The queue hides Space IDs and all five writes need confirmation at AAL2 (§D8). B18/S8 keeps private names and logos in the caller’s Space. A takedown shows initials in the directory and global search. I9b tests every governance response for private data (§D1, §D3, §D5, §D8). In B18/S9, a Platform Admin with governance and AAL2 confirms the merge. The loser stays retired. The winner keeps its aliases and private preferences. Each affected Space gets one audit Activity with its own locked IDs. Only changed Transactions reach Insights (§D6, §D8). B32 owns promotion.
- **Context:** Enrichment (owner) · Platform

> **Amended 2026-10-21 by B03/S1 — the delegated decisions are cited as decision-log rows.** This record cited `D75` as a plan decision. The plan table of `docs/product/decision-log.md` §1 ends at D72, so a reader who trusted it looked for a plan decision that does not exist. Each citation now reads `DZ-75`, the decision-log row, as ADR 0010 D8 asks. Source: B03/S1, PR #296, the `adr citations` leg.

## Context

**What:** how Space data may enter Sumdoor's global Merchant directory, which logos the directory may show and in what order, what a takedown, a retirement and an erasure do to a Merchant, how duplicate Merchants are found and merged, and which limits keep the submission queue honest. **Why:** the directory is the one place where one Space's data can reach every other Space; the superadmin rung that curates it bypasses RLS (ADR 0009 D2, D6), so a governance read that returned a Space's aliases would be a read of that Space's spending; a logo is a third party's mark that Sumdoor may show only on terms it holds (ADR 0007 D5, R4); and a rights holder's or a data subject's request has a deadline Sumdoor must meet whatever B18 has built. **How:** two doors in — an explicit Merchant submission, or a Promotion candidate that only an aggregating `SECURITY DEFINER` function can see and that needs three agreeing Spaces — and a Platform Admin approval on both; a fixed logo order with a monogram at both ends; takedown, retire and erasure as three different operations; a deterministic dedupe ladder; and every governance write on `superAdminProcedure('governance')` with a confirm token and the `platform_audit` tee.

Verified today:

| Fact | Where | Consequence |
|---|---|---|
| `superAdminProcedure` runs a service transaction that RLS does not filter; the Platform Admin reads no Space (no act-as) | ADR 0009 D2, D6 | the governance doors cannot rely on RLS to hide Space aliases; they read them only through `private.merchant_alias_candidates()` (§D1), and a service test plus the persona review prove it (I9b) |
| `merchants.admin` is in no scope alias, an OAuth client cannot request it, and only a Platform Admin can mint it onto an API key | ADR 0009 D7; ADR 0006 D5 | every governance door sits behind it on `superAdminProcedure('governance')` (§D8) |
| Logos render as a plain `<img>` with a monogram fallback; no image optimiser proxies a third-party mark, and nothing is hotlinked from a CDN Sumdoor holds no terms with | ADR 0007 D5; D46 | §D3's order ends in a monogram, and every hotlink is built in the browser |
| R4 (#138, Logo.dev and Brandfetch terms) is open: until Logo.dev's written confirmation, B18 hotlinks logos and the B32/S8 mirror waits | `docs/product/decision-log.md` §3 | `logodev` is a `media` source only after R4 (§D3) |
| `sharp` is licensed Apache-2.0 but loads libvips, published as `@img/sharp-libvips-*` under LGPL-3.0-or-later, which is outside the licence allowlist | `npm view @img/sharp-libvips-linux-x64 license`; DZ-71 | uploads are decoded and re-encoded with `@jsquash/png`, `@jsquash/jpeg`, `@jsquash/webp` and `@jsquash/resize`, each Apache-2.0 (`npm view @jsquash/webp license`), never `sharp` (§D3) |
| An SVG document can carry script and external references; a PNG, JPEG or WebP header declares the image's dimensions before any pixel is decoded | W3C SVG 2, Scripting and Interactivity; PNG specification §11.2.2 (IHDR); RFC 9649 (WebP) | SVG is refused; the type is read from magic bytes and the declared size is checked before decoding (§D3) |
| A registrable domain is the public suffix plus one label, decided by the Public Suffix List; `tldts` ships that list and is MIT | publicsuffix.org; `npm view tldts license` | the domain rung of the dedupe ladder compares registrable domains (§D6) |
| `pg_trgm`'s `similarity()` returns 0–1 and its default `similarity_threshold` is 0.3 | PostgreSQL documentation, the `pg_trgm` module | the trigram rung uses 0.6 and only within overlapping `country_codes` (§D6) |
| Plaid returns a `logo_url` on a Transaction it has enriched | Plaid API reference, `/transactions/sync` response | that URL is stored on the row it came with (`transactions.provider_logo_url`, B32/S4) and never becomes the Merchant's logo (§D3) |
| A controller acts on a data subject's request without undue delay and within one month of receipt | UK GDPR Art 12(3), Art 12A | erasure of a Merchant that names a person completes within one month (§D4) |
| Every stored field has a documented purpose; a field without one is not collected | D68; ADR 0009 D5 | no submitter or reviewer id is stored on a Merchant or a submission once the decision is made (§D4, §D8) |

Decision sentences (DZ-75): "Boundary (I9b): Space data enters the global directory only by an explicit Merchant submission or a Promotion candidate. `private.merchant_alias_candidates()` takes no parameter, fixes k = 3 inside, is executable by `sumdoor_api` only and returns counts, never a space id. Promotion: Space aliases of kind `normalized|prefix|provider_entity` mapping one pattern + country to one Merchant in ≥ 3 Spaces aged ≥ 14 days, alias `provider` ≠ `manual`, ≥ 75 % agreement; every promotion needs `merchants_approve`; no auto-promotion in V1. Logo order: takedown → monogram; Space override; `media`; Plaid `transactions.provider_logo_url`; Brandfetch browser hotlink by `domain`; monogram. User uploads never leave their Space. `merchants_takedown` removes every logo within 5 working days; names stay. `merchants_retire` takes `invalid|erasure`. Overrides are Space-only. Dedupe: QID → NSI id → registrable domain → trigram ≥ 0.6 in a shared country. Abuse: per Space ≤ 10 open, ≤ 20 per 7 days; 3 rejections in 30 days pause submissions 30 days. Governance writes run on `superAdminProcedure('governance')` with `confirm: true` and the `platform_audit` tee; Space counts below 3 read 'fewer than 3'."

Terms this record introduces (glossary rows follow it): **Promotion candidate** (a pattern + country that ≥ 3 Spaces alias to one Merchant, seen only as counts), **Space override** (a Space's private Nice name and logo for a Merchant, `space_merchant_overrides`), **takedown** (every logo of a Merchant blanked, its name kept).

## Decisions

### D1 — Space data reaches the directory only through a submission or a Promotion candidate

Implements DZ-75, I9b. A Space's data reaches the global directory in exactly two ways: a Merchant submission, which the User sends with the consent sentence of B18/S5 on the form, or a Promotion candidate (§D2). `private.merchant_alias_candidates()` takes no arguments, is `STABLE SECURITY DEFINER`, has EXECUTE revoked from `public`, `authenticated` and `sumdoor_jobs` and granted to `sumdoor_api` only, and carries the floor 3 as a constant inside its body, so no caller can lower it. It returns `kind, pattern, country, merchant_id, agreeing_spaces, dissenting_spaces` and never a space id, and it returns nothing that fewer than 3 Spaces agree on. The governance doors read Space aliases only through it. Because the superadmin rung bypasses RLS (ADR 0009 D2), this is enforced by the I9b service test, which asserts that no governance door's output carries a space id or a Space alias row, and by the persona review of every governance door.

> **Amended 2026-10-09 by B02/S1 — who executes `private.merchant_alias_candidates()` (DS-72).** Replaced: “granted to `sumdoor_api` only”. A reader who trusted it would grant EXECUTE to `sumdoor_api`, the Fly API's login, which since B02/S1 holds no privilege in its own name and acts only after `SET LOCAL ROLE` (ADR 0009 §D4 as amended by B02/S1, DS-72): the governance doors run on the superadmin rung as `sumdoor_service` and could not call the function. It is granted to `sumdoor_service` only, the service rungs' role; DZ-75's sentence, quoted under Context, names `sumdoor_api`. Source: PR #239; DS-72, ratified by DZ-85.

### D2 — A Promotion candidate needs three independent Spaces and a Platform Admin

Implements DZ-75. A candidate is a pattern + country of a Space alias of kind `normalized|prefix|provider_entity` (never `exact` or `regex`) that maps to one Merchant in Spaces whose `created_at` is ≥ 14 days ago and whose alias `provider` is not `manual`, with ≥ 3 agreeing Spaces and ≥ 75 % of the Spaces that alias that pattern + country agreeing. Nothing is promoted automatically in V1: approval through `merchants_approve` writes a global `active` alias; rejection writes a global `rejected` alias, which suppresses that pattern + country + Merchant as a candidate until a later `merchants_approve` re-opens it. The candidates are listed by B32/S6; the function lands with them.

### D3 — Logos resolve in a fixed order from takedown to monogram, and a User's upload never leaves its Space

Implements D46, DZ-75; ADR 0007 D5, amended in place by DZ-75, renders the same order. A Merchant's logo resolves, first match wins:

| # | Source | Rule |
|---|---|---|
| 1 | `merchants.takedown = true` | monogram everywhere, overrides included |
| 2 | Space override (`space_merchant_overrides.logo_path`, `vault`) | that Space only, through a signed URL |
| 3 | `media` (`merchants.logo_source` `admin` \| `logodev`), rendered with `?v={logo_etag}` | `admin` is a rights holder's published brand kit whose terms allow identification use, or the rights holder's written permission, and the source and terms URLs go in the audit `after`; `logodev` only after R4's written terms (B32/S8) |
| 4 | `transactions.provider_logo_url` | only on rows Plaid delivered it with (B32/S4), never copied to the Merchant |
| 5 | Brandfetch browser hotlink by `merchants.domain` | built in the browser with `fallback/404`; the server never fetches or probes it (R4) |
| 6 | monogram | the fallback for every failed source |

Uploads: a Space override is uploaded through a signed URL into `vault/{space_id}/uploads/{uuid}` (`merchants_override`), an `admin` logo through `merchants_update`, and both are checked and re-encoded the same way: the type is read from magic bytes and must be PNG, JPEG or WebP; ≤ 1 MB; the dimensions the header declares are ≤ 2048 × 2048 and are checked before decoding; SVG is refused; the image is decoded and re-encoded to a 256 px WebP with `@jsquash/png|jpeg|webp|resize` (Apache-2.0, WASM), which drops every metadata block, never with `sharp` (LGPL libvips, DZ-71); the server generates the final path — `vault/{space_id}/merchant-logos/{merchant_id}.webp` for an override, `media/merchant-logos/{merchant_id}.webp` for an `admin` logo; the upload is deleted. A User's upload is stored only under its own Space and is never shown to another Space or promoted.

> **Note 2026-12-28, B18/S5 — Each private upload has its own path**
>
> Fly writes `vault/{space_id}/merchant-logos/{merchant_id}/{uuid}.webp`. Rollback removes only that upload. After commit, Fly removes the previous file. The earlier path remains readable until replacement. Source: #680, `services/enrichment/overrides.ts`.

### D4 — Takedown removes logos; retire takes a reason; erasure clears identifying fields

Implements DZ-75. `merchants_takedown` blanks every logo of the Merchant, Space override logos included, within 5 working days of a verified request; override files are kept so the logo returns when the takedown is lifted, and the name stays, because a name identifies a Transaction and a takedown concerns a mark. `merchants_retire` takes a reason, `invalid` or `erasure`; a business that has closed is not retired and stays `approved`, because past Transactions still name it. Erasure (UK GDPR Art 12(3), Art 12A) completes within one month of the request: `canonical_name` becomes 'Removed merchant', `slug` becomes `removed-<id8>`, and `domain`, `logo_*`, `country_codes`, `mcc` and `default_category_id` are cleared; `wikidata_id` and `nsi_id` are kept only as suppression keys, so B32/S7's import never brings the listing back; its `platform_audit.before` holds ids only. People never become Merchants.

### D5 — A Space override is Space-only

Implements DZ-75, D68. A `space_merchant_overrides` row — a private Nice name and logo — is readable only by its Space, is invisible to the Platform Admin, never promotes and is never a Promotion candidate, and moves to the winner when its Merchant is merged (§D6); its logo is blanked while the Merchant is under takedown (§D3).

### D6 — Duplicates are found by a fixed ladder and merged in two steps

Implements DZ-75, I14. Two Merchants are the same when, in order: their Wikidata QIDs match → their NSI ids match → their registrable domains match (Public Suffix List via `tldts`, MIT) → `similarity(canonical_name)` ≥ 0.6 within overlapping `country_codes`. `merchants_merge` (B18/S9) sets the loser `retired` with `merged_into` — it never resurrects (I14) — and re-points Space aliases and overrides in its own audited transaction. `merchants.apply_merge` then re-points `transactions.merchant_id` per Space in batches and emits `transaction.enriched` for the re-pointed rows. Recurring and Trips consume `merchant.merged`.

### D7 — Submissions are rate-limited and User text is untrusted

Implements DZ-75. The constants are B18/S7's (`packages/merchants/src/governance.ts`, `Source: DZ-75`): per Space ≤ 10 open submissions and ≤ 20 per 7 days; 3 rejections in 30 days pause that Space's submissions for 30 days; an over-quota call answers 429 `RATE_LIMITED` with `Retry-After` (ADR 0006 D7). User fields are plain text with length bounds, nested under `submitted` in every governance read, and labelled untrusted in the MCP descriptors, so a model reading the queue treats them as data.

### D8 — Every governance write is audited, confirmed and counts-only

Implements D34, D38, I9. `merchants_approve|reject|update|retire|takedown|merge` run on `superAdminProcedure('governance')` with `confirm: true` (ADR 0006 D6); `merchants_retire` and `merchants_merge` also carry `destructiveHint: true`. Space counts below 3 read 'fewer than 3' in effect sentences and in the queue. `platform_audit` holds no descriptor or evidence; neither `merchants` nor `merchant_submissions` carries a submitter or reviewer id, and a submission's descriptor and evidence are cleared when it is decided.

## Consequences

- Easier: the directory grows from real corrections without any Space being readable by the curator; a rights holder's complaint and a data subject's request each have one door and a deadline; a merged Merchant re-points everything that named it.
- Harder: Promotion candidates need three Spaces, so a single-owner V1 directory grows through submissions and the B32/S7 import; every logo upload pays a WASM decode and re-encode; the governance doors carry a confirm round trip.
- Forbidden: a governance door that returns a space id or a Space alias row; an automatic promotion; a `regex` Space alias; a published logo without a rights-holder source, written permission or R4's terms; a User upload shown to another Space; SVG uploads; `sharp`; a submitter or reviewer id on a user-visible row; a takedown that renames a Merchant; retiring a closed business; a person as a Merchant.
- Migrations: B18/S1 (`merchants` without `submitted_by`/`approved_by`, `merchant_aliases.status`, `merchant_submissions` per B18/S1's field list, `space_merchant_overrides` with a `vault` logo path); B32/S4 (`transactions.provider_logo_url`); B32/S6 (`private.merchant_alias_candidates()`).
- No vendor terms are archived by this record: R4 owns the vendor terms snapshot.
- Tests that prove it: pgTAP `packages/supabase/supabase/tests/invariants/I9_merchant_approval_is_platform_only.sql` and `I9b_directory_admits_space_data_by_submission_or_three_spaces.sql` (EXECUTE refused to `authenticated` and `sumdoor_jobs`; nothing below 3 Spaces; no space id column); `apps/api/src/services/enrichment/__tests__/governance-output.test.ts` (no governance door returns a space id or a Space alias); `submission-quotas.test.ts` (open, weekly and rejection-pause limits); `takedown-rendering.test.ts` (monogram everywhere, override logos included, the name kept); `logo-upload-hygiene.test.ts` (SVG refused, a 4096 px header refused before decode, metadata gone after re-encode); `merge-repoint.test.ts` (aliases, overrides and `transactions.merchant_id` re-pointed, the loser never resurrects).

## Alternatives considered

- **Promote a Space alias to global automatically once 3 Spaces agree.** Rejected: one Space's data would reach every Space with no human decision, and three coordinated new Spaces could rename a brand for everyone; V1 has one Platform Admin, who approves.
- **Let the Platform Admin review a single Space's correction.** Rejected: on the superadmin rung that is a read of one Space's spending, which D34's no act-as rule forbids; a submission is the User's explicit act instead.
- **Show the queue which Spaces proposed a candidate.** Rejected: the count answers the review question, and a space id answers none (D68).
- **Mirror Brandfetch or Logo.dev logos now.** Rejected: R4's written terms are not in hand (D46); a browser hotlink holds no copy.
- **Re-encode uploads with `sharp`.** Rejected: libvips is LGPL-3.0-or-later, outside the licence allowlist (DZ-71).
- **Accept SVG through a sanitiser.** Rejected: a sanitiser has to keep pace with every SVG feature; a 256 px raster is enough for a mark shown at ≤ 128 px (ADR 0007 D5).
- **Delete a Merchant on a takedown.** Rejected: the complaint concerns the mark, and deleting the name would strip the Nice name from every Space's Transactions.
- **Retire a business that has closed.** Rejected: its past Transactions still name it.
- **Keep `submitted_by`, `approved_by` and `reviewed_by`.** Rejected: once the decision is made they serve no purpose (D68); `platform_audit` names the Platform Admin, and the submission's `space_id` goes with its Space.

## Open questions

| Ticket | Question | Default | Decide by |
|---|---|---|---|
| R4 (#138) | Logo.dev's written terms for a server-side mirror into `media` | `logodev` stays unused; logos follow §D3 without it | B32/S8 |
