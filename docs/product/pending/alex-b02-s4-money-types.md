# Pending register rows — `alex/b02-s4-money-types`

Stack lane: `ops`

## programme.md §5

| Block | Status |
|---|---|
| B02 | in progress (S4) — [#243](https://github.com/nech-ai/nech/pull/243) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-101 | **`schema:drift` check 1 uses `supabase db schema declarative sync`, not `db diff`.** On a scratch copy it runs `declarative sync --no-apply --no-cache --strict-coverage` over the declared schemas plus every schema a migration writes into (minus `storage`), after a prelude of the roles migration, and counts generated statements. CLI 2.117's `db diff` never reads `schemas/`. | 2026-10-09 | session B02/S4 | `tooling/stack/schema-drift.ts` | B02/S4 |
| DS-102 | **`drizzle-kit pull` is a types source only, and the derived files are rendered, never edited.** On 0.31.11 it moves a policy's `USING` between pulls, renders `'{}'::text[]` as `[""]` and mis-reads the `users` → `auth.users` FK, so `tooling/stack/derive-schema.ts` renders `packages/db/src/schema/*.ts` from the pull with no policies, constraints, indexes or FKs, and check 2 compares each committed file byte for byte with a fresh render (answers P7's open question for ADR 0003). | 2026-10-09 | session B02/S4 | `tooling/stack/derive-schema.ts`; ADR 0003 §D5 | B02/S4 |
| DS-103 | **The type map.** `*_minor bigint` → `minorUnits()`; any other `bigint` → `safeInteger()` (the same exact-number guards under a name that is not money); a `*_minor` column of any other type is refused; `numeric(20,10)` → `fxRate()`; `jsonb` → `jsonbValue()` (a stored string stays a string); `bytea` → `bytea()`; vocabulary columns typed by their tuples. | 2026-10-09 | session B02/S4 | `packages/db/src/types/*`; ADR 0003 §D2 | B02/S4 |
| DS-104 | **Vocabularies are registered per column and checked against SQL both ways.** `vocabulary(values, ...columns)` ties each tuple to the `schema.table.column` it mirrors, so lanes never append to a shared line; `vocabularies.test.ts` proves every value-listing CHECK has its tuple and every tuple equals its CHECK. | 2026-10-09 | session B02/S4 | `packages/db/src/vocabularies.ts` | B02/S4 |
| DS-105 | **Money type edges are exact.** `minorUnits()` uses `Number.isSafeInteger` on read and write (2^53 would otherwise reach Postgres as a different number); driver text must match `^-?\d+$`; `fxRate()` accepts a plain decimal string of at most 10 fractional digits and returns the column's text. | 2026-10-09 | session B02/S4 | `packages/db/src/types/minor-units.ts`, `fx-rate.ts` | B02/S4 |
| DS-106 | **Pins.** drizzle-orm 0.45.3, drizzle-kit 0.31.11 (the 2026-09-21 pair, at least two weeks old) and postgres 3.4.9 in the root catalog; the 1.0 line is still pre-release. | 2026-10-09 | session B02/S4 | root `package.json` catalog | B02/S4 |
| DS-107 | **Drizzle's relational `with:` JSON-parses a nested numeric.** RQB v1 builds a nested relation with `json_build_array` and `JSON.parse`, so a `numeric(20,10)` arrives as a JS number and `fxRate()` refuses it; nested money reads select the column as `::text` or read it outside `with:` (B07). AGENTS.md §9 carries the trap. | 2026-10-09 | session B02/S4 | `round-trip.test.ts`; AGENTS.md §9 | B02/S4 |
| DS-108 | **Derive and drift refuse a stale stack.** Both compare the stack's applied migrations with `migrations/` by version, file name and statements before they pull, so an edited migration never yields a false green; `bun run test` needs the local database and fails loudly without it, so CI starts Postgres before the tests and, because `supabase/setup-cli` sets up its own bun over the runner's, sets up the pinned bun again before them. | 2026-10-09 | session B02/S4 | `tooling/stack/schema-drift.ts`; `.github/workflows/check.yml` | B02/S4 |
