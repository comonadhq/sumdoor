-- Context: Access · Block: B02/S2 · Band: 00–09
-- seed.sql's personas (B02/S2 Scope; RUNBOOK §local, "Seeded personas"; D58; ADR 0012 D1): the owner
-- in GB / GBP / Europe/London and other@nech.localhost in a second market, each a real sign-up — an
-- auth user with an email identity, the trigger's users row and Space — that has finished onboarding.
-- The market facts come from the seed, never from a default in SQL: spaces.test.sql shows a fresh
-- sign-up has none. `supabase db reset` runs seed.sql before this file, and check.yml replays the seed
-- a second time to prove the replay changes nothing. Read-only: no seeded row is borrowed or changed.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;

select plan(4);

select results_eq(
  $$ select u.email::text, s.home_country::text, s.base_currency::text, pu.locale, pu.timezone
     from auth.users u
     join public.users pu on pu.id = u.id
     join public.spaces s on s.owner_id = u.id
     where u.email in ('owner@nech.localhost', 'other@nech.localhost')
     order by u.email desc $$,
  $$ values ('owner@nech.localhost', 'GB', 'GBP', 'en-GB', 'Europe/London'),
            ('other@nech.localhost', 'DE', 'EUR', 'de-DE', 'Europe/Berlin') $$,
  'the owner is seeded GB / GBP / en-GB / Europe/London (D58), the other User DE / EUR / de-DE / Europe/Berlin'
);
select is(
  (select count(*)::int from public.users pu join auth.users u on u.id = pu.id
   where u.email in ('owner@nech.localhost', 'other@nech.localhost') and pu.onboarded_at is not null),
  2, 'both personas are onboarded: onboarded_at is set beside home country and Base currency (DZ-77)'
);
select is(
  (select count(*)::int from auth.identities i join auth.users u on u.id = i.user_id
   where u.email in ('owner@nech.localhost', 'other@nech.localhost')
     and i.provider = 'email' and u.email_confirmed_at is not null),
  2, 'each persona is a confirmed auth user with an email identity, so local Auth can sign it in'
);
select is(
  (select count(*)::int from public.spaces s join auth.users u on u.id = s.owner_id
   where u.email in ('owner@nech.localhost', 'other@nech.localhost')
     and s.inbox_slug ~ '^[0-9a-hjkmnp-tv-z]{10}$'),
  2, 'each persona holds the one Space the sign-up trigger made, with its generated Inbox slug'
);

select * from finish();
rollback;
