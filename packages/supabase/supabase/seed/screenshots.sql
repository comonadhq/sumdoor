-- Context: Access · Block: B04/S5 · Band: 00–09 · step 8 (seed)
do $screenshots$
begin
  with persona (id, email) as (
    values
      ('00000000-0000-4000-8000-000000000004'::uuid, 'fresh@sumdoor.localhost'),
      ('00000000-0000-4000-8000-000000000005'::uuid, 'empty@sumdoor.localhost')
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
  where u.email in ('fresh@sumdoor.localhost', 'empty@sumdoor.localhost')
  on conflict (provider_id, provider) do nothing;

  with onboarded_spaces as (
    update public.spaces s
    set home_country = 'US', base_currency = 'USD'
    from auth.users u
    where u.email = 'empty@sumdoor.localhost' and s.owner_id = u.id
    returning s.owner_id
  )
  update public.users pu
  set locale = 'en-US', timezone = 'America/New_York', onboarded_at = coalesce(pu.onboarded_at, now())
  where pu.id in (select owner_id from onboarded_spaces);
end
$screenshots$;
