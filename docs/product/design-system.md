# Design system — Nech

**What:** the token table (neutral, light and dark), the type / shape / density numbers, the state vocabulary, the chart kit rules, the brand assets, the gates that keep all of it true, and the seven signature views plus the chat-first home (D32), condensed to their contracts. **Why:** the owner's bar is a quiet, dense, keyboard-first interface finished to the standard of the best developer tools (D24, D51), and the product is money — a value that renders as 0 when it is "not available", a status that is a colour without a word, or a chart with no accessible twin is a correctness bug, not a polish item; one spec written once lets three lanes ship screens that look like one product. **How:** tokens are indirection in `packages/ui/src/styles/globals.css` (Tailwind v4 `@theme`, D24), components consume roles never hexes, the gates in §9 run under `bun run test` and the lane e2e, and every UI PR carries screenshots (D64). Design-system S0 is block B06 (W0), before any screen block; the decisions behind this page are ADR 0007.

Domain terms: [`glossary.md`](./glossary.md). Rows these views render: [`domain/model.md`](./domain/model.md). States: [`module-map.md`](./module-map.md).

## 1. Principles

| # | Rule | Enforced by |
|---|---|---|
| P1 | **Neutral first.** Surfaces are warm-neutral light / near-black dark; colour means something (status, flow band, inflow) or is absent. One primary button per view. | raw-palette scan; review |
| P2 | **One system, two modes.** Every token has a light and a dark value; system theme is the default (D51); switching changes surfaces, never layout. | token mirror |
| P3 | **Dense and square.** 6px radii on controls, cards and sheets; tables are square, 45px rows, 1px `--border`; no shadows below `--elevation-sheet`. | tokens; gallery |
| P4 | **Numbers are Geist Mono, tabular.** Every amount, date and count in a column or a hero uses `font-variant-numeric: tabular-nums`; no serif numerals. | `Amount` primitive; raw-palette scan |
| P5 | **A missing value is a word, never 0.** `not available`, `partial`, `pending` are rendered states with the same priority as the figure ([`module-map.md`](./module-map.md) §1). | `Read<T>` type; `MoneyOrNa` / `NumberOrNa`; `StatusChip` |
| P6 | **URL is the state.** Period, filters, open sheet and selected node live in the URL through a nuqs parser module per surface; a view is linkable and the back button works. | parser modules; e2e |
| P7 | **Keyboard everywhere.** Every signature view ships its key map inline (kbd footer); `cmdk` opens with `⌘K`. | gallery; e2e |
| P8 | **Every view renders exactly the JSON its door returns.** The MCP tool, the REST body and the screen share one shape; no view-only aggregation. | `tooling/parity/doors.ts` |
| P9 | **Motion is optional.** `prefers-reduced-motion` turns every transition into a cut; charts never tween on first paint. | `motion` config; e2e |
| P10 | **Logos identify, never endorse.** ≤128px, plain `<img loading="lazy" referrerpolicy="origin">`, monogram fallback, never on auth screens, non-affiliation notice on `/security`. | `LogoImg` component; lint |

## 2. Tokens

Values below are the S0 starting point (warm neutrals); B06 pins the measured values and the gates in §9 read `globals.css`, not this table. Format: Tailwind v4 `@theme` variables consumed as `bg-card`, `text-muted-foreground`, `border-border`, `text-inflow`, `fill-band-essential`; the role groups are ADR 0007 D1's, `--sidebar-*` aliases resolve to these roles, and the `design-system-check` skill walks a PR against this page.

### 2.1 Surfaces, text, borders

| Token | Light | Dark | Role |
|---|---|---|---|
| `--background` | `#FFFFFF` | `#0D0D0D` | page |
| `--foreground` | `#121212` | `#FAFAFA` | body text, primary line |
| `--card` / `--popover` | `#F7F6F3` | `#121212` | cards, sheets, popovers |
| `--card-foreground` | = `--foreground` | = `--foreground` | text on cards |
| `--muted` | `#E8E6E1` | `#1C1C1C` | table header, hover rows, chips |
| `--muted-foreground` | `#616161` | `#8A8A8A` | metadata, secondary text (≥4.5:1 on `--background` and `--card`) |
| `--accent` | `#EFEEEA` | `#1A1A1A` | selected row, kbd |
| `--border` | `#DAD8D2` | `#1F1F1F` | 1px everywhere |
| `--input` | `#E3E1DB` | `#1F1F1F` | input border |
| `--ring` | `#121212` | `#D4D4D4` | focus outline, 2px offset |
| `--primary` / `--primary-foreground` | `#121212` / `#FAFAFA` | `#FAFAFA` / `#121212` | the one solid button |
| `--destructive` / `--destructive-foreground` | `#C53B3B` / `#FFFFFF` | `#FF5C5C` / `#0D0D0D` | destructive actions only; status uses `--danger-*` (§2.2) |
| `--hatch` | `repeating-linear-gradient(45deg, var(--muted) 0 4px, transparent 4px 8px)` | same with dark `--muted` | "before history" regions, liabilities fill |
| `--elevation-sheet` | `0 8px 24px rgb(0 0 0 / 0.08)` | `0 8px 24px rgb(0 0 0 / 0.5)` | sheets, popovers, dialogs; the only shadow in the system |

### 2.2 Status (ink on its soft wash; the word is always present; ADR 0007 D1)

| `StatusChip` variant | `--<v>-ink` light / dark | `--<v>-soft` light / dark | Words (`status.*` keys) |
|---|---|---|---|
| `positive` | `#15803D` / `#4ADE80` | `#ECFDF3` / `#0B2A17` | synced, posted, paid, matched, confirmed, mature, approved, linked, reconciled |
| `warning` | `#B45309` / `#FBBF24` | `#FFF7E6` / `#2E1F05` | needs_review, pending, consent_expiring, test_expiring, early_detection, suggested, partial, stale_splits, late, paid_different, may_not_be_covered |
| `info` | `#1D4ED8` / `#60A5FA` | `#EEF4FF` / `#0B1A33` | syncing, processing, updating, calculating, test |
| `danger` | `#B91C1C` / `#F87171` | `#FEF0F0` / `#2E0B0B` | sync_failed, needs_reauth, expired, missed, overdue, rejected, error, revolving |
| `neutral` | `--muted-foreground` | `--muted` | excluded, muted, tombstoned, disconnected, not_available, not_enabled, draft, archived, retired, manual, synthetic, transactor, skipped, dismissed |

### 2.3 Money and flow

| Token | Light | Dark | Role |
|---|---|---|---|
| `--inflow` | `#15803D` | `#4ADE80` | positive amounts (`+£1,200.00`); outflows use `--foreground`, never red |
| `--transfer` | `--muted-foreground` | same | both legs of a Transfer, the transfer glyph |
| `--pending` | `--muted-foreground` + dashed border | same | pending rows (greyed, D29) |
| `--band-income` | `#2F6F4E` | `#5FB08A` | Sankey income column |
| `--band-essential` | `#3B5B8C` | `#7FA3DB` | Essential regular |
| `--band-discretionary` | `#8C6D3B` | `#D2A86A` | Discretionary irregular |
| `--band-fees` | `#A3423C` | `#E07A74` | Fees & interest (incl. implied FX cost) |
| `--band-savings` | `#3E8C7A` | `#73C2B0` | Savings & investing |
| `--band-debt` | `#6B4C9A` | `#A98BD6` | Debt principal |
| `--band-kept` | `#9A9A94` | `#6B6B66` | Kept in accounts |
| `--band-refunds` | `#5E8C3B` | `#9CCB72` | Refunds (income side) |
| `--data` | `--foreground` | `--foreground` | primary series (net worth, balance) |
| `--chart-1 … --chart-8` | the eight band hues above, in order | same | categorical series; a ninth folds into `--band-kept` (ADR 0007 D1) |
| `--liability` | `--hatch` over `--band-debt` at 35% | same | liabilities area in the net-worth chart |

Chart furniture: `--chart-grid` = `--border`, `--chart-axis` = `--muted-foreground`, `--chart-cursor` = `--muted-foreground`, reference lines dashed `4 4`.

## 3. Type, shape, density

| Property | Value | Note |
|---|---|---|
| Body | Geist Sans 14px / 20px | `--font-sans` |
| Metadata | 11–12px, `--muted-foreground` | timestamps, descriptors, kbd |
| Money hero | `text-4xl` Geist Mono tabular, `NumberFlow` for live values | net worth, debt-free date, safe-to-spend |
| Money in tables | 13px Geist Mono tabular, right-aligned, currency symbol per row's currency, base amount and snapshot date on hover when it differs | `<Amount amountMinor currency mask? sign? />` (B06); `MoneyOrNa` / `NumberOrNa` when the value may be `not_available` |
| Radius | `--radius: 6px` on buttons, inputs, cards, sheets, dialogs, chips; `--radius-table: 0` on tables and table cells (D51) | `rounded-md` = 6px; tables read `--radius-table` |
| Table rows | 45px, virtualised (`tables/core`), sticky header, 1px row border, hover `--accent` | `tables/core` kit (B06; transaction columns B09) |
| Chrome | header 70px; sidebar rail 70px collapsed; content gutter 24px desktop / 16px mobile | dashboard shell (B06) |
| Inputs | `h-9` (36px), 1px `--input`, 6px radius, focus `--ring` 2px | shadcn `Input`, `Select`, `Combobox` |
| Buttons | `h-9` default, `h-8` in tables, `h-7` chips; one `default` per view, rest `outline` / `ghost` | shadcn `Button` |
| Icons | lucide, 16px in rows and buttons, 20px in nav, stroke 1.5 (D24) | no other icon set |
| Spacing | 4px grid; cards padded 16px; sheets 24px; section gap 32px | — |
| Sheet | right, 480px desktop, full-width mobile, 6px radius, `--elevation-sheet` only | URL-param driven |
| Mobile | 390px: tables become card lists keyed on the same row component; charts keep `DataTableTwin` open by default | `pr-screenshots` captures 390 and 1440 |

## 4. State vocabulary and `StatusChip`

Every view and every chart is in exactly one of `loading | updating | partial | not_available | empty | error | ready`; the first two are client states, the rest come from the door's `Read<T>` ([`module-map.md`](./module-map.md) §1).

| State | Render | Never |
|---|---|---|
| `loading` | skeleton of the final layout, same height | a spinner in a table cell |
| `updating` | previous data stays, `info` chip "Updating…", values dimmed 60% | a flash to empty |
| `partial` | data + warning banner naming what is missing ("History before 3 Mar 2025 is incomplete", "2 of 5 accounts synced") + hatched region on time axes | silently shorter series |
| `not_available` | the word "Not available" as a `neutral` chip in the value's place, tooltip with the reason | `0`, `—`, an empty cell |
| `empty` | dotted-grid canvas + one sentence + one action ("Import a CSV or connect a bank"), sample-data toggle where the view has one | a blank card |
| `error` | `danger` chip + retry; the request id in a tooltip | a toast only |

`StatusChip { variant: 'positive' | 'warning' | 'info' | 'danger' | 'neutral', word (required), quiet?, dot?, icon? }` renders the variant's soft wash and ink plus the word from an i18n key (`status.*`); the dot is the variant's ink. Inside a `DataTable` a `neutral` or `positive` chip is `quiet` (word + dot, no wash) so a column of "Posted" is not a column of pills; everywhere else it carries the wash. The variant comes from one map, so one word has one variant on every surface (§2.2, ADR 0007 D4). A chip with no word is a type error, not a review comment.

## 5. Chart kit

| Rule | Detail |
|---|---|
| Island | every chart is a `'use client'` component with a fixed CSS height (no layout shift) and a skeleton until hydration; the twin renders on the server. Recharts 3.x draws no `<svg>` on the server in any sizing mode, `responsive` included (server HTML is only the sized `.recharts-wrapper`), and importing it from a Server Component fails the build ([R7](https://github.com/nech-ai/nech/blob/research/google-maps-trips-and-recharts-ssr/docs/research/google-maps-trips-and-recharts-ssr.md)). Server-side images (email digest, OG cards) therefore need their own SVG path |
| Twin | every chart takes `series` and renders `<DataTableTwin>` (date, value, currency, basis, source) beside it as a `<details>`; the picture is a function of the series (`children: (series) => ReactNode`) so the table and the picture cannot disagree |
| Accessibility | `aria-label` from the door's summary sentence; interactive points are anchors on the drawer URL (one roving Tab stop per chart); `role="img"` is not used |
| Motion | `isAnimationActive={false}` on first paint and under reduced motion; the Sankey morphs only between same-topology periods (200ms crossfade on topology change) |
| Paint | every stroke and fill is `var(--role)` from `charts/palette.ts`; the raw-palette scan reads it |
| Missing | a series with gaps draws a gap, never a 0; `history_complete_from` draws `--hatch` before it; a `partial` chart carries the banner |
| Axes | compact ticks in the viewer's locale ("1.4k", "1,4 Tsd."), unit stated once; full figures in the tooltip and twin |
| Libraries | Recharts 3.x + shadcn `ChartContainer` for lines/areas/bars, with `react-is` pinned to React's exact version; the Sankey is a custom `d3-sankey` component behind `SankeyProps` (D41, Recharts `<Sankey>` as the week-1 fallback), and both receive only a netted, acyclic graph, because Recharts 3.10.1's Sankey overflows the stack on a transfer cycle and `d3-sankey` throws `circular link` ([R11](https://github.com/nech-ai/nech/blob/research/community-wishlists/docs/research/community-wishlists.md)); `@vis.gl/react-google-maps` for the trips map (§7 row 3); `@number-flow/react` for live figures; `motion` 14 |
| Logos in charts | never; merchants in a chart are words, logos appear in the twin and the drill-down table |

## 6. Brand and logos (B06, D61)

| Asset | Where | Rule |
|---|---|---|
| Wordmark + mark (SVG, ink from tokens) | `packages/ui/src/brand/{wordmark,mark,index}.tsx` | consumed by the dashboard, `apps/website` header and footer, the `apps/docs` logo slot, the `packages/email` layout header and the CLI banner; no bronze, no brand colour beyond ink + one accent token |
| Favicon set, OG image, manifest icons | `apps/dashboard/public/{favicon.ico,icon.svg,icon-dark.svg,apple-icon.png}`, `apps/dashboard/src/app/opengraph-image.tsx` (1200×630) | the brand test pins names, sizes and parity with `apps/website` |
| Email brand | `packages/email/src/brand.ts` | the one sanctioned place for hexes (clients resolve no CSS variables); mirrored from `globals.css` by test |
| CLI banner | `packages/cli/src/ui/banner.ts` | monochrome wordmark; no colour when `--json` or no TTY |
| Merchant / Institution logos | `LogoImg {src, name, size ≤ 128}` | plain `<img loading="lazy" referrerpolicy="origin">`, never `next/image`; monogram fallback (two initials on `--muted`); hotlink Plaid / Brandfetch, mirror only own uploads until R4; never on `/login`, `/verify`, `/oauth/authorize` |
| `/design-system` gallery + Storybook | `apps/dashboard/src/app/[locale]/(app)/design-system`; one Storybook story per primitive in `packages/ui` | every role with its measured contrast, every primitive, `StatusChip` variant, chart and state in both themes, `Amount` in GBP, EUR, USD and JPY; axe runs on it (`design-system.spec.ts`); open outside production and to Platform Admins in production |

## 7. Signature views (acceptance contracts; pasted into the owning briefs)

Rows 1–7 are the seven signature views of the final revision §7 with the owner's decisions applied: Google Maps in 2D (D33, R7), Geist Mono numerals (D51) and the custom Sankey (D41). Row 8 is the chat-first home (D32), which replaces the overview hero as the landing page.

Shared contract: §1–§5 apply; every view ships `empty`, `partial`, `not_available` renders; every view's key map is in its kbd footer; every view renders its door's JSON (P8); every PR touching one carries light + dark × 1440 + 390 screenshots (D64).

| # | View · route · block | Contract |
|---|---|---|
| 1 | **Sankey** · `/flow` · B15 | Custom `d3-sankey` layout behind `SankeyProps {nodes, links, period, basis, mask}` (D41). Fixed columns Income (incl. "From savings/credit", "Refunds" when non-zero) → Essential · Discretionary · Fees & interest · Savings & investing · Debt principal · Kept in accounts → Categories → top merchants (tail → "Other"). I3b holds, so left and right totals match; "Kept in accounts" tooltip explains surplus; same-class moves and `cc_payment` never appear; "implied FX cost (est.)" is its own fee node; links are netted per Account-class pair before layout, so a transfer cycle never reaches the renderer (R11). Hover = adjacency focus (others 25%) with amount, share, Δ vs previous period. Click node = drill (re-layout, breadcrumb); click link = pre-filtered transaction sheet. Period scrubber month / quarter / year / custom; accrual ↔ cash toggle (`basis`); keys `[` `]` period, Tab / arrows walk nodes, Enter drills, Esc back, `m` masks amounts. Empty: dotted grid + "Import a CSV or connect a bank" + sample-data toggle. Partial banner "2 of 5 accounts synced" / "History before <date> is incomplete". Door `reports_sankey(from, to, basis)`. |
| 2 | **Bills calendar** · `/calendar` · B20 | Month grid of whole weeks (seven columns from the locale's first weekday, 45px rows, today ring) + right agenda "Next 30 days" with a running projected balance per paying current Account and a `may_not_be_covered` warning chip when the bills due before the next income exceed it ([R11](https://github.com/nech-ai/nech/blob/research/community-wishlists/docs/research/community-wishlists.md)). Chips: 16px logo + amount, tone by flow type; expected (hollow) / paid (filled) / overdue (`danger` word; stays in remaining committed spend) / missed (dashed) / skipped (muted, struck through) / invoice-due (outlined, paperclip) / card-due / loan-day. Only confirmed series (or mature ones when detection is `auto`) reach the grid; a suggestion never does. Standing orders (`importance = transfer`) muted and excluded from the committed-spend total. Click chip = series sheet (cadence, match rule, next date, history sparkline with `amount_changed` / `account_changed` markers, linked Transactions, confirm / mute / skip this occurrence / edit). Drag chip to another day = edit day rule. Week view for dense months. Suggestions tab lists detected series awaiting confirmation with a 3-dot evidence timeline, Confirm / Dismiss (a dismissal is remembered and never re-proposed) and the detection off switch; suggestions raise no notification by default. Keys `t` today, arrows move day, `j` `k` agenda, `c` confirm, `x` mute. Empty: "Detection needs ~60 days of history". Doors `recurring_calendar(from, to)`, `recurring_upcoming(days)`. |
| 3 | **Trips map** · `/trips` · B28 | Google Maps in 2D (D33) via `@vis.gl/react-google-maps` in a `'use client'` island loaded with `next/dynamic` (`ssr: false`); not `@react-google-maps/api`, which is stale and has no `AdvancedMarker` ([R7](https://github.com/nech-ai/nech/blob/research/google-maps-trips-and-recharts-ssr/docs/research/google-maps-trips-and-recharts-ssr.md)). A vector Map ID holds a light and a dark monochrome cloud style; the map is re-created on theme change (`colorScheme` is set only at initialisation). Whole-world 2D Mercator map (`minZoom` ≈ 1, restricted bounds); no globe: Google's 2D map is Mercator only, and its 3D Maps has no Data layer, clustering or dark mode, so a globe is out of scope. Choropleth of spend per country on Google's `COUNTRY` boundaries layer (data-driven styling keyed by place ID; covers microstates such as Singapore and Malta), fill ramp from `charts/palette.ts`; fallback the Data layer over Natural Earth 50m keyed on `ISO_A2_EH`; the B28/S5 visual spike after T7 picks one. Merchant `AdvancedMarker`s clustered by `@googlemaps/markerclusterer`. Cost ≈ £0 (10,000 free map loads a month; quotas, not budgets, cap spend). Left rail lists Trips (dates, countries, total, FX fees or "Not available" when `original_*` is absent). Hover country = amount + count; click = filter rail + pan; click Trip = day timeline with drill. Manual Trip form; merge / split. Keys `+` `-` zoom, arrows pan, Enter selects rail row. Empty: flat outline "No foreign spend found". Doors `trips_list`, `reports_country_breakdown`. |
| 4 | **Payoff planner** · `/debts` · B22b (v0) → B26 | Left: debts table (balance by bucket, rate quote as the issuer printed it with the derived DPR on hover, min payment, due date, statement cycle observed / projected badge, card state transactor / revolving, persistent-debt indicator, repayment type). Right: monthly budget slider + strategy (avalanche / snowball / custom drag order; income-contingent loans shown but unticked) → stacked area of balances to zero; headline "Debt-free by <month>, £X interest saved vs minimums" (`NumberFlow`); per-debt schedule accordion incl. trailing-interest cycle and ERC allowance usage; "+£50" ghost line on hover. Card detail: statement timeline, the state machine explained in one sentence, current-cycle interest forecast per bucket. Partial: "Rate unknown — enter it as printed (e.g. 1.74%/month)" inline editable. Keys `↑` `↓` budget by £10, `1` `2` `3` strategy. Doors `debts_payoff_plan(strategy, extra_monthly)`, `debts_interest_forecast`. |
| 5 | **Net worth** · `/accounts` header + Home widget (default per B23's open question: a widget composed by B24) · B23 | `NumberFlow` headline + Δ chip; stacked area assets vs liabilities (`--liability` hatch; `--hatch` before `history_complete_from`); ranges 1M 3M 1Y All; decomposition strip (flows / market / FX / adjustments); Accounts grouped by Institution and Wallet with sparkline, last-synced pill, consent / Test-status countdown; inline manual valuation; base-currency vs constant-rate toggle; hover crosshair shows per-day composition; stale Accounts greyed with a warning dot. Door `reports_net_worth(range)`. |
| 6 | **Reconcile & merge** · `/transactions?view=review` · B21 | Queue of suggestion cards: duplicates, Transfer pairs, pending → posted with changed amount (`splits_stale`), receipt matches, suggested recurring series (Confirm / Dismiss, remembered), `needs_review` currency rows, relink-merge summary ("Reconnected Monzo: 412 rows matched automatically, 3 need you"). Each card shows both rows side by side with plain-word evidence ("same amount, 1 day apart, merchant 0.92 similar") and actions Merge / Link / Dismiss / Not a transfer (no action deletes a row or a Transfer leg, R11); merge preview highlights surviving fields and shows loser values (I20). Bulk via shift-select + bottom bar. Keys `j` `k`, `m` merge, `l` link, `d` dismiss, `u` undo. Empty: "Everything reconciled" + last-run time. Doors `duplicates_find`, `duplicates_merge` (confirm token), `transfers_link_pair`. |
| 7 | **Transactions table + sheet** · `/transactions` · B09 | The `tables/core` kit (virtualised 45px rows; `use-table-settings` keeps each table's column visibility, width and order in one cookie keyed by table id, written debounced so a resize is not a write per pixel; sticky header and leading columns; drag-to-reorder and resizable columns; URL-param sheets; filter chips) with filters Account / currency / country / Merchant / flow type / kind / transfer / duplicate / recurring / pending / synthetic / Import batch; inline Merchant and Category pickers; row shows logo, Nice name, raw descriptor on hover, pending badge, transfer glyph with kind, trip chip, synthetic glyph, locked-field dot. Sheet: Geist Mono amount + original currency + implied FX cost when a Transfer, Category / flow type, Merchant picker (search, submit new), transfer-link row, split editor (Σ guard, stale banner), recurring toggle with "AI found N similar", Attachments drop-zone with line items, notes, kbd footer. Bulk bar: Category, Tags, mark transfer, merge, exclude, export. Doors `transactions_list|get|update|update_bulk|split|exclude|mark_transfer|attach`. |
| 8 | **Chat-first home** · `/` (Home, `(sidebar)/page.tsx`) · B06 placeholder → B24 (D32) | Landing = `AssistantInput` (Sonnet-class via AI Gateway; tools = the MCP server in-process; D36) above a widget grid: net worth (view 5 compact), Sankey mini (view 1, current month), upcoming bills strip (view 2, 14 days), safe to spend (B22), review-queue count (view 6), connection health ([`module-map.md`](./module-map.md) §2). Widgets are cards on a 12-column `metrics-grid`, each with a column span, reordered by drag and drop with the order kept as a UI preference, and register in `components/widgets/registry.ts` (`{id, block, minSize}`), so B15, B20, B22 and B23 add one without touching the page; a slot whose block has not landed renders `not_available`. B06 ships the input disabled ("Assistant lands in B24") above three slots. The Assistant acts only through Doors, confirms merges and deletes with the same confirm token, never invents FX, repeats a `partial` reason before any figure, and links answers with `#txn:` / `#merchant:` / `#series:` deep links; `m` masks amounts; proactive proposals are W5 (B33) behind approval. Empty: the Assistant's first message offers Import a CSV / connect a bank / connect an agent. Prototype P3 and grilling G2 settle composition before B24. |

## 8. Do / don't

| Do | Don't |
|---|---|
| consume a role token (`bg-card`, `text-muted-foreground`, `text-inflow`, `fill-band-fees`) | write a hex or a raw palette class in a component |
| Geist Mono tabular for every figure | proportional or serif digits anywhere money is read |
| `StatusChip` with a word | a coloured dot, cell or amount without a word |
| "Not available" / "Partial" chips and hatched regions | `0`, `—`, an empty cell or a silently shorter series |
| 6px radius on controls, square tables | pill buttons, rounded table cells, card shadows |
| `LogoImg` (plain `<img>`) | `next/image` for a merchant or institution logo |
| `Sheet` for detail, `Dialog` for confirms, `Popover` for row actions | a full-page navigation for a short form |
| one primary button per view | two solid buttons on one screen |
| en-GB copy through keyed strings | literals in JSX; any word on the glossary's forbidden list (`team`, `workspace`, `internal`, `member`, …) in copy |

## 9. Gates and how to run them

| Gate | Location | Command | Fails when |
|---|---|---|---|
| Token mirror | `packages/ui/src/styles/tokens.test.ts` | `bun test` in `packages/ui` | a light token has no dark twin or vice versa; a `--band-*` / status token missing in either theme |
| Contrast pairs | `packages/ui/src/styles/contrast.test.ts` over `pairs.ts` | same | a declared text pair < 4.5:1, large / non-text < 3:1 (alpha composited); a status ink on its own wash below AA; `--inflow` on `--background` / `--card` below AA in either theme |
| Band separation | same, `SEPARATION_PAIRS` | same | any two `--band-*` hues closer than the JND floor in OKLab, or `--inflow` indistinguishable from `--positive-ink` on `--positive-soft` |
| Raw palette | `packages/ui/src/styles/raw-palette.test.ts` over `packages/ui/src`, `apps/dashboard/src`, `apps/website/src` | `bun test` in each | a hex, `hsl(`, `oklch(` or a raw Tailwind colour class (`bg-red-500`) outside `globals.css` and `charts/palette.ts`; a `font-serif` or non-tabular class on a money element |
| StatusChip word | `packages/ui/src/components/status-chip.test.tsx` + TypeScript | `bun test` | a chip constructed without a word; a status word mapped to two variants |
| Logo hygiene | `tooling/lint/logo-img.test.ts` | `bun run docs:check` | `next/image` or `<Image>` with a merchant / institution logo source; a logo on an auth route |
| Chart twin | `packages/ui/src/charts/charts.test.tsx` | `bun test` in `packages/ui` | a chart exported without `DataTableTwin`, `aria-label` or the reduced-motion branch; a paint outside `charts/palette.ts` |
| Chart islands | `tooling/lint/chart-islands.test.ts`, `packages/ui/src/charts/ssr.test.tsx` | `bun run docs:check`; `bun test` in `packages/ui` | `recharts` or `@vis.gl/react-google-maps` imported from a file without `'use client'`; a `responsive` chart's server HTML without a `.recharts-wrapper` of explicit height (R7) |
| Gallery a11y | `apps/dashboard/e2e/design-system.spec.ts` | lane e2e | axe violations on any primitive, chip, chart or state in either theme |
| Brand assets | `packages/ui/src/brand/*.test.ts`, `packages/email/src/brand.test.ts` | `bun test` | a brand file missing, wrong size or differing between apps; an email hex not mirrored from `globals.css` |
| Icons and Tailwind | `tooling/workspace-deps.test.ts` | `bun run docs:check` | `@radix-ui/react-icons`, `react-icons` or any icon package other than `lucide-react`, or `tailwindcss@3`, in any `package.json` (D24, ADR 0007 D7) |
| Theme spec | `apps/dashboard/e2e/theme.spec.ts` | lane e2e | `.dark` present on first paint against a light system; toggle does not switch `html.dark` |
| Screens (D64) | `bun run shots --routes <routes>` → `apps/dashboard/e2e/screens/<route>__<theme>__<viewport>.png`; CI job `screenshots`; gate `pr-screenshots` in `check.yml` + `safe-merge.sh` | per PR | a non-draft PR touching `apps/dashboard`, `apps/website`, `apps/docs` or `packages/ui` adds or changes no screenshot and carries no `no-ui-change` reason; a `toHaveScreenshot` baseline drifts beyond threshold |
| Persona review | `persona-review` skill output attached to the PR | per UI PR | an ALLOW / DENY pair missing for owner / other user / scoped token / Platform Admin on a new route |
