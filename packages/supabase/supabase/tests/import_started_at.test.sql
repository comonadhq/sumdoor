-- Context: Ledger · Block: B11/S3 · Band: 18–19
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
select plan(6);

select col_type_is('public', 'import_batches', 'started_at', 'timestamp with time zone', 'the start is an instant');
select col_is_null('public', 'import_batches', 'started_at', 'pending batches need no start');
select ok(has_column_privilege('sumdoor_jobs', 'public.import_batches', 'started_at', 'UPDATE'), 'the job can stamp its start');
select ok(has_column_privilege('authenticated', 'public.import_batches', 'started_at', 'SELECT'), 'the caller can read the start');
select ok(not has_column_privilege('anon', 'public.import_batches', 'started_at', 'SELECT'), 'anon cannot read the start');
select is(col_description('public.import_batches'::regclass, attnum),
  'when the job first took the batch, so a read can recognise a running import that outlived its task',
  'the timestamp has one purpose') from pg_attribute where attrelid = 'public.import_batches'::regclass and attname = 'started_at';

select * from finish();
rollback;
