# B04/S3 + T30 — Trigger jobs model, fx_rates, inline fx.daily, and explicit-transaction binding

Contract for `@sumdoor/jobs`, `@sumdoor/jobs-worker`, `apps/api/src/services/jobs`, `apps/api/src/services/fx/jobs/daily.ts`, and `25_fx_rates.sql` (issues #192 and #301, ADR 0005 D1–D4, DS-161, DZ-100).

## Criteria

- [criterion:B04-JOBS-PAYLOADS] Every task payload in `packages/jobs/src/payloads.ts` is built solely from closed primitives (UUIDs, opaque tokens, ISO dates, currency codes, enums, bounded small integers), and free strings, unbounded numbers, and row arrays are refused.
- [criterion:B04-JOBS-DISPATCH] Routed tasks dispatch after the outermost commit window only, route to Trigger when `TRIGGER_SECRET_KEY` is set, refuse with HTTP 503 in production when `TRIGGER_SECRET_KEY` is absent without falling back inline, run inline outside production with per-dispatcher idempotency, and collect per-entity child-wait failures naming every failed id.
- [criterion:T30-EXPLICIT-TX] `transactionMode: 'explicit'` starts with no ambient database transaction, executes `withTransaction` under the runtime role (`sumdoor_service` inline or `sumdoor_jobs` on Trigger), commits or rolls back and releases the connection before settling, rejects `ctx.callApi` and child waits inside callbacks before any API action starts, and completes 8 concurrent inline bodies at pool capacity `max: 8`.
- [criterion:B04-JOBS-CRON] Scheduled tasks wrap `gatedCron`, running only when `SUMDOOR_CRONS_ENABLED` is literally `"true"` per run and returning `{ event: "<id>.skipped" }` otherwise.
- [criterion:B04-JOBS-LIMIT] Every DB-touching task attaches the shared named concurrency limit `db` with `total <= 10`, paired with per-run Trigger pools capped at `max: 1`.
