# Pending register rows for `alex/b14-s1-transfer-pairs`

Stack lane: `a`

## programme.md §5

| Block | Status |
|---|---|
| B14 | in progress (S1) — [#687](https://github.com/comonadhq/sumdoor/pull/687) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-234 | **Transfer signals and fee claims.** A pair and a suggestion use the same set of signal codes. Each code can only hold `true`. A new fee claim advances the Transaction row version without changing its values. At repeatable read a row lock alone let two pairs count the same fee. The second writer now has to retry. | 2026-12-28 | session B14/S1 | `packages/supabase/supabase/schemas/15_transfers.sql` | B14/S1 |
