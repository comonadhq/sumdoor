# 0028 — A cron also runs when `NECH_CRONS_ALLOWLIST` lists its id, and staging lists only the nightly fake Salt Edge refresh

- **Status:** Proposed · lands B16
- **Date:** 2026-11-12
- **Deciders:** Alex (owner)
- **Implements:** D8 (Trigger.dev v4), DZ-93 (the one staging cron through `NECH_CRONS_ALLOWLIST`), DS-192 (its application to B16/S6)
- **Amends:** 0005 — ADR 0005 D4. `gatedCron` also runs a cron whose id `NECH_CRONS_ALLOWLIST` lists. `staging` lists only B16/S6's nightly fake Salt Edge refresh. Every other sentence of ADR 0005 D4 stands
- **Builds on:** 0005 (D4 the cron gate, D6 the secrets inventory), 0010 (D6 changing a decision)
- **Context:** Platform · Connections

## Context

**What:** how one cron runs on Trigger `staging` while every other cron there does nothing. **Why:** the owner chose one staging cron, B16/S6's nightly fake Salt Edge refresh (DZ-93). ADR 0005 D4 runs a cron only when `NECH_CRONS_ENABLED` is exactly `true`, and `staging` carries `false`. One Trigger environment has one value of that variable, so the variable cannot select one cron. ADR 0005 has a `Landed:` line, so ADR 0010 D6 records the change in a new record. **How:** `gatedCron` also reads a second Trigger variable, `NECH_CRONS_ALLOWLIST`, that lists cron ids, and staging lists only the nightly fake refresh.

Verified today:

| Fact | Where | Consequence |
|---|---|---|
| ADR 0005 D4 runs a cron only when `NECH_CRONS_ENABLED` is exactly `true`, and `staging` and previews carry `false` | `docs/adr/0005-trigger-jobs-over-api-services-one-migration-runner-per-runtime-secrets.md:71` | under ADR 0005 D4 alone, no cron runs on staging |
| ADR 0005 carries `Landed: in part · B04` | `docs/adr/0005-trigger-jobs-over-api-services-one-migration-runner-per-runtime-secrets.md:11` | ADR 0010 D6 allows no in-place rewrite, so the change is this record |
| Trigger `staging` carries `NECH_CRONS_ENABLED=false`, and the variable has one value in each environment | `docs/DEPLOYMENT.md:74`, `docs/DEPLOYMENT.md:231` | a second variable selects the one staging cron |
| No cron gate checks an environment name, and `TRIGGER_ENVIRONMENT` exists nowhere | `docs/adr/0005-trigger-jobs-over-api-services-one-migration-runner-per-runtime-secrets.md:115`, `docs/DEPLOYMENT.md:204`, `docs/DEPLOYMENT.md:303` | the selection is a list of cron ids, never an environment name |
| DZ-93: the owner chose one staging cron, B16/S6's nightly fake refresh, and every other staging cron stays off | `docs/product/decision-log.md:105` | the staging list holds that one id |
| B04 Contracts › Jobs model says that `gatedCron` runs only when `NECH_CRONS_ENABLED === 'true'` | `docs/product/blocks/B04.md:25` | B04's row says less after this record, and a later board PR corrects it |
| Trigger.dev syncs a declarative `schedules.task` to every environment that the project is deployed to | `docs/adr/0005-trigger-jobs-over-api-services-one-migration-runner-per-runtime-secrets.md:24` | the nightly fake refresh also runs in `prod` |
| Staging holds the Salt Edge Pending client, and production holds the Test client | `docs/DEPLOYMENT.md:74-75` | production holds no Pending-client Connection |
| DF-90: one Pending client serves B16/S6's nightly run, which refreshes one standing fake Connection | `docs/product/decision-log.md:243` | the standing fake Connection exists only under the Pending client |
| B16 seeds fake routes on lane stacks and CI only, and production enables none | `docs/product/blocks/B16.md:24` | no connect flow makes a fake Connection in production |

## Decisions

### D1 — `gatedCron` runs a cron when `NECH_CRONS_ENABLED` is exactly `true` or when `NECH_CRONS_ALLOWLIST` lists the cron's id

Implements D8, DZ-93 and DS-192, and amends ADR 0005 D4. `gatedCron` reads both variables per run, never at import. `NECH_CRONS_ALLOWLIST` is a comma-separated list of cron ids. A listed id selects a cron only when its text is the same as the cron's id.

A space, a change of case or a part of an id selects nothing. An unset or empty value selects no cron. When neither variable selects the cron, `gatedCron` returns `{ event: '<id>.skipped' }`, says so in the run log and touches nothing, as ADR 0005 D4 says.

Production carries `NECH_CRONS_ENABLED=true` and no list. Staging carries `NECH_CRONS_ENABLED=false` and a list that holds only the id of B16/S6's nightly fake Salt Edge refresh. Previews and lane stacks carry `false` and no list. The list holds cron ids only and no secret, so it is a plain Trigger variable with a row in `docs/DEPLOYMENT.md` §5.3. B16/S6 writes that row and the matching §2 staging row as its own docs-of-record rows (DS-192). Every other rule of ADR 0005 D4 stands.

Trigger syncs every declarative schedule to every environment, so the nightly fake refresh also runs in `prod`, where `NECH_CRONS_ENABLED=true` selects it. The standing fake Connection exists only under the Pending client that staging holds (DF-90). Production holds the Test client, and its seed enables no fake route. So in production the run finds no standing fake Connection. It then calls no Provider, writes nothing, says so in the run log and ends green. Neither an environment name nor a second variable makes this choice.

## Consequences

- Easier: the nightly fake refresh runs on staging with no manual start, and every other staging cron stays off.
- Harder: `gatedCron` reads two variables, and a second staging cron needs a new board row and a change of the staging list.
- Forbidden: a cron gate that checks an environment name, a cron gate outside `gatedCron`, and another id on the staging list with no board row.
- Migrations: none.
- Tests that prove it: `apps/jobs/src/gated-cron.test.ts` (B16/S6). With `NECH_CRONS_ENABLED=false`, a cron whose id the list holds runs, and an unlisted cron returns its `skipped` event. A change of case, a space or a part of a listed id selects nothing, and `gatedCron` reads the list per run. `tooling/env-inventory.test.ts` finds the variable in the §5.3 table. B16/S6 adds the case of a run that finds no standing fake Connection to the test of its nightly task.

## Alternatives considered

- **A second variable that only the nightly task reads.** Rejected: that is a second cron gate outside `gatedCron`, and ADR 0005 D4 and B04 make `gatedCron` the only cron gate.
- **`NECH_CRONS_ENABLED=true` on staging.** Rejected: then every staging cron runs, and DZ-93 keeps all others off.
- **A check on the Trigger environment name.** Rejected: ADR 0005 D6 and `docs/DEPLOYMENT.md` §5.1 refuse it.
- **A DS row alone.** Rejected: ADR 0010 D6 records a change to the decision of a record with a `Landed:` line only in a new record. That new record carries a DZ row (DZ-93).
