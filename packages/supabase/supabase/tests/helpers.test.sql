-- Context: Access · Platform · Block: B02/S2 · Band: 00–09
-- The RLS helpers of 05_private_helpers.sql (ADR 0004 D3, ADR 0009 D3–D6): attributes, the EXECUTE
-- grant each states (DS-73), their answers for the owner, another User and a caller with no subject,
-- and the policy template every later Space table copies.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
-- The acting roles below call pgTAP as themselves: its functions belong to supabase_admin and stay
-- executable by PUBLIC.
-- The owner may administer the runtime roles but not act as them (PostgreSQL 16+; AGENTS.md §9).
grant nech_api, nech_service, nech_jobs to postgres with set true, inherit false;

select plan(40);

-- Attributes: STABLE, SECURITY DEFINER, empty search_path, all five present.
select has_function('private', 'space_ids_for_user', array[]::name[], 'private.space_ids_for_user() exists');
select has_function('private', 'owns_space', array['uuid'], 'private.owns_space(uuid) exists');
select has_function('private', 'is_platform_admin', array[]::name[], 'private.is_platform_admin() exists');
select has_function('private', 'has_platform_capability', array['text'],
  'private.has_platform_capability(text) exists');
select has_function('private', 'is_aal2', array[]::name[], 'private.is_aal2() exists');
select is_empty(
  $$ select p.oid::regprocedure::text from pg_proc p
     where p.oid in ('private.space_ids_for_user()'::regprocedure, 'private.owns_space(uuid)'::regprocedure,
                     'private.is_platform_admin()'::regprocedure,
                     'private.has_platform_capability(text)'::regprocedure, 'private.is_aal2()'::regprocedure)
       and not (p.prosecdef and p.provolatile = 's' and p.proconfig = array['search_path=""']) $$,
  'every helper is STABLE, SECURITY DEFINER and runs with an empty search_path'
);
-- The caller is read once per statement: every auth.uid() in a helper's body sits in a scalar subquery,
-- which Postgres plans as an initPlan (ADR 0004 D3); is_aal2 reads the claims the same way.
select is_empty(
  $$ select p.oid::regprocedure::text from pg_proc p
     where (p.oid in ('private.space_ids_for_user()'::regprocedure, 'private.owns_space(uuid)'::regprocedure,
                      'private.is_platform_admin()'::regprocedure,
                      'private.has_platform_capability(text)'::regprocedure)
            and (p.prosrc !~ '\(select auth\.uid\(\)\)'
                 or regexp_replace(p.prosrc, '\(select auth\.uid\(\)\)', '', 'g') ~ 'auth\.uid\(\)'))
        or (p.oid = 'private.is_aal2()'::regprocedure and p.prosrc !~ '\(select auth\.jwt\(\) ->> ''aal''\)') $$,
  'every helper reads the caller as (select auth.uid()) or (select auth.jwt() …), the initPlan shape'
);
select function_returns('private', 'space_ids_for_user', array[]::name[], 'setof uuid',
  'space_ids_for_user returns a set, so a shared Space later changes only its body (ADR 0004 D3)');

-- EXECUTE: exactly the roles that need each helper (DS-73).
create function pg_temp.executors(fn regprocedure) returns text[] language sql as $$
  select coalesce(array_agg(r order by r), '{}')
  from unnest(array['anon','authenticated','nech_api','nech_service','nech_jobs']) r
  where has_function_privilege(r, fn, 'EXECUTE')
$$;
select is(pg_temp.executors('private.space_ids_for_user()'), array['authenticated'],
  'space_ids_for_user: EXECUTE to authenticated only');
select is(pg_temp.executors('private.owns_space(uuid)'), array['authenticated'],
  'owns_space: EXECUTE to authenticated only');
select is(pg_temp.executors('private.is_platform_admin()'), array['authenticated', 'nech_service'],
  'is_platform_admin: EXECUTE to authenticated and nech_service');
select is(pg_temp.executors('private.has_platform_capability(text)'), array['authenticated', 'nech_service'],
  'has_platform_capability: EXECUTE to authenticated and nech_service');
select is(pg_temp.executors('private.is_aal2()'), array['authenticated', 'nech_service'],
  'is_aal2: EXECUTE to authenticated and nech_service');

insert into auth.users (id, email) values
  ('11111111-1111-4111-8111-111111111111', 'helpers-owner@test.nech.localhost'),
  ('22222222-2222-4222-8222-222222222222', 'helpers-other@test.nech.localhost');

-- The policy template every later Space table copies (ADR 0004 D3), on a probe table.
create table public.helpers_probe (space_id uuid not null references public.spaces (id), note text);
alter table public.helpers_probe enable row level security, force row level security;
create policy helpers_probe_space on public.helpers_probe for all to authenticated
  using (space_id in (select private.space_ids_for_user()))
  with check (space_id in (select private.space_ids_for_user()));
grant select, insert on public.helpers_probe to authenticated;
insert into public.helpers_probe
select id, 'row of ' || owner_id from public.spaces
where owner_id in ('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222');

-- The owner.
select set_config('request.jwt.claims',
  '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated","aal":"aal1"}', true);
set local role authenticated;
select is(
  (select array_agg(id) from private.space_ids_for_user() id),
  (select array_agg(id) from public.spaces),
  'space_ids_for_user returns the owner''s one Space'
);
select is((select count(*)::int from private.space_ids_for_user()), 1, 'exactly one');
select ok(
  private.owns_space((select id from public.spaces)), 'owns_space is true for the owner''s Space'
);
select is((select count(*)::int from public.helpers_probe), 1,
  'the template policy shows the owner one row: their own');
select is(private.is_aal2(), false, 'is_aal2 is false for an aal1 session');
reset role;

select ok(
  (select not private.owns_space(s.id) from public.spaces s
   where s.owner_id = '22222222-2222-4222-8222-222222222222'),
  'owns_space is false for another User''s Space (as the owner''s claims)'
);

-- Another User.
select set_config('request.jwt.claims',
  '{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated","aal":"aal2"}', true);
set local role authenticated;
select is(
  (select count(*)::int from private.space_ids_for_user() id
   where id = (select s.id from public.spaces s)),
  1, 'space_ids_for_user returns the other User''s own Space'
);
select is(
  (select count(*)::int from public.helpers_probe where note = 'row of 11111111-1111-4111-8111-111111111111'),
  0, 'the template policy shows another User none of the owner''s rows'
);
select is(private.is_aal2(), true, 'is_aal2 is true for an aal2 session');
select is(private.owns_space(null), false, 'owns_space(null) is false');
select is(private.owns_space('00000000-0000-4000-8000-0000000000ff'), false, 'owns_space of an unknown id is false');
reset role;

-- A cross-Space write through the template is refused by WITH CHECK.
select set_config('request.jwt.claims',
  '{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated"}', true);
create temporary table owner_space on commit drop as
  select id from public.spaces where owner_id = '11111111-1111-4111-8111-111111111111';
grant select on owner_space to authenticated;
set local role authenticated;
select throws_ok(
  $$ insert into public.helpers_probe (space_id, note) select id, 'cross-Space write' from owner_space $$,
  '42501', null, 'the template policy refuses a write into another User''s Space'
);
reset role;

-- No subject in the claims: nothing.
select set_config('request.jwt.claims', '{"role":"authenticated"}', true);
set local role authenticated;
select is((select count(*)::int from private.space_ids_for_user()), 0, 'no subject: no Space');
select is(private.is_aal2(), false, 'no aal claim: is_aal2 is false');
reset role;

-- Roles without the grant.
set local role anon;
select throws_ok('select private.space_ids_for_user()', '42501', null,
  'anon cannot call space_ids_for_user');
reset role;
set local role nech_jobs;
select throws_ok($$ select private.owns_space('00000000-0000-4000-8000-0000000000ff') $$, '42501', null,
  'nech_jobs cannot call owns_space');
reset role;

-- The Platform Admin helpers. private.platform_admin lands in B02/S3; until then this transaction
-- declares a stand-in of the contract's shape (a no-op once the real table exists).
create table if not exists private.platform_admin (user_id uuid primary key, capabilities text[] not null);
insert into private.platform_admin (user_id, capabilities)
values ('11111111-1111-4111-8111-111111111111', array['governance']);

select set_config('request.jwt.claims',
  '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated","aal":"aal2"}', true);
set local role authenticated;
select is(private.is_platform_admin(), true, 'is_platform_admin is true for a platform_admin row');
select is(private.has_platform_capability('governance'), true, 'the admin holds governance');
select is(private.has_platform_capability('support'), false, 'the admin does not hold support');
select throws_ok($$ select private.has_platform_capability('owner') $$, '22023', null,
  'an unknown capability raises 22023 instead of answering false');
select throws_ok($$ select private.has_platform_capability(null) $$, '22023', null,
  'a null capability raises 22023 too');
reset role;

-- superAdminProcedure checks the same helpers inside its service transaction, as nech_service, which
-- has no USAGE on schema auth: the SECURITY DEFINER bodies still resolve auth.uid() and auth.jwt().
set local role nech_service;
select ok(private.is_platform_admin() and private.is_aal2(),
  'nech_service on a service transaction reads is_platform_admin and is_aal2');
reset role;

select set_config('request.jwt.claims',
  '{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated","aal":"aal2"}', true);
set local role authenticated;
select is(private.is_platform_admin(), false, 'another User is not a Platform Admin');
-- With a platform_admin row present, so a helper that ignored auth.uid() would answer true here.
select is(private.has_platform_capability('governance'), false, 'another User does not hold governance');
select is(private.has_platform_capability('support'), false, 'another User does not hold support');
reset role;
select set_config('request.jwt.claims', '{"role":"authenticated","aal":"aal2"}', true);
set local role authenticated;
select is(private.is_platform_admin(), false, 'no subject: not a Platform Admin');
select is(private.has_platform_capability('governance'), false, 'no subject: no capability');
reset role;

select * from finish();
rollback;
