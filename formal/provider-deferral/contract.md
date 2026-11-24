# Bank provider deferral and Notification core split

The spine owns the programme wave placement, `B16b` split and forecast graph rules (DZ-99).
Source: DZ-99, `docs/product/programme.md` §2, §3 and §5, `docs/product/decision-log.md`, `docs/product/domain/context-map.md`, `docs/product/blocks/*.md`, `tooling/forecast/graph.ts`.

[criterion:P-defer] `B16` keeps its 10 provider Sessions (`S1`–`S8`, `S8b`, `S11`) in W5 lane B with `S8b` before `S8`, while `B13`, `B17` and `B25/S11–S12` sit in W5.
[criterion:P-wave] `B16b` holds the 3 non-provider notification Sessions (`S1–S2` in W2 lane B, `S3` in W3 lane B) and the §5 `Totals:` wave counts match.
[criterion:P-inverse] Every changed `Depends on` edge across `programme.md` §5 and the block briefs mirrors symmetrically in `Unblocks`.

`parseGraph` is the pure arrow from `programme.md`, the block briefs and `RULES` to `Graph`.
`Complete` abstracts finishing one block once its `Deps` set has completed.
`CoreNeverWaitsOnProviders` requires that no W1–W4 core block depends on any W5 provider block (`B13`, `B16`, `B17`, `B25prov`, `B32`).
`ProvidersWaitOnNotifCore` requires `B16b` to complete before `B16` or `B17` finishes.
The negative control removes the `Deps(b) \subseteq done` guard on `Complete` and violates `EdgesHeld`.
No model result grants readiness, Shipping or merge authority.
