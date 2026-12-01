---
name: design-system-check
description: Check a Sumdoor change to packages/ui, apps/dashboard or apps/website against the design system. Runs the package gates of docs/product/design-system.md §9 and walks the diff against the rules that no gate holds yet. Use before a UI checkpoint, before you open or update a UI PR, and when you review one.
---

# Design system check

The design system is `docs/product/design-system.md` (DZ-90) and ADR 0007. Its values live in one file, `packages/ui/src/styles/globals.css`. The gates read that file, not the doc. This skill runs the gates and then walks the diff against the rules that only review holds today.

## 1. Run the package gates

Run each command from the worktree root after `bun install`. Run every command, also after one fails. Report each command with its exit code and its pass and fail counts.

| Command | What it runs |
|---|---|
| `(cd packages/ui && bun test)` | the token mirror, contrast, separation, raw-palette and class gates, with their planted controls |
| `bun test tooling/lint/ui-sdk.test.ts` | the UI SDK standardization gate (`tooling/lint/ui-sdk.ts`) over manifests, source roots, stories and `globals.css`, with its planted controls |
| `bun run typecheck` | the icon map props, the `Button` variants and the `cva` maps |
| `./node_modules/.bin/biome ci .` | the Tailwind directives in `globals.css` (`css.parser.tailwindDirectives`) |
| `(cd apps/dashboard && bun run build)` | the dashboard builds on Tailwind v4 through `@sumdoor/ui/postcss.config` |
| `bun tooling/licenses.ts --check` | the `VENDORED` row of `packages/ui/src/components/` and its `NOTICE.md` §2.1 row. After a dependency change, run `--write` first and commit `NOTICE.md` §2.2 |

After each `next dev`, `next build` or turbo run, run `git status --porcelain`. If `AGENTS.md` changed or an `apps/*/AGENTS.md` file appears, delete the change and never commit it (`AGENTS.md` §9).

## 2. What each gate refuses

| Gate | File | Refuses |
|---|---|---|
| Token parser | `packages/ui/src/styles/tokens.ts` | a token outside the four top-level blocks `@theme inline`, `:root`, `.dark` and `:root, .dark`; a block out of order or twice; a token marked `!important`; a `var()` cycle or an unknown name; a CSS file under `apps/*/src` that sets a token of `globals.css` or declares `@theme`. Each problem has its file, line and column |
| Token mirror | `packages/ui/src/styles/tokens.test.ts` | a `:root` role with no `.dark` twin, or the reverse; a role in the shared block and also in a theme block; a `--color-<role>` key that does not paint `var(--<role>)`; a token that does not resolve in both themes |
| Contrast | `packages/ui/src/styles/contrast.test.ts` over `pairs.ts` | a text pair below 4.5:1 or a non-text pair below 3:1, in either theme, after the gate composites a translucent colour over its surface |
| Separation | same file, `SEPARATION_PAIRS` | two `--band-*` hues closer than 0.065 in OKLab (`SEPARATION_FLOOR`) |
| Raw palette | `packages/ui/src/lib/raw-palette.test.ts` | in `packages/ui/src`, `apps/dashboard/src` or `apps/website/src`: a hex colour, a colour function such as `rgb(` or `oklch(`, a CSS named colour such as `bg-[tomato]` or `color: red`, a stock Tailwind colour class such as `bg-red-500` or `text-white`, `font-serif` and `proportional-nums`. `globals.css`, `charts/palette.ts` and the test files of `packages/ui/src` are exempt |
| Classes build | `packages/ui/src/styles/classes.test.ts` | a class in `className`, `cn` or `cva` of a base component that builds no CSS. `globals.css` turns off the stock colours, shadows and radii, so `rounded-lg`, `shadow-sm` and `bg-black/50` build nothing and red this gate. A `var(--x)` that names no token, no variable of the file and no UI SDK (`--anchor-*`, `--available-*`, `--transform-origin`, `--drawer-*`, `--dialog-*`, `--toast-*`) or `--tw-*` variable also reds it. So does a hidden outline outside the dialog content, the popover content and the command input, and a focus or selection fill with no ring |
| UI SDK | `tooling/lint/ui-sdk.ts`, `tooling/lint/ui-sdk.test.ts` | any `radix-ui`, `@radix-ui/*`, `cmdk`, `sonner` or `tw-animate-css` manifest entry or import; any interactive component under `packages/ui/src/components/` without `@ui-sdk/react` or `@ui-sdk/core`; any bare native `<button>`, `<select>`, `<textarea>`, `<dialog>`, `<label>` or visible `<input>`; any `asChild` prop; any hand-rolled interactive ARIA widget `role`; missing or misordered `@layer ui-sdk;` or imported `@ui-sdk/core/web.css` (DZ-101, ADR 0029) |

`design-system.md` §2.4 records the values that these gates measured when B06/S1 landed them.

## 3. Walk the diff

Examine each changed line in the three roots against each rule. Report a rule that fails with its file and line.

1. **Roles only.** Paint with role classes such as `bg-card`, `text-muted-foreground`, `border-border` and `text-inflow`. Do not add a `dark:` colour override, because the `.dark` block changes the roles.
2. **A new role.** Put its value in `:root` and in `.dark`, or in the `:root, .dark` block when both themes share it. Add its `--color-<role>` key to `@theme inline` when a class paints it. Add a pair to `pairs.ts` for each surface that it paints on. Take the value from `design-system.md` §2 or from a DZ or DS row, never from your own choice. Add the role to `design-system.md` §2 in the same PR.
3. **Edges and fills.** A control edge is `border-input`: text field, textarea, select, checkbox and radio. The off switch track is `bg-input`. Cards, outline buttons, dialogs, sheets, popovers and menus take `border-border`. The scrim behind a dialog or a sheet is `bg-overlay`.
4. **Focus.** Use `focusRing` from `packages/ui/src/lib/utils.ts`. Use `focusRingInset` for rows, cells, tabs and menu, select and command items inside a scroll container. Never hide the outline of an element that takes focus, and never let a fill be the only focus cue.
5. **Radii.** `rounded-md` (6px) on controls, cards and sheets. `rounded-sm` (4px) on the switch thumb and the 16px checkbox. `rounded-full` on the radio. `rounded-table` (0) on tables and their cells. Never a pill button.
6. **Shadow.** `shadow-sheet` on a sheet, popover, dialog, menu or toast only. No other elevation ships. The inset 1px `--border` rule under the tabs list is a hairline, not an elevation (DS-35).
7. **Sizes.** Inputs and buttons `h-9`, buttons in tables `h-8`, chips `h-7`. Table rows `h-row` (45px), the header `h-header` and the rail `w-rail` (70px), the sheet `w-sheet` from `md` (480px), the amount column `w-amount` and `min-w-amount` (168px). Metadata is `text-xs` or `text-2xs` (11px).
8. **Type.** The body is Geist Sans through `font-sans` at `text-sm`. A figure is `font-mono tabular-nums`. No other font family ships.
9. **Icons.** Import icons from `packages/ui/src/components/icons.tsx`, never from `lucide-react` direct. An icon takes `size="row"` (16px) or `size="nav"` (20px), and its stroke is always 1.5. To add an icon, add a row to the map. No other icon package enters a `package.json`.
10. **Motion.** Put `motion-safe:` before every `transition-*` and `animate-*` class.
11. **Base components.** Use `cn` from `packages/ui/src/lib/utils.ts`. `Button` has the variants `default`, `destructive`, `outline`, `ghost` and `link`, and the sizes `default`, `sm`, `chip`, `icon` and `icon-sm`. One `default` button in each view.
12. **Logos.** Never `next/image` in `apps/dashboard` or `packages/ui` (`tooling/never-build.txt`).
13. **Screenshots.** A UI PR commits light and dark screenshots at 1440 and 390 for each route that it changes (D64). Set the theme through the `next-themes` storage key `theme`, never through `emulateMedia` alone.

## 4. Planted controls

When you change a gate, plant the defect that it must refuse, run the gate and read the red message. Then restore the file. Build a planted value at run time or keep it in a test file. `globals.css` has `@source not "../**/*.test.{ts,tsx}"`, so a class in a test string of `packages/ui` builds no CSS.

## 5. A component that resists the tokens

A base component that cannot take the roles is a finding. List it in the open questions of `docs/product/blocks/B06.md`. Open a `hidden-work` issue for it. Never patch it with raw CSS. `Toaster` now runs on `@ui-sdk/react/toast` with Sumdoor roles (DZ-101, ADR 0029).

## 6. Financial primitives

Run `bun test tooling/lint/logo-img.test.ts` and `bun tooling/lint/logo-img.ts`.
Run the primitive tests through the UI package gate.

- Give `Amount` exact minor units, a currency exponent, a formatting locale, and a translated signed label function.
- Check exponents 0, 2, and 3, both signs, real zero, and the largest safe integer.
- Give masked amounts a translated hidden label. Check that neither twin exposes the value.
- Give `ReadValue` translated state words and an empty view with an action.
- Keep updating data readable at full text contrast. Show the Updating chip.
- Keep missing data, partial coverage, empty results, and real zero distinct.
- Use the named non-modal disclosure for missing reasons and error request identifiers.
- Check pointer, Enter, Space, Escape, popup focus, focus return, form behavior, and long content at 390px.
- Give each `StatusChip` a visible word. Keep warning, info, and danger washes in quiet rows.
- Load logos through `LogoImg`. Check the named fallback after failure and forbid logos on auth routes.
- Give `Kbd` a translated accessible label. Keep its 6px radius.

Words arrive from callers until the catalogue session supplies its keys.
The external component fixture does not replace S3 gallery or S4 shell checks.
