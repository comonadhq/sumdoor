# Pending register rows for `alex/b09-s9-export-sheet-cli-journey`

Stack lane: `c`

## programme.md §5

| Block | Status |
|---|---|
| B09 | merged |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-50 | **The export sheet uses `?sheet=export&id=<id>` on every route.** The `list_action` row sends the current filters and search text. The `bulk_action` row sends the selected ids. Above 200 rows the bar disables the action and makes no call. The sheet reads `job.status` every 3 seconds until completion, failure or error. It renews a download link after 23 hours if the file remains available. A missing id and a foreign id show the same expiry message. For M1, `sumdoor tx list --json --from 2026-01-01` with `pat-read` returned the same ids and integer amounts as the dashboard. | 2026-12-28 | session B09/S9 | `apps/dashboard/src/components/export`, `packages/cli/src/tx-live.test.ts` | B09/S9 |
