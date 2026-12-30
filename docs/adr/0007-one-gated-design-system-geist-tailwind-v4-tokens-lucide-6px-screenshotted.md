# 0007 — Sumdoor is drawn on one gated design system: Geist for words and Geist Mono tabular figures for money, Tailwind v4-native neutral tokens mirrored light and dark with the system theme as default, lucide icons, 6px radii on controls, cards and sheets and square 45px tables; a missing value renders as a word, never 0; logos are plain `<img>`; the brand is drawn once in B06; every UI PR carries screenshots

- **Status:** Proposed · lands B06 (§D8's gate and PR template B03; §D8's `screenshots` CI job B04)
- **Date:** 2026-10-08
- **Deciders:** Alex (owner)
- **Implements:** D24, D51, D61, D64; binding correction "logos rendered as plain `<img loading=lazy referrerpolicy=origin>` (never `next/image`)"; the final revision §7 shared contract (state vocabulary, chart twin, reduced motion) wherever D51 does not override it; wayfinder P4
- **Amends:** none
- **Amended by:** 0029 — every interactive UI primitive runs on UI SDK (`@ui-sdk/react` and `@ui-sdk/core`), `globals.css` declares `@layer ui-sdk;` without `tw-animate-css`, and `tooling/lint/ui-sdk.test.ts` gates UI SDK compliance
- **Amended:** 2026-10-08 by DZ-70/DZ-72 — Context evidence restated as Sumdoor's requirements; D2, D5, D6 and the Alternatives are stated in Sumdoor's own terms; no design value changed; 2026-10-08 by DZ-75 — D5 Merchant logo order and sources
- **Amended:** 2026-10-24 by DZ-90 — DZ-90 settles P4 (#166). The radius row of §D3 gives the switch thumb and the 16px checkbox 4px corners and the radio a circle. The controls row of §D3 adds the inset focus ring. The brand of §D6 is ink only with no accent role, and it uses the wordmark and the mark that DZ-90 settled. So the header `Needs` is answered and leaves the header. The three P4 open questions are settled, and three rejected options join the Alternatives.
- **Builds on:** 0001 (every name, asset and line of copy is Sumdoor's own), 0003 D2 (`minorUnits()` numbers are what `Amount` formats), 0012 D5 (one locale of copy, per-User formatting)
- **Landed:** in part · B06 — §D1 (B06/S1: the four token blocks of `packages/ui/src/styles/globals.css` in both themes, and `next-themes` on the system theme; B06/S2: `packages/email/src/brand.ts` mirrored from `globals.css`); §D2 (B06/S1: Geist and Geist Mono from the `geist` package, and the lucide map `icons.tsx`; B06/S1b: `Amount` with exact minor-unit formatting, signs and masking); §D3 (B06/S1: the radii, the density tokens and the base components on the roles; B06/S1b: `Kbd`; B06/S4: 70px collapsible sidebar rail, 70px scroll-hiding header, mobile sheet menu, cmdk command palette, global sheets provider, user menu, notification centre shell, settings skeleton and `(public)` auth restyle; B06/S4b: square 45px virtualised `DataTable` kit with `use-table-settings` cookie persistence, sticky leading columns, pointer/keyboard column reorder, horizontal column scroll and bottom bulk bar); §D4 (B06/S1b: `Read<T>`, `ReadValue`, `StatusChip` and `EmptyState`; B06/S3: `ChartShell`, `BandBarChart`, `DataTableTwin` and `charts/palette.ts`; B23/S3 (#788): the Net worth chart and table show the same dated amounts and gaps on Accounts and Home); §D5 (B06/S1b: `LogoImg` plain `<img>` with monogram fallback and `tooling/lint/logo-img.ts`); §D6 (B06/S2: `Mark`, `Wordmark`, `Lockup`, light/dark favicons, 1200×630 `opengraph-image.tsx`, website header/footer, email layout header, CLI banner and `design-system.md` §6.1); §D7 in part (B06/S1: the token mirror, contrast, separation and raw-palette gates; B06/S1b: `status-chip.test.tsx`, `status-chip.test-d.ts` and `tooling/lint/logo-img.test.ts`; B06/S2: `brand.test.ts`, `logo.test.tsx`, `packages/email/src/brand.test.ts` and `packages/cli/src/brand.test.ts`; B06/S3: `/design-system` gallery with `token-set-diff.test.tsx`, `charts.test.tsx`, `ssr.test.tsx`, `tooling/lint/chart-islands.test.ts`, `design-gallery.spec.ts` with axe in both themes, `theme.spec.ts`, and Storybook 9 in `packages/ui`; B06/S4: `shell.spec.ts` with axe in both themes and persona isolation, `tooling/lint/copy-literals.test.ts`; B06/S4b: `tables.spec.ts` with 10,000-row virtualisation, cookie persistence, sticky columns, drag-click separation, bulk bar and axe); still to land: `workspace-deps.test.ts` of §D7 (B03/S2); §D8 (B06/S6 with B03 and B04)
- **Context:** — (design system; consumed by every UI-bearing context: Platform for the shell and brand, Insights for the chart kit, Access for onboarding, and every screen block from B08 on)

## Context

**What:** the colour, type, icon, shape, density and state vocabulary every Sumdoor screen, chart, email and CLI banner is drawn with; the brand set; and the gates and screenshots that keep all of it true. **Why:** the owner's bar is Vercel / Linear fidelity (D24, D51) delivered by three lanes of agent sessions (D53), and the product is money — an amount in a proportional serif, a "£0.00" that means "not available", a status that is only a colour or a chart with no accessible twin is a correctness defect, not polish; and a system settled after the first screens would have to re-skin every one of them. **How:** one Tailwind v4 token file of roles, Geist and Geist Mono, lucide, 6px controls and square tables, a state vocabulary that renders missing values as words, a brand drawn once in B06, a gate recipe that holds Sumdoor's values, and D64's screenshots on every UI PR.

Requirements this ADR answers:

| Requirement | Source | Answered in |
|---|---|---|
| Colours are roles in one Tailwind v4 file, chart colours included; no `tailwind.config.ts`, no HSL triplets, no hex in a component | D24; a value in a component cannot be re-themed or contrast-checked | §D1, §D7 |
| No serif and no proportional figures on money; Geist Sans for words, Geist Mono tabular for figures | D51; a proportional amount misaligns a mixed-currency column, a serif hero reads as decoration | §D2 |
| One icon vocabulary | D24; several icon sets drift in stroke, size and metaphor | §D2 |
| Tables dense and square: 45px virtual rows and 45px skeleton rows | D51 | §D3 |
| Logos are a plain `<img>` with a monogram fallback; no image optimiser proxies a third-party mark | binding correction on logos; R4; DZ-75 | §D5 |
| The gate recipe: one token file, a mirror test, contrast over `pairs.ts` (text 4.5:1, non-text 3:1), OKLab separation pairs, a raw-palette scan over three roots, a `StatusChip` that cannot be built without its word, a `/design-system` gallery with axe, `defaultTheme="system"`, radius 6px on controls | D24's gate list, D51 | §D7 |
| Sumdoor has no UI yet; `docs/product/design-system.md` holds the S0 starting values, the state vocabulary, the chart kit and the eight view contracts; B06 owns the tokens and the shell | `docs/product/design-system.md` §2–§9; `docs/product/blocks/B06.md` | this record decides; `design-system.md` carries the numbers; B06/S1 pins the measured values |

Decision sentences (plan): D24 "Design system: Geist + Geist Mono, Tailwind v4-native tokens, lucide icons; design-system S0 block (tokens, gates: token-mirror/contrast/raw-palette/StatusChip, `/design-system` gallery + axe) before any screen block"; D51 "6px radii on controls/cards/sheets, square dense tables (45px rows), system theme default, amounts in Geist Mono tabular figures (no serif numerals); Geist Sans body"; D61 "Brand identity (wordmark, mark, favicon, OG image) produced in design-system S0 (B06), consumed by dashboard, website, emails, CLI banner"; D64 "Screenshots on every PR — mechanised, not a checklist".

## Decisions

### D1 — One token file, Tailwind v4-native, neutral, mirrored in both themes, following the system

Implements D24 and D51. `packages/ui/src/styles/globals.css` is the only file that declares a colour: `@import "tailwindcss"`, `@custom-variant dark (&:where(.dark, .dark *))`, role values in `:root` and `.dark`, and `@theme inline` mapping them to utilities (`bg-card`, `text-muted-foreground`, `border-border`, `text-inflow`, `fill-band-fees`). There is no `tailwind.config.ts`; `tailwindcss-animate` becomes `tw-animate-css`. Components consume roles, never values.

| Group | Roles | Rule |
|---|---|---|
| Surfaces and text | `--background`, `--foreground`, `--card`, `--popover`, `--muted`, `--muted-foreground`, `--accent`, `--border`, `--input`, `--ring`, `--sidebar-*` | warm-neutral paper and near-black ink in light, near-black and off-white in dark (starting values `design-system.md` §2); `--muted-foreground` ≥ 4.5:1 on `--background` and `--card` |
| Action | `--primary` / `--primary-foreground`, `--destructive` / `--destructive-foreground` | one solid primary per view; destructive only on destructive actions |
| Status | `--positive`, `--warning`, `--info`, `--danger`, `--neutral`, each with `-ink` and `-soft` | painted only by `StatusChip` with a word (§D4) |
| Money and flow | `--inflow`, `--transfer`, `--pending`, `--band-{income,essential,discretionary,fees,savings,debt,kept,refunds}`, `--data`, `--chart-1…8`, `--liability`, `--hatch` | inflows green; outflows in `--foreground`, never red; both legs of a Transfer muted; a band hue means its Allocation band on every surface |

Every `:root` role has a `.dark` twin. Colour means a status, an Allocation band or an inflow, or it is absent (`design-system.md` P1). `next-themes` runs with `defaultTheme="system"` and `enableSystem`; a stored choice wins; switching changes surfaces, never layout. The starting values are `design-system.md` §2; B06/S1 pins measured values, and the gates read `globals.css`, not the doc. Emails are the one sanctioned home for literal hexes, because mail clients resolve no CSS variables: `packages/email` keeps them in one brand module that a test mirrors from `globals.css` (§D7).

### D2 — Geist Sans for words, Geist Mono tabular for every figure, lucide for every icon

Implements D24 and D51. Geist and Geist Mono load through `next/font` from the `geist` package as `--font-sans` and `--font-mono`; no other family ships. Body is 14/20px, metadata 11–12px, money heroes `text-4xl`. Every amount, date and count in a column or a hero is Geist Mono with `font-variant-numeric: tabular-nums`, rendered by `Amount { amountMinor, currency, mask?, sign? }`, which formats with `Intl.NumberFormat` in the User's locale and the `currencies` exponent (ADR 0003 D2: numbers in, never `BigInt`), shows the Base currency amount on hover when it differs, and masks on `m`. No serif numerals anywhere. `lucide-react` is the only icon package: `packages/ui/src/components/icons.tsx` is a lucide re-export map, and `@radix-ui/react-icons` and `react-icons` never enter a manifest (§D7); icons are 16px in rows and buttons, 20px in navigation, stroke 1.5.

### D3 — 6px on controls, cards and sheets; tables square and dense

Implements D51.

| Property | Value |
|---|---|
| Radius | `--radius: 6px` (`rounded-md`) on buttons, inputs, selects, cards, sheets, dialogs, popovers, chips and the switch track; 4px on the switch thumb and the 16px checkbox; a circle for the radio; `--radius-table: 0` on tables and table cells |
| Tables | 45px virtualised rows (`tables/core`), sticky header, 1px `--border` hairlines, hover `--accent`; at 390px a table becomes a card list keyed on the same row component |
| Chrome | 70px header; 70px collapsed rail; content gutter 24px desktop / 16px mobile |
| Controls | inputs and default buttons `h-9`; `h-8` inside tables; `h-7` chips; focus `--ring` 2px at offset 2px, or 2px at offset -2px for rows, cells and tabs inside a scroll container |
| Depth | hairlines over shadows; one elevation role for sheets; no card shadows |
| Spacing | 4px grid; cards padded 16px, sheets 24px, sections 32px apart; sheets 480px from the right on desktop, full width on mobile |

### D4 — A missing value is a word, never 0; a status is a word plus a colour; every chart has a twin

Implements the final revision §7 shared contract under D24. Every data surface is in exactly one of `loading | updating | partial | not_available | empty | error | ready`. `partial`, `not_available` and `not_enabled` come from the Door's `Read<T>` (`module-map.md` §1) and render as words through `MoneyOrNa` and `NumberOrNa` — never `0`, `—` or an empty cell; a time axis draws `--hatch` before the earliest `history_complete_from` in view; a series with gaps draws gaps; an aggregate with a `partial` part carries the banner that names what is missing.

`StatusChip` cannot be constructed without its word (a required prop, so the type checker refuses the omission), takes its variant from one map so one status word has one variant on every surface, and reads its words from `status.*` keys. Every chart is a `'use client'` island with a deterministic initial size, renders a `DataTableTwin` from the same series it draws, takes its `aria-label` from the Door's summary sentence, cuts instead of animating under `prefers-reduced-motion`, and paints only roles from `charts/palette.ts`. Libraries: Recharts 3.x with shadcn `ChartContainer`; the custom `d3-sankey` component behind `SankeyProps` (D41); Google Maps on `/trips` in 2D through `@vis.gl/react-google-maps`, with a monochrome style per theme (D33, [R7](https://github.com/comonadhq/sumdoor/blob/research/google-maps-trips-and-recharts-ssr/docs/research/google-maps-trips-and-recharts-ssr.md)); `@number-flow/react` for live figures. Every view renders exactly the JSON its Door returns.

### D5 — Merchant and Institution logos are plain `<img>`, never `next/image`

Implements the binding correction on logos; the sources follow D46's logo pipeline. `LogoImg { src, name, size ≤ 128 }` renders `<img loading="lazy" referrerpolicy="origin" width height alt>` with a monogram fallback (two initials on `--muted`) when the source is absent or fails to load. Institution logos come from the Provider catalogue and are stored in the `media` bucket by `platform.sync_institutions` (B16/S7); Merchant logos render in this order: a Merchant under `takedown` → monogram; a Space override (private `vault`, signed URL); `media` (`logo_source` `admin` from the rights holder's brand kit or written permission, `logodev` after R4 in B32; URL carries `?v={logo_etag}`); on a row Plaid delivered, `transactions.provider_logo_url` (from B32/S4); a Brandfetch hotlink by `merchants.domain` built in the browser with `fallback/404`, never probed from a server (R4); monogram. A User-uploaded logo is never shown outside its Space, and a Provider `logo_url` is never written to the global Merchant (DZ-75). Logos identify and never endorse: ≤128px, never on `/login`, `/verify` or `/oauth/authorize`, never inside a chart (a Merchant in a chart is a word), a non-affiliation notice on `/security` (B25). No image optimiser proxies or caches a third-party mark, and nothing is hotlinked from a CDN Sumdoor holds no terms with.

### D6 — The brand is drawn once in B06 and consumed everywhere

Implements D61. B06/S2 draws the wordmark and the mark as SVG on the roles, in ink only with no accent role, measured in `pairs.ts`. From one source under `packages/ui/src/brand/` it also draws the favicon set (`favicon.ico`, light and dark `icon.svg`, `apple-icon.png`, manifest icons) and a 1200×630 OG image (`opengraph-image.tsx`). Consumers: the dashboard, `apps/website`, `apps/docs`, the `packages/email` layout header and the CLI banner (monochrome; suppressed under `--json` or without a TTY). Every name, logo, favicon, OG image and line of copy that ships is Sumdoor's own (ADR 0001). The wordmark and the mark are the ones that DZ-90 settled. `design-system.md` §6 holds their drawing, clear space, minimum size and "never recoloured".

### D7 — Gates hold the system, not review

Implements D24's gate list. The package gates run under `bun run test`; the e2e gates run in the lane e2e shard; the `design-system-check` skill runs the package gates for a session.

| Gate | Where | Fails when |
|---|---|---|
| Token mirror | `packages/ui/src/styles/tokens.test.ts` | a role exists in one theme only; a `--sidebar-*` alias does not resolve |
| Contrast pairs | `packages/ui/src/styles/contrast.test.ts` over `pairs.ts` | a text pair < 4.5:1, or a large or non-text pair < 3:1 (alpha composited), in either theme; a status ink on its own wash below AA; two `--band-*` hues closer than the OKLab separation floor |
| Raw palette | `packages/ui/src/styles/raw-palette.test.ts` over `packages/ui/src`, `apps/dashboard/src`, `apps/website/src` | a hex, `hsl(`, `oklch(` or raw Tailwind colour class outside `globals.css`, `charts/palette.ts` and the email brand module; a serif or proportional-figure class on a money element |
| `StatusChip` | `packages/ui/src/components/status-chip.test.tsx` + `tsc` | a chip without a word; one word mapped to two variants |
| Logo hygiene | `tooling/lint/logo-img.test.ts` (a `docs:check` leg) | `next/image` with a Merchant or Institution logo source; a logo on an auth route |
| Chart twin | `packages/ui/src/charts/charts.test.tsx` | a chart without `DataTableTwin`, `aria-label` or the reduced-motion branch; a paint outside `charts/palette.ts` |
| Gallery + axe | route `/design-system` in `apps/dashboard`; `apps/dashboard/e2e/design-system.spec.ts` | an axe violation on any role, primitive, chip, state or chart in light or dark; a role in `globals.css` missing from the gallery |
| Theme | `apps/dashboard/e2e/theme.spec.ts` | `.dark` on first paint against a light system; the toggle not switching `html.dark` |
| Brand | `packages/ui/src/brand/*.test.ts`; `packages/email/src/brand.test.ts` | a brand file missing, mis-sized or differing between apps; an email hex not mirrored from `globals.css` |
| Icons and Tailwind major | `workspace-deps.test.ts` | `@radix-ui/react-icons`, `react-icons` or `tailwindcss@3` in any manifest |

> **Amended 2026-10-25 by B06/S1 — where the raw-palette gate lives, and the separation floor (DS-37, DS-38).** Replaced: "`packages/ui/src/styles/raw-palette.test.ts`". A reader who trusted it would look for the gate in `styles/`. B06/S1 put it at `packages/ui/src/lib/raw-palette.test.ts`, the path that the B06 brief names. The gate also refuses the colour functions `rgb(`, `hwb(`, `lab(`, `lch(`, `oklab(` and `color(`. Test files under `packages/ui/src` are exempt. Until `Amount` (B06/S1b) names a money element, the gate refuses `font-serif` and `proportional-nums` everywhere. The OKLab separation floor of the contrast row is 0.065, below the nearest pair, dark income and savings at 0.0695. Source: `docs/product/design-system.md` §2.4 and §9; the B06 session log (S1); PR #374.

The `/design-system` gallery shows every role with its measured contrast per theme, every primitive and shell piece, the state matrix, every `StatusChip` variant, `Amount` in GBP, EUR, USD and JPY, and the chart roles; it is open outside production and to Platform Admins in production. Storybook in `packages/ui` carries one story per primitive. Every UI block adds its primitives to the gallery in the session that creates them.

### D8 — Every UI PR carries screenshots, and a gate refuses one that does not

Implements D64.

| Part | Rule | Lands |
|---|---|---|
| Capture | `bun run shots --routes <routes>` (Playwright, `apps/dashboard/e2e/shots.ts`) captures light and dark × 1440 and 390 of the touched routes on the lane stack with the seeded synthetic Space (`seed/screenshots.sql`), the theme set through `next-themes` storage, into `apps/dashboard/e2e/screens/<route>__<theme>__<viewport>.png`, each ≤300 KB after oxipng and byte-stable across runs | B06/S6 |
| Commit | the PNGs are committed on the PR branch, so GitHub renders image diffs under "Files changed"; the same files are the `toHaveScreenshot` baseline | B06/S6 |
| Publish | CI job `screenshots` (on `ready_for_review` and every push) renders the changed PNGs as an artefact; `screenshots-publish` (definition from `main`, so PR code never holds the bucket key) uploads them to the public bucket `pr-screenshots/<pr>/<sha>/…` (synthetic data only) and upserts one `## Screenshots` comment with a before (`main`) / after grid | B04 |
| Refuse | gate `pr-screenshots` (a `check.yml` leg and a `safe-merge.sh` refusal): a non-draft PR touching `apps/dashboard`, `apps/website`, `apps/docs` or `packages/ui` adds or changes ≥1 screenshot and carries the comment, or carries the label `no-ui-change` with a one-line reason in the body | B03 |
| Describe | the PR body's `## Screens` section lists the routes shot; `persona-review` attaches its ALLOW/DENY pairs the same way; interaction GIFs are optional | B03 (template) |

Every UI brief's Gate line cites `pr-screenshots`.

## Consequences

- Easier: three lanes draw one product from W1; a reviewer reads a PR's screens without checking it out; a colour change is one file plus a gate run; the Assistant, the REST body and the screen agree because each view renders its Door's JSON.
- Harder: Tailwind v4 at W0 means every primitive is written on `@theme` roles from its first line (B06/S1b) and the shell on them (B06/S4) (a primitive that resists is listed in B06's open questions, never patched with raw CSS); every UI PR pays for a `shots` run and committed PNGs; the email brand module is re-mirrored on every colour change.
- Forbidden: a hex or raw palette class in a component; a second icon package; a serif or proportional figure on money; a radius on a table cell; a pill button; a `0`, `—` or empty cell standing for a missing value; a status shown by colour alone; `next/image` for a Merchant or Institution logo; a logo on an auth screen; an asset, name or line of copy that is not Sumdoor's own; a non-draft UI PR with neither screenshots nor a `no-ui-change` reason.
- Migrations: none in the database; `Amount` reads the `currencies` exponents seeded in B02.
- Tests that prove it: every row of §D7's table (`tokens.test.ts`, `contrast.test.ts`, `raw-palette.test.ts`, `status-chip.test.tsx`, `logo-img.test.ts`, `charts.test.tsx`, `design-system.spec.ts`, `theme.spec.ts`, the brand tests, `workspace-deps.test.ts`) and §D8's `pr-screenshots` leg, which B06/S6 proves red on a throwaway branch that deletes the PNGs.
- Landed by: B06/S1 (§D1–§D4 and §D7's package gates), B06/S1b (the primitives: `Amount`, `Read<T>`, `StatusChip`, `LogoImg`, `EmptyState`), B06/S2 (§D6), B06/S3 (the gallery, Storybook and axe), B06/S4, S4b and S5 (the shell and the tables kit on the roles), B06/S6 with B04 and B03 (§D8).

## Alternatives considered

- **Ship the first screens on an interim look** — Tailwind 3.4, serif amounts, an 8px radius, mixed icon sets — and migrate afterwards (the final revision's §6 and §8 default). Rejected: D24 puts S0 before any screen; migrating after some thirty screen blocks re-skins every one of them, and the launch block never carries a UI-wide migration.
- **Square everything** (the final revision §7 "square corners"). Rejected: D51 — 6px on controls, cards and sheets; square stays where density pays, in tables.
- **Geist Sans tabular figures, or a serif amount in the Transaction sheet** (the final revision §7). Rejected: D51 — Geist Mono separates figures from words and aligns mixed-currency columns.
- **An existing palette adopted together with the gate recipe.** Rejected: a palette is a brand; the gate recipe and the gallery shape are method, while Sumdoor's roles — money, flow bands, statuses — are its own and measured in `pairs.ts`.
- **Light theme by default.** Rejected: D51 — the system theme is the default and a stored choice wins.
- **`next/image` with a remote-pattern allow-list for logos.** Rejected: it proxies and caches third-party marks whose licence terms are still open (R4), spends optimiser invocations, and the plain `<img>` hotlink is identification only.
- **Screenshots as a PR checklist item.** Rejected: D64 — a checklist is the first thing an agent skips; a gate plus a CI comment is not.
- **A brand accent role for the focus ring and links**, distinct from the `--accent` hover surface. Rejected by DZ-90: every colour in Sumdoor already means a status, an Allocation band or an inflow. A blue or violet ring sits near the `info` and debt hues. The ink ring measures 11.5 to 18.7:1, and an underline shows a link without colour.
- **A 6px radius on the 16px checkbox and the radio.** Rejected by DZ-90: at 16px a 6px corner makes a checkbox look like a radio. At that size the shape is the only cue between "choose many" and "choose one".
- **Pure-neutral light surfaces.** Rejected by DZ-90: the record asks for warm-neutral paper (§D1), and a chroma of 0.012 or less changes no contrast result.

## Open questions

Each row is carried by the named wayfinder ticket (mirrored in `docs/product/decision-log.md` §3 where a fog row exists).

| Ticket | Question | Default | Decide by |
|---|---|---|---|
| P4 | Final measured role values: warm-neutral or pure-neutral surfaces; the eight band hues | settled by DZ-90: warm-neutral light surfaces, the `design-system.md` §2 starting values with eight changed (light `--input`, `--destructive`, `--positive-ink`, `--warning-ink`, `--inflow` and `--band-kept`, dark `--input` and `--border`); B06/S1 pins the measured values and sets the OKLab separation floor | B06/S1 |
| P4 | One brand accent role beyond ink (focus ring, links), distinct from the `--accent` hover surface, or pure neutral | settled by DZ-90: no accent role; the ring is ink, and a link keeps its line's colour with a 1px `--input` underline that turns `--foreground` on hover | B06/S1 |
| P4 · header `Needs` | The owner's approval of the wordmark and the mark | settled by DZ-90 under the owner's delegation: lowercase "sumdoor" in Geist Sans 600 and an n arch in an ink square, also the favicon (`design-system.md` §6) | B06/S2 |
| R7 | Recharts 3.x `responsive` under Next 16 server rendering | settled by [R7](https://github.com/comonadhq/sumdoor/blob/research/google-maps-trips-and-recharts-ssr/docs/research/google-maps-trips-and-recharts-ssr.md): Recharts 3.x draws no `<svg>` on the server in any sizing mode, `responsive` included, and fails the build when imported from a Server Component, so every chart shell is a `'use client'` island with a fixed CSS height and a skeleton until hydration (`design-system.md` §5) | B06/S3 |
| R7 · DF-25 | Google Maps monochrome style and Data-layer choropleth within the pricing caps | settled by [R7](https://github.com/comonadhq/sumdoor/blob/research/google-maps-trips-and-recharts-ssr/docs/research/google-maps-trips-and-recharts-ssr.md): Google Maps stays, in 2D via `@vis.gl/react-google-maps` (D33), with the choropleth on Google's `COUNTRY` boundaries layer and the Data layer over Natural Earth 50m as fallback, at ≈ £0; no globe (out of scope). MapLibre + OpenFreeMap returns to the owner only if the B28/S5 visual spike finds neither layer acceptable in both themes | B28/S5 |
