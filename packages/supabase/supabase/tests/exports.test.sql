-- Context: Ledger · Block: B09/S7 · Band: 10–17
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
grant sumdoor_api, sumdoor_service, sumdoor_jobs to postgres with set true, inherit false;
select plan(44);

select ok((select relrowsecurity and relforcerowsecurity from pg_class where oid = 'public.exports'::regclass),
  'exports enables and forces RLS');
select col_is_pk('public', 'exports', array['id'], 'id identifies the export');
select results_eq(
  $$ select attname::text collate "default", col_description(attrelid, attnum)
     from pg_attribute where attrelid = 'public.exports'::regclass and attnum > 0 and not attisdropped
     order by attnum $$,
  $$ values
    ('id', 'the id of the export; job_status and the export events name the export by it, and the zip''s path is made from it'),
    ('space_id', 'the Space that owns the row; the RLS key'),
    ('kind', 'what the export holds: transactions, the Transactions the User chose, or space, the whole Space'),
    ('status', 'where the export stands: pending until its run starts, running, then completed or failed; the run writes it and job_status reports it'),
    ('path', 'the Vault path of the zip, made from the Space and the export id; job_status signs it once the export has completed, and the retention sweep deletes the object with the row'),
    ('row_count', 'how many rows the zip holds, Transactions for an export of kind transactions; null until the export has completed; job_status reports it'),
    ('created_at', 'when the export was asked for; the 7 days the row and its zip are kept run from it'),
    ('completed_at', 'when the zip was in the Vault and the export completed; null until then'),
    ('delimiter', 'the delimiter the User chose for the CSV files of the zip; the export writes them with it'),
    ('transaction_ids', 'the Transactions the User chose for an export of kind transactions; the export reads them; null for an export of the whole Space')
  $$, 'all ten purposes match the contract');
select is(substring(obj_description('public.exports'::regclass, 'pg_class') from 'retention: (\{.*\})$')::jsonb,
  '{"rules":[{"keep":"P7D","from":"created_at","action":"delete","objects":"path"}],"export":false}'::jsonb,
  'the sweep deletes the zip with its row');
create function pg_temp.holdings(r text) returns text[] language sql as $$
  select coalesce(array_agg(p order by p), '{}')
  from unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p
  where case when p in ('SELECT', 'INSERT', 'UPDATE', 'REFERENCES')
             then has_any_column_privilege(r, 'public.exports', p)
             else has_table_privilege(r, 'public.exports', p) end
$$;
select is(pg_temp.holdings('authenticated'), array['INSERT', 'SELECT'], 'the owner reads and requests exports');
select is(pg_temp.holdings(r), '{}'::text[], r || ' holds nothing') from unnest(array['sumdoor_api','anon']) r;
select is(pg_temp.holdings(r), array['SELECT','UPDATE'], r || ' reads and updates exports')
  from unnest(array['sumdoor_jobs','sumdoor_service']) r;
select is(array(select attname::text from pg_attribute where attrelid = 'public.exports'::regclass and attnum > 0
    and has_column_privilege(r, attrelid, attnum, 'UPDATE') order by attnum),
  array['status','row_count','completed_at'], r || ' updates only the result columns')
  from unnest(array['sumdoor_jobs','sumdoor_service']) r;

insert into auth.users (id, email) values
  ('b0971111-1111-4111-8111-111111111111', 'export-a@test.sumdoor.localhost'),
  ('b0972222-2222-4222-8222-222222222222', 'export-b@test.sumdoor.localhost');
create temporary table p on commit drop as
  select case s.owner_id when 'b0971111-1111-4111-8111-111111111111' then 'a' else 'b' end as who,
         s.id as space_id, 'space:' || s.id::text as topic,
         json_build_object('sub', s.owner_id, 'role', 'authenticated', 'aal', 'aal1')::text as claims
  from public.spaces s
  where s.owner_id in ('b0971111-1111-4111-8111-111111111111', 'b0972222-2222-4222-8222-222222222222');
grant select on p to public;

select throws_ok(format('insert into public.exports (space_id,kind,delimiter,status,transaction_ids,row_count,completed_at)
    select space_id,%L,%L,%L,%L::uuid[],%L,%L from p where who = ''a''', k,d,s,ids,n,t),
    '23514', null, why)
from (values
  ('bad','comma','pending',null,null,null,'unknown kind'),
  ('space','bad','pending',null,null,null,'unknown delimiter'),
  ('space','tab','bad',null,null,null,'unknown status'),
  ('space','comma','completed',null,1,null,'missing completion time'),
  ('space','comma','completed',null,null,'now','missing count'),
  ('space','comma','completed',null,-1,'now','negative count'),
  ('space','comma','failed',null,0,null,'count before completion'),
  ('space','comma','running',null,null,'now','early completion time'),
  ('space','comma','pending','{b0971111-1111-4111-8111-111111111111}',null,null,'unexpected ids'),
  ('transactions','comma','pending',null,null,null,'missing ids'),
  ('transactions','comma','pending','{}',null,null,'empty ids'),
  ('transactions','comma','pending','{{b0971111-1111-4111-8111-111111111111}}',null,null,'nested ids'),
  ('transactions','comma','pending','{NULL}',null,null,'null element')
) as cases(k,d,s,ids,n,t,why);
select throws_ok($$ insert into public.exports (space_id, kind, delimiter, path)
  select space_id,'space','tab','bad' from p $$,'428C9',null,'a writer cannot set the path');

select set_config('request.jwt.claims', (select claims from p where who = 'a'), true);
set local role authenticated;
select lives_ok($$ insert into public.exports (id,space_id,kind,delimiter,transaction_ids)
  select 'b0970000-0000-4000-8000-00000000000a',space_id,'transactions','comma',array[gen_random_uuid()]
  from p where who = 'a' returning id $$, 'owner requests an export and reads its id');
select is((select path from public.exports where status='pending'),
  (select space_id::text || '/exports/b0970000-0000-4000-8000-00000000000a.zip' from p where who='a'),
  'the path belongs to the Space and uses the job id');
select throws_ok($$ insert into public.exports (space_id,kind,delimiter,status)
  select space_id,'space','tab','running' from p where who='a' $$,'42501',null,'the owner cannot start a run');
select throws_ok($$ update public.exports set status='failed' $$,'42501',null,'no owner update');
select throws_ok($$ delete from public.exports $$,'42501',null,'no owner delete');
reset role;

select set_config('request.jwt.claims', (select claims from p where who = 'b'), true);
set local role authenticated;
select throws_ok($$ insert into public.exports (space_id,kind,delimiter)
  select space_id,'space','comma' from p where who='a' $$,'42501',null,'no request in another Space');
insert into public.exports (id,space_id,kind,delimiter)
  select 'b0970000-0000-4000-8000-00000000000b',space_id,'space','semicolon' from p where who = 'b';
select results_eq('select id from public.exports',
  $$ values ('b0970000-0000-4000-8000-00000000000b'::uuid) $$, 'Space b sees only its export');
select results_eq(
  $$ select topic, payload ->> 'table', payload ->> 'operation', payload -> 'record' ->> 'id'
     from realtime.messages where payload ->> 'table' = 'exports' $$,
  $$ select topic, 'exports', 'INSERT', 'b0970000-0000-4000-8000-00000000000b' from p where who = 'b' $$,
  'Space b receives only its own export broadcast');
reset role;
select set_config('request.jwt.claims', (select claims from p where who = 'a'), true);
set local role authenticated;
select results_eq('select id from public.exports',
  $$ values ('b0970000-0000-4000-8000-00000000000a'::uuid) $$, 'Space a sees only its export');
select results_eq(
  $$ select topic, payload ->> 'table', payload ->> 'operation', payload -> 'record' ->> 'id'
     from realtime.messages where payload ->> 'table' = 'exports' $$,
  $$ select topic, 'exports', 'INSERT', 'b0970000-0000-4000-8000-00000000000a' from p where who = 'a' $$,
  'Space a receives only its own export broadcast');
reset role;

set local role anon;
select throws_ok('select id from public.exports','42501',null,'anon cannot read exports');
reset role;

set local role sumdoor_service;
select lives_ok('update public.exports set status=''completed'',row_count=1,completed_at=now()', 'sumdoor_service completes an export');
select throws_ok('insert into public.exports default values','42501',null,'no insert by sumdoor_service');
select throws_ok('delete from public.exports','42501',null,'no delete by sumdoor_service');
select throws_ok('update public.exports set kind=''space''','42501',null,'no selection change by sumdoor_service');
reset role;

set local role sumdoor_jobs;
select lives_ok('update public.exports set status=''completed'',row_count=1,completed_at=now()', 'sumdoor_jobs completes an export');
select throws_ok('insert into public.exports default values','42501',null,'no insert by sumdoor_jobs');
select throws_ok('delete from public.exports','42501',null,'no delete by sumdoor_jobs');
select throws_ok('update public.exports set kind=''space''','42501',null,'no selection change by sumdoor_jobs');
reset role;

select * from finish();
rollback;
