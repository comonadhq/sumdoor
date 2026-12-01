-- Context: Access · Block: B02/S2 · Band: 00–09 (spine)
-- `users`: one row per Supabase Auth user, written at sign-up by `private.handle_new_user()`
-- (04_spaces.sql) and removed with the auth user (ADR 0004 D1, ADR 0022 D3). No home country (it lives
-- on `spaces`, DZ-77), no avatar (DZ-81), and no market default in SQL (ADR 0012 D1). Policies
-- compare `(select auth.uid())` directly, so they need no helper from a later file; the
-- `updated_at` trigger is attached in 08_functions.sql, beside `util.set_updated_at()`.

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
  'the sign-in email Supabase Auth holds for the User, copied at sign-up and kept equal to it by private.sync_user_email(); where Sumdoor''s service emails go';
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
  'the version of Sumdoor''s Terms the User accepted, confirming they are 18 or over; onboarding asks again when the Terms change (DZ-77)';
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
-- email, created_at or updated_at; `sumdoor_jobs` and `sumdoor_service` read only.
revoke all on table public.users from public, anon;
grant select on table public.users to authenticated, sumdoor_service, sumdoor_jobs;
grant update (
  full_name, locale, timezone, date_format, number_format, onboarded_at, checklist_dismissed_at,
  analytics_consent, analytics_consent_at, terms_version, terms_accepted_at
) on table public.users to authenticated;
