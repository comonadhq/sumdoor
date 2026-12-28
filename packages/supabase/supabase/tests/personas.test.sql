-- Context: Access · Block: B02/S2 · Band: 00–09 · step 11 (persona review)
-- The persona matrix on spaces and users (ADR 0009 D8; REVIEW.md persona pairs): owner, another User,
-- sumdoor_jobs, sumdoor_service (a service transaction) and anon, plus sumdoor_api before its role switch.
-- Every row is an ALLOW/DENY pair; a DENY under RLS reads as absence (zero rows, nothing changed),
-- a DENY by grant as 42501. Each write a persona attempts is read back as the table owner. The
-- authenticated rows are what a User's JWT could do over PostgREST too; config.toml exposes no table
-- schema (DS-75), and the column grants below hold even if one were exposed (DS-74).
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
-- The acting roles below call pgTAP as themselves: its functions belong to supabase_admin and stay
-- executable by PUBLIC; sumdoor_api needs only USAGE on extensions, for this transaction only.
grant usage on schema extensions to sumdoor_api;
-- The owner may administer the runtime roles but not act as them (PostgreSQL 16+; AGENTS.md §9).
grant sumdoor_api, sumdoor_service, sumdoor_jobs to postgres with set true, inherit false;

select plan(65);

insert into auth.users (id, email) values
  ('11111111-1111-4111-8111-111111111111', 'persona-owner@test.sumdoor.localhost'),
  ('22222222-2222-4222-8222-222222222222', 'persona-other@test.sumdoor.localhost');

-- ── owner ─────────────────────────────────────────────────────────────────────────────────────────
select set_config('request.jwt.claims',
  '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);
set local role authenticated;
select is(
  (select array_agg(owner_id) from public.spaces), array['11111111-1111-4111-8111-111111111111'::uuid],
  'ALLOW owner · spaces SELECT: exactly the own Space'
);
select is(
  (select array_agg(id) from public.users), array['11111111-1111-4111-8111-111111111111'::uuid],
  'ALLOW owner · users SELECT: exactly the own row'
);
select lives_ok($$ update public.spaces set name = 'Owner Space' $$, 'ALLOW owner · spaces UPDATE name');
select lives_ok($$ update public.users set full_name = 'Owner Name' $$, 'ALLOW owner · users UPDATE full_name');
select throws_ok($$ update public.spaces set plan = 'comp' $$, '42501', null, 'DENY owner · spaces UPDATE plan');
-- A well-formed slug, so only the grant can refuse it: a User who chose the slug could take one
-- another Space has just rotated away from and receive that Space's mail (DS-74).
select throws_ok($$ update public.spaces set inbox_slug = 'abcdefghjk' $$, '42501', null,
  'DENY owner · spaces UPDATE inbox_slug');
select throws_ok($$ update public.spaces set inbox_slug_rotated_at = now() $$, '42501', null,
  'DENY owner · spaces UPDATE inbox_slug_rotated_at');
select throws_ok($$ update public.spaces set flags = array['beta_feature'] $$, '42501', null,
  'DENY owner · spaces UPDATE flags');
select throws_ok($$ update public.spaces set last_active_at = current_date + 3650 $$, '42501', null,
  'DENY owner · spaces UPDATE last_active_at');
select throws_ok(
  $$ update public.spaces set owner_id = '22222222-2222-4222-8222-222222222222' $$, '42501', null,
  'DENY owner · spaces UPDATE owner_id'
);
select throws_ok($$ update public.users set email = 'x@test.sumdoor.localhost' $$, '42501', null,
  'DENY owner · users UPDATE email');
select throws_ok(
  $$ insert into public.spaces (owner_id, inbox_slug)
     values ('11111111-1111-4111-8111-111111111111', 'zzzzzzzzzz') $$, '42501', null,
  'DENY owner · spaces INSERT'
);
select throws_ok($$ delete from public.spaces $$, '42501', null, 'DENY owner · spaces DELETE');
select throws_ok(
  $$ insert into public.users (id) values ('11111111-1111-4111-8111-111111111111') $$, '42501', null,
  'DENY owner · users INSERT'
);
select throws_ok($$ delete from public.users $$, '42501', null, 'DENY owner · users DELETE');
reset role;
select is(
  (select name from public.spaces where owner_id = '11111111-1111-4111-8111-111111111111'), 'Owner Space',
  'ALLOW owner · read-back: the Space name landed'
);
select is(
  (select name from public.spaces where owner_id = '22222222-2222-4222-8222-222222222222'), null,
  'ALLOW owner · read-back: the unqualified spaces UPDATE left the other User''s Space alone'
);
select is(
  (select full_name from public.users where id = '22222222-2222-4222-8222-222222222222'), null,
  'ALLOW owner · read-back: the unqualified users UPDATE left the other User''s row alone'
);

-- ── another User ──────────────────────────────────────────────────────────────────────────────────
select set_config('request.jwt.claims',
  '{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated"}', true);
set local role authenticated;
select is(
  (select count(*)::int from public.spaces where owner_id = '11111111-1111-4111-8111-111111111111'), 0,
  'DENY other User · spaces SELECT owner''s Space: absent'
);
select is(
  (select count(*)::int from public.users where id = '11111111-1111-4111-8111-111111111111'), 0,
  'DENY other User · users SELECT owner''s row: absent'
);
select lives_ok(
  $$ update public.spaces set name = 'Hijacked' where owner_id = '11111111-1111-4111-8111-111111111111' $$,
  'DENY other User · spaces UPDATE owner''s Space: runs, matches nothing'
);
select lives_ok(
  $$ update public.users set full_name = 'Hijacked' where id = '11111111-1111-4111-8111-111111111111' $$,
  'DENY other User · users UPDATE owner''s row: runs, matches nothing'
);
select is(
  (select array_agg(owner_id) from public.spaces), array['22222222-2222-4222-8222-222222222222'::uuid],
  'ALLOW other User · spaces SELECT: their own Space only'
);
-- No WHERE: only the UPDATE policy's USING decides which rows these reach; the read-backs below
-- are the controls.
select lives_ok($$ update public.spaces set name = 'Hijacked' $$,
  'DENY other User · unqualified spaces UPDATE reaches only their own Space');
select lives_ok($$ update public.users set full_name = 'Hijacked' $$,
  'DENY other User · unqualified users UPDATE reaches only their own row');
reset role;
select is(
  (select name from public.spaces where owner_id = '11111111-1111-4111-8111-111111111111'), 'Owner Space',
  'DENY other User · read-back: the owner''s Space name is unchanged'
);
select is(
  (select full_name from public.users where id = '11111111-1111-4111-8111-111111111111'), 'Owner Name',
  'DENY other User · read-back: the owner''s full_name is unchanged'
);

-- ── sumdoor_jobs ─────────────────────────────────────────────────────────────────────────────────────
set local role sumdoor_jobs;
select is(
  (select count(*)::int from public.spaces
   where owner_id in ('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222')),
  2, 'ALLOW sumdoor_jobs · spaces SELECT across Spaces (BYPASSRLS)'
);
select is(
  (select count(*)::int from public.users
   where id in ('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222')),
  2, 'ALLOW sumdoor_jobs · users SELECT'
);
select lives_ok(
  $$ update public.spaces set settings = '{"recurring":{"detection":"suggest"}}'
     where owner_id = '11111111-1111-4111-8111-111111111111' $$,
  'ALLOW sumdoor_jobs · spaces UPDATE settings'
);
select throws_ok(
  $$ update public.spaces set plan = 'comp' where owner_id = '11111111-1111-4111-8111-111111111111' $$,
  '42501', null, 'DENY sumdoor_jobs · spaces UPDATE plan'
);
select throws_ok(
  $$ update public.spaces set inbox_slug = 'abcdefghjk'
     where owner_id = '11111111-1111-4111-8111-111111111111' $$,
  '42501', null, 'DENY sumdoor_jobs · spaces UPDATE inbox_slug'
);
select throws_ok(
  $$ update public.spaces set inbox_slug_rotated_at = now()
     where owner_id = '11111111-1111-4111-8111-111111111111' $$,
  '42501', null, 'DENY sumdoor_jobs · spaces UPDATE inbox_slug_rotated_at'
);
select throws_ok(
  $$ update public.users set full_name = 'Job' where id = '11111111-1111-4111-8111-111111111111' $$,
  '42501', null, 'DENY sumdoor_jobs · users UPDATE'
);
select throws_ok(
  $$ insert into public.spaces (owner_id, inbox_slug)
     values ('11111111-1111-4111-8111-111111111111', 'zzzzzzzzzz') $$, '42501', null,
  'DENY sumdoor_jobs · spaces INSERT'
);
select throws_ok(
  $$ delete from public.spaces where owner_id = '11111111-1111-4111-8111-111111111111' $$, '42501', null,
  'DENY sumdoor_jobs · spaces DELETE'
);
select throws_ok(
  $$ delete from public.users where id = '11111111-1111-4111-8111-111111111111' $$, '42501', null,
  'DENY sumdoor_jobs · users DELETE'
);
select throws_ok('select private.space_ids_for_user()', '42501', null,
  'DENY sumdoor_jobs · private.space_ids_for_user EXECUTE');
reset role;
select is(
  (select settings #>> '{recurring,detection}' from public.spaces
   where owner_id = '11111111-1111-4111-8111-111111111111'),
  'suggest', 'ALLOW sumdoor_jobs · read-back: the settings write landed'
);

-- ── sumdoor_service (a service transaction) ─────────────────────────────────────────────────────────
set local role sumdoor_service;
select is(
  (select count(*)::int from public.spaces
   where owner_id in ('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222')),
  2, 'ALLOW sumdoor_service · spaces SELECT across Spaces (BYPASSRLS)'
);
select is(
  (select count(*)::int from public.users
   where id in ('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222')),
  2, 'ALLOW sumdoor_service · users SELECT'
);
select lives_ok(
  $$ update public.spaces set plan = 'comp' where owner_id = '11111111-1111-4111-8111-111111111111' $$,
  'ALLOW sumdoor_service · spaces UPDATE plan'
);
select throws_ok(
  $$ update public.spaces set inbox_slug = 'abcdefghjk'
     where owner_id = '11111111-1111-4111-8111-111111111111' $$,
  '42501', null, 'DENY sumdoor_service · spaces UPDATE inbox_slug'
);
select throws_ok(
  $$ update public.spaces set inbox_slug_rotated_at = now()
     where owner_id = '11111111-1111-4111-8111-111111111111' $$,
  '42501', null, 'DENY sumdoor_service · spaces UPDATE inbox_slug_rotated_at'
);
select results_eq(
  $$ select rotated_at from private.rotate_inbox_slug(
       (select id from public.spaces where owner_id = '11111111-1111-4111-8111-111111111111')
     ) $$,
  $$ values (now()) $$, 'ALLOW sumdoor_service · first rotation returns the transaction time'
);
select throws_ok(
  $$ update public.spaces set owner_id = '22222222-2222-4222-8222-222222222222'
     where owner_id = '11111111-1111-4111-8111-111111111111' $$, '42501', null,
  'DENY sumdoor_service · spaces UPDATE owner_id'
);
select throws_ok(
  $$ update public.users set full_name = 'Service' where id = '11111111-1111-4111-8111-111111111111' $$,
  '42501', null, 'DENY sumdoor_service · users UPDATE'
);
select throws_ok(
  $$ insert into public.spaces (owner_id, inbox_slug)
     values ('11111111-1111-4111-8111-111111111111', 'zzzzzzzzzz') $$, '42501', null,
  'DENY sumdoor_service · spaces INSERT'
);
select throws_ok(
  $$ delete from public.spaces where owner_id = '11111111-1111-4111-8111-111111111111' $$, '42501', null,
  'DENY sumdoor_service · spaces DELETE'
);
select throws_ok(
  $$ delete from public.users where id = '11111111-1111-4111-8111-111111111111' $$, '42501', null,
  'DENY sumdoor_service · users DELETE'
);
reset role;
select is(
  (select plan from public.spaces where owner_id = '11111111-1111-4111-8111-111111111111'), 'comp',
  'ALLOW sumdoor_service · read-back: plan reads comp'
);
select is(
  (select inbox_slug_rotated_at from public.spaces where owner_id = '11111111-1111-4111-8111-111111111111'),
  now(), 'ALLOW sumdoor_service · read-back: the rotation is stamped'
);

-- ── anon ──────────────────────────────────────────────────────────────────────────────────────────
select set_config('request.jwt.claims', '{"role":"anon"}', true);
set local role anon;
select throws_ok('select count(*) from public.spaces', '42501', null, 'DENY anon · spaces SELECT');
select throws_ok('select count(*) from public.users', '42501', null, 'DENY anon · users SELECT');
select throws_ok($$ update public.spaces set name = 'anon' $$, '42501', null, 'DENY anon · spaces UPDATE');
select throws_ok($$ update public.users set full_name = 'anon' $$, '42501', null, 'DENY anon · users UPDATE');
select throws_ok('select private.space_ids_for_user()', '42501', null,
  'DENY anon · private.space_ids_for_user EXECUTE');
reset role;

-- ── sumdoor_api before SET LOCAL ROLE ────────────────────────────────────────────────────────────────
set local role sumdoor_api;
select throws_ok('select count(*) from public.spaces', '42501', null,
  'DENY sumdoor_api without its role switch · spaces SELECT');
select throws_ok('select count(*) from public.users', '42501', null,
  'DENY sumdoor_api without its role switch · users SELECT');
select throws_ok($$ update public.spaces set plan = 'comp' $$, '42501', null,
  'DENY sumdoor_api without its role switch · spaces UPDATE plan');
reset role;

-- The grants matrix behind the rows above, so a widened grant reds even where no row exercises it.
select is(
  (select array_agg(r || ':' || p order by r, p)
   from unnest(array['anon','authenticated','sumdoor_api','sumdoor_service','sumdoor_jobs']) r,
        unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p
   where case when p in ('SELECT', 'INSERT', 'UPDATE', 'REFERENCES')
              then has_any_column_privilege(r, 'public.spaces', p)
              else has_table_privilege(r, 'public.spaces', p) end),
  array['authenticated:SELECT', 'authenticated:UPDATE', 'sumdoor_jobs:SELECT', 'sumdoor_jobs:UPDATE',
        'sumdoor_service:SELECT', 'sumdoor_service:UPDATE'],
  'spaces grants: SELECT and column UPDATE to authenticated, sumdoor_jobs, sumdoor_service; nothing to anon or sumdoor_api'
);
select is(
  (select array_agg(r || ':' || p order by r, p)
   from unnest(array['anon','authenticated','sumdoor_api','sumdoor_service','sumdoor_jobs']) r,
        unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p
   where case when p in ('SELECT', 'INSERT', 'UPDATE', 'REFERENCES')
              then has_any_column_privilege(r, 'public.users', p)
              else has_table_privilege(r, 'public.users', p) end),
  array['authenticated:SELECT', 'authenticated:UPDATE', 'sumdoor_jobs:SELECT', 'sumdoor_service:SELECT'],
  'users grants, over the five roles: SELECT to authenticated, sumdoor_jobs, sumdoor_service; column UPDATE to authenticated alone'
);
create function pg_temp.update_columns(tbl regclass, r text) returns text[] language sql as $$
  select coalesce(array_agg(a.attname::text order by a.attnum), '{}')
  from pg_attribute a
  where a.attrelid = tbl and a.attnum > 0 and not a.attisdropped
    and has_column_privilege(r, tbl, a.attnum, 'UPDATE')
$$;
select is(
  (select array_agg(r || ':' || array_to_string(pg_temp.update_columns('public.spaces', r), ',') order by r)
   from unnest(array['anon','authenticated','sumdoor_api','sumdoor_service','sumdoor_jobs']) r),
  array['anon:', 'authenticated:name,base_currency,home_country,settings',
        'sumdoor_api:', 'sumdoor_jobs:name,base_currency,home_country,flags,settings,last_active_at',
        'sumdoor_service:name,base_currency,home_country,plan,flags,settings,last_active_at'],
  'spaces UPDATE columns, over the five roles: only sumdoor_service can set plan and no role can set the Inbox address (DS-74)'
);
select is(
  (select array_agg(r || ':' || array_to_string(pg_temp.update_columns('public.users', r), ',') order by r)
   from unnest(array['anon','authenticated','sumdoor_api','sumdoor_service','sumdoor_jobs']) r),
  array['anon:', 'authenticated:full_name,locale,timezone,date_format,number_format,onboarded_at,checklist_dismissed_at,analytics_consent,analytics_consent_at,terms_version,terms_accepted_at',
        'sumdoor_api:', 'sumdoor_jobs:', 'sumdoor_service:'],
  'users UPDATE columns, over the five roles: authenticated alone, never id, email, created_at or updated_at'
);
-- pg_graphql would reflect public's tables over graphql_public, a second path past the doors (DS-75).
select hasnt_extension('pg_graphql', 'pg_graphql is not installed: no GraphQL path to public tables');

select * from finish();
rollback;
