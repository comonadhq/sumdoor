-- Context: Enrichment · Block: B14/S5 · Band: 33–34
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
grant sumdoor_service, sumdoor_jobs to postgres with set true, inherit false;
select plan(29);
create temp table fixture as
 select id as space_id, right(owner_id::text, 1) as who, json_build_object('sub',owner_id,'role','authenticated','aal','aal1')::text as claims,
 gen_random_uuid() as mutation_id,gen_random_uuid() as run_id,gen_random_uuid() as rule_id from spaces
 where owner_id in ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002');
grant select on fixture to authenticated, sumdoor_jobs, sumdoor_service;

select is((select count(*) from pg_class where relrowsecurity and relforcerowsecurity and oid in
 ('public.rules'::regclass,'public.rule_runs'::regclass)),2::bigint,'Rules and runs force RLS');
select is_empty($$select r from unnest(array['anon','sumdoor_api']) r
 where has_table_privilege(r,'public.rules','select,insert,update,delete') or has_table_privilege(r,'public.rule_runs','select,insert,update,delete')$$,'no direct API or anon access');
select ok(not has_table_privilege('sumdoor_jobs','public.rules','select,insert,update,delete'),'jobs cannot access Rule definitions');
select ok(has_table_privilege('sumdoor_service','public.rules','select') and not has_table_privilege('sumdoor_service','public.rules','update,insert,delete'),'service only reads Rules');
select is_empty($$select column_name from information_schema.column_privileges where table_name='rule_runs' and grantee='sumdoor_jobs' and privilege_type='UPDATE'
 except select unnest(array['status','failure_code'])$$,'jobs cannot alter targets, revision or Undo');
select ok(not has_column_privilege('sumdoor_jobs','public.rule_runs','undo','select') and
 not has_column_privilege('sumdoor_jobs','public.rule_runs','target_ids','select'),'jobs cannot read the inverse or target list');
select is((select count(*) from transactions t where t.id::text like '00000000-0000-4000-8146-%'
 and status='posted' and cardinality(locked_fields)=0),212::bigint,'212 unlocked posted fares');
select is_empty($$select t.id from transactions t join spaces s on s.id=t.space_id
 left join lateral util.fx_rates_on(t.effective_date,t.currency,s.base_currency) r on true
 where left(t.id::text,24) in ('00000000-0000-4000-8146-','00000000-0000-4000-8141-','00000000-0000-4000-8003-')
 and (t.amount_minor is null or t.fx_rate is null or t.fx_rate is distinct from round(r.quote_rate/r.base_rate,10)
 or t.fx_rate_date is distinct from t.effective_date or t.base_amount_minor is null or abs(t.base_amount_minor - t.amount_minor*t.fx_rate) > 0.5
 or (abs(t.base_amount_minor - t.amount_minor*t.fx_rate) = 0.5 and mod(t.base_amount_minor, 2) <> 0)
 or t.base_currency is distinct from s.base_currency)$$,'Lane A has complete dated B12 snapshots');

set local role authenticated;
select set_config('request.jwt.claims',(select claims from fixture where who='1'),true);
insert into rules (space_id,id,name,priority,effective_from,conditions,actions)
 select space_id,rule_id,'Fare',1,'2026-10-01','{"all":[{"field":"currency","values":["GBP"]}]}','{"displayName":"Fare"}' from fixture where who='1';
select throws_ok($$update rules set conditions='{}'$$,'23514',null,'conditions require all');
select throws_ok($$update rules set conditions='{"all":[]}'$$,'23514',null,'conditions require a predicate');
select throws_ok($$update rules set actions='{}'$$,'23514',null,'a Rule requires an action');
select throws_ok($$update rules set conditions='[]'$$,'23514',null,'conditions must be an object');
select throws_ok($$update rules set actions='null'$$,'23514',null,'actions must be an object');
select throws_ok($$update rules set name='  '$$,'23514',null,'name must be visible');
insert into rule_runs (space_id,id,rule_id,mutation_id,request_hash,preview_revision,target_ids,status)
 select space_id,run_id,rule_id,mutation_id,'abc','revision','{}','pending' from fixture where who='1';
select throws_ok($$insert into rule_runs (space_id,rule_id,mutation_id,request_hash,preview_revision,target_ids,status)
 select space_id,rule_id,mutation_id,'abc','revision','{}','pending' from fixture where who='1'$$,'23505',null,'one request per Space and mutation');
select throws_ok($$update rule_runs set status='running'$$,'42501',null,'User cannot run the job');
update rules set deleted_at=now() where id=(select rule_id from fixture where who='1');
select is((select count(*) from rule_runs where id=(select run_id from fixture where who='1')),1::bigint,'soft deletion retains history');
select set_config('request.jwt.claims',(select claims from fixture where who='2'),true);
select is_empty($$select id from rules where id=(select rule_id from fixture where who='1')$$,'other User cannot see the Rule');
select is_empty($$select id from rule_runs where id=(select run_id from fixture where who='1')$$,'other User cannot see the run');
select throws_ok($$insert into rule_runs (space_id,rule_id,mutation_id,request_hash,preview_revision,target_ids,status)
 select space_id,(select rule_id from fixture where who='1'),mutation_id,'abc','revision','{}','pending' from fixture where who='2'$$,'23503',null,'no foreign Rule reference');
set local role sumdoor_service;
select throws_ok($$update rule_runs set applied_ids=array[[gen_random_uuid()]],affected_count=1
 where id=(select run_id from fixture where who='1')$$,'23514',null,'applied IDs must be one dimensional');
select throws_ok($$update rule_runs set applied_ids=array[null::uuid],affected_count=1
 where id=(select run_id from fixture where who='1')$$,'23514',null,'applied IDs cannot contain null');
select throws_ok($$update rule_runs set action_codes=array[['categoryId']]
 where id=(select run_id from fixture where who='1')$$,'23514',null,'action codes must be one dimensional');
select throws_ok($$update rule_runs set action_codes=array[null::text]
 where id=(select run_id from fixture where who='1')$$,'23514',null,'action codes cannot contain null');
set local role sumdoor_jobs;
update rule_runs set status='running' where id=(select run_id from fixture where who='1');
select throws_ok($$update rule_runs set status='failed' where id=(select run_id from fixture where who='1')$$,'23514',null,'failed runs require a bounded reason');
reset role;
select is((select count(*) from realtime.messages m join fixture f on f.who='1' and m.topic='space:'||f.space_id
 where m.private and m.payload->>'table' in ('rules','rule_runs') and m.payload->'record' in
 (jsonb_build_object('id',f.rule_id),jsonb_build_object('id',f.run_id))),4::bigint,'key-only broadcasts on the private Space topic');
select is_empty($$select 1 from realtime.messages m join fixture f on f.who='1' and m.topic<>'space:'||f.space_id
 where m.payload #>> '{record,id}' in (f.rule_id::text,f.run_id::text)$$,'no delivery to another Space');
set local role authenticated;
select set_config('request.jwt.claims',(select claims from fixture where who='2'),true);
select lives_ok($$insert into rules (space_id,id,name,priority,effective_from,conditions,actions)
 select space_id,(select rule_id from fixture where who='1'),'Other',1,'2026-10-01',
 '{"all":[{"field":"currency","values":["GBP"]}]}','{"displayName":"Trip"}' from fixture where who='2'$$,
 'another Space may use the same Rule ID');
select throws_ok($$insert into rules (space_id,id,name,priority,effective_from,conditions,actions)
 select space_id,id,name,priority,effective_from,conditions,actions from rules
 where id=(select rule_id from fixture where who='1')$$,'23505',null,'the same Space cannot repeat a Rule ID');
reset role;
select * from finish();
rollback;
