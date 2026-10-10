-- Context: Access · Block: B02/S2 · Band: 00–09
-- countries: the 249 ISO 3166-1 officially assigned alpha-2 codes plus XK, global, written only by
-- migration; every scalar country column references it (DZ-77, ADR 0009 D6).
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
-- The acting roles below call pgTAP as themselves: its functions belong to supabase_admin and stay
-- executable by PUBLIC.
-- The owner may administer the runtime roles but not act as them (PostgreSQL 16+; AGENTS.md §9).
grant nech_api, nech_service, nech_jobs to postgres with set true, inherit false;

select plan(23);

select has_table('public', 'countries', 'public.countries exists');
select columns_are('public', 'countries', array['code'], 'countries has one column, code: no names');
select col_type_is('public', 'countries', 'code', 'character(2)', 'code is char(2)');
select col_is_pk('public', 'countries', 'code', 'code is the primary key');
select ok(
  (select relrowsecurity and relforcerowsecurity from pg_class where oid = 'public.countries'::regclass),
  'countries enables and forces row level security'
);

-- The rows.
select is((select count(*)::int from public.countries), 250, '250 rows: 249 assigned codes plus XK');
select ok(
  (select count(*) = 3 from public.countries where code in ('GB', 'XK', 'US')),
  'GB, US and XK are present'
);
-- The code set, pinned: a code swapped for another keeps the count, so the count alone cannot see it.
-- A change to ISO 3166-1 changes this line in the same migration that changes the rows.
select is(
  (select md5(string_agg(code::text, ',' order by code collate "C")) from public.countries),
  '6444810441964b1311bc998791d38c57',
  'the codes are the ISO 3166-1 assigned alpha-2 codes of 2026-10-09 plus XK (md5 of the ordered codes)'
);
select is_empty(
  $$ select code from public.countries
     where code in ('XX', 'AC', 'CP', 'CQ', 'DG', 'EA', 'IC', 'TA', 'EU', 'UK', 'UN', 'ZZ', 'AN') $$,
  'no unassigned, exceptionally reserved, macro-region, private-use or withdrawn code'
);

-- Constraints.
insert into auth.users (id, email) values
  ('11111111-1111-4111-8111-111111111111', 'countries-owner@test.nech.localhost');
select throws_ok(
  $$ update public.spaces set home_country = 'XX'
     where owner_id = '11111111-1111-4111-8111-111111111111' $$,
  '23503', null, 'the spaces.home_country FK refuses XX'
);
select lives_ok(
  $$ update public.spaces set home_country = 'XK'
     where owner_id = '11111111-1111-4111-8111-111111111111' $$,
  'the FK accepts XK'
);
select throws_ok(
  $$ insert into public.countries (code) values ('gb') $$,
  '23514', null, 'a lower-case code is refused'
);

-- Grants, over the five roles below: SELECT to authenticated, nech_service and nech_jobs, and
-- nothing else to any of them. (service_role, owner-run tooling only, keeps Supabase's default
-- grants in public, ADR 0009 D4.)
select is(
  (select array_agg(r || ':' || p order by r, p)
   from unnest(array['anon','authenticated','nech_api','nech_service','nech_jobs']) r,
        unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p
   where has_table_privilege(r, 'public.countries', p)),
  array['authenticated:SELECT', 'nech_jobs:SELECT', 'nech_service:SELECT'],
  'countries, over the five roles: SELECT to authenticated, nech_jobs and nech_service, and nothing else'
);

select set_config('request.jwt.claims',
  '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);
set local role authenticated;
select is((select count(*)::int from public.countries), 250, 'authenticated reads all 250 codes');
select throws_ok(
  $$ insert into public.countries (code) values ('QZ') $$, '42501', null,
  'authenticated cannot write a global'
);
reset role;

set local role nech_jobs;
select is((select count(*)::int from public.countries), 250, 'nech_jobs reads all 250 codes');
select throws_ok(
  $$ delete from public.countries where code = 'GB' $$, '42501', null, 'nech_jobs cannot write countries'
);
reset role;

set local role nech_service;
select is((select count(*)::int from public.countries), 250, 'nech_service reads all 250 codes');
select throws_ok(
  $$ insert into public.countries (code) values ('QZ') $$, '42501', null,
  'nech_service cannot write countries: written only by migration'
);
reset role;

set local role anon;
select throws_ok(
  $$ select count(*) from public.countries $$, '42501', null, 'anon is refused'
);
reset role;

grant usage on schema extensions to nech_api;
set local role nech_api;
select throws_ok(
  $$ select count(*) from public.countries $$, '42501', null, 'nech_api on its own is refused'
);
reset role;

select is(
  col_description('public.countries'::regclass, 1), 'the country codes Nech accepts',
  'countries.code states its purpose'
);
select is(
  substring(obj_description('public.countries'::regclass, 'pg_class') from 'retention: (.*)$'),
  '{"rules":[{"keep":"global","action":"delete"}],"export":false}',
  'the countries comment ends with its retention clause: global, delete, not exported (DS-79)'
);

select * from finish();
rollback;
