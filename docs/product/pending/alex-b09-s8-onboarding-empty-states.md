# Pending register rows for `alex/b09-s8-onboarding-empty-states`

Stack lane: `c`

## programme.md §5

| Block | Status |
|---|---|
| B09 | in progress (S8) — [#643](https://github.com/comonadhq/sumdoor/pull/643) |

## decision-log.md

| # | Decision | Date | Decided by | Recorded in | Lands |
|---|---|---|---|---|---|
| DS-49 | **Lane C connects the optional steps to the Spine.** `onboarding/page.tsx` and `use-onboarding-step.ts` open them after the required steps. `widgets/registry.ts` and `(sidebar)/page.tsx` give the checklist its own Suspense boundary. `trpc/links.ts` supplies the API address. `onboarding.json` holds the copy. For Open question 34, Bun 1.4.5 reports ICU `78.3` and CLDR `undefined`. For Open question 48, `fresh@` still needs a country. The test creates a User, completes both required steps and captures `first_data` and `ai_client`. It reads Home as the seeded `other@` without changing that User. | 2026-12-27 | session B09/S8 | `docs/product/blocks/B09.md`, `apps/dashboard/e2e/onboarding.spec.ts`, `packages/ledger/format.test.ts` | B09/S8 |
