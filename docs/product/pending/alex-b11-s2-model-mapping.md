# Pending register rows for `alex/b11-s2-model-mapping`

Stack lane: `b`

## programme.md §5

| Block | Status |
|---|---|
| B11 | in progress (S2) — [#672](https://github.com/comonadhq/sumdoor/pull/672) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-257 | **CSV mapping requests.** The API sends the header and at most two sample rows. The request uses `[email]` for email addresses in both. Only the sample rows replace digits with `0`. The request keeps up to 80 characters per cell after these changes. The API stops the Gateway call after 8 seconds so it can return 503 before Bun closes an idle connection at 10 seconds. Under DS-290, `bun test` runs the five synthetic examples through `fakeProvider`. With a key, the API always uses the Gateway. Without a key, it replays goldens outside production mode. In production mode (`NODE_ENV=production`), the API checks `FLY_APP_NAME`. It replays goldens only for `sumdoor-api-staging` or a name that matches `/^sumdoor-api-pr-[a-z0-9-]+$/i`. For `sumdoor-api`, a missing name or any other name, the API logs the missing key at boot. Only requests that need the model get 503. | 2026-12-28 | session B11/S2 | `packages/import/src/mapping-request.ts`, `packages/import/goldens` and `apps/api/src/api/extraction.ts` | B11/S2 |
