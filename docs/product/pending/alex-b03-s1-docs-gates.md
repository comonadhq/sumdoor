# Pending register rows — `alex/b03-s1-docs-gates`

Stack lane: `ops`

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-123 | **A brief is a stub when it has no *Contracts* section or no `### S<n>` session under *Sessions*.** `sessions.md` §1 item 2 defines a stub as a brief "without *Contracts* and without Scope / Files / Gate / Hand-off and checkbox steps under its `### S<n>`", and the brief-shape leg follows it. A brief with Contracts but no `### S<n>` heading, such as B24 on 2026-10-22, drops the per-Session bullets and reds only inside its wave's stub window. | 2026-10-22 | session B03/S1 | `docs/product/blocks/B03.md`; `tooling/docs-check/briefs.ts` | B03/S1 |
| DS-124 | **An `Amended:` line beside a `Landed:` line passes when each of its dates is on or before the first merge of a block that the `Landed:` line names.** ADR 0010 D6 rewrites in place only a record that no session has built, and the first merge of its landing block is the day the record stops being unbuilt. So an amendment dated before that day stays, and a later one reds. ADRs 0001–0004, 0009 and 0010 carry both lines on 2026-10-22. | 2026-10-22 | session B03/S1 | `docs/product/blocks/B03.md`; `tooling/docs-check/adr.ts` | B03/S1 |
| DS-125 | **An Accepted record may open its `Landed:` line with a bare `B<nn> — …`.** ADR 0010 D5 gives `none yet · B<nn>` and `in part · B<nn> — …` for a record whose landing block is still building. An `Accepted · B<nn>` record is built in full, so its line states what landed with no qualifier, as ADR 0002's does. The `adr headers` leg accepts the bare form only on an Accepted record and reds it on a Proposed one. | 2026-10-22 | session B03/S1 | `tooling/docs-check/adr.ts` | B03/S1 |
| DS-126 | **A session-log row says `merged —` until its squash.** The session writes its row before the squash, so it cannot know the London date of the merge. The rows of B01 and B02 said `merged —` until the 2026-10-11 board fold wrote their dates. The `ledger` leg passes `merged —` only on the brief's last row with no squash in `git log`, and it reds a squashed session's row until its date is written. | 2026-10-22 | session B03/S1 | `tooling/ledger.ts`; `docs/product/blocks/B03.md` | B03/S1 |
