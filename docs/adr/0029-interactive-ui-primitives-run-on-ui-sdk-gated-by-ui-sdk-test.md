# 0029 — Every interactive UI primitive runs on UI SDK (`@ui-sdk/react` and `@ui-sdk/core`), styled on Sumdoor's tokens and gated by `ui-sdk.test.ts`

- **Status:** Proposed · lands W0 spine
- **Date:** 2026-11-29
- **Deciders:** Alex (owner, DZ-101, 2026-11-29)
- **Implements:** DZ-101 (standardize interactive UI primitives on UI SDK and verify by AST gate)
- **Amends:** 0007 — ADR 0007 D1 (drops `tw-animate-css` and declares `@layer ui-sdk;` before `@import "tailwindcss";`), ADR 0007 D3 (every interactive base primitive wraps `@ui-sdk/react/*` on Sumdoor's roles, including `Select`, `Command`, `Sheet` on `Drawer`, and `Toaster` on `Toast`), and ADR 0007 D7 (adds `tooling/lint/ui-sdk.test.ts` to the gates). All token values, contrast floors, radii, density, brand, logo and screenshot rules of ADR 0007 stay in force.
- **Builds on:** 0001 (D4 Apache-2.0 is in the licence allowlist; `NOTICE.md` records third-party notices), 0007 (D1–D7 the gated design system), 0010 (D6 changing a decision)
- **Context:** — (design system; every UI-bearing context)

## Context

**What:** the headless primitive layer under `packages/ui/src/components/` and the automated gate that keeps every interactive control in `packages/ui`, `apps/dashboard` and `apps/website` on it. **Why:** before this decision, `packages/ui` mixed four separate widget libraries (`radix-ui`, `cmdk`, `sonner` and `tw-animate-css`), carried root overrides for `@radix-ui/react-dialog` and `@radix-ui/react-primitive`, left `Toaster` outside Sumdoor's token stylesheet (#375), and left ten bare native controls (`<select>`, `<button>`, `<label>`) in `apps/dashboard`. On 2026-11-29 the owner instructed that Sumdoor adopt UI SDK (`@ui-sdk/core` and `@ui-sdk/react`, Apache-2.0) for everything and verify every interactive surface uses it (DZ-101). **How:** pin `@ui-sdk/core` and `@ui-sdk/react` in the root catalog and `packages/ui`, remove the four legacy UI packages (§D1); migrate all 19 interactive primitives and their callers onto `@ui-sdk/react/*` while preserving Sumdoor's token stylesheet and cascade order (§D2); enforce zero legacy UI packages, zero unbacked primitives, zero bare native interactive controls, zero `asChild` and zero hand-rolled ARIA widget roles in `tooling/lint/ui-sdk.test.ts` (§D3).

Verified today:

| Fact | Where | Consequence |
|---|---|---|
| `@ui-sdk/core` and `@ui-sdk/react` `0.1.0-beta.20` declare `Apache-2.0` (`Copyright 2026 Vercel, Inc.`) with zero runtime dependencies and no `NOTICE` file | `packages/ui/node_modules/@ui-sdk/{core,react}/package.json`, `LICENSE` | Allowed by `tooling/licenses.ts` with no `EXCEPTIONS` row; `NOTICE.md` §2.1 and §2.2 record them |
| ADR 0007 already carries a `Landed:` line for B06 | `docs/adr/0007-one-gated-design-system-geist-tailwind-v4-tokens-lucide-6px-screenshotted.md:12` | ADR 0010 D6 puts the amendment in this new record and adds `Amended by: 0029` to ADR 0007 |
| UI SDK primitives inject structural CSS into `@layer ui-sdk` and own their `data-slot` attributes | `packages/ui/node_modules/@ui-sdk/core/dist/foundation/platform/style.js`, `packages/ui/node_modules/@ui-sdk/react/docs/styling-and-animation.md` | `globals.css` declares `@layer ui-sdk;` before `@import "tailwindcss";`; triggers style directly with `buttonVariants` instead of nesting `<Button>`, and test hooks on UI SDK controls use `data-testid` |
| Every installed UI SDK package ships version-matched agent docs and a component skill | `packages/ui/node_modules/@ui-sdk/react/docs/llms.txt`, `packages/ui/node_modules/@ui-sdk/core/skills/ui-sdk/SKILL.md` | Agent sessions read the installed docs rather than guessing props or hand-rolling widgets |

## Decisions

### D1 — `@ui-sdk/core` and `@ui-sdk/react` are the single interactive primitive foundation; `radix-ui`, `cmdk`, `sonner` and `tw-animate-css` are removed

Implements DZ-101. It amends ADR 0007 D1 and D3.

- `@ui-sdk/core` and `@ui-sdk/react` are pinned to exact versions in the root Bun catalog and declared in `packages/ui/package.json`.
- `radix-ui`, `@radix-ui/*`, `cmdk`, `sonner` and `tw-animate-css` never appear in any manifest or source import.
- `packages/ui/src/styles/globals.css` declares `@layer ui-sdk;` before `@import "tailwindcss";` so UI SDK's structural styles stay beneath Tailwind utilities, and never imports `@ui-sdk/core/web.css`, keeping Sumdoor's WCAG-gated token file as the sole colour source.

### D2 — All interactive primitives and callers compose `@ui-sdk/react/*` without `asChild` or double-primitive nesting

Implements DZ-101. It amends ADR 0007 D3.

- Every interactive primitive in `packages/ui/src/components/` (`avatar`, `button`, `checkbox`, `command`, `dialog`, `dropdown-menu`, `input`, `label`, `popover`, `radio-group`, `scroll-area`, `select`, `separator`, `sheet` over `Drawer`, `switch`, `tabs`, `textarea`, `toaster` over `Toast`, `tooltip`) wraps `@ui-sdk/react/*` and paints strictly on Sumdoor's semantic roles.
- Link buttons and menu links compose via UI SDK's `render` prop (`render={<Link href="..." />}`). Trigger and close parts (`PopoverTrigger`, `DropdownMenuTrigger`, `SheetTrigger`, `DialogClose`, `SheetClose`) style directly with `buttonVariants` rather than wrapping a second `<Button>` primitive.
- Application forms and tables use `@sumdoor/ui` `Select`, `Button` (including `unstyled` for structural table handles) and `Label` instead of bare `<select>`, `<button>`, `<textarea>`, `<dialog>`, `<label>` or visible `<input>` elements. Hidden `<input type="hidden">` fields for Next.js Server Action forms remain allowed.
- Custom test selectors on UI SDK primitives use `data-testid`, leaving UI SDK's managed `data-slot` attributes untouched.

### D3 — `tooling/lint/ui-sdk.ts` and `tooling/lint/ui-sdk.test.ts` enforce UI SDK compliance across manifests, source roots, stories and CSS

Implements DZ-101. It amends ADR 0007 D7.

- The AST gate runs under `bun run test` in `tooling` across `packages/ui/src`, `apps/dashboard/src` and `apps/website/src` (including Storybook stories), plus all monorepo `package.json` manifests and `packages/ui/src/styles/globals.css`.
- It fails on any forbidden legacy UI package in a manifest or import/export/require, any component under `packages/ui/src/components/` outside the explicit non-primitive display allowlist that lacks an `@ui-sdk/react` or `@ui-sdk/core` import, any bare native interactive HTML element (`<button>`, `<select>`, `<textarea>`, `<dialog>`, `<label>`, or non-hidden `<input>`), any `asChild` prop, any hand-rolled interactive ARIA widget `role`, or missing/misordered `@layer ui-sdk;` or imported `@ui-sdk/core/web.css`.
- Planted negative controls verify each refusal class with file and line output, while `<input type="hidden">` and non-widget roles (`status`, `alert`, `img`) pass.

## Consequences

- Easier: one consistent focus, keyboard, popup top-layer and agent-bridge model across every interactive component; `Toaster` now paints on Sumdoor's tokens with zero foreign stylesheet overrides (#375); agents can read version-matched docs inside `node_modules/@ui-sdk/`.
- Harder: callers cannot use `asChild` or override `data-slot` on UI SDK primitives; new interactive components in `packages/ui/src/components/` must compose `@ui-sdk/react/*` or `@ui-sdk/core/*` behaviors.
- Forbidden: re-introducing `radix-ui`, `@radix-ui/*`, `cmdk`, `sonner` or `tw-animate-css`; bare `<button>`, `<select>`, `<textarea>`, `<dialog>`, `<label>` or visible `<input>` elements in product source; hand-rolled ARIA widget roles outside UI SDK; importing `@ui-sdk/core/web.css`.
- Migrations: none.
- Tests that prove it: `tooling/lint/ui-sdk.test.ts`, `packages/ui/src/styles/classes.test.ts`, `packages/ui/src/styles/tokens.test.ts`, `packages/ui/src/styles/contrast.test.ts`, `packages/ui/src/lib/raw-palette.test.ts`, and Playwright suites `apps/dashboard/e2e/{design-gallery,developer,onboarding,shell,tables}.spec.ts` with axe in light and dark themes.

## Alternatives considered

- **Keep `radix-ui`, `cmdk` and `sonner` alongside UI SDK.** Rejected: violates DZ-101, splits focus and popup behavior across two stacks, and keeps #375 open.
- **Import `@ui-sdk/core/web.css` and override tokens.** Rejected: imports foreign colours and radii that conflict with `packages/ui/src/styles/tokens.test.ts` and `contrast.test.ts` (ADR 0007 D1).
- **Review-only enforcement without an AST gate.** Rejected: ADR 0007 D7 holds the design system with gates, not review, and three parallel lanes would drift back to bare `<select>` and `<button>` elements without `ui-sdk.test.ts`.
