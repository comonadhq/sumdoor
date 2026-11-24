# B06/S4 Shell, i18n Strictness, and MFA Proxy Contract

## Scope

This contract governs the B06/S4 dashboard shell, `packages/i18n` missing-message contract, copy-literals gate, and proxy MFA redirect (`docs/product/blocks/B06.md` S4, ADR 0023 D1, D2, D5, D8).

## Criteria

- [criterion:i18n-runtime] `messageStrictness(env)` is strict whenever `VERCEL_ENV` is not `"production"` (`NODE_ENV=production` alone never relaxes strictness). `pageMessageHandlers` throws when strict and reports + returns `""` when lenient, never a raw key path. `createServerTranslator` always throws on missing or unparsable keys.
- [criterion:i18n-catalogue] `locales.json` satisfies the manifest schema invariants; all `en-GB` keys are sorted, valid ICU MessageFormat, used without template keys, collision-free across split lane files, and unknown keys fail `tsc --noEmit`.
- [criterion:copy-literals] `apps/dashboard/src` and `packages/ui/src` contain no bare JSX text or user-facing attribute literals outside the allowlist, and no copy catalogue lives outside `packages/i18n`.
- [criterion:proxy-mfa] `proxyRoute` redirects authenticated protected-route requests with `needsMfa: true` to `/verify?mfa=1&next=...` and preserves public paths and normal login redirects.
