-- Local seed, one statement: `supabase db query -f` (the `db:seed` script) sends the file as a single
-- prepared statement and refuses a second command, so everything runs inside one DO block.
--
-- The two runtime roles get their local passwords here and never in a migration (B02 contract;
-- docs/DEPLOYMENT.md §5.5). Hosted passwords come from the migrate job (B04/S4).
--
-- Personas (B02/S2; RUNBOOK §local, "Seeded personas"). Each is an auth user with an email
-- identity, so the sign-up trigger creates its `users` row and Space exactly as a real sign-up does
-- and GoTrue can sign it in; the onboarding answers are then written as `profile.update` will write
-- them (DZ-77). The owner's market is seeded data, never a default in code (D58, ADR 0012 D1):
-- GBP / GB / Europe/London. The other User is onboarded in a second market. Idempotent: a second run
-- inserts nothing, rewrites the same values and keeps the first onboarded_at. B04/S5 adds the
-- remaining personas.
do $seed$
begin
  alter role nech_api password 'nech_api';
  alter role nech_jobs password 'nech_jobs';

  with persona (id, email) as (
    values
      ('00000000-0000-4000-8000-000000000001'::uuid, 'owner@nech.localhost'),
      ('00000000-0000-4000-8000-000000000002'::uuid, 'other@nech.localhost')
  )
  insert into auth.users (
    instance_id, id, aud, role, email, email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
    created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change
  )
  select
    '00000000-0000-0000-0000-000000000000', p.id, 'authenticated', 'authenticated', p.email, now(),
    '{"provider":"email","providers":["email"]}', '{}', now(), now(), '', '', '', ''
  from persona p
  on conflict do nothing;

  insert into auth.identities (provider_id, user_id, identity_data, provider, created_at, updated_at)
  select
    u.id::text, u.id, jsonb_build_object('sub', u.id::text, 'email', u.email, 'email_verified', true),
    'email', now(), now()
  from auth.users u
  where u.email in ('owner@nech.localhost', 'other@nech.localhost')
  on conflict (provider_id, provider) do nothing;

  -- onboarded_at is stamped only for a Space whose home country and Base currency were just set
  -- (DZ-77: both are set before onboarded_at).
  with onboarding (email, home_country, base_currency, locale, timezone) as (
    values
      ('owner@nech.localhost', 'GB', 'GBP', 'en-GB', 'Europe/London'),
      ('other@nech.localhost', 'DE', 'EUR', 'de-DE', 'Europe/Berlin')
  ),
  onboarded_spaces as (
    update public.spaces s
    set home_country = o.home_country, base_currency = o.base_currency
    from onboarding o
    join auth.users u on u.email = o.email
    where s.owner_id = u.id
    returning s.owner_id
  )
  update public.users pu
  set locale = o.locale, timezone = o.timezone, onboarded_at = coalesce(pu.onboarded_at, now())
  from onboarding o
  join auth.users u on u.email = o.email
  where pu.id = u.id and pu.id in (select owner_id from onboarded_spaces);
end
$seed$;
