# 0028 — The REST caller rate limit counts each resolved principal, and a bearer that does not resolve is refused before it counts

- **Status:** Proposed · lands B05 (address layer B04/S1)
- **Date:** 2026-11-14
- **Deciders:** Alex (owner, DZ-97, 2026-11-14)
- **Implements:** DS-19 (session B05/S2, accepted by the board's fold of 2026-11-14); DZ-97 (the caller keys ratified, the address layer in B04/S1)
- **Amends:** 0006 — §D2's Rate limit row: the keys of the caller layer and its `unverified` bucket, and the number and landing Session of the address layer. The address layer, the window and the store of ADR 0006 D2 do not change.
- **Builds on:** 0006 (D2 the rate limit, D5 the principals, D7 the error body), 0010 (D6 changing a decision)
- **Landed:** in part · B05 — §D1 and §D2 (B05/S2, PR #458, DS-19); §D3 (B04/S1, PR #473: `addressRateLimit` on `Fly-Client-IP` ahead of `bearerAuth` in `apps/api/src/rest/router.ts`)
- **Context:** Agentic · Access

## Context

**What:** the keys of the caller layer of the REST rate limit on `/v1`. **Why:** ADR 0006 D2 keys the caller layer on a hash of an opaque token. It also puts each bearer that it cannot verify in one `unverified` bucket for each address. The B05 brief keys the limit by principal, and B05/S2 built it that way (DS-19). PR #458 wrote the change as an in-place block under ADR 0006 D2. But ADR 0006 had a `Landed:` line, and the 2026-10-08 amendment by DZ-68/DZ-70/DZ-72 stated those keys, so ADR 0010 D6 puts the change in a new record. **How:** the caller layer counts each resolved principal (§D1). A bearer that does not resolve gets 401 before the caller layer, and no window counts it (§D2). §D3 gives the address layer of ADR 0006 D2 its number and lands it in B04/S1.

Verified today:

| Fact | Where | Consequence |
|---|---|---|
| ADR 0006 D2 keys the caller layer on "sha256 of an opaque `sumdoor_at_` / `sumdoor_pat_` token, or the **verified** `sub` of a JWT", "with an unverifiable bearer in one `unverified` bucket per address" | `docs/adr/0006-one-annotated-procedure-four-doors-registry-is-the-only-openapi-generator.md:65` | §D1 and §D2 replace these two clauses |
| The 2026-10-08 amendment by DZ-68/DZ-70/DZ-72 stated the rate-limit keys of ADR 0006 D2, and ADR 0006 had a `Landed:` line before PR #458 | `docs/adr/0006-one-annotated-procedure-four-doors-registry-is-the-only-openapi-generator.md:7`; line 10 of that file at 94a5b53^ | ADR 0010 D6 allows no in-place change of the decision, so the change is this record |
| The B05 brief keys the REST rate limit by principal, at 60 calls a minute | `docs/product/blocks/B05.md:54` (S2 Scope); `docs/product/blocks/B05.md:149` (open question 4) | §D1 follows the brief |
| `callerOf` keys a User by its id, an API key by its id, and an OAuth token by its client and its User | `apps/api/src/api/rate-limit.ts:10-23` | §D1 is built |
| `bearerAuth` answers 401 when a bearer does not resolve, and the rate limit runs after it. A call with no principal passes uncounted | `apps/api/src/rest/middleware/auth.ts:15-18`; `apps/api/src/rest/router.ts:42-46`; `apps/api/src/api/rate-limit.ts:34` | §D2 is built |

## Decisions

### D1 — The caller layer counts each resolved principal: a User by its `sub`, an API key by its id, and an OAuth token by its client and its User

Implements DS-19. It amends ADR 0006 D2.

- Each principal gets 60 calls a minute in one fixed window on each Fly machine, held in memory (B05 open question 4, ADR 0006 D2).
- A User counts by the verified `sub` of its JWT. An API key counts by its id. An OAuth token counts by its client and its User, so a refreshed token opens no new window.
- The 61st call in a window gets 429 with `Retry-After` and the `RATE_LIMITED` body of ADR 0006 D7.

### D2 — A bearer that does not resolve gets 401 before the caller layer, and no window counts it

Implements DS-19. It amends ADR 0006 D2.

- The caller layer has no `unverified` bucket. A bearer that does not resolve gets 401 with the ADR 0006 D7 body, before any count.
- A call with no bearer passes the caller layer uncounted, and a Door that needs a principal refuses it with 401.
- The address layer of ADR 0006 D2, keyed on the client address alone, still refuses a flood before any credential is verified (§D3).

### D3 — The address layer counts each client address at 300 calls a minute, and lands in B04/S1 before `api.sumdoor.com` opens

The owner decided it on 2026-11-14 (DZ-97). It amends ADR 0006 D2, which gave the address layer no number and no Session before B31/S7.

- Each client address gets 300 calls a minute on `/v1`, in one fixed window on each Fly machine, held in memory, the same store as the caller layer.
- The key is the client address that Fly's proxy puts in the `Fly-Client-IP` header. No log line and no Sentry event holds it (DZ-81).
- A call with no `Fly-Client-IP` header is not counted, because only Fly's proxy sets it: the local API on its raw port and the CI e2e shards run without it. The layer never reads `X-Forwarded-For`, which a client can set.
- The address layer runs before any bearer resolves. The 301st call in a window gets 429 with `Retry-After` and the `RATE_LIMITED` body of ADR 0006 D7.
- The number is one named value in `apps/api/src/api/rate-limit.ts`. A board PR changes it.

## Consequences

- Easier: a refresh keeps an OAuth client in its window. The count of an API key reads by its id.
- Harder: a call whose bearer does not resolve still costs one resolve, within the address layer's 300 calls a minute.
- Forbidden: a caller key from a prefix of the `Authorization` header. A caller window that counts a bearer that does not resolve.
- Migrations: none.
- Tests that prove it: `apps/api/src/api/rate-limit.test.ts` with `admits the 60th call and refuses the 61st with 429, Retry-After and the error body [control:L-limit]`, `a new window admits the caller again`, `a call with no principal passes to its Door and is not counted` and `another principal's calls do not count against the caller`. Also `apps/api/src/__tests__/bearer.test.ts` with `%s answers 401 with the error body, even on a public procedure`. No test reads the OAuth key of §D1 yet. The final `## Hardening` comment of PR #458 lists that gap as R1.15.
- Landed by: B05/S2, PR #458, 2026-11-14.

## Alternatives considered

- **Keep the in-place block under ADR 0006 D2.** Rejected: ADR 0006 had a `Landed:` line, and the 2026-10-08 amendment by DZ-68/DZ-70/DZ-72 stated the keys. ADR 0010 D6 allows the in-place form only for a correction that leaves the decision intact.
- **Key an OAuth token by its sha256, as ADR 0006 D2 says.** Rejected by DS-19: with that key, each refresh opens a new window.
- **Keep one `unverified` bucket for each address in the caller layer.** Rejected by DS-19: the bearer gets 401 before any count, and a limit for each address belongs to the address layer of §D3.

