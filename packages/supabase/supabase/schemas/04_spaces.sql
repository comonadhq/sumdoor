-- Context: Access · Block: B02/S2 · Band: 00–09 (spine)
-- `spaces`, the tenant: one per User, created with the `users` row by the sign-up trigger
-- `private.handle_new_user()` on `auth.users` (ADR 0004 D1). `home_country`, `base_currency` and
-- `users.onboarded_at` stay null until onboarding — no market default in SQL (ADR 0012 D1, DZ-77).
-- `plan` is written only as `sumdoor_service` on a service transaction (DZ-79, ADR 0020 D4; DS-72): the
-- `authenticated` and `sumdoor_jobs` UPDATE grants are column-listed and omit it, and omit the Inbox
-- slug too, which only a service transaction rotates (DS-74). The `updated_at` trigger is attached in
-- 08_functions.sql and the broadcast trigger in 09_realtime.sql, each beside its function.

create table public.spaces (
  id uuid not null default gen_random_uuid(),
  owner_id uuid not null,
  name text,
  base_currency char(3),
  home_country char(2),
  inbox_slug text not null,
  inbox_slug_rotated_at timestamptz,
  plan text not null default 'beta',
  flags text[] not null default '{}',
  settings jsonb not null default '{}',
  last_active_at date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint spaces_pkey primary key (id),
  constraint spaces_owner_id_key unique (owner_id),
  constraint spaces_owner_id_fkey foreign key (owner_id) references public.users (id) on delete cascade,
  constraint spaces_base_currency_fkey foreign key (base_currency) references public.currencies (code),
  constraint spaces_base_currency_check check (base_currency <> 'XXX'),
  constraint spaces_home_country_fkey foreign key (home_country) references public.countries (code),
  constraint spaces_inbox_slug_key unique (inbox_slug),
  constraint spaces_inbox_slug_check check (inbox_slug ~ '^[0-9a-hjkmnp-tv-z]{10}$'),
  constraint spaces_plan_check check (plan in ('beta', 'trial', 'core', 'connected', 'comp', 'lapsed'))
);

comment on table public.spaces is
  'The tenant: one Space per User, created at sign-up; the RLS boundary every Space table keys on (ADR 0004). retention: {"rules":[{"keep":"space_life","action":"delete"}],"export":true}';
comment on column public.spaces.id is
  'the Space id; the space_id every Space table carries references it';
comment on column public.spaces.owner_id is
  'the User who owns the Space; unique, so a User holds exactly one Space (ADR 0004 D1)';
comment on column public.spaces.name is
  'optional; the name the User gave the Space, shown in the shell; null until the User sets one';
comment on column public.spaces.base_currency is
  'the currency reports, budgets and net worth convert into; set at onboarding, then changed only by ledger.recompute_base (ADR 0003 D4, ADR 0012 D2); never XXX';
comment on column public.spaces.home_country is
  'the country whose tax year, local Categories and connect-flow default the Space uses';
comment on column public.spaces.inbox_slug is
  'the random local part of the Space''s Inbox address {slug}@inbox.sumdoor.com, from util.generate_inbox(); rotatable (D57)';
comment on column public.spaces.inbox_slug_rotated_at is
  'when the Inbox address was last rotated; null until the first rotation';
comment on column public.spaces.plan is
  'Entitlement set read by requirePlan; written only by the billing service and the superadmin door (DZ-79, ADR 0020)';
comment on column public.spaces.flags is
  'per-Space feature switches (ADR 0004 D1)';
comment on column public.spaces.settings is
  'per-Space preferences, keyed as domain/model.md lists them (budgets, Sankey basis, recurring detection, notifications); a key is absent until set';
comment on column public.spaces.last_active_at is
  'when the User last used the Space; drives the 24-month inactivity erasure and its warnings (DZ-81)';
comment on column public.spaces.created_at is
  'when the Space was created, at sign-up';
comment on column public.spaces.updated_at is
  'when the row last changed; kept by util.set_updated_at()';

alter table public.spaces enable row level security;
alter table public.spaces force row level security;

create policy spaces_select_own on public.spaces
  for select to authenticated
  using (owner_id = (select auth.uid()));
create policy spaces_update_own on public.spaces
  for update to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

-- Grants. No INSERT or DELETE for any runtime role: the sign-up trigger writes the row and the auth
-- user's deletion cascades through `users` to it. UPDATE is column-listed for every runtime role,
-- so none of them holds it on id, owner_id, created_at or updated_at (DS-74):
--   authenticated  only what a User's door sets: name, Base currency, home country, settings. Never
--                  plan (DZ-79); never the Inbox slug, because a User who could choose it could take
--                  a slug another Space has just rotated away from and receive that Space's mail;
--                  never flags; never last_active_at, which the principal resolver writes
--                  (ADR 0022 D5).
--   sumdoor_jobs      the same plus flags and last_active_at; never plan or the Inbox slug.
--   sumdoor_service   every writable column: the service rungs set plan (billing, the superadmin door)
--                  and rotate the Inbox slug from util.generate_inbox() (B19's inbox_rotate_address).
-- `service_role` is no runtime role: owner-run tooling only, it keeps Supabase's table-wide default
-- grants in `public` (ADR 0009 D4).
revoke all on table public.spaces from public, anon;
grant select on table public.spaces to authenticated, sumdoor_service, sumdoor_jobs;
grant update (name, base_currency, home_country, settings) on table public.spaces to authenticated;
grant update (
  name, base_currency, home_country, flags, settings, last_active_at
) on table public.spaces to sumdoor_jobs;
grant update (
  name, base_currency, home_country, inbox_slug, inbox_slug_rotated_at, plan, flags, settings,
  last_active_at
) on table public.spaces to sumdoor_service;

-- The sign-up trigger: one `users` row, one `spaces` row and its Inbox slug, 1:1 with the auth user.
-- It reads only the auth user's id and email — never an OAuth name or picture (DZ-81) — and leaves
-- every market fact null. Client-generated ids and no RETURNING (AGENTS.md §9). A slug collision
-- (2^50 values) is retried twice before the sign-up fails. SECURITY DEFINER so GoTrue's role needs no
-- grant here; EXECUTE goes to no role, because a trigger fires without it.
create function private.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  new_space_id uuid := gen_random_uuid();
  attempt integer := 0;
  failed_constraint text;
begin
  insert into public.users (id, email) values (new.id, new.email);
  loop
    attempt := attempt + 1;
    begin
      insert into public.spaces (id, owner_id, inbox_slug)
      values (new_space_id, new.id, util.generate_inbox());
      exit;
    exception when unique_violation then
      get stacked diagnostics failed_constraint = constraint_name;
      if failed_constraint is distinct from 'spaces_inbox_slug_key' or attempt >= 3 then
        raise;
      end if;
    end;
  end loop;
  return new;
end;
$$;

comment on function private.handle_new_user() is
  'Sign-up trigger on auth.users: creates the users row, the Space and its Inbox slug; reads no OAuth name or picture (ADR 0004 D1, DZ-81).';

revoke all on function private.handle_new_user() from public;

create trigger handle_new_user
  after insert on auth.users
  for each row execute function private.handle_new_user();

-- An email change: Supabase Auth writes the confirmed address to auth.users only, so this trigger
-- copies it to users.email, where Sumdoor's service emails go (DS-76). SECURITY DEFINER for the same
-- reason as the sign-up trigger; EXECUTE goes to no role.
create function private.sync_user_email()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.users set email = new.email where id = new.id;
  return new;
end;
$$;

comment on function private.sync_user_email() is
  'Email-change trigger on auth.users: keeps users.email equal to the Supabase Auth email (DS-76).';

revoke all on function private.sync_user_email() from public;

create trigger sync_user_email
  after update of email on auth.users
  for each row when (old.email is distinct from new.email)
  execute function private.sync_user_email();
