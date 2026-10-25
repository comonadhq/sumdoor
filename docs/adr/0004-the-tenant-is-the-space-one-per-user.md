# 0004 — The tenant is the Space, one per User, named `spaces` / `space_id` everywhere; RLS resolves it through `private.space_ids_for_user()`; there is no multi-user UI and no act-as

- **Status:** Proposed · lands B01 (§D2 vocabulary gate) · B02 (§D1, §D3, §D4, §D5)
- **Date:** 2026-10-08
- **Deciders:** Alex (owner)
- **Implements:** D4, D23, D20 (the RLS transaction every door runs in), D34 (no act-as), D57 (`inbox_slug`); DZ-77, DZ-79, DZ-81
- **Amends:** none
- **Amended:** 2026-10-08 by DZ-70/DZ-72 — D2 states the tenant vocabulary Nech holds from its first commit; the Context evidence and D3/D5 are restated as Nech's own requirements; 2026-10-08 by DZ-68 — the GDPR delete order removes the Salt Edge customer (`DELETE /customers`, then the `private.saltedge_customers` row) and no identity record; 2026-10-08 by DZ-77 — home country stored once, on the Space; base_currency nullable until onboarding; §D4 lists `countries` among the globals; 2026-10-08 by DZ-79 — §D1's `plan` becomes the Space's entitlement set and §D2 admits no billing column on `spaces` beyond it; 2026-10-08 by DZ-81 — the GDPR delete order (Open questions) is settled as `access.erase_space`
- **Amended by:** 0020 (DZ-79), 0022 (DZ-81)
- **Builds on:** 0002 (multi-user membership, invites and act-as are on the never-build list), 0003 D5 (where the SQL lives)
- **Landed:** in part · B01 — §D2 (`tooling/package-names.test.ts` and `tooling/tenant-alias.test.ts` with planted controls, B01/S2; B03/S1's `forbidden-words` leg absorbs the tenant-alias check); B02 — §D1 and §D3's helper (B02/S2: `spaces` with `owner_id` unique, the sign-up trigger creating one `users` and one `spaces` row, `private.space_ids_for_user()`/`owns_space()` with the `(select auth.uid())` shape, owner-only RLS proven by `spaces.test.sql` and `personas.test.sql`); §D4 and §D5 in part (B02/S2: the globals `currencies` and `countries` carry no `space_id` and are written only by migration; `inbox_slug` is drawn at random by `util.generate_inbox()`, and the column `inbox_slug_rotated_at` is there for the rotation time); §D4's staff table and §D5's keys (B02/S3: `private.platform_admin`; `private.api_keys` and `private.oauth_tokens`, each row referencing its Space and deleted with it); B05 — §D3's door transaction and §D4's `superAdminProcedure` rung (B05/S1); each Space Door's transaction opens with the `rlsContextStatement` of ADR 0009 D1, with the role always `authenticated`; `superAdminProcedure(capability)` admits a Platform Admin who holds the capability at AAL2; it writes `private.platform_audit` through `auditedWrite` and acts as no other User; still to land: §D5's `inbox_rotate_address` door (B19) and Connections (B13)
- **Context:** Access (the boundary every other context's RLS keys on); Platform (globals and the Platform Admin are outside it)

## Context

**What:** what a tenant row is, what it is called, how a policy finds it, and what is deliberately absent. **Why:** a finance product is easily built multi-user — a membership table, invites, roles, plan columns — with every query taking a tenant id; Nech is one person per Space, so membership machinery would be dead weight and a privacy surface, yet the owner wants the tenant boundary kept so a shared Space later is a membership row, not a migration of every table. **How:** one tenant table named `spaces` from the first commit, a `(db, spaceId, …)` query shape, one RLS helper, a trigger that creates the Space at sign-up, and a glossary that forbids the alternative words.

Requirements this ADR answers:

| Requirement | Fixed by |
|---|---|
| One tenant row per User, created at sign-up; no membership, invite or role tables | D4, D23; D1, D4 below |
| A tenant column on every non-global table, leading its composite indexes and its policies | D20; D3 below |
| Several Connections at one Institution (two logins at one bank; a relink that supersedes an older Connection), so no uniqueness on Institution per Space | ADR 0014; D5 below |
| The RLS helper is authored in the declarative baseline, beside the tables it guards | ADR 0003 D5, B02 |
| Every Door runs in one transaction whose first statement sets the JWT claims and the role | D20, ADR 0009; D3 below |
| The Platform Admin is `private.platform_admin(user_id, capabilities)` with capability bits, and never acts as a User | D34, ADR 0009 |

## Decisions

### D1 — `spaces` is the tenant; one per User, created at sign-up

```
spaces(id uuid pk, owner_id uuid not null unique references users(id),
       base_currency char(3) null references currencies(code),
       home_country char(2) references countries(code),
       inbox_slug text unique, inbox_slug_rotated_at timestamptz,
       plan text not null default 'beta'
         check (plan in ('beta', 'trial', 'core', 'connected', 'comp', 'lapsed')),
       flags text[] not null default '{}',
       created_at timestamptz not null default now())
users(id uuid pk references auth.users(id), locale text, timezone text, date_format text)
```

A trigger on `auth.users` insert creates the `users` row and its Space with `base_currency` and `home_country` null until onboarding sets them (DZ-77; ADR 0003 D4); the home country is stored once, on the Space, and `users` carries none. `owner_id` is unique: the schema cannot hold two Spaces for one User. `plan` is the Space's entitlement set — `beta|trial|core|connected|comp|lapsed`, `not null default 'beta'` with a CHECK from B02. The SQL default stays `beta`, because trials are started by the billing service (`billing.daily`), never by SQL. It is written only by the billing service and the superadmin door (DZ-79, ADR 0020). Billing references live in `private.billing_customers` and display state in `space_billing`, never on `spaces`. `flags` carries per-Space feature switches.

### D2 — One tenant vocabulary from the first commit (B01/S2)

The tenant is `spaces` / `space_id` / `spaceId` in SQL, TypeScript, Door inputs, job payloads, URLs and copy, from B01's scaffold onward; no membership, invite or role table and no billing columns on `spaces` beyond `plan` (ADR 0020 D4) exist. Every query function takes the database handle and the Space first — `(db, spaceId, …)` — so a caller cannot forget the tenant and a test can pass any Space. The glossary forbids `team`, `organisation` and the sibling word for a shared working area; B01/S2 seeds the forbidden-alias grep with `team`, and `docs:check` `forbidden-words` greps code, docs and copy for `team` as an identifier or a word (a third-party name that contains it, such as `TURBO_TEAM` or Apple's `Team ID`, is written as a code span, which the prose scan skips).

### D3 — One RLS helper; `space_id` is the leading column of every tenant policy

```sql
create function private.space_ids_for_user() returns setof uuid
language sql stable security definer set search_path = '' as $$
  select id from public.spaces where owner_id = (select auth.uid())
$$;
```

Every tenant table has `space_id uuid not null references spaces(id)` first in its composite indexes and policies of the form `using (space_id in (select private.space_ids_for_user()))`; the `(select …)` keeps Postgres' initPlan cache so the helper runs once per statement. It returns a set, not a scalar, so a shared-Space membership later changes the function body and nothing else. Every door runs inside a transaction whose first statement is a single `select set_config('request.jwt.claims', $1, true), set_config('request.jwt.claim.sub', $2, true), set_config('role', $3, true)` — every value a bound parameter, never spliced into SQL text (the claims carry user-editable fields), transaction-local, and the role allow-listed (`authenticated`, else `anon`) — so `auth.uid()` and the policies see the caller for exactly that transaction (the ladder and the roles matrix are ADR 0009).

### D4 — No multi-user UI; the only other principal is a Platform Admin through the audited door

No invites, members, roles, sharing or act-as (D34: `superAdminProcedure` is capability-scoped, AAL2, audited, and never impersonates). Globals (`merchants*`, `institutions`, `securities*`, `fx_rates`, `currencies`, `countries`, global `categories`) have no `space_id` and are written only by the superadmin door or system jobs (design rule 8); every other table carries `space_id`. The staff table is `private.platform_admin` (glossary, singular everywhere). Shared Spaces are fog (`decision-log.md` DF-13): the data model admits a membership row, the product does not.

### D5 — Space-scoped identifiers

`inbox_slug` is random and rotatable (`inbox_rotate_address` door; `inbox_slug_rotated_at`), giving `{slug}@inbox.nech.ai` (D57). API keys and OAuth tokens live in `private` and reference the Space (ADR 0009). A Connection is not unique per Institution: there is no unique constraint on `(space_id, institution_id)` (several Connections at one bank, and a relink that supersedes an older Connection — ADR 0014).

## Consequences

- Easier: every query, policy, job payload and door carries one id; "whose row is this" has one answer; a shared Space is one function body and one table away.
- Harder: every query function carries `spaceId` explicitly, even where RLS would already filter; a feature that needs a second principal (sharing, an accountant view) waits for the shared-Space decision instead of shipping behind a flag.
- Forbidden: a tenant table without `space_id`; a policy keyed on `auth.uid()` directly; a second Space for a User; `team` anywhere; an act-as session; a membership table before the shared-Space decision.
- Migrations: B02 — `countries` (ISO 3166-1 assigned codes plus `XK`, global, DZ-77), `users`, `spaces` (with the `plan` CHECK, DZ-79), the sign-up trigger, `private.space_ids_for_user()`, the policy template every later `NN_*.sql` copies.
- Tests that prove it: pgTAP per tenant table — owner reads own rows, a second user reads none, `anon` reads none (D20's "pgTAP per table"); `forbidden-words`; a trigger test (sign-up → exactly one Space); persona review (owner / other user / scoped token / Platform Admin / `nech_jobs`) in B31.
- Landed by: B01/S2 (forbidden-alias grep seeded with `team`), B02/S1 (schema + helper + pgTAP template).

## Alternatives considered

- **No tenant row — `user_id` on every table.** Rejected: a shared Space would then be a migration of every table; the glossary's Space already names the boundary.
- **Call the tenant `team` or `organisation`.** Rejected: the word carries multi-user semantics into copy and code; D23.
- **Multi-user from day one with a single-member default.** Rejected: roles, invites and act-as are privacy and review surface without a user (plan §Out of scope).
- **A scalar helper `private.space_id_for_user()`.** Rejected: the set-returning form costs nothing now and avoids rewriting every policy later.

## Open questions

Each row carries its default and decide-by. Wayfinder tickets are tracked on the Map (G-tickets also in `docs/product/decision-log.md` §2); a row without a ticket is decided by the landing brief's session and mirrored in that brief's Open questions (ADR 0010 D3).

| Question | Default | Decide by |
|---|---|---|
| Shared Spaces: membership semantics, invites, privacy (DF-13) | not built; fog | after M6 |
| Is `spaces.owner_id` the canonical pointer, or does `users` also carry `space_id` for cheap joins? | `spaces.owner_id` only; a view `private.user_space` for joins | B02/S1 |
| GDPR delete order | settled by DZ-81 (ADR 0022 D3): `access.erase_space`, replacing the default `platform.delete_space`, runs when the Deletion grace ends — 1. Provider customers and Connections (Salt Edge `DELETE /customers` with the stored `customer_id`, then the `private.saltedge_customers` row; Plaid `/item/remove`); 2. Vault, and objects the Space references elsewhere, through the Storage API; 3. `provider_webhooks` by ref; 4. the Plan cancelled with its cooling-off refund and the Stripe Customer deleted (DZ-79, ADR 0020 D6); 5. the PostHog person; 6. any `<provider>.test_access` record naming the Space (DZ-84), then `platform_audit` redaction (`private.redact_platform_audit`); 7. `private.erase_auth_user`, which cascades `users → spaces → Space rows` | — |
