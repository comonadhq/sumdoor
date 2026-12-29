# Pending register rows for `alex/b18-s9-merchant-merge`

Stack lane: `c`

## programme.md §5

| Block | Status |
|---|---|
| B18 | merged · [#724](https://github.com/comonadhq/sumdoor/pull/724) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-379 | **Preserve locked Merchant assignments during a merge.** The audit for each affected Space lists only its own locked Transaction IDs at the time of the decision. A retry skips those locks without a second report. Inbox retains the original receipt evidence. Rules use the winner from the same audit and remove repeated IDs. Only the owner can write a Rule, so the next edit saves those IDs. | 2026-12-29 | session B18/S9 | `docs/product/blocks/B18.md`, `apps/api/src/services/platform/merchants.ts`, `apps/api/src/services/enrichment/jobs/apply-merge.ts`, `apps/api/src/services/inbox/match.ts`, `apps/api/src/services/enrichment/rules.ts`, `apps/api/src/services/enrichment/__tests__/merge-repoint.test.ts` | B18/S9 |
