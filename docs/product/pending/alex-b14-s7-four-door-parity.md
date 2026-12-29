# Pending register rows for `alex/b14-s7-four-door-parity`

Stack lane: `a`

## programme.md §5

| Block | Status |
|---|---|
| B14 | in progress (S7) [#710](https://github.com/comonadhq/sumdoor/pull/710) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-240 | **All four Doors list Transfers and delete Rules.** Ledger lists both visible legs, fees and FX estimates in Transfer ID order. When MCP trims a page, `apps/api/src/mcp/limits.ts` clears `nextAfterId` and asks the caller to retry with a smaller limit. In `apps/api/src/api/confirm.ts`, `confirm(effect, revision)` accepts an optional revision. Enrichment binds the token to the locked Rule revision and keeps the run history. Undo requires `rules.write` and the same deletion and revision in the Space. The receipt prevents a second restore. | 2026-12-29 | session B14/S7 | `docs/product/blocks/B14.md` | B14/S7 |
