-- Context: Ledger · Block: B11/S3 · Band: 18–19
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
grant sumdoor_service, sumdoor_jobs to postgres with set true, inherit false;
select plan(14);

select col_type_is('public', 'import_batches', 'started_at', 'timestamp with time zone', 'the start is an instant');
select col_is_null('public', 'import_batches', 'started_at', 'pending batches need no start');
select ok(has_column_privilege('sumdoor_jobs', 'public.import_batches', 'started_at', 'UPDATE'), 'the job can stamp its start');
select ok(has_column_privilege('authenticated', 'public.import_batches', 'started_at', 'SELECT'), 'the caller can read the start');
select ok(not has_column_privilege('anon', 'public.import_batches', 'started_at', 'SELECT'), 'anon cannot read the start');
select is(col_description('public.import_batches'::regclass, attnum),
  'when the job first took the batch, so a read can recognise a running import that outlived its task',
  'the timestamp has one purpose') from pg_attribute where attrelid = 'public.import_batches'::regclass and attname = 'started_at';

select ok(not has_column_privilege('authenticated', 'public.import_batches', 'started_at', 'UPDATE'), 'only the job and service can change the start');
select ok(not has_column_privilege('authenticated', 'public.import_batches', 'started_at', 'INSERT'), 'the caller cannot supply a start');

insert into auth.users (id, email) values ('71111111-1111-4111-8111-111111111119', 'start@test.sumdoor.localhost');
insert into public.accounts (id, space_id, name, kind, classification, currency)
select '7a111111-1111-4111-8111-111111111119', id, 'CSV start', 'checking', 'asset', 'EUR'
from public.spaces where owner_id = '71111111-1111-4111-8111-111111111119';

set local role sumdoor_service;
select lives_ok($$
  insert into public.import_batches (space_id, account_id, source, file_sha256, signage, status, started_at)
  values ((select space_id from public.accounts where id = '7a111111-1111-4111-8111-111111111119'),
    '7a111111-1111-4111-8111-111111111119', 'csv', repeat('a', 64), 'outflow_negative', 'running', now())
$$, 'the service can insert a start');
select lives_ok($$ update public.import_batches set started_at = now() where account_id = '7a111111-1111-4111-8111-111111111119' $$, 'the service can update a start');
reset role;
set local role sumdoor_jobs;
select lives_ok($$
  insert into public.import_batches (space_id, account_id, source, file_sha256, signage, status, started_at)
  values ((select space_id from public.accounts where id = '7a111111-1111-4111-8111-111111111119'),
    '7a111111-1111-4111-8111-111111111119', 'csv', repeat('a', 64), 'outflow_negative', 'running', now())
$$, 'a job can insert a start');
select lives_ok($$ update public.import_batches set started_at = now() where account_id = '7a111111-1111-4111-8111-111111111119' $$, 'a job can update a start');
reset role;

select set_config('request.jwt.claims', '{"sub":"71111111-1111-4111-8111-111111111119","role":"authenticated","aal":"aal1"}', true);
set local role authenticated;
select throws_ok($$ update public.import_batches set started_at = now() where account_id = '7a111111-1111-4111-8111-111111111119' $$,
  '42501', null, '[control:B11-STAMP] the caller cannot change the start of an owned batch');
select throws_ok($$
  insert into public.import_batches (space_id, account_id, source, file_sha256, signage, status, started_at)
  values ((select space_id from public.accounts where id = '7a111111-1111-4111-8111-111111111119'),
    '7a111111-1111-4111-8111-111111111119', 'csv', repeat('a', 64), 'outflow_negative', 'running', now())
$$, '42501', null, 'the caller cannot insert a stamped batch');
reset role;

select * from finish();
rollback;
