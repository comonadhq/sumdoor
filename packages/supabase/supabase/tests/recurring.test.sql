-- Context: Recurring & Calendar · Block: B20/S3 · Band: 40–44
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
grant sumdoor_api, sumdoor_jobs, sumdoor_service to postgres with set true, inherit false;
select no_plan();

create temp table storage as select unnest(array['recurring_series','recurring_events','bill_occurrences','recurring_rejections']) as name;
select has_table('public', name::name, name || ' stores Space data') from storage;
select ok(relrowsecurity and relforcerowsecurity, name || ' forces RLS')
from storage join pg_class on oid = ('public.' || name)::regclass;
select is(substring(obj_description(('public.' || name)::regclass) from 'retention: (.*)$')::jsonb,
  '{"rules":[{"keep":"space_life","action":"delete"}],"export":true}'::jsonb, name || ' exports until erasure') from storage;
select is_empty($$ select attname from storage join pg_attribute on attrelid = ('public.' || name)::regclass
    where attnum > 0 and not attisdropped and coalesce(col_description(attrelid, attnum),'') = '' $$,
    'each field has a purpose');
select is(coalesce((select string_agg(p, ',' order by p)
  from unnest(array['SELECT','INSERT','UPDATE','DELETE','REFERENCES','TRIGGER','TRUNCATE']) p
  where has_table_privilege(r, 'public.' || name, p)), ''),
  case when r = 'authenticated' then 'SELECT'
       when r = 'sumdoor_service' and name = 'recurring_rejections' then 'DELETE,INSERT,SELECT,UPDATE'
       when r in ('sumdoor_service','sumdoor_jobs') and name = 'recurring_events' then 'INSERT,SELECT'
       when r in ('sumdoor_service','sumdoor_jobs') then 'INSERT,SELECT,UPDATE'
       else '' end, name || ' grants to ' || r)
from storage cross join unnest(array['anon','authenticated','sumdoor_api','sumdoor_service','sumdoor_jobs']) r;

select is((select count(distinct space_id) from recurring_series where id::text like 'b2000000-0000-4000-8301-%'), 2::bigint, 'two Spaces have a series');
select is((select count(distinct space_id) from bill_occurrences where id::text like 'b2000000-0000-4000-8302-%' and source='invoice'), 2::bigint, 'two Spaces have an invoice');
select is((select count(distinct space_id) from recurring_rejections where id::text like 'b2000000-0000-4000-8303-%'), 2::bigint, 'two Spaces have a dismissal');

insert into auth.users (id,email) values
  ('b2000000-0000-4000-8900-000000000001','first@recurring.test'),
  ('b2000000-0000-4000-8900-000000000002','second@recurring.test');
create temp table people as
  select right(owner_id::text,1)::int n, owner_id, id as space_id,
    json_build_object('sub', owner_id, 'role', 'authenticated')::text claims,
    gen_random_uuid() payer, gen_random_uuid() target, gen_random_uuid() txn,
    gen_random_uuid() series, gen_random_uuid() doc
  from spaces where owner_id::text like 'b2000000-0000-4000-8900-%';
grant select on people to public;
insert into accounts (id,space_id,name,kind,classification,currency)
  select payer,space_id,'Paying','checking','asset','EUR' from people union all
  select target,space_id,'Card','credit_card','liability','EUR' from people;
insert into transactions (id,space_id,account_id,booked_date,amount_minor,currency,status)
  select txn,space_id,payer,'2026-12-01',-500,'EUR','posted' from people;
insert into inbox_items (id,space_id,source,file_paths,type,status,due_date)
  select doc,space_id,'upload',array[doc::text],'invoice','pending','2026-12-02' from people;

set local role sumdoor_jobs;
insert into recurring_series (id,space_id,direction,amount_cluster_id,match_rule,primary_account_id,
  evidence_ids,member_transaction_ids,cadence,day_rule,expected_minor,currency,expected_tolerance_pct,last_seen,status)
  select series,space_id,'outflow',txn,jsonb_build_object('target_account_id',target,'account_id',payer,
    'amount_min_minor',375,'amount_max_minor',625,'day_window',4),payer,
    array[txn],array[txn],'monthly','{}',500,'EUR',2,'2026-12-01','early_detection' from people;
insert into recurring_events (space_id,series_id,kind,at,payload)
  select space_id,series,'missed','2026-12-06','{"expectedDate":"2026-12-01"}' from people;
insert into bill_occurrences (space_id,source,inbox_item_id,expected_date)
  select space_id,'invoice',doc,'2026-12-02' from people;
select is((select count(*) from bill_occurrences where inbox_item_id in (select doc from people)
  and expected_minor is null and currency is null), 2::bigint, 'job keeps unknown totals unavailable');
select throws_ok($$update recurring_series set importance='fees_interest' where id in (select series from people)$$,
  '23514',null,'a Flow type is not an Importance');
select throws_ok($$update recurring_series set source='plaid' where id in (select series from people)$$,
  '23514',null,'a Plaid hint requires a stream');
select throws_ok($$update recurring_series set match_rule=match_rule-'target_account_id' where id in (select series from people)$$,
  '23514',null,'a payer cannot identify the target');
select throws_ok($$update recurring_series set match_rule=match_rule || '{"name_key":"rent"}' where id in (select series from people)$$,
  '23514',null,'choose one rule identity');
select throws_ok($$update recurring_series set match_rule=match_rule || '{"amount_min_minor":1.5}' where id in (select series from people)$$,
  '23514',null,'rule amounts use whole minor units');
select throws_ok($$update recurring_series set match_rule=match_rule || '{"amount_max_minor":20}' where id in (select series from people)$$,
  '23514',null,'the amount range is ordered');
select throws_ok($$update recurring_series set primary_account_id=(select payer from people where n=2) where id=(select series from people where n=1)$$,
  '23503',null,'a series cannot use a foreign payer');
select throws_ok($$update recurring_series set last_seen=null where id in (select series from people)$$,
  '23514',null,'a series with members needs a last payment date');
select throws_ok($$update recurring_series set member_transaction_ids='{}' where id in (select series from people)$$,
  '23514',null,'a series without members cannot retain a last payment date');
select throws_ok($$update recurring_series set member_transaction_ids=array[(select txn from people where n=2)] where id=(select series from people where n=1)$$,
  '23503',null,'a series cannot use foreign members');
select throws_ok($$insert into recurring_events(space_id,series_id,kind,at,payload)
  select space_id,(select series from people where n=2),'matured',now(),'{}' from people where n=1$$,
  '23503',null,'a change cannot name a foreign series');
select throws_ok($$insert into recurring_events(space_id,series_id,kind,at,payload)
  select space_id,series,'missed','2026-12-06','{"expectedDate":"2026-12-01","missedBy":6}' from people$$,
  '23505',null,'a later replay cannot record the same miss');
select throws_ok($$insert into bill_occurrences(space_id,source,inbox_item_id,expected_date)
  select space_id,'invoice',(select doc from people where n=2),current_date from people where n=1$$,
  '23503',null,'an invoice cannot name a foreign file');
select throws_ok($$insert into bill_occurrences(space_id,source,expected_date) select space_id,'invoice',current_date from people$$,
  '23514',null,'an invoice needs an Inbox item');
select throws_ok($$insert into bill_occurrences(space_id,source,expected_date,expected_minor) select space_id,'manual',current_date,500 from people$$,
  '23514',null,'an amount requires a currency');
insert into bill_occurrences(space_id,source,expected_date,series_id,target_account_id,cadence,expected_minor,currency)
  select space_id,'series','2027-01-01',series,target,'monthly',500,'EUR' from people;
select throws_ok($$insert into bill_occurrences(space_id,source,expected_date,target_account_id,cadence,expected_minor,currency)
  select space_id,'card_due','2027-01-01',target,'monthly',500,'EUR' from people$$,
  '23505',null,'a schedule and a series share one due date per target and cadence');
reset role;
set local role sumdoor_service;
insert into recurring_rejections(space_id,match_rule,direction,currency,evidence_ids,member_transaction_ids)
  select space_id,match_rule,direction,currency,evidence_ids,member_transaction_ids from recurring_series where id in (select series from people);
select throws_ok($$insert into recurring_rejections(space_id,match_rule,direction,currency,evidence_ids,member_transaction_ids)
  select space_id,match_rule-'account_id',direction,currency,evidence_ids,member_transaction_ids from recurring_series where id in (select series from people)$$,
  '23505',null,'removing the payer cannot create a second refusal');
select throws_ok($$update recurring_rejections set match_rule=match_rule||jsonb_build_object('target_account_id',(select target from people where n=2))
  where space_id=(select space_id from people where n=1)$$,'23503',null,'refusals require a same-Space target');
select throws_ok($$update recurring_rejections set match_rule=match_rule||jsonb_build_object('account_id',(select payer from people where n=2))
  where space_id=(select space_id from people where n=1)$$,'23503',null,'refusals require a same-Space payer');
select throws_ok($$update bill_occurrences set status='paid',transaction_id=(select txn from people where n=2)
  where space_id=(select space_id from people where n=1)$$,'23503',null,'a payment requires same-Space evidence');
reset role;
set local role authenticated;
select set_config('request.jwt.claims',(select claims from people where n=1),true);
select is((select count(*) from recurring_series),1::bigint,'[control:B20-ACCESS] owner sees only their series');
select is((select count(*) from recurring_events),1::bigint,'owner sees only their changes');
select is((select count(*) from recurring_rejections),1::bigint,'owner sees only their refusals');
select is((select count(*) from bill_occurrences),2::bigint,'owner sees only their bills');
select throws_ok($$update recurring_series set user_confirmed=true where id=(select series from people where n=2)$$,
  '42501',null,'a direct write cannot confirm another Space');
reset role;
grant insert,update on bill_occurrences to authenticated;
set local role authenticated;
select throws_ok($$insert into bill_occurrences(space_id,source,expected_date,expected_minor,currency)
  select space_id,'manual',current_date,500,'EUR' from people where n=2$$,'42501',null,'WITH CHECK blocks foreign inserts even under a wider grant');
select throws_ok($$update bill_occurrences set space_id=(select space_id from people where n=2)$$,
  '42501',null,'WITH CHECK blocks a change of Space');
reset role;
grant usage on schema extensions to sumdoor_api;
set local role sumdoor_api;
select throws_ok('select * from recurring_series','42501',null,'bare API cannot read');
reset role;
set local role anon;
select throws_ok('select * from bill_occurrences','42501',null,'anonymous cannot read');
reset role;
delete from auth.users where id=(select owner_id from people where n=1);
select is_empty($$select space_id from (
  select space_id from recurring_series union all select space_id from recurring_events
  union all select space_id from recurring_rejections union all select space_id from bill_occurrences
) rows where space_id=(select space_id from people where n=1)$$,'erasure removes every Recurring row');
select is((select count(*) from recurring_series where space_id=(select space_id from people where n=2)),1::bigint,'erasure preserves the other Space');
select * from finish();
rollback;
