# 0004 — The tenant is the Space, one per User, named `spaces` / `space_id` everywhere; RLS resolves it through `private.space_ids_for_user()`; there is no multi-user UI and no act-as

- **Status:** Proposed · lands B01 (§D2 rename) · B02 (§D1, §D3, §D4, §D5)
- **Date:** 2026-10-08
- **Deciders:** Alex (owner)
- **Implements:** D4, D23, D20 (the RLS transaction every door runs in), D34 (no act-as), D57 (`inbox_slug`)
- **Amends:** none
- **Builds on:** 0002 D2 (the rename PR), 0003 D5 (where the SQL lives)
- **Context:** Access (the boundary every other context's RLS keys on); Platform (globals and the Platform Admin are outside it)

## Context

**What:** what a tenant row is, what it is called, how a policy finds it, and what is deliberately absent. **Why:** midday is multi-user (`teams`, `users_on_team`, `user_invites`, roles, Polar plan columns) and every query takes a `teamId`; Nech is one person per Space, so the membership machinery is dead weight and a privacy surface, yet the owner wants the tenant boundary kept so a shared Space later is a membership row, not a migration of every table. **How:** rename once, keep the `(db, spaceId, …)` query shape, one RLS helper, a trigger that creates the Space at sign-up, and a glossary that forbids the old words.

Verified at `midday@e5f45ed0d`:

| Fact | Evidence |
|---|---|
| Tenant table and membership | `packages/db/src/schema.ts:1654` `teams`, `:2325` `users`, `users_on_team`, `user_invites` |
| Tenant column on every table | `team_id` with `*_team_id_idx` indexes (e.g. `bank_connections_team_id_idx` at `:1421`) |
| A constraint Nech drops | `:1430` `unique("unique_bank_connections").on(institutionId, teamId)` — one Connection per Institution |
| The RLS helper midday keeps only in its hosted project | `private.get_teams_for_authenticated_user()` (research §corrections) — authored fresh here |
| The RLS transaction shape Nech ports | `shocking-energy:apps/api/src/trpc/middleware/rls.ts:43-48` — one `set_config` statement for `request.jwt.claims` and role inside a transaction |
| The Platform Admin shape | `cadae ADR 0012` — `private.platform_admin(user_id, capabilities)` with capability bits; D34 adopts it without act-as |

## Decisions

### D1 — `spaces` is the tenant; one per User, created at sign-up

```
spaces(id uuid pk, owner_id uuid not null unique references users(id),
       base_currency char(3) not null references currencies(code),
       home_country char(2), inbox_slug text unique, inbox_slug_rotated_at timestamptz,
       plan text not null default 'beta', flags text[] not null default '{}',
       created_at timestamptz not null default now())
users(id uuid pk references auth.users(id), locale text, timezone text, date_format text, home_country char(2))
```

A trigger on `auth.users` insert creates the `users` row and its Space with `base_currency` null-until-onboarding (the onboarding wizard sets it; ADR 0003 D4). `owner_id` is unique: the schema cannot hold two Spaces for one User. `plan` is reserved (D41: free beta, billing in fog); `flags` carries per-Space feature switches.

### D2 — The rename is mechanical and total (B01/S2, ADR 0002 D2)

`teams` → `spaces`; `team_id` → `space_id`; `teamId` → `spaceId`; `users_on_team`, `user_invites`, roles and Polar columns dropped. midday's `(db, spaceId, …)` query signature stays so ported queries keep their shape. The glossary forbids `team`, `organisation` and the sibling word for a shared working area; `docs:check` `forbidden-words` greps code, docs and copy for `team` as an identifier or a word (headers quoting a midday path are allow-listed by the provenance leg).

### D3 — One RLS helper; `space_id` is the leading column of every tenant policy

```sql
create function private.space_ids_for_user() returns setof uuid
language sql stable security definer set search_path = '' as $$
  select id from public.spaces where owner_id = (select auth.uid())
$$;
```

Every tenant table has `space_id uuid not null references spaces(id)` first in its composite indexes and policies of the form `using (space_id in (select private.space_ids_for_user()))`; the `(select …)` keeps Postgres' initPlan cache so the helper runs once per statement. It returns a set, not a scalar, so a shared-Space membership later changes the function body and nothing else. Every door runs inside a transaction that sets `request.jwt.claims` and the role (`shocking-energy:…/rls.ts` shape; the ladder and the roles matrix are ADR 0009).

### D4 — No multi-user UI; the only other principal is a Platform Admin through the audited door

No invites, members, roles, sharing or act-as (D34: `superAdminProcedure` is capability-scoped, AAL2, audited, and never impersonates). Globals (`merchants*`, `institutions`, `securities*`, `fx_rates`, `currencies`, global `categories`) have no `space_id` and are written only by the superadmin door or system jobs (design rule 8); every other table carries `space_id`. The staff table is `private.platform_admin` (glossary, singular everywhere). Shared Spaces are fog (`decision-log.md` DF-13): the data model admits a membership row, the product does not.

### D5 — Space-scoped identifiers

`inbox_slug` is random and rotatable (`inbox_rotate_address` door; `inbox_slug_rotated_at`), giving `{slug}@inbox.nech.ai` (D57). API keys and OAuth tokens live in `private` and reference the Space (ADR 0009). A Connection is not unique per Institution: midday's `unique_bank_connections` is dropped (several Connections at one bank, and a relink that supersedes an older Connection — ADR 0014).

## Consequences

- Easier: every query, policy, job payload and door carries one id; "whose row is this" has one answer; a shared Space is one function body and one table away.
- Harder: B01's rename touches ≈ every file; a ported midday query that assumed `users_on_team` is rewritten.
- Forbidden: a tenant table without `space_id`; a policy keyed on `auth.uid()` directly; a second Space for a User; `team` anywhere; an act-as session; a membership table before the shared-Space decision.
- Migrations: B02 — `users`, `spaces`, the sign-up trigger, `private.space_ids_for_user()`, the policy template every later `NN_*.sql` copies.
- Tests that prove it: pgTAP per tenant table — owner reads own rows, a second user reads none, `anon` reads none (D20's "pgTAP per table"); `forbidden-words`; a trigger test (sign-up → exactly one Space); persona review (owner / other user / scoped token / Platform Admin / `nech_jobs`) in B31.
- Landed by: B01/S2 (rename), B02/S1 (schema + helper + pgTAP template).

## Alternatives considered

- **No tenant row — `user_id` on every table.** Rejected: a shared Space would then be a migration of every table; the glossary's Space already names the boundary.
- **Keep `teams` as the name.** Rejected: the word carries midday's multi-user semantics into copy and code; D23.
- **Multi-user from day one with a single-member default.** Rejected: roles, invites and act-as are privacy and review surface without a user (plan §Out of scope).
- **A scalar helper `private.space_id_for_user()`.** Rejected: the set-returning form costs nothing now and avoids rewriting every policy later.

## Open questions

Each row carries its default and decide-by. Wayfinder tickets are tracked on the Map (G-tickets also in `docs/product/decision-log.md` §2); a row without a ticket is decided by the landing brief's session and mirrored in that brief's Open questions (ADR 0010 D3).

| Question | Default | Decide by |
|---|---|---|
| Shared Spaces: membership semantics, invites, privacy (DF-13) | not built; fog | after M6 |
| Is `spaces.owner_id` the canonical pointer, or does `users` also carry `space_id` for cheap joins? | `spaces.owner_id` only; a view `private.user_space` for joins | B02/S1 |
| GDPR delete order (Space → Connections → providers → KYC → `auth.users`) | cascade job `export.space` / `platform.delete_space` in B31 | B31 |
