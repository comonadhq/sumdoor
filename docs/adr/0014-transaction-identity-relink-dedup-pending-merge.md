# 0014 — A transaction is `(account_id, provider_txn_id)` on an Account whose identity survives relink; relinks and CSV overlaps merge in a deterministic batch, duplicates are found by tiers, pending rows are shown and carried, an import batch undoes safely, and a merge keeps what the user wrote

- **Status:** Proposed · lands B07 (relink merge and `sync_from_date` B17; tiers 4–5, queue and merge B21; import undo B11)
- **Date:** 2026-10-08
- **Deciders:** Alex (owner)
- **Implements:** D29 (pending shown, edits migrate to posted), D43/D45 (CSV first, then banks over the same months), D65 (replayable runtime: two-step cursors, `import_batches.undone_at`); binding corrections — identity, I4b, I18, I19, I20, dedup tiers, pending carry-over
- **Amended:** 2026-10-08 by DZ-72 — Context evidence restated as Provider contracts and Sumdoor's own constraints; no decision changed; 2026-10-08 by DZ-81 — the erasure of a whole Space is the one exception to "never deleted" (§D7, Consequences)
- **Amended:** 2026-11-01 by DZ-91 — same-id Provider modifications preserve I1 and I5 through the compatibility prerequisite T40 before B09/S3 and S5.
- **Amended by:** 0022 (DZ-81) — the erasure exception to "never deleted" (§D7)
- **Builds on:** 0003 (minor units), 0004 D5 (several Connections per Institution), 0008 (providers), 0012 (`effective_date`, FX re-snapshot)
- **Landed:** in part · B07 — §D1 (B07/S1: `wallets`, `accounts` with identity tuple `provider_account_id`, `persistent_account_id`, `mask`, `name`, `kind`, `currency`, `private.account_identifiers` for encrypted IBAN and sort code, `private.accounts_currency_fixed()`, and 3-column currency keys on `account_balances_daily` and `valuations`; B07/S2: `transactions` in `12_transactions.sql` and `12_transactions_indexes.sql` with unique `(account_id, provider_txn_id)`, `(account_id, fingerprint, booked_date)` index, `provider_bank_ref`, `pending_provider_id`, `merged_into_id`, `superseded_by_id`, `removed_at`, `locked_fields[]`, `splits_stale`, `synthetic`, generated `effective_date`, 3-column Account currency FK, Category lineage trigger, keyset/FTS/trgm indexes, and no `authenticated` DELETE grant); §D5–§D6 in part (B07/S3: `18_import_batches.sql` with `import_batches.undone_at`, `superseded_from_date`, `file_sha256`, `file_path` P90D nulling, non-destructive grants, and `transactions.import_batch_id` FK, plus `13_transaction_details.sql` `transaction_splits` with deferred Σ guard and Category lineage trigger, `tags`, `transaction_tags`, `attachments`, `85_activities.sql` `activities` notify and append-only audit bands, `apps/api/src/services/notifications/{events,registry}.ts`, `packages/db/src/queries/{db,events}.ts`, and `packages/db/src/test/roles.ts`); §D3 in part (B07/S4: `fingerprint()` and `normaliseFingerprintDescription()` in `packages/ledger/src/fingerprint.ts`, `packages/db/src/money-columns.test.ts` over all eleven derived B07 `public` tables plus `private.account_identifiers`, and `tooling/boundaries.test.ts` activating `money-through-minor-units` and `pure-packages-have-no-io` for `packages/ledger`); §D4, §D7 in part (B07/S5: `packages/db/src/queries/transactions.ts` sorts by `(effective_date, id)` in reverse order with an opaque page key and 9 filters. `visibleTransactionsWhere()` hides rows with `merged_into_id`, `superseded_by_id` or `removed_at` and keeps `status = excluded`. `getTransactionById()` reads Splits, Tags and Attachments. `searchTransactions()` uses full text search and falls back to `pg_trgm` word similarity at `0.6`. Tests use local access through `packages/db/src/test/owner.ts` and 50,000 rows to measure time and inspect query plans. B07/S6: Space-scoped query modules `packages/db/src/queries/{accounts,wallets,splits,tags,attachments,import-batches}.ts` with pre-commit `I1_splits_sum_to_parent` guard and non-destructive `import_batches` reads/writes, plus `LOCKABLE_TRANSACTION_COLUMNS`, `TRANSACTION_FX_SNAPSHOT_COLUMNS`, `planTransactionUpdateColumns()`, and `updateTransactions()` in `transactions.ts` honouring `locked_fields`, atomic four-column FX snapshot locks, and fingerprint coupling on `amount_minor`/`raw_description`; B07/S7: `LANE_A_ACTIVITY_TYPES` in `packages/db/src/vocabularies.ts`, `locked_fields` updates on User edits in `updateTransactions()`, audit-band `DomainEvent[]` returns with reversible `undo` payloads (or `undo: null` where S6 holds no inverse) across all non-exempt S6 mutation queries, `joinTransactionUpdatedEvents()` in `packages/db/src/queries/events.ts`, `apps/api/src/services/ledger/events.ts` registering all 6 Ledger events, `docs/product/domain/events.md` catalogue rows, and `events-are-catalogued` switched on in `docs:check`; B07/S8: the named invariant suite `packages/db/__tests__/invariants/` over I1, I4, I5, I7, I12 and I14, with `I4_provider_identity` holding the unique Provider identity and the hidden superseded row, `I14_no_resurrection` holding that a merged row stays hidden and stored and that no query removes a Transaction, the ledger seed `seed/lanes/a.sql` with `ledger_seed.test.sql`, and `cross-context-via-contracts-only` switched on in `tooling/boundaries.test.ts`); §D6 (B11/S4) · `imports.undo` marks untouched rows and lists the first reason for each row kept. The inverse through `activities.undo` restores only matching IDs and timestamps. B14/S3 (#693, DS-236) keeps a linked leg on Import undo (§D6). The reason `transfer_id` follows `splits` and precedes `merged_into_id`. The Ledger function `moveCanonical` moves Transfer links and refusal keys for §D2, §D4 and §D7. B17 and B21 supply the callers. B21/S1 (#726, DS-264) covers the pure rules of §D3 and §D4 in `packages/matching`. Stable IDs establish identity. Pending links use the named predecessor or the Effective date rule. Ties and amount changes need review. Tiers 3 to 5 only propose ordered pairs. The command `bun run eval:duplicates` replays the P8 labels. B21/S3 (#728, DS-266) stores §D3 proposals in `duplicate_candidates`. Statement preview and detection compare booked dates. Detection reads the current rows after commit. B21/S4 (#729, DS-267) covers the confirmed merge in §D7. Preview and confirmation use `planMerge`. Ledger keeps the loser and moves the original Attachment under DS-378. Undo checks both row versions and the links. The §D6 check keeps Transfer fees and canonical rows. B17 still owns the §D2 batch, §D3 Provider flags, §D5 cutover and §D7 Provider forwarding and Salt Edge write. B21/S5 (#730) adds the §D3 review queue and the §D7 Doors for one pair. B21 still owns bulk decisions, §D4 edit carry and expiry.
- **Context:** Ledger · Connections

## Context

**What:** what makes two provider rows the same transaction, how a reconnect or a CSV overlap avoids a duplicate storm, how a pending row becomes a posted one without losing the user's edits, and who wins when two rows merge. **Why:** keying rows per Connection and upserting with "ignore duplicates" means a UK relink (new Plaid `Item`, new ids) or a Salt Edge reconnect (new connection id) re-imports up to 730 days as unmatched rows and `modified[]` never applies; the owner's first months are CSV, and the first real sync overlaps them by 60–730 days; the first plan's tier-4 "windowed hash" was uncomputable. **How:** key on a stable `account_id`, remember supersession, batch-merge deterministically, index a content fingerprint and join it within ±3 days, carry pending edits by id or fingerprint, and write the precedence down.

Evidence:

| Fact | Where | Consequence |
|---|---|---|
| An upsert that skips conflicting rows (`on conflict do nothing`) never applies a changed row from `modified` | Plaid `/transactions/sync` returns `added`, `modified` and `removed`; Salt Edge re-sends changed rows under the same id | the in-run upsert applies `added/modified/removed` |
| A relink is a second Connection to the same Institution | ADR 0004 D5 (no uniqueness on Institution per Space) | identity lives on the Account, not on the Connection |
| Plaid UK/EU Connections (Plaid `Item`s) cannot use update-mode account selection; consent renewal is often `/item/remove` + relink → new `item_id` and new `transaction_id`s; `account_id` may change, `persistent_account_id` is stable where filled | research digest (Plaid); Plaid account fields `account_id`, `persistent_account_id`, `mask` | identity tiers, not provider ids, define an Account |
| Salt Edge pending ids are unstable (pending set replaced per fetch); `extra.id` carries the bank's own reference; `duplicated` and `extra.possible_duplicate` flags exist | research digest (Salt Edge v6) | pending rows are never keyed; `extra.id` is tier 1.5 |
| Owner imports 12 months of CSV per Account before any bank sync (T10) | D43, D45, D58 | overlap on first sync is the rule, not the exception, until `sync_from_date` cuts it |

Decision sentences (binding corrections): "transactions keyed `(account_id, provider_txn_id)`; `account_id` survives relink via tiers (Plaid `persistent_account_id` → IBAN/sort-code+mask → currency+type+name); `connections.supersedes_connection_id`; `bank.relink_merge` deterministic batch merge (|Δdate| ≤ 1, descriptor ≥ 0.8, one-to-one, carries links/locked fields/rejected pairs/dismissed candidates); Salt Edge `extra.id` = dedup tier 1.5; I4b 'relink never produces a user-visible duplicate'"; "`fingerprint = hash(account_id, amount_minor, currency, normalised_description)` + index `(account_id, fingerprint, booked_date)` + ±3d join; CSV↔bank overlap handled by per-account `sync_from_date` cutover + tier-4 skip at upsert (I18) and batch auto-merge (CSV row = loser); `modified[]/removed[]` forwarded to canonical after merge; amount change on `posting` → `splits_stale` + review; merge precedence I20; I19 import-undo rule".

## Decisions

### D1 — Identity is `(account_id, provider_txn_id)`; an Account's identity survives relink

Implements I4 and I12. `transactions` is unique on `(account_id, provider_txn_id)` for provider rows (`provider_txn_id` NULL for manual and CSV rows, which carry `import_batch_id` and a fingerprint instead). `accounts` is one row per stable identity resolved by `findMatchingAccount` in this order: Plaid `persistent_account_id` → IBAN / sort-code + account-number mask (Salt Edge `account_number`, `iban`; Plaid `mask`) → `(currency, type, normalised name)` within the same Institution. `accounts.currency` is immutable once the Account has rows; one unknown→known transition is allowed while it has none. `provider_bank_ref` stores Salt Edge `extra.id`.

### D2 — A relink supersedes its predecessor and merges in a deterministic batch (I4b)

Implements I4b. Reconnect creates a new Connection with `supersedes_connection_id`; `bank.relink_merge` re-binds the predecessor's Accounts by §D1's tiers, then over the overlap window merges one-to-one: same Account, exact `amount_minor`, `|Δ booked_date| ≤ 1`, normalised descriptor similarity ≥ 0.8, each old row matched at most once, best score first. The provider row from the new Connection is canonical; the old row becomes `merged_into_id` → canonical and every link (`transfer_id`, splits, tags, attachments, `recurring_series_id`, `trip_id`, notes, `locked_fields`, `flow_type_override`, `category_id`) moves to it; `rejected_transfers` and dismissed `duplicate_candidates` follow the pair. Only leftovers reach the review queue; the user sees one line: "Reconnected Monzo: 412 rows matched automatically, 3 need you". The same procedure runs for a CSV batch that overlaps a synced Account (§D5), with the CSV row as loser.

### D3 — Duplicates are found by tiers; synthetic rows never enter tiers 1–4

Implements the dedup rules.

| Tier | Key | Action |
|---|---|---|
| 1 | `(account_id, provider_txn_id)` | upsert through DZ-91; `modified[]` applies or is held, `removed[]` tombstones |
| 1.5 | `(account_id, provider_bank_ref)` (Salt Edge `extra.id`) | treat as the same row across Connection ids |
| 2 | Plaid `pending_transaction_id` → `pending_provider_id` | pending → posted carry-over (§D4) |
| 2b | §D4's pending-link rule when a Provider gives no pending id (Salt Edge) | pending → posted carry-over (§D4) |
| 3 | Salt Edge `duplicated` / `extra.possible_duplicate` | auto-link as a `duplicate_candidates` row with `tier = 3`, merged after review |
| 4 | `fingerprint = sha256(account_id ‖ amount_minor ‖ currency ‖ normalised_description)`, index `(account_id, fingerprint, booked_date)`, join `|Δ booked_date| ≤ 3` | skip at upsert when the match is an import-batch row (§D5); otherwise a candidate |
| 5 | same Account, exact `amount_minor`, `|Δ booked_date| ≤ 3`, `pg_trgm` similarity ≥ 0.6 on the normalised descriptor | a candidate with plain-word evidence ("same amount, 1 day apart, descriptor 0.92 similar") |

`synthetic = true` rows (ADR 0015 D6, ADR 0016 D6) are left out of tiers 1–4 and Provider balance reconciliation. Every candidate is a `duplicate_candidates(a_id, b_id, tier, score, evidence, status open|merged|dismissed)` row; auto-merge happens only at tiers 1, 1.5, 2, 2b (unless the amount changed) and inside §D2's batch.

### D4 — Pending rows are shown, carried and superseded, never deleted

Implements D29, I4 and I5. A pending row renders greyed with a badge and counts in Envelopes by the Space setting (D60). When it posts, the posted row is linked to its pending row by tier 2 (Plaid `pending_transaction_id`); where no pending id exists — Salt Edge, the primary UK Provider, whose pending set is replaced on every fetch and whose pending rows carry no `booked_date` — by the **pending-link rule**:

| Leg | Rule |
|---|---|
| Scope | same Account, same sign, both rows provider rows, the pending row not yet linked |
| Date | `\|Δ effective_date\| ≤ 3` — never `booked_date`, which a pending row lacks |
| Amount | `amount_minor` equal, or — for a card-present purchase (`payment_channel` in store) — larger in magnitude by at most 25 % of the pending amount (tips); P9's Salt Edge fixtures pin the tolerance |
| Descriptor | normalised-descriptor similarity ≥ 0.6 after stripping `PENDING` / `PENDING -` and processor prefixes (`SQ *`, `PAYPAL *`) |
| Assignment | one-to-one, best score first (descriptor, then amount, then date distance); ties go to the review queue |

The tier-4 fingerprint is never used for this link: a tip or a `PENDING` prefix changes it. Once linked, category, notes, tags, attachments, splits, `transfer_id`, `recurring_series_id`, `flow_type_override` and `locked_fields` move to the posted row, and FX is re-snapshotted at the new `effective_date` unless `base_amount_minor` is locked (ADR 0012 D3). If `amount_minor` changed, the row is flagged `splits_stale` and enters the review queue instead of auto-merging (I1). The pending row gets `superseded_by_id` → the posted row and stays hidden, never deleted. A pending row **missing** from a newer pending set is not dropped: it stays pending while its link window is open (`effective_date` + 7 days), linking by the rule above if its posted row arrives; when the window closes unlinked it is superseded with no successor (`superseded_by_id` null, `status = excluded`), hidden from lists and reports, and — if it carried a user edit — listed in the review queue so the owner can re-attach it. A `modified[]` or `removed[]` element addressed to a merged or superseded row targets its canonical. Same-id modifications follow DZ-91 before they change the active row.

> **Amended 2026-11-01 by the board — same-id Provider modifications (DZ-91).** Replaced: “A `modified[]` or `removed[]` element addressed to a merged or superseded row applies to its canonical.” A reader could apply an incompatible modification directly and reject the whole sync page under I1. What holds: DZ-91. Source: PR #365, T40 (#381).

### D5 — `sync_from_date` cutover makes CSV overlap the exception (I18)

Implements I18 and D43. When an Account gains its first Connection, `accounts.sync_from_date` defaults to `max(booked_date of its import-batch rows) + 1 day` (editable in the connect step); `bank.sync_account` ingests provider rows dated on or after it and, for the overlap before it, runs §D2's batch with the CSV row as loser and the provider row as canonical. At upsert, a provider row whose tier-4 fingerprint matches an import-batch row within ±3 days is linked, never inserted twice; `import_batches.superseded_from_date` records the cut.

### D6 — Undo of an import batch soft-deletes only untouched rows (I19)

Implements I19 and D65. `imports_undo` (destructive, confirm token) sets `import_batches.undone_at` and soft-deletes every row of the batch that has no user edit (`locked_fields` empty, no `flow_type_override`, no notes/tags/attachments/splits), no `transfer_id`, no `merged_into_id` and is nobody's canonical; the remainder is listed with the reason and left in place. `analytics.rollup(import_batch_id)` rebuilds the affected months (I15).

### D7 — Merge precedence (I20) and no resurrection (I14)

Implements I20 and I14. On merge the survivor is the canonical row: a provider row over a CSV row, the newer Connection's row over the superseded one, otherwise the user's choice. Field by field: a user-edited value beats a provider value; the survivor's provider fields (posted date, descriptor, provider ids) beat the loser's; user category, notes, tags, attachments and splits are unioned, conflicts resolved for the survivor with the loser's values kept in `evidence` and shown in the merge preview. The loser gets `merged_into_id`, is hidden from every list and report, and is never deleted; a later resync of its provider id updates the canonical. A user-confirmed merge of two Salt Edge rows is pushed back with `PUT /transactions` `duplicate: true`. `locked_fields` are never overwritten by sync, enrichment, rules or merge (I5).

Erasure exception (DZ-81): "never deleted" here, in §D4 and in `domain/model.md` R7 and I14 governs a living Space. The one exception is the erasure of a whole Space through the DZ-81 saga: after the 7-day grace, `space.erasure_started` deletes the auth user, and the `auth.users → users → spaces` cascade removes every Transaction of that Space, pending, merged and superseded rows included. A User's erasure overrides identity retention. Tombstone ids are kept 90 days and replayed after any restore, so a restore never brings an erased Space's rows back; no other path hard-deletes a provider row.

## Consequences

| Decision | Landed in B14/S4 | Still to land |
|---|---|---|
| §D4, §D6, §D7 | Ledger checks refund history after a canonical change, Import undo or restore. The check respects Locked fields (DS-237). | B17 supplies Provider changes. B21 handles Duplicate candidates. |

- Easier: a reconnect is a one-line summary, not a queue; the owner's CSV history and bank history become one ledger; undo is safe to offer on every import.
- Harder: every provider adapter must return the identity tuple; the upsert path is built around the tiers from its first line (`packages/ledger` + `packages/db/queries/transactions`); fixtures for three relink shapes are mandatory before B17 ships.
- Forbidden: `(connection_id, provider_txn_id)` as a key; hard-deleting a pending or merged row outside a whole-Space erasure (§D7, DZ-81); auto-merging an amount change; a synthetic row in a dedup tier; a hash that encodes a date window; a resync that resurrects a loser.
- Migrations: B07 (unique index, `fingerprint`, `pending_provider_id`, `provider_bank_ref`, `merged_into_id`, `superseded_by_id`, `locked_fields[]`, `splits_stale`, `synthetic`, `import_batches.undone_at/superseded_from_date`), B13/B16 (identity tuple from adapters), B17 (`connections.supersedes_connection_id`, `accounts.sync_from_date`, `bank.relink_merge`), B21 (`duplicate_candidates`, review queue, merge doors).
- Tests: P8 goldens — tier 4/5 precision and recall pinned in `packages/matching`; P9 fixture `packages/ledger/relink-merge.test.ts` — Plaid remove+relink (new item and transaction ids), Salt Edge reconnect with a new connection id, CSV batch overlapping a synced Account: zero user-visible duplicates, links carried, no resurrection on resync; pgTAP `transactions_identity_unique`, `fingerprint_index_present`; `pending-carry.test.ts` — tier 2 and tier 2b carry-over, FX re-snapshot, locked base amount kept, amount change → `splits_stale` and no merge; P9's Salt Edge pending fixtures (B16/S4, B17/S4): a restaurant pending row that posts with a tip, a `PENDING`-prefixed descriptor, a pending row dropped from the next set and posted two days later, and one never posted — zero duplicates, edits carried, the unposted row superseded after its window, never deleted; `import-undo.test.ts` — edited and linked rows survive and are listed; `merge-precedence.test.ts` — one case per I20 clause, preview shows loser values.

## Alternatives considered

- **Key on `(connection_id, provider_txn_id)`** (first plan). Rejected: every UK reconsent floods tiers 4–5 and resurrects merged rows.
- **Windowed content hash** (`date ± 3d` inside the hash). Rejected: a hash cannot encode a window; bucket edges miss.
- **Propose every CSV↔bank overlap for review.** Rejected: hundreds of cards on the M4 demo; the batch is deterministic and the leftovers are few.
- **CSV row as canonical.** Rejected: the provider row carries ids, posted date and future `modified[]`.
- **Drop pending rows, insert posted ones.** Rejected: loses the user's edits and the Envelope's early view.

## Open questions

- Fog — thresholds `|Δdate| ≤ 1` and descriptor ≥ 0.8 for the batch, 0.6 for tier 5; default: as written until P8/P9 goldens say otherwise.
- R2 — Salt Edge `extra.id` fill rate per UK bank; default: tier 1.5 is opportunistic.
- R3 / R17 — Plaid `persistent_account_id` fill for UK institutions; default: fall to IBAN/mask tier.
