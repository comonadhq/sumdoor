-- Context: Enrichment · Block: B10/S1 · Band: 30–32
-- public.category_mappings: exact column set, word-for-word purposes, FORCE RLS,
-- globals_write_refused for all runtime roles, provider/match CHECKs, country FK, unique triple
-- (nulls not distinct), global-only lineage trigger and category_id delete refusal.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
grant usage on schema extensions to nech_api;
grant nech_api, nech_service, nech_jobs to postgres with set true, inherit false;

select plan(28);

-- ── Shape, FORCE RLS and exact column purposes (D68) ─────────────────────────────────────────────
select has_table('public', 'category_mappings', 'public.category_mappings exists');
select columns_are(
  'public',
  'category_mappings',
  array['id', 'provider', 'provider_code', 'country', 'category_id', 'match'],
  'category_mappings has the exact 6 columns of its contract'
);
select col_is_pk('public', 'category_mappings', array['id'], 'category_mappings primary key is (id)');
select ok(
  (select relrowsecurity and relforcerowsecurity from pg_class where oid = 'public.category_mappings'::regclass),
  'category_mappings enables and forces row level security'
);
select results_eq(
  $$ select a.attname::text collate "default", col_description('public.category_mappings'::regclass, a.attnum)
     from pg_attribute a
     where a.attrelid = 'public.category_mappings'::regclass and a.attnum > 0 and not a.attisdropped
     order by a.attnum $$,
  $$ values
    ('id', 'the primary key of the mapping row; the row for every market has no country to key on'),
    ('provider', 'the taxonomy the code belongs to: Plaid PFC v2, the Salt Edge v6 personal tree, MCC, or one of the import formats whose rows B31 adds'),
    ('provider_code', 'the code in that taxonomy, as it arrives on a Transaction'),
    ('country', 'the market the row applies to: null for every market, a country code only where a market differs'),
    ('category_id', 'the Category the code maps to'),
    ('match', 'exact when the code names the Category itself; parent_only when the code merges several commitments, so it reaches only their parent and never a country child (ADR 0012 D1)')
  $$,
  'category_mappings: every column comment matches its contract purpose word for word'
);

-- ── Fixtures ─────────────────────────────────────────────────────────────────────────────────────
insert into auth.users (id, email) values
  ('11111111-1111-4111-8111-111111111111', 'cm-owner@test.nech.localhost');
insert into public.categories (id, space_id, slug, labels) values
  ('aaaaaaaa-0100-4000-8000-000000000100', null, 'zz-map-global', '{"en-GB":"ZZ Map Global"}'::jsonb);
insert into public.categories (id, space_id, name) values
  ('bbbbbbbb-0100-4000-8000-000000000100', (select id from public.spaces where owner_id = '11111111-1111-4111-8111-111111111111'), 'ZZ Map Space');

-- All 7 providers accepted, plus both match values and null vs country rows.
select lives_ok(
  $$ insert into public.category_mappings (provider, provider_code, country, category_id, match) values
       ('plaid_pfc_v2', 'ZZ_CODE_1', null, 'aaaaaaaa-0100-4000-8000-000000000100', 'parent_only'),
       ('plaid_pfc_v2', 'ZZ_CODE_1', 'GB', 'aaaaaaaa-0100-4000-8000-000000000100', 'exact'),
       ('saltedge_v6', 'zz.code.2', null, 'aaaaaaaa-0100-4000-8000-000000000100', 'exact'),
       ('mcc', 'ZZ9311', null, 'aaaaaaaa-0100-4000-8000-000000000100', 'parent_only'),
       ('ofx', 'ZZ_OFX', null, 'aaaaaaaa-0100-4000-8000-000000000100', 'exact'),
       ('monarch', 'ZZ_MONARCH', null, 'aaaaaaaa-0100-4000-8000-000000000100', 'exact'),
       ('lunchmoney', 'ZZ_LUNCH', null, 'aaaaaaaa-0100-4000-8000-000000000100', 'exact'),
       ('ynab', 'ZZ_YNAB', null, 'aaaaaaaa-0100-4000-8000-000000000100', 'exact') $$,
  'all seven providers, both match values, null country and market override are accepted'
);

-- ── Constraints, uniqueness, lineage and delete refusal ──────────────────────────────────────────
select throws_ok(
  $$ insert into public.category_mappings (provider, provider_code, country, category_id, match)
     values ('plaid_pfc_v2', 'ZZ_BAD_CC', 'XX', 'aaaaaaaa-0100-4000-8000-000000000100', 'exact') $$,
  '23503', null, 'country XX is refused with 23503'
);
select throws_ok(
  $$ insert into public.category_mappings (provider, provider_code, country, category_id, match)
     values ('unknown_provider', 'ZZ_BAD_P', null, 'aaaaaaaa-0100-4000-8000-000000000100', 'exact') $$,
  '23514', null, 'an unknown provider is refused with 23514'
);
select throws_ok(
  $$ insert into public.category_mappings (provider, provider_code, country, category_id, match)
     values ('plaid_pfc_v2', 'ZZ_BAD_M', null, 'aaaaaaaa-0100-4000-8000-000000000100', 'fuzzy') $$,
  '23514', null, 'an unknown match value is refused with 23514'
);
select throws_ok(
  $$ insert into public.category_mappings (provider, provider_code, country, category_id, match)
     values ('plaid_pfc_v2', 'ZZ_CODE_1', 'GB', 'aaaaaaaa-0100-4000-8000-000000000100', 'exact') $$,
  '23505', null, 'duplicate (provider, provider_code, country) with country set gives 23505'
);
select throws_ok(
  $$ insert into public.category_mappings (provider, provider_code, country, category_id, match)
     values ('plaid_pfc_v2', 'ZZ_CODE_1', null, 'aaaaaaaa-0100-4000-8000-000000000100', 'exact') $$,
  '23505', null, 'duplicate (provider, provider_code, null) for every market gives 23505 (nulls not distinct)'
);
select throws_ok(
  $$ insert into public.category_mappings (provider, provider_code, country, category_id, match)
     values ('plaid_pfc_v2', 'ZZ_SPACE_TARGET', null, 'bbbbbbbb-0100-4000-8000-000000000100', 'exact') $$,
  '23514', null, 'a mapping that names a Space Category fails 23514 as the table owner'
);
select throws_ok(
  $$ delete from public.categories where id = 'aaaaaaaa-0100-4000-8000-000000000100' $$,
  '23503', null, 'a global Category referenced by category_mappings cannot be deleted (23503)'
);

-- ── globals_write_refused on public.category_mappings ────────────────────────────────────────────
select set_config('request.jwt.claims',
  '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);

set local role authenticated;
select is(
  (select count(*)::int from public.category_mappings where provider_code = 'ZZ_CODE_1'),
  2, 'authenticated reads category_mappings'
);
select throws_ok(
  $$ insert into public.category_mappings (provider, provider_code, country, category_id, match)
     values ('mcc', 'ZZ_AUTH', null, 'aaaaaaaa-0100-4000-8000-000000000100', 'exact') $$,
  '42501', null, 'globals_write_refused: authenticated INSERT on category_mappings gives 42501'
);
select throws_ok(
  $$ update public.category_mappings set match = 'exact' where provider_code = 'ZZ_CODE_1' $$,
  '42501', null, 'globals_write_refused: authenticated UPDATE on category_mappings gives 42501'
);
select throws_ok(
  $$ delete from public.category_mappings where provider_code = 'ZZ_CODE_1' $$,
  '42501', null, 'globals_write_refused: authenticated DELETE on category_mappings gives 42501'
);
reset role;

set local role nech_service;
select is(
  (select count(*)::int from public.category_mappings where provider_code = 'ZZ_CODE_1'),
  2, 'nech_service reads category_mappings'
);
select throws_ok(
  $$ insert into public.category_mappings (provider, provider_code, country, category_id, match)
     values ('mcc', 'ZZ_SVC', null, 'aaaaaaaa-0100-4000-8000-000000000100', 'exact') $$,
  '42501', null, 'globals_write_refused: nech_service INSERT on category_mappings gives 42501'
);
select throws_ok(
  $$ update public.category_mappings set match = 'exact' where provider_code = 'ZZ_CODE_1' $$,
  '42501', null, 'globals_write_refused: nech_service UPDATE on category_mappings gives 42501'
);
select throws_ok(
  $$ delete from public.category_mappings where provider_code = 'ZZ_CODE_1' $$,
  '42501', null, 'globals_write_refused: nech_service DELETE on category_mappings gives 42501'
);
reset role;

set local role nech_jobs;
select is(
  (select count(*)::int from public.category_mappings where provider_code = 'ZZ_CODE_1'),
  2, 'nech_jobs reads category_mappings'
);
select throws_ok(
  $$ insert into public.category_mappings (provider, provider_code, country, category_id, match)
     values ('mcc', 'ZZ_JOBS', null, 'aaaaaaaa-0100-4000-8000-000000000100', 'exact') $$,
  '42501', null, 'globals_write_refused: nech_jobs INSERT on category_mappings gives 42501'
);
select throws_ok(
  $$ update public.category_mappings set match = 'exact' where provider_code = 'ZZ_CODE_1' $$,
  '42501', null, 'globals_write_refused: nech_jobs UPDATE on category_mappings gives 42501'
);
select throws_ok(
  $$ delete from public.category_mappings where provider_code = 'ZZ_CODE_1' $$,
  '42501', null, 'globals_write_refused: nech_jobs DELETE on category_mappings gives 42501'
);
reset role;

set local role anon;
select throws_ok('select * from public.category_mappings', '42501', null, 'anon is refused on category_mappings');
reset role;

set local role nech_api;
select throws_ok('select * from public.category_mappings', '42501', null, 'nech_api without role switch is refused on category_mappings');
reset role;

-- Grants matrix over the 5 runtime roles.
select is(
  (select array_agg(r || ':' || p order by r, p)
   from unnest(array['anon','authenticated','nech_api','nech_service','nech_jobs']) r,
        unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p
   where has_table_privilege(r, 'public.category_mappings', p)),
  array['authenticated:SELECT', 'nech_jobs:SELECT', 'nech_service:SELECT'],
  'category_mappings grants: SELECT only to authenticated, nech_jobs and nech_service'
);

select * from finish();
rollback;
