# Pending register rows for `alex/b19-s7-doors-retention`

Stack lane: `c`

## programme.md §5

| Block | Status |
|---|---|
| B19 | in progress (S7) · [#719](https://github.com/comonadhq/sumdoor/pull/719) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-377 | **Preserve linked evidence and allow a retry after file removal fails.** Refuse deletion until the User removes the link. Delete the original last and keep the row until Storage succeeds. REST streams the file. Other Doors return a signed URL for five minutes. At midnight UTC the daily job locks up to 100 rows at a time to keep transactions short. Only pending items at least 90 days old change to `no_match`. B31 can repeat `eraseSpaceDocuments` until the Space has no files in the Vault. | 2026-12-29 | session B19/S7 | `docs/product/blocks/B19.md`, `apps/api/src/services/inbox/documents.ts`, `apps/api/src/services/inbox/delete.ts`, `apps/api/src/services/inbox/jobs/no-match-sweep.ts` | B19/S7 |
