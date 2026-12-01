# B06/S4b Tables Kit Contract

## Scope

This contract governs the B06/S4b tables kit (`apps/dashboard/src/components/tables/core/*`, `apps/dashboard/src/lib/table-settings.ts`, and `apps/dashboard/src/hooks/{use-table-settings,use-sticky-columns,use-table-dnd,use-table-scroll}.ts`) under `docs/product/blocks/B06.md` S4b, `docs/product/design-system.md` §3 and §4, DZ-90, and ADR 0007 D3.

## Criteria

- [criterion:table-settings] `readTableSettings` and `sanitizeTableSettings` validate the `sumdoor_table_settings` cookie with Zod, preserve the sticky leading column prefix and non-hideable columns, enforce the 168px minimum floor on `amount` columns (DZ-90) and the 720px upper cap, and stay within the 3800-byte cookie ceiling.
- [criterion:table-sticky] `computeStickyOffsets` computes exact cumulative left offsets for visible sticky leading columns in rendered order and identifies the last sticky column for the divider border.
- [criterion:table-dnd] `reorderColumnOrder` and `exceedsDragThreshold` keep sticky and locked columns fixed, require pointer movement of at least 8px before starting a drag, and suppress row click firing immediately after a column drag.
- [criterion:table-scroll] `computeColumnScrollTarget` steps horizontally one column boundary at a time in both directions and clamps to `[0, maxScrollLeft]`.
