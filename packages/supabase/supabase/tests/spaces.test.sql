-- Context: Access · Block: B02/S2 · Band: 00–09
-- users and spaces: the sign-up trigger creates exactly one users row and one Space with an Inbox slug
-- and no market fact; an Auth email change reaches users.email (DS-76); owner_id is unique; the owner reads exactly one Space and another User none
-- (ADR 0004 D1, D3; DZ-77). Users are simulated by inserting into auth.users and setting
-- request.jwt.claims inside the transaction.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
-- The acting roles below call pgTAP as themselves: its functions belong to supabase_admin and stay
-- executable by PUBLIC.

select plan(66);

-- Shape.
select columns_are('public', 'users', array['id', 'email', 'full_name', 'locale', 'timezone', 'date_format',
  'number_format', 'onboarded_at', 'checklist_dismissed_at', 'analytics_consent', 'analytics_consent_at',
  'terms_version', 'terms_accepted_at', 'created_at', 'updated_at'],
  'users has exactly the contract''s columns: no home_country (DZ-77), no avatar_path (DZ-81)');
select columns_are('public', 'spaces', array['id', 'owner_id', 'name', 'base_currency', 'home_country',
  'inbox_slug', 'inbox_slug_rotated_at', 'plan', 'flags', 'settings', 'last_active_at', 'created_at',
  'updated_at'],
  'spaces has exactly the contract''s columns');
select is(
  (select array_agg(a.attname::text order by a.attnum) from pg_attribute a
   where a.attrelid = 'public.spaces'::regclass and a.attnum > 0 and not a.attisdropped and a.attnotnull),
  array['id', 'owner_id', 'inbox_slug', 'plan', 'flags', 'settings', 'created_at', 'updated_at'],
  'spaces: id, owner_id, inbox_slug, plan, flags, settings and the two timestamps are not null'
);
select col_type_is('public', 'spaces', 'last_active_at', 'date',
  'last_active_at is a date: written at most once a day (ADR 0022 D5)');
-- Every column's type and nullability, in column order: the types ADR 0004 D1, ADR 0012 D2, ADR 0022
-- D5 and the contract row state, the others as 03_users.sql and 04_spaces.sql declare them. The two
-- market columns are char(n): as text, their foreign keys would accept and store a padded code.
select results_eq(
  $$ select a.attname::text collate "default", format_type(a.atttypid, a.atttypmod), a.attnotnull
     from pg_attribute a
     where a.attrelid = 'public.spaces'::regclass and a.attnum > 0 and not a.attisdropped
     order by a.attnum $$,
  $$ values ('id', 'uuid', true), ('owner_id', 'uuid', true), ('name', 'text', false),
            ('base_currency', 'character(3)', false), ('home_country', 'character(2)', false),
            ('inbox_slug', 'text', true), ('inbox_slug_rotated_at', 'timestamp with time zone', false),
            ('plan', 'text', true), ('flags', 'text[]', true), ('settings', 'jsonb', true),
            ('last_active_at', 'date', false), ('created_at', 'timestamp with time zone', true),
            ('updated_at', 'timestamp with time zone', true) $$,
  'spaces: every column has its type and nullability; base_currency is char(3) and home_country char(2)'
);
select results_eq(
  $$ select a.attname::text collate "default", format_type(a.atttypid, a.atttypmod), a.attnotnull
     from pg_attribute a
     where a.attrelid = 'public.users'::regclass and a.attnum > 0 and not a.attisdropped
     order by a.attnum $$,
  $$ values ('id', 'uuid', true), ('email', 'text', false), ('full_name', 'text', false),
            ('locale', 'text', false), ('timezone', 'text', false), ('date_format', 'text', false),
            ('number_format', 'text', false), ('onboarded_at', 'timestamp with time zone', false),
            ('checklist_dismissed_at', 'timestamp with time zone', false),
            ('analytics_consent', 'text', false), ('analytics_consent_at', 'timestamp with time zone', false),
            ('terms_version', 'text', false), ('terms_accepted_at', 'timestamp with time zone', false),
            ('created_at', 'timestamp with time zone', true), ('updated_at', 'timestamp with time zone', true) $$,
  'users: every column has its type and nullability; only id and the two timestamps are not null'
);
-- The four foreign keys, each with the table it points at and what it does on delete (c = cascade,
-- a = no action): a Space leaves through `users`, which alone references auth.users (ADR 0022 D3).
select results_eq(
  $$ select c.conname::text collate "default", c.confrelid::regclass::text, c.confdeltype::text
     from pg_constraint c
     where c.contype = 'f' and c.conrelid in ('public.users'::regclass, 'public.spaces'::regclass)
     order by c.conname $$,
  $$ values ('spaces_base_currency_fkey', 'currencies', 'a'), ('spaces_home_country_fkey', 'countries', 'a'),
            ('spaces_owner_id_fkey', 'users', 'c'), ('users_id_fkey', 'auth.users', 'c') $$,
  'users and spaces: each foreign key points at the table the contract names, with its delete rule'
);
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
  $$ select r from unnest(array['anon','authenticated','sumdoor_api','sumdoor_service','sumdoor_jobs']) r
     where has_function_privilege(r, 'private.handle_new_user()', 'EXECUTE') $$,
  'handle_new_user is executable by no runtime role'
);
select ok(
  (select prosecdef and proconfig = array['search_path=""'] from pg_proc
   where oid = 'private.spaces_created_activity()'::regprocedure),
  'spaces_created_activity is SECURITY DEFINER with an empty search_path'
);
select is_empty(
  $$ select r from unnest(array['anon','authenticated','sumdoor_api','sumdoor_service','sumdoor_jobs']) r
     where has_function_privilege(r, 'private.spaces_created_activity()', 'EXECUTE') $$,
  'spaces_created_activity is executable by no runtime role'
);
select has_trigger('auth', 'users', 'sync_user_email', 'auth.users carries the email-change trigger');
select ok(
  (select prosecdef and proconfig = array['search_path=""'] from pg_proc
   where oid = 'private.sync_user_email()'::regprocedure),
  'sync_user_email is SECURITY DEFINER with an empty search_path'
);
select is_empty(
  $$ select r from unnest(array['anon','authenticated','sumdoor_api','sumdoor_service','sumdoor_jobs']) r
     where has_function_privilege(r, 'private.sync_user_email()', 'EXECUTE') $$,
  'sync_user_email is executable by no runtime role'
);
select is_empty(
  $$ select tablename || '.' || policyname from pg_policies
     where schemaname = 'public' and tablename in ('users', 'spaces')
       and (coalesce(qual, '') || coalesce(with_check, '')) not like '%( SELECT auth.uid() AS uid)%' $$,
  'every users and spaces policy compares (select auth.uid()), the initPlan shape'
);

select is_empty(
  $$ select c.relname || '.' || a.attname from pg_attribute a join pg_class c on c.oid = a.attrelid
     where c.oid in ('public.users'::regclass, 'public.spaces'::regclass) and a.attnum > 0
       and not a.attisdropped and coalesce(col_description(a.attrelid, a.attnum), '') = '' $$,
  'every users and spaces column states its purpose'
);
-- The purposes the contract row spells out (docs/product/blocks/B02.md, `users`, `spaces`), word for word.
select results_eq(
  $$ select (c.relname::text || '.' || a.attname::text) collate "default", col_description(a.attrelid, a.attnum)
     from pg_attribute a join pg_class c on c.oid = a.attrelid
     where (c.oid = 'public.users'::regclass
            and a.attname in ('full_name', 'onboarded_at', 'checklist_dismissed_at', 'analytics_consent',
                              'analytics_consent_at', 'terms_version', 'terms_accepted_at'))
        or (c.oid = 'public.spaces'::regclass and a.attname in ('home_country', 'plan', 'last_active_at'))
     order by c.relname, a.attname $$,
  $$ values
     ('spaces.home_country', 'the country whose tax year, local Categories and connect-flow default the Space uses'),
     ('spaces.last_active_at', 'when the User last used the Space; drives the 24-month inactivity erasure and its warnings (DZ-81)'),
     ('spaces.plan', 'Entitlement set read by requirePlan; written only by the billing service and the superadmin door (DZ-79, ADR 0020)'),
     ('users.analytics_consent', 'the User''s answer on dashboard analytics: browser capture starts only after granted, server events stop on denied (DZ-81)'),
     ('users.analytics_consent_at', 'when the User gave that answer'),
     ('users.checklist_dismissed_at', 'when the User hid Home''s Get started checklist'),
     ('users.full_name', 'optional; the name the User typed in Settings › General, used to greet the User in the shell, emails and the Assistant; never copied from OAuth, never sent to a Provider'),
     ('users.onboarded_at', 'when the User saved home country and Base currency; until set, the dashboard redirects to /onboarding and Space mutations answer 409'),
     ('users.terms_accepted_at', 'when the User accepted that version'),
     ('users.terms_version', 'the version of Sumdoor''s Terms the User accepted, confirming they are 18 or over; onboarding asks again when the Terms change (DZ-77)') $$,
  'the ten purposes the contract row states are the column comments, word for word (D68)'
);

-- Sign-up: the owner arrives with an OAuth-style name and picture, which the trigger must not read.
insert into auth.users (id, email, raw_user_meta_data) values
  ('11111111-1111-4111-8111-111111111111', 'spaces-owner@test.sumdoor.localhost',
   '{"full_name":"OAuth Name","name":"OAuth Name","avatar_url":"https://example.com/a.png","picture":"https://example.com/p.png"}'),
  ('22222222-2222-4222-8222-222222222222', 'spaces-other@test.sumdoor.localhost', '{}');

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
select ok(
  (select flags = '{}' and settings = '{}'::jsonb and created_at = now()
   from public.spaces where owner_id = '11111111-1111-4111-8111-111111111111'),
  'a new Space starts with no flags, empty settings and its creation time'
);
select is(
  (select analytics_consent from public.users where id = '11111111-1111-4111-8111-111111111111'),
  null, 'a new User has given no analytics answer: analytics_consent is null, never granted by default'
);
select is(
  (select full_name from public.users where id = '11111111-1111-4111-8111-111111111111'),
  null, 'the trigger reads no OAuth name: full_name stays null'
);
select is(
  (select email from public.users where id = '11111111-1111-4111-8111-111111111111'),
  'spaces-owner@test.sumdoor.localhost', 'users.email is the auth email'
);
-- An email change confirmed by Supabase Auth lands on auth.users only; users.email must follow it,
-- or Sumdoor's service emails keep going to the old address (DS-76).
update auth.users set email = 'spaces-owner-new@test.sumdoor.localhost'
where id = '11111111-1111-4111-8111-111111111111';
select is(
  (select email from public.users where id = '11111111-1111-4111-8111-111111111111'),
  'spaces-owner-new@test.sumdoor.localhost', 'an Auth email change reaches users.email'
);
select is(
  (select email from public.users where id = '22222222-2222-4222-8222-222222222222'),
  'spaces-other@test.sumdoor.localhost', 'and leaves every other User''s email alone'
);
select isnt(
  (select inbox_slug from public.spaces where owner_id = '11111111-1111-4111-8111-111111111111'),
  (select inbox_slug from public.spaces where owner_id = '22222222-2222-4222-8222-222222222222'),
  'two sign-ups get two different slugs'
);

select results_eq(
  $$ select a.type, a.band, a.priority::int, a.actor_kind, a.actor_id, a.door, a.payload, a.undo,
            a.dedup_key, a.correlation_id
     from public.activities a join public.spaces s on s.id = a.space_id
     where s.owner_id = '11111111-1111-4111-8111-111111111111' $$,
  $$ select 'space_created', 'audit', 4, 'system', null::uuid, null::text,
            '{}'::jsonb, null::jsonb, s.id::text, s.id::text
     from public.spaces s where s.owner_id = '11111111-1111-4111-8111-111111111111' $$,
  'sign-up writes exactly one Activity, the space_created audit-band row of events.md §2.1'
);
select is_empty(
  $$ select 1 from public.activities a join public.spaces s on s.id = a.space_id
     where a.type = 'space_created' and (
       a.payload ? 'inboxSlug' or strpos(a.payload::text, s.inbox_slug) > 0
       or strpos(a.payload::text, encode(digest(s.inbox_slug, 'sha256'), 'hex')) > 0
       or strpos(a.payload::text, encode(digest(s.inbox_slug, 'sha256'), 'base64')) > 0
     ) $$,
  'no creation payload contains an Inbox slug or its digest'
);
select set_config('request.jwt.claims',
  '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);
set local role authenticated;
select is(
  (select count(*)::int from public.activities where type = 'space_created'),
  1, 'the owner reads the space_created row of their own Space and no other'
);
reset role;
select throws_ok(
  $$ insert into auth.users (id, email) values ('11111111-1111-4111-8111-111111111111', 'again@test.sumdoor.localhost') $$,
  '23505', null, 'a sign-up that fails leaves no second Space and no second Activity'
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
  $$ update public.spaces set inbox_slug = 'abcdefghj'
     where owner_id = '11111111-1111-4111-8111-111111111111' $$,
  '23514', null, 'a 9-character slug is refused'
);
select throws_ok(
  $$ update public.spaces set inbox_slug = 'abcdefghjkm'
     where owner_id = '11111111-1111-4111-8111-111111111111' $$,
  '23514', null, 'an 11-character slug is refused'
);
select throws_ok(
  $$ update public.spaces set inbox_slug = 'ABCDEFGHJK'
     where owner_id = '11111111-1111-4111-8111-111111111111' $$,
  '23514', null, 'an upper-case slug is refused'
);
select throws_ok(
  $$ update public.spaces set inbox_slug = (select inbox_slug from public.spaces
       where owner_id = '22222222-2222-4222-8222-222222222222')
     where owner_id = '11111111-1111-4111-8111-111111111111' $$,
  '23505', null, 'inbox_slug is unique'
);

-- analytics_consent holds the User's answer or nothing (DZ-81): no third stored value.
select throws_ok(
  $$ update public.users set analytics_consent = 'unset'
     where id = '11111111-1111-4111-8111-111111111111' $$,
  '23514', null, 'an analytics_consent outside granted and denied is refused'
);
select lives_ok(
  $$ do $d$
     declare
       v text;
     begin
       foreach v in array array['granted', 'denied', null] loop
         update public.users set analytics_consent = v where id = '11111111-1111-4111-8111-111111111111';
       end loop;
     end
     $d$ $$,
  'granted, denied and null (no answer) pass the CHECK'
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
     values ('33333333-3333-4333-8333-333333333333', 'spaces-third@test.sumdoor.localhost') $$,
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

-- Two collisions in a row: the trigger redraws twice, so the third draw still lands (DS-78).
alter sequence slug_draws restart;
create or replace function util.generate_inbox(size integer default 10)
returns text language sql volatile set search_path = '' as $$
  select case when nextval('pg_temp.slug_draws') <= 2
    then (select s.inbox_slug from public.spaces s where s.owner_id = '11111111-1111-4111-8111-111111111111')
    else 'abcdefghjm' end
$$;
select lives_ok(
  $$ insert into auth.users (id, email)
     values ('55555555-5555-4555-8555-555555555555', 'spaces-fifth@test.sumdoor.localhost') $$,
  'a sign-up whose first two slugs collide still succeeds'
);
select is(
  (select inbox_slug from public.spaces where owner_id = '55555555-5555-4555-8555-555555555555'),
  'abcdefghjm', 'it takes the third draw'
);

-- A generator that always collides fails the sign-up after three draws, leaving no half-made User.
-- The stand-in counts its calls on the sequence, which a rolled-back insert does not rewind.
alter sequence slug_draws restart;
create or replace function util.generate_inbox(size integer default 10)
returns text language plpgsql volatile set search_path = '' as $$
begin
  perform nextval('pg_temp.slug_draws');
  return (select s.inbox_slug from public.spaces s where s.owner_id = '11111111-1111-4111-8111-111111111111');
end
$$;
select throws_ok(
  $$ insert into auth.users (id, email)
     values ('44444444-4444-4444-8444-444444444444', 'spaces-fourth@test.sumdoor.localhost') $$,
  '23505', null, 'a slug that keeps colliding fails the sign-up'
);
select is(
  (select last_value::int from slug_draws), 3, 'after exactly three draws: the first and two redraws'
);

-- Only a slug collision is redrawn. A stand-in trigger raises a unique violation in the name of
-- another constraint; the sign-up must end on it at once, having drawn one slug, never three.
alter sequence slug_draws restart;
create or replace function util.generate_inbox(size integer default 10)
returns text language plpgsql volatile set search_path = '' as $$
begin
  perform nextval('pg_temp.slug_draws');
  return 'abcdefghjn';
end
$$;
create function pg_temp.other_unique_violation() returns trigger language plpgsql as $$
begin
  raise exception 'stand-in unique violation'
    using errcode = '23505', constraint = 'spaces_owner_id_key';
end
$$;
create trigger other_unique_violation before insert on public.spaces
  for each row execute function pg_temp.other_unique_violation();
select throws_ok(
  $$ insert into auth.users (id, email)
     values ('66666666-6666-4666-8666-666666666666', 'spaces-sixth@test.sumdoor.localhost') $$,
  '23505', 'stand-in unique violation', 'a unique violation that is not the slug''s fails the sign-up'
);
select is(
  (select last_value::int from slug_draws), 1, 'after one draw: only a slug collision is redrawn'
);
select is_empty(
  $$ select from private.inbox_address_reservations where slug_hash = digest('abcdefghjn', 'sha256') $$,
  '[control:T42-UNIQUE] the failed Space insert rolls back its reservation'
);
drop trigger other_unique_violation on public.spaces;

select * from finish();
rollback;
