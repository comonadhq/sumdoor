# Bank provider deferral and Notification core split

The spine owns the programme wave placement, `B16b` split and forecast graph rules (DZ-99).
Source: DZ-99, `docs/product/programme.md` §1–§6, `docs/product/decision-log.md`, `docs/product/domain/context-map.md`, `docs/product/blocks/*.md`, `tooling/forecast/graph.ts`.

[criterion:P-defer] `B16` keeps its 10 provider Sessions (`S1`–`S8`, `S8b`, `S11`) in W5 lane B with `S8b` before `S8`, while `B13`, `B17`, `B25/S11–S12`, `B26/S6`, `B27/S13` and `T40` sit in W5.
[criterion:P-core-no-providers] No W0–W4 Session in `parseGraph(PROGRAMME, BRIEFS)` depends directly or transitively on any W5 provider Session (`B13`, `B16`, `B17`, `B25/S11–S12`, `B26/S6`, `B27/S13`, `B32`) or on `T40`.
[criterion:P-notif-core] `B16b` places Notification core (`S1–S2` in W2 lane B, `S3` in W3 lane B) ahead of W3/W4 consumers (`B20`, `B25/S2`, `B29`) and ahead of W5 provider notices (`B16/S8`, `B17/S8`).
[criterion:P-wave] The §5 `Totals:` line equals the wave counts of `programme.md` §5, including `B16b/S3` in W3 and `B26/S6` and `B27/S13` in W5.
[criterion:P-inverse] Every changed `Depends on` edge across `programme.md` §5 and the block briefs mirrors symmetrically in `Unblocks`.

`parseGraph` is the pure arrow from `programme.md`, the block briefs and `RULES` to `Graph`.
`Complete` abstracts finishing one block once its `Deps` set has completed.
`CoreNeverWaitsOnProviders` requires that no W1–W4 core block depends on any W5 provider block (`B13`, `T40`, `B16`, `B17`, `B25prov`, `B26prov`, `B27prov`, `B32`).
`ProvidersWaitOnNotifCore` requires `B16b` to complete before `B16` or `B17` finishes.
`ProvidersAfterCore` requires all W1–W4 core blocks to complete before any W5 provider block finishes.
The negative control removes the `Deps(b) \subseteq done` guard on `Complete` and violates `EdgesHeld`.
No model result grants readiness, Shipping or merge authority.
