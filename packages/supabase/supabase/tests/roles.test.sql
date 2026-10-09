-- Context: Access · Platform · Block: B02/S1
-- Roles, schema grants and default privileges (ADR 0009 D3–D4). A probe table in each schema shows
-- what the defaults hand out; the planted grant at the end proves the private-plane check can go red.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;

select plan(28);

-- Roles and their attributes.
select has_role('nech_api');
select has_role('nech_jobs');
select is((select rolcanlogin from pg_roles where rolname = 'nech_api'), true, 'nech_api can log in');
select is((select rolcanlogin from pg_roles where rolname = 'nech_jobs'), true, 'nech_jobs can log in');
select is((select rolbypassrls from pg_roles where rolname = 'nech_api'), false, 'nech_api never bypasses RLS');
select is((select rolbypassrls from pg_roles where rolname = 'nech_jobs'), true, 'nech_jobs bypasses RLS');
select ok(pg_has_role('nech_api', 'authenticated', 'SET'), 'nech_api may SET ROLE authenticated');
select ok(not pg_has_role('nech_api', 'authenticated', 'USAGE'), 'nech_api does not inherit authenticated');
select ok(not pg_has_role('nech_jobs', 'authenticated', 'MEMBER'), 'nech_jobs is not a member of authenticated');
select ok(
  exists (
    select from pg_db_role_setting s join pg_roles r on r.oid = s.setrole
    where r.rolname = 'nech_api' and 'statement_timeout=25s' = any (s.setconfig)
  ),
  'nech_api runs with statement_timeout = 25s'
);

-- Schema privileges.
select ok(not has_schema_privilege('anon', 'private', 'USAGE'), 'anon cannot see private');
select ok(has_schema_privilege('authenticated', 'private', 'USAGE'), 'authenticated may resolve private helpers');
select ok(has_schema_privilege('nech_jobs', 'private', 'USAGE'), 'nech_jobs may resolve private helpers');
select ok(not has_schema_privilege('anon', 'util', 'USAGE'), 'anon cannot see util');
select ok(has_schema_privilege('authenticated', 'util', 'USAGE'), 'authenticated may call util');
select ok(has_schema_privilege('nech_jobs', 'public', 'USAGE'), 'nech_jobs may see public');
select ok(has_schema_privilege('nech_api', 'extensions', 'USAGE'), 'nech_api may call extension operators');
select ok(has_schema_privilege('nech_jobs', 'extensions', 'USAGE'), 'nech_jobs may call extension operators');

-- What a new table receives by default, before any grants block of its own.
create table public.roles_probe (id int primary key);
create table private.roles_probe (id int primary key);

select is_empty(
  $$ select grantee, privilege_type from information_schema.role_table_grants
     where table_schema = 'public' and table_name = 'roles_probe'
       and grantee in ('anon', 'authenticated', 'nech_api', 'nech_jobs') $$,
  'a new public table grants nothing to anon, authenticated or the runtime roles'
);
select is(
  (select string_agg(privilege_type::text collate "C", ',' order by privilege_type::text collate "C")
   from information_schema.role_table_grants
   where table_schema = 'private' and table_name = 'roles_probe' and grantee = 'nech_api'),
  'DELETE,INSERT,SELECT,UPDATE' collate "C",
  'nech_api gets DML on a new private table'
);

-- The private-plane check: no private table is granted to anon, authenticated or nech_jobs.
create function pg_temp.private_grant_leaks() returns setof text language sql as $$
  select grantee || ' ' || privilege_type || ' ' || table_name
  from information_schema.role_table_grants
  where table_schema = 'private' and grantee in ('anon', 'authenticated', 'nech_jobs', 'public')
$$;
select is_empty('select * from pg_temp.private_grant_leaks()', 'no private table leaks to anon, authenticated or nech_jobs');

-- The owner may administer the runtime roles but not act as them (PostgreSQL 16+); the test grants
-- itself SET for the length of this transaction only.
grant nech_api, nech_jobs to postgres with set true, inherit false;

-- 42501 for authenticated and nech_jobs on private; nech_api through SET ROLE reaches it too only
-- as authenticated, so the denial is the same.
set local role authenticated;
select throws_ok('select * from private.roles_probe', '42501', null, 'authenticated: 42501 on private.*');
reset role;
set local role nech_jobs;
select throws_ok('select * from private.roles_probe', '42501', null, 'nech_jobs: 42501 on private.*');
reset role;
set local role nech_api;
select lives_ok('select * from private.roles_probe', 'nech_api reaches private.* directly');
select lives_ok('set local role authenticated', 'nech_api may switch to authenticated');
select throws_ok('select * from private.roles_probe', '42501', null, 'nech_api acting as authenticated: 42501 on private.*');
reset role;
set local role anon;
select throws_ok('select * from public.roles_probe', '42501', null, 'anon: 42501 on a public table without grants');
reset role;

-- Planted control: one stray grant turns the private-plane check red.
grant select on private.roles_probe to authenticated;
select isnt_empty('select * from pg_temp.private_grant_leaks()', 'planted control: a stray grant on private is caught');

select * from finish();
rollback;
