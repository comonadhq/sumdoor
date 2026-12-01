# B05/S3 OAuth 2.1 authorization server lifecycle contract

Source: B05/S3, issue #198, ADR 0011 D3 and D4, ADR 0009 D2, DZ-77, DZ-78, DZ-81.
Authority: ADR 0010 D4 permits building integrated Proposed decisions.

The Agentic and Access contexts own OAuth 2.1 client registration, authorization code issuance, PKCE S256 token exchange, refresh rotation, revocation, discovery metadata, and bearer 401 challenges.
All credential reads and writes run inside `sumdoor_service` transactions against `private.oauth_*` with no schema migration in B05.

Objects: RedirectUri, Origin, PkcePair, OAuthCode, OAuthTokenPair, ChallengeHeader.
Arrows: `isAllowedRedirectUri` classifies redirect URIs against the allowlist; `verifyPkceS256` verifies PKCE S256 verifiers against S256 challenges; `bearerChallenge` formats the 401 `WWW-Authenticate` header.
The pure carrier uses ordinary function application with no custom composition, functor, or monad.
Database persistence and cache eviction sit at the service boundary in `apps/api/src/services/access/oauth.ts`.

The abstraction hides hashed credential storage, single-use locking (`FOR UPDATE`), scope preset expansion, replay and reuse revocation, and immediate principal-cache eviction.
Callers know standard OAuth 2.1 / RFC 7591 / RFC 7636 / RFC 7009 / RFC 8414 / RFC 9207 / RFC 9728 endpoints and error codes.
Deleting `oauth.ts` and `pkce.ts` would force each route to re-implement allowlist validation, PKCE checks, and revocation semantics.
A per-grant `family_id` column was not added because ADR 0011 fixes zero schema migrations for B05; replay and reuse fail closed by revoking all active tokens for `(client_id, user_id, space_id)`.

[criterion:OA-dcr] Register public DCR clients with allowlisted redirect URIs, grantable scopes, and 10/min per-IP rate limiting.
[criterion:OA-allowlist] Refuse non-allowlisted redirect URIs and foreign or null Origins across `/oauth/*`.
[criterion:OA-onboard] Refuse Allow on `POST /oauth/authorize` with 409 `onboarding_incomplete` until `users.onboarded_at` is set.
[criterion:OA-pkce] Enforce PKCE S256 only, mint scoped `sumdoor_at_` and `sumdoor_rt_` tokens, and isolate Spaces across Users.
[criterion:OA-preset] Expand preset scopes (`read`, `all`) to concrete grantable scopes and exclude non-grantable admin and deletion scopes.
[criterion:OA-replay] Revoke active grant tokens and evict the principal cache immediately on authorization-code replay.
[criterion:OA-rotate] Rotate refresh tokens on use, evict the superseded token, and revoke all active grant tokens on rotated refresh-token reuse.
[criterion:OA-revoke] Revoke tokens by access or refresh token under RFC 7009 and evict the principal cache immediately.
[criterion:OA-challenge] Serve RFC 8414 and RFC 9728 metadata without CIMD and return byte-exact 401 `WWW-Authenticate` challenges on `/mcp` and `/v1/*`.

#### Formal claim

`formal/b05-oauth/OAuthLifecycle.tla` checks bounded safety for single-use codes, concrete scope expansion, onboarding gating, refresh rotation, compromise revocation, and cache eviction.
`formal/b05-oauth/OAuthLifecycle.cfg` checks `TypeOK`, `CodeRequiresOnboarding`, `CodeConcreteScopes`, `ActiveTokenRequiresUsedCode`, `SingleActiveToken`, `CompromiseRevokesAll`, and `CacheNeverHoldsRevoked`.
No liveness or multi-machine propagation claim applies; TTL-bounded propagation on other Fly machines is documented in B05 Contracts.

#### Category composition

`isAllowedRedirectUri`, `matchesRegisteredRedirect`, and `isAllowedOAuthOrigin` map redirect strings and Origins to booleans without effects.
`apps/api/src/__tests__/oauth-allowlist.test.ts` supplies their compiled typed witness.
They use structural equality and introduce no custom composition, functor, or monad.

#### Implementation correspondence

`decideAuthorization` corresponds to `Allow` (requiring `onboarded_at IS NOT NULL` and expanding granted scopes to concrete scopes).
`exchangeAuthorizationCode` corresponds to `ExchangeCode` and `ReplayCode` (with immediate `evict` calls after commit).
`exchangeRefreshToken` corresponds to `RotateRefresh` and `ReuseRefresh` (with immediate `evict` calls after commit).
`revokeOAuthToken` corresponds to `RevokeToken` (with immediate `evict` calls after commit).
`createPrincipalResolver` caching corresponds to `CacheToken`.
`formal/b05-oauth/spec-drift.json` links every selected criterion to implementation controls.

#### Verification

Run `bun test apps/api`, `bun run typecheck`, `bunx turbo lint --force`, `bun run build`, `bun run docs:check`, and the change-proof check on this PR head.
The named negative control disables token revocation in `ReuseRefresh` and must violate `CompromiseRevokesAll`.
The unchanged positive model must pass again with identical state counts.
