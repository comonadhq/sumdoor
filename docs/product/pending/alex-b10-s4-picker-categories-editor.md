# Pending register rows — `alex/b10-s4-picker-categories-editor`

Stack lane: `b`

## programme.md §5

| Block | Status |
|---|---|
| B10 | in progress (S4) — [#581](https://github.com/comonadhq/sumdoor/pull/581) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-252 | **What a surface gives the Category picker, and what it gets back.** `CategoryPicker` takes `placement` (`sheet`, `bulk` or `cell`), `current` and `onSelect`. It always shows `current` as the surface passed it, so a Category that the list does not hold keeps its name. `onSelect` gets one argument, the Category id. When the User closes the popup during an inline create, `onSelect` still gets the new id when the create ends, unless the User pressed Cancel or chose another Category in the same picker after that. The picker does not see a choice in another picker. A surface with more than one picker for the same rows, such as a cell and the bulk bar, must keep the later choice itself. A surface that puts the picker in a table keeps its `columns` stable and reads the current Category from the row. New columns on each render mount the picker again, and the focus is lost. A picker column in a table with `onRowClick` must set `interactive: true` in its `meta`. Without it, a click or a key press in the picker also opens the row, and the search of the picker loses Enter and Space. `interactive: true` also stops the resize and the reorder of that column, so B09 must give the column a correct `defaultWidth`. The popup opens inside its surface, so the create part is a `fieldset` and not a `form`. A form of the surface can then hold the picker. A search keeps each match with its ancestors, and the first match has the highlight, so Enter never takes a parent by mistake. | 2026-12-25 | session B10/S4 | `apps/dashboard/src/components/categories/category-picker.tsx`; `apps/dashboard/src/components/categories/category-combobox.tsx` | B10/S4; B09/S1, B09/S3, B09/S4 |
| DS-253 | **A bulk action of the table kit can render its own control.** `DataTableBulkAction` was a button only, and the bulk bar has to hold the picker. An action now has either `label` with `onAction`, or `render`, which gets the selected rows. | 2026-12-25 | session B10/S4 | `apps/dashboard/src/components/tables/core/types.ts` | B10/S4; B09/S3 |
| DS-254 | **Which icons and colours the dashboard draws.** The icon map holds each icon of the seeded Categories, and a test compares it with `categories.yaml`. The create form offers 32 of them, each with a name in the catalogue. A Door accepts any icon name, so a name that the map does not hold gets one general drawing. The eight colours have the names green, blue, ochre, red, teal, purple, grey and lime. | 2026-12-25 | session B10/S4 | `apps/dashboard/src/components/categories/category-icons.ts`; `apps/dashboard/src/components/categories/icon-choices.ts`; `apps/dashboard/src/components/categories/colours.ts` | B10/S4 |
| DS-255 | **`/settings/categories` is in the main menu, and the menu marks only the nearest page.** The page has its row in lane B's section of the nav manifest. The settings tabs do not read the manifest, so they have no tab for this page until a spine PR adds one (B10's Open question 42). The path is also inside `/settings`, so `isNavItemActive` gives the mark to the longest path that matches. | 2026-12-25 | session B10/S4 | `apps/dashboard/src/lib/nav.ts` | B10/S4 |
