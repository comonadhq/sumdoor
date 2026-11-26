-- Context: Platform · Block: B10/S1 · Band: 30–32
-- util.tax_year(char(2), date): data-driven tax-year keys from public.country_profiles.tax_year_start
-- (YYYY for 1 January start, else YYYY-YY; null for missing profile or null argument; EXECUTE grant
-- to authenticated, nech_service and nech_jobs, never anon; ADR 0012 D8, DS-73).
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
grant nech_api, nech_service, nech_jobs to postgres with set true, inherit false;

select plan(20);

-- Write or overwrite test profiles inside the rolled-back transaction (never assumes empty table).
insert into public.country_profiles (code, currency_default, locale_default, timezone_default, tax_year_start) values
  ('GB', 'GBP', 'en-GB', 'Europe/London', '{"month": 4, "day": 6}'::jsonb),
  ('US', 'USD', 'en-US', 'America/New_York', '{"month": 1, "day": 1}'::jsonb),
  ('AU', 'AUD', 'en-AU', 'Australia/Sydney', '{"month": 7, "day": 1}'::jsonb)
on conflict (code) do update
  set currency_default = excluded.currency_default,
      locale_default = excluded.locale_default,
      timezone_default = excluded.timezone_default,
      tax_year_start = excluded.tax_year_start;

delete from public.country_profiles where code = 'JP';

-- 6 April boundary (GB) + century rollover
select is(util.tax_year('GB', date '2026-04-05'), '2025-26', '6 April start: 2026-04-05 gives 2025-26');
select is(util.tax_year('GB', date '2026-04-06'), '2026-27', '6 April start: 2026-04-06 gives 2026-27');
select is(util.tax_year('GB', date '2026-01-01'), '2025-26', '6 April start: 2026-01-01 gives 2025-26');
select is(util.tax_year('GB', date '2099-04-06'), '2099-00', '6 April start: 2099-04-06 rolls over to 2099-00');

-- 1 January boundary (US)
select is(util.tax_year('US', date '2026-01-01'), '2026', '1 January start: 2026-01-01 gives 2026');
select is(util.tax_year('US', date '2026-06-15'), '2026', '1 January start: 2026-06-15 gives 2026');
select is(util.tax_year('US', date '2026-12-31'), '2026', '1 January start: 2026-12-31 gives 2026');

-- 1 July boundary (AU)
select is(util.tax_year('AU', date '2026-06-30'), '2025-26', '1 July start: 2026-06-30 gives 2025-26');
select is(util.tax_year('AU', date '2026-07-01'), '2026-27', '1 July start: 2026-07-01 gives 2026-27');

-- Missing profile and null arguments return null, never calendar year or error.
select is(util.tax_year('JP', date '2026-06-15'), null, 'a country with no country_profiles row returns null');
select is(util.tax_year(null, date '2026-06-15'), null, 'null country returns null');
select is(util.tax_year('GB', null), null, 'null date returns null');

-- Function properties: STABLE and STRICT.
select results_eq(
  $$ select p.provolatile::text, p.proisstrict
     from pg_proc p
     where p.oid = 'util.tax_year(character, date)'::regprocedure $$,
  $$ values ('s', true) $$,
  'util.tax_year is STABLE and STRICT'
);

-- EXECUTE privileges: authenticated, nech_service, nech_jobs hold EXECUTE; anon does not.
select ok(has_function_privilege('authenticated', 'util.tax_year(char(2), date)', 'EXECUTE'), 'authenticated holds EXECUTE on util.tax_year');
select ok(has_function_privilege('nech_service', 'util.tax_year(char(2), date)', 'EXECUTE'), 'nech_service holds EXECUTE on util.tax_year');
select ok(has_function_privilege('nech_jobs', 'util.tax_year(char(2), date)', 'EXECUTE'), 'nech_jobs holds EXECUTE on util.tax_year');
select ok(not has_function_privilege('anon', 'util.tax_year(char(2), date)', 'EXECUTE'), 'anon does not hold EXECUTE on util.tax_year');

-- End-to-end execution under each runtime role.
set local role authenticated;
select is(util.tax_year('GB', date '2026-04-06'), '2026-27', 'authenticated executes util.tax_year');
reset role;

set local role nech_jobs;
select is(util.tax_year('AU', date '2026-07-01'), '2026-27', 'nech_jobs executes util.tax_year');
reset role;

set local role anon;
select throws_ok($$ select util.tax_year('GB', date '2026-04-06') $$, '42501', null, 'anon calling util.tax_year gives 42501');
reset role;

select * from finish();
rollback;
