# B06/S5 Realtime Broadcast, Onboarding Gate, and Chat-first Home Contract

## Scope

This contract governs B06/S5 (`packages/supabase/src/realtime.ts`, `apps/dashboard/src/hooks/{use-realtime,use-sync-status,use-onboarding-step}.ts`, `apps/dashboard/src/lib/search-params/onboarding.ts`, `apps/dashboard/src/lib/onboarding/{country-suggestions,require-onboarded}.ts`, `apps/dashboard/src/app/[locale]/(app)/onboarding/**`, `apps/dashboard/src/components/{onboarding,add-data,widgets,assistant-input}*`) under `docs/product/blocks/B06.md` S5, DZ-74, DZ-77, D32, D46, and ADR 0009.

## Criteria

- [criterion:realtime-broadcast] `spaceChannelTopic` and `parseSpaceBroadcastEvent` target private `space:<id>` Broadcast topics only and parse typed `spaces` and `sync_runs` change envelopes without Postgres Changes.
- [criterion:onboarding-next] `sanitizeOnboardingNext` admits only single-slash same-origin non-onboarding paths and drops cross-origin, protocol-relative, backslash, and control-character inputs.
- [criterion:onboarding-country] `pickSuggestedCountry`, `deriveLocaleAndTimezone`, `formatCountryOptions`, and `formatCurrencyOptions` suggest valid `x-vercel-ip-country` codes (including `XK`) without preselecting, ignore unknown codes, derive formatting defaults, and sort names via `Intl.DisplayNames` and `Intl.Collator`.
- [criterion:onboarding-gate] `resolveOnboardingRedirect` and `requireOnboarded` redirect every un-onboarded User to `/onboarding` with a sanitised `next` parameter and allow onboarded Users through.
