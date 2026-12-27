-- Context: Ledger · Block: B12/S3 · Band: 25–29
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
grant usage on schema extensions to sumdoor_api;
grant sumdoor_api, sumdoor_service, sumdoor_jobs to postgres with set true, inherit false;

select plan(46);

select columns_are(
  'public', 'base_currency_runs',
  array[
    'id', 'space_id', 'from_currency', 'to_currency', 'status', 'rows_total', 'rows_recomputed',
    'started_at', 'finished_at', 'progressed_at'
  ],
  'base_currency_runs has the nine columns of its contract and the progress time'
);
select col_is_pk('public', 'base_currency_runs', array['id'], 'base_currency_runs primary key is (id)');
select col_is_unique('public', 'base_currency_runs', array['space_id', 'id'],
  'base_currency_runs is unique on (space_id, id)');
select ok(
  (select relrowsecurity and relforcerowsecurity from pg_class where oid = 'public.base_currency_runs'::regclass),
  'base_currency_runs enables and forces row level security'
);
select policies_are('public', 'base_currency_runs', array['base_currency_runs_select_own'],
  'base_currency_runs has one policy, the SELECT of the owner');
select results_eq(
  $$ select indexdef from pg_indexes where schemaname = 'public' and tablename = 'base_currency_runs'
     and indexname in ('base_currency_runs_one_running_per_space_key', 'base_currency_runs_space_started_at_idx')
     order by indexname $$,
  $$ values
    ('CREATE UNIQUE INDEX base_currency_runs_one_running_per_space_key ON public.base_currency_runs USING btree (space_id) WHERE (status = ''running''::text)'),
    ('CREATE INDEX base_currency_runs_space_started_at_idx ON public.base_currency_runs USING btree (space_id, started_at)') $$,
  'one unique index holds the open run of a Space, and one index leads with (space_id, started_at)'
);

select results_eq(
  $$ select a.attname::text collate "default", col_description('public.base_currency_runs'::regclass, a.attnum)
     from pg_attribute a
     where a.attrelid = 'public.base_currency_runs'::regclass and a.attnum > 0 and not a.attisdropped
     order by a.attnum $$,
  $$ values
    ('id', 'the run''s id, minted by the Door that starts the run: the key a broadcast carries and a reader names the run by'),
    ('space_id', 'the Space whose Transactions the run re-snapshots'),
    ('from_currency', 'the Base currency the Space reported in when the run started; reports stay in it until the run ends (ADR 0012 D2)'),
    ('to_currency', 'the Base currency the run converts the Space''s Transactions into'),
    ('status', 'where the run stands, written at its start, on progress and at its end, so that a failed run stays visible and a reader knows a recompute is open'),
    ('rows_total', 'how many Transactions of the Space the run takes the snapshot of again, counted when it starts; with rows_recomputed it says how far the run has come'),
    ('rows_recomputed', 'how far the run has come: the Transactions it has re-snapshotted so far, written on progress; at its end the count base_currency.recomputed carries'),
    ('started_at', 'when the run started; with the Space and the new Base currency it tells one run from the next'),
    ('finished_at', 'when the run finished or failed'),
    ('progressed_at', 'when the run last wrote progress; a running row whose progress is too old is read as failed, because a run that is cancelled, crashes or is stopped writes no end')
  $$,
  'base_currency_runs: every column comment matches its contract purpose word for word'
);
select is(
  substring(obj_description('public.base_currency_runs'::regclass, 'pg_class') from 'retention: (\{.*\})\s*$')::jsonb,
  '{"rules":[{"keep":"P90D","from":"finished_at","where":{"finished_at":"not_null"},"keep_latest_per":"space_id","action":"delete"}],"export":true}'::jsonb,
  'base_currency_runs keeps an ended run 90 days and the latest run of each Space'
);

create function pg_temp.holdings(r text) returns text[] language sql as $$
  select coalesce(array_agg(p order by p), '{}')
  from unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p
  where case when p in ('SELECT', 'INSERT', 'UPDATE', 'REFERENCES')
             then has_any_column_privilege(r, 'public.base_currency_runs', p)
             else has_table_privilege(r, 'public.base_currency_runs', p) end
$$;
select is(pg_temp.holdings('sumdoor_jobs'), array['INSERT', 'SELECT', 'UPDATE'],
  '[control:B12-S3-RUN-TABLE] sumdoor_jobs holds SELECT, INSERT and UPDATE, and no DELETE');
select ok(pg_temp.holdings('sumdoor_service') @> pg_temp.holdings('sumdoor_jobs'),
  'sumdoor_service holds each privilege that sumdoor_jobs holds');
select is(pg_temp.holdings('sumdoor_service'), array['INSERT', 'SELECT', 'UPDATE'],
  'sumdoor_service holds no DELETE');
select is(pg_temp.holdings('authenticated'), array['SELECT'], 'authenticated holds SELECT only');
select ok(has_table_privilege('authenticated', 'public.base_currency_runs', 'SELECT'),
  'the SELECT of authenticated is on the table, not on columns');
select is(pg_temp.holdings('sumdoor_api'), '{}'::text[], 'sumdoor_api holds nothing');
select is(pg_temp.holdings('anon'), '{}'::text[], 'anon holds nothing');

insert into auth.users (id, email) values
  ('b1231111-1111-4111-8111-111111111111', 'recompute-a@test.sumdoor.localhost'),
  ('b1232222-2222-4222-8222-222222222222', 'recompute-b@test.sumdoor.localhost');
create temporary table p on commit drop as
  select case s.owner_id when 'b1231111-1111-4111-8111-111111111111' then 'a' else 'b' end as who,
         s.id as space_id, 'space:' || s.id::text as topic,
         json_build_object('sub', s.owner_id, 'role', 'authenticated', 'aal', 'aal1')::text as claims
  from public.spaces s
  where s.owner_id in ('b1231111-1111-4111-8111-111111111111', 'b1232222-2222-4222-8222-222222222222');
grant select on p to public;

create function pg_temp.add_run(run_id uuid, who_owns text, columns jsonb default '{}') returns void
language sql as $$
  insert into public.base_currency_runs
    (id, space_id, from_currency, to_currency, status, rows_total, rows_recomputed, started_at, finished_at, progressed_at)
  select run_id, space_id,
    coalesce(columns ->> 'from_currency', 'GBP'), coalesce(columns ->> 'to_currency', 'EUR'),
    coalesce(columns ->> 'status', 'completed'),
    coalesce((columns ->> 'rows_total')::int, 0), coalesce((columns ->> 'rows_recomputed')::int, 0),
    '2026-10-30 10:00Z',
    case when columns ? 'finished_at' then (columns ->> 'finished_at')::timestamptz else '2026-10-30 10:01Z' end,
    coalesce((columns ->> 'progressed_at')::timestamptz, '2026-10-30 10:00Z')
  from p where who = who_owns
$$;

select lives_ok($$ select pg_temp.add_run('b1230000-0000-4000-8000-000000000001', 'a') $$,
  'a completed run lands (positive control)');
select throws_ok($$ select pg_temp.add_run(gen_random_uuid(), 'a', '{"from_currency":"XXX"}') $$, '23514',
  'new row for relation "base_currency_runs" violates check constraint "base_currency_runs_from_currency_known_check"',
  'XXX is refused as the earlier Base currency');
select throws_ok($$ select pg_temp.add_run(gen_random_uuid(), 'a', '{"to_currency":"XXX"}') $$, '23514',
  'new row for relation "base_currency_runs" violates check constraint "base_currency_runs_to_currency_known_check"',
  'XXX is refused as the new Base currency');
select throws_ok($$ select pg_temp.add_run(gen_random_uuid(), 'a', '{"to_currency":"ZZZ"}') $$, '23503', null,
  'a code that currencies lacks is refused');
select throws_ok($$ select pg_temp.add_run(gen_random_uuid(), 'a', '{"status":"pending"}') $$, '23514', null,
  'a status outside running, completed and failed is refused');
select throws_ok($$ select pg_temp.add_run(gen_random_uuid(), 'a', '{"status":"running"}') $$, '23514',
  'new row for relation "base_currency_runs" violates check constraint "base_currency_runs_finished_when_ended_check"',
  'a running run with an end time is refused');
select throws_ok($$ select pg_temp.add_run(gen_random_uuid(), 'a', '{"status":"failed","finished_at":null}') $$, '23514',
  'new row for relation "base_currency_runs" violates check constraint "base_currency_runs_finished_when_ended_check"',
  'an ended run with no end time is refused');
select throws_ok($$ select pg_temp.add_run(gen_random_uuid(), 'a', '{"finished_at":"2026-10-30 09:59Z"}') $$, '23514',
  'new row for relation "base_currency_runs" violates check constraint "base_currency_runs_finished_after_started_check"',
  'an end before the start is refused');
select lives_ok($$ select pg_temp.add_run('b1230000-0000-4000-8000-000000000002', 'a', '{"status":"failed","finished_at":"2026-10-30 10:00Z"}') $$,
  'an end equal to the start is admitted, as a refused start writes it');
select throws_ok($$ select pg_temp.add_run(gen_random_uuid(), 'a', '{"rows_total":-1}') $$, '23514',
  'new row for relation "base_currency_runs" violates check constraint "base_currency_runs_rows_total_check"',
  'a negative total is refused');
select throws_ok($$ select pg_temp.add_run(gen_random_uuid(), 'a', '{"rows_recomputed":-1}') $$, '23514',
  'new row for relation "base_currency_runs" violates check constraint "base_currency_runs_rows_recomputed_check"',
  'a negative count of recomputed rows is refused');
select throws_ok($$ select pg_temp.add_run(gen_random_uuid(), 'a', '{"progressed_at":"2026-10-30 09:59Z"}') $$, '23514',
  'new row for relation "base_currency_runs" violates check constraint "base_currency_runs_progressed_after_started_check"',
  'progress before the start is refused');
select lives_ok($$ select pg_temp.add_run('b1230000-0000-4000-8000-000000000003', 'a',
    '{"from_currency":"EUR","rows_total":1,"rows_recomputed":2}') $$,
  'a repair run holds one code in both columns and can recompute more rows than it counted at its start');

select lives_ok($$ select pg_temp.add_run('b1230000-0000-4000-8000-00000000000a', 'a', '{"status":"running","finished_at":null}') $$,
  'a first running run lands in Space A');
select throws_ok($$ select pg_temp.add_run(gen_random_uuid(), 'a', '{"status":"running","finished_at":null}') $$, '23505',
  'duplicate key value violates unique constraint "base_currency_runs_one_running_per_space_key"',
  'a second running run in the same Space is refused');
select lives_ok($$ select pg_temp.add_run('b1230000-0000-4000-8000-00000000000b', 'b', '{"status":"running","finished_at":null}') $$,
  'a running run in Space B lands beside the one of Space A');

select set_config('request.jwt.claims', (select claims from p where who = 'a'), true);
set local role authenticated;
select is((select count(*)::int from public.base_currency_runs), 4,
  'space_isolation_base_currency_runs: the owner reads the four runs of their Space and no other');
select throws_ok(
  $$ insert into public.base_currency_runs (space_id, from_currency, to_currency)
     select space_id, 'GBP', 'EUR' from p where who = 'a' $$, '42501', null,
  'the owner cannot insert a run');
select throws_ok(
  $$ update public.base_currency_runs set status = 'failed', finished_at = now() $$, '42501', null,
  'the owner cannot end a run');
select throws_ok($$ delete from public.base_currency_runs $$, '42501', null, 'the owner cannot delete a run');
select results_eq(
  $$ select m.topic, m.payload ->> 'table', m.payload ->> 'operation', m.payload -> 'record' ->> 'id'
     from realtime.messages m
     where m.payload ->> 'table' = 'base_currency_runs'
       and m.payload -> 'record' ->> 'id' in
         ('b1230000-0000-4000-8000-00000000000a', 'b1230000-0000-4000-8000-00000000000b') $$,
  $$ select topic, 'base_currency_runs', 'INSERT', 'b1230000-0000-4000-8000-00000000000a' from p where who = 'a' $$,
  'the owner receives the broadcast of their run on their topic, and none of the other User');
reset role;

select set_config('request.jwt.claims', (select claims from p where who = 'b'), true);
set local role authenticated;
select results_eq($$ select id from public.base_currency_runs $$,
  $$ values ('b1230000-0000-4000-8000-00000000000b'::uuid) $$,
  'space_isolation_base_currency_runs: the other User reads only the run of their own Space');
select is(
  (select count(*)::int from realtime.messages where topic = (select topic from p where who = 'a')), 0,
  'the other User receives nothing on the topic of the owner');
select is(
  (select count(*)::int from realtime.messages m where m.payload ->> 'table' = 'base_currency_runs'), 1,
  'the other User receives the broadcast of their own run (positive control)');
reset role;

set local role anon;
select throws_ok($$ select count(*) from public.base_currency_runs $$, '42501', null, 'anon cannot read a run');
reset role;

set local role sumdoor_jobs;
select lives_ok(
  $$ update public.base_currency_runs set status = 'completed', finished_at = now(), progressed_at = now()
     where id = 'b1230000-0000-4000-8000-00000000000a' $$, 'sumdoor_jobs ends a run');
select throws_ok($$ delete from public.base_currency_runs $$, '42501', null, 'sumdoor_jobs cannot delete a run');
reset role;
set local role sumdoor_service;
select throws_ok($$ delete from public.base_currency_runs $$, '42501', null, 'sumdoor_service cannot delete a run');
reset role;
select is(
  (select count(*)::int from realtime.messages m
   where m.topic = (select topic from p where who = 'a') and m.payload ->> 'table' = 'base_currency_runs'
     and m.payload ->> 'operation' = 'UPDATE'
     and m.payload -> 'record' ->> 'id' = 'b1230000-0000-4000-8000-00000000000a'), 1,
  'the write that ends a run reaches the topic of its Space');

delete from auth.users where id = 'b1231111-1111-4111-8111-111111111111';
select results_eq($$ select id from public.base_currency_runs where id::text like 'b1230000-%' $$,
  $$ values ('b1230000-0000-4000-8000-00000000000b'::uuid) $$,
  'the runs of a Space leave with it, and the run of the other Space stays');
select is(
  (select count(*)::int from realtime.messages m
   where m.payload ->> 'table' = 'base_currency_runs' and m.payload ->> 'operation' = 'DELETE'), 0,
  'the erasure of a Space broadcasts none of its runs');

select * from finish();
rollback;
