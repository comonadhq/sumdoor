# Pending register rows for `alex/s0-453-t45-local-totp-aal2`

Stack lane: `ops`

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-314 | **Local Auth accepts TOTP enrolment and verification.** This amends DS-131 for local TOTP only. B05/S6 enabled both settings in the local configurations (#484). The seed still gives `admin@sumdoor.localhost` no factor. A test creates its own Platform Admin and verifies a new factor to reach AAL2. The governance Door also requires the capability in `private.platform_admin` (ADR 0009 D6). | 2026-12-27 | session S0 — local TOTP (#453) | `docs/RUNBOOK.md` §local and `apps/api/src/__tests__/local-totp.test.ts` | S0 (#453) |
