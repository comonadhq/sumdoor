-- Context: Platform (shared kernel) · Block: B02/S2 · Band: 00–09
-- 08_functions.sql: util.slugify fixtures, util.immutable_unaccent, util.generate_inbox over 10,000
-- draws (charset, length, uniqueness), util.generate_inbox_fts and util.set_updated_at; volatility,
-- search_path and the EXECUTE grants each function states (ADR 0003 D5; DS-73).
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
-- The acting roles below call pgTAP as themselves: its functions belong to supabase_admin and stay
-- executable by PUBLIC.
-- The owner may administer the runtime roles but not act as them (PostgreSQL 16+; AGENTS.md §9).
grant nech_api, nech_service, nech_jobs to postgres with set true, inherit false;

select plan(35);

-- Attributes.
select results_eq(
  $$ select p.proname::text collate "default", p.provolatile::text from pg_proc p
     where p.pronamespace = 'util'::regnamespace
       and p.proname in ('immutable_unaccent', 'slugify', 'generate_inbox', 'generate_inbox_fts', 'set_updated_at')
     order by p.proname $$,
  $$ values ('generate_inbox', 'v'), ('generate_inbox_fts', 'i'), ('immutable_unaccent', 'i'),
            ('set_updated_at', 'v'), ('slugify', 'i') $$,
  'the five util functions exist; slugify, unaccent and the search vector are IMMUTABLE'
);
select is_empty(
  $$ select p.proname from pg_proc p
     where p.pronamespace = 'util'::regnamespace
       and p.proname in ('immutable_unaccent', 'slugify', 'generate_inbox', 'generate_inbox_fts', 'set_updated_at')
       and (p.prosecdef or p.proconfig is distinct from array['search_path=""']) $$,
  'every util function is SECURITY INVOKER with an empty search_path'
);

-- EXECUTE: util's callable helpers to authenticated, nech_service and nech_jobs; never anon or
-- nech_api; the trigger function to no one.
create function pg_temp.executors(fn regprocedure) returns text[] language sql as $$
  select coalesce(array_agg(r order by r), '{}')
  from unnest(array['anon','authenticated','nech_api','nech_service','nech_jobs']) r
  where has_function_privilege(r, fn, 'EXECUTE')
$$;
select is_empty(
  $$ select fn::text from unnest(array[
       'util.immutable_unaccent(text)', 'util.slugify(text)', 'util.generate_inbox(integer)',
       'util.generate_inbox_fts(text,text)']::regprocedure[]) fn
     where pg_temp.executors(fn) <> array['authenticated', 'nech_jobs', 'nech_service'] $$,
  'slugify, immutable_unaccent, generate_inbox and generate_inbox_fts: EXECUTE to authenticated, nech_jobs, nech_service'
);
select is(pg_temp.executors('util.set_updated_at()'), '{}'::text[],
  'set_updated_at, a trigger function, is executable by no runtime role');

-- slugify fixtures.
select is(util.slugify('Côte d''Or'), 'cote-d-or', 'slugify(''Côte d''''Or'') = cote-d-or');
select is(util.slugify('  Groceries & Household  '), 'groceries-household', 'runs of other characters become one hyphen, trimmed');
select is(util.slugify('Straße'), 'strasse', 'ß unaccents to ss');
select is(util.slugify('Ærø Ørsted'), 'aero-orsted', 'Æ and Ø unaccent');
select is(util.slugify('Council Tax 2026/27'), 'council-tax-2026-27', 'digits are kept');
select is(util.slugify('already-a-slug'), 'already-a-slug', 'a slug is a fixed point');
select is(util.slugify('£€¥'), null, 'nothing left after unaccent gives null, never an empty string');
select is(util.slugify(null), null, 'null in, null out');

-- immutable_unaccent.
select is(util.immutable_unaccent('Crème Brûlée à Zürich'), 'Creme Brulee a Zurich', 'immutable_unaccent strips accents');
select lives_ok(
  $$ create temporary table slug_probe (
       name text,
       slug text generated always as (util.slugify(name)) stored,
       search tsvector generated always as (util.generate_inbox_fts(name, null)) stored
     ) $$,
  'slugify and generate_inbox_fts may back generated columns'
);
select lives_ok(
  $$ create index on slug_probe (util.immutable_unaccent(name)) $$,
  'immutable_unaccent may back an index expression'
);

-- generate_inbox: 10,000 draws.
create temporary table draws on commit drop as
  select util.generate_inbox() as slug from generate_series(1, 10000);
select is((select count(*)::int from draws), 10000, '10,000 slugs drawn');
select is_empty(
  $$ select slug from draws where slug !~ '^[0-9a-hjkmnp-tv-z]{10}$' $$,
  'every slug is 10 characters of lower-case Crockford base32'
);
select is((select count(distinct slug)::int from draws), 10000, 'all 10,000 slugs are distinct');
select is(
  (select string_agg(c, '' order by c) from (select distinct regexp_split_to_table(slug, '') as c from draws) d),
  '0123456789abcdefghjkmnpqrstvwxyz',
  'the draws use all 32 symbols and never i, l, o or u'
);
select ok(
  (select p.prosrc ~ 'extensions\.gen_random_bytes\(size\)' and p.prosrc !~* '\mrandom\s*\('
   from pg_proc p where p.oid = 'util.generate_inbox(integer)'::regprocedure),
  'generate_inbox draws its bytes from pgcrypto''s CSPRNG, never from random() (DS-78)'
);
select is(length(util.generate_inbox(16)), 16, 'generate_inbox(16) gives 16 characters');
select throws_ok('select util.generate_inbox(0)', '22023', null, 'a size below 1 is refused');
select throws_ok('select util.generate_inbox(65)', '22023', null, 'a size above 64 is refused');
select throws_ok('select util.generate_inbox(null)', '22023', null, 'a null size is refused');

-- generate_inbox_fts.
select is(
  util.generate_inbox_fts('Café Nero', 'Flat white')::text,
  $$'cafe':1A 'flat':3B 'nero':2A 'white':4B$$,
  'display name weighted A, product names weighted B, unaccented, no stemming'
);
select ok(
  util.generate_inbox_fts('Café Nero', 'Flat whites') @@ to_tsquery('simple', 'cafe & whites'),
  'an unaccented query matches across both fields'
);
select is(util.generate_inbox_fts(null, null), ''::tsvector, 'null fields give an empty vector');

-- set_updated_at: stamps updated_at whatever the caller sends, and fires for a role that holds no
-- EXECUTE on it.
insert into auth.users (id, email) values
  ('11111111-1111-4111-8111-111111111111', 'functions-owner@test.nech.localhost');
update public.users set updated_at = '2000-01-01' where id = '11111111-1111-4111-8111-111111111111';
select is(
  (select updated_at from public.users where id = '11111111-1111-4111-8111-111111111111'), now(),
  'set_updated_at overrides an updated_at the caller sends'
);
alter table public.users disable trigger users_set_updated_at;
update public.users set updated_at = '2000-01-01' where id = '11111111-1111-4111-8111-111111111111';
alter table public.users enable trigger users_set_updated_at;
select set_config('request.jwt.claims',
  '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);
set local role authenticated;
select lives_ok(
  $$ update public.users set full_name = 'Typed Name' $$,
  'authenticated updates its users row although it holds no EXECUTE on set_updated_at'
);
reset role;
select is(
  (select updated_at from public.users where id = '11111111-1111-4111-8111-111111111111'), now(),
  'and the trigger stamped updated_at'
);
set local role authenticated;
select lives_ok(
  $$ update public.spaces set name = 'Home' $$,
  'authenticated updates its Space'
);
reset role;
select is(
  (select updated_at from public.spaces where owner_id = '11111111-1111-4111-8111-111111111111'), now(),
  'spaces.updated_at is stamped too'
);

-- The callable helpers work for each role that holds them, and anon is refused.
set local role nech_jobs;
select is(util.slugify('Côte d''Or'), 'cote-d-or', 'nech_jobs may call slugify');
reset role;
set local role nech_service;
select matches(util.generate_inbox(), '^[0-9a-hjkmnp-tv-z]{10}$', 'nech_service may call generate_inbox');
reset role;
set local role anon;
select throws_ok($$ select util.slugify('x') $$, '42501', null, 'anon cannot call util functions');
reset role;

select * from finish();
rollback;
