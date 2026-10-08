# R15 — Trigger.dev cloud data region, payload retention, EU pinning, self-host cost on Fly

**What:** This note establishes where Trigger.dev Cloud stores run data and for how long, whether a project can be pinned to the EU, and what self-hosting on Fly `lhr` would cost.
**Why:** G10 has to choose between accepting Trigger Cloud and self-hosting before B17 sync tasks carry bank data. D50's default is to accept Cloud with IDs-only payloads and ≤30 days' retention, and to self-host on Fly `lhr` otherwise.
**How:** Sources were Trigger.dev's docs, legal pages, changelog and open-source code, plus Fly.io's pricing and platform docs. All were read on 2026-10-08.

## Answer

- **Where it is stored.** Run payloads, outputs, tags, metadata and logs all stay in the **US**. The DPA says data is stored "in AWS East-1", and choosing a region does not change where data is stored. The sub-processors that handle data (AWS, PlanetScale, ClickHouse, Axiom, Bandar/S2) are all listed as USA.
- **How long.**
  - **Logs** are kept for 1, 7 or 30 days on the Free, Hobby and Pro plans.
  - **Run records** (payload, output, tags, metadata) have **no published retention** and no API to delete a run. The only stated deletion is "within 90 days following the termination of the Agreement".
- **EU pinning.** This covers **compute only**. You can set a project default region and override it per trigger with `region: "eu-central-1"` (Frankfurt). There is no hard pin per task. A community PR that would add one (#4940) was closed unmerged the day it opened, by the repo's contributor-vouching bot rather than on review, so the feature is absent today but not rejected. No plan offers an EU data region.
- **Self-host on Fly `lhr`.** This is technically awkward. Trigger's worker needs a Docker socket or Kubernetes, and Fly provides neither in a production-ready form. Estimated cost is **≈ $65–315 a month** against $10–50 for Cloud, and **≈ 5–7 sessions** of work against the plan's ≈3. Trigger also ships a release roughly every week.

**What this decides:** close G10 as **accept Cloud**, with two changes:
1. Make **compute default to `eu-central-1`**.
2. Correct D50's condition. "≤30d retention" is true only for the Pro log window. Run records, which hold IDs only, last for the life of the account plus 90 days.

B17 goes ahead on Cloud. The plan's "Unresolved questions" contingency (self-host, ≈3 sessions) is dropped. If the owner still requires UK/EU-only storage, the cheaper fallback is G10 option (c), a Fly worker process group, not self-hosting Trigger.

## Findings

1. **The region setting moves compute, not data.** The `region` docs say: "The region is where your runs are executed, it does not change where the run payload, output, tags, logs, or are any other data is stored." If no region is passed, the project default applies; it is set on the dashboard's Regions page. ([triggering#region](https://trigger.dev/docs/triggering), 2026-10-08)
2. **Storage is in AWS us-east-1.** DPA Annex 2 §4.1: "Trigger.dev stores data in a multi-tenant environment in AWS East-1", replicated across "geographically dispersed data centres". The DPA was last updated 2025-12-23 and is published by **API Hero Ltd** (trading as Trigger.dev). The DPA names no country, but uses England's bank holidays, and Companies House lists API Hero Ltd (no. 14441978, Altrincham, UK). For transfers outside the UK/EEA, §13.1 commits only to "reasonable endeavours" to put SCCs in place with sub-processors; §2.1 defines the EU SCCs and the UK ICO Addendum. §11.2 provides deletion within 90 days of termination. ([DPA](https://trigger.dev/legal/dpa), 2026-10-08)
3. **This has been stated since the regions launch.** The Run Engine 2 post said: "this won't change where your run logs or run data is stored, that will still be in us-east-1." ([launchweek 0](https://trigger.dev/launchweek/0/run-engine-2-alpha), 2024-12-06, read 2026-10-08) Launch Week 2 calls EU-only storage a GDPR "common misconception" and says stricter customers should contact Trigger. ([launchweek 2](https://trigger.dev/launchweek/2/4x-concurrency-static-ips-aws), 2025-08-21, read 2026-10-08)
4. **Three compute regions exist:** `us-east-1`, `us-west-2` and `eu-central-1` (Frankfurt). ([us-west-2 changelog](https://trigger.dev/changelog/us-west-2), 2026-07-13; [multi-region workers](https://trigger.dev/changelog/multi-region-workers), 2025-08-21; both read 2026-10-08)
5. **Every sub-processor that holds data is in the US.** The list (updated 2026-09-28) includes AWS, PlanetScale ("Database hosting"), ClickHouse, Axiom, Bandar Systems ("Real-time data streaming and storage") and Timescale, all marked "USA". Only PostHog is marked EU. Attio (CRM), Granola (meeting notes) and Not Just Tickets (support) are marked UK; none of these handles run data. ([sub-processors](https://trigger.dev/legal/subprocessors), 2026-10-08)
6. **Retention is published only for logs.**
   - Pricing and limits give log retention of 1, 7 or 30 days for Free, Hobby and Pro; Enterprise gets "Custom log retention". ([pricing](https://trigger.dev/pricing), [limits](https://trigger.dev/docs/limits), 2026-10-08)
   - Payloads over 512KB, and outputs, are kept in S3-compatible object storage and served through presigned URLs. ([triggering](https://trigger.dev/docs/triggering), 2026-10-08)
   - The management API can list, retrieve, replay, cancel, reschedule and tag runs. It has **no delete endpoint**. ([management/runs](https://trigger.dev/docs/management/runs/list), 2026-10-08)
7. **Physical deletion of logs on Cloud cannot be verified from public sources.** The open-source writer sets the ClickHouse `expires_at` to `now + 365 days` with a comment "TODO: make sure configurable and by org". The table TTL is `expires_at + 7 DAY`. The dashboard tells users that logs older than the plan window "have been deleted". Run-lifecycle span rows written on completion or failure use `createdAt + 30 days`. ([clickhouseEventRepository.server.ts](https://github.com/triggerdotdev/trigger.dev/blob/main/apps/webapp/app/v3/eventRepository/clickhouseEventRepository.server.ts), [010_add_task_events_v2.sql](https://github.com/triggerdotdev/trigger.dev/blob/main/internal-packages/clickhouse/schema/010_add_task_events_v2.sql), main@`bd28d054`, re-checked at main@`8e97e445`, 2026-10-08) Realtime stream data defaults to 30 days' retention (`REALTIME_STREAMS_BASIN_DEFAULT_RETENTION`). ([env.server.ts](https://github.com/triggerdotdev/trigger.dev/blob/main/apps/webapp/app/env.server.ts), 2026-10-08)
8. **Logs capture more than explicit `logger` calls.**
   - Captured output includes `console.*` "from any functions/packages", plus automatic spans for "HTTP requests made by your code". ([logging](https://trigger.dev/docs/logging), 2026-10-08)
   - The bulk replay `targetRegion` option can move replays to another region. ([bulk-actions](https://trigger.dev/docs/runs/bulk-actions), 2026-10-08)
9. **No per-task region pin.** PR #4940 ("let tasks declare the region(s) they may run in") was **closed without merging** on 2026-09-15, the day it opened. A github-actions bot closed it because the outside author was not on the project's vouched-contributor list. Maintainers did not reject the feature, so it could still ship later. ([PR #4940](https://github.com/triggerdotdev/trigger.dev/pull/4940), 2026-10-08)
10. **The self-host stack and its requirements:**
    - Webapp: Postgres 14, Redis 7, Electric, ClickHouse, registry, MinIO and s2-lite.
    - Worker: supervisor plus Docker-socket-proxy (`/var/run/docker.sock`). The supervisor's only providers are Docker, Kubernetes and Trigger's internal "compute" gateway. ([docker-compose](https://github.com/triggerdotdev/trigger.dev/tree/main/hosting/docker), [workloadManager](https://github.com/triggerdotdev/trigger.dev/tree/main/apps/supervisor/src/workloadManager), 2026-10-08)
    - Minimum sizes are webapp 3+ vCPU / 6+ GB and worker 4+ vCPU / 8+ GB. "When self-hosting, builds run locally." ([self-hosting/docker](https://trigger.dev/docs/self-hosting/docker), 2026-10-08)
    - Self-hosted has no checkpoints, warm starts or auto-scaling; log retention is "Never deleted". ([overview](https://trigger.dev/docs/self-hosting/overview), 2026-10-08)
    - It is single-tenant, and role-based access control is not in the open-source distribution. ([self-hosting/security](https://trigger.dev/docs/self-hosting/security), 2026-10-08)
    - Upgrade cadence: v4.5.0 → v4.7.3 shipped as 26 releases between 2026-07-02 and 2026-10-06. ([releases](https://github.com/triggerdotdev/trigger.dev/releases), 2026-10-08)
11. **Fly does not provide what the worker needs.**
    - Fly "doesn't run Docker containers… No Docker daemon". ([working-with-docker](https://docs.fly.io/blueprints/working-with-docker), 2026-10-08)
    - Fly Kubernetes is "in closed beta and not recommended for critical production usage". ([FKS](https://docs.fly.io/kubernetes), 2026-10-08)
    - The only route is a self-run `dockerd` VM. Fly's own `fly-apps/docker-daemon` repo does this, but it is meant for builds and was last updated in January 2024. ([repo](https://github.com/fly-apps/docker-daemon), 2026-10-08)
    - Shared vCPUs have a 6.25% baseline with a 500s burst cap, which throttles ClickHouse merges and Node runners. ([cpu-performance](https://docs.fly.io/machines/cpu-performance), 2026-10-08)
    - Managed Postgres is available in `lhr` from $38/mo (Basic). ([regions](https://docs.fly.io/reference/regions), [postgres](https://docs.fly.io/postgres), 2026-10-08)
12. **Fly `lhr` prices.** The pricing calculator uses an `lhr` markup of **1.134615385** over `iad`. The formula reproduces the published `iad` prices exactly. Volumes cost $0.15/GB/mo and snapshots $0.08/GB/mo (first 10 GB free). ([pricing](https://docs.fly.io/about/pricing), 2026-10-08) Derived 30-day `lhr` prices:
    - shared-cpu-1x 512MB: $4.19
    - shared-cpu-4x 8GB: $57.64
    - performance-2x 4GB: $74.89
    - performance-4x 8GB: $149.78

**Self-host cost on Fly `lhr` (derived; estimate):**

| Shape | Machines | $/mo |
|---|---|---|
| Lean, single VM (below Trigger's minimums; throttling risk) | 1× shared-cpu-4x 8GB running dockerd and the combined compose stack, plus a 50 GB volume | ≈ $65–70 |
| Split, shared CPU | 2× shared-cpu-4x 8GB (webapp, worker), plus 2×50 GB volumes; optional MPG Basic +$38 | ≈ $130–170 |
| Documented minimum, performance CPU | 2× performance-4x 8GB, plus volumes | ≈ $315 |
| Trigger Cloud, for comparison | Hobby $10 or Pro $50 (usage credits included; compute $0.0000338/s small-1x) | $10–50 |

**Sessions (estimate; the unit is 2–4 hours, per D46):** **5–7**, made up of:
- dockerd VM and compose bring-up;
- hostnames, TLS and magic-link login over Resend SMTP;
- registry, object store and S2 configuration;
- a CI build-and-push deploy path with the CLI version locked to the image tag;
- a Postgres backup and restore drill;
- runbook, monitoring and env-inventory work.

On top of that, about **0.5–1 session a month** for upgrades.

## Implications for Nech

- **G10:** resolve as *accept Cloud, compute `eu-central-1`*. Record in decision-log DZ that data rests in the US. The DPA's transfer clause (§13.1) is a reasonable-endeavours SCC and UK Addendum commitment. Trigger says all its sub-processor DPAs include the EU SCCs (Launch Week 2).
- **D50:** reword the condition to "IDs-only payloads, outputs, tags and metadata; log window 7d (Hobby) or 30d (Pro); run rows retained for account lifetime + 90d."
- **ADR 0005 (jobs):** add a "Residency" section covering findings 1, 2, 6 and 7. Remove the "self-host on Fly if non-EU" fallback from the plan's Trigger correction and its "Unresolved questions" line. Name option (c), a Fly worker group, as the only full-residency path.
- **B04:**
  - T7 (human step) sets the project's default region to `eu-central-1`.
  - The typed `triggerTask` in `packages/jobs` always passes `region: "eu-central-1"` explicitly, with a unit test and a `tooling/gates.ts` check that bans raw `tasks.trigger`.
  - Remove the ≈3-session self-host buffer.
- **B03 gate:** zod payload and output schemas in `packages/jobs` may use only ID, enum, date and number fields; lint against `string` fields without a brand.
- **B17:**
  - Outputs return counts and status only.
  - Tags carry only opaque IDs.
  - No `metadata` containing PII.
  - A `logger` wrapper redacts its arguments; `console.*` is banned in `apps/jobs`.
  - Provider errors are mapped to codes before `throw`.
  - Provider HTTP calls go only through the Fly API, so automatic HTTP spans show Nech URLs with opaque IDs.
  - Detail lives in `sync_runs` in Supabase.
- **G9/B31:** the privacy notice lists Trigger.dev (API Hero Ltd, UK) with US storage and its sub-processor list. Choose the Hobby plan, whose 7-day log window is shorter, unless Pro limits are needed.

## Unresolved

- **Trigger support (needs account access):**
  - What is the Cloud retention for run rows and object-store payloads and outputs?
  - Can specific runs be purged on request?
  - Are logs physically deleted at the plan window (finding 7)?
  - Is there any EU data plane for Enterprise, and at what price?
  - Is the Regions default per project, and which plans can use it?
  - Is a task-level region allow-list (the #4940 idea) on the roadmap?
  - Is regional run storage planned? The open-source run store is being sharded, and the shard descriptors carry a `region` field (PRs #4750 and #4764, merged August 2026). No docs or announcement offer regional data storage.
- **Owner/legal:** is US storage of pseudonymous IDs and operational telemetry acceptable under UK GDPR? Is a transfer risk assessment needed?
- **Only if self-hosting is chosen:**
  - Does Fly Managed Postgres support logical replication (for Electric and ClickHouse replication)? This is undocumented.
  - Is dockerd-in-Machine stable for running nested containers in production?

## Sources

- https://trigger.dev/docs/triggering
- https://trigger.dev/docs/limits
- https://trigger.dev/docs/logging
- https://trigger.dev/docs/runs/bulk-actions
- https://trigger.dev/docs/management/runs/list
- https://trigger.dev/docs/self-hosting/overview
- https://trigger.dev/docs/self-hosting/docker
- https://trigger.dev/docs/self-hosting/security
- https://trigger.dev/pricing
- https://trigger.dev/legal/dpa
- https://trigger.dev/legal/subprocessors
- https://trigger.dev/changelog/multi-region-workers
- https://trigger.dev/changelog/us-west-2
- https://trigger.dev/launchweek/0/run-engine-2-alpha
- https://trigger.dev/launchweek/2/4x-concurrency-static-ips-aws
- https://github.com/triggerdotdev/trigger.dev/pull/4940
- https://github.com/triggerdotdev/trigger.dev/blob/main/apps/webapp/app/v3/eventRepository/clickhouseEventRepository.server.ts
- https://github.com/triggerdotdev/trigger.dev/blob/main/internal-packages/clickhouse/schema/010_add_task_events_v2.sql
- https://github.com/triggerdotdev/trigger.dev/blob/main/apps/webapp/app/env.server.ts
- https://github.com/triggerdotdev/trigger.dev/tree/main/hosting/docker
- https://github.com/triggerdotdev/trigger.dev/tree/main/apps/supervisor/src/workloadManager
- https://github.com/triggerdotdev/trigger.dev/releases
- https://docs.fly.io/about/pricing
- https://docs.fly.io/machines/cpu-performance
- https://docs.fly.io/blueprints/working-with-docker
- https://docs.fly.io/kubernetes
- https://docs.fly.io/postgres
- https://docs.fly.io/reference/regions
- https://github.com/fly-apps/docker-daemon
- https://trigger.dev/docs/llms.txt
- https://docs.fly.io/mpg
- https://find-and-update.company-information.service.gov.uk/company/14441978
- https://github.com/triggerdotdev/trigger.dev/pull/4750
- https://github.com/triggerdotdev/trigger.dev/pull/4764

## Verification

**Date:** 2026-10-08. An adversarial re-check opened each cited primary source again, and recomputed the Fly prices from the constants in the pricing page's own calculator.

**Result:** 10 verified, 2 corrected, 0 refuted. There was also one internal inconsistency in the Answer.

| # | Claim | Verdict | Evidence re-read |
|---|---|---|---|
| 1 | The `region` option moves compute, not storage | Verified | The triggering docs quote is word for word ("...or are any other data is stored"). The default comes from the project and is set on the Regions page. |
| 2 | DPA: AWS East-1, API Hero Ltd (UK), SCCs and UK Addendum, deletion within 90 days | **Corrected** | The storage sentence is in **Annex 2** §4.1, not the body. The DPA names no country, so UK comes from Companies House (no. 14441978). The transfer clause §13.1 is only a "reasonable endeavours" commitment. §11.2 (90 days) and the 2025-12-23 date check out. |
| 3 | Sub-processors that hold data are in the USA (list dated 2026-09-28) | Verified | AWS, PlanetScale, ClickHouse, Axiom, Bandar Systems and Timescale are all USA. Added: Attio, Granola and Not Just Tickets are marked UK, and none handles run data. |
| 4 | Regions are us-east-1, us-west-2 and eu-central-1, with a project default | Verified | Changelog dated 2026-07-13. The per-trigger override is documented in the triggering docs, not the changelog. |
| 5 | Log retention is 1, 7 or 30 days; Enterprise custom; nothing for run data | Verified | Pricing page. No run, payload or residency retention appears on any plan. |
| 6 | No API to delete a run | Verified | The docs index (llms.txt) lists list, retrieve, replay, cancel, reschedule, update-metadata, add-tags and retrieve events, trace and result for runs. Its only delete endpoints are for schedules and env vars. |
| 7 | ClickHouse `expires_at` is now + 365 days (TODO), with a TTL of +7 days | Verified (nuance added) | Confirmed at main@`8e97e445`. Run-completion span rows use `createdAt + 30d`. |
| 8 | PR #4940 closed without merging, so there is no per-task pin | **Corrected** | It was closed unmerged by a contributor-vouching bot on the day it opened, not rejected on review. No pin exists today. |
| 9 | Self-host minimums, Docker socket proxy or Kubernetes, local builds | Verified | Docker self-hosting page. The supervisor's workloadManager has docker, kubernetes and compute providers. |
| 10 | Fly runs no Docker daemon, and FKS is in closed beta | Verified | Both quotes are exact. `fly-apps/docker-daemon` was last pushed on 2024-01-12. |
| 11 | lhr markup 1.134615385; $57.64, $74.89 and $149.78; volumes $0.15; MPG Basic $38 | Verified | Markup and per-second constants come from the page source. Recomputed: iad $3.69, $50.80, $66.00 and $132.01; lhr $4.19, $57.64, $74.89 and $149.78. MPG is available in lhr. |
| 12 | Cost ≈$65–315 a month; 26 releases between 2026-07-02 and 2026-10-06 | Verified (estimate) | The table's arithmetic reproduces. There are 26 `v4.x` tags, v4.5.0 to v4.7.3, plus separate `helm-*` tags. The effort in sessions is still an estimate. |

**What changed:**
- **Answer:** the self-host cost lower bound is now $65, to match the table (it was $70). The #4940 wording now says the PR was closed by a bot, not by a maintainer decision.
- **Finding 2:** now cites Annex 2 §4.1, gives the UK basis from Companies House, and states that the §13.1 transfer clause is a "reasonable endeavours" commitment.
- **Finding 5:** adds the UK sub-processors.
- **Finding 7:** adds the 30-day run-completion span TTL and the re-checked commit.
- **Finding 9:** adds the closure details.
- **Implications (G10):** the DZ wording now matches the strength of §13.1.
- **Unresolved:** adds two questions, on the roadmap for a task-level region allow-list and on run-store sharding with a `region` field.
- **Decision:** no change. G10 is still accept Cloud, compute in eu-central-1, IDs-only.
