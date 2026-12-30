-- Context: Ledger · Block: B21/S3 · Band: 45–49
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
grant sumdoor_service, sumdoor_jobs to postgres with set true, inherit false;
select plan(31);

select results_eq(
  $$ select count(*), count(distinct t.account_id), count(distinct t.space_id),
       count(*) filter (where t.fx_rate_date=t.effective_date and t.currency=s.base_currency
         and t.base_currency=s.base_currency and t.fx_rate=1 and t.base_amount_minor=t.amount_minor)
     from transactions t join spaces s on s.id=t.space_id
     where t.id::text like '00000000-0000-4000-8b21-%' $$,
  $$ values (6::bigint,2::bigint,2::bigint,6::bigint) $$,
  '[control:B21-SEED] two Spaces have statement examples with complete FX snapshots');

select ok(relrowsecurity and relforcerowsecurity, 'RLS applies to the owner too')
from pg_class where oid = 'public.duplicate_candidates'::regclass;
select results_eq(
  $$ select r, string_agg(p, ',' order by p)
     from unnest(array['anon','authenticated','sumdoor_api','sumdoor_service','sumdoor_jobs']) r
     cross join unnest(array['SELECT','INSERT','UPDATE','DELETE','REFERENCES','TRIGGER','TRUNCATE']) p
     where has_table_privilege(r, 'public.duplicate_candidates', p) group by r order by r $$,
  $$ values ('authenticated','SELECT'), ('sumdoor_jobs','INSERT,SELECT,UPDATE'),
            ('sumdoor_service','INSERT,SELECT,UPDATE') $$,
  '[control:B21-GRANTS] only jobs and service can propose and decide');

insert into auth.users (id, email) values
  ('00000000-0000-4000-8213-000000000001','first@duplicate.test'),
  ('00000000-0000-4000-8213-000000000002','second@duplicate.test');
create temp table fixture as
  select s.id as space_id, right(s.owner_id::text,1)::int as n,
         gen_random_uuid() as account_id, json_build_object('sub',s.owner_id,'role','authenticated')::text as claims
  from spaces s where s.owner_id::text like '00000000-0000-4000-8213-%';
grant select on fixture to authenticated, sumdoor_service, sumdoor_jobs;
insert into accounts (id, space_id, name, kind, classification, currency)
  select account_id, space_id, 'Test', 'checking', 'asset', 'EUR' from fixture;

create function pg_temp.tx(n int) returns uuid language sql immutable as $$
  select ('00000000-0000-4000-8213-' || lpad(n::text,12,'0'))::uuid
$$;
grant execute on function pg_temp.tx(int) to authenticated, sumdoor_jobs, sumdoor_service;
insert into transactions (id, space_id, account_id, amount_minor, currency, booked_date, status)
  select pg_temp.tx(i), f.space_id, f.account_id, -500, 'EUR', '2026-10-20', 'posted'
  from generate_series(1,6) i join fixture f on f.n = case when i in (1,6) then 2 else 1 end;

set local role sumdoor_jobs;
insert into duplicate_candidates (space_id, a_id, b_id, tier, score, evidence)
  select space_id, pg_temp.tx(2), pg_temp.tx(3), 4, 1, '{}' from fixture where n=1;
select is((select status from duplicate_candidates where a_id=pg_temp.tx(2)), 'open', 'job created an open proposal');
select throws_ok($$update duplicate_candidates set b_id=a_id where a_id=pg_temp.tx(2)$$, '23514', null, 'no self pair');
select throws_ok($$update duplicate_candidates set a_id=b_id, b_id=a_id where a_id=pg_temp.tx(2)$$, '23514', null, 'no reverse pair');
select throws_ok($$update duplicate_candidates set a_id=pg_temp.tx(1) where a_id=pg_temp.tx(2)$$, '23503', null, 'a belongs to this Space');
select throws_ok($$update duplicate_candidates set b_id=pg_temp.tx(6) where a_id=pg_temp.tx(2)$$, '23503', null, 'b belongs to this Space');
select throws_ok($$update duplicate_candidates set tier=2 where a_id=pg_temp.tx(2)$$, '23514', null, 'identity is not a proposal');
select throws_ok($$update duplicate_candidates set status='accepted' where a_id=pg_temp.tx(2)$$, '23514', null, 'unknown decision');
select throws_ok($$update duplicate_candidates set score=-0.01 where a_id=pg_temp.tx(2)$$, '23514', null, 'negative score');
select throws_ok($$update duplicate_candidates set score=1.01 where a_id=pg_temp.tx(2)$$, '23514', null, 'excess score');
select throws_ok($$update duplicate_candidates set evidence='[]' where a_id=pg_temp.tx(2)$$, '23514', null, 'evidence is an object');

set local role sumdoor_service;
update duplicate_candidates set status='dismissed' where a_id=pg_temp.tx(2);
select throws_ok($$insert into duplicate_candidates (space_id, a_id, b_id, tier, score, evidence)
  select space_id, a_id, b_id, 5, 0.8, '{}' from duplicate_candidates where a_id=pg_temp.tx(2)$$,
  '23505', null, '[control:B21-PAIR] dismissal owns the pair across tiers');
set local role authenticated;
select set_config('request.jwt.claims', (select claims from fixture where n=1), true);
select is((select status from duplicate_candidates), 'dismissed', 'owner reads service decision');
select throws_ok($$update duplicate_candidates set status='merged'$$, '42501', null, 'owner cannot decide directly');
select set_config('request.jwt.claims', (select claims from fixture where n=2), true);
select is_empty('select * from duplicate_candidates', 'other User cannot see the pair');
select throws_ok($$update duplicate_candidates set status='open'$$, '42501', null, 'other User cannot reopen');
select throws_ok($$insert into duplicate_candidates (space_id, a_id, b_id, tier, score, evidence)
  select space_id, pg_temp.tx(4), pg_temp.tx(5), 3, 0, '{}' from fixture where n=1$$, '42501', null, 'other User cannot propose');
reset role;
select is((select status from duplicate_candidates where a_id=pg_temp.tx(2)), 'dismissed', 'refusals preserve the decision');
insert into inbox_items (id,space_id,source,type,file_paths,status)
  select pg_temp.tx(7),space_id,'upload','receipt',array['synthetic/receipt.pdf'],'matched' from fixture where n=1;
insert into attachments (id,space_id,transaction_id,inbox_item_id,path,kind)
  select pg_temp.tx(8),space_id,pg_temp.tx(3),pg_temp.tx(7),'synthetic/receipt.pdf','receipt' from fixture where n=1;
set local role authenticated;
select set_config('request.jwt.claims', (select claims from fixture where n=1), true);
select is((select count(*) from attachments where id=pg_temp.tx(8)),1::bigint,'owner sees the linked original');
select is_empty($$update attachments set transaction_id=pg_temp.tx(2) where id=pg_temp.tx(8) returning id$$,
  '[control:B21-FILE] authenticated cannot move the Inbox link');
set local role sumdoor_service;
update transactions set notes=case when id=pg_temp.tx(2) then 'kept' else 'old' end,
  locked_fields=array['notes'], provider_txn_id=id::text
  where space_id=(select space_id from fixture where n=1) and id in (pg_temp.tx(2),pg_temp.tx(3));
update duplicate_candidates set status='merged',evidence='{"merge":{"loserValues":{"notes":"old"}}}'
  where space_id=(select space_id from fixture where n=1) and a_id=pg_temp.tx(2) and b_id=pg_temp.tx(3);
update transactions set merged_into_id=pg_temp.tx(2) where id=pg_temp.tx(3);
update attachments set transaction_id=pg_temp.tx(2) where id=pg_temp.tx(8) and transaction_id=pg_temp.tx(3);
set local role sumdoor_jobs;
select is_empty($$insert into duplicate_candidates(space_id,a_id,b_id,tier,score,evidence)
  select space_id,pg_temp.tx(2),pg_temp.tx(3),4,1,'{}' from fixture where n=1
  on conflict (space_id,a_id,b_id) do nothing returning id$$,
  '[control:S10-PAIR] I20_merge_precedence replay cannot replace the original decision');
select is_empty($$insert into transactions(space_id,account_id,provider_txn_id,amount_minor,currency,booked_date,status)
  select space_id,account_id,pg_temp.tx(3)::text,-500,'EUR','2026-10-20','posted' from fixture where n=1
  on conflict do nothing returning id$$,'I14_no_resurrection the hidden Provider ID remains occupied');
set local role authenticated;
select results_eq($$select t.notes,t.locked_fields,c.evidence #>> '{merge,loserValues,notes}',l.notes
  from duplicate_candidates c join transactions t on (t.space_id,t.id)=(c.space_id,c.a_id)
  join transactions l on (l.space_id,l.id,l.merged_into_id)=(c.space_id,c.b_id,t.id)
  where c.status='merged' and c.b_id=pg_temp.tx(3)$$,
  $$values ('kept'::text,array['notes'],'old'::text,'old'::text)$$,
  'I20_merge_precedence the survivor keeps its lock and the evidence identifies the other edit');
select is((select evidence #>> '{merge,loserValues,notes}' from duplicate_candidates
  where status='merged' and a_id=pg_temp.tx(2) and b_id=pg_temp.tx(3)), 'old','I20_merge_precedence retains the other value on the original pair');
select is((select merged_into_id from transactions where id=pg_temp.tx(3)),pg_temp.tx(2),'I14_no_resurrection retains the loser');
select results_eq($$select transaction_id,inbox_item_id,path from attachments where id=pg_temp.tx(8)$$,
  $$select pg_temp.tx(2),pg_temp.tx(7),'synthetic/receipt.pdf'::text$$,'only the Transaction ID moves');
select set_config('request.jwt.claims', (select claims from fixture where n=2), true);
select is_empty('select id from attachments where id=pg_temp.tx(8)','other Space cannot see the original');
select is_empty('select evidence from duplicate_candidates','other Space cannot see conflict values');
reset role;
delete from auth.users where id='00000000-0000-4000-8213-000000000001';
select is_empty('select * from duplicate_candidates where a_id=pg_temp.tx(2)', 'erasure removes the pair');
select * from finish();
rollback;
