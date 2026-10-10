-- stack lane: ops
-- Context: Access · Block: B02/S2 · Band: 00–09
-- Hand-written from schemas/03_users.sql and schemas/04_spaces.sql, because the local `db diff`
-- never reads schemas/ (AGENTS.md §9); B02/S4's schema-drift check proves the two agree.

-- schemas/03_users.sql

create table public.users (
  id uuid not null,
  email text,
  full_name text,
  locale text,
  timezone text,
  date_format text,
  number_format text,
  onboarded_at timestamptz,
  checklist_dismissed_at timestamptz,
  analytics_consent text,
  analytics_consent_at timestamptz,
  terms_version text,
  terms_accepted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint users_pkey primary key (id),
  constraint users_id_fkey foreign key (id) references auth.users (id) on delete cascade,
  constraint users_analytics_consent_check check (analytics_consent in ('granted', 'denied'))
);

comment on table public.users is
  'One row per Supabase Auth user, created at sign-up by private.handle_new_user() and removed with the auth user (ADR 0004 D1, ADR 0022 D3). retention: {"rules":[{"keep":"space_life","action":"delete"}],"export":true}';
comment on column public.users.id is
  'the Supabase Auth user id; the row is deleted with the auth user';
comment on column public.users.email is
  'the sign-in email Supabase Auth holds for the User, copied at sign-up and kept equal to it by private.sync_user_email(); where Nech''s service emails go';
comment on column public.users.full_name is
  'optional; the name the User typed in Settings › General, used to greet the User in the shell, emails and the Assistant; never copied from OAuth, never sent to a Provider';
comment on column public.users.locale is
  'BCP 47 tag that numbers, dates and week starts render with through Intl (ADR 0012 D5); null until onboarding sets it';
comment on column public.users.timezone is
  'IANA time zone the User''s dates, day boundaries and notice times are computed in; null until onboarding sets it';
comment on column public.users.date_format is
  'optional per-User date format override; null means the locale''s CLDR pattern (ADR 0012 D5)';
comment on column public.users.number_format is
  'optional per-User number format override; null means the locale''s CLDR pattern (ADR 0012 D5)';
comment on column public.users.onboarded_at is
  'when the User saved home country and Base currency; until set, the dashboard redirects to /onboarding and Space mutations answer 409';
comment on column public.users.checklist_dismissed_at is
  'when the User hid Home''s Get started checklist';
comment on column public.users.analytics_consent is
  'the User''s answer on dashboard analytics: browser capture starts only after granted, server events stop on denied (DZ-81)';
comment on column public.users.analytics_consent_at is
  'when the User gave that answer';
comment on column public.users.terms_version is
  'the version of Nech''s Terms the User accepted, confirming they are 18 or over; onboarding asks again when the Terms change (DZ-77)';
comment on column public.users.terms_accepted_at is
  'when the User accepted that version';
comment on column public.users.created_at is
  'when the User signed up';
comment on column public.users.updated_at is
  'when the row last changed; kept by util.set_updated_at()';

alter table public.users enable row level security;
alter table public.users force row level security;

create policy users_select_own on public.users
  for select to authenticated
  using (id = (select auth.uid()));
create policy users_update_own on public.users
  for update to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

-- Grants. No INSERT or DELETE for any runtime role: the sign-up trigger writes the row and the auth
-- user's deletion removes it. `authenticated` updates only the columns the User owns — never id,
-- email, created_at or updated_at; `nech_jobs` and `nech_service` read only.
revoke all on table public.users from public, anon;
grant select on table public.users to authenticated, nech_service, nech_jobs;
grant update (
  full_name, locale, timezone, date_format, number_format, onboarded_at, checklist_dismissed_at,
  analytics_consent, analytics_consent_at, terms_version, terms_accepted_at
) on table public.users to authenticated;

-- schemas/04_spaces.sql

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
  'the random local part of the Space''s Inbox address {slug}@inbox.nech.ai, from util.generate_inbox(); rotatable (D57)';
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
--   nech_jobs      the same plus flags and last_active_at; never plan or the Inbox slug.
--   nech_service   every writable column: the service rungs set plan (billing, the superadmin door)
--                  and rotate the Inbox slug from util.generate_inbox() (B19's inbox_rotate_address).
-- `service_role` is no runtime role: owner-run tooling only, it keeps Supabase's table-wide default
-- grants in `public` (ADR 0009 D4).
revoke all on table public.spaces from public, anon;
grant select on table public.spaces to authenticated, nech_service, nech_jobs;
grant update (name, base_currency, home_country, settings) on table public.spaces to authenticated;
grant update (
  name, base_currency, home_country, flags, settings, last_active_at
) on table public.spaces to nech_jobs;
grant update (
  name, base_currency, home_country, inbox_slug, inbox_slug_rotated_at, plan, flags, settings,
  last_active_at
) on table public.spaces to nech_service;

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
-- copies it to users.email, where Nech's service emails go (DS-76). SECURITY DEFINER for the same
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
