-- Context: Access · Platform · Agentic · Block: B04/S5 · Band: 00–09 · step 8 (seed)
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;

select plan(7);

select results_eq(
  $$ select u.email::text, s.home_country::text, s.base_currency::text, pu.locale, pu.timezone
     from auth.users u
     join public.users pu on pu.id = u.id
     join public.spaces s on s.owner_id = u.id
     where u.email in ('owner@sumdoor.localhost', 'other@sumdoor.localhost', 'admin@sumdoor.localhost')
     order by u.email desc $$,
  $$ values ('owner@sumdoor.localhost', 'GB', 'GBP', 'en-GB', 'Europe/London'),
            ('other@sumdoor.localhost', 'DE', 'EUR', 'de-DE', 'Europe/Berlin'),
            ('admin@sumdoor.localhost', 'GB', 'GBP', 'en-GB', 'Europe/London') $$,
  'the owner is seeded GB / GBP / en-GB / Europe/London (D58), the other User DE / EUR / de-DE / Europe/Berlin, the Platform Admin GB / GBP'
);
select is(
  (select count(*)::int from public.users pu join auth.users u on u.id = pu.id
   where u.email in ('owner@sumdoor.localhost', 'other@sumdoor.localhost', 'admin@sumdoor.localhost')
     and pu.onboarded_at is not null),
  3, 'the three personas are onboarded: onboarded_at is set beside home country and Base currency (DZ-77)'
);
select is(
  (select count(*)::int from auth.identities i join auth.users u on u.id = i.user_id
   where u.email in ('owner@sumdoor.localhost', 'other@sumdoor.localhost', 'admin@sumdoor.localhost')
     and i.provider = 'email' and u.email_confirmed_at is not null),
  3, 'each persona is a confirmed auth user with an email identity, so local Auth can sign it in'
);
select is(
  (select count(*)::int from public.spaces s join auth.users u on u.id = s.owner_id
   where u.email in ('owner@sumdoor.localhost', 'other@sumdoor.localhost', 'admin@sumdoor.localhost')
     and s.inbox_slug ~ '^[0-9a-hjkmnp-tv-z]{10}$'),
  3, 'each persona holds the one Space the sign-up trigger made, with its generated Inbox slug'
);
select results_eq(
  $$ select u.email::text, k.space_id = s.id, k.name, k.prefix, k.hint, k.scopes, k.disabled_tools,
            k.hash, k.expires_at, k.revoked_at
     from private.api_keys k
     join auth.users u on u.id = k.user_id
     join public.spaces s on s.owner_id = u.id $$,
  $$ values ('owner@sumdoor.localhost', true, 'pat-read', 'sumdoor_pat_', '0000',
             array['profile.read', 'accounts.read', 'connections.read', 'transactions.read',
                   'transfers.read', 'merchants.read', 'categories.read', 'rules.read',
                   'recurring.read', 'budgets.read', 'debts.read', 'investments.read', 'trips.read',
                   'inbox.read', 'documents.read', 'reports.read', 'insights.read', 'webhooks.read'],
             '{}'::text[],
             encode(sha256(convert_to('sumdoor_pat_seedPatReadLocalStacksOnlySyntheticKey00000', 'UTF8')), 'hex'),
             null::timestamptz, null::timestamptz) $$,
  'pat-read is the one API key: the owner''s, in the owner''s Space, every read scope, its hash the sha256 of the seeded key'
);

select results_eq(
  $$ select u.email::text, s.home_country::text, s.base_currency::text, pu.locale, pu.timezone,
            pu.onboarded_at is not null
     from auth.users u
     join public.users pu on pu.id = u.id
     join public.spaces s on s.owner_id = u.id
     where u.email in ('fresh@sumdoor.localhost', 'empty@sumdoor.localhost')
     order by u.email desc $$,
  $$ values ('fresh@sumdoor.localhost', null, null, null, null, false),
            ('empty@sumdoor.localhost', 'US', 'USD', 'en-US', 'America/New_York', true) $$,
  'seed/screenshots.sql gives fresh@ a Space that is not onboarded and empty@ one onboarded US / USD / en-US / America/New_York (DZ-77)'
);
select is(
  (select count(*)::int from auth.identities i join auth.users u on u.id = i.user_id
   where u.email in ('fresh@sumdoor.localhost', 'empty@sumdoor.localhost')
     and i.provider = 'email' and u.email_confirmed_at is not null),
  2, 'fresh@ and empty@ are confirmed auth users with an email identity, so a screenshot run can sign each in'
);

select * from finish();
rollback;
