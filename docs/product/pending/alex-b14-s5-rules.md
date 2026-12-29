# Pending register rows for `alex/b14-s5-rules`

Stack lane: `a`

## programme.md §5

| Block | Status |
|---|---|
| B14 | in progress (S5) — [#703](https://github.com/comonadhq/sumdoor/pull/703) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-238 | **Rules require a preview and explicit apply.** The revision binds the Space, ordered Rules, draft, target IDs and values under lock. The first match wins even if locks prevent every action. A mutation ID identifies one request in a Space. Ledger writes the changes and checks the inverse. A run stores action codes for replay. A Category deletion deactivates matching Rules in that Space. A restore leaves them inactive. | 2026-12-29 | session B14/S5 | `apps/api/src/services/enrichment/rules.ts` | B14/S5 |
