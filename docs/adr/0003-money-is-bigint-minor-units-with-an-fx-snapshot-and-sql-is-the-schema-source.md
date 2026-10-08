# 0003 — Money is `bigint` minor units in the Account's currency with a `currencies` exponent table; FX rates are `numeric(20,10)` and every monetary row snapshots its base amount at `effective_date`; the schema's source is declarative SQL in `packages/supabase/supabase/schemas` with a derived Drizzle schema and a drift gate

- **Status:** Proposed · lands B02 (§D1, §D2, §D5, §D6) · B04/S3 (§D3's `fx_rates` table and `fx.daily`) · B07 (§D4's columns) · B12 (§D3's backfill and carry-forward, §D4's recompute)
- **Date:** 2026-10-08
- **Deciders:** Alex (owner)
- **Implements:** D19, D22, D50 (`effective_date` basis), D35 (base currency switch by recompute), D59 (envelope FX snapshot shape); binding corrections "Money", "`effective_date`", "One schema source"; wayfinder P7
- **Amends:** none
- **Builds on:** 0002 D6 (fresh baseline)
- **Context:** Ledger (shared kernel — every monetary context: Budgets & Goals, Credit & Loans, Investments, Trips, Insights)

## Context

**What:** how an amount, a currency, a rate and a converted amount are stored, rounded and converted; and which artefact is the schema's truth. **Why:** midday stores money as `numeric(10,2)` cast to JS floats and keeps one latest rate at two decimals, so a GBP/JPY conversion or a split of £10.00 three ways loses pence; and it carries two schema sources (hand-written Drizzle with 110 `pgPolicy()` stubs; hosted-only SQL), so a column type can drift between what Postgres holds and what the API believes. **How:** integer minor units plus an exponent table, a custom Drizzle type that never leaks `BigInt`, dated rates at ten decimals, one snapshot rule keyed on one date, SQL as the only source with a pull-and-diff gate.

Verified:

| Fact | Evidence |
|---|---|
| midday money type is a float cast | `midday:packages/db/src/schema.ts:40` `numericCasted = customType<…>`; `transactions.amount numericCasted({ precision: 10, scale: 2 })` at `:376`, `balance` at `:384` |
| midday rates are latest-only at 2 dp | `schema.ts:1155-1160` `exchange_rates … rate: numericCasted({ precision: 10, scale: 2 })` |
| midday sign convention | adapters normalise negative = outflow; Plaid is inverted in `midday:packages/banking/src/providers/plaid/transform.ts:187-190` |
| Two schema sources at the pin | `packages/db/src/schema.ts` (4215 lines, ≈110 `pgPolicy()`), `packages/db/migrations` (40 files) and base SQL only in the hosted project (ADR 0002 D6) |
| The declarative-SQL pattern Nech adopts (D22 fixes cadae's location) | `shocking-energy:apps/base/supabase/schemas/NN_*.sql` (`00_extensions.sql` … `16_assets.sql`); `cadae:packages/supabase/supabase/schemas/NN_*.sql` with `cadae:tooling/migration-versions.test.ts` (540 lines) and `deploy-filters.test.ts` |
| Rates source | Frankfurter v2 (ECB provider) daily after 17:00 CET; ECB `eurofxref-hist` for backfill (research §Infra) |
| The spike that pins the type end-to-end | P7: `minorUnits()` over `bigint` through pg → tRPC → REST → MCP → CLI with no `BigInt` leak; JPY↔GBP `round_half_even` fixtures; `allocate()`; drift gate catches `numeric`→`bigint` |

## Decisions

### D1 — Money columns and the `currencies` table

Every amount is `<name>_minor bigint not null` beside a `currency char(3) not null references currencies(code)`. `currencies(code primary key, exponent smallint, is_iso boolean, name text)` is global (design rule 8), seeded from ISO 4217 with its exponents (GBP 2, JPY 0, BHD 3) plus non-ISO rows flagged `is_iso = false`. A crypto balance is never a cash minor unit: it is a Holding with `qty numeric(38,18)` × a price (Investments). `amount_minor` is always in the Account's currency; a provider amount in another currency goes to `original_amount_minor` / `original_currency` and `amount_minor` is derived from the provider's exchange information or the balance delta, else the row is `status = needs_review` (I12). An Account's `currency` is immutable once it has rows; one unknown→known transition is allowed while it has none (midday's XXX healing, re-expressed as a trigger).

### D2 — `minorUnits()`: JS `number`, never `BigInt`; `allocate()` and `round_half_even`

`packages/db` declares one Drizzle custom type `minorUnits()` mapping SQL `bigint` ⇄ JS `number`; it throws on a value outside `Number.isSafeInteger` (±2^53), so no `BigInt` crosses tRPC, REST (JSON number), MCP (JSON number) or the CLI. `packages/ledger/money` exports `allocate(total, weights)` (largest-remainder; Σ parts = total exactly) for Splits and envelope assignments, `convert(amountMinor, rate, expSrc, expBase)` and `roundHalfEven`. Liability balances are stored positive = owed (I7); negative = outflow on Transactions (design rule 2).

### D3 — `fx_rates`: dated, ten decimals, never 1:1 by default

`fx_rates(date, base char(3), quote char(3), rate numeric(20,10), provider text, primary key (date, base, quote))`, global, created by the spine in W0 — `25_fx_rates.sql` with its migration at the `ops` minute decade, B04/S3 — so `fx.daily` runs from M0; B12 extends the FX band in `26–29` (`docs/product/programme.md` §3 rule 3; a crossing recorded in `docs/product/domain/context-map.md` §7). `fx.daily` (ADR 0005 D4) pulls Frankfurter after 17:00 CET; backfill from ECB history; a weekend or holiday carries the last ECB rate forward (`fx_rates_on(date, base, quote)` resolves to the latest `date ≤ d`). A missing rate blocks `base_amount_minor` and the job retries — it never defaults to 1:1 (I10). Rates are the only `numeric` money-adjacent column; prices use their own precision (Investments).

### D4 — One snapshot rule on one date

`effective_date = coalesce(authorized_date, booked_date)` is a generated column on `transactions` and the single date used for the FX snapshot, Budgets, Recurring series detection, Sankey periods and month boundaries (D50). Every monetary row carries `base_amount_minor, base_currency, fx_rate, fx_rate_date` with `base_amount_minor = round_half_even(amount_minor × rate × 10^(exp_base − exp_src))`. A pending row is re-snapshotted on posting unless `base_amount_minor ∈ locked_fields` (I5). Spend reports convert at `effective_date`; Net worth and Holdings convert at the report date; a matched refund re-uses its purchase's rate and reports the difference as FX gain/loss (ADR 0013). `spaces.base_currency` is chosen at onboarding and changed only by the background job `ledger.recompute_base(space_id)` (B12), which rewrites every snapshot and rollup; the API refuses a direct column update.

### D5 — SQL is the schema's source; Drizzle is derived; a drift gate holds them together

`packages/supabase/supabase/schemas/NN_*.sql` (declarative: tables, grants, RLS, functions, triggers, buckets) + `packages/supabase/supabase/migrations/*.sql` (hand-written, additive-only per D22) + `packages/supabase/supabase/tests/*.sql` (pgTAP) are the truth. `packages/db/src/schema/*.ts` (one file per context; inherited midday tables in `schema/inherited.ts` until their block) is **derived**: `bun run schema:drift` (`tooling/stack/schema-drift.ts`, B02/S4) runs `supabase db diff` on a scratch copy and `drizzle-kit pull` against the local stack into a temp dir, strips every `pgPolicy()`, maps `bigint` columns ending in `_minor` to `minorUnits()` and `numeric(20,10)` to `fxRate()`, re-attaches hand-kept `relations()` from `packages/db/src/relations/*.ts`, and reports every difference from the committed files. `tooling/stack/schema-drift.test.ts` repeats it in CI and fails on any table / column / type / nullability difference, including a `numeric`→`bigint` mismatch (P7's acceptance). Nobody edits `packages/db/src/schema/*.ts` by hand; nobody runs `drizzle-kit generate`. midday's hosted-only functions are authored in `NN_functions.sql` (ADR 0002 D6).

### D6 — Lane-reserved schema files and the migration runner

Each lane owns a numeric range of `NN_*.sql` files and a minute decade of migration timestamps (D39); the ranges are pinned in `docs/product/programme.md` §3 rules 3 and 8 and checked by `tooling/migration-versions.test.ts`. Hosted migrations run from one CI job (ADR 0005 D5); a migration PR merges before the code that depends on it (expand, then contract in a later block).

## Consequences

- Easier: pence-exact totals, Splits that sum, a JPY account beside a GBP one, a reproducible base-currency switch, one derived schema nobody argues with.
- Harder: every midday query is rewritten for minor units (B07 budgets the `transactions` and `transaction-matching` ports); every monetary insert must pass through the snapshot path; the drift gate needs a local Supabase in CI.
- Forbidden: `numeric` or `float` for an amount; `BigInt` in a response; a rate at fewer than ten decimals; a 1:1 fallback; a hand edit of `packages/db/src/schema/*.ts`; a `pgPolicy()` in Drizzle; `drizzle-kit generate`; a direct update of `spaces.base_currency`.
- Migrations: B02 — `currencies`, the `minorUnits` convention, `08_functions.sql`; B04/S3 — `25_fx_rates.sql`; B07 — ledger columns; B12 — `26–29` and the recompute job.
- Tests that prove it: P7 fixtures (`JPY→GBP`, `GBP→JPY`, `allocate([1000,3])`, safe-integer refusal, no-`BigInt` round-trip on all four doors); `tooling/stack/schema-drift.test.ts` red on an injected `numeric` column; pgTAP: `currencies` FK on every `currency` column, immutability trigger on `accounts.currency`, I10 (missing rate → job retry, no row with `base_amount_minor` and no `fx_rate`); I5 re-snapshot on posting; `migration-versions.test.ts`.
- Landed by: B02/S2 (`currencies`), B02/S4 (`minorUnits()` / `fxRate()`, the derived schema, `schema:drift` and its gate), B04/S3 (`fx_rates`, `fx.daily`), B07 (columns + queries), B12 (backfill, carry-forward, recompute).

## Alternatives considered

- **`numeric(19,4)` with a decimal library.** Rejected: JSON cannot carry it losslessly across four doors; integers are exact and cheap.
- **`BigInt` end-to-end.** Rejected: `JSON.stringify` throws; tRPC / MCP / CLI would each need a codec; ±2^53 minor units is 90 trillion GBP.
- **Keep `numericCasted`.** Rejected: float casts at `schema.ts:40` are the bug.
- **Drizzle-first (`drizzle-kit generate`) with grants SQL appended per migration.** Rejected: RLS, roles, triggers and functions would live outside the generator; cadae's trap table records `pull` dropping `USING` — the derived direction with a gate is the safe one.
- **Latest-only rates.** Rejected: historical conversion is the product.
- **Transaction-date vs booked-date basis chosen per report.** Rejected: one date or the reports disagree with each other (D50).

## Open questions

Each row carries its default and decide-by. Wayfinder tickets are tracked on the Map (G-tickets also in `docs/product/decision-log.md` §2); a row without a ticket is decided by the landing brief's session and mirrored in that brief's Open questions (ADR 0010 D3).

| Ticket | Question | Default | Decide by |
|---|---|---|---|
| P7 | Does `drizzle-kit pull` preserve enough (comments, generated columns) for the derived files, or does `schema:drift` need a post-processor per shape? | post-processor with a snapshot test | B02/S4 |
| — | Precision for security prices (GBX, crypto) | `numeric(28,10)` on `security_prices.price`, exponent shift on `securities` | B27 |
| — | Rounding when a split allocation hits a zero-exponent currency | largest remainder in whole units | B07 |
| D35 | Does the recompute job also rewrite `transfers.fx_spread_minor` and `rollups_monthly`? | yes, both, in the same run | B12 |
