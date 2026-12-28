# Pending register rows — `alex/s0-provider-webhooks`

Stack lane: `ops`

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-402 | **Connections delivers the shared callback store before B19/S2 (#440).** The spine brings only `22_provider_webhooks.sql` and its contracts forward from B13/S4 (#349) into W2 in band `20–24`. DS-182 still governs the table and grants. Only `storeProviderCallback` inserts. S3 reads the committed Resend callback through `resendCallbackByEmailId`. B13/S4 reuses the table and writer. Plaid verification, Salt Edge, sync and B17 processing stay in W5. | 2026-12-28 | spine S0 | `docs/product/blocks/B19.md`, `docs/product/blocks/B13.md`, `docs/PRIVACY.md` §3 | S0 for B19/S2 and B13/S4 |
