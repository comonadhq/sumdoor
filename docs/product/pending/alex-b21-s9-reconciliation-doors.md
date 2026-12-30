# Pending register rows · `alex/b21-s9-reconciliation-doors`

Stack lane: `b`

## programme.md §5

| Block | Status |
|---|---|
| B21 | in progress (S9) · [#790](https://github.com/comonadhq/sumdoor/pull/790) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-272 | **Count before pagination and retain the statement result.** All four Doors read the same six counts and oldest time. Only four kinds contribute to `affectsFigures` (DZ-74). A new statement check uses the Account currency and I7. An identical request returns the stored result. A fresh `requestId` starts a new check. Agreement marks only covered canonical Transactions. The difference is the statement balance less the Ledger balance. Missing coverage gives a reason and no difference. The Space retains and exports each comparison. Inbox can delete the document and leave the result. | 2026-12-30 | session B21/S9 | `apps/api/src/__tests__/duplicates-doors.test.ts`, ADR 0014 §D3, [#790](https://github.com/comonadhq/sumdoor/pull/790) | B21/S9 |
