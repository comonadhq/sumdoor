-- Context: Insights · Block: B15/S2 · Band: 60–64
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
grant sumdoor_api, sumdoor_jobs, sumdoor_service to postgres with set true, inherit false;
select plan(20);

select ok(relrowsecurity and relforcerowsecurity, 'RLS is enabled and forced')
from pg_class where oid = 'public.rollups_monthly'::regclass;
select is_empty($$select 1 from pg_trigger where tgrelid = 'public.rollups_monthly'::regclass
  and not tgisinternal$$, 'only the Activity broadcasts');
select ok(not has_table_privilege(r, 'public.rollups_monthly', 'select, insert, update, delete, truncate, references, trigger'),
  r || ' has no direct grant') from unnest(array['anon','sumdoor_api']) r;
select ok(has_table_privilege('authenticated', 'public.rollups_monthly', 'select') and
  not has_table_privilege('authenticated', 'public.rollups_monthly', 'insert, update, delete, truncate, references, trigger'),
  'the User can only read');
select ok(bool_and(has_table_privilege(r, 'public.rollups_monthly', p)), r || ' can replace groups')
from unnest(array['sumdoor_jobs','sumdoor_service']) r cross join unnest(array['select','insert','update','delete']) p group by r;

create temporary table fixture as
  select space_id, id as account_id, gen_random_uuid() as batch_id
  from public.accounts where id = '00000000-0000-4000-8002-000000000001';
grant select on fixture to authenticated, sumdoor_jobs, sumdoor_service;
insert into public.import_batches (id, space_id, account_id, source, file_sha256, signage, status)
select batch_id, space_id, account_id, 'csv', repeat('b',64), 'outflow_negative', 'completed' from fixture;
set local role sumdoor_jobs;
insert into public.rollups_monthly
select space_id, date '2026-04-01', 'cash', 'GBP', null, 'fees_interest', null, 0, -12, 1, 'fixture', batch_id from fixture;
select throws_ok($$insert into public.rollups_monthly select * from public.rollups_monthly
  where source_revision = 'fixture'$$, '23505', null, 'null dimensions do not allow a second group');
select throws_ok($$update public.rollups_monthly set month = '2026-04-02' where source_revision = 'fixture'$$,
  '23514', null, 'a month starts on day one');
select throws_ok($$update public.rollups_monthly set count = -1 where source_revision = 'fixture'$$,
  '23514', null, 'counts cannot be negative');
select throws_ok($$update public.rollups_monthly set basis = 'any' where source_revision = 'fixture'$$,
  '23514', null, 'only report bases');
select throws_ok($$update public.rollups_monthly set flow_type = 'any' where source_revision = 'fixture'$$,
  '23514', null, 'only report bands');
select throws_ok($$update public.rollups_monthly set currency = 'XYZ' where source_revision = 'fixture'$$,
  '23503', null, 'only known currencies');
set local role sumdoor_service;
select throws_ok($$update public.rollups_monthly set space_id = (select id from public.spaces
  where owner_id = '00000000-0000-4000-8000-000000000002') where source_revision = 'fixture'$$,
  '23503', null, 'a batch cannot cross Spaces');
select is((select expense_minor from public.rollups_monthly where source_revision = 'fixture'), -12::bigint,
  'the inline role reads the signed amount written by the routed role');
reset role;
create temporary table expected as
  select to_jsonb(r) || '{"import_batch_id":null}'::jsonb as row_data from public.rollups_monthly r where source_revision = 'fixture';
delete from public.import_batches where id in (select batch_id from fixture);
select results_eq($$select to_jsonb(r) from public.rollups_monthly r where source_revision = 'fixture'$$,
  $$select row_data from expected$$, 'batch removal clears only the reference');

set local role authenticated;
set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-000000000001","role":"authenticated"}';
select is((select count(*) from public.rollups_monthly where source_revision = 'fixture'), 1::bigint, 'owner reads');
select throws_ok($$delete from public.rollups_monthly$$,'42501',null,'owner cannot delete');
select throws_ok($$update public.rollups_monthly set count = 0$$,'42501',null,'owner cannot write');
set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-000000000002","role":"authenticated"}';
select is_empty($$select * from public.rollups_monthly where source_revision = 'fixture'$$, 'another User sees absence');
reset role;
select * from finish();
rollback;
