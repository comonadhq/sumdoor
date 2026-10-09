-- Context: Access · Block: B02/S2
-- users and spaces: the sign-up trigger creates exactly one users row and one Space with an Inbox slug
-- and no market fact; an Auth email change reaches users.email (DS-76); owner_id is unique; the owner reads exactly one Space and another User none
-- (ADR 0004 D1, D3; DZ-77). Users are simulated by inserting into auth.users and setting
-- request.jwt.claims inside the transaction.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
-- pgTAP's functions, when this transaction creates them, start callable by no one (DS-73); the acting
-- roles below need them, for this transaction only.
grant execute on all functions in schema extensions to public;

select plan(43);

-- Shape.
select has_table('public', 'users', 'public.users exists');
select has_table('public', 'spaces', 'public.spaces exists');
select ok(
  (select bool_and(relrowsecurity and relforcerowsecurity) from pg_class
   where oid in ('public.users'::regclass, 'public.spaces'::regclass)),
  'users and spaces enable and force row level security'
);
select has_trigger('auth', 'users', 'handle_new_user', 'auth.users carries the sign-up trigger');
select is_definer('private', 'handle_new_user', array[]::name[], 'handle_new_user is SECURITY DEFINER');
select is(
  (select proconfig from pg_proc where oid = 'private.handle_new_user()'::regprocedure),
  array['search_path=""'],
  'handle_new_user runs with an empty search_path'
);
select is_empty(
  $$ select r from unnest(array['anon','authenticated','nech_api','nech_service','nech_jobs']) r
     where has_function_privilege(r, 'private.handle_new_user()', 'EXECUTE') $$,
  'handle_new_user is executable by no runtime role'
);
select has_trigger('auth', 'users', 'sync_user_email', 'auth.users carries the email-change trigger');
select ok(
  (select prosecdef and proconfig = array['search_path=""'] from pg_proc
   where oid = 'private.sync_user_email()'::regprocedure),
  'sync_user_email is SECURITY DEFINER with an empty search_path'
);
select is_empty(
  $$ select r from unnest(array['anon','authenticated','nech_api','nech_service','nech_jobs']) r
     where has_function_privilege(r, 'private.sync_user_email()', 'EXECUTE') $$,
  'sync_user_email is executable by no runtime role'
);
select is_empty(
  $$ select tablename || '.' || policyname from pg_policies
     where schemaname = 'public' and tablename in ('users', 'spaces')
       and (coalesce(qual, '') || coalesce(with_check, '')) not like '%( SELECT auth.uid() AS uid)%' $$,
  'every users and spaces policy compares (select auth.uid()), the initPlan shape'
);

-- Purpose and retention (D68, DZ-81): S3's purpose and retention suites walk every table; these hold
-- users and spaces to it from their first migration.
select is_empty(
  $$ select c.relname || '.' || a.attname from pg_attribute a join pg_class c on c.oid = a.attrelid
     where c.oid in ('public.users'::regclass, 'public.spaces'::regclass) and a.attnum > 0
       and not a.attisdropped and coalesce(col_description(a.attrelid, a.attnum), '') = '' $$,
  'every users and spaces column states its purpose'
);
select is(
  (select array_agg(substring(obj_description(t, 'pg_class') from 'retention: (.*)$')::jsonb #>> '{rules,0,keep}'
                    order by t::text)
   from unnest(array['public.spaces'::regclass, 'public.users'::regclass]) t),
  array['space_life', 'space_life'],
  'users and spaces end their comment with a parseable space_life retention clause'
);

-- Sign-up: the owner arrives with an OAuth-style name and picture, which the trigger must not read.
insert into auth.users (id, email, raw_user_meta_data) values
  ('11111111-1111-4111-8111-111111111111', 'spaces-owner@test.nech.localhost',
   '{"full_name":"OAuth Name","name":"OAuth Name","avatar_url":"https://example.com/a.png","picture":"https://example.com/p.png"}'),
  ('22222222-2222-4222-8222-222222222222', 'spaces-other@test.nech.localhost', '{}');

select is(
  (select count(*)::int from public.users where id = '11111111-1111-4111-8111-111111111111'),
  1, 'sign-up creates exactly one users row'
);
select is(
  (select count(*)::int from public.spaces where owner_id = '11111111-1111-4111-8111-111111111111'),
  1, 'sign-up creates exactly one Space, owned by the new User'
);
select matches(
  (select inbox_slug from public.spaces where owner_id = '11111111-1111-4111-8111-111111111111'),
  '^[0-9a-hjkmnp-tv-z]{10}$',
  'the Space has a 10-character Crockford base32 Inbox slug'
);
select ok(
  (select home_country is null and base_currency is null
   from public.spaces where owner_id = '11111111-1111-4111-8111-111111111111'),
  'home_country and base_currency are null until onboarding (ADR 0012 D1)'
);
select ok(
  (select onboarded_at is null and locale is null and timezone is null
   from public.users where id = '11111111-1111-4111-8111-111111111111'),
  'onboarded_at, locale and timezone are null until onboarding'
);
select is(
  (select plan from public.spaces where owner_id = '11111111-1111-4111-8111-111111111111'),
  'beta', 'a new Space starts on the beta plan'
);
select is(
  (select full_name from public.users where id = '11111111-1111-4111-8111-111111111111'),
  null, 'the trigger reads no OAuth name: full_name stays null'
);
select is(
  (select email from public.users where id = '11111111-1111-4111-8111-111111111111'),
  'spaces-owner@test.nech.localhost', 'users.email is the auth email'
);
-- An email change confirmed by Supabase Auth lands on auth.users only; users.email must follow it,
-- or Nech's service emails keep going to the old address (DS-76).
update auth.users set email = 'spaces-owner-new@test.nech.localhost'
where id = '11111111-1111-4111-8111-111111111111';
select is(
  (select email from public.users where id = '11111111-1111-4111-8111-111111111111'),
  'spaces-owner-new@test.nech.localhost', 'an Auth email change reaches users.email'
);
select is(
  (select email from public.users where id = '22222222-2222-4222-8222-222222222222'),
  'spaces-other@test.nech.localhost', 'and leaves every other User''s email alone'
);
select isnt(
  (select inbox_slug from public.spaces where owner_id = '11111111-1111-4111-8111-111111111111'),
  (select inbox_slug from public.spaces where owner_id = '22222222-2222-4222-8222-222222222222'),
  'two sign-ups get two different slugs'
);

-- The schema holds one Space per User and only well-formed slugs.
select throws_ok(
  $$ insert into public.spaces (owner_id, inbox_slug)
     values ('11111111-1111-4111-8111-111111111111', 'zzzzzzzzzz') $$,
  '23505', null, 'owner_id is unique: a second Space for one User is refused'
);
select throws_ok(
  $$ update public.spaces set inbox_slug = 'ilou000000'
     where owner_id = '11111111-1111-4111-8111-111111111111' $$,
  '23514', null, 'a slug outside the alphabet is refused'
);
select throws_ok(
  $$ update public.spaces set inbox_slug = (select inbox_slug from public.spaces
       where owner_id = '22222222-2222-4222-8222-222222222222')
     where owner_id = '11111111-1111-4111-8111-111111111111' $$,
  '23505', null, 'inbox_slug is unique'
);

-- Isolation through RLS.
select set_config('request.jwt.claims',
  '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);
set local role authenticated;
select is((select count(*)::int from public.spaces), 1, 'the owner reads exactly one Space');
select is(
  (select owner_id from public.spaces),
  '11111111-1111-4111-8111-111111111111'::uuid, 'and it is the owner''s own'
);
select is((select count(*)::int from public.users), 1, 'the owner reads exactly one users row, their own');
reset role;

select set_config('request.jwt.claims',
  '{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated"}', true);
set local role authenticated;
select is(
  (select count(*)::int from public.spaces where owner_id = '11111111-1111-4111-8111-111111111111'),
  0, 'another User reads none of the owner''s Space'
);
select is(
  (select count(*)::int from public.users where id = '11111111-1111-4111-8111-111111111111'),
  0, 'another User reads none of the owner''s users row'
);
select is((select count(*)::int from public.spaces), 1, 'another User reads only their own Space');
reset role;

-- No claims at all: an authenticated request without a subject reads nothing.
select set_config('request.jwt.claims', '{"role":"authenticated"}', true);
set local role authenticated;
select is((select count(*)::int from public.spaces), 0, 'no subject in the claims reads no Space');
reset role;

-- updated_at is stamped by util.set_updated_at() on every UPDATE, whatever the caller sends.
update public.spaces set updated_at = '2000-01-01', name = 'Renamed'
where owner_id = '11111111-1111-4111-8111-111111111111';
select is(
  (select updated_at from public.spaces where owner_id = '11111111-1111-4111-8111-111111111111'),
  now(), 'an UPDATE stamps spaces.updated_at'
);
update public.users set updated_at = '2000-01-01', full_name = 'Typed Name'
where id = '11111111-1111-4111-8111-111111111111';
select is(
  (select updated_at from public.users where id = '11111111-1111-4111-8111-111111111111'),
  now(), 'an UPDATE stamps users.updated_at'
);

-- Removing the auth user removes the users row and the Space with it (ADR 0022 D3).
delete from auth.users where id = '22222222-2222-4222-8222-222222222222';
select is(
  (select count(*)::int from public.users where id = '22222222-2222-4222-8222-222222222222'),
  0, 'deleting the auth user deletes the users row'
);
select is(
  (select count(*)::int from public.spaces where owner_id = '22222222-2222-4222-8222-222222222222'),
  0, 'and cascades to the Space'
);

-- A slug collision is retried: a stand-in generator returns the owner's slug first, then a fresh one.
create temporary sequence slug_draws;
create or replace function util.generate_inbox(size integer default 10)
returns text language sql volatile set search_path = '' as $$
  select case when nextval('pg_temp.slug_draws') = 1
    then (select s.inbox_slug from public.spaces s where s.owner_id = '11111111-1111-4111-8111-111111111111')
    else 'abcdefghjk' end
$$;
select lives_ok(
  $$ insert into auth.users (id, email)
     values ('33333333-3333-4333-8333-333333333333', 'spaces-third@test.nech.localhost') $$,
  'a sign-up whose first slug collides still succeeds'
);
select is(
  (select inbox_slug from public.spaces where owner_id = '33333333-3333-4333-8333-333333333333'),
  'abcdefghjk', 'it takes the second draw'
);
select is(
  (select count(*)::int from public.spaces where owner_id = '33333333-3333-4333-8333-333333333333'),
  1, 'and still holds exactly one Space'
);

-- A generator that always collides fails the sign-up after three draws, leaving no half-made User.
create or replace function util.generate_inbox(size integer default 10)
returns text language sql volatile set search_path = '' as $$
  select s.inbox_slug from public.spaces s where s.owner_id = '11111111-1111-4111-8111-111111111111'
$$;
select throws_ok(
  $$ insert into auth.users (id, email)
     values ('44444444-4444-4444-8444-444444444444', 'spaces-fourth@test.nech.localhost') $$,
  '23505', null, 'a slug that keeps colliding fails the sign-up'
);
select is(
  (select count(*)::int from public.users where id = '44444444-4444-4444-8444-444444444444'),
  0, 'and leaves no users row behind'
);

select * from finish();
rollback;
