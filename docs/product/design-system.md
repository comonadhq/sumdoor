# Design system — Sumdoor

**What:** the token table (neutral, light and dark), the type / shape / density numbers, the state vocabulary, the chart kit rules, the brand assets, the gates that keep all of it true, and the seven signature views plus the chat-first home (D32, DZ-74) and Budgets (DZ-73), condensed to their contracts. **Why:** the owner's bar is a quiet, dense, keyboard-first interface finished to the standard of the best developer tools (D24, D51), and the product is money — a value that renders as 0 when it is "not available", a status that is a colour without a word, or a chart with no accessible twin is a correctness bug, not a polish item; one spec written once lets three lanes ship screens that look like one product. **How:** tokens are indirection in `packages/ui/src/styles/globals.css` (Tailwind v4 `@theme`, D24), components consume roles never hexes, the gates in §9 run under `bun run test` and the lane e2e, and every UI PR carries screenshots (D64). Design-system S0 is block B06 (W0), before any screen block; the decisions behind this page are ADR 0007.

Domain terms: [`glossary.md`](./glossary.md). Rows these views render: [`domain/model.md`](./domain/model.md). States: [`module-map.md`](./module-map.md).

## 1. Principles

| # | Rule | Enforced by |
|---|---|---|
| P1 | **Neutral first.** Surfaces are warm-neutral light / near-black dark; colour means something (status, flow band, inflow) or is absent. One primary button per view. | raw-palette scan; review |
| P2 | **One system, two modes.** Every token has a light and a dark value; system theme is the default (D51); switching changes surfaces, never layout. | token mirror |
| P3 | **Dense and square.** 6px radii on controls, cards and sheets, except the 16px checkbox (4px) and the radio (a circle) (DZ-90); tables are square, 45px rows, 1px `--border`; no shadows below `--elevation-sheet`. | tokens; gallery |
| P4 | **Numbers are Geist Mono, tabular.** Every amount, date and count in a column or a hero uses `font-variant-numeric: tabular-nums`; no serif numerals. | `Amount` primitive; raw-palette scan |
| P5 | **A missing value is a word, never 0.** `not available`, `partial`, `pending` are rendered states with the same priority as the figure ([`module-map.md`](./module-map.md) §1). | `Read<T>` type; `MoneyOrNa` / `NumberOrNa`; `StatusChip` |
| P6 | **URL is the state.** Period, filters, open sheet and selected node live in the URL through a nuqs parser module per surface; a view is linkable and the back button works. | parser modules; e2e |
| P7 | **Keyboard everywhere.** Every signature view ships its key map inline (kbd footer); the UI SDK command palette opens with `⌘K` (ADR 0029). | gallery; e2e |
| P8 | **Every view renders exactly the JSON its door returns.** The MCP tool, the REST body and the screen share one shape; no view-only aggregation. | `tooling/parity/doors.ts` |
| P9 | **Motion is optional.** `prefers-reduced-motion` turns every transition into a cut; charts never tween on first paint. | `motion` config; e2e |
| P10 | **Logos identify, never endorse.** ≤128px, plain `<img loading="lazy" referrerpolicy="origin">`, monogram fallback, never on auth screens, non-affiliation notice on `/security`; a User-uploaded logo never renders outside its Space (DZ-75). | `LogoImg` component; lint |

## 2. Tokens

The values below are the values that `packages/ui/src/styles/globals.css` pins (DZ-90, B06/S1). §2.4 records what B06/S1 measured from that file. The gates in §9 read `globals.css`, not this table. Format: Tailwind v4 `@theme` variables consumed as `bg-card`, `text-muted-foreground`, `border-border`, `text-inflow`, `fill-band-essential`; the role groups are ADR 0007 D1's, `--sidebar-*` aliases resolve to these roles, and the `design-system-check` skill walks a PR against this page.

### 2.1 Surfaces, text, borders

| Token | Light | Dark | Role |
|---|---|---|---|
| `--background` | `#FFFFFF` | `#0D0D0D` | page |
| `--foreground` | `#121212` | `#FAFAFA` | body text, primary line |
| `--card` / `--popover` | `#F7F6F3` | `#121212` | cards, sheets, popovers |
| `--card-foreground` / `--popover-foreground` | = `--foreground` | = `--foreground` | text on cards and popovers |
| `--muted` | `#E8E6E1` | `#1C1C1C` | table header, hover rows, chips |
| `--muted-foreground` | `#616161` | `#8A8A8A` | metadata, secondary text (≥4.5:1 on `--background` and `--card`) |
| `--accent` | `#EFEEEA` | `#1A1A1A` | selected row, kbd |
| `--border` | `#DAD8D2` | `#282828` | 1px hairline: cards, outline buttons, table rules, decorative chip edges. In dark it is the only edge of a sheet, popover or dialog. Both themes take the same OKLab lightness step from `--background` |
| `--input` | `#84827C` | `#686868` | control edge and state edge, 3:1 on `--background`, `--card`, `--accent` and `--muted`: text field, textarea, select, combobox, checkbox, radio, the off switch track, the link underline at rest |
| `--ring` | `#121212` | `#D4D4D4` | focus outline 2px at a 2px offset. Inset form 2px at a -2px offset for rows, cells and tabs inside a scroll container. No accent role exists |
| `--primary` / `--primary-foreground` | `#121212` / `#FAFAFA` | `#FAFAFA` / `#121212` | the one solid button |
| `--destructive` / `--destructive-foreground` | `#B83737` / `#FFFFFF` | `#FF5C5C` / `#0D0D0D` | destructive actions only; status uses `--danger-*` (§2.2) |
| `--hatch` | `repeating-linear-gradient(45deg, var(--muted) 0 4px, transparent 4px 8px)` | same with dark `--muted` | "before history" regions, liabilities fill |
| `--elevation-sheet` | `0 8px 24px rgb(0 0 0 / 0.08)` | `0 8px 24px rgb(0 0 0 / 0.5)` | sheets, popovers, dialogs; the only shadow in the system |
| `--overlay` | `rgb(0 0 0 / 0.4)` | `rgb(0 0 0 / 0.6)` | the scrim behind a dialog or a sheet (DS-35) |

In light, `--card`, `--popover`, `--accent`, `--muted`, `--border` and `--input` have OKLCH chroma 0.012 or less and hue 80 to 100. The text roles and every dark surface and edge have chroma 0 (DZ-90).

### 2.2 Status (ink on its soft wash; the word is always present; ADR 0007 D1)

| `StatusChip` variant | `--<v>-ink` light / dark | `--<v>-soft` light / dark | Words (`status.*` keys) |
|---|---|---|---|
| `positive` | `#137538` / `#4ADE80` | `#ECFDF3` / `#0B2A17` | synced, posted, paid, matched, confirmed, mature, approved, linked, reconciled |
| `warning` | `#A84D08` / `#FBBF24` | `#FFF7E6` / `#2E1F05` | needs_review, pending, consent_expiring, test_expiring, early_detection, suggested, partial, stale_splits, late, paid_different, may_not_be_covered, assigned_too_much, overdrawn_at_start, conversion_due |
| `info` | `#1D4ED8` / `#60A5FA` | `#EEF4FF` / `#0B1A33` | syncing, processing, updating, calculating, test |
| `danger` | `#B91C1C` / `#F87171` | `#FEF0F0` / `#2E0B0B` | sync_failed, needs_reauth, expired, missed, overdue, rejected, error, revolving |
| `neutral` | `--muted-foreground` | `--muted` | `excluded`, muted, tombstoned, disconnected, not_available, not_enabled, draft, archived, retired, manual, synthetic, transactor, skipped, dismissed, sample |

### 2.3 Money and flow

| Token | Light | Dark | Role |
|---|---|---|---|
| `--inflow` | `#137538` | `#4ADE80` | positive flows and deltas (`+£1,200.00`), never a balance (§3); outflows use `--foreground`, never red; a Transfer leg takes `--transfer` and a pending row `--pending`, whatever its sign. The same green as `--positive-ink` on purpose (DZ-90) |
| `--transfer` | `--muted-foreground` | same | both legs of a Transfer, the transfer glyph |
| `--pending` | `--muted-foreground` + dashed border | same | pending rows (greyed, D29) |
| `--band-income` | `#2F6F4E` | `#5FB08A` | Sankey income column |
| `--band-essential` | `#3B5B8C` | `#7FA3DB` | Essential regular |
| `--band-discretionary` | `#8C6D3B` | `#D2A86A` | Discretionary irregular |
| `--band-fees` | `#A3423C` | `#E07A74` | Fees & interest (incl. implied FX cost) |
| `--band-savings` | `#3E8C7A` | `#73C2B0` | Savings & investing |
| `--band-debt` | `#6B4C9A` | `#A98BD6` | Debt principal |
| `--band-kept` | `#8C8C87` | `#6B6B66` | Kept in accounts |
| `--band-refunds` | `#5E8C3B` | `#9CCB72` | Refunds (income side) |
| `--data` | `--foreground` | `--foreground` | primary series (net worth, balance) |
| `--chart-1 … --chart-8` | the eight band hues above, in order | same | categorical series; a ninth folds into `--band-kept` (ADR 0007 D1) |
| `--liability` | `--hatch` over `--band-debt` at 35% | same | liabilities area in the net-worth chart |

Chart furniture: `--chart-grid` = `--border`, `--chart-axis` = `--muted-foreground`, `--chart-cursor` = `--muted-foreground`, reference lines dashed `4 4`.

### 2.4 Measured values (B06/S1)

B06/S1 measured these values on 2026-10-25 from the landed `globals.css`, with `tokens.ts`, `colour.ts` and `pairs.ts` in `packages/ui/src/styles`. `contrast.test.ts` measures them again on every run, so this section is a record and never an input. Each ratio is the lowest WCAG 2.x contrast of the role over its pairs in `pairs.ts`. The gate composites a translucent surface over `--background` first.

| Role | Floor | Pairs per theme | Lowest light | Lowest dark |
|---|---|---|---|---|
| `--foreground` | 4.5 | 4 | 15.02 on `--muted` | 16.33 on `--muted` |
| `--card-foreground` | 4.5 | 1 | 17.33 on `--card` | 17.95 on `--card` |
| `--popover-foreground` | 4.5 | 2 | 16.14 on `--accent` | 16.67 on `--accent` |
| `--muted-foreground` | 4.5 | 5 | 4.97 on `--muted` | 4.94 on `--muted` |
| `--input` | 3 | 5 | 3.08 on `--muted` | 3.06 on `--muted` |
| `--ring` | 3 | 5 | 15.02 on `--muted` | 11.50 on `--muted` |
| `--primary` | 3 | 4 | 16.14 on `--accent` | 16.67 on `--accent` |
| `--primary-foreground` | 4.5 | 1 | 17.95 on `--primary` | 17.95 on `--primary` |
| `--destructive` | 4.5 | 5 | 4.63 on `--muted` | 5.63 on `--muted` |
| `--destructive-foreground` | 4.5 | 1 | 5.77 on `--destructive` | 6.42 on `--destructive` |
| `--inflow` | 4.5 | 5 | 4.64 on `--muted` | 8.88 on `--positive-soft` |
| `--transfer` | 4.5 | 3 | 5.33 on `--accent` | 5.04 on `--accent` |
| `--pending` | 4.5 | 3 | 5.33 on `--accent` | 5.04 on `--accent` |
| `--positive-ink` | 4.5 | 4 | 4.98 on `--accent` | 8.88 on `--positive-soft` |
| `--warning-ink` | 4.5 | 4 | 4.85 on `--accent` | 9.57 on `--warning-soft` |
| `--info-ink` | 4.5 | 4 | 5.77 on `--accent` | 6.83 on `--info-soft` |
| `--danger-ink` | 4.5 | 4 | 5.57 on `--accent` | 6.29 on `--accent` |
| `--neutral-ink` | 4.5 | 4 | 4.97 on `--neutral-soft` | 4.94 on `--neutral-soft` |
| `--band-income` | 3 | 2 | 5.54 on `--card` | 7.19 on `--card` |
| `--band-essential` | 3 | 2 | 6.35 on `--card` | 7.28 on `--card` |
| `--band-discretionary` | 3 | 2 | 4.45 on `--card` | 8.52 on `--card` |
| `--band-fees` | 3 | 2 | 5.71 on `--card` | 6.43 on `--card` |
| `--band-savings` | 3 | 2 | 3.71 on `--card` | 8.99 on `--card` |
| `--band-debt` | 3 | 2 | 6.22 on `--card` | 6.56 on `--card` |
| `--band-kept` | 3 | 2 | 3.13 on `--card` | 3.50 on `--card` |
| `--band-refunds` | 3 | 2 | 3.67 on `--card` | 9.99 on `--card` |
| `--data` | 3 | 2 | 17.33 on `--card` | 17.95 on `--card` |
| `--chart-axis` | 4.5 | 2 | 5.73 on `--card` | 5.43 on `--card` |
| `--chart-cursor` | 3 | 2 | 5.73 on `--card` | 5.43 on `--card` |

That is 86 pairs in each theme: 52 text pairs at 4.5:1 and 34 non-text pairs at 3:1 (DS-37). No pair is below its floor. Light `--band-kept` measures 3.38 on `--background`.

| Measure | Light | Dark |
|---|---|---|
| Nearest two bands in OKLab | `--band-savings` and `--band-refunds` 0.0831; `--band-essential` and `--band-debt` 0.0838 | `--band-income` and `--band-savings` 0.0695; `--band-essential` and `--band-debt` 0.0789 |
| Band separation floor (`SEPARATION_FLOOR`) | 0.065 | 0.065 |
| OKLab lightness step of `--border` from `--background` | 0.1179 | 0.1178 |
| OKLCH chroma and hue | `--card` and `--popover` 0.0041 at 91.4, `--accent` 0.0054 at 95.1, `--muted` 0.0071 at 88.6, `--border` 0.0084 at 91.5, `--input` 0.0092 at 91.5; the text roles 0 | every surface, edge and text role 0 |

The separation floor is the one value of this section that a gate reads (`pairs.ts`). No gate holds the border step or the chroma and hue limits of §2.1 yet.

## 3. Type, shape, density

| Property | Value | Note |
|---|---|---|
| Body | Geist Sans 14px / 20px | `--font-sans` |
| Metadata | 11–12px, `--muted-foreground` | timestamps, descriptors, kbd |
| Money hero | `text-4xl` Geist Mono tabular, `NumberFlow` for live values | net worth, debt-free date, safe-to-spend |
| Money in tables | 13px Geist Mono tabular, right-aligned on the units digit (the right pad in `ch` is the column's longest run after the units digit, read from `formatToParts`, minus this row's run; DZ-90), currency symbol per row's currency, base amount and snapshot date on hover when it differs | `<Amount amountMinor currency mask? sign? />` (B06); `MoneyOrNa` / `NumberOrNa` when the value may be `not_available` |
| Signs and symbols | `Intl.NumberFormat(users.locale)` with `currencyDisplay: 'symbol'`, never `'narrowSymbol'`, and the `sign` mode of `Amount` ([#604](https://github.com/comonadhq/sumdoor/issues/604)). `exceptZero`, the default, is for a flow or a delta: it shows a plus or a minus, and a plus takes `--inflow`. `negative` is for a balance: a debt shows a minus, and a positive balance shows no plus and no inflow colour. `never` shows no sign and no inflow colour, on a debt too, so a balance never takes it. Zero has no sign in any mode. The sign is the locale's own and is never swapped for another glyph. The visible figure is `aria-hidden` beside a visually hidden `select-none` twin from `ui.amount.signed`, which says "minus" or "plus". Exports, REST, MCP and the CLI keep plain numbers with "." and an ASCII "-" (DZ-90) | `Amount` (B06/S1b); the gallery checks that a USD outflow in en-GB has "minus" in its accessible name |
| Amount column | 168px default and minimum width, which holds 18 Geist Mono glyphs at 13px and 24px cell padding. A User can widen it, never below 168px (DZ-90) | `tables/core` (`use-table-settings`) |
| Quantities | Geist Mono tabular from a decimal string, trailing zeros trimmed; at most 8 decimal places in tables, full precision in the drawer | `<Quantity value maxDp? />` (B27, DZ-80); `value` is a decimal string, never a float |
| Prices | as Quantities; a GBX-quoted line shows its quote unit beside the GBP value ('1,234.50p'); hover shows source and date; a price older than 7 days renders `partial` — a `warning` StatusChip with the date; a vendor attribution slot sits in the `/investments` footer when `price_sources.attribution` is set | `<Price value currency quoteUnit? source? date? />` (B27, DZ-80) |
| Radius | `--radius: 6px` on buttons, inputs, cards, sheets, dialogs, chips and the switch track; `calc(var(--radius) - 2px)` (4px) on the switch thumb and the 16px checkbox; the radio is a circle (DZ-90); `--radius-table: 0` on tables and table cells (D51) | `rounded-md` = 6px; tables read `--radius-table` |
| Table rows | 45px, virtualised (`tables/core`), sticky header, 1px row border, hover `--accent` | `tables/core` kit (B06; transaction columns B09) |
| Chrome | header 70px; sidebar rail 70px collapsed; content gutter 24px desktop / 16px mobile | dashboard shell (B06) |
| Inputs | `h-9` (36px), 1px `--input`, 6px radius, focus `--ring` 2px at a 2px offset | `@sumdoor/ui` (`@ui-sdk/react`) `Input`, `Select`, `Textarea` |
| Buttons | `h-9` default, `h-8` in tables, `h-7` chips; one `default` per view, rest `outline` / `ghost` | `@sumdoor/ui` (`@ui-sdk/react`) `Button` |
| Links | the text colour of their line, a 1px underline at a 3px offset, `--input` at rest and `--foreground` on hover; no accent colour (DZ-90) | `packages/ui` |
| Tabs | no fill; a 1px `--border` rule along the bottom of the tablist; tab `h-9`, `px-3`, 14px medium in both states. Selected: `--foreground` text and a 2px `--foreground` bar, `inset-x-3`, over the rule. Unselected: `--muted-foreground`, `--foreground` on hover. Focus: the outer ring, or the inset ring inside a scroll container, such as a tablist that scrolls (DZ-90) | `@sumdoor/ui` (`@ui-sdk/react`) `Tabs` |
| Switch, checkbox, radio | switch track 36 × 20px with a 1px transparent border and `p-px`, thumb 16px, travel 16px; off track `--input`, on track `--primary`, thumb `--background`. Checkbox 16px, edge `--input`, checked fill `--primary`, check `--primary-foreground`. Radio 16px circle, edge `--input` (DZ-90) | `@sumdoor/ui` (`@ui-sdk/react`) `Switch`, `Checkbox`, `RadioGroup` |
| State cues | when an edge or a fill is the only visible cue for a state, it passes 3:1 against its surface (an edge uses `--input`), or the state also shows its word (DZ-90) | contrast pairs; B20 applies it to the bill chips (§7 row 2) |
| Icons | lucide, 16px in rows and buttons, 20px in nav, stroke 1.5 (D24) | no other icon set |
| Spacing | 4px grid; cards padded 16px; sheets 24px; section gap 32px | — |
| Sheet | right, 480px desktop, full-width mobile, 6px radius, `--elevation-sheet` only | URL-param driven |
| Mobile | 390px: tables become card lists keyed on the same row component; charts keep `DataTableTwin` open by default | `pr-screenshots` captures 390 and 1440 |

## 4. State vocabulary and `StatusChip`

Every view and every chart is in exactly one of `loading | updating | partial | not_available | empty | error | ready`; the first two are client states, the rest come from the door's `Read<T>` ([`module-map.md`](./module-map.md) §1).

| State | Render | Never |
|---|---|---|
| `loading` | skeleton of the final layout, same height | a spinner in a table cell |
| `updating` | previous data stays at full text contrast, `info` chip "Updating…" | a flash to empty |
| `partial` | data + warning banner naming what is missing ("History before 3 Mar 2025 is incomplete", "2 of 5 accounts synced") + hatched region on time axes | silently shorter series |
| `not_available` | the word "Not available" as a `neutral` chip in the value's place, tooltip with the reason | `0`, `—`, an empty cell |
| `empty` | dotted-grid canvas + one sentence + one action, in one of three `EmptyState` variants (DZ-77): `no_data` — the Space has no Account: one sentence plus Add your data → `?sheet=add-data`; `none_yet` — the view's Door answered `empty`: the per-surface sentence and action of §4.1; `no_match` — active filters: "Nothing matches these filters" plus Clear filters. `EmptyView` (B09/S8) chooses between `no_data` and `none_yet` | a blank card; a sample-data toggle anywhere but Home |
| `error` | `danger` chip + retry; the request id in a tooltip | a toast only |

`StatusChip { variant: 'positive' | 'warning' | 'info' | 'danger' | 'neutral', word (required), tone?: 'soft' | 'quiet', dot?, icon? }` renders the word from an i18n key (`status.*`). At its default `tone: 'soft'` it also renders the variant's soft wash and ink, and the dot is the variant's ink. Inside a `DataTable`, a `neutral` or `positive` chip takes the tone `'quiet'`. A quiet chip shows the dot and the word in the ink at 12px, with no wash and no side padding. So a column of "Posted" is not a column of pills. A `warning`, `info` or `danger` chip keeps the wash on every surface. In a table a washed chip takes `-mx-2`, so its dot and word line up with the quiet chips and the header (DZ-90). The variant comes from one map, so one word has one variant on every surface (§2.2, ADR 0007 D4). A chip with no word is a type error, not a review comment.

A sample toggle appears only on Home: the render-only Sample preview (B24/S10, DZ-74) is the only sample surface before B34. Sample data is client-side fixtures (`apps/dashboard/src/fixtures/sample-home.json`), never stored in a Space and never sent to the Assistant.

### 4.1 Empty states per surface (DZ-77)

The `none_yet` sentence and action per surface; every surface also renders `no_data` when the Space has no Account, and `no_match` under active filters. Copy keys are `empty.<surface>.*`.

| Surface | Block | `none_yet` sentence | Action |
|---|---|---|---|
| `/transactions` | B09 | "No transactions yet. Import a CSV, or they arrive with the next sync." | Import a CSV |
| `/accounts` | B08 | `no_data` only | Add your data |
| `/flow` | B15 | "No money moved in this period." | Choose another period |
| `/calendar` | B20 | "No bills on the calendar yet. Confirm a suggested recurring payment to add it." | Review suggestions (`/recurring` Suggestions tab) |
| `/recurring` | B20 | "No recurring payments found yet. Sumdoor suggests them once it sees payments repeat." | Find recurring payments (`recurring_detect`) |
| `/merchants` | B18 | "Merchants appear as transactions are imported or synced." | Import a CSV |
| `/trips` | B28 | "No foreign spend found." | Find trips (`trips_detect`) |
| `/debts` | B22b | "Add a credit card's or loan's terms to plan its payoff." | Add terms |
| `/investments` | B27 | "No investment accounts yet." | Add an investment account |
| `/budgets` | B22 | "Start a budget to give this month's income a job, Envelope by Envelope." | Start a budget |
| `/inbox` | B19 | "Forward receipts and invoices to {address}." | Copy address |
| `/settings/connections` | B16 | "No bank connections yet." | Connect a bank (Provider named, R9), or [`module-map.md`](./module-map.md) §4's not-enabled sentence with Import a CSV |
| Home `/` | B24 (DZ-74) | the `get_started` Widget first (§7 row 8) | per step |

## 5. Chart kit

| Rule | Detail |
|---|---|
| Island | every chart is a `'use client'` component with a fixed CSS height (no layout shift) and a skeleton until hydration; the twin renders on the server. Recharts 3.x draws no `<svg>` on the server in any sizing mode, `responsive` included (server HTML is only the sized `.recharts-wrapper`), and importing it from a Server Component fails the build ([R7](https://github.com/comonadhq/sumdoor/blob/research/google-maps-trips-and-recharts-ssr/docs/research/google-maps-trips-and-recharts-ssr.md)). Server-side images (email digest, OG cards) therefore need their own SVG path |
| Twin | every chart takes `series` and renders `<DataTableTwin>` (date, value, currency, basis, source) beside it as a `<details>`; the picture is a function of the series (`children: (series) => ReactNode`) so the table and the picture cannot disagree |
| Accessibility | `aria-label` from the door's summary sentence; interactive points are anchors on the drawer URL (one roving Tab stop per chart); `role="img"` is not used |
| Motion | `isAnimationActive={false}` on first paint and under reduced motion; the Sankey morphs only between same-topology periods (200ms crossfade on topology change) |
| Paint | every stroke and fill is `var(--role)` from `charts/palette.ts`; the raw-palette scan reads it |
| Band gaps | where two band fills touch (the 390px band bar, a stacked bar), a 2px gap in the surface colour separates them. A band fill that is the only cue paints on `--background` or `--card` only, and a band mark on any other surface carries its word (DZ-90) |
| Missing | a series with gaps draws a gap, never a 0; `history_complete_from` draws `--hatch` before it; a `partial` chart carries the banner |
| Axes | compact ticks in the viewer's locale ("1.4k", "1,4 Tsd."), unit stated once; full figures in the tooltip and twin |
| Libraries | Recharts 3.x + shadcn `ChartContainer` for lines/areas/bars, with `react-is` pinned to React's exact version; the Sankey is a custom `d3-sankey` component behind `SankeyProps` (D41, Recharts `<Sankey>` as the week-1 fallback), and both receive only a netted, acyclic graph, because Recharts 3.10.1's Sankey overflows the stack on a transfer cycle and `d3-sankey` throws `circular link` ([R11](https://github.com/comonadhq/sumdoor/blob/research/community-wishlists/docs/research/community-wishlists.md)); `@vis.gl/react-google-maps` for the trips map (§7 row 3); `@number-flow/react` for live figures; `motion` 14 |
| Logos in charts | never; merchants in a chart are words, logos appear in the twin and the drill-down table |

## 6. Brand and logos (B06, D61)

| Asset | Where | Rule |
|---|---|---|
| Wordmark + mark (SVG, ink from tokens) | `packages/ui/src/brand/{wordmark,mark,index}.tsx` | consumed by the dashboard, `apps/website` header and footer, the `apps/docs` logo slot, the `packages/email` layout header and the CLI banner; ink only, never recoloured (DZ-90). Wordmark: lowercase "sumdoor", Geist Sans 600, tracking -0.04em. Mark: a 24-unit square, corner 6 units, fill `--foreground`, an n arch (`M8 17.5V11a4 4 0 0 1 8 0v6.5`, stroke 2.25, square caps) in `--background`. Lockup: mark 24px, 8px gap, word 22px, viewBox cropped to the mark height. Minimum mark 16px, clear space half the mark height. Web, the OG image and the favicon use outlined SVG paths. `Wordmark` and `Mark` render `role="img"` named "Sumdoor", or `aria-hidden` beside a visible "Sumdoor" |
| Favicon set, OG image, manifest icons | `apps/dashboard/public/{favicon.ico,icon.svg,icon-dark.svg,apple-icon.png}`, `apps/dashboard/src/app/opengraph-image.tsx` (1200×630) | the brand test pins names, sizes and parity with `apps/website`. `icon.svg` is the ink square with an off-white arch, `icon-dark.svg` the off-white square with an ink arch. `favicon.ico` 16 is drawn on its own 16-unit grid (corner 4, legs 2 units wide at x 4–6 and 10–12 from y 8 to 12, arch centred at (8, 8), radii 2 and 4) and its 32px size doubles that grid. `apple-icon.png` 180 and the manifest icons come from the 24-unit outline (DZ-90) |
| Email brand | `packages/email/src/brand.ts` | the one sanctioned place for hexes (clients resolve no CSS variables); mirrored from `globals.css` by test. The logo is a PNG of the outline at 1x and 2x with alt "Sumdoor", because some mail clients show no SVG (DZ-90). Notices use one `NoticeEmail` layout with a plain-text part always; no tracking pixel or rewritten link; the footer carries the one-click unsubscribe and 'Manage notifications', and a security or legal notice says instead that it cannot be turned off; amounts in Geist Mono only in `full` mode; no product news or tips (ADR 0019 D7–D8) |
| Push copy | the `push` namespace in `packages/i18n`, one file per lane, rendered by the API in the User's copy locale and carried in the encrypted payload (the service worker holds no catalogue) | fixed title and body per type, never an amount or a name; en-GB until B35 (ADR 0019 D10, DZ-86) |
| CLI banner | `packages/cli/src/ui/banner.ts` | the plain word `sumdoor` in the terminal's default colour; no banner when `--json` or no TTY (DZ-90) |
| Merchant / Institution logos | `LogoImg {src, name, size ≤ 128}` | plain `<img loading="lazy" referrerpolicy="origin">`, never `next/image`; the source follows ADR 0007 D5's order as amended by DZ-75 — takedown → monogram; the Space's own override through a signed `vault` URL; `media` with `?v={logo_etag}`; Plaid `provider_logo_url` on Plaid rows; Brandfetch browser hotlink by domain with `fallback/404`; monogram (two initials on `--muted`); never on `/login`, `/verify`, `/oauth/authorize` |
| `/design-system` gallery + Storybook | `apps/dashboard/src/app/[locale]/(app)/design-system`; one Storybook story per primitive in `packages/ui` | every role with its measured contrast, every primitive, `StatusChip` variant, chart and state in both themes, `Amount` in GBP, EUR, USD and JPY; axe runs on it (`design-system.spec.ts`); open outside production and to Platform Admins in production |

### 6.1 Brand usage rules (B06/S2, DZ-90)

- **Ink only, never recoloured.** The mark, wordmark and lockup paint strictly with `--foreground` and `--background` (in light: `#121212` and `#ffffff`; in dark: `#fafafa` and `#0d0d0d`). Never apply brand tints, gradients, drop shadows or status hues.
- **Minimum size.** Never render the mark smaller than `16px` (`BRAND_RULES.minMarkPx`). The lockup uses a `24px` mark, `8px` gap and `22px` lowercase `"sumdoor"` wordmark cropped to `24px` height.
- **Clear space.** Keep at least half the mark height (`0.5 × h`, e.g. `12px` around a `24px` mark) unobstructed on all four sides.
- **Accessibility.** Standalone `Mark` and `Wordmark` set `role="img"` with `aria-label="Sumdoor"`; inside `Lockup`, `Mark` sets `aria-hidden="true"` beside the visible `"sumdoor"` text.
- **Email and CLI.** Emails embed the outlined 1x (`24×24`) and 2x (`48×48`) PNG mark from `packages/email/src/brand.ts` with `alt="Sumdoor"`, because mail clients drop SVG. The CLI prints plain `"sumdoor"` in the terminal default colour on interactive TTYs and prints nothing when `--json` is set or stdout is not a TTY.

## 7. Signature views (acceptance contracts; pasted into the owning briefs)

Rows 1–7 are the seven signature views of the final revision §7 with the owner's decisions applied: Google Maps in 2D (D33, R7), Geist Mono numerals (D51) and the custom Sankey (D41). Row 8 is the chat-first home (D32, composed by DZ-74), which replaces the overview hero as the landing page. Row 9 is Budgets (DZ-73, ADR 0017).

Shared contract: §1–§5 apply; every view ships `empty`, `partial`, `not_available` renders; every view's key map is in its kbd footer; every view renders its door's JSON (P8); every PR touching one carries light + dark × 1440 + 390 screenshots (D64).

| # | View · route · block | Contract |
|---|---|---|
| 1 | **Sankey** · `/flow` · B15 | Custom `d3-sankey` layout behind `SankeyProps {nodes, links, period, basis, mask}` (D41). Fixed columns Income (incl. "From savings/credit", "Refunds" when non-zero) → Essential · Discretionary · Fees & interest · Savings & investing · Debt principal · Kept in accounts → Categories → top merchants (tail → "Other"). I3b holds, so left and right totals match; "Kept in accounts" tooltip explains surplus; same-class moves and `cc_payment` never appear; "implied FX cost (est.)" is its own fee node; links are netted per Account-class pair before layout, so a transfer cycle never reaches the renderer (R11). Hover = adjacency focus (others 25%) with amount, share, Δ vs previous period. Click node = drill (re-layout, breadcrumb); click link = pre-filtered transaction sheet. Period scrubber month / quarter / year / custom; accrual ↔ cash toggle (`basis`); keys `[` `]` period, Tab / arrows walk nodes, Enter drills, Esc back, `m` masks amounts. Empty: §4.1 (`no_data`, or `none_yet` "No money moved in this period." with Choose another period); no sample toggle (DZ-77). Partial banner "2 of 5 accounts synced" / "History before <date> is incomplete". Door `reports_sankey(from, to, basis)`. |
| 2 | **Bills calendar** · `/calendar` · B20 | Month grid of whole weeks (seven columns from the locale's first weekday, 45px rows, today ring) + right agenda "Next 30 days" with a running projected balance per paying current Account and a `may_not_be_covered` warning chip when the bills due before the next income exceed it ([R11](https://github.com/comonadhq/sumdoor/blob/research/community-wishlists/docs/research/community-wishlists.md)). Chips: 16px logo + amount, tone by flow type; expected (hollow) / paid (filled) / overdue (`danger` word; stays in remaining committed spend) / missed (dashed) / skipped (muted, struck through) / invoice-due (outlined, paperclip) / card-due / loan-day. A chip whose state shows only by its edge or fill (expected, paid, missed) passes 3:1 against its surface, or also shows its word (DZ-90; §3 *State cues*). Only confirmed series (or mature ones when detection is `auto`) reach the grid; a suggestion never does. Standing orders (`importance = transfer`) muted and left out of the committed-spend total. Click chip = series sheet (cadence, match rule, next date, history sparkline with `amount_changed` / `account_changed` markers, linked Transactions, confirm / mute / skip this occurrence / edit). Drag chip to another day = edit day rule. Week view for dense months. Suggestions tab lists detected series awaiting confirmation with a 3-dot evidence timeline, Confirm / Dismiss (a dismissal is remembered and never re-proposed) and the detection off switch; suggestions raise no notification by default. Keys `t` today, arrows move day, `j` `k` agenda, `c` confirm, `x` mute. Empty: §4.1 (`none_yet` "No bills on the calendar yet. Confirm a suggested recurring payment to add it." with Review suggestions); the Suggestions tab states that detection needs ~60 days of history. Doors `recurring_calendar(from, to)`, `recurring_upcoming(days)`. |
| 3 | **Trips map** · `/trips` · B28 | Google Maps in 2D (D33) via `@vis.gl/react-google-maps` in a `'use client'` island loaded with `next/dynamic` (`ssr: false`); not `@react-google-maps/api`, which is stale and has no `AdvancedMarker` ([R7](https://github.com/comonadhq/sumdoor/blob/research/google-maps-trips-and-recharts-ssr/docs/research/google-maps-trips-and-recharts-ssr.md)). A vector Map ID holds a light and a dark monochrome cloud style; the map is re-created on theme change (`colorScheme` is set only at initialisation). Whole-world 2D Mercator map (`minZoom` ≈ 1, restricted bounds); no globe: Google's 2D map is Mercator only, and its 3D Maps has no Data layer, clustering or dark mode, so a globe is out of scope. Choropleth of spend per country on Google's `COUNTRY` boundaries layer (data-driven styling keyed by place ID; covers microstates such as Singapore and Malta), fill ramp from `charts/palette.ts`; fallback the Data layer over Natural Earth 50m keyed on `ISO_A2_EH`; the B28/S5 visual spike after T7 picks one. Merchant `AdvancedMarker`s clustered by `@googlemaps/markerclusterer`. Cost ≈ £0 (10,000 free map loads a month; quotas, not budgets, cap spend). Left rail lists Trips (dates, countries, total, FX fees or "Not available" when `original_*` is absent). Hover country = amount + count; click = filter rail + pan; click Trip = day timeline with drill. Manual Trip form; merge / split. Keys `+` `-` zoom, arrows pan, Enter selects rail row. Empty: flat outline + §4.1's "No foreign spend found." with Find trips (`trips_detect`). Doors `trips_list`, `reports_country_breakdown`. |
| 4 | **Payoff planner** · `/debts` · B22b (v0) → B26 | Left: debts table (balance by bucket, rate quote as the issuer printed it with the derived DPR on hover, min payment, due date, statement cycle observed / projected badge, card state transactor / revolving, persistent-debt indicator, repayment type). Right: monthly budget slider + strategy (avalanche / snowball / custom drag order; income-contingent loans shown but unticked) → stacked area of balances to zero; headline "Debt-free by <month>, £X interest saved vs minimums" (`NumberFlow`); per-debt schedule accordion incl. trailing-interest cycle and ERC allowance usage; "+£50" ghost line on hover. Card detail: statement timeline, the state machine explained in one sentence, current-cycle interest forecast per bucket. Partial: "Rate unknown — enter it as printed (e.g. 1.74%/month)" inline editable. Keys `↑` `↓` budget by £10, `1` `2` `3` strategy. Doors `debts_payoff_plan(strategy, extra_monthly)`, `debts_interest_forecast`. |
| 5 | **Net worth** · `/accounts` header + Home `net_worth` Widget (DZ-74: compact headline + Δ chip + 1Y sparkline from `reports_net_worth({ range: '1Y' })`; tap → `/accounts`) · B23 | `NumberFlow` headline + Δ chip; stacked area assets vs liabilities (`--liability` hatch; `--hatch` before `history_complete_from`); ranges 1M 3M 1Y All; decomposition strip (flows / market / FX / adjustments); Accounts grouped by Institution and Wallet with sparkline, last-synced pill, consent / Test-status countdown; inline manual valuation; base-currency vs constant-rate toggle; hover crosshair shows per-day composition; stale Accounts greyed with a warning dot. Door `reports_net_worth(range)`. |
| 6 | **Reconcile & merge** · `/transactions?view=review` · B21 | Queue of suggestion cards: duplicates, Transfer pairs, pending → posted with changed amount (`splits_stale`), receipt matches, suggested recurring series (Confirm / Dismiss, remembered), `needs_review` currency rows, relink-merge summary ("Reconnected Monzo: 412 rows matched automatically, 3 need you"). Each card shows both rows side by side with plain-word evidence ("same amount, 1 day apart, merchant 0.92 similar") and actions Merge / Link / Dismiss / Not a transfer (no action deletes a row or a Transfer leg, R11); merge preview highlights surviving fields and shows loser values (I20). Bulk via shift-select + bottom bar. Keys `j` `k`, `m` merge, `l` link, `d` dismiss, `u` undo. Empty: "Everything reconciled" + last-run time. Doors `duplicates_find`, `duplicates_merge` (confirm token), `transfers_link_pair`. |
| 7 | **Transactions table + sheet** · `/transactions` · B09 | The `tables/core` kit (virtualised 45px rows; `use-table-settings` keeps each table's column visibility, width and order in one cookie keyed by table id, written debounced so a resize is not a write per pixel; sticky header and leading columns; drag-to-reorder and resizable columns; URL-param sheets; filter chips) with filters Account / currency / country / Merchant / flow type / kind / transfer / duplicate / recurring / pending / synthetic / Import batch; inline Merchant and Category pickers; row shows logo, Nice name, raw descriptor on hover, pending badge, transfer glyph with kind, trip chip, synthetic glyph, locked-field dot. Sheet: Geist Mono amount + original currency + implied FX cost when a Transfer, Category / flow type, Merchant picker (search, submit new), transfer-link row, split editor (Σ guard, stale banner), recurring toggle with "AI found N similar", Attachments drop-zone with line items, notes, kbd footer. Bulk bar: Category, Tags, mark transfer, merge, exclude, export. Doors `transactions_list\|get\|update\|update_bulk\|split\|exclude\|mark_transfer\|attach`. |
| 8 | **Chat-first home** · `/` (Home, `(sidebar)/page.tsx`) · B06 placeholder → B24 (D32, DZ-74) | Home makes no model call until the owner sends. `AssistantInput` (Sonnet-class via AI Gateway; tools = the Doors, in-process; D36) sits at the top from `md` and is pinned to the bottom below `md`, with ≤ 4 deterministic Starter prompts. Below it, the Attention strip renders only when something makes figures wrong — Connections in `needs_reauth` or `expired` or with consent ending ≤ 14 d (`connections_status.attention`) and the `affectsFigures` count of `duplicates_summary` (B21/S9) — never suggestions. Widgets are cards on the 12-column `metrics-grid`, each at a fixed height in its own Suspense boundary, rendering its Door's server-prefetched `Read<T>`: `safe_to_spend` (4, `budgets_safe_to_spend`) · `upcoming_bills` (8, `recurring_upcoming {days: 14}`, ≤ 5 rows) · `money_flow` (8, `reports_sankey`, last complete month, with a This-month switch) · `net_worth` (4, `reports_net_worth {range: '1Y'}`); cash flow, spending and month on month are optional Widgets. Widgets register in `components/widgets/registry.ts` (`{id, block, minSize}`), so B15, B20, B22 and B23 add one without touching the page; a slot whose block has not landed renders `not_available`. Customise: drag, or Move up / Move down; the layout lives in cookie `sumdoor_home_layout`, a display preference with an opt-out in Settings › Privacy (DZ-81). Conversation at `/?chat=<id>`: inline Widget renders labelled 'as of <time>', Undo on executed write cards, and an Approval card (effect sentence, Approve / Cancel, one primary button) for every write that waits on a click. Phone (390): full-screen conversation with the input pinned to the bottom; `money_flow` as a band bar. New Space: the get-started panel (`get_started` Widget, DZ-77) — Import a CSV (primary), Connect a bank only with a usable Provider route (I21, DZ-84), Connect an AI client — plus the Sample preview (B24/S10): a 'Sample' StatusChip on each Widget and the input disabled. B06 ships the input disabled ("Assistant lands in B24") above three slots. The Assistant acts only through Doors, takes amounts only from tool results and converts only through `fx_rates_convert`, repeats a `partial` reason before any figure, and links answers with `#txn:` / `#merchant:` / `#series:` deep links; proactive proposals are W5 (B33), from detectors only. Keys `/` focus input, Enter send, Shift+Enter new line, Esc close the conversation, `m` mask amounts. Budgets: CLS < 0.1 (gated in CI), LCP ≤ 2.5 s, INP ≤ 200 ms. |
| 9 | **Budgets** · `/budgets` · B22 (DZ-73, ADR 0017) | One pool header per currency, sorted by base value: native and base amounts; the Hold with 'Held for <month>'; StatusChips 'Assigned too much', 'Overdrawn at start' and 'Conversion due £X → EUR' (colour + word). Envelope table with assigned / activity / available in Geist Mono tabular figures: converted rows labelled 'converted'; Card payment rows showing '£X of £Y set aside'; an Unbudgeted row per currency; each row's next bill from B20. Activity drawer listing every movement and the derived card funding. Assign sheet that fills same-currency targets first and converts only on request. Budget Account join sheet with an opening-balance field when the balance is `not_available`. The shared `empty` / `partial` / `not_available` renders (§4, §4.1); Safe to spend never renders 0 for a missing value. Doors `budgets_status`, `budgets_list`, `budgets_safe_to_spend`, `budgets_assign`, `budgets_move`, `budgets_hold`, `budgets_accounts_set`. |

## 8. Do / don't

| Do | Don't |
|---|---|
| consume a role token (`bg-card`, `text-muted-foreground`, `text-inflow`, `fill-band-fees`) | write a hex or a raw palette class in a component |
| Geist Mono tabular for every figure | proportional or serif digits anywhere money is read |
| `StatusChip` with a word | a coloured dot, cell or amount without a word |
| "Not available" / "Partial" chips and hatched regions | `0`, `—`, an empty cell or a silently shorter series |
| 6px radius on controls (4px on the 16px checkbox, a circle for the radio; DZ-90), square tables | pill buttons, rounded table cells, card shadows |
| `LogoImg` (plain `<img>`) | `next/image` for a merchant or institution logo |
| `Sheet` for detail, `Dialog` for confirms, `Popover` for row actions | a full-page navigation for a short form |
| one primary button per view | two solid buttons on one screen |
| catalogue keys in `packages/i18n` (ICU, en-GB source; ADR 0023 D3): one key per whole sentence, values only as placeholders, ICU `plural`, names from `Intl.DisplayNames`, amounts as `Amount` rich elements, room for text 35 % longer | literals in JSX or user-facing props; sentences built from fragments; `count === 1 ?` plurals; an injected word that inflects; text in images; any word on the glossary's forbidden list (`team`, `workspace`, `internal`, `member`, …) in copy |

## 9. Gates and how to run them

| Gate | Location | Command | Fails when |
|---|---|---|---|
| Token mirror | `packages/ui/src/styles/tokens.test.ts` over `tokens.ts` | `bun test` in `packages/ui` | a light token has no dark twin or vice versa; a `--band-*` / status token missing in either theme; `tokens.ts` names the line and column of a token outside the four token blocks, a token marked `!important` and an app stylesheet that sets a token (DS-36) |
| Classes build | `packages/ui/src/styles/classes.test.ts` | same | a class that a component names in `className`, `cn` or `cva` builds no CSS, such as a stock radius, shadow or colour that `globals.css` turns off (DS-35); a `var(--x)` or `(--x)` that names no token of `globals.css`, no variable the file sets and no UI SDK (`--anchor-*`, `--available-*`, `--transform-origin`, `--drawer-*`, `--dialog-*`, `--toast-*`) or `--tw-*` variable; `rounded-sm` outside the checkbox and the switch thumb (DZ-90 (5)) |
| UI SDK | `tooling/lint/ui-sdk.ts`, `tooling/lint/ui-sdk.test.ts` over manifests, `packages/ui/src`, `apps/dashboard/src`, `apps/website/src` and `globals.css` | `bun test` in `tooling` | any `radix-ui`, `@radix-ui/*`, `cmdk`, `sonner` or `tw-animate-css` dependency or import; any interactive component in `packages/ui/src/components/` without `@ui-sdk/react` or `@ui-sdk/core`; any bare `<button>`, `<select>`, `<textarea>`, `<dialog>`, `<label>` or non-hidden `<input>`; any `asChild` prop; any hand-rolled ARIA widget `role`; missing or misordered `@layer ui-sdk;` or imported `@ui-sdk/core/web.css` (DZ-101, ADR 0029) |
| Contrast pairs | `packages/ui/src/styles/contrast.test.ts` over `pairs.ts` | same | a declared text pair < 4.5:1, large / non-text < 3:1 (alpha composited); a status ink on its own wash below AA; `--inflow` on `--background`, `--card` or `--positive-soft` below AA in either theme |
| Band separation | same, `SEPARATION_PAIRS` | same | any two `--band-*` hues closer than the floor in OKLab, 0.065 (`SEPARATION_FLOOR`). B06/S1 set it below the nearest pair, dark income and savings at 0.0695 (DZ-90, DS-37) |
| Raw palette | `packages/ui/src/lib/raw-palette.test.ts` over `packages/ui/src`, `apps/dashboard/src`, `apps/website/src` | `bun test` in `packages/ui` | a hex, a colour function (`rgb(`, `hsl(`, `hwb(`, `lab(`, `lch(`, `oklab(`, `oklch(`, `color(`) a CSS named colour in a class value, a style or a colour declaration (`bg-[tomato]`, `color: rebeccapurple`), or a stock Tailwind colour class (`bg-red-500`, `text-white`) outside `globals.css`, `charts/palette.ts` and the test files of `packages/ui/src`; `font-serif` or `proportional-nums` anywhere in the three roots, until `Amount` (B06/S1b) names a money element (DS-38) |
| StatusChip word | `packages/ui/src/components/status-chip.test.tsx` + TypeScript | `bun test` | a chip constructed without a word; a status word mapped to two variants |
| Logo hygiene | `tooling/lint/logo-img.test.ts` | `bun run docs:check` | `next/image` or `<Image>` with a merchant / institution logo source; a logo on an auth route |
| Chart twin | `packages/ui/src/charts/charts.test.tsx` | `bun test` in `packages/ui` | a chart exported without `DataTableTwin`, `aria-label` or the reduced-motion branch; a paint outside `charts/palette.ts` |
| Chart islands | `tooling/lint/chart-islands.test.ts`, `packages/ui/src/charts/ssr.test.tsx` | `bun run docs:check`; `bun test` in `packages/ui` | `recharts` or `@vis.gl/react-google-maps` imported from a file without `'use client'`; a `responsive` chart's server HTML without a `.recharts-wrapper` of explicit height (R7) |
| Gallery a11y | `apps/dashboard/e2e/design-system.spec.ts` | lane e2e | axe violations on any primitive, chip, chart or state in either theme |
| Brand assets | `packages/ui/src/brand/*.test.ts`, `packages/email/src/brand.test.ts` | `bun test` | a brand file missing, wrong size or differing between apps; an email hex not mirrored from `globals.css` |
| Icons and Tailwind | `tooling/workspace-deps.test.ts` | `bun run docs:check` | `@radix-ui/react-icons`, `react-icons` or any icon package other than `lucide-react`, or `tailwindcss@3`, in any `package.json` (D24, ADR 0007 D7) |
| Copy literals | `tooling/lint/copy-literals.test.ts` (B06/S4, ADR 0023 D8) | `bun run docs:check` | JSX text, or a `placeholder`, `title`, `aria-label`, `alt` or `label` literal containing letters, in `apps/dashboard/src` or `packages/ui/src` (from B06/S4), `apps/website/src` (from B30/S1) or `packages/email/src` (from B16/S10), outside the allowlist (the gallery, admin pages, `<code>`/`Kbd`, the wordmark) |
| Catalogue | `packages/i18n/src/catalogue.test.ts` (B06/S4; legs added in B35) | `bun test` in `packages/i18n` | a message that does not parse as ICU; an id that is not `<namespace>.<path>`; unsorted keys; a key defined in two lane files; an unused key; from B35 also a released locale missing a key, an argument or tag that differs from en-GB, a plural category of the CLDR category table pinned in `packages/i18n` left out (cardinal for `plural`, ordinal for `selectordinal`; never the host's `Intl`), a stale translation outside `legal.*`, a missing seed label, or a `legal.*` key that is not `counsel_approved` |
| Pseudo-locale sweep | `apps/dashboard/e2e/pseudo-locale.spec.ts` (B35/S2) | lane e2e | a nav route in `en-XA` showing an untransformed string or clipped text |
| Locale smoke | `apps/dashboard/e2e/locale-smoke.spec.ts` (B35, one project per released locale) | lane e2e | sign-in, onboarding, the shell or a notice failing to render in a released copy locale |
| Theme spec | `apps/dashboard/e2e/theme.spec.ts` | lane e2e | `.dark` present on first paint against a light system; toggle does not switch `html.dark` |
| Screens (D64) | `bun run shots --routes <routes>` → `apps/dashboard/e2e/screens/<route>__<theme>__<viewport>.png`; CI job `screenshots`; gate `pr-screenshots` in `check.yml` + `safe-merge.sh` | per PR | a non-draft PR touching `apps/dashboard`, `apps/website`, `apps/docs` or `packages/ui` adds or changes no screenshot and carries no `no-ui-change` reason; a `toHaveScreenshot` baseline drifts beyond threshold |
| Persona review | `persona-review` skill output attached to the PR | per UI PR | an ALLOW / DENY pair missing for owner / other user / scoped token / Platform Admin on a new route |
