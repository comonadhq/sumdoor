-- Context: Access · Platform · Block: B02/S1 · Band: 00–09
-- Roles, schema and function privileges and default privileges (ADR 0009 D3–D4; DS-69…DS-73). Probe
-- tables and sequences with FORCE RLS and a row show what each role really reaches; four planted
-- grants prove the private-plane check goes red, and a planted ADMIN-only membership the entry check.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;

-- nech_api holds nothing in its own name (DS-72): every ACL entry or ownership that names it, read
-- before this file grants it anything below.
create temp table nech_api_own on commit drop as
  select 'schema ' || n.nspname as object
  from pg_namespace n cross join lateral aclexplode(n.nspacl) a where a.grantee = 'nech_api'::regrole
  union all
  select 'relation ' || c.oid::regclass
  from pg_class c cross join lateral aclexplode(c.relacl) a where a.grantee = 'nech_api'::regrole
  union all
  select 'column ' || t.attrelid::regclass || '.' || t.attname
  from pg_attribute t cross join lateral aclexplode(t.attacl) a where a.grantee = 'nech_api'::regrole
  union all
  select 'function ' || p.oid::regprocedure
  from pg_proc p cross join lateral aclexplode(p.proacl) a where a.grantee = 'nech_api'::regrole
  union all
  select 'type ' || t.oid::regtype
  from pg_type t cross join lateral aclexplode(t.typacl) a where a.grantee = 'nech_api'::regrole
  union all
  select 'language ' || l.lanname
  from pg_language l cross join lateral aclexplode(l.lanacl) a where a.grantee = 'nech_api'::regrole
  union all
  select 'database ' || d.datname
  from pg_database d cross join lateral aclexplode(d.datacl) a where a.grantee = 'nech_api'::regrole
  union all
  select 'parameter ' || p.parname
  from pg_parameter_acl p cross join lateral aclexplode(p.paracl) a where a.grantee = 'nech_api'::regrole
  union all
  select 'default ' || d.defaclobjtype::text || ' in ' || coalesce(d.defaclnamespace::regnamespace::text, 'every schema')
  from pg_default_acl d cross join lateral aclexplode(d.defaclacl) a where a.grantee = 'nech_api'::regrole
  union all
  select 'default for nech_api ' || d.defaclobjtype::text from pg_default_acl d where d.defaclrole = 'nech_api'::regrole
  union all
  select 'owns schema ' || nspname from pg_namespace where nspowner = 'nech_api'::regrole
  union all
  select 'owns relation ' || oid::regclass from pg_class where relowner = 'nech_api'::regrole
  union all
  select 'owns function ' || oid::regprocedure from pg_proc where proowner = 'nech_api'::regrole;
-- nech_api calls pgTAP below as itself. pgTAP's functions belong to supabase_admin and stay executable
-- by PUBLIC; nech_api needs only USAGE on extensions, for this transaction only.
grant usage on schema extensions to nech_api;

select plan(52);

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
select ok(not pg_has_role('nech_jobs', 'nech_service', 'MEMBER'), 'nech_jobs is not a member of nech_service');
select results_eq(
  $$ select m.roleid::regrole::text, m.inherit_option, m.set_option, m.admin_option
     from pg_auth_members m where m.member = 'nech_api'::regrole order by 1 $$,
  $$ values ('authenticated'::text, false, true, false), ('nech_service', false, true, false) $$,
  'nech_api is a member of authenticated and nech_service only: SET, never INHERIT or ADMIN'
);
select is_empty(
  $$ select member::regrole || ' in ' || roleid::regrole from pg_auth_members
     where member in ('nech_service'::regrole, 'nech_jobs'::regrole) $$,
  'nech_service and nech_jobs are members of no role'
);
-- Every way into the three roles: each membership in one of them, whatever its options, except the
-- owner's creation grant (postgres, ADMIN only). ADMIN alone counts, because on PostgreSQL 16+ its
-- holder can grant itself SET; and SET on nech_api counts, because it carries on into nech_service.
create function pg_temp.role_entries() returns setof text language sql as $$
  select m.member::regrole || ' in ' || m.roleid::regrole
  from pg_auth_members m join pg_roles r on r.oid = m.member
  where m.roleid in ('nech_api'::regrole, 'nech_service'::regrole, 'nech_jobs'::regrole)
    and not r.rolsuper
    and not (m.member = 'postgres'::regrole and m.admin_option and not m.set_option and not m.inherit_option)
  order by 1
$$;
select results_eq(
  'select * from pg_temp.role_entries()',
  $$ values ('nech_api in nech_service'::text) $$,
  'only nech_api may enter nech_service, and no role may enter nech_api or nech_jobs'
);
select ok(
  (select not (rolsuper or rolcreaterole or rolcreatedb or rolreplication) from pg_roles where rolname = 'nech_api'),
  'nech_api holds no SUPERUSER, CREATEROLE, CREATEDB or REPLICATION'
);
select is_empty('select object from nech_api_own', 'nech_api holds no grant and owns no object in its own name');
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
select results_eq(
  $$ select s.nspname::text collate "default", coalesce(nullif(a.grantee, 0)::regrole::text, 'PUBLIC'), a.privilege_type::text
     from pg_namespace s cross join lateral aclexplode(s.nspacl) a
     where s.nspname in ('private', 'util') and a.grantee <> s.nspowner order by 1, 2, 3 $$,
  $$ values ('private'::text, 'authenticated'::text, 'USAGE'::text), ('private', 'nech_jobs', 'USAGE'),
            ('private', 'nech_service', 'USAGE'), ('util', 'authenticated', 'USAGE'),
            ('util', 'nech_jobs', 'USAGE'), ('util', 'nech_service', 'USAGE') $$,
  'private and util: USAGE to authenticated, nech_jobs and nech_service, and to no one else'
);
select is_empty(
  $$ select s || ' ' || r from unnest(array['public', 'extensions']) s, unnest(array['nech_service', 'nech_jobs']) r
     where not exists (
       select from pg_namespace n cross join lateral aclexplode(n.nspacl) a
       where n.nspname = s and a.grantee = r::regrole and a.privilege_type = 'USAGE') $$,
  'nech_service and nech_jobs hold USAGE on public and extensions in their own name'
);

-- Extensions every later band relies on; pgTAP stays test-only.
select has_extension('extensions', 'pg_trgm', 'pg_trgm is installed in extensions');
select has_extension('extensions', 'unaccent', 'unaccent is installed in extensions');
select has_extension('extensions', 'pgcrypto', 'pgcrypto is installed in extensions');

-- Functions the owner creates start callable by no runtime role; util is the one schema that grants
-- EXECUTE by default.
create function public.roles_probe_fn() returns int language sql as 'select 1';
create function private.roles_probe_fn() returns int language sql security definer as 'select 1';
create function util.roles_probe_fn() returns int language sql immutable as 'select 1';
select is_empty(
  $$ select r || ' ' || f from unnest(array['anon','authenticated','nech_api','nech_service','nech_jobs']) r,
       unnest(array['public.roles_probe_fn()','private.roles_probe_fn()']) f
     where has_function_privilege(r, f, 'EXECUTE') $$,
  'a public or private function the owner creates is executable by no runtime role'
);
select is(
  (select array_agg(r order by r) from unnest(array['anon','authenticated','nech_api','nech_service','nech_jobs']) r
   where has_function_privilege(r, 'util.roles_probe_fn()', 'EXECUTE')),
  array['authenticated','nech_jobs','nech_service']::text[],
  'a util function the owner creates is executable by authenticated, nech_service and nech_jobs only'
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
  'a public table the owner creates grants nothing to any runtime role'
);
select is(
  (select array_agg(p order by p) from unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p
   where has_table_privilege('nech_service', 'private.roles_probe', p)),
  array['DELETE','INSERT','SELECT','UPDATE']::text[],
  'nech_service gets exactly SELECT, INSERT, UPDATE and DELETE on a private table the owner creates'
);

-- Sequences the owner creates follow its tables: none granted in public; USAGE and SELECT to
-- nech_service in private.
create sequence public.roles_probe_seq;
create sequence private.roles_probe_seq;
select is_empty(
  $$ select r from unnest(array['anon','authenticated','nech_api','nech_service','nech_jobs']) r
     where has_sequence_privilege(r, 'public.roles_probe_seq', 'USAGE,SELECT,UPDATE') $$,
  'a public sequence the owner creates grants nothing to any runtime role'
);
select is(
  (select array_agg(p order by p) from unnest(array['USAGE','SELECT','UPDATE']) p
   where has_sequence_privilege('nech_service', 'private.roles_probe_seq', p)),
  array['SELECT','USAGE']::text[],
  'nech_service gets exactly USAGE and SELECT on a private sequence the owner creates'
);

-- The private-plane check, on effective privileges: tables, columns, sequences (USAGE is a sequence's
-- own privilege, which has_table_privilege never reports) and PUBLIC.
create function pg_temp.private_grant_leaks() returns setof text language sql as $$
  select r || ' ' || c.relname
  from pg_class c
  cross join unnest(array['anon', 'authenticated', 'nech_api', 'nech_jobs']) r
  where c.relnamespace = 'private'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f', 'S')
    and (has_table_privilege(r, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
         or has_any_column_privilege(r, c.oid, 'SELECT,INSERT,UPDATE,REFERENCES')
         or case when c.relkind = 'S' then has_sequence_privilege(r, c.oid, 'USAGE,SELECT,UPDATE') else false end)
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
revoke select on private.roles_probe from public;
grant usage on sequence private.roles_probe_seq to nech_jobs;
select isnt_empty('select * from pg_temp.private_grant_leaks()', 'planted: a sequence USAGE grant to nech_jobs is caught');

-- Planted control: a membership holding ADMIN alone, which could grant itself SET, shows in the entry
-- check.
create role roles_probe_admin nologin;
grant nech_service to roles_probe_admin with admin option, set false, inherit false;
select isnt_empty(
  $$ select entry from pg_temp.role_entries() as e (entry) where entry = 'roles_probe_admin in nech_service' $$,
  'planted: an ADMIN-only membership in nech_service is caught'
);

select * from finish();
rollback;
