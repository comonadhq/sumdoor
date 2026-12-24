# Pending register rows — `alex/s0-520-transactions-search-gin-rls`

Stack lane: `ops`

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-300 | **Transaction search matches ids in one `SECURITY DEFINER` function, and the caller reads the rows under its own role.** Under RLS, PostgreSQL 17 keeps an operator that is not leakproof out of an index condition, so a search as `authenticated` read all 50,000 rows of a Space in more than 2 seconds. `private.search_transaction_ids(space, match_mode, query)` uses the two GIN indexes. It gives no id for a Space that the User does not own, and `sumdoor_service` can name any Space. The outer query applies RLS, the hiding rule, the filters, the order and the page position. The function holds the 0.6 threshold and restores the threshold of the session. `util.generate_transactions_fts` now has cost 10000, because one call takes about 0.13 ms. At the default cost, a word that most rows contain takes more than 6 seconds. Two limits stay. The GIN indexes hold the words of all Spaces, so the response time can change with the number of matches in other Spaces. A word that every row of the table contains makes PostgreSQL read the Space through a B-tree index. An index that starts with `space_id` removes both limits and needs a new decision. This row replaces the last sentence of DS-202. | 2026-12-24 | session S0 (#520) | `packages/supabase/supabase/schemas/92_transactions_search.sql`; `packages/db/src/queries/transactions.ts`; ADR 0009 D4 | S0 (#520), before B09/S2 |
