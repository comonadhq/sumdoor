# Pending register rows · `alex/b21-s2-dedup-goldens`

Stack lane: `b`

## programme.md §5

| Block | Status |
|---|---|
| B21 | in progress (S2) · [#739](https://github.com/comonadhq/sumdoor/pull/739) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-265 | **Measure each duplicate tier separately.** Keep the 22 P8 labels intact. Add 13 controls from the schema alone with no personal data and dates through 2026-10-31. Require precision and recall of at least 0.95 in each tier (DS-320). Report failures by case ID alone. S3, S5 and B31b can reuse the controls. | 2026-12-29 | session B21/S2 | `tooling/eval/duplicates.ts`, `packages/matching/goldens/dedup/controls.json`, [#739](https://github.com/comonadhq/sumdoor/pull/739) | B21/S2 |
