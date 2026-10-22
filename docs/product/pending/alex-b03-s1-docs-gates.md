# Pending register rows — `alex/b03-s1-docs-gates`

Stack lane: `ops`

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-123 | **A brief is a stub when it has no *Contracts* section or no `### S<n>` session under *Sessions*.** `sessions.md` §1 item 2 defines a stub as a brief "without *Contracts* and without Scope / Files / Gate / Hand-off and checkbox steps under its `### S<n>`", and the brief-shape leg follows it. A brief with Contracts but no `### S<n>` heading, such as B24 on 2026-10-22, drops the per-Session bullets and reds only inside its wave's stub window. | 2026-10-22 | session B03/S1 | `docs/product/blocks/B03.md`; `tooling/docs-check/briefs.ts` | B03/S1 |
| DS-124 | **An `Amended:` line beside a `Landed:` line passes when each of its dates is on or before the first merge of a block that the `Landed:` line names.** ADR 0010 D6 rewrites in place only a record that no session has built, and the first merge of its landing block is the day the record stops being unbuilt. So an amendment dated before that day stays, and a later one reds. ADRs 0001–0004, 0009 and 0010 carry both lines on 2026-10-22. | 2026-10-22 | session B03/S1 | `docs/product/blocks/B03.md`; `tooling/docs-check/adr.ts` | B03/S1 |
