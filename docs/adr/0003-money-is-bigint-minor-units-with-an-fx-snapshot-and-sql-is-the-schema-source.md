# 0003 — Money is `bigint` minor units in the Account's currency with a `currencies` exponent table; FX rates are `numeric(20,10)` and every monetary row snapshots its base amount at `effective_date`; the schema's source is declarative SQL in `packages/supabase/supabase/schemas` with a derived Drizzle schema and a drift gate

- **Status:** Proposed · lands B02 (§D1, §D2, §D5, §D6) · B04/S3 (§D3's `fx_rates` table and `fx.daily`) · B07 (§D4's columns) · B12 (§D3's backfill and carry-forward, §D4's recompute)
- **Date:** 2026-10-08
- **Deciders:** Alex (owner)
- **Implements:** D19, D22, D50 (`effective_date` basis), D35 (base currency switch by recompute), D59 (envelope FX snapshot shape); binding corrections "Money", "`effective_date`", "One schema source"; wayfinder P7
- **Amends:** none
- **Amended:** 2026-10-08 by DZ-70/DZ-72 — Context evidence restated as the failure modes Nech designs out; D1's currency-healing rule and D5's derived files (one per context) and shared functions (`08_functions.sql`) described in Nech's own terms; no decision changed; 2026-10-08 by DZ-80 — crypto is a Security priced in fiat; security quantities and prices are `numeric(38,18)` decimal strings; the precision open question is closed (§D1, §D3)
- **Builds on:** 0002 (`numeric(10,2)` money is on the never-build list)
- **Landed:** in part · B02 — §D5 (B02/S1: `packages/supabase/supabase/schemas/` is the declarative source and the first migrations are written by hand from it, because the local `db diff` never reads `schemas/`; §D1 in B02/S2: `currencies(code, exponent 0–18, is_iso, name, symbol)` holding the 165 ISO 4217 codes with a minor unit plus `XXX`, loaded by migration; §D2 in part and §D5 in B02/S4: `packages/db` (`@nech/db`) with `minorUnits()` over `bigint`, a JS `number` refused outside ±(2^53 − 1) on read and on write, and `fxRate()` over `numeric(20,10)` as a decimal string; `packages/db/src/schema/*.ts` rendered from the SQL by `bun run schema:derive`, with no policy; `bun run schema:drift` at zero on both checks — `supabase db schema declarative sync` for what `schemas/` and the replayed migrations build, in place of §D5's `db diff`, which never reads `schemas/` (DS-101; roles, the roles migration, schema `storage`, schema `extensions` and rows are outside that comparison, DS-112), and a `drizzle-kit pull` compared with the derived files (DS-102)); still to land: §D2's `allocate()`, `convert()` and `roundHalfEven`, §D3, §D4, §D5's hand-kept `relations()`, and for §D6 the `docs:check` legs that take over the version and band rules `tooling/supabase-layout.test.ts` holds until then
- **Context:** Ledger (shared kernel — every monetary context: Budgets & Goals, Credit & Loans, Investments, Trips, Insights)

## Context

**What:** how an amount, a currency, a rate and a converted amount are stored, rounded and converted; and which artefact is the schema's truth. **Why:** money stored as `numeric(10,2)` and read as a JS float, beside one latest rate at two decimals, loses pence on a GBP/JPY conversion or a three-way split of £10.00; and two schema sources (a hand-written ORM schema with policy stubs beside SQL kept elsewhere) let a column type drift between what Postgres holds and what the API believes. **How:** integer minor units plus an exponent table, a custom Drizzle type that never leaks `BigInt`, dated rates at ten decimals, one snapshot rule keyed on one date, SQL as the only source with a pull-and-diff gate.

Evidence:

| Fact | Evidence |
|---|---|
| A float amount loses pence | IEEE-754 cannot hold 0.10 exactly; a three-way split rounded per part sums to £9.99 from £10.00 and to £20.01 from £20.00 — `allocate()` exists for that (D2) |
| A rate at 2 dp is wrong for low-value currencies | 1 JPY ≈ 0.005 GBP rounds to 0.01 or 0.00 at two decimals, an error of 100%; D3 keeps ten |
| Sign convention | every Provider adapter normalises negative = outflow; Plaid reports an outflow as positive, so its transform inverts the sign (`packages/banking/src/providers/plaid`, B13) |
| Two schema sources drift | a hand-written ORM schema beside SQL migrations lets a column be `numeric` in Postgres and `bigint` in the types with nothing red; the declarative SQL → derived types → drift gate direction fixes it (D5, D22) |
| The declarative-SQL layout (D22) | `packages/supabase/supabase/schemas/NN_*.sql` (`00_extensions.sql` onward, lane ranges per D39), checked by `tooling/migration-versions.test.ts` and `tooling/deploy-filters.test.ts` (B03) |
| Rates source | Frankfurter v2 (ECB provider) daily after 17:00 CET; ECB `eurofxref-hist` for backfill (research §Infra) |
| The spike that pins the type end-to-end | P7: `minorUnits()` over `bigint` through pg → tRPC → REST → MCP → CLI with no `BigInt` leak; JPY↔GBP `round_half_even` fixtures; `allocate()`; drift gate catches `numeric`→`bigint` |

## Decisions

### D1 — Money columns and the `currencies` table

Every amount is `<name>_minor bigint not null` beside a `currency char(3) not null references currencies(code)`. `currencies(code primary key, exponent smallint, is_iso boolean, name text)` is global (design rule 8), seeded from ISO 4217 with its exponents (GBP 2, JPY 0, BHD 3) plus non-ISO rows flagged `is_iso = false`. A crypto balance is never a cash minor unit: it is a Holding with `qty numeric(38,18)` × a price (Investments). A crypto asset is a fungible Security (`type = crypto`) priced in a fiat currency; `currencies` holds no crypto row (DZ-80, ADR 0021 D4). `amount_minor` is always in the Account's currency; a provider amount in another currency goes to `original_amount_minor` / `original_currency` and `amount_minor` is derived from the provider's exchange information or the balance delta, else the row is `status = needs_review` (I12). An Account's `currency` is immutable once it has rows; one unknown→known transition is allowed while it has none (a Provider can report an Account before its currency is known — ISO `XXX` — and the trigger lets that heal exactly once).

### D2 — `minorUnits()`: JS `number`, never `BigInt`; `allocate()` and `round_half_even`

`packages/db` declares one Drizzle custom type `minorUnits()` mapping SQL `bigint` ⇄ JS `number`; it throws on a value outside `Number.isSafeInteger` (±2^53), so no `BigInt` crosses tRPC, REST (JSON number), MCP (JSON number) or the CLI. `packages/ledger/money` exports `allocate(total, weights)` (largest-remainder; Σ parts = total exactly) for Splits and envelope assignments, `convert(amountMinor, rate, expSrc, expBase)` and `roundHalfEven`. Liability balances are stored positive = owed (I7); negative = outflow on Transactions (design rule 2).

### D3 — `fx_rates`: dated, ten decimals, never 1:1 by default

`fx_rates(date, base char(3), quote char(3), rate numeric(20,10), provider text, primary key (date, base, quote))`, global, created by the spine in W0 — `25_fx_rates.sql` with its migration at the `ops` minute decade, B04/S3 — so `fx.daily` runs from M0; B12 extends the FX band in `26–29` (`docs/product/programme.md` §3 rule 3; a crossing recorded in `docs/product/domain/context-map.md` §7). `fx.daily` (ADR 0005 D4) pulls Frankfurter after 17:00 CET; backfill from ECB history; a weekend or holiday carries the last ECB rate forward (`fx_rates_on(date, base, quote)` resolves to the latest `date ≤ d`). A missing rate blocks `base_amount_minor` and the job retries — it never defaults to 1:1 (I10). Rates are the only `numeric` money-adjacent column; security quantities and prices are `numeric(38,18)` and cross every Door as decimal strings, never JS numbers (DZ-80, ADR 0021 D3, D5).

### D4 — One snapshot rule on one date

`effective_date = coalesce(authorized_date, booked_date)` is a generated column on `transactions` and the single date used for the FX snapshot, Budgets, Recurring series detection, Sankey periods and month boundaries (D50). Every monetary row carries `base_amount_minor, base_currency, fx_rate, fx_rate_date` with `base_amount_minor = round_half_even(amount_minor × rate × 10^(exp_base − exp_src))`. A pending row is re-snapshotted on posting unless `base_amount_minor ∈ locked_fields` (I5). Spend reports convert at `effective_date`; Net worth and Holdings convert at the report date; a matched refund re-uses its purchase's rate and reports the difference as FX gain/loss (ADR 0013). `spaces.base_currency` is chosen at onboarding and changed only by the background job `ledger.recompute_base(space_id)` (B12), which rewrites every snapshot and rollup; the API refuses a direct column update.

### D5 — SQL is the schema's source; Drizzle is derived; a drift gate holds them together

`packages/supabase/supabase/schemas/NN_*.sql` (declarative: tables, grants, RLS, functions, triggers, buckets) + `packages/supabase/supabase/migrations/*.sql` (hand-written, additive-only per D22) + `packages/supabase/supabase/tests/*.sql` (pgTAP) are the truth. `packages/db/src/schema/*.ts` (one file per context) is **derived**: `bun run schema:drift` (`tooling/stack/schema-drift.ts`, B02/S4) runs `supabase db diff` on a scratch copy and `drizzle-kit pull` against the local stack into a temp dir, strips every `pgPolicy()`, maps `bigint` columns ending in `_minor` to `minorUnits()` and `numeric(20,10)` to `fxRate()`, re-attaches hand-kept `relations()` from `packages/db/src/relations/*.ts`, and reports every difference from the committed files. `tooling/stack/schema-drift.test.ts` repeats it in CI and fails on any table / column / type / nullability difference, including a `numeric`→`bigint` mismatch (P7's acceptance). Nobody edits `packages/db/src/schema/*.ts` by hand; nobody runs `drizzle-kit generate`. SQL functions shared across contexts (helpers, generated-column and search-vector functions) are authored in `08_functions.sql` (B02).

> **Amended 2026-10-10 by B02/S4 — how `schema:drift` compares, and what it leaves to other gates (DS-101, DS-102, DS-103, DS-112).** Replaced: “(one file per context)”; “runs `supabase db diff` on a scratch copy and `drizzle-kit pull` against the local stack into a temp dir, strips every `pgPolicy()`, maps `bigint` columns ending in `_minor` to `minorUnits()` and `numeric(20,10)` to `fxRate()`, re-attaches hand-kept `relations()` from `packages/db/src/relations/*.ts`, and reports every difference from the committed files”; and “buckets” in the list of what `schemas/` declares. A reader who trusted them would run `db diff` to compare `schemas/` with the migrations, which on Supabase CLI 2.117.0 it never reads (a column added to `schemas/` alone leaves it at `No schema changes found`); would expect a pulled file with its policies cut out, where no pulled text reaches the output; would look for a `relations/` directory, which no Session has written; and would look for bucket DDL in `schemas/`, where a bucket is a row of the hand-written storage migration (B02/S3). What holds: check 1 runs `supabase db schema declarative sync --no-apply` on a scratch copy and counts the statements that would turn what the replayed migrations build into what `schemas/` builds. It sees tables, columns, constraints, indexes, RLS, policies, triggers, functions, views, comments and grants. It does not see roles, the roles migration (loaded into both sides, so that both create their objects under the same default privileges), schema `storage`, schema `extensions` or rows; `roles.test.sql`, `storage.test.sql`, `tooling/supabase-layout.test.ts` and the reference-data tests hold those. Check 2 pulls with `drizzle-kit`, reads the pull back as a model and renders every file afresh — one file per `schemas/NN_<name>.sql`, every `private` table in `private.ts` — with tables, columns, types, nullability, primary keys and defaults and no policy, constraint, index or foreign key, then compares the model and each committed file byte for byte. A `bigint` not named `*_minor` derives as `safeInteger()`, `jsonb` as `jsonbValue()`, `bytea` as `bytea()`, and a `*_minor` column of any other type is refused (DS-103); an array column derives as its element type's array, which is less than SQL admits, and the derived file says so (DS-111). The command exits 1 when either check reports a difference or could not run. Source: `tooling/stack/schema-drift.ts`, `tooling/stack/derive-schema.ts` and their tests; B02's session log (S4); PR #243.

### D6 — Lane-reserved schema files and the migration runner

Each lane owns a numeric range of `NN_*.sql` files and a minute decade of migration timestamps (D39); the ranges are pinned in `docs/product/programme.md` §3 rules 3 and 8 and checked by `tooling/migration-versions.test.ts`. Hosted migrations run from one CI job (ADR 0005 D5); a migration PR merges before the code that depends on it (expand, then contract in a later block).

## Consequences

- Easier: pence-exact totals, Splits that sum, a JPY account beside a GBP one, a reproducible base-currency switch, one derived schema nobody argues with.
- Harder: every query and scorer works in integer minor units from its first line (B07's `transactions` queries, B19's inbox matching scorer), so no helper may return a float amount; every monetary insert must pass through the snapshot path; the drift gate needs a local Supabase in CI.
- Forbidden: `numeric` or `float` for an amount; `BigInt` in a response; a rate at fewer than ten decimals; a 1:1 fallback; a hand edit of `packages/db/src/schema/*.ts`; a `pgPolicy()` in Drizzle; `drizzle-kit generate`; a direct update of `spaces.base_currency`.
- Migrations: B02 — `currencies`, the `minorUnits` convention, `08_functions.sql`; B04/S3 — `25_fx_rates.sql`; B07 — ledger columns; B12 — `26–29` and the recompute job.
- Tests that prove it: P7 fixtures (`JPY→GBP`, `GBP→JPY`, `allocate([1000,3])`, safe-integer refusal, no-`BigInt` round-trip on all four doors); `tooling/stack/schema-drift.test.ts` red on an injected `numeric` column; pgTAP: `currencies` FK on every `currency` column, immutability trigger on `accounts.currency`, I10 (missing rate → job retry, no row with `base_amount_minor` and no `fx_rate`); I5 re-snapshot on posting; `migration-versions.test.ts`.
- Landed by: B02/S2 (`currencies`), B02/S4 (`minorUnits()` / `fxRate()`, the derived schema, `schema:drift` and its gate), B04/S3 (`fx_rates`, `fx.daily`), B07 (columns + queries), B12 (backfill, carry-forward, recompute).

## Alternatives considered

- **`numeric(19,4)` with a decimal library.** Rejected: JSON cannot carry it losslessly across four doors; integers are exact and cheap.
- **`BigInt` end-to-end.** Rejected: `JSON.stringify` throws; tRPC / MCP / CLI would each need a codec; ±2^53 minor units is 90 trillion GBP.
- **`numeric(10,2)` read as a JS float.** Rejected: the float cast is the bug (never-build list, ADR 0002).
- **Drizzle-first (`drizzle-kit generate`) with grants SQL appended per migration.** Rejected: RLS, roles, triggers and functions would live outside the generator; AGENTS.md §9 records `drizzle-kit pull` dropping a policy's `USING` — the derived direction with a gate is the safe one.
- **Latest-only rates.** Rejected: historical conversion is the product.
- **Transaction-date vs booked-date basis chosen per report.** Rejected: one date or the reports disagree with each other (D50).

## Open questions

Each row carries its default and decide-by. Wayfinder tickets are tracked on the Map (G-tickets also in `docs/product/decision-log.md` §2); a row without a ticket is decided by the landing brief's session and mirrored in that brief's Open questions (ADR 0010 D3).

| Ticket | Question | Default | Decide by |
|---|---|---|---|
| P7 | Does `drizzle-kit pull` preserve enough (comments, generated columns) for the derived files, or does `schema:drift` need a post-processor per shape? | post-processor with a snapshot test | B02/S4 |
| — | Precision for security prices (GBX, crypto) | Decided by DZ-80: `numeric(38,18)`; GBX is `securities.price_currency` + `price_exponent_shift`, applied once at ingest | B27 |
| — | Rounding when a split allocation hits a zero-exponent currency | largest remainder in whole units | B07 |
| D35 | Does the recompute job also rewrite `transfers.fx_spread_minor` and `rollups_monthly`? | yes, both, in the same run | B12 |

> **Note 2026-10-10, B02/S4 — P7's question is answered.** `drizzle-kit pull` does not preserve enough. Measured on 0.31.11 against B02's schema, the same on four pulls in a row: the two UPDATE policies that carry `USING` and `WITH CHECK` come back with neither, `'{}'::text[]` is rendered as `[""]`, the `users` → `auth.users` foreign key becomes a self-reference, and `bytea` is left untyped. The default stands in a stricter form: the post-processor reads the pull back as a model and renders every derived file from it, so no pulled text reaches a committed file, and `schema-drift.test.ts` and `derive-schema.test.ts` hold it with planted controls where the row says a snapshot test (DS-102). Source: `tooling/stack/derive-schema.ts`; PR #243.
