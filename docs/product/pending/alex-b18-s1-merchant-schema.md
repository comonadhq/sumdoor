# Pending register rows for `alex/b18-s1-merchant-schema`

Stack lane: `c`

## programme.md §5

| Block | Status |
|---|---|
| B18 | in progress (S1) — [#666](https://github.com/comonadhq/sumdoor/pull/666) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-361 | **Keep the array warning with the table export.** Merchant country codes and MCCs use arrays. The Spine generator lists all SQL sources in a two-line header. It puts the array rules from DS-54 on the first table export in each file with arrays. | 2026-12-28 | session B18/S1 | `tooling/stack/derive-schema.ts` | B18/S1 |
