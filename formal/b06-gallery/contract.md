# B06/S3 gallery access, token completeness, and chart motion contract

## Criteria

- [criterion:gallery-access] `canAccessDesignSystem` (`apps/dashboard/src/components/design-system/access.ts`) opens `/design-system` when `VERCEL_ENV` is unset, `development`, or `preview`, and restricts `production` to Platform Admins.
- [criterion:gallery-gates] `diffTokenSets` (`apps/dashboard/src/components/design-system/token-table.tsx`) verifies exact set parity between `packages/ui/src/styles/globals.css` and the rendered gallery token rows.
- [criterion:chart-kit] `shouldAnimateChart` (`packages/ui/src/charts/chart-shell.tsx`) disables chart animation on first paint and when `prefers-reduced-motion: reduce` is active, paired with `DataTableTwin`, accessible summary name, and `chart-islands` `'use client'` enforcement.

## Invariants

- `ProductionRequiresAdmin`: in `VERCEL_ENV = "production"`, gallery access is granted only when `isPlatformAdmin = TRUE`.
- `GalleryTokenSetComplete`: a verified gallery render admits no missing token from `globals.css`.
- `ChartMotionGuarded`: chart animation is enabled only after first paint and when reduced motion is inactive.

## Limits

This finite safety model does not prove browser CSS rendering, Recharts SVG geometry, axe accessibility checks, or Storybook bundler behaviour; those are verified by `bun run test`, `storybook:build`, and Playwright E2E (`design-gallery.spec.ts`, `theme.spec.ts`).
