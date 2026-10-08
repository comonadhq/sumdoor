# Integration events — the catalogue

**What:** every event that crosses a bounded-context boundary, named `<context>.<past-tense>` on the aggregate the context publishes, with its producer, payload, consumers, the Activity band it writes and the idempotency key that makes redelivery safe. **Why:** the context map ([`context-map.md`](./context-map.md) §3) allows exactly two ways for contexts to talk — a read contract or an event — so a session in lane A can consume lane C's event without reading its code, and the audit band that powers undo (D65, I13) is populated by the same rows. **How:** an event is emitted after the producing transaction commits (the activities handler registry in-process; Trigger tasks for asynchronous consumers, inline fallback in tests, ADR 0005); it carries ids plus the values a consumer may act on without re-reading the producer's tables; a new event is added by the session that emits it using the `new-activity-type` skill, which appends the row here and the `vocabularies.ts` value together, and `docs:check` refuses an `emit()` string with no row.

## 1. Rules

| Rule | Detail |
|---|---|
| **Naming** | `<context>.<past-tense>`: the prefix is the aggregate short name the context publishes — Access `space`, `profile`; Platform `merchant` (approved / rejected / retired), `institution`; Connections `connection`, `consent`, `sync`, `test_status`, `eula`; Ledger `transaction`, `transfer`, `duplicate`, `relink`, `import`, `balance`, `fx`, `base_currency`; Enrichment `transaction` (enriched), `merchant` (submitted / assigned), `rule`; Recurring `series`, `bill`; Budgets `envelope`, `goal`; Credit `statement`, `card`, `terms`, `loan`; Investments `trade`, `holdings`, `valuation`; Trips `trip`; Inbox `inbox`, `receipt`; Insights `rollup`, `insight`, `anomaly`; Agentic `api_key`, `oauth`, `export`, `proposal`, `webhook`; Notifications & Audit `activity`, `notification`. The activity type uses the same words with underscores. `consent.expiring` and `test_status.expiring` are the two sanctioned present-tense names: they announce a deadline, not a fact. |
| **Envelope** | every event carries `spaceId`, `actorId?`, `actorKind` (`user\|agent\|platform\|system`), `door?` (`trpc\|rest\|mcp\|cli\|job`), `correlationId`, `occurredAt`; an agent acting through MCP or the CLI is `agent` with the API key or OAuth client id in `payload.credentialId`. |
| **When** | after commit, never inside the producing transaction; in-process consumers run in the same request after commit; asynchronous consumers are Trigger tasks (ids `<context>.<verb>`) with the inline fallback; their payloads, outputs, tags, metadata and logs carry IDs only, because Trigger.dev Cloud stores run data in AWS `us-east-1` whatever the compute region (`eu-central-1`) (D50, D66). |
| **Payload** | ids and the values a consumer needs; never a provider token, never personal data such as an email ([`model.md`](./model.md) R12, D68), never a full provider row; money as `{amountMinor, currency}`. |
| **Idempotency** | the key column is the Trigger `idempotencyKey` and the `activities.dedup_key`; a redelivery with the same key is a no-op. |
| **Bands** | `band = notify` (priority 1–3): user-facing, channels in-app / email / push per `notification_settings`; `band = audit` (priority 4–10): append-only history, `user_id` null, carries `undo` when reversible. "audit" below means no recipient. |
| **Undo** | an audit row with `undo jsonb` is executed by the producing context's undo handler (`activity.undone`); never by Notifications. |
| **No SQL cross-context triggers** | the Broadcast-from-DB triggers in `09_realtime.sql` (B02) publish row changes to the Space's private channel for UI refresh only; they are not consumers. |
| **Consumers never write the producer** | a consumer that wants upstream state changed issues a proposal on its own aggregate (a suggestion row, a `bill_occurrences(source = invoice)` row, a `merchant_submissions` row). |
| **Telemetry is not an event** | `API Request`, `API Mutation`, `MCP Tool Called`, `CLI Command` go to PostHog (D62) and never to `activities`. |

## 2. Catalogue

Columns: **Event** · **Producer** (context · command or job · block) · **Payload** (beyond the envelope) · **Consumers** (context → what it does) · **Activity** (type; band · priority; recipient) · **Idempotency key**.

### 2.1 Access

| Event | Producer | Payload | Consumers | Activity | Key |
|---|---|---|---|---|---|
| `space.created` | Access · sign-up trigger `private.handle_new_user()` · B02 | `baseCurrency`, `homeCountry`, `inboxSlug` | Enrichment → the country-tagged Category seeds for `spaces.home_country` (ADR 0012 D1); Budgets → first `tbb_pools` row for the base currency; Agentic → nothing until a key is created | `space_created` (audit) | `spaceId` |
| `profile.base_currency_changed` | Access · `profile.update` · B12 | `from`, `to` | Ledger → `ledger.recompute_base` (every row re-snapshotted at its own effective date); Insights → rollups rebuilt; Budgets → totals re-rendered | `base_currency_changed` (notify · 2; owner) | `spaceId` + `to` + `correlationId` |
| `space.deletion_requested` | Access · `profile.delete` (confirm token) · B31 | `requestedAt` | Connections → `DELETE /customers` and the `private.saltedge_customers` row (customer id, EULA timestamp) removed, `/item/remove` per Connection; Inbox → address retired; Agentic → keys and tokens revoked; Platform → audit tee | `space_deletion_requested` (audit) | `spaceId` |

### 2.2 Platform

| Event | Producer | Payload | Consumers | Activity | Key |
|---|---|---|---|---|---|
| `merchant.approved` | Platform · `merchants.approve` door (`merchants.admin`) · B18 | `merchantId`, `submissionId?`, `canonicalName`, `domain?` | Enrichment → aliases from the submission promoted to `scope = global`, affected rows re-resolved; Notifications → submitter | `merchant_approved` (notify · 3; submitter Space) | `merchantId` + `submissionId` |
| `merchant.rejected` / `merchant.retired` | Platform · `merchants.reject` / `retire` · B18 | `merchantId` \| `submissionId`, `reason` | Enrichment → rows fall back to the next resolution tier; Notifications → submitter on reject | `merchant_rejected`, `merchant_retired` (notify · 3 / audit) | `submissionId` \| `merchantId` + event |
| `institution.synced` | Platform · `platform.sync_institutions` cron · B16 | `provider`, `added`, `updated` | Connections → catalogue refresh | `institutions_synced` (audit) | `provider` + `runDate` |

### 2.3 Connections

| Event | Producer | Payload | Consumers | Activity | Key |
|---|---|---|---|---|---|
| `connection.linked` | Connections · `connections.initiate` → callback / `finalizeLink` · B13, B16 | `connectionId`, `institutionId`, `accountIds[]`, `consentExpiresAt`, `syncFromDate` | Ledger → Accounts bound to identity tuples, `sync_from_date` set from the latest Import batch (I18); Notifications → owner | `connection_linked` (notify · 3; owner) | `connectionId` |
| `connection.relinked` | Connections · reconnect with `supersedes_connection_id` · B17 | `connectionId`, `supersedesConnectionId`, `rebound[{accountId, tier}]` | Ledger → `bank.relink_merge` over the overlap window (I4b); Notifications → audit | `connection_relinked` (audit) | `connectionId` |
| `sync.completed` | Connections · `bank.sync_connection` · B17 | `connectionId`, `syncRunId`, `cursorAfter`, `addedIds[]`, `modifiedIds[]`, `removedIds[]`, `pendingSupersededIds[]` | Ledger → post-upsert fan-out (enrich → transfers → duplicates → recurring → inbox.match → rollup → broadcast) via `transaction.posted` | `sync_completed` (audit; one row per run) | `syncRunId` |
| `sync.failed` | Connections · `bank.sync_connection` · B17 | `connectionId`, `errorClass`, `retryAt?` | Notifications → owner (email after 2 consecutive failures); Connections → `status = needs_reauth` when the class says so | `sync_failed` (notify · 2; owner) | `connectionId` + `errorClass` + `day` |
| `consent.expiring` | Connections · `platform.consent_watch` cron (T−14, T−7, T−1) · B16 | `connectionId`, `expiresAt`, `daysLeft` | Notifications → owner (in-app + email); UI → countdown on the connection-health page | `consent_expiring` (notify · 2; owner) | `connectionId` + `daysLeft` |
| `consent.revoked` / `connection.disconnected` | Connections · callback `consent_status` / `connections.disconnect` (confirm token) · B16 | `connectionId`, `reason` | Ledger → Accounts `enabled = false`, history kept; Notifications → owner | `connection_disconnected` (notify · 2; owner) | `connectionId` + event |
| `test_status.expiring` | Connections · `platform.consent_watch` (Salt Edge `provider_status = test`, gate ≤ grant + 75 d, D50) · B16 | `grantedAt`, `gateDate`, `daysLeft` | Notifications → owner; UI → banner on connection health ([`../module-map.md`](../module-map.md) §5) | `test_status_expiring` (notify · 1; owner) | `gateDate` + `daysLeft` |
| `eula.accepted` | Connections · EULA-acceptance step on the first Salt Edge connect (no identity form, D68) · B16 | `provider: saltedge`, `acceptedAt` | Connections → `POST /customers` with the verified email proceeds and `private.saltedge_customers.eula_accepted_at` is written; Notifications → audit | `eula_accepted` (audit) | `spaceId` + `provider` |

### 2.4 Ledger

| Event | Producer | Payload | Consumers | Activity | Key |
|---|---|---|---|---|---|
| `transaction.posted` | Ledger · in-run upsert (`services/ledger/upsert`) after sync, Import or `inbox_create_transaction` · B07, B11, B17 | `syncRunId` \| `importBatchId`, `accountIds[]`, `postedIds[]`, `supersededIds[]`, `needsReviewIds[]` | Enrichment → `ledger.enrich`; Ledger → `ledger.detect_transfers`, `ledger.detect_duplicates`; Recurring → `recurring.detect`; Inbox → `inbox.match` (bidirectional); Budgets → envelope activity; Insights → `analytics.rollup`; Trips → `trips.segment` (W4); UI → broadcast | `transactions_posted` (audit; counts only) | `syncRunId` \| `importBatchId` |
| `transaction.updated` | Ledger · `transactions.update` / `update_bulk` / `split` / `exclude` doors · B09 | `transactionId`, `diff[{field, old, new}]`, `lockedFields[]` | Budgets → activity re-posted; Insights → rollup for the month; Recurring → series membership re-evaluated when Merchant or Category moved; Enrichment → space alias when `display_name` / Merchant set by the user | `transaction_updated` (audit; `undo` = reverse diff) | `transactionId` + `correlationId` |
| `transaction.needs_review` | Ledger · upsert (currency unreconciled, I12) or posting with changed amount (`splits_stale`, I1) · B17, B21 | `transactionId`, `reason` (`currency\|splits_stale`) | Notifications → owner (batched daily); UI → review queue | `transaction_needs_review` (notify · 3; owner; combine 24 h) | `transactionId` + `reason` |
| `transfer.linked` | Ledger · `ledger.detect_transfers` (auto ≥ 0.9), an accepted `transfer_suggestions` row, or `transfers.link_pair` / `mark_transfer` · B14 | `transferId`, `kind`, `outflowId`, `inflowId`, `feeTxnIds[]`, `fxSpreadMinor?`, `status` | Insights → allocation bands and "implied FX cost (est.)"; Budgets → both legs removed from activity; Credit & Loans → `cc_payment` / `loan_payment` applied to the Statement or schedule; Recurring → `importance = transfer` for standing orders | `transfer_linked` (audit; `undo` = unlink) | `transferId` |
| `transfer.suggested` / `transfer.rejected` / `transfer.unlinked` | Ledger · detector writes `transfer_suggestions` (`status = open`) / `transfers.reject` / `unlink` · B14 | `suggestionId` \| `transferId`, `aId`, `bId`, `kind`, `score`, `evidence` | UI → review queue count; Ledger → `rejected_transfers` memory on reject (ADR 0015 D5); consumers of `transfer.linked` revert on unlink | `transfer_suggested` (audit), `transfer_rejected`, `transfer_unlinked` (audit; `undo`) | `aId` + `bId` + event |
| `duplicate.found` | Ledger · `ledger.detect_duplicates` (tiers 3–5 leftovers) · B21 | `candidateIds[]`, `tier`, `count` | Notifications → owner (combine 24 h); UI → review queue | `duplicate_found` (notify · 3; owner; combine) | `syncRunId` \| `importBatchId` + `tier` |
| `duplicate.merged` | Ledger · `duplicates.merge` (confirm token) or batch merge (`bank.relink_merge`, Import overlap) · B17, B21 | `canonicalId`, `loserId`, `tier`, `movedLinks {attachments, tags, transferId, seriesId}`, `survivingFields`, `loserValues` | Enrichment → aliases keyed on the loser re-pointed; Inbox → match suggestions / Attachments re-pointed; Recurring → membership moves to canonical; Insights → rollup; Connections → `modified[]` / `removed[]` forwarding map (I4) | `duplicate_merged` (audit; `undo` = unmerge, I20) | `canonicalId` + `loserId` |
| `relink.merged` | Ledger · `bank.relink_merge` summary · B17 | `connectionId`, `matched`, `leftover`, `accountsRebound` | Notifications → owner ("Reconnected Monzo: 412 rows matched automatically, 3 need you") | `relink_merged` (notify · 2; owner) | `connectionId` + `syncRunId` |
| `import.completed` | Ledger · `import.csv` · B11 | `importBatchId`, `accountId`, `rowCount`, `overlapMerged`, `postedIds[]` | Ledger → `transaction.posted` follows; Connections → `sync_from_date` candidate updated; Notifications → owner | `import_completed` (notify · 3; owner) | `importBatchId` |
| `import.undone` | Ledger · `imports.undo` (confirm token) · B11 | `importBatchId`, `softDeletedIds[]`, `keptForReviewIds[]` | Insights → rollup rebuilt for the batch (I15); Budgets → activity removed; Recurring → series re-evaluated; Inbox → suggestions on removed rows archived | `import_undone` (audit; `undo` = restore; review list in payload, I19) | `importBatchId` |
| `balance.snapshotted` | Ledger · `ledger.snapshot_balances` (daily; forward + reverse) · B08/S3 (adjustment rows B17/S8) | `accountIds[]`, `date`, `adjustments[{accountId, amountMinor}]` | Insights → net worth and decomposition; UI → broadcast | `balances_snapshotted` (audit; one row per run; adjustment rows named) | `date` |
| `fx.rates_loaded` | Ledger · `fx.daily` · B12 | `date`, `base`, `quotes[]` | Ledger → blocked `base_amount_minor` retried (I10); Investments → `holdings_daily.base_value_minor`; Insights → report-date conversions | `fx_rates_loaded` (audit) | `date` |
| `base_currency.recomputed` | Ledger · `ledger.recompute_base` · B12 | `to`, `rowsRecomputed`, `rollupsRebuilt` | Notifications → owner; Budgets → totals; Insights | `base_currency_recomputed` (notify · 2; owner) | `spaceId` + `to` |

### 2.5 Enrichment

| Event | Producer | Payload | Consumers | Activity | Key |
|---|---|---|---|---|---|
| `transaction.enriched` | Enrichment · `ledger.enrich` (merchant → category → flow_type → country) · B18 | `transactionIds[]`, `resolved[{id, merchantId?, source, confidence, categoryId?, flowType, countryCode?}]` | Recurring → Merchant key available; Trips → `country_code` ready; Insights → rollup; UI → broadcast | `transactions_enriched` (audit; counts + unresolved count) | `syncRunId` \| `importBatchId` |
| `merchant.submitted` | Enrichment · `merchants.submit` door / sheet · B18 | `submissionId`, `rawDescriptor`, `proposedName`, `dedupHits` | Platform → review queue (`merchants_review_queue`); Notifications → audit | `merchant_submitted` (audit) | `submissionId` |
| `merchant.assigned` | Enrichment · `merchants.assign` / `override` (user picks or renames) · B18 | `transactionId`, `merchantId`, `alias {kind, pattern, scope: space}`, `applyToSimilar` | Enrichment → apply-to-similar re-resolves matching rows; Recurring → series key may merge; Insights | `merchant_assigned` (audit; `undo`) | `transactionId` + `merchantId` |
| `rule.applied` | Enrichment · `rules.apply` (preview → backfill) or on `transaction.posted` · B14 | `ruleId`, `ruleRunId`, `affectedIds[]`, `actions` | Ledger → locked fields respected (I5); Budgets / Insights → re-rolled; Recurring → when Category or Merchant moved | `rule_applied` (audit; `undo` = revert `rule_runs.undo`) | `ruleRunId` |

### 2.6 Recurring & Calendar

| Event | Producer | Payload | Consumers | Activity | Key |
|---|---|---|---|---|---|
| `series.detected` | Recurring · `recurring.detect` (`early_detection`) · B20 | `seriesId`, `merchantId` \| `nameKey`, `cadence`, `expected {amountMinor, currency}`, `evidenceIds[]` | UI → suggestions tab (3-dot evidence timeline); nothing notifies | `series_detected` (audit) | `seriesId` |
| `series.matured` | Recurring · `recurring.detect` (≥3, I8) · B20 | `seriesId`, `importance`, `nextExpected` | Enrichment → `importance` enters flow-type precedence once `user_confirmed`; Insights → committed monthly spend; Budgets → Envelope target hint | `series_matured` (audit) | `seriesId` + `matured` |
| `series.confirmed` / `series.muted` | Recurring · `recurring.confirm` / `mute` · B20 | `seriesId`, `importance`, `flowTypeOverride?` | Enrichment → flow type re-derived for members (I6, `model.md` §4.2 step 5); Insights; Notifications → audit | `series_confirmed`, `series_muted` (audit; `undo`) | `seriesId` + event |
| `series.amount_changed` / `series.account_changed` | Recurring · `recurring.detect` (`recurring_events`) · B20 | `seriesId`, `eventId`, `from`, `to` | Notifications → owner ("Netflix went from £10.99 to £12.99"); Budgets → target hint | `series_amount_changed`, `series_account_changed` (notify · 3; owner) | `eventId` |
| `series.missed` / `series.tombstoned` | Recurring · `recurring.detect` · B20 | `seriesId`, `expectedDate`, `missedBy` | Notifications → owner on `missed` for `essential` only; Insights → committed spend recalculated on tombstone | `series_missed` (notify · 3; owner), `series_tombstoned` (audit) | `seriesId` + `expectedDate` |
| `bill.due_soon` | Recurring · `recurring.remind` (T−3) · B20 | `occurrenceId`, `source` (`series\|invoice\|card_due\|loan_payment\|manual`), `dueDate`, `expected {amountMinor, currency}`, `inboxItemId?` | Notifications → owner (`bill_due` or `invoice_due` by source; email per settings) | `bill_due`, `invoice_due` (notify · 2; owner) | `occurrenceId` + `dueDate` |
| `bill.paid` | Recurring · occurrence linked to a Transaction · B20 | `occurrenceId`, `transactionId`, `seriesId?`, `inboxItemId?` | Budgets → Envelope activity already posted, target progress; Inbox → invoice item `status = matched` when `source = invoice` | `bill_paid` (audit) | `occurrenceId` |

### 2.7 Budgets & Goals

| Event | Producer | Payload | Consumers | Activity | Key |
|---|---|---|---|---|---|
| `envelope.assigned` | Budgets · `budgets.assign` / `move` / assignment sheet, card-payment auto-moves and the month rollover · B22 | `assignmentId`, `budgetId`, `fromEnvelopeId?`, `toEnvelopeId?` (absent = the pool; one row per money movement, `model.md` §2), `amount {amountMinor, currency}`, `source` (`user\|card_auto\|rollover\|template\|agent`), `from {currency, amountMinor, fxRate, fxRateDate}?` | Insights → safe-to-spend; UI → broadcast | `envelope_assigned` (audit; `undo`) | `assignmentId` |
| `envelope.overspent` | Budgets · an activity write leaves available < 0 · B22 | `envelopeId`, `budgetId`, `available {amountMinor, currency}` | Notifications → owner (combine 24 h) | `envelope_overspent` (notify · 3; owner; combine) | `envelopeId` + `budgetId` + `day` |
| `goal.reached` | Budgets · ETA recompute on `balance.snapshotted` / `envelope.assigned` · B22 | `goalId`, `kind`, `target`, `reachedAt` | Notifications → owner | `goal_reached` (notify · 2; owner) | `goalId` |

### 2.8 Credit & Loans

| Event | Producer | Payload | Consumers | Activity | Key |
|---|---|---|---|---|---|
| `statement.closed` | Credit · `credit.compute_statement` (observed or projected) · B22b, B26 | `statementId`, `accountId`, `periodEnd`, `dueDate`, `minDue`, `stateAfter`, `observed` | Recurring → `bill_occurrences(source = card_due)`; Insights → fees & interest; Notifications → audit | `statement_closed` (audit) | `accountId` + `periodEnd` |
| `card.state_changed` | Credit · state machine (I11) · B22b | `accountId`, `from`, `to`, `trailingInterestDue` | Notifications → owner ("Amex is now revolving — interest applies from purchase date") | `card_state_changed` (notify · 3; owner) | `accountId` + `periodEnd` + `to` |
| `terms.updated` | Credit · `debts.set_terms` · B22b | `accountId`, `kind` (`card\|loan`), `diff` | Credit → schedule and payoff plans recomputed; Recurring → loan payment day occurrences | `terms_updated` (audit; `undo`) | `accountId` + `correlationId` |
| `loan.interest_accrued` | Credit · schedule accrual when `interest_posting = synthetic` · B26 | `accountId`, `transactionId` (synthetic), `period` | Ledger → the synthetic row exists for reports only (I17, R3); Insights → fees & interest | `loan_interest_accrued` (audit) | `accountId` + `period` |

### 2.9 Investments

| Event | Producer | Payload | Consumers | Activity | Key |
|---|---|---|---|---|---|
| `trade.recorded` | Investments · `investments.trades_add` / `investments.sync` · B27 | `tradeId`, `accountId`, `securityId`, `kind`, `qty`, `price {value, currency}` | Investments → `investments.recompute_pools` (Section 104 full history), lots (FIFO); Ledger → `external_flows` when `contribution_external`; Insights | `trade_recorded` (audit; `undo`) | `tradeId` |
| `holdings.valued` | Investments · daily valuation after `fx.rates_loaded` · B27 | `accountIds[]`, `date`, `missingPrices[]` | Insights → net worth, TWR / MWR, attribution; Ledger → `account_balances_daily.holdings_minor` | `holdings_valued` (audit; one row per run; missing prices named → "partial") | `date` |
| `valuation.anchored` | Investments / Ledger · manual valuation sheet (`accounts.update`) · B08/S2 (B23 reuses it on the hero) | `accountId`, `date`, `value {amountMinor, currency}`, `kind` | Ledger → `account_balances_daily(source = valuation)`; Insights → decomposition "adjustments" | `valuation_anchored` (audit; `undo`) | `accountId` + `date` |

### 2.10 Trips

| Event | Producer | Payload | Consumers | Activity | Key |
|---|---|---|---|---|---|
| `trip.detected` | Trips · `trips.segment` · B28 | `tripId`, `start`, `end`, `countries[]`, `transactionIds[]` | Ledger → `trip_id` set (Trips owns `trip_transactions`); UI → rail | `trip_detected` (audit) | `tripId` |
| `trip.confirmed` / `trip.merged` / `trip.split` | Trips · `trips.confirm` / `merge` / split · B28 | `tripId`, `mergedIds[]?`, `name` | Insights → country breakdown; Notifications → audit | `trip_confirmed`, `trip_merged`, `trip_split` (audit; `undo`) | `tripId` + event |

### 2.11 Inbox & Documents

| Event | Producer | Payload | Consumers | Activity | Key |
|---|---|---|---|---|---|
| `inbox.received` | Inbox · `/webhook/resend-inbound` (Svix-verified, 200-on-drop) / `inbox.upload` · B19 | `inboxItemId`, `source`, `messageId`, `authVerdict` | Inbox → `inbox.ingest` (fetch body + attachments, SSRF allow-list, vault) | `inbox_received` (audit) | `messageId` |
| `receipt.extracted` | Inbox · `inbox.ingest` → documents cascade (Claude first) · B19 | `inboxItemId`, `type`, `amount {amountMinor, currency}?`, `date?`, `dueDate?`, `merchantGuess?`, `lineItems` | Inbox → `inbox.match`; Recurring → `bill_occurrences(source = invoice)` when `type = invoice` and `dueDate`; Enrichment → Merchant guess as a hint | `receipt_extracted` (audit) | `inboxItemId` + `extractedHash` |
| `receipt.match_suggested` | Inbox · `inbox.match` (≥ 0.6, auto-match off) · B19 | `inboxItemId`, `suggestions[{transactionId, confidence, scores}]` | Notifications → owner (combine 24 h); UI → review queue card | `receipt_match_suggested` (notify · 3; owner; combine) | `inboxItemId` + `transactionId` |
| `receipt.match_confirmed` | Inbox · `inbox.confirm_match` (user or auto once calibrated) · B19 | `inboxItemId`, `transactionId`, `attachmentId`, `lineItems` | Ledger → Attachment written on the Transaction (the one sanctioned cross-context write, by door); Recurring → invoice occurrence `paid`; Enrichment → line items as Category hints (W4); Notifications → owner | `receipt_matched` (notify · 3; owner; `undo` = unmatch) | `inboxItemId` + `transactionId` |
| `receipt.match_declined` / `receipt.unmatched` | Inbox · `inbox.decline_match` / `unmatch` · B19 | `inboxItemId`, `transactionId`, `reason?` | Inbox → decline memory (`inbox_blocklist` pattern on repeated declines); Ledger → Attachment unlinked on unmatch | `receipt_match_declined`, `receipt_unmatched` (audit; `undo`) | `inboxItemId` + `transactionId` + event |
| `inbox.transaction_created` | Inbox · `inbox.create_transaction` door (cash / unsynced Account) · B19 | `inboxItemId`, `transactionId`, `accountId` | Ledger → `transaction.posted` follows with the Attachment linked on creation | `inbox_transaction_created` (audit; `undo`) | `inboxItemId` |
| `inbox.address_rotated` | Inbox · `inbox.rotate_address` · B19 | `oldSlugHash`, `rotatedAt` | Notifications → owner (new address; email) | `inbox_address_rotated` (notify · 2; owner) | `spaceId` + `rotatedAt` |

### 2.12 Insights

| Event | Producer | Payload | Consumers | Activity | Key |
|---|---|---|---|---|---|
| `rollup.rebuilt` | Insights · `analytics.rollup` · B15 | `months[]`, `importBatchId` \| `syncRunId` | UI → broadcast; nothing else (read side) | `rollup_rebuilt` (audit; one row per run) | `importBatchId` \| `syncRunId` |
| `insight.generated` | Insights · `digest.weekly` · B29 | `insightId`, `period`, `metrics`, `anomalies[]`, `actions[]` | Notifications → owner (weekly digest email) | `weekly_digest` (notify · 2; owner; email) | `period` |
| `anomaly.detected` | Insights · rollup or `transaction.posted` (large spend vs series / Category baseline) · B29 | `transactionId`, `kind` (`large_spend`), `baseline`, `observed` | Notifications → owner | `large_spend` (notify · 2; owner) | `transactionId` + `kind` |

### 2.13 Agentic

| Event | Producer | Payload | Consumers | Activity | Key |
|---|---|---|---|---|---|
| `api_key.created` / `api_key.revoked` | Agentic · settings / `nech auth` · B05, B25 | `keyId`, `prefix`, `scopes[]`, `disabledTools[]` | Notifications → owner (security email on create) | `api_key_created` (notify · 2; owner; email), `api_key_revoked` (audit) | `keyId` + event |
| `oauth.client_authorised` / `oauth.token_revoked` | Agentic · consent page (B05/S3b) / revoke (`/oauth/revoke` B05/S3, Settings › Developer B05/S6) · B05 | `clientId`, `clientName`, `scopes[]`, `resource` | Notifications → owner on first authorisation of a client | `oauth_client_authorised` (notify · 2; owner), `oauth_token_revoked` (audit) | `clientId` + event |
| `export.completed` | Agentic · `export.space` / `export_transactions` · B09, B31 | `jobId`, `kind`, `signedUrlExpiresAt` | Notifications → owner (download link; `job_status` reads it) | `export_completed` (notify · 2; owner) | `jobId` |
| `proposal.created` / `proposal.decided` | Agentic · proactive assistant (W5, B33) · B33 | `proposalId`, `tool`, `input`, `decision?` | Notifications → owner (approve / decline); the producing door runs only on `approved` | `proposal_created` (notify · 2; owner), `proposal_decided` (audit) | `proposalId` + event |
| `webhook.delivered` / `webhook.failed` | Agentic · outbound deliveries (W5, B33) · B33 | `endpointId`, `event`, `attempt`, `status` | Notifications → owner after 3 failures | `webhook_failed` (notify · 3; owner), `webhook_delivered` (audit) | `deliveryId` |

### 2.14 Notifications & Audit

| Event | Producer | Payload | Consumers | Activity | Key |
|---|---|---|---|---|---|
| `activity.undone` | Notifications & Audit · `activities.undo` door (confirm token) · B09 | `activityId`, `type`, `undo` | the producing context's undo handler (Ledger, Enrichment, Inbox, Budgets, Credit, Investments, Trips) reverts and emits its own audit row | `activity_undone` (audit; never undoable) | `activityId` |
| `notification.settings_changed` | Notifications & Audit · settings page · B29 | `type`, `channels[]`, `enabled` | Notifications → the dispatcher re-reads the setting; audit | `notification_settings_changed` (audit) | `type` + `correlationId` |

## 3. Band summary

| Band | Priority | Recipient | Channels | Rows above |
|---|---|---|---|---|
| notify | 1 | owner | in-app + email + push (W4) | `test_status_expiring` |
| notify | 2 | owner | in-app + email per settings | `sync_failed`, `consent_expiring`, `connection_disconnected`, `relink_merged`, `base_currency_changed`, `base_currency_recomputed`, `bill_due`, `invoice_due`, `goal_reached`, `weekly_digest`, `large_spend`, `api_key_created`, `oauth_client_authorised`, `export_completed`, `inbox_address_rotated`, `proposal_created` |
| notify | 3 | owner (combined daily where marked) | in-app; email only when enabled | `connection_linked`, `merchant_approved`, `merchant_rejected`, `transaction_needs_review`, `duplicate_found`, `import_completed`, `series_amount_changed`, `series_account_changed`, `series_missed`, `envelope_overspent`, `card_state_changed`, `receipt_match_suggested`, `receipt_matched`, `webhook_failed` |
| audit | 4–10 | — | — | everything else; `undo` where the row says so |

The matrix (events × channels × defaults, digest cadence) is G4; until it lands, every notify row above defaults to in-app on, email on for priority ≤ 2.
