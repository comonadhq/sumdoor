# Pending register rows — `alex/b10-s1-categories-markets-schema`

Stack lane: `ops`

## programme.md §5

| Block | Status |
|---|---|
| B10 | in progress (S1) — [#496](https://github.com/comonadhq/sumdoor/pull/496) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-146 | **`categories.country_codes` uses `text[]`, and B10/S1's first-use schema shapes pass `schema:drift`, `schema:derive` and `db:types` at 0 differences.** `country_codes` is `text[] not null default '{}'` with a 1-D, non-null, two-capital-letter CHECK (`^[A-Z]{2}$`, pipe-injection guarded by exact length `3 * array_length - 1`). All Open question 37 shapes — quoted `"group"`, composite primary keys on `account_kind_labels` and `tax_rules`, self-FK `categories.parent_id`, partial unique index `categories_global_slug_key`, and expression/partial/`nulls not distinct` unique indexes — pass `schema:derive`, `db:types` and both `schema:drift` checks cleanly with no `tooling/stack` change. | 2026-11-26 | session B10/S1 | `packages/supabase/supabase/schemas/30_categories.sql`; `packages/supabase/supabase/schemas/31_markets.sql`; `docs/product/blocks/B10.md` | B10/S1 |
