-- Context: Ledger · Block: B09 · Band: 90–99 (spine)
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
grant usage on schema extensions to sumdoor_api;
grant sumdoor_api, sumdoor_service, sumdoor_jobs to postgres with set true, inherit false;

select plan(39);

select ok(
  (select prosecdef and provolatile = 's' and proowner = 'postgres'::regrole
   from pg_proc where oid = 'private.search_transaction_ids(uuid,text,text)'::regprocedure),
  'search_transaction_ids is SECURITY DEFINER and STABLE, and its owner is postgres'
);
select set_eq(
  $$ select unnest(proconfig) from pg_proc
     where oid = 'private.search_transaction_ids(uuid,text,text)'::regprocedure $$,
  array[
    'search_path=""', 'plan_cache_mode=force_custom_plan', 'enable_seqscan=off', 'jit=off'
  ],
  'search_transaction_ids pins an empty search_path and its planner settings'
);
select is(
  (select coalesce(array_agg(r order by r), '{}')
   from unnest(array['anon','authenticated','sumdoor_api','sumdoor_service','sumdoor_jobs','service_role']) r
   where has_function_privilege(r, 'private.search_transaction_ids(uuid,text,text)', 'EXECUTE')),
  array['authenticated', 'sumdoor_service'],
  'search_transaction_ids: EXECUTE to authenticated and sumdoor_service only'
);
select ok(
  (select relrowsecurity and relforcerowsecurity from pg_class where oid = 'public.transactions'::regclass),
  'public.transactions still enables and forces row level security'
);
select is(
  (select procost from pg_proc where oid = 'util.generate_transactions_fts(text,text,text)'::regprocedure),
  10000::real,
  'util.generate_transactions_fts carries its measured cost'
);

insert into auth.users (id, email) values
  ('11111111-1111-4111-8111-111111111111', 'search-owner@test.sumdoor.localhost'),
  ('22222222-2222-4222-8222-222222222222', 'search-other@test.sumdoor.localhost');
create temporary table search_actor on commit drop as
  select case s.owner_id when '11111111-1111-4111-8111-111111111111' then 'owner' else 'other' end as who,
         s.id as space_id,
         json_build_object('sub', s.owner_id, 'role', 'authenticated')::text as claims
  from public.spaces s
  where s.owner_id in ('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222');
grant select on search_actor to public;

insert into public.accounts (id, space_id, name, kind, classification, currency) values
  ('aaaaaaaa-9200-4000-8000-000000000001', (select space_id from search_actor where who = 'owner'), 'Search owner', 'checking', 'asset', 'GBP'),
  ('bbbbbbbb-9200-4000-8000-000000000001', (select space_id from search_actor where who = 'other'), 'Search other', 'checking', 'asset', 'GBP');
insert into public.transactions (id, space_id, account_id, booked_date, amount_minor, currency, status, raw_description) values
  ('aaaaaaaa-9200-4000-8000-0000000000f1', (select space_id from search_actor where who = 'owner'),
   'aaaaaaaa-9200-4000-8000-000000000001', '2026-06-01', -100, 'GBP', 'posted', 'QUILLFEATHER SUPERMARKET'),
  ('bbbbbbbb-9200-4000-8000-0000000000f1', (select space_id from search_actor where who = 'other'),
   'bbbbbbbb-9200-4000-8000-000000000001', '2026-06-01', -100, 'GBP', 'posted', 'QUILLFEATHER SUPERMARKET');

create function pg_temp.as_search_actor(who text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims',
    coalesce((select claims from search_actor a where a.who = as_search_actor.who), ''), true);
end;
$$;
grant execute on function pg_temp.as_search_actor(text) to public;
create function pg_temp.found_in(who text, match_mode text, query text) returns uuid[] language sql as $$
  select coalesce(array_agg(m.id order by m.id), '{}')
  from private.search_transaction_ids(
    (select a.space_id from search_actor a where a.who = found_in.who), match_mode, query) as m(id)
$$;
grant execute on function pg_temp.found_in(text, text, text) to public;

create domain pg_temp.name as pg_catalog.name check (value <> 'sumdoor_service');
create domain pg_temp.text as pg_catalog.text check (value <> '0.6');
set local role sumdoor_service;
select lives_ok($$ select pg_temp.found_in('owner', 'fts', 'quillfeather') $$,
  'fts declares no variable with a pg_temp type that shadows name or text');
select lives_ok($$ select pg_temp.found_in('owner', 'trgm', 'quillfether') $$,
  'trgm declares no variable with a pg_temp type that shadows name or text');
reset role;
drop domain pg_temp.name, pg_temp.text;

select pg_temp.as_search_actor('owner');
set local role authenticated;
select is(pg_temp.found_in('owner', 'fts', 'quillfeather'), array['aaaaaaaa-9200-4000-8000-0000000000f1']::uuid[],
  'ALLOW owner · fts gives the row of their own Space (positive control)');
select is(pg_temp.found_in('owner', 'trgm', 'quillfether'), array['aaaaaaaa-9200-4000-8000-0000000000f1']::uuid[],
  'ALLOW owner · trgm gives the row of their own Space (positive control)');
select is(pg_temp.found_in('other', 'fts', 'quillfeather'), '{}'::uuid[],
  'DENY owner · fts gives no id of the other User''s Space');
select is(pg_temp.found_in('other', 'trgm', 'quillfether'), '{}'::uuid[],
  'DENY owner · trgm gives no id of the other User''s Space');
select is(
  (select count(*)::int from private.search_transaction_ids('00000000-0000-4000-8000-0000000000ff', 'fts', 'quillfeather')),
  0, 'DENY owner · fts on an unknown Space answers as another User''s Space does');
select is(
  (select count(*)::int from private.search_transaction_ids('00000000-0000-4000-8000-0000000000ff', 'trgm', 'quillfether')),
  0, 'DENY owner · trgm on an unknown Space answers as another User''s Space does');
select is(
  (select count(*)::int from private.search_transaction_ids(null, 'fts', 'quillfeather')),
  0, 'DENY owner · a null Space gives no id');
select is(pg_temp.found_in('owner', 'fts', null), '{}'::uuid[], 'fts: a null query gives no id');
select is(pg_temp.found_in('owner', 'trgm', null), '{}'::uuid[], 'trgm: a null query gives no id');
select throws_ok($$ select pg_temp.found_in('owner', 'regex', 'quillfeather') $$, '22023',
  'unknown transaction search mode: regex', 'an unknown mode is refused on the caller''s own Space');
select throws_ok($$ select pg_temp.found_in('other', 'regex', 'quillfeather') $$, '22023',
  'unknown transaction search mode: regex', 'an unknown mode is refused with the same message on the other User''s Space');
select throws_ok($$ select pg_temp.found_in('owner', null, 'quillfeather') $$, '22023',
  'unknown transaction search mode: null', 'a null mode is refused');
select is(
  (select count(*)::int from public.transactions t
   where t.id = any (array(select m.id from private.search_transaction_ids(t.space_id, 'fts', 'quillfeather') as m(id)))),
  1, 'joined to public.transactions under RLS, the search shows the owner one row');
reset role;

select pg_temp.as_search_actor('other');
set local role authenticated;
select is(pg_temp.found_in('other', 'fts', 'quillfeather'), array['bbbbbbbb-9200-4000-8000-0000000000f1']::uuid[],
  'ALLOW other User · fts gives the row of their own Space (positive control)');
select is(pg_temp.found_in('other', 'trgm', 'quillfether'), array['bbbbbbbb-9200-4000-8000-0000000000f1']::uuid[],
  'ALLOW other User · trgm gives the row of their own Space (positive control)');
select is(pg_temp.found_in('owner', 'fts', 'quillfeather'), '{}'::uuid[],
  'DENY other User · fts gives no id of the owner''s Space');
select is(pg_temp.found_in('owner', 'trgm', 'quillfether'), '{}'::uuid[],
  'DENY other User · trgm gives no id of the owner''s Space');
reset role;

select set_config('request.jwt.claims', '', true);
set local role authenticated;
select is(pg_temp.found_in('owner', 'fts', 'quillfeather'), '{}'::uuid[], 'DENY no claims · fts gives no id');
select is(pg_temp.found_in('owner', 'trgm', 'quillfether'), '{}'::uuid[], 'DENY no claims · trgm gives no id');
reset role;
select set_config('request.jwt.claims',
  '{"sub":"22222222-2222-4222-8222-222222222222","role":"sumdoor_service"}', true);
set local role authenticated;
select is(pg_temp.found_in('owner', 'fts', 'quillfeather'), '{}'::uuid[],
  'DENY other User · a role claim of sumdoor_service in the JWT opens no other Space');
reset role;

select set_config('request.jwt.claims', '', true);
set local role sumdoor_service;
select is(pg_temp.found_in('owner', 'fts', 'quillfeather'), array['aaaaaaaa-9200-4000-8000-0000000000f1']::uuid[],
  'sumdoor_service · fts on the owner''s Space gives that Space''s row only');
select is(pg_temp.found_in('owner', 'trgm', 'quillfether'), array['aaaaaaaa-9200-4000-8000-0000000000f1']::uuid[],
  'sumdoor_service · trgm on the owner''s Space gives that Space''s row only');
select is(pg_temp.found_in('other', 'fts', 'quillfeather'), array['bbbbbbbb-9200-4000-8000-0000000000f1']::uuid[],
  'sumdoor_service · fts on the other User''s Space gives that Space''s row only');
select is(pg_temp.found_in('other', 'trgm', 'quillfether'), array['bbbbbbbb-9200-4000-8000-0000000000f1']::uuid[],
  'sumdoor_service · trgm on the other User''s Space gives that Space''s row only');
select is(
  (select count(*)::int from private.search_transaction_ids(null, 'fts', 'quillfeather')),
  0, 'sumdoor_service · a null Space gives no id');
reset role;

select pg_temp.as_search_actor('owner');
set local role authenticated;
select set_config('pg_trgm.word_similarity_threshold', '0.1', true);
select is(pg_temp.found_in('owner', 'trgm', 'quillbrush'), '{}'::uuid[],
  'a lower session threshold does not widen the trigram match');
select set_config('pg_trgm.word_similarity_threshold', '0.99', true);
select is(pg_temp.found_in('owner', 'trgm', 'quillfether'), array['aaaaaaaa-9200-4000-8000-0000000000f1']::uuid[],
  'a higher session threshold does not narrow the trigram match');
select is(current_setting('pg_trgm.word_similarity_threshold'), '0.99', 'the session keeps its own threshold');
select is(current_setting('enable_seqscan'), 'on', 'the session keeps its own planner settings');
reset role;

set local role anon;
select throws_ok($$ select private.search_transaction_ids(null, 'fts', 'quillfeather') $$, '42501', null,
  'DENY anon · search_transaction_ids');
reset role;
set local role sumdoor_api;
select throws_ok($$ select private.search_transaction_ids(null, 'fts', 'quillfeather') $$, '42501', null,
  'DENY sumdoor_api without its role switch · search_transaction_ids');
reset role;
set local role sumdoor_jobs;
select throws_ok($$ select private.search_transaction_ids(null, 'fts', 'quillfeather') $$, '42501',
  'permission denied for function search_transaction_ids', 'DENY sumdoor_jobs · search_transaction_ids');
reset role;

select * from finish();
rollback;
