-- Context: Enrichment · Block: B10/S1 · Band: 30–32
-- public.categories: exact column set, word-for-word purposes, FORCE RLS, Space isolation,
-- globals_write_refused, column-listed authenticated UPDATE, CHECKs, slug trigger & immutability,
-- uniqueness indexes, lineage trigger & cycle guard, FK delete refusal, Space cascade, Realtime
-- broadcast, and runtime role boundaries (ADR 0012 D1, ADR 0013 D3, ADR 0009 D8).
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
grant usage on schema extensions to nech_api;
grant nech_api, nech_service, nech_jobs to postgres with set true, inherit false;

select plan(85);

-- ── Shape, FORCE RLS and exact column purposes (D68) ─────────────────────────────────────────────
select has_table('public', 'categories', 'public.categories exists');
select columns_are(
  'public',
  'categories',
  array[
    'id', 'space_id', 'parent_id', 'slug', 'name', 'labels', 'icon', 'colour',
    'flow_type_default', 'system', 'country_codes', 'cadence_hint', 'amount_agnostic', 'payee_hints'
  ],
  'categories has the exact 14 columns of its contract (excluded, created_at and updated_at omitted)'
);
select col_is_pk('public', 'categories', array['id'], 'categories primary key is (id)');
select ok(
  (select relrowsecurity and relforcerowsecurity from pg_class where oid = 'public.categories'::regclass),
  'categories enables and forces row level security'
);
select results_eq(
  $$ select a.attname::text collate "default", col_description('public.categories'::regclass, a.attnum)
     from pg_attribute a
     where a.attrelid = 'public.categories'::regclass and a.attnum > 0 and not a.attisdropped
     order by a.attnum $$,
  $$ values
    ('id', 'the Category id; Transactions, Splits, Category mappings, Merchants, Rules and Envelopes point at it'),
    ('space_id', 'the Space that added the Category; null on a global row, which every Space reads and none writes'),
    ('parent_id', 'the Category this one sits under in the tree; null at the top level'),
    ('slug', 'the key of the Category, fixed when the row is created: the key its seed gives a global row, util.slugify() of the name on a Space row, or the row id where that is null; seeds name a parent and a mapping names its Category by it, and the derived colour is computed from it'),
    ('name', 'the name the User gave a Category of their Space; null on a global row, whose names are in labels'),
    ('labels', 'the display name of a global Category, keyed by copy-locale tag (ADR 0012 D1); null on a Space row, which is shown under name'),
    ('icon', 'the name of the lucide icon shown beside the Category'),
    ('colour', 'optional; the palette token chosen for the Category; when null the colour is derived from the slug, so it is the same on every surface'),
    ('flow_type_default', 'the Flow type an outflow in this Category takes when no override, Kind, fee signal or confirmed Recurring series decides first; never applied to an inflow (ADR 0013 D3, D4)'),
    ('system', 'true on the Categories that Nech''s own rules name and seed: Cash, Uncategorised, Refund, Fees & interest, Transfer'),
    ('country_codes', 'the countries a global Category is shown in; a row that names none is shown in every country (ADR 0012 D1)'),
    ('cadence_hint', 'the instalment pattern of a country commitment (Council tax: 10 monthly from April), so Recurring detection expects it only in its instalment months (ADR 0012 D1)'),
    ('amount_agnostic', 'true where the bill''s amount varies (utilities, telecom), so Recurring detection does not hold the series to an expected amount'),
    ('payee_hints', 'the seeded hints that, with cadence_hint, reach a country commitment child, which no Provider code identifies (ADR 0012 D1)')
  $$,
  'categories: every column comment matches its contract purpose word for word'
);

-- ── Fixtures (never assume global tables are empty; fixture slugs start with zz) ──────────────────
insert into auth.users (id, email) values
  ('11111111-1111-4111-8111-111111111111', 'cat-owner@test.nech.localhost'),
  ('22222222-2222-4222-8222-222222222222', 'cat-other@test.nech.localhost'),
  ('33333333-3333-4333-8333-333333333333', 'cat-cascade@test.nech.localhost');

create temporary table cat_actor on commit drop as
  select case s.owner_id
           when '11111111-1111-4111-8111-111111111111' then 'owner'
           when '22222222-2222-4222-8222-222222222222' then 'other'
           else 'cascade'
         end as who,
         s.owner_id as user_id,
         s.id as space_id,
         'space:' || s.id::text as topic,
         json_build_object('sub', s.owner_id, 'role', 'authenticated')::text as claims
  from public.spaces s
  where s.owner_id in (
    '11111111-1111-4111-8111-111111111111',
    '22222222-2222-4222-8222-222222222222',
    '33333333-3333-4333-8333-333333333333'
  );
grant select on cat_actor to public;

create function pg_temp.as_cat_actor(who text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', (select claims from cat_actor a where a.who = as_cat_actor.who), true);
end;
$$;
grant execute on function pg_temp.as_cat_actor(text) to public;

-- Seed fixture global rows (owner role).
insert into public.categories (id, space_id, slug, labels, flow_type_default, system, country_codes, payee_hints) values
  ('aaaaaaaa-0001-4000-8000-000000000001', null, 'zz-global-root', '{"en-GB":"ZZ Global Root"}'::jsonb, 'essential_regular', true, '{}', '{}'),
  ('aaaaaaaa-0002-4000-8000-000000000002', null, 'zz-global-uk', '{"en-GB":"ZZ Council Tax"}'::jsonb, 'essential_regular', false, array['GB'], array['council']),
  ('aaaaaaaa-0003-4000-8000-000000000003', null, 'zz-global-keep', '{"en-GB":"ZZ Global Keep"}'::jsonb, null, false, array['GB', 'US'], '{}');

-- Verify global row kept its explicit slug.
select is(
  (select slug from public.categories where id = 'aaaaaaaa-0003-4000-8000-000000000003'),
  'zz-global-keep',
  'a global row keeps the slug it is given'
);

-- Seed Space rows for owner and other via owner role for baseline checks.
insert into public.categories (id, space_id, parent_id, name, flow_type_default) values
  ('bbbbbbbb-0001-4000-8000-000000000001', (select space_id from cat_actor where who = 'owner'), 'aaaaaaaa-0001-4000-8000-000000000001', 'Owner Baseline', 'discretionary_irregular'),
  ('cccccccc-0001-4000-8000-000000000001', (select space_id from cat_actor where who = 'other'), null, 'Other Baseline', 'fees_interest');

-- ── space_isolation_categories ───────────────────────────────────────────────────────────────────
select pg_temp.as_cat_actor('owner');
set local role authenticated;
select is(
  (select count(*)::int from public.categories where id in ('aaaaaaaa-0001-4000-8000-000000000001', 'bbbbbbbb-0001-4000-8000-000000000001', 'cccccccc-0001-4000-8000-000000000001')),
  2,
  'space_isolation_categories: owner reads global rows and their own Space row, never the other User''s row'
);
select is(
  (select count(*)::int from public.categories where id = 'cccccccc-0001-4000-8000-000000000001'),
  0,
  'space_isolation_categories: owner cannot see the other User''s Space Category'
);
select throws_ok(
  $$ insert into public.categories (space_id, name)
     select space_id, 'Cross-space sneak' from cat_actor where who = 'other' $$,
  '42501', null,
  'space_isolation_categories: owner cannot insert a Category into the other User''s Space'
);
update public.categories set name = 'Hijacked' where id = 'cccccccc-0001-4000-8000-000000000001';
delete from public.categories where id = 'cccccccc-0001-4000-8000-000000000001';
reset role;

select is(
  (select name from public.categories where id = 'cccccccc-0001-4000-8000-000000000001'),
  'Other Baseline',
  'space_isolation_categories: owner UPDATE and DELETE leave the other User''s Category untouched'
);

select pg_temp.as_cat_actor('other');
set local role authenticated;
select is(
  (select count(*)::int from public.categories where id in ('aaaaaaaa-0001-4000-8000-000000000001', 'bbbbbbbb-0001-4000-8000-000000000001', 'cccccccc-0001-4000-8000-000000000001')),
  2,
  'space_isolation_categories: other User reads global rows and their own Space row, never owner''s row'
);
reset role;

-- ── globals_write_refused on public.categories ───────────────────────────────────────────────────
select pg_temp.as_cat_actor('owner');
set local role authenticated;
select throws_ok(
  $$ insert into public.categories (space_id, slug, labels)
     values (null, 'zz-auth-global', '{"en-GB":"Blocked"}'::jsonb) $$,
  '42501', null,
  'globals_write_refused: authenticated INSERT of a global Category gives 42501'
);
update public.categories set icon = 'flame' where id = 'aaaaaaaa-0001-4000-8000-000000000001';
delete from public.categories where id = 'aaaaaaaa-0001-4000-8000-000000000001';
reset role;
select is(
  (select coalesce(icon, 'none') from public.categories where id = 'aaaaaaaa-0001-4000-8000-000000000001'),
  'none',
  'globals_write_refused: authenticated UPDATE and DELETE of a global Category change no row'
);

set local role nech_service;
select cmp_ok(
  (select count(*)::int from public.categories where id = 'aaaaaaaa-0001-4000-8000-000000000001'),
  '=', 1, 'nech_service reads public.categories'
);
select throws_ok(
  $$ insert into public.categories (space_id, slug, labels)
     values (null, 'zz-svc-global', '{"en-GB":"Blocked"}'::jsonb) $$,
  '42501', null, 'globals_write_refused: nech_service INSERT of a global row gives 42501'
);
select throws_ok(
  $$ update public.categories set icon = 'flame' where id = 'aaaaaaaa-0001-4000-8000-000000000001' $$,
  '42501', null, 'globals_write_refused: nech_service UPDATE of a global row gives 42501'
);
select throws_ok(
  $$ delete from public.categories where id = 'aaaaaaaa-0001-4000-8000-000000000001' $$,
  '42501', null, 'globals_write_refused: nech_service DELETE of a global row gives 42501'
);
select throws_ok(
  $$ insert into public.categories (space_id, name)
     select space_id, 'Svc Space Row' from cat_actor where who = 'owner' $$,
  '42501', null, 'nech_service INSERT of a Space row gives 42501'
);
select throws_ok(
  $$ update public.categories set name = 'Svc Edit' where id = 'bbbbbbbb-0001-4000-8000-000000000001' $$,
  '42501', null, 'nech_service UPDATE of a Space row gives 42501'
);
select throws_ok(
  $$ delete from public.categories where id = 'bbbbbbbb-0001-4000-8000-000000000001' $$,
  '42501', null, 'nech_service DELETE of a Space row gives 42501'
);
reset role;

set local role nech_jobs;
select cmp_ok(
  (select count(*)::int from public.categories where id = 'aaaaaaaa-0001-4000-8000-000000000001'),
  '=', 1, 'nech_jobs reads public.categories'
);
select throws_ok(
  $$ insert into public.categories (space_id, slug, labels)
     values (null, 'zz-jobs-global', '{"en-GB":"Blocked"}'::jsonb) $$,
  '42501', null, 'globals_write_refused: nech_jobs INSERT of a global row gives 42501'
);
select throws_ok(
  $$ update public.categories set icon = 'flame' where id = 'aaaaaaaa-0001-4000-8000-000000000001' $$,
  '42501', null, 'globals_write_refused: nech_jobs UPDATE of a global row gives 42501'
);
select throws_ok(
  $$ delete from public.categories where id = 'aaaaaaaa-0001-4000-8000-000000000001' $$,
  '42501', null, 'globals_write_refused: nech_jobs DELETE of a global row gives 42501'
);
select throws_ok(
  $$ insert into public.categories (space_id, name)
     select space_id, 'Jobs Space Row' from cat_actor where who = 'owner' $$,
  '42501', null, 'nech_jobs INSERT of a Space row gives 42501'
);
select throws_ok(
  $$ update public.categories set name = 'Jobs Edit' where id = 'bbbbbbbb-0001-4000-8000-000000000001' $$,
  '42501', null, 'nech_jobs UPDATE of a Space row gives 42501'
);
select throws_ok(
  $$ delete from public.categories where id = 'bbbbbbbb-0001-4000-8000-000000000001' $$,
  '42501', null, 'nech_jobs DELETE of a Space row gives 42501'
);
reset role;

set local role anon;
select throws_ok('select * from public.categories', '42501', null, 'anon is refused on public.categories');
reset role;

set local role nech_api;
select throws_ok('select * from public.categories', '42501', null, 'nech_api without role switch is refused on public.categories');
reset role;

-- ── authenticated allowed vs refused UPDATE columns ──────────────────────────────────────────────
select pg_temp.as_cat_actor('owner');
set local role authenticated;
select lives_ok(
  $$ update public.categories
     set name = 'Owner Renamed',
         parent_id = 'aaaaaaaa-0002-4000-8000-000000000002',
         icon = 'home',
         colour = 'chart-3',
         flow_type_default = 'loan_principal'
     where id = 'bbbbbbbb-0001-4000-8000-000000000001' $$,
  'authenticated updates name, parent_id, icon, colour and flow_type_default on its own row'
);
select throws_ok(
  $$ update public.categories set slug = 'changed' where id = 'bbbbbbbb-0001-4000-8000-000000000001' $$,
  '42501', null, 'authenticated UPDATE on slug gives 42501'
);
select throws_ok(
  $$ update public.categories set system = true where id = 'bbbbbbbb-0001-4000-8000-000000000001' $$,
  '42501', null, 'authenticated UPDATE on system gives 42501'
);
select throws_ok(
  $$ update public.categories set labels = '{"en-GB":"Nope"}'::jsonb where id = 'bbbbbbbb-0001-4000-8000-000000000001' $$,
  '42501', null, 'authenticated UPDATE on labels gives 42501'
);
select throws_ok(
  $$ update public.categories set country_codes = array['GB'] where id = 'bbbbbbbb-0001-4000-8000-000000000001' $$,
  '42501', null, 'authenticated UPDATE on country_codes gives 42501'
);
select throws_ok(
  $$ update public.categories set cadence_hint = '{"months":["01"]}'::jsonb where id = 'bbbbbbbb-0001-4000-8000-000000000001' $$,
  '42501', null, 'authenticated UPDATE on cadence_hint gives 42501'
);
select throws_ok(
  $$ update public.categories set amount_agnostic = true where id = 'bbbbbbbb-0001-4000-8000-000000000001' $$,
  '42501', null, 'authenticated UPDATE on amount_agnostic gives 42501'
);
select throws_ok(
  $$ update public.categories set payee_hints = array['council'] where id = 'bbbbbbbb-0001-4000-8000-000000000001' $$,
  '42501', null, 'authenticated UPDATE on payee_hints gives 42501'
);
select throws_ok(
  $$ update public.categories set space_id = null where id = 'bbbbbbbb-0001-4000-8000-000000000001' $$,
  '42501', null, 'authenticated UPDATE on space_id gives 42501'
);
reset role;

-- Read-back: rename kept original slug, allowed fields updated.
select results_eq(
  $$ select slug, name, parent_id, icon, colour, flow_type_default
     from public.categories where id = 'bbbbbbbb-0001-4000-8000-000000000001' $$,
  $$ values ('owner-baseline', 'Owner Renamed', 'aaaaaaaa-0002-4000-8000-000000000002'::uuid, 'home', 'chart-3', 'loan_principal') $$,
  'rename leaves slug unchanged and allowed column updates read back'
);

-- Owner cannot mutate slug after creation (23514).
select throws_ok(
  $$ update public.categories set slug = 'owner-new-slug' where id = 'bbbbbbbb-0001-4000-8000-000000000001' $$,
  '23514', null, 'owner UPDATE changing slug is refused with 23514'
);

-- ── CHECK constraints (23514) ────────────────────────────────────────────────────────────────────
-- flow_type_default accepts all four values and null.
select lives_ok(
  $$ insert into public.categories (space_id, name, flow_type_default)
     select (select space_id from cat_actor where who = 'owner'), 'FT ' || v.n, v.ft
     from (values
       (1, 'essential_regular'),
       (2, 'discretionary_irregular'),
       (3, 'fees_interest'),
       (4, 'loan_principal'),
       (5, null)
     ) v(n, ft) $$,
  'flow_type_default accepts each of its four values and null'
);
select throws_ok(
  $$ insert into public.categories (space_id, name, flow_type_default)
     select space_id, 'Bad FT transfer', 'transfer' from cat_actor where who = 'owner' $$,
  '23514', null, 'flow_type_default refuses transfer'
);
select throws_ok(
  $$ insert into public.categories (space_id, name, flow_type_default)
     select space_id, 'Bad FT income', 'income' from cat_actor where who = 'owner' $$,
  '23514', null, 'flow_type_default refuses income'
);
select throws_ok(
  $$ insert into public.categories (space_id, name, flow_type_default)
     select space_id, 'Bad FT refund', 'refund' from cat_actor where who = 'owner' $$,
  '23514', null, 'flow_type_default refuses refund'
);
select throws_ok(
  $$ insert into public.categories (space_id, name, flow_type_default)
     select space_id, 'Bad FT uncategorised', 'uncategorised' from cat_actor where who = 'owner' $$,
  '23514', null, 'flow_type_default refuses uncategorised'
);
select throws_ok(
  $$ insert into public.categories (space_id, name, flow_type_default)
     select space_id, 'Bad FT savings_investment', 'savings_investment' from cat_actor where who = 'owner' $$,
  '23514', null, 'flow_type_default refuses savings_investment'
);

-- colour accepts all eight tokens and null, refuses raw hex.
select lives_ok(
  $$ insert into public.categories (space_id, name, colour)
     select (select space_id from cat_actor where who = 'owner'), 'Colour ' || v.n, v.c
     from (values
       (1, 'chart-1'), (2, 'chart-2'), (3, 'chart-3'), (4, 'chart-4'),
       (5, 'chart-5'), (6, 'chart-6'), (7, 'chart-7'), (8, 'chart-8'), (9, null)
     ) v(n, c) $$,
  'colour accepts chart-1 through chart-8 and null'
);
select throws_ok(
  $$ insert into public.categories (space_id, name, colour)
     select space_id, 'Bad Hex', '#112233' from cat_actor where who = 'owner' $$,
  '23514', null, 'colour refuses raw hex or unknown token'
);

-- system, name and labels CHECKs.
select throws_ok(
  $$ insert into public.categories (space_id, name, system)
     select space_id, 'Space System', true from cat_actor where who = 'owner' $$,
  '23514', null, 'a Space row with system true is refused'
);
select throws_ok(
  $$ insert into public.categories (space_id, slug, name, labels)
     values (null, 'zz-bad-gname', 'Not Allowed', '{"en-GB":"X"}'::jsonb) $$,
  '23514', null, 'a global row with a name is refused'
);
select throws_ok(
  $$ insert into public.categories (space_id, slug, labels)
     values (null, 'zz-bad-glabels', null) $$,
  '23514', null, 'a global row without labels is refused'
);
select throws_ok(
  $$ insert into public.categories (space_id, slug, labels)
     values (null, 'zz-bad-glabels-arr', '["not-object"]'::jsonb) $$,
  '23514', null, 'a global row with non-object labels is refused'
);
select throws_ok(
  $$ insert into public.categories (space_id, name, labels)
     select space_id, 'Space Labels', '{"en-GB":"Nope"}'::jsonb from cat_actor where who = 'owner' $$,
  '23514', null, 'a Space row with labels is refused'
);
select throws_ok(
  $$ insert into public.categories (space_id, slug, name)
     select space_id, 'no-name', null from cat_actor where who = 'owner' $$,
  '23514', null, 'a Space row without a name is refused'
);
select throws_ok(
  $$ insert into public.categories (space_id, name)
     select space_id, '   ' from cat_actor where who = 'owner' $$,
  '23514', null, 'a Space row with a blank name is refused'
);

-- country_codes and payee_hints array CHECKs.
select throws_ok(
  $$ insert into public.categories (space_id, slug, labels, country_codes)
     values (null, 'zz-cc-null', '{"en-GB":"X"}'::jsonb, array['GB', null]) $$,
  '23514', null, 'country_codes refuses a NULL element'
);
select throws_ok(
  $$ insert into public.categories (space_id, slug, labels, country_codes)
     values (null, 'zz-cc-2d', '{"en-GB":"X"}'::jsonb, array[['GB'], ['US']]) $$,
  '23514', null, 'country_codes refuses a second dimension'
);
select throws_ok(
  $$ insert into public.categories (space_id, slug, labels, country_codes)
     values (null, 'zz-cc-lower', '{"en-GB":"X"}'::jsonb, array['gb']) $$,
  '23514', null, 'country_codes refuses lower-case letters'
);
select throws_ok(
  $$ insert into public.categories (space_id, slug, labels, country_codes)
     values (null, 'zz-cc-3char', '{"en-GB":"X"}'::jsonb, array['GBR']) $$,
  '23514', null, 'country_codes refuses a three-letter element'
);
select throws_ok(
  $$ insert into public.categories (space_id, slug, labels, country_codes)
     values (null, 'zz-cc-pipe', '{"en-GB":"X"}'::jsonb, array['GB|US']) $$,
  '23514', null, 'country_codes refuses a pipe-delimited element'
);
select throws_ok(
  $$ insert into public.categories (space_id, slug, labels, payee_hints)
     values (null, 'zz-ph-null', '{"en-GB":"X"}'::jsonb, array['council', null]) $$,
  '23514', null, 'payee_hints refuses a NULL element'
);
select throws_ok(
  $$ insert into public.categories (space_id, slug, labels, payee_hints)
     values (null, 'zz-ph-2d', '{"en-GB":"X"}'::jsonb, array[['council'], ['tax']]) $$,
  '23514', null, 'payee_hints refuses a second dimension'
);

-- ── Slug trigger derivations ─────────────────────────────────────────────────────────────────────
insert into public.categories (id, space_id, name) values
  ('bbbbbbbb-0010-4000-8000-000000000010', (select space_id from cat_actor where who = 'owner'), 'Council Tax 2026/27'),
  ('bbbbbbbb-0011-4000-8000-000000000011', (select space_id from cat_actor where who = 'owner'), 'Αλφα'),
  ('bbbbbbbb-0012-4000-8000-000000000012', (select space_id from cat_actor where who = 'owner'), 'Café');

select is(
  (select slug from public.categories where id = 'bbbbbbbb-0010-4000-8000-000000000010'),
  'council-tax-2026-27',
  'Council Tax 2026/27 derives slug council-tax-2026-27'
);
select is(
  (select slug from public.categories where id = 'bbbbbbbb-0011-4000-8000-000000000011'),
  'bbbbbbbb-0011-4000-8000-000000000011',
  'a Greek-only name whose util.slugify() is null derives id::text as slug'
);
select is(
  (select slug from public.categories where id = 'bbbbbbbb-0012-4000-8000-000000000012'),
  'cafe',
  'Café derives unaccented slug cafe'
);

-- ── Uniqueness indexes (23505) ───────────────────────────────────────────────────────────────────
select throws_ok(
  $$ insert into public.categories (space_id, slug, labels)
     values (null, 'zz-global-root', '{"en-GB":"Duplicate"}'::jsonb) $$,
  '23505', null, 'two global rows with one slug give 23505'
);
select throws_ok(
  $$ insert into public.categories (space_id, parent_id, name)
     select space_id, 'aaaaaaaa-0002-4000-8000-000000000002', '  owner renamed  '
     from cat_actor where who = 'owner' $$,
  '23505', null, 'two Space rows under the same parent differing only in case or outer spaces give 23505'
);
select throws_ok(
  $$ insert into public.categories (space_id, parent_id, name)
     select space_id, null, '  council tax 2026/27  '
     from cat_actor where who = 'owner' $$,
  '23505', null, 'two top-level Space rows differing only in case or outer spaces give 23505'
);
select lives_ok(
  $$ insert into public.categories (space_id, name) values
       ((select space_id from cat_actor where who = 'owner'), 'Αλφα 1'),
       ((select space_id from cat_actor where who = 'owner'), 'Βητα 1'),
       ((select space_id from cat_actor where who = 'owner'), 'C++'),
       ((select space_id from cat_actor where who = 'owner'), 'C#') $$,
  'two non-Latin names sharing a digit and C++ beside C# all land'
);
select lives_ok(
  $$ insert into public.categories (space_id, parent_id, name) values
       ((select space_id from cat_actor where who = 'owner'), 'aaaaaaaa-0001-4000-8000-000000000001', 'Council Tax 2026/27'),
       ((select space_id from cat_actor where who = 'other'), null, 'Council Tax 2026/27') $$,
  'the same name under two parents and in two Spaces is accepted'
);

-- ── Lineage and cycle guards (23514 as owner AND authenticated) ──────────────────────────────────
-- Global parent & same-Space parent accepted as owner and authenticated.
insert into public.categories (id, space_id, parent_id, name) values
  ('bbbbbbbb-0020-4000-8000-000000000020', (select space_id from cat_actor where who = 'owner'), null, 'Chain A'),
  ('bbbbbbbb-0021-4000-8000-000000000021', (select space_id from cat_actor where who = 'owner'), 'bbbbbbbb-0020-4000-8000-000000000020', 'Chain B'),
  ('bbbbbbbb-0022-4000-8000-000000000022', (select space_id from cat_actor where who = 'owner'), 'bbbbbbbb-0021-4000-8000-000000000021', 'Chain C');

select throws_ok(
  $$ insert into public.categories (space_id, parent_id, name)
     select space_id, 'cccccccc-0001-4000-8000-000000000001', 'Cross Parent Owner'
     from cat_actor where who = 'owner' $$,
  '23514', null, 'owner: a Space row naming another Space''s Category as parent is refused (23514) [control:B10-CATEGORIES-LINEAGE]'
);
select throws_ok(
  $$ insert into public.categories (space_id, parent_id, slug, labels)
     values (null, 'bbbbbbbb-0020-4000-8000-000000000020', 'zz-global-under-space', '{"en-GB":"Bad"}'::jsonb) $$,
  '23514', null, 'owner: a global row naming a Space row as parent is refused (23514)'
);
select throws_ok(
  $$ update public.categories set parent_id = id where id = 'bbbbbbbb-0020-4000-8000-000000000020' $$,
  '23514', null, 'owner: a row naming itself as parent is refused (23514)'
);
select throws_ok(
  $$ update public.categories
     set parent_id = 'bbbbbbbb-0022-4000-8000-000000000022'
     where id = 'bbbbbbbb-0020-4000-8000-000000000020' $$,
  '23514', null, 'owner: a row naming a descendant as parent is refused (23514)'
);

select pg_temp.as_cat_actor('owner');
set local role authenticated;
select lives_ok(
  $$ insert into public.categories (space_id, parent_id, name)
     select space_id, 'aaaaaaaa-0001-4000-8000-000000000001', 'Auth Under Global'
     from cat_actor where who = 'owner' $$,
  'authenticated: a Space row naming a global parent is accepted'
);
select lives_ok(
  $$ insert into public.categories (space_id, parent_id, name)
     select space_id, 'bbbbbbbb-0020-4000-8000-000000000020', 'Auth Under Own'
     from cat_actor where who = 'owner' $$,
  'authenticated: a Space row naming a parent of its own Space is accepted'
);
select throws_ok(
  $$ insert into public.categories (space_id, parent_id, name)
     select space_id, 'cccccccc-0001-4000-8000-000000000001', 'Auth Cross Parent'
     from cat_actor where who = 'owner' $$,
  '23514', null, 'authenticated: a Space row naming another Space''s Category as parent is refused (23514)'
);
select throws_ok(
  $$ update public.categories set parent_id = id where id = 'bbbbbbbb-0020-4000-8000-000000000020' $$,
  '23514', null, 'authenticated: a row naming itself as parent is refused (23514)'
);
select throws_ok(
  $$ update public.categories
     set parent_id = 'bbbbbbbb-0022-4000-8000-000000000022'
     where id = 'bbbbbbbb-0020-4000-8000-000000000020' $$,
  '23514', null, 'authenticated: a row naming a descendant as parent is refused (23514)'
);
reset role;

-- ── Delete refusal (23503) & Space cascade (Open question 9) ─────────────────────────────────────
select throws_ok(
  $$ delete from public.categories where id = 'bbbbbbbb-0020-4000-8000-000000000020' $$,
  '23503', null, 'a Category that a child names cannot be deleted (23503)'
);

-- Plant a Space table pointing at categories with ON DELETE NO ACTION, mirroring transactions.category_id.
create table public.cat_cascade_probe (
  id uuid primary key default gen_random_uuid(),
  space_id uuid not null references public.spaces (id) on delete cascade,
  category_id uuid not null references public.categories (id) on delete no action
);
insert into public.categories (id, space_id, parent_id, name) values
  ('dddddddd-0001-4000-8000-000000000001', (select space_id from cat_actor where who = 'cascade'), null, 'Cascade Parent'),
  ('dddddddd-0002-4000-8000-000000000002', (select space_id from cat_actor where who = 'cascade'), 'dddddddd-0001-4000-8000-000000000001', 'Cascade Child');
insert into public.cat_cascade_probe (space_id, category_id) values
  ((select space_id from cat_actor where who = 'cascade'), 'dddddddd-0002-4000-8000-000000000002'),
  ((select space_id from cat_actor where who = 'cascade'), 'aaaaaaaa-0001-4000-8000-000000000001');

select lives_ok(
  $$ delete from auth.users where id = '33333333-3333-4333-8333-333333333333' $$,
  'deleting the auth user cascades through Space Categories, their child and a planted no-action Space row'
);
select results_eq(
  $$ select
       (select count(*)::int from public.categories where id in ('dddddddd-0001-4000-8000-000000000001', 'dddddddd-0002-4000-8000-000000000002')),
       (select count(*)::int from public.cat_cascade_probe),
       (select count(*)::int from public.categories where id = 'aaaaaaaa-0001-4000-8000-000000000001') $$,
  $$ values (0, 0, 1) $$,
  'Space cascade removes Space Categories and planted Space rows while keeping the referenced global Category'
);

-- ── Realtime broadcast (topic, table, operation and key only) ────────────────────────────────────
delete from realtime.messages where topic in (select topic from cat_actor);

insert into public.categories (id, space_id, slug, labels) values
  ('aaaaaaaa-0099-4000-8000-000000000099', null, 'zz-global-nobroadcast', '{"en-GB":"No Broadcast"}'::jsonb);

select pg_temp.as_cat_actor('owner');
set local role authenticated;
insert into public.categories (id, space_id, name)
select 'bbbbbbbb-0099-4000-8000-000000000099', space_id, 'Realtime Probe'
from cat_actor where who = 'owner';

select results_eq(
  $$ select m.topic,
            m.payload ->> 'table',
            m.payload ->> 'operation',
            coalesce(m.payload -> 'record' ->> 'id', m.payload -> 'old_record' ->> 'id')
     from realtime.messages m
     where m.topic = (select topic from cat_actor where who = 'owner')
       and m.payload ->> 'table' = 'categories'
       and coalesce(m.payload -> 'record' ->> 'id', m.payload -> 'old_record' ->> 'id') = 'bbbbbbbb-0099-4000-8000-000000000099' $$,
  $$ values (
       (select topic from cat_actor where who = 'owner'),
       'categories',
       'INSERT',
       'bbbbbbbb-0099-4000-8000-000000000099'
     ) $$,
  'Realtime: Space row INSERT reaches the owner''s topic with table, operation and primary key'
);
reset role;

select pg_temp.as_cat_actor('other');
set local role authenticated;
select is(
  (select count(*)::int
   from realtime.messages m
   where m.topic = (select topic from cat_actor where who = 'owner')),
  0,
  'Realtime: other User sees no broadcast on the owner''s topic'
);
reset role;

select is(
  (select count(*)::int
   from realtime.messages m
   where m.payload ->> 'table' = 'categories'
     and coalesce(m.payload -> 'record' ->> 'id', m.payload -> 'old_record' ->> 'id') = 'aaaaaaaa-0099-4000-8000-000000000099'),
  0,
  'Realtime: global Category INSERT produces no broadcast'
);

select * from finish();
rollback;
