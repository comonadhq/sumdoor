-- Context: Access · Platform · Block: B02/S1
-- Roles, schema and function privileges and default privileges (ADR 0009 D3–D4; DS-69…DS-73). Probe
-- tables with FORCE RLS and a row show what each role really reaches; three planted grants prove the
-- private-plane check goes red.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
-- pgTAP's functions, when this transaction creates them, start callable by no one (DS-73); the acting
-- roles below need them, for this transaction only.
grant usage on schema extensions to nech_api;
grant execute on all functions in schema extensions to public;

select plan(37);

-- Roles and their attributes.
select has_role('nech_api');
select has_role('nech_service');
select has_role('nech_jobs');
select is((select rolcanlogin from pg_roles where rolname = 'nech_api'), true, 'nech_api can log in');
select is((select rolcanlogin from pg_roles where rolname = 'nech_service'), false, 'nech_service never logs in');
select is((select rolcanlogin from pg_roles where rolname = 'nech_jobs'), true, 'nech_jobs can log in');
select is((select rolbypassrls from pg_roles where rolname = 'nech_api'), false, 'nech_api never bypasses RLS');
select is((select rolbypassrls from pg_roles where rolname = 'nech_service'), true, 'nech_service bypasses RLS');
select is((select rolbypassrls from pg_roles where rolname = 'nech_jobs'), true, 'nech_jobs bypasses RLS');
select ok(pg_has_role('nech_api', 'authenticated', 'SET'), 'nech_api may SET ROLE authenticated');
select ok(pg_has_role('nech_api', 'nech_service', 'SET'), 'nech_api may SET ROLE nech_service');
select ok(not pg_has_role('nech_api', 'authenticated', 'USAGE'), 'nech_api does not inherit authenticated');
select ok(not pg_has_role('nech_api', 'nech_service', 'USAGE'), 'nech_api does not inherit nech_service');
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
select ok(not has_schema_privilege('anon', 'util', 'USAGE'), 'anon cannot see util');
select ok(has_schema_privilege('nech_service', 'extensions', 'USAGE'), 'nech_service may call extension operators');
select ok(has_schema_privilege('nech_jobs', 'extensions', 'USAGE'), 'nech_jobs may call extension operators');

-- Functions start callable by no one; util is the one schema that grants EXECUTE by default.
create function public.roles_probe_fn() returns int language sql as 'select 1';
create function private.roles_probe_fn() returns int language sql security definer as 'select 1';
create function util.roles_probe_fn() returns int language sql immutable as 'select 1';
select is_empty(
  $$ select r || ' ' || f from unnest(array['anon','authenticated','nech_api','nech_service','nech_jobs']) r,
       unnest(array['public.roles_probe_fn()','private.roles_probe_fn()']) f
     where has_function_privilege(r, f, 'EXECUTE') $$,
  'a new public or private function is executable by no runtime role'
);
select is(
  (select array_agg(r order by r) from unnest(array['anon','authenticated','nech_api','nech_service','nech_jobs']) r
   where has_function_privilege(r, 'util.roles_probe_fn()', 'EXECUTE')),
  array['authenticated','nech_jobs','nech_service']::text[],
  'a new util function is executable by authenticated, nech_service and nech_jobs only'
);

-- Probe tables as later Blocks write them: FORCE RLS, one row, no grants block yet.
create table public.roles_probe (id int primary key);
create table private.roles_probe (id int primary key);
alter table public.roles_probe enable row level security, force row level security;
alter table private.roles_probe enable row level security, force row level security;
insert into public.roles_probe values (1);
insert into private.roles_probe values (1);

select is_empty(
  $$ select r from unnest(array['anon','authenticated','nech_api','nech_service','nech_jobs']) r
     where has_table_privilege(r, 'public.roles_probe', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') $$,
  'a new public table grants nothing to anyone'
);
-- Each privilege on its own: has_table_privilege() with a list answers true when any one is held.
select ok(
  has_table_privilege('nech_service', 'private.roles_probe', 'SELECT')
  and has_table_privilege('nech_service', 'private.roles_probe', 'INSERT')
  and has_table_privilege('nech_service', 'private.roles_probe', 'UPDATE')
  and has_table_privilege('nech_service', 'private.roles_probe', 'DELETE')
  and not has_table_privilege('nech_service', 'private.roles_probe', 'TRUNCATE'),
  'nech_service gets DML on a new private table'
);

-- The private-plane check, on effective privileges: tables, columns and PUBLIC.
create function pg_temp.private_grant_leaks() returns setof text language sql as $$
  select r || ' ' || c.relname
  from pg_class c
  cross join unnest(array['anon', 'authenticated', 'nech_api', 'nech_jobs']) r
  where c.relnamespace = 'private'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f', 'S')
    and (has_table_privilege(r, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
         or has_any_column_privilege(r, c.oid, 'SELECT,INSERT,UPDATE,REFERENCES'))
  union all
  select 'PUBLIC ' || c.relname
  from pg_class c cross join lateral aclexplode(c.relacl) a
  where c.relnamespace = 'private'::regnamespace and a.grantee = 0
$$;
select is_empty('select * from pg_temp.private_grant_leaks()', 'no private table leaks to anon, authenticated, nech_api, nech_jobs or PUBLIC');

-- What each acting role really reaches. The owner may administer the runtime roles but not act as
-- them (PostgreSQL 16+), so the test grants itself SET for this transaction only.
grant nech_api, nech_service, nech_jobs to postgres with set true, inherit false;

set local role nech_service;
select is((select count(*)::int from private.roles_probe), 1, 'nech_service reads private past FORCE RLS');
select lives_ok('update private.roles_probe set id = id', 'nech_service writes private');
reset role;
set local role nech_api;
select throws_ok('select * from private.roles_probe', '42501', null, 'nech_api on its own: 42501 on private.*');
select throws_ok('select * from public.roles_probe', '42501', null, 'nech_api on its own: 42501 on public');
reset role;
set local role authenticated;
select throws_ok('select * from private.roles_probe', '42501', null, 'authenticated: 42501 on private.*');
reset role;
set local role nech_jobs;
select throws_ok('select * from private.roles_probe', '42501', null, 'nech_jobs: 42501 on private.*');
select throws_ok('select private.roles_probe_fn()', '42501', null, 'nech_jobs: 42501 on an ungranted private function');
reset role;
set local role anon;
select throws_ok('select * from public.roles_probe', '42501', null, 'anon: 42501 on a public table without grants');
select throws_ok('select public.roles_probe_fn()', '42501', null, 'anon: 42501 on an ungranted public function');
reset role;

-- Planted controls: each stray grant turns the private-plane check red.
grant select on private.roles_probe to authenticated;
select isnt_empty('select * from pg_temp.private_grant_leaks()', 'planted: a table grant to authenticated is caught');
revoke select on private.roles_probe from authenticated;
grant select (id) on private.roles_probe to nech_jobs;
select isnt_empty('select * from pg_temp.private_grant_leaks()', 'planted: a column grant to nech_jobs is caught');
revoke select (id) on private.roles_probe from nech_jobs;
grant select on private.roles_probe to public;
select isnt_empty('select * from pg_temp.private_grant_leaks()', 'planted: a grant to PUBLIC is caught');

select * from finish();
rollback;
