# B05/S6 Developer Credentials and Privileged Audit Refusal Contract

## Scope

This contract governs B05/S6 (`apps/api/src/api/after-mutation.ts`, `apps/api/src/trpc/init.ts`, `apps/api/src/services/access/api-keys.ts`, `apps/api/src/trpc/routers/developer.ts`, `apps/dashboard/src/components/developer/{developer-settings,scope-presets}.tsx`, and `apps/dashboard/src/app/[locale]/(app)/(sidebar)/settings/developer/page.tsx`) under `docs/product/blocks/B05.md` S6, ADR 0006 D4–D5, ADR 0009 D2 (DS-8), and ADR 0011 D4.

## Criteria

- [criterion:DS-8] `privilegedProcedure` mutations require an AAL2 User session and roll back every transaction whose write left no `afterMutation` audit row in `private.platform_audit`.
- [criterion:B05-S6] `developer.apiKeys.{list,create,revoke}`, `developer.oauthClients.{list,revoke}`, and `developer.tools.list` are Portal-only, mint show-once `nech_pat_` secrets stored only as sha256 hash/prefix/hint, immediately evict revoked credential hashes, and enforce Space isolation across all personas including Platform Admin.
- [criterion:developer-presets] `GRANTABLE_GRANULAR_SCOPES`, `scopesForSelection`, `expiryIsoFromPreset`, and `classifyApiKey` exclude non-grantable scopes (`merchants.admin`, `markets.admin`, `profile.delete`, `billing.write`) and map presets and key lifecycle states deterministically.
