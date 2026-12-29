# Pending register rows · `alex/b21-s1-pure-scorer`

Stack lane: `b`

## programme.md §5

| Block | Status |
|---|---|
| B21 | in progress (S1) · [#737](https://github.com/comonadhq/sumdoor/pull/737) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-264 | **Separate identity and pending links from duplicate proposals.** Check stable Provider IDs and bank references first. Assign pending links by ID or by descriptor, amount and Effective date. Ties and changed amounts need review. Tiers 3 to 5 propose ordered pairs on booked dates. The scorer and P8 replay share the thresholds in `packages/matching/goldens/dedup/thresholds.json`. | 2026-12-29 | session B21/S1 | `packages/matching/src/dedup.ts`, ADR 0014 D3 and D4, [#737](https://github.com/comonadhq/sumdoor/pull/737) | B21/S1 |
