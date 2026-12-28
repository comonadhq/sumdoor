-- Context: Ledger · Block: B07/S3 · Band: 18–19
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
grant usage on schema extensions to sumdoor_api;
grant sumdoor_api, sumdoor_service, sumdoor_jobs to postgres with set true, inherit false;

select plan(41);

select has_table('public', 'import_batches', 'public.import_batches exists');
select columns_are(
  'public', 'import_batches',
  array[
    'id', 'space_id', 'account_id', 'source', 'file_path', 'file_sha256', 'mapping', 'signage',
    'row_count', 'invalid_rows', 'status', 'undone_at', 'superseded_from_date', 'created_at', 'started_at'
  ],
  'import_batches has the exact 15 columns of its contract'
);
select col_is_pk('public', 'import_batches', array['id'], 'import_batches primary key is (id)');
select ok(
  (select relrowsecurity and relforcerowsecurity from pg_class where oid = 'public.import_batches'::regclass),
  'import_batches enables and forces row level security'
);

select results_eq(
  $$ select a.attname::text collate "default", col_description('public.import_batches'::regclass, a.attnum)
     from pg_attribute a
     where a.attrelid = 'public.import_batches'::regclass and a.attnum > 0 and not a.attisdropped
     order by a.attnum $$,
  $$ values
    ('id', 'the Import batch id that transactions.import_batch_id references'),
    ('space_id', 'the Space that owns the row; the RLS key'),
    ('account_id', 'the Account the load targets'),
    ('source', 'the kind of load: a CSV, OFX or QIF file, or a preset'),
    ('file_path', 'the Vault path of the uploaded file; nulled when the file is removed after 90 days'),
    ('file_sha256', 'the hash of the uploaded file; it recognises the same file once the file itself is gone, so a second load of it is refused'),
    ('mapping', 'the column mapping the load used'),
    ('signage', 'how the file signs its amounts, so the load stores an outflow as negative'),
    ('row_count', 'the number of rows the load brought in; the import notice and the list of Import batches show it'),
    ('invalid_rows', 'the rows of the file that failed validation and were not inserted, each as its line number and a reason code; never the content of a row'),
    ('status', 'the state of the load, written by the job that runs it and shown while it runs'),
    ('undone_at', 'when the load was undone (I19)'),
    ('superseded_from_date', 'the cut from which the first sync of a Connection supersedes the rows of the load (I18)'),
    ('created_at', 'when the load was made; the 90 days before the file is removed run from it'),
    ('started_at', 'when the job first took the batch, so a read can recognise a running import that outlived its task')
  $$,
  'import_batches: every column comment matches its contract purpose word for word'
);

select is(
  substring(obj_description('public.import_batches'::regclass, 'pg_class') from 'retention: (\{.*\})\s*$')::jsonb,
  '{"rules":[{"keep":"P90D","from":"created_at","action":{"null":["file_path"]},"objects":"file_path"},{"keep":"space_life","action":"delete"}],"export":true}'::jsonb,
  'import_batches carries the P90D file_path-null plus space_life retention clause'
);

create function pg_temp.index_leads_with(tbl regclass, expected text[]) returns boolean language sql as $$
  select exists (
    select 1
    from pg_index i
    where i.indrelid = tbl
      and i.indisvalid
      and i.indpred is null
      and (
        select array_agg(a.attname::text order by k.ord)
        from unnest(i.indkey::int2[]) with ordinality as k (attnum, ord)
        join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.attnum
        where k.ord <= cardinality(expected)
      ) = expected
  )
$$;

select ok(pg_temp.index_leads_with('public.import_batches', array['space_id', 'account_id']),
  'import_batches has a non-partial index led by (space_id, account_id)');
select ok(pg_temp.index_leads_with('public.import_batches', array['space_id', 'file_sha256']),
  'import_batches has a non-partial index led by (space_id, file_sha256)');
select is(
  (select pg_get_indexdef(indexrelid) from pg_index
   where indexrelid = to_regclass('public.transactions_space_import_batch_idx') and indisvalid),
  'CREATE INDEX transactions_space_import_batch_idx ON public.transactions USING btree (space_id, import_batch_id) WHERE (import_batch_id IS NOT NULL)',
  'transactions indexes only rows with an Import batch by (space_id, import_batch_id)'
);

create function pg_temp.holdings(tbl regclass) returns text[] language sql as $$
  select coalesce(array_agg(r || ':' || p order by r, p), '{}')
  from unnest(array['anon','authenticated','sumdoor_api','sumdoor_service','sumdoor_jobs']) r,
       unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p
  where case when p in ('SELECT', 'INSERT', 'UPDATE', 'REFERENCES')
             then has_any_column_privilege(r, tbl, p)
             else has_table_privilege(r, tbl, p) end
$$;

select is(
  pg_temp.holdings('public.import_batches'),
  array[
    'authenticated:INSERT', 'authenticated:SELECT', 'authenticated:UPDATE',
    'sumdoor_jobs:INSERT', 'sumdoor_jobs:SELECT', 'sumdoor_jobs:UPDATE',
    'sumdoor_service:INSERT', 'sumdoor_service:SELECT', 'sumdoor_service:UPDATE'
  ],
  '[control:B07-S3-IMPORT-BATCHES] import_batches grants SELECT, INSERT and UPDATE to authenticated, sumdoor_service and sumdoor_jobs, and DELETE to no runtime role'
);

insert into auth.users (id, email) values
  ('71111111-1111-4111-8111-111111111111', 'imports-a@test.sumdoor.localhost'),
  ('72222222-2222-4222-8222-222222222222', 'imports-b@test.sumdoor.localhost');

create temporary table p on commit drop as
  select case s.owner_id when '71111111-1111-4111-8111-111111111111' then 'a' else 'b' end as who,
         s.owner_id as user_id, s.id as space_id, 'space:' || s.id::text as topic,
         json_build_object('sub', s.owner_id, 'role', 'authenticated', 'aal', 'aal1')::text as claims
  from public.spaces s
  where s.owner_id in ('71111111-1111-4111-8111-111111111111', '72222222-2222-4222-8222-222222222222');
grant select on p to public;

insert into public.accounts (id, space_id, name, kind, classification, currency)
select '7a111111-1111-4111-8111-111111111111', space_id, 'A GBP', 'checking', 'asset', 'GBP' from p where who = 'a';
insert into public.accounts (id, space_id, name, kind, classification, currency)
select '7a222222-2222-4222-8222-222222222222', space_id, 'A EUR', 'checking', 'asset', 'EUR' from p where who = 'a';
insert into public.accounts (id, space_id, name, kind, classification, currency)
select '7b111111-1111-4111-8111-111111111111', space_id, 'B GBP', 'checking', 'asset', 'GBP' from p where who = 'b';

select lives_ok(
  $$ insert into public.import_batches (id, space_id, account_id, source, file_path, file_sha256, signage, status)
     select '73000000-0000-4000-8000-000000000001', space_id, '7a111111-1111-4111-8111-111111111111',
            'csv', space_id::text || '/uploads/monzo.csv', repeat('a', 64), 'outflow_negative', 'pending'
     from p where who = 'a' $$,
  'a valid Import batch lands in Space A'
);
select is(
  (select invalid_rows from public.import_batches where id = '73000000-0000-4000-8000-000000000001'),
  '[]'::jsonb,
  'import_batches.invalid_rows defaults to an empty JSON list'
);
select lives_ok(
  $$ insert into public.import_batches (id, space_id, account_id, source, file_path, file_sha256, signage, status)
     select '73000000-0000-4000-8000-000000000002', space_id, '7a222222-2222-4222-8222-222222222222',
            'csv', null, repeat('a', 64), 'outflow_positive', 'completed'
     from p where who = 'a' $$,
  'two batches in one Space with the same file_sha256 both land (multi-Account file) and file_path may be null'
);
select lives_ok(
  $$ insert into public.import_batches (id, space_id, account_id, source, file_path, file_sha256, signage, status)
     select '74000000-0000-4000-8000-000000000001', space_id, '7b111111-1111-4111-8111-111111111111',
            'preset', space_id::text || '/uploads/b.csv', repeat('b', 64), 'outflow_negative', 'running'
     from p where who = 'b' $$,
  'a valid Import batch lands in Space B'
);

select throws_ok(
  $$ insert into public.import_batches (space_id, account_id, source, file_sha256, signage, status)
     select space_id, null, 'csv', repeat('c', 64), 'outflow_negative', 'pending' from p where who = 'a' $$,
  '23502', null,
  'import_batches refuses null account_id (23502)'
);
select throws_ok(
  $$ insert into public.import_batches (space_id, account_id, source, file_sha256, signage, status)
     select space_id, '7b111111-1111-4111-8111-111111111111', 'csv', repeat('c', 64), 'outflow_negative', 'pending' from p where who = 'a' $$,
  '23503', null,
  'import_batches refuses another Space Account (23503)'
);
select throws_ok(
  $$ insert into public.import_batches (space_id, account_id, source, file_sha256, signage, status)
     select space_id, '7a111111-1111-4111-8111-111111111111', 'xlsx', repeat('c', 64), 'outflow_negative', 'pending' from p where who = 'a' $$,
  '23514', null,
  'import_batches refuses source outside csv|ofx|qif|preset (23514)'
);
select throws_ok(
  $$ insert into public.import_batches (space_id, account_id, source, file_sha256, signage, status)
     select space_id, '7a111111-1111-4111-8111-111111111111', 'csv', repeat('c', 64), 'inverted', 'pending' from p where who = 'a' $$,
  '23514', null,
  'import_batches refuses signage outside outflow_negative|outflow_positive (23514)'
);
select throws_ok(
  $$ insert into public.import_batches (space_id, account_id, source, file_sha256, signage, status)
     select space_id, '7a111111-1111-4111-8111-111111111111', 'csv', repeat('c', 64), 'outflow_negative', 'cancelled' from p where who = 'a' $$,
  '23514', null,
  'import_batches refuses status outside pending|running|completed|failed (23514)'
);
select throws_ok(
  $$ insert into public.import_batches (space_id, account_id, source, file_sha256, signage, status)
     select space_id, '7a111111-1111-4111-8111-111111111111', 'csv', 'not-a-sha256', 'outflow_negative', 'pending' from p where who = 'a' $$,
  '23514', null,
  'import_batches refuses malformed file_sha256 (23514)'
);
select throws_ok(
  $$ insert into public.import_batches (space_id, account_id, source, file_path, file_sha256, signage, status)
     select space_id, '7a111111-1111-4111-8111-111111111111', 'csv', '   ', repeat('c', 64), 'outflow_negative', 'pending' from p where who = 'a' $$,
  '23514', null,
  'import_batches refuses blank file_path (23514)'
);
select throws_ok(
  $$ insert into public.import_batches (space_id, account_id, source, file_sha256, signage, row_count, status)
     select space_id, '7a111111-1111-4111-8111-111111111111', 'csv', repeat('c', 64), 'outflow_negative', -1, 'pending' from p where who = 'a' $$,
  '23514', null,
  'import_batches refuses negative row_count (23514)'
);

select throws_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, status, import_batch_id)
     select space_id, '7a111111-1111-4111-8111-111111111111', '2026-10-01', -100, 'GBP', 'posted', '79999999-9999-4999-8999-999999999999' from p where who = 'a' $$,
  '23503', null,
  'transactions.import_batch_id refuses a batch that does not exist (23503)'
);
select throws_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, status, import_batch_id)
     select space_id, '7a111111-1111-4111-8111-111111111111', '2026-10-01', -100, 'GBP', 'posted', '74000000-0000-4000-8000-000000000001' from p where who = 'a' $$,
  '23503', null,
  'transactions.import_batch_id refuses another Space batch (23503)'
);
select lives_ok(
  $$ insert into public.transactions (id, space_id, account_id, booked_date, amount_minor, currency, status, import_batch_id)
     select '71000000-0000-4000-8000-000000000001', space_id, '7a111111-1111-4111-8111-111111111111', '2026-10-01', -100, 'GBP', 'posted', '73000000-0000-4000-8000-000000000001' from p where who = 'a' $$,
  'transactions.import_batch_id accepts a same-Space batch (positive control)'
);

select set_config('request.jwt.claims', (select claims from p where who = 'a'), true);
set local role authenticated;
select throws_ok(
  $$ delete from public.import_batches where id = '73000000-0000-4000-8000-000000000001' $$,
  '42501', null,
  'authenticated holds no DELETE on import_batches (42501)'
);
select is(
  (select count(*)::int from public.import_batches where id in ('73000000-0000-4000-8000-000000000001', '73000000-0000-4000-8000-000000000002')),
  2,
  'space_isolation_import_batches: owner reads own batches (positive control)'
);
select is(
  (select count(*)::int from public.import_batches where id = '74000000-0000-4000-8000-000000000001'),
  0,
  'space_isolation_import_batches: owner reads 0 of other Space batches'
);
reset role;

set local role sumdoor_service;
select throws_ok(
  $$ delete from public.import_batches where id = '73000000-0000-4000-8000-000000000001' $$,
  '42501', null,
  'sumdoor_service holds no DELETE on import_batches (42501)'
);
reset role;

set local role sumdoor_jobs;
select throws_ok(
  $$ delete from public.import_batches where id = '73000000-0000-4000-8000-000000000001' $$,
  '42501', null,
  'sumdoor_jobs holds no DELETE on import_batches (42501)'
);
reset role;

select set_config('request.jwt.claims', (select claims from p where who = 'b'), true);
set local role authenticated;
select is(
  (select count(*)::int from public.import_batches where id = '73000000-0000-4000-8000-000000000001'),
  0,
  'space_isolation_import_batches: other User reads 0 of owner batches'
);
select is(
  (select count(*)::int from public.import_batches where id = '74000000-0000-4000-8000-000000000001'),
  1,
  'space_isolation_import_batches: other User reads own batch (positive control)'
);
select throws_ok(
  $$ insert into public.import_batches (space_id, account_id, source, file_sha256, signage, status)
     select space_id, '7a111111-1111-4111-8111-111111111111', 'csv', repeat('d', 64), 'outflow_negative', 'pending' from p where who = 'a' $$,
  '42501', null,
  'space_isolation_import_batches: other User cannot insert into owner Space'
);
update public.import_batches set status = 'failed' where id = '73000000-0000-4000-8000-000000000001';
reset role;

select is(
  (select status from public.import_batches where id = '73000000-0000-4000-8000-000000000001'),
  'pending',
  'space_isolation_import_batches: other User update left owner batch unchanged'
);

set local role anon;
select throws_ok('select count(*) from public.import_batches', '42501', null,
  'space_isolation_import_batches: anon cannot read import_batches');
reset role;

select set_config('request.jwt.claims', (select claims from p where who = 'a'), true);
set local role authenticated;
select ok(
  exists (
    select 1 from realtime.messages m
    where m.topic = (select topic from p where who = 'a')
      and m.payload ->> 'table' = 'import_batches'
      and m.payload ->> 'operation' = 'INSERT'
      and (m.payload -> 'record' ->> 'id') = '73000000-0000-4000-8000-000000000001'
  ),
  'import_batches broadcast reaches owner topic with table, operation and key'
);
select is(
  (select count(*)::int from realtime.messages m
   where m.topic = (select topic from p where who = 'b')
     and m.payload ->> 'table' = 'import_batches'),
  0,
  'import_batches broadcast for Space B is invisible to Space A'
);
reset role;

select set_config('request.jwt.claims', (select claims from p where who = 'b'), true);
set local role authenticated;
select ok(
  exists (
    select 1 from realtime.messages m
    where m.topic = (select topic from p where who = 'b')
      and m.payload ->> 'table' = 'import_batches'
      and m.payload ->> 'operation' = 'INSERT'
      and (m.payload -> 'record' ->> 'id') = '74000000-0000-4000-8000-000000000001'
  ),
  'import_batches broadcast reaches Space B owner topic (positive control)'
);
select is(
  (select count(*)::int from realtime.messages m
   where m.topic = (select topic from p where who = 'a')
     and m.payload ->> 'table' = 'import_batches'),
  0,
  'import_batches broadcast for Space A is invisible to Space B'
);
reset role;

delete from auth.users where id = '71111111-1111-4111-8111-111111111111';
select is(
  (select count(*)::int from public.import_batches where id in ('73000000-0000-4000-8000-000000000001', '73000000-0000-4000-8000-000000000002')),
  0,
  'Space cascade removes import_batches for Space A (even with Transactions referencing them)'
);
select is(
  (select count(*)::int from public.import_batches where id = '74000000-0000-4000-8000-000000000001'),
  1,
  'Space cascade leaves Space B import_batches intact (positive control)'
);

select * from finish();
rollback;
