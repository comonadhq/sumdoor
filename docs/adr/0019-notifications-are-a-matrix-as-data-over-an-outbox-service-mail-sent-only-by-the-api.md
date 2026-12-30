# 0019 — Notifications are a matrix held as data over an outbox written with the Activity; service, security and legal mail is sent only by the Fly API, its subjects carry no amounts, names or identifiers, and every service email carries one-click unsubscribe

- **Status:** Proposed · lands B16 (B29: settings page, delivery events, digest, push)
- **Date:** 2026-10-08
- **Deciders:** Alex (owner; decided by delegation 2026-10-08)
- **Implements:** DZ-76 (G4, #155); the notice rows DZ-79 (billing, class `legal`), DZ-81 (privacy, class `security`) and DZ-82 (Test end) require
- **Amended:** 2026-10-09 by DZ-86 — §D7: `NoticeEmail` renders `copyKey` in the recipient's copy locale; §D10: push copy is fixed per type in the `push` namespace of `packages/i18n`, rendered by the API in the User's copy locale — en-GB until B35 — and carried in the encrypted payload; the service worker holds no catalogue
- **Amended by:** 0023 (DZ-86) — §D7 and §D10 copy in the recipient's copy locale
- **Builds on:** 0005 (D2, D4, D6, D7), 0006 (D3, D4, D5), 0009, 0012
- **Landed:** in part · B16b — B16b/S1 (#682) implements §D1–D4 for the six current notify types, the §D5 outbox and policy, and the §D6 address lookup (DS-260). B16b/S2 (#685) implements §D5–D8 for export and security notices, including dispatch, retries and one-click unsubscribe (DS-262). T15 checks hosted mail. B16b/S3 (#793) implements §D11 for the four Doors, the bell and the centre (DS-274). B29 owns the settings page, delivery events, push and digest. B20/S4 (#787) implements §D1–§D8 in part for series changes, essential misses and combined bill and invoice email with a send-time check.
- **Context:** Notifications & Audit (owner) · Insights · Connections

> **Amended 2026-10-21 by B03/S1 — the delegated decisions are cited as decision-log rows.** This record cited `D76` as a plan decision. The plan table of `docs/product/decision-log.md` §1 ends at D72, so a reader who trusted it looked for a plan decision that does not exist. Each citation now reads `DZ-76`, the decision-log row, as ADR 0010 D8 asks. The header's `Builds on` line also moves below `Amended by`, into the order of ADR 0010 D2. Source: B03/S1, PR #296, the `adr citations` leg.

## Context

**What:** which notify-band Activities reach the User by email or push, when, how often, with what words, from which runtime, and how the User turns each one off. **Why:** the notify band (`docs/product/domain/events.md` §Bands) names channels but no rule for them; a finance product that emails every sync failure is muted within a week, one that emails an amount in a subject leaks it to every lock screen and mail preview, and one that sends from Trigger puts a sending key where ADR 0005 D6 forbids one. **How:** one registry row per type holds the defaults; the User's changes are sparse cells; an outbox row per Activity × channel is written in the Activity's transaction and released by the API alone; content rules are tests, not review.

Verified today:

| Fact | Where | Consequence |
|---|---|---|
| The notify band has priority 1–3 and channels in-app, email and push "per `notification_settings`"; the table holds `channels[]` per type, no row meaning enabled | `docs/product/domain/events.md:14`; `docs/product/domain/model.md:165` | §D1 turns the defaults into a registry and §D4 the settings into sparse (type, channel) cells |
| Trigger run data — payloads, outputs, tags, metadata and logs — rests in AWS `us-east-1` and carries IDs only; secrets are pinned per runtime and Provider credentials and Storage are used only inside the Fly API | ADR 0005 D2, D6, D7 | Trigger carries a delivery id; only the API holds the Resend key and renders mail (§D6) |
| One-click unsubscribe is a `List-Unsubscribe` HTTPS URI plus `List-Unsubscribe-Post: List-Unsubscribe=One-Click`; the receiver POSTs with no cookies and expects no redirect; a valid DKIM signature must cover both headers | [RFC 8058](https://www.rfc-editor.org/rfc/rfc8058) | §D8's token in the URI, 200 with no redirect, the staging DKIM `h=` check (RUNBOOK §resend) |
| A Web Push payload is encrypted end to end to the browser; the push service sees ciphertext; an expired registration answers 410 Gone, and push services also answer 404 for one they no longer know | [RFC 8291](https://www.rfc-editor.org/rfc/rfc8291), [RFC 8030](https://www.rfc-editor.org/rfc/rfc8030) §7.3 | §D10's payload of ids and the type's fixed copy only, and `revoked_at` on 404/410 |
| Unsolicited direct marketing by email needs consent or the soft opt-in; a message the User needs to use the service is not marketing; reading whether an email was opened is storage or access on the User's device | PECR regs 6 and 22; ICO direct-marketing guidance | every email is a service message with no promotional content (§D7, §D8); tracking stays off (§D6) |
| A Resend sending domain's region is fixed when the domain is added; open and click tracking are per-domain settings that add a pixel and rewrite links; an `Idempotency-Key` is honoured for 24 h, a reused key with a different body answers 409 `invalid_idempotent_request` and one still in flight answers 409 `concurrent_idempotent_requests`; account data and logs are kept in the US | [Resend documentation](https://resend.com/docs); `docs/RUNBOOK.md` §resend | `mail.sumdoor.com` in `eu-west-1` with tracking off; a deterministic render under one key; no attempt 23 h or more after the first (§D6); subjects carry nothing personal (§D7) |
| The week's first day differs by locale (Monday in GB and most of Europe, Sunday in the US and Canada) and is exposed by `Intl.Locale` week info where the runtime implements it | ECMA-402 Intl Locale Info proposal | §D9's digest day, with an ISO Monday fallback |

Decision sentences (DZ-76): "Notifications are a matrix held as data: `NOTIFICATION_DEFINITIONS`. In-app is always on. Email is on by default only where the User must act or a date is close. Security notices are `locked_on`; the billing notices of DZ-79 are class `legal`. Notices never fire from history. `notification_settings` holds only changed cells; `notification_deliveries` is the outbox, written with the Activity in one transaction, with no address or rendered content stored. Quiet hours 22:00–07:00 local hold everything but security notices. At most 10 emails and 10 pushes per Space per 24 h; P1, security and legal notices are exempt. Only the Fly API sends. Subjects and push text carry no amounts, names or identifiers. Every service-class email carries RFC 8058 one-click unsubscribe. Digest: weekly, on the first weekday of the User's locale at 08:00 local."

## Decisions

### D1 — The matrix is data: one registry row per notify-band type

Implements DZ-76. `NOTIFICATION_DEFINITIONS` in `packages/notifications/src/registry.ts` holds one row per notify-band Activity type: `{type, event, priority 1–3, class service|security|legal, email on|off|locked_on|never, push on|off|never, combine {key, wait}, digestSlot, copyKey, entityScope, stillRelevant?}`. `entityScope` is the producing context's read scope (ADR 0006 D5); `stillRelevant` is a read-contract check the API runs at send time. In-app is always on and is not a cell. `class` has no marketing value. A type is added only through the `new-activity-type` skill, which writes its row, its copy keys and its fixtures together.

### D2 — The matrix

Implements DZ-76, DZ-79, DZ-81, DZ-82. P = priority; "—" = no rule beyond the defaults.

| Type | P | Class | Email | Push | Rule |
|---|---|---|---|---|---|
| `test_status_expiring` | 1 | service | on | on | T−30, T−14, T−7 before the Test end (`test_ends_at`, DZ-82) |
| `consent_expiring` | 2 | service | on (T−7, T−1) | on (T−1) | in-app at T−14, T−7, T−1; key `consent:<daysLeft>`, wait 10 min; relevance: Consent not renewed |
| `sync_failed` | 2 | service | on when `needs_reauth` or no success for 24 h; never when the Consent is expired or revoked | on when `needs_reauth` | key `sync:<connectionId>:<local date>`, ≤ 1 per Connection per local day; relevance: no successful sync since, not superseded |
| `connection_disconnected` | 2 | service | on, unless `actor_kind = user` and `door = trpc` | off | — |
| `connection_linked` | 3 | service | never | never | — |
| `relink_merged` | 2 | service | off | off | — |
| `import_completed` | 3 | service | never | never | — |
| `base_currency_changed` | 2 | service | never | never | — |
| `base_currency_recomputed` | 2 | service | off | off | — |
| `transaction_needs_review` | 3 | service | off | off | daily combine |
| `duplicate_found` | 3 | service | off | off | daily combine |
| `bill_due`, `invoice_due` | 2 | service | on | on | T−3, shared key `bills:<dueDate>`, wait 10 min — one email per due date; relevance: occurrence still expected |
| `series_amount_changed` | 3 | service | off | off | digest slot `changes` |
| `series_account_changed` | 3 | service | off | off | — |
| `series_missed` | 3 | service | on for `importance = essential` only | off | — |
| `envelope_overspent` | 3 | service | off | off | daily combine |
| `goal_reached` | 2 | service | off | off | digest |
| `card_state_changed` | 3 | service | on when `to = revolving`, else off | off | — |
| `receipt_match_suggested` | 3 | service | off | off | daily combine |
| `receipt_matched` | 3 | service | never | never | — |
| `merchant_approved`, `merchant_rejected` | 3 | service | never | never | — |
| `weekly_digest` | 2 | service | on | off | §D9 |
| `large_spend` | 2 | service | off | on | §D3 freshness |
| `export_completed` | 2 | service | on (deep link only) | off | — |
| `proposal_created` (B33) | 2 | service | off | off | — |
| `webhook_failed` (B33) | 3 | service | on | off | key per webhook per day |
| `notification_delivery_stopped` | 2 | service | never | off | — |
| `plan_changed` (DZ-79) | 2 | service | never | off | the legal notices below carry what the law requires |
| `trial_ending` (DZ-79) | 2 | service | on | off | T−7 and T−1 before `trial_ends_at` |
| `api_key_created` | 2 | security | locked_on | off | — |
| `oauth_client_authorised` | 2 | security | locked_on | off | — |
| `inbox_address_rotated` | 2 | security | locked_on | off | the new address never appears in the email |
| `space_deletion_requested` (DZ-81) | 2 | security | locked_on | off | — |
| `space_inactivity_warned` (DZ-81) | 2 | security | locked_on | off | T−30 and T−7 days |
| `renewal_upcoming`, `cooling_off_started`, `cancellation_received`, `payment_failed`, `plan_ended`, `plan_changing` (DZ-79) | 1 | legal | locked_on | off | never combined; outside the caps; no unsubscribe header; timing from `REMINDERS` and ADR 0020 D6–D7 |

### D3 — Who started it, and whether it is news

Implements DZ-76. A synchronous dashboard echo (`actor_kind = user`, `door = trpc`) is never emailed; security notices and asynchronous completions are. An agent's action through MCP or the CLI counts as not User-started. Notices never fire from history: a Transaction-derived notice (`large_spend`, `series_missed`, `envelope_overspent`, `duplicate_found`, `transaction_needs_review`) never fires from an Import batch, a Connection's first sync, a relink merge or a base-currency recompute, and `large_spend` fires only for `effective_date` ≥ local today − 3.

### D4 — Settings are sparse cells

Implements DZ-76. `notification_settings(space_id, type, channel email|push, enabled)` holds only the cells the User changed; no row means the registry default. `spaces.settings.notifications` holds `quiet_hours`, `digest`, `email_detail` (`minimal` default, `full`), `large_spend_threshold` and `email_paused`. A write to a `locked_on` or `never` cell is refused with ADR 0006 D7's input refusal — code `BAD_REQUEST`, reason `locked`; a legal notice has no cell at all.

### D5 — The outbox is written with the Activity

Implements DZ-76, ADR 0005 D4. Notifications' consumer writes the notify-band Activity and its deliveries in one transaction through `private.enqueue_deliveries`. `notification_deliveries` holds one row per Activity × channel and never an address or rendered content. A row joining an open combine group is inserted `combined` with `combined_into_id` = the leader; the partial unique `(space_id, channel, combine_key)` covers leaders in `pending|held`. Quiet hours 22:00–07:00 in `users.timezone` hold everything except security notices. Caps: 10 emails and 10 pushes per Space per rolling 24 h; P1, security and legal notices are exempt; an overflow becomes `skipped` with reason `cap` and a Sentry error. `notifications.deliver` (routed, ≤ 5 retries) calls `internalProcedure` `notifications.send({ deliveryId })`; the `notifications.dispatch` cron (every 5 min, `gatedCron`) releases due rows. Terminal rows go by the table's retention clause (`P90D`, swept by `access.privacy_sweep`, DZ-81); no purge lives in this feature.

### D6 — Only the Fly API sends, under one key per delivery

Implements DZ-76, ADR 0005 D6–D7. Resend `Idempotency-Key` = the leader delivery id. The render is a pure function of the delivery row (its `detail` snapshot, with `first_attempt_at` as the reference time); the leader moves to `sending` at the first attempt, which freezes the group's membership. A 409 `invalid_idempotent_request` sets `failed` with reason `idempotency_conflict` and is never re-sent under a new key; a 409 for a concurrent request retries. No attempt is made 23 h or more after `first_attempt_at` (→ `failed`, reason `stale`). `stillRelevant` runs before each send (→ `skipped`, reason `resolved`). The recipient address is read at send time through `private.user_email(space_id)` (EXECUTE for `sumdoor_api` only) and never stored. Transport: Resend in hosted environments; SMTP to Mailpit when `RESEND_API_KEY` is unset. `mail.sumdoor.com` sends from `eu-west-1` with open and click tracking off; every email has a plain-text part.

> **Amended 2026-10-09 by B02/S1 — who executes `private.user_email(space_id)` (DS-72).** Replaced: “(EXECUTE for `sumdoor_api` only)”. A reader who trusted it would grant EXECUTE to `sumdoor_api`, which since B02/S1 holds no privilege in its own name and acts only after `SET LOCAL ROLE` (ADR 0009 §D4 as amended by B02/S1, DS-72); `notifications.send` runs on `internalProcedure` as `sumdoor_service`, so the function is executable by `sumdoor_service` only. Source: PR #239; DS-72, ratified by DZ-85.

### D7 — Content carries nothing a lock screen should not show

Implements DZ-76. Subjects, preheaders and push text carry no amount, percentage or balance, no Merchant, Institution or Recurring series name and no account identifier. One generic `NoticeEmail` layout renders `copyKey` in the recipient's copy locale (en-GB until B35; ADR 0023 D5) with ICU parameters drawn from a closed set (counts, dates, `daysLeft`, direction). `email_detail = full` adds a per-type detail block (amounts in Geist Mono, names) only where the type defines one. A legal notice's body always carries its statutory fields — amount, due date, how to cancel — whatever `email_detail` says, and its subject carries none. Never an IBAN, sort code, mask, Inbox address, API key material or signed URL; links go only to `SUMDOOR_APP_URL`. No promotional content, feature announcement or tip in any email, the digest included.

### D8 — Every service email can be turned off in one click

Implements DZ-76. Every email is a PECR service message. RFC 8058 `List-Unsubscribe` and `List-Unsubscribe-Post` go on every service-class email — never on a security or legal notice — pointing to `https://api.sumdoor.com/email/unsubscribe?t=<token>`. Token = base64url(v, spaceId, types[]) + HMAC-SHA256 under `SUMDOOR_EMAIL_LINK_SECRET`, where `v` is the key version, so a rotation keeps a dual-verify window; it stays valid after its deliveries are swept. A POST turns off the email cell of each listed type, answers 200 with no redirect, and writes the audit Activity `notification_settings_changed` with `door = email`; a GET serves a static confirm page with Undo. Resend bounce, complaint and suppression events pause email (`email_paused`, B29).

### D9 — The weekly digest

Implements DZ-76. An hourly selection picks each Space whose local hour equals its digest hour on its digest weekday — by default the first weekday of `users.locale` from `Intl.Locale` week info, ISO Monday when the runtime has none, at 08:00 (the owner: Monday) — and that has no `insights` row for the period. The period is the 7 local days before. Slots: net worth change (report-date rate) · spending against the previous period and the 4-week average, with top Categories (transaction-date rate) · the top three changes · bills due in the next 7 days with `may_not_be_covered` · needs you (review counts, Connections, Consents ending ≤ 14 d) · one anomaly. A missing value shows `not_available`, never 0. No email is sent when the period has no posted Transactions and no upcoming bills.

### D10 — Push carries ids and fixed copy only

Implements DZ-76. `push_devices(space_id, user_id, …, revoked_at)` holds each browser's push registration. The payload is `{deliveryId, type, count, path, title, body}`, encrypted per RFC 8291; the notification `tag` is the type, so a newer push replaces an older one of the same type. Copy is fixed per type in the `push` namespace of `packages/i18n` (one file per lane, ADR 0023 D2), never an amount or a name: `notifications.send` renders `title` and `body` on the API in the User's copy locale — en-GB until B35 (DZ-86) — so a missing message fails the render and the delivery is marked failed rather than sent (ADR 0023 D1), and the service worker shows them as given and holds no catalogue. A 404 or 410 from the push service sets `revoked_at`. `notifications.devicesRegister` is portal-only: a push registration exists only in the browser that created it.

### D11 — Doors and scopes

Implements D21, ADR 0006 D3–D5. `notifications.list`, `notifications.markRead`, `notifications.settingsGet` and `notifications.settingsUpdate`, and from B29 `notifications.devicesList` and `notifications.devicesRevoke`, on all four doors under scopes `notifications.read` and `notifications.write`. `notifications.list` returns money and name fields only when the caller holds the row's `entityScope`; otherwise it returns the copy key, counts and dates.

### D12 — Where it lands

Implements DZ-76, DZ-83. B16/S9 lands the core — the registry and its pure policy, `notification_settings`, `notification_deliveries` with `private.enqueue_deliveries` and `private.user_email`; B16/S10 the email channel — `notifications.deliver`, the `notifications.dispatch` cron, `notifications.send`, `NoticeEmail` and the unsubscribe route; B16/S12 notification centre v1 — §D11's four Doors with `entityScope` filtering, the bell and `/notifications` — on lane B after B22 and before M4. B29 lands the settings page, Resend delivery events, the digest and push. Each producing block registers its own rows.

## Consequences

- Easier: adding a notice is one registry row and its copy; the owner's inbox gets mail only when they must act or a date is close; a Resend outage or a retry never sends twice; a lock screen never shows a balance.
- Harder: every producer must say whether a notice is news (§D3) and what makes it stale (`stillRelevant`); combine windows delay some email by up to 10 min; a legal notice must render its statutory fields from the delivery row alone.
- Forbidden: sending from Trigger or holding `RESEND_API_KEY` or VAPID keys there; storing an address or a rendered email; an amount, name or identifier in a subject, preheader or push text; a marketing class, a tracking pixel or a rewritten link; a notice fired from an import, first sync, relink or recompute; a feature-owned purge of deliveries; a per-type email or push rule in code instead of the registry.
- Migrations: B16/S9 — `86_notification_settings.sql` (`notification_settings` as `(space_id, type, channel, enabled)` cells); `87_notification_deliveries.sql` (`notification_deliveries` with grants, FORCE RLS and retention clause `P90D`; `private.enqueue_deliveries`; `private.user_email(space_id)`). B29 — `push_devices`; `spaces.settings.notifications` keys. Model rows for `notification_settings` and the new tables follow in the fold.
- Tests that prove it: `packages/notifications/src/registry.test.ts` (every notify-band type has one row; `locked_on` only for security and legal; legal never combined); `subject.test.ts` (fixtures with amounts and names never appear in a subject, preheader, minimal body or push text); `render-determinism.test.ts` (the same row renders the same bytes); quiet-hours goldens across Europe/London 2026-10-25, America/New_York 2026-11-01 and Asia/Kolkata; a once-only e2e through Mailpit; a one-click e2e (POST turns the cell off, the audit row is written, the token still verifies after the sweep); a push-payload test that the payload holds closed primitives only; pgTAP for grants, RLS and the cross-Space refusal of `private.enqueue_deliveries`; an `entityScope` persona test on `notifications.list`.

## Alternatives considered

- **Per-type rules in code.** Rejected: the matrix would be unreadable in review and untestable as a whole.
- **`channels[]` per type, one row per type.** Rejected: it cannot tell "the User turned email off" from "never set", so a changed default would silently override a choice.
- **Send from Trigger.** Rejected: the Resend key and the recipient address would sit in a runtime whose run data rests in `us-east-1` (ADR 0005 D2, D6).
- **Store the rendered email for audit.** Rejected: it is personal and financial data at rest with no purpose a delivery id and a deterministic render do not already serve.
- **A marketing class, product news in the digest.** Rejected: PECR consent and an unsubscribe ledger for a single-user product; every email stays a service message.
- **Open and click tracking.** Rejected: device access the User did not ask for, and rewritten links that break the link-to-Sumdoor-only rule.
- **One email per event, no combining.** Rejected: a bad sync day would send dozens.

## Open questions

- Whether Resend can keep message content and logs in the EU for an `eu-west-1` domain. Default: treat both as stored in the US for 30 days (`NOTICE.md` §2.3) and keep subjects and minimal bodies free of personal data. Decide by B16/S10 from Resend's supplier terms.
