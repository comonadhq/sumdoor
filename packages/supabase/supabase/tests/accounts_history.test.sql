-- Context: Ledger · Block: B08/S2 · Band: 10–17
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
grant sumdoor_api, sumdoor_service, sumdoor_jobs to postgres with set true, inherit false;

select plan(20);

select is_empty(
  $$ select r from unnest(array['anon', 'authenticated', 'sumdoor_api', 'sumdoor_service', 'sumdoor_jobs']) r
     where has_function_privilege(r, 'private.accounts_history_earlier_only()', 'EXECUTE') $$,
  'accounts_history_earlier_only is executable by no runtime role'
);

insert into auth.users (id, email) values
  ('11111111-1111-4111-8111-111111111111', 'history-owner@test.sumdoor.localhost');
create temporary table history_actor on commit drop as
  select s.id as space_id, json_build_object('sub', s.owner_id, 'role', 'authenticated')::text as claims
  from public.spaces s where s.owner_id = '11111111-1111-4111-8111-111111111111';
grant select on history_actor to public;

insert into public.accounts (id, space_id, name, kind, classification, currency, manual, history_complete_from)
select ('aaaaaaaa-5000-4000-8000-00000000000' || n)::uuid, space_id, 'History ' || n, 'savings', 'asset', 'GBP', true, null
from history_actor, generate_series(1, 3) n;

select lives_ok(
  $$ insert into public.accounts (space_id, name, kind, classification, currency, history_complete_from)
     select space_id, 'Dated at insert', 'savings', 'asset', 'GBP', date '2026-01-01' from history_actor $$,
  'ALLOW · an INSERT states the date'
);

select set_config('request.jwt.claims', (select claims from history_actor), true);

set local role authenticated;
select lives_ok($$ update public.accounts set history_complete_from = date '2026-03-01'
  where id = 'aaaaaaaa-5000-4000-8000-000000000001' $$, 'ALLOW authenticated · a first value');
select lives_ok($$ update public.accounts set history_complete_from = date '2026-02-01'
  where id = 'aaaaaaaa-5000-4000-8000-000000000001' $$, 'ALLOW authenticated · a move earlier');
select throws_ok($$ update public.accounts set history_complete_from = date '2026-02-02'
  where id = 'aaaaaaaa-5000-4000-8000-000000000001' $$, '23514', null, 'DENY authenticated · a move later');
select throws_ok($$ update public.accounts set history_complete_from = null
  where id = 'aaaaaaaa-5000-4000-8000-000000000001' $$, '23514', null, 'DENY authenticated · a move to null');
select lives_ok($$ update public.accounts set history_complete_from = date '2026-02-01', name = 'Same date'
  where id = 'aaaaaaaa-5000-4000-8000-000000000001' $$, 'ALLOW authenticated · the stored date again');
select results_eq(
  $$ select history_complete_from from public.accounts where id = 'aaaaaaaa-5000-4000-8000-000000000001' $$,
  $$ values (date '2026-02-01') $$, 'authenticated · the earliest date is stored');
reset role;

set local role sumdoor_service;
select lives_ok($$ update public.accounts set history_complete_from = date '2026-03-01'
  where id = 'aaaaaaaa-5000-4000-8000-000000000002' $$, 'ALLOW sumdoor_service · a first value');
select lives_ok($$ update public.accounts set history_complete_from = date '2026-02-01'
  where id = 'aaaaaaaa-5000-4000-8000-000000000002' $$, 'ALLOW sumdoor_service · a move earlier');
select throws_ok($$ update public.accounts set history_complete_from = date '2026-02-02'
  where id = 'aaaaaaaa-5000-4000-8000-000000000002' $$, '23514', null, 'DENY sumdoor_service · a move later');
select throws_ok($$ update public.accounts set history_complete_from = null
  where id = 'aaaaaaaa-5000-4000-8000-000000000002' $$, '23514', null, 'DENY sumdoor_service · a move to null');
select results_eq(
  $$ select history_complete_from from public.accounts where id = 'aaaaaaaa-5000-4000-8000-000000000002' $$,
  $$ values (date '2026-02-01') $$, 'sumdoor_service · the earliest date is stored');
reset role;

set local role sumdoor_jobs;
select lives_ok($$ update public.accounts set history_complete_from = date '2026-03-01'
  where id = 'aaaaaaaa-5000-4000-8000-000000000003' $$, 'ALLOW sumdoor_jobs · a first value');
select lives_ok($$ update public.accounts set history_complete_from = date '2026-02-01'
  where id = 'aaaaaaaa-5000-4000-8000-000000000003' $$, 'ALLOW sumdoor_jobs · a move earlier');
select throws_ok($$ update public.accounts set history_complete_from = date '2026-02-02'
  where id = 'aaaaaaaa-5000-4000-8000-000000000003' $$, '23514', null, 'DENY sumdoor_jobs · a move later');
select throws_ok($$ update public.accounts set history_complete_from = null
  where id = 'aaaaaaaa-5000-4000-8000-000000000003' $$, '23514', null, 'DENY sumdoor_jobs · a move to null');
select results_eq(
  $$ select history_complete_from from public.accounts where id = 'aaaaaaaa-5000-4000-8000-000000000003' $$,
  $$ values (date '2026-02-01') $$, 'sumdoor_jobs · the earliest date is stored');
reset role;

select throws_ok($$ update public.accounts set history_complete_from = date '2026-02-02'
  where id = 'aaaaaaaa-5000-4000-8000-000000000001' $$, '23514', null, 'DENY the table owner · a move later');
select lives_ok($$ update public.accounts set current_minor = 5
  where id = 'aaaaaaaa-5000-4000-8000-000000000001' $$, 'ALLOW · a write of another column');

select * from finish();
rollback;
