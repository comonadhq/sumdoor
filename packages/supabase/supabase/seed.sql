-- Local seed. The two runtime roles get their local passwords here and never in a migration
-- (B02 contract; docs/DEPLOYMENT.md §5.5). Hosted passwords come from the migrate job (B04/S4).
alter role sumdoor_api password 'sumdoor_api';
alter role sumdoor_jobs password 'sumdoor_jobs';

-- Each persona is an auth user with an email identity, so GoTrue can sign it in.
-- The market of each persona is seed data, never a default in code (D58, ADR 0012 D1).
do $seed$
begin
  with persona (id, email) as (
    values
      ('00000000-0000-4000-8000-000000000001'::uuid, 'owner@sumdoor.localhost'),
      ('00000000-0000-4000-8000-000000000002'::uuid, 'other@sumdoor.localhost'),
      ('00000000-0000-4000-8000-000000000003'::uuid, 'admin@sumdoor.localhost')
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
  where u.email in ('owner@sumdoor.localhost', 'other@sumdoor.localhost', 'admin@sumdoor.localhost')
  on conflict (provider_id, provider) do nothing;

  -- onboarded_at is stamped only for a Space whose home country and Base currency were just set
  -- (DZ-77: both are set before onboarded_at).
  with onboarding (email, home_country, base_currency, locale, timezone) as (
    values
      ('owner@sumdoor.localhost', 'GB', 'GBP', 'en-GB', 'Europe/London'),
      ('other@sumdoor.localhost', 'DE', 'EUR', 'de-DE', 'Europe/Berlin'),
      ('admin@sumdoor.localhost', 'GB', 'GBP', 'en-GB', 'Europe/London')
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

  insert into private.platform_admin (user_id, capabilities)
  values ('00000000-0000-4000-8000-000000000003', array['governance'])
  on conflict do nothing;

  -- Source: ADR 0011 D4 (the read scopes); B05 Contracts › API keys (key shape, sha256, hint).
  insert into private.api_keys (space_id, user_id, name, hash, hint, scopes)
  select
    s.id, s.owner_id, 'pat-read', encode(sha256(convert_to(k.key, 'UTF8')), 'hex'), right(k.key, 4),
    array[
      'profile.read', 'accounts.read', 'connections.read', 'transactions.read', 'transfers.read',
      'merchants.read', 'categories.read', 'rules.read', 'recurring.read', 'budgets.read', 'debts.read',
      'investments.read', 'trips.read', 'inbox.read', 'documents.read', 'reports.read', 'insights.read',
      'webhooks.read'
    ]
  from public.spaces s
  cross join (values ('sumdoor_pat_seedPatReadLocalStacksOnlySyntheticKey00000')) k (key)
  where s.owner_id = '00000000-0000-4000-8000-000000000001'
  on conflict do nothing;
end
$seed$;
