-- Context: Ledger · Block: B07/S3 · Band: 10–17
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
grant usage on schema extensions to sumdoor_api;
grant sumdoor_api, sumdoor_service, sumdoor_jobs to postgres with set true, inherit false;

select plan(54);

select has_table('public', 'transaction_splits', 'public.transaction_splits exists');
select columns_are(
  'public', 'transaction_splits',
  array['id', 'space_id', 'transaction_id', 'amount_minor', 'currency', 'category_id', 'flow_type', 'note'],
  'transaction_splits has the exact 8 columns of its contract (no snapshot, transfer, or timestamp columns)'
);
select col_is_pk('public', 'transaction_splits', array['id'], 'transaction_splits primary key is (id)');
select ok(
  (select relrowsecurity and relforcerowsecurity from pg_class where oid = 'public.transaction_splits'::regclass),
  'transaction_splits enables and forces row level security'
);

select results_eq(
  $$ select a.attname::text collate "default", col_description('public.transaction_splits'::regclass, a.attnum)
     from pg_attribute a
     where a.attrelid = 'public.transaction_splits'::regclass and a.attnum > 0 and not a.attisdropped
     order by a.attnum $$,
  $$ values
    ('id', 'the Split id; Envelope activity and the budgetRows read contract name it'),
    ('space_id', 'the Space that owns the row; the RLS key'),
    ('transaction_id', 'the Transaction the Split divides'),
    ('amount_minor', 'the part of the parent amount this Split carries, in minor units of the Account currency; the parts sum to the parent (I1)'),
    ('currency', 'the currency of amount_minor, the Account currency'),
    ('category_id', 'the Category this part of the Transaction belongs to'),
    ('flow_type', 'the Flow type of this part'),
    ('note', 'the note the User wrote on the Split')
  $$,
  'transaction_splits: every column comment matches its contract purpose word for word'
);

select is(
  substring(obj_description('public.transaction_splits'::regclass, 'pg_class') from 'retention: (\{.*\})\s*$')::jsonb,
  '{"rules":[{"keep":"space_life","action":"delete"}],"export":true}'::jsonb,
  'transaction_splits carries the space_life exportable retention clause'
);

select fk_ok('public', 'transaction_splits', 'currency', 'public', 'currencies', 'code', 'transaction_splits.currency references currencies(code)');
select fk_ok('public', 'transaction_splits', 'category_id', 'public', 'categories', 'id', 'transaction_splits.category_id references categories(id)');
select ok(
  (select not condeferrable and confdeltype = 'a'
   from pg_constraint
   where conrelid = 'public.transaction_splits'::regclass
     and conname = 'transaction_splits_category_id_fkey'),
  'transaction_splits.category_id FK is ON DELETE NO ACTION and not deferrable'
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

select ok(pg_temp.index_leads_with('public.transaction_splits', array['space_id', 'transaction_id']),
  'transaction_splits has a non-partial index led by (space_id, transaction_id)');
select ok(pg_temp.index_leads_with('public.transaction_splits', array['category_id']),
  'transaction_splits has a non-partial index led by (category_id)');

create function pg_temp.holdings(tbl regclass) returns text[] language sql as $$
  select coalesce(array_agg(r || ':' || p order by r, p), '{}')
  from unnest(array['anon','authenticated','sumdoor_api','sumdoor_service','sumdoor_jobs']) r,
       unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p
  where case when p in ('SELECT', 'INSERT', 'UPDATE', 'REFERENCES')
             then has_any_column_privilege(r, tbl, p)
             else has_table_privilege(r, tbl, p) end
$$;

select is(
  pg_temp.holdings('public.transaction_splits'),
  array[
    'authenticated:DELETE', 'authenticated:INSERT', 'authenticated:SELECT', 'authenticated:UPDATE',
    'sumdoor_jobs:DELETE', 'sumdoor_jobs:INSERT', 'sumdoor_jobs:SELECT', 'sumdoor_jobs:UPDATE',
    'sumdoor_service:DELETE', 'sumdoor_service:INSERT', 'sumdoor_service:SELECT', 'sumdoor_service:UPDATE'
  ],
  'transaction_splits grants SELECT, INSERT, UPDATE and DELETE to authenticated, sumdoor_service and sumdoor_jobs only'
);

insert into auth.users (id, email) values
  ('31111111-1111-4111-8111-111111111111', 'splits-a@test.sumdoor.localhost'),
  ('32222222-2222-4222-8222-222222222222', 'splits-b@test.sumdoor.localhost');

create temporary table p on commit drop as
  select case s.owner_id when '31111111-1111-4111-8111-111111111111' then 'a' else 'b' end as who,
         s.owner_id as user_id, s.id as space_id, 'space:' || s.id::text as topic,
         json_build_object('sub', s.owner_id, 'role', 'authenticated', 'aal', 'aal1')::text as claims
  from public.spaces s
  where s.owner_id in ('31111111-1111-4111-8111-111111111111', '32222222-2222-4222-8222-222222222222');
grant select on p to public;

insert into public.accounts (id, space_id, name, kind, classification, currency)
select '3a111111-1111-4111-8111-111111111111', space_id, 'A GBP', 'checking', 'asset', 'GBP' from p where who = 'a';
insert into public.accounts (id, space_id, name, kind, classification, currency)
select '3a222222-2222-4222-8222-222222222222', space_id, 'A USD', 'checking', 'asset', 'USD' from p where who = 'a';
insert into public.accounts (id, space_id, name, kind, classification, currency)
select '3b111111-1111-4111-8111-111111111111', space_id, 'B GBP', 'checking', 'asset', 'GBP' from p where who = 'b';

insert into public.transactions (id, space_id, account_id, booked_date, amount_minor, currency, status)
select '31000000-0000-4000-8000-000000000001', space_id, '3a111111-1111-4111-8111-111111111111', '2026-10-01', -1000, 'GBP', 'posted' from p where who = 'a';
insert into public.transactions (id, space_id, account_id, booked_date, amount_minor, currency, status)
select '31000000-0000-4000-8000-000000000002', space_id, '3a111111-1111-4111-8111-111111111111', '2026-10-02', -500, 'GBP', 'posted' from p where who = 'a';
insert into public.transactions (id, space_id, account_id, booked_date, amount_minor, currency, status)
select '32000000-0000-4000-8000-000000000001', space_id, '3b111111-1111-4111-8111-111111111111', '2026-10-01', -1000, 'GBP', 'posted' from p where who = 'b';

insert into public.categories (id, space_id, slug, name, labels) values
  ('3c000000-0000-4000-8000-000000000001', null, 'splits-global-cat', null, '{"en-GB":"Splits Global Cat"}'::jsonb);
insert into public.categories (id, space_id, slug, name)
select '3c000000-0000-4000-8000-000000000002', space_id, 'splits-space-a-cat', 'Splits Space A Cat' from p where who = 'a';
insert into public.categories (id, space_id, slug, name)
select '3c000000-0000-4000-8000-000000000003', space_id, 'splits-space-b-cat', 'Splits Space B Cat' from p where who = 'b';

select lives_ok(
  $$ set constraints all immediate $$,
  'I1_splits_sum_to_parent: a Transaction with no Split passes the commit check'
);

select throws_ok(
  $$ set constraints all deferred;
     insert into public.transaction_splits (space_id, transaction_id, amount_minor, currency)
     select space_id, '31000000-0000-4000-8000-000000000001', -600, 'GBP' from p where who = 'a';
     set constraints all immediate $$,
  '23514', null,
  'I1_splits_sum_to_parent: Splits that do not sum to Transaction amount_minor are refused at check (23514)'
);

select lives_ok(
  $$ set constraints all deferred;
     insert into public.transaction_splits (id, space_id, transaction_id, amount_minor, currency, category_id, flow_type, note)
     select '35000000-0000-4000-8000-000000000001', space_id, '31000000-0000-4000-8000-000000000001', -600, 'GBP',
            '3c000000-0000-4000-8000-000000000001', 'discretionary_irregular', 'part one' from p where who = 'a';
     insert into public.transaction_splits (id, space_id, transaction_id, amount_minor, currency, category_id, flow_type, note)
     select '35000000-0000-4000-8000-000000000002', space_id, '31000000-0000-4000-8000-000000000001', -400, 'GBP',
            '3c000000-0000-4000-8000-000000000002', 'essential_regular', 'part two' from p where who = 'a';
     set constraints all immediate $$,
  'I1_splits_sum_to_parent [control:B07-S3-SPLITS-GUARD]: Splits written in two statements of one transaction are accepted when they sum at the check'
);

select throws_ok(
  $$ set constraints all deferred;
     update public.transactions set amount_minor = -1200 where id = '31000000-0000-4000-8000-000000000001';
     set constraints all immediate $$,
  '23514', null,
  'I1_splits_sum_to_parent: changing Transaction amount_minor so its Splits no longer sum is refused (23514)'
);

select lives_ok(
  $$ set constraints all deferred;
     update public.transactions set amount_minor = -1200 where id = '31000000-0000-4000-8000-000000000001';
     update public.transaction_splits set amount_minor = -800 where id = '35000000-0000-4000-8000-000000000001';
     set constraints all immediate $$,
  'I1_splits_sum_to_parent: updating Transaction amount_minor and Splits together to match passes'
);

select throws_ok(
  $$ set constraints all deferred;
     delete from public.transaction_splits where id = '35000000-0000-4000-8000-000000000002';
     set constraints all immediate $$,
  '23514', null,
  'I1_splits_sum_to_parent: deleting one Split so the remainder no longer sums is refused (23514)'
);

select throws_ok(
  $$ set constraints all deferred;
     update public.transaction_splits
     set transaction_id = '31000000-0000-4000-8000-000000000002', amount_minor = -500
     where id = '35000000-0000-4000-8000-000000000002';
     set constraints all immediate $$,
  '23514', null,
  'I1_splits_sum_to_parent: moving a Split to another Transaction checks the old parent too (23514)'
);

select lives_ok(
  $$ set constraints all deferred;
     insert into public.transaction_splits (space_id, transaction_id, amount_minor, currency)
     select space_id, '31000000-0000-4000-8000-000000000002', -700, 'GBP' from p where who = 'a';
     insert into public.transaction_splits (space_id, transaction_id, amount_minor, currency)
     select space_id, '31000000-0000-4000-8000-000000000002', 200, 'GBP' from p where who = 'a';
     set constraints all immediate $$,
  'I1_splits_sum_to_parent: mixed-sign Splits summing to the parent amount are accepted'
);

select lives_ok(
  $$ set constraints all deferred;
     delete from public.transaction_splits where transaction_id = '31000000-0000-4000-8000-000000000002';
     set constraints all immediate $$,
  'I1_splits_sum_to_parent: deleting all Splits of a Transaction leaves zero Splits and passes'
);

select throws_ok(
  $$ set constraints all deferred;
     insert into public.transaction_splits (space_id, transaction_id, amount_minor, currency)
     select space_id, '31000000-0000-4000-8000-000000000002', -500, 'USD' from p where who = 'a';
     set constraints all immediate $$,
  '23514', null,
  'I12_account_identity_and_currency: a Split whose currency differs from its Transaction is refused (23514)'
);

select lives_ok(
  $$ set constraints all deferred;
     insert into public.transaction_splits (space_id, transaction_id, amount_minor, currency)
     select space_id, '31000000-0000-4000-8000-000000000002', -500, 'GBP' from p where who = 'a';
     set constraints all immediate $$,
  'I12_account_identity_and_currency: positive control — a Split in its Transaction currency lands'
);

select throws_ok(
  $$ set constraints all deferred;
     update public.transactions
     set account_id = '3a222222-2222-4222-8222-222222222222', currency = 'USD'
     where id = '31000000-0000-4000-8000-000000000002';
     set constraints all immediate $$,
  '23514', null,
  'I12_account_identity_and_currency: changing Transaction account_id and currency with Splits in the old currency is refused (23514)'
);

set local role sumdoor_jobs;
select throws_ok(
  $$ set constraints all deferred;
     delete from public.transaction_splits where transaction_id = '31000000-0000-4000-8000-000000000002';
     insert into public.transaction_splits (space_id, transaction_id, amount_minor, currency)
     select space_id, '31000000-0000-4000-8000-000000000002', -500, 'USD' from p where who = 'a';
     set constraints all immediate $$,
  '23514', null,
  'I12_account_identity_and_currency: sumdoor_jobs cannot store a Split in another currency than its Transaction (23514)'
);
select lives_ok(
  $$ set constraints all deferred;
     delete from public.transaction_splits where transaction_id = '31000000-0000-4000-8000-000000000002';
     insert into public.transaction_splits (space_id, transaction_id, amount_minor, currency)
     select space_id, '31000000-0000-4000-8000-000000000002', -500, 'GBP' from p where who = 'a';
     set constraints all immediate $$,
  'I12_account_identity_and_currency: sumdoor_jobs stores a Split in the currency of its Transaction (positive control)'
);
reset role;

select throws_ok(
  $$ insert into public.transaction_splits (space_id, transaction_id, amount_minor, currency)
     select space_id, '31000000-0000-4000-8000-000000000002', -500, 'XXX' from p where who = 'a' $$,
  '23514', null,
  'transaction_splits refuses XXX currency (23514)'
);
select throws_ok(
  $$ insert into public.transaction_splits (space_id, transaction_id, amount_minor, currency)
     select space_id, '31000000-0000-4000-8000-000000000002', -500, 'ZZZ' from p where who = 'a' $$,
  '23503', null,
  'transaction_splits refuses currency outside currencies (23503)'
);
select throws_ok(
  $$ insert into public.transaction_splits (space_id, transaction_id, amount_minor, currency)
     select space_id, null, -500, 'GBP' from p where who = 'a' $$,
  '23502', null,
  'transaction_splits refuses null transaction_id (23502)'
);
select throws_ok(
  $$ insert into public.transaction_splits (space_id, transaction_id, amount_minor, currency, flow_type)
     select space_id, '31000000-0000-4000-8000-000000000002', -500, 'GBP', 'not_a_flow' from p where who = 'a' $$,
  '23514', null,
  'transaction_splits refuses flow_type outside FLOW_TYPES (23514)'
);
select throws_ok(
  $$ insert into public.transaction_splits (space_id, transaction_id, amount_minor, currency)
     select space_id, '32000000-0000-4000-8000-000000000001', -1000, 'GBP' from p where who = 'a' $$,
  '23503', null,
  'transaction_splits refuses a Transaction belonging to another Space (23503)'
);

select throws_ok(
  $$ insert into public.transaction_splits (space_id, transaction_id, amount_minor, currency, category_id)
     select space_id, '31000000-0000-4000-8000-000000000001', 0, 'GBP', '3c000000-0000-4000-8000-000000000003' from p where who = 'a' $$,
  '23514', null,
  'transaction_splits refuses another Space Category under owner role (23514)'
);

set local role sumdoor_service;
select throws_ok(
  $$ insert into public.transaction_splits (space_id, transaction_id, amount_minor, currency, category_id)
     select space_id, '31000000-0000-4000-8000-000000000001', 0, 'GBP', '3c000000-0000-4000-8000-000000000003' from p where who = 'a' $$,
  '23514', null,
  'transaction_splits refuses another Space Category under sumdoor_service (BYPASSRLS) (23514)'
);
select lives_ok(
  $$ set constraints all deferred;
     insert into public.transaction_splits (space_id, transaction_id, amount_minor, currency, category_id)
     select space_id, '31000000-0000-4000-8000-000000000001', 0, 'GBP', '3c000000-0000-4000-8000-000000000001' from p where who = 'a';
     insert into public.transaction_splits (space_id, transaction_id, amount_minor, currency, category_id)
     select space_id, '31000000-0000-4000-8000-000000000001', 0, 'GBP', '3c000000-0000-4000-8000-000000000002' from p where who = 'a';
     set constraints all immediate $$,
  'sumdoor_service accepts global and same-Space Categories on transaction_splits'
);
reset role;

select throws_ok(
  $$ delete from public.categories where id = '3c000000-0000-4000-8000-000000000002' $$,
  '23503', null,
  'a Category referenced by a Split cannot be deleted (23503)'
);
select throws_ok(
  $$ update public.categories set space_id = (select space_id from p where who = 'b')
     where id = '3c000000-0000-4000-8000-000000000002' $$,
  '23514', null,
  'moving a Category to another Space while Splits reference it is refused (23514)'
);

select set_config('request.jwt.claims', (select claims from p where who = 'a'), true);
set local role authenticated;
select throws_ok(
  $$ insert into public.transaction_splits (space_id, transaction_id, amount_minor, currency, category_id)
     select space_id, '31000000-0000-4000-8000-000000000001', 0, 'GBP', '3c000000-0000-4000-8000-000000000003' from p where who = 'a' $$,
  '23514', null,
  'authenticated refuses another Space Category on transaction_splits (23514)'
);
select lives_ok(
  $$ set constraints all deferred;
     insert into public.transaction_splits (space_id, transaction_id, amount_minor, currency, category_id)
     select space_id, '31000000-0000-4000-8000-000000000001', 0, 'GBP', '3c000000-0000-4000-8000-000000000001' from p where who = 'a';
     insert into public.transaction_splits (space_id, transaction_id, amount_minor, currency, category_id)
     select space_id, '31000000-0000-4000-8000-000000000001', 0, 'GBP', '3c000000-0000-4000-8000-000000000002' from p where who = 'a';
     set constraints all immediate $$,
  'authenticated accepts global and same-Space Categories on transaction_splits'
);
select cmp_ok(
  (select count(*)::int from public.transaction_splits where transaction_id in ('31000000-0000-4000-8000-000000000001', '31000000-0000-4000-8000-000000000002')),
  '=', 7,
  'space_isolation_transaction_splits: owner reads own Splits (positive control)'
);
select is(
  (select count(*)::int from public.transaction_splits where transaction_id = '32000000-0000-4000-8000-000000000001'),
  0,
  'space_isolation_transaction_splits: owner sees none of other Space Splits'
);
reset role;

select set_config('request.jwt.claims', (select claims from p where who = 'b'), true);
set local role authenticated;
select lives_ok(
  $$ set constraints all deferred;
     insert into public.transaction_splits (id, space_id, transaction_id, amount_minor, currency)
     select '35000000-0000-4000-8000-000000000099', space_id, '32000000-0000-4000-8000-000000000001', -1000, 'GBP' from p where who = 'b';
     set constraints all immediate $$,
  'space_isolation_transaction_splits: other User inserts own Split (positive control)'
);
select is(
  (select count(*)::int from public.transaction_splits where transaction_id = '31000000-0000-4000-8000-000000000001'),
  0,
  'space_isolation_transaction_splits: other User reads 0 of owner Splits'
);
select is(
  (select count(*)::int from public.transaction_splits where id = '35000000-0000-4000-8000-000000000099'),
  1,
  'space_isolation_transaction_splits: other User reads own Split (positive control)'
);
select throws_ok(
  $$ insert into public.transaction_splits (space_id, transaction_id, amount_minor, currency)
     select space_id, '31000000-0000-4000-8000-000000000001', 0, 'GBP' from p where who = 'a' $$,
  '42501', null,
  'space_isolation_transaction_splits: other User cannot insert into owner Space'
);
update public.transaction_splits set note = 'hijack' where id = '35000000-0000-4000-8000-000000000001';
delete from public.transaction_splits where id = '35000000-0000-4000-8000-000000000001';
reset role;

select is(
  (select note from public.transaction_splits where id = '35000000-0000-4000-8000-000000000001'),
  'part one',
  'space_isolation_transaction_splits: other User update and delete left owner Split unchanged'
);

set local role anon;
select throws_ok('select count(*) from public.transaction_splits', '42501', null,
  'space_isolation_transaction_splits: anon cannot read transaction_splits');
reset role;

select set_config('request.jwt.claims', (select claims from p where who = 'a'), true);
set local role authenticated;
select ok(
  exists (
    select 1 from realtime.messages m
    where m.topic = (select topic from p where who = 'a')
      and m.payload ->> 'table' = 'transaction_splits'
      and m.payload ->> 'operation' = 'INSERT'
      and (m.payload -> 'record' ->> 'id') = '35000000-0000-4000-8000-000000000001'
  ),
  'transaction_splits broadcast reaches owner topic with table, operation and key'
);
select is(
  (select count(*)::int from realtime.messages m
   where m.topic = (select topic from p where who = 'b')
     and m.payload ->> 'table' = 'transaction_splits'),
  0,
  'transaction_splits broadcast for Space B is invisible to Space A'
);
reset role;

select set_config('request.jwt.claims', (select claims from p where who = 'b'), true);
set local role authenticated;
select ok(
  exists (
    select 1 from realtime.messages m
    where m.topic = (select topic from p where who = 'b')
      and m.payload ->> 'table' = 'transaction_splits'
      and m.payload ->> 'operation' = 'INSERT'
      and (m.payload -> 'record' ->> 'id') = '35000000-0000-4000-8000-000000000099'
  ),
  'transaction_splits broadcast reaches Space B owner topic (positive control)'
);
select is(
  (select count(*)::int from realtime.messages m
   where m.topic = (select topic from p where who = 'a')
     and m.payload ->> 'table' = 'transaction_splits'),
  0,
  'transaction_splits broadcast for Space A is invisible to Space B'
);
reset role;

select lives_ok(
  $$ set constraints all deferred;
     delete from auth.users where id = '31111111-1111-4111-8111-111111111111';
     set constraints all immediate $$,
  'deleting auth user of a Space with Splits, Categories and Transactions cascades cleanly'
);
select is(
  (select count(*)::int from public.transaction_splits where space_id = (select space_id from p where who = 'a')),
  0,
  'Space cascade leaves zero transaction_splits rows for Space A'
);
select is(
  (select count(*)::int from public.categories where id = '3c000000-0000-4000-8000-000000000002'),
  0,
  'Space cascade leaves zero Space A Categories referenced by Splits'
);
select is(
  (select count(*)::int from public.transaction_splits where id = '35000000-0000-4000-8000-000000000099'),
  1,
  'Space cascade leaves Space B Splits intact (positive control)'
);

select * from finish();
rollback;
