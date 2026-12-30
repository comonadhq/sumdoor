-- Context: Ledger · Block: B21/S9 · Band: 45–49
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
select plan(21);

select ok(relrowsecurity and relforcerowsecurity, 'Reconciliation forces RLS')
from pg_class where oid = 'public.reconciliations'::regclass;
select results_eq(
  $$ select r, string_agg(p, ',' order by p)
     from unnest(array['anon','authenticated','sumdoor_api','sumdoor_service','sumdoor_jobs']) r
     cross join unnest(array['SELECT','INSERT','UPDATE','DELETE','REFERENCES','TRIGGER','TRUNCATE']) p
     where has_table_privilege(r, 'public.reconciliations', p) group by r order by r $$,
  $$ values ('authenticated','INSERT,SELECT'), ('sumdoor_service','SELECT') $$,
  '[control:S9-GRANTS] only the owner records a check and the service can export it');

insert into auth.users (id, email) values
  ('00000000-0000-4000-8219-000000000001','first@statement.test'),
  ('00000000-0000-4000-8219-000000000002','second@statement.test');
create temp table fixture as
  select id as space_id, right(owner_id::text,1)::int as n, gen_random_uuid() as account_id,
    gen_random_uuid() as document, json_build_object('sub',owner_id,'role','authenticated')::text as claims
  from spaces where owner_id::text like '00000000-0000-4000-8219-%';
grant select on fixture to authenticated;
insert into accounts (id, space_id, name, kind, classification, currency)
  select account_id, space_id, 'Test', 'checking', 'asset', 'EUR' from fixture;
insert into inbox_items (id,space_id,source,type,file_paths,status)
  select document,space_id,'upload','statement',array['synthetic/statement.pdf'],'pending' from fixture;

insert into transactions (id,space_id,account_id,currency,booked_date,status,amount_minor,notes,reconciled_at)
  select document,space_id,account_id,'EUR','2026-10-30','posted',500,'kept','2026-10-30 16:00Z' from fixture where n=1;
insert into transactions (space_id,account_id,currency,booked_date,status,amount_minor,notes,merged_into_id)
  select space_id,account_id,'EUR','2026-10-30','posted',500,'old',document from fixture where n=1;
set local role authenticated;
select set_config('request.jwt.claims', (select claims from fixture where n=1), true);
insert into reconciliations (space_id, account_id, currency, statement_date, statement_balance_minor,
  ledger_balance_minor, difference_minor, status, reason, inbox_item_id, request_key)
  select space_id, account_id, 'EUR', '2026-10-30', 500, ledger, difference, outcome, why, document, outcome
  from fixture cross join (values (500,0,'agreed',null), (600,-100,'mismatch',null),
    (null,null,'not_available','no_balance')) as checks(ledger,difference,outcome,why) where n=1;
select results_eq($$select status, difference_minor from reconciliations order by status$$,
  $$values ('agreed',0::bigint),('mismatch',-100::bigint),('not_available',null::bigint)$$,
  '[control:S9-OUTCOME] owner sees signed differences only for comparable balances');
select is_empty($$insert into reconciliations(space_id,account_id,currency,statement_date,
  statement_balance_minor,ledger_balance_minor,difference_minor,status,request_key)
  select space_id,account_id,'EUR','2026-10-30',500,500,0,'agreed','mismatch' from fixture where n=1
  on conflict (space_id,request_key) do nothing returning id$$,
  '[control:S10-HISTORY] a repeated key cannot replace a mismatch with agreement');
select results_eq($$select statement_balance_minor,ledger_balance_minor,difference_minor from reconciliations
  where request_key='mismatch'$$,$$values (500::bigint,600::bigint,-100::bigint)$$,'the original difference remains');
select results_eq($$select sum(t.amount_minor)::bigint,r.ledger_balance_minor,count(t.reconciled_at)
  from reconciliations r join transactions t using (space_id,account_id)
  where r.status='agreed' and t.merged_into_id is null and t.superseded_by_id is null
    and t.removed_at is null and not t.synthetic and t.status='posted' and t.effective_date <= r.statement_date
  group by r.id$$,$$values (500::bigint,500::bigint,1::bigint)$$,
  'I14_no_resurrection the agreement counts the survivor once');
select results_eq($$select t.notes,t.reconciled_at,l.notes,l.reconciled_at from transactions t
  join transactions l on (l.space_id,l.merged_into_id)=(t.space_id,t.id)
  where t.id=(select document from fixture where n=1)$$,
  $$values ('kept'::text,'2026-10-30 16:00Z'::timestamptz,'old'::text,null::timestamptz)$$,
  'I20_merge_precedence the earlier mark and edit remain on the survivor');
select throws_ok($$update reconciliations set difference_minor=0$$,'42501',null,'immutable result');
select throws_ok($$insert into reconciliations (space_id, account_id, currency, statement_date, statement_balance_minor,
  status, reason, inbox_item_id, request_key)
  select space_id,account_id,'EUR','2026-10-30',500,'not_available','no_balance',
    (select document from fixture where n=2),'foreign' from fixture where n=1$$,
  '23503',null,'foreign statement refused');
select throws_ok($$insert into reconciliations (space_id, account_id, currency, statement_date, statement_balance_minor,
  status, reason, request_key)
  select space_id,(select account_id from fixture where n=2),'EUR','2026-10-30',500,'not_available',
    'no_balance','foreign' from fixture where n=1$$,'23503',null,'foreign Account refused');
select set_config('request.jwt.claims', (select claims from fixture where n=2), true);
select is_empty('select * from reconciliations','other User cannot read');
select throws_ok($$insert into reconciliations (space_id, account_id, currency, statement_date, statement_balance_minor,
  status, reason, request_key)
  select space_id,account_id,'EUR','2026-10-30',500,'not_available','no_balance','foreign' from fixture where n=1$$,
  '42501',null,'other User cannot insert');
reset role;
select throws_ok($$update reconciliations set currency='USD'$$,'23503',null,'Account fixes currency');
select throws_ok($$update reconciliations set currency='XXX'$$,'23514',null,'currency must be known');
select throws_ok($$update reconciliations set difference_minor=100 where status='mismatch'$$,
  '23514',null,'statement less Ledger');
select throws_ok($$update reconciliations set status='agreed' where status='mismatch'$$,
  '23514',null,'agreement needs equality');
select throws_ok($$update reconciliations set ledger_balance_minor=null where status='agreed'$$,
  '23514',null,'agreement needs a Ledger balance');
select throws_ok($$update reconciliations set difference_minor=0 where status='not_available'$$,
  '23514',null,'no difference without a balance');
select throws_ok($$update reconciliations set reason=null where status='not_available'$$,
  '23514',null,'missing coverage needs a reason');
delete from inbox_items where id=(select document from fixture where n=1);
select is((select count(*) from reconciliations where inbox_item_id is null and space_id=(select space_id from fixture where n=1)),
  3::bigint,'statement retention leaves each result');
delete from auth.users where id='00000000-0000-4000-8219-000000000001';
select is_empty('select * from reconciliations where space_id=(select space_id from fixture where n=1)','Space erasure removes all checks');
select * from finish();
rollback;
