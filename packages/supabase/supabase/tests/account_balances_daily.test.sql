-- Context: Ledger · Block: B07/S1 · Band: 10–17
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
grant usage on schema extensions to sumdoor_api;
grant sumdoor_api, sumdoor_service, sumdoor_jobs to postgres with set true, inherit false;

select plan(32);

select has_table('public', 'account_balances_daily', 'public.account_balances_daily exists');
select columns_are(
  'public', 'account_balances_daily',
  array['space_id', 'account_id', 'date', 'balance_minor', 'holdings_minor', 'currency', 'source'],
  'account_balances_daily has the exact 7 columns of its contract (id, cash_minor, base_*, flows_factor and timestamps omitted)'
);
select col_is_pk(
  'public', 'account_balances_daily',
  array['space_id', 'account_id', 'date'],
  'account_balances_daily primary key is (space_id, account_id, date)'
);
select results_eq(
  $$ select indexname::text collate "default", indexdef from pg_indexes
     where schemaname = 'public' and tablename = 'account_balances_daily' and indexname = 'account_balances_daily_pkey' $$,
  $$ values ('account_balances_daily_pkey', 'CREATE UNIQUE INDEX account_balances_daily_pkey ON public.account_balances_daily USING btree (space_id, account_id, date)') $$,
  'account_balances_daily_pkey leads with (space_id, account_id, date)'
);
select ok(
  (select relrowsecurity and relforcerowsecurity from pg_class where oid = 'public.account_balances_daily'::regclass),
  'account_balances_daily enables and forces row level security'
);
select results_eq(
  $$ select a.attname::text collate "default", col_description('public.account_balances_daily'::regclass, a.attnum)
     from pg_attribute a
     where a.attrelid = 'public.account_balances_daily'::regclass and a.attnum > 0 and not a.attisdropped
     order by a.attnum $$,
  $$ values
    ('space_id', 'the Space that owns the row; the RLS key'),
    ('account_id', 'the Account the balance belongs to'),
    ('date', 'the day whose end-of-day balance the row holds'),
    ('balance_minor', 'the end-of-day balance in the Account currency; a liability is stored positive = owed (I7)'),
    ('holdings_minor', 'the part of the balance held as Holdings; null while the Holdings of the Account are not valued for the day'),
    ('currency', 'the currency of the amounts, the Account currency'),
    ('source', 'how the balance was obtained: reported by the Provider, rolled forward, derived backwards, anchored by a Valuation, or an adjustment')
  $$,
  'account_balances_daily: every column comment matches its contract purpose word for word'
);

insert into auth.users (id, email) values
  ('11111111-1111-4111-8111-111111111111', 'abd-owner@test.sumdoor.localhost'),
  ('22222222-2222-4222-8222-222222222222', 'abd-other@test.sumdoor.localhost');

create temporary table abd_actor on commit drop as
  select case s.owner_id when '11111111-1111-4111-8111-111111111111' then 'owner' else 'other' end as who,
         s.id as space_id,
         'space:' || s.id::text as topic,
         json_build_object('sub', s.owner_id, 'role', 'authenticated')::text as claims
  from public.spaces s
  where s.owner_id in ('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222');
grant select on abd_actor to public;

create function pg_temp.as_abd_actor(who text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', (select claims from abd_actor a where a.who = as_abd_actor.who), true);
end;
$$;
grant execute on function pg_temp.as_abd_actor(text) to public;

insert into public.accounts (id, space_id, name, kind, classification, currency) values
  ('aaaaaaaa-3000-4000-8000-000000000001', (select space_id from abd_actor where who = 'owner'), 'Owner Asset', 'checking', 'asset', 'GBP'),
  ('aaaaaaaa-3000-4000-8000-000000000002', (select space_id from abd_actor where who = 'owner'), 'Owner Liability', 'credit_card', 'liability', 'GBP'),
  ('aaaaaaaa-3000-4000-8000-000000000003', (select space_id from abd_actor where who = 'owner'), 'Owner Unknown', 'checking', 'asset', 'XXX'),
  ('bbbbbbbb-3000-4000-8000-000000000001', (select space_id from abd_actor where who = 'other'), 'Other Asset', 'checking', 'asset', 'GBP');

delete from realtime.messages where topic in (select topic from abd_actor);

select pg_temp.as_abd_actor('owner');
set local role authenticated;
select lives_ok(
  $$ insert into public.account_balances_daily (space_id, account_id, date, balance_minor, holdings_minor, currency, source)
     select space_id, 'aaaaaaaa-3000-4000-8000-000000000001', date '2026-10-01', 120000, null, 'GBP', 'provider'
     from abd_actor where who = 'owner' $$,
  'space_isolation_account_balances_daily: owner inserts Daily balance with holdings_minor null'
);
select is(
  (select count(*)::int from public.account_balances_daily where account_id = 'aaaaaaaa-3000-4000-8000-000000000001'),
  1, 'space_isolation_account_balances_daily: owner reads their own Daily balance (positive control)'
);
select throws_ok(
  $$ insert into public.account_balances_daily (space_id, account_id, date, balance_minor, currency, source)
     select space_id, 'bbbbbbbb-3000-4000-8000-000000000001', date '2026-10-01', 100, 'GBP', 'provider'
     from abd_actor where who = 'other' $$,
  '42501', null, 'space_isolation_account_balances_daily: owner cannot insert into another User''s Space'
);
select results_eq(
  $$ select m.topic,
            m.payload ->> 'table',
            m.payload ->> 'operation',
            coalesce(m.payload -> 'record' ->> 'account_id', m.payload -> 'old_record' ->> 'account_id'),
            coalesce(m.payload -> 'record' ->> 'date', m.payload -> 'old_record' ->> 'date')
     from realtime.messages m
     where m.topic = (select topic from abd_actor where who = 'owner')
       and m.payload ->> 'table' = 'account_balances_daily'
       and coalesce(m.payload -> 'record' ->> 'account_id', m.payload -> 'old_record' ->> 'account_id') = 'aaaaaaaa-3000-4000-8000-000000000001' $$,
  $$ values (
       (select topic from abd_actor where who = 'owner'),
       'account_balances_daily',
       'INSERT',
       'aaaaaaaa-3000-4000-8000-000000000001',
       '2026-10-01'
     ) $$,
  'Realtime: account_balances_daily INSERT reaches owner''s topic with table, operation and key'
);
insert into public.account_balances_daily (space_id, account_id, date, balance_minor, currency, source)
select space_id, 'aaaaaaaa-3000-4000-8000-000000000001', date '2026-10-09', 1000, 'GBP', 'provider'
from abd_actor where who = 'owner';
update public.account_balances_daily set balance_minor = 125000
where account_id = 'aaaaaaaa-3000-4000-8000-000000000001' and date = date '2026-10-09';
select is(
  (select balance_minor from public.account_balances_daily
   where account_id = 'aaaaaaaa-3000-4000-8000-000000000001' and date = date '2026-10-09'),
  125000::bigint, 'space_isolation_account_balances_daily: owner updates their own Daily balance (positive control)'
);
select throws_ok(
  $$ update public.account_balances_daily
     set space_id = (select space_id from abd_actor where who = 'other'),
         account_id = 'bbbbbbbb-3000-4000-8000-000000000001'
     where account_id = 'aaaaaaaa-3000-4000-8000-000000000001' and date = date '2026-10-09' $$,
  '42501', null, 'space_isolation_account_balances_daily: owner cannot move a Daily balance to another User''s Space'
);
delete from public.account_balances_daily
where account_id = 'aaaaaaaa-3000-4000-8000-000000000001' and date = date '2026-10-09';
select is(
  (select count(*)::int from public.account_balances_daily
   where account_id = 'aaaaaaaa-3000-4000-8000-000000000001' and date = date '2026-10-09'),
  0, 'space_isolation_account_balances_daily: owner deletes their own Daily balance (positive control)'
);
reset role;

select pg_temp.as_abd_actor('other');
set local role authenticated;
insert into public.account_balances_daily (space_id, account_id, date, balance_minor, currency, source)
select space_id, 'bbbbbbbb-3000-4000-8000-000000000001', date '2026-10-01', 5000, 'GBP', 'provider'
from abd_actor where who = 'other';
select is(
  (select count(*)::int from public.account_balances_daily where account_id = 'bbbbbbbb-3000-4000-8000-000000000001'),
  1, 'space_isolation_account_balances_daily: other User reads their own row (positive control)'
);
select is(
  (select count(*)::int from public.account_balances_daily where account_id = 'aaaaaaaa-3000-4000-8000-000000000001'),
  0, 'space_isolation_account_balances_daily: other User reads none of owner''s rows'
);
update public.account_balances_daily set balance_minor = 0
where account_id = 'aaaaaaaa-3000-4000-8000-000000000001' and date = date '2026-10-01';
delete from public.account_balances_daily
where account_id = 'aaaaaaaa-3000-4000-8000-000000000001' and date = date '2026-10-01';
select is(
  (select count(*)::int from realtime.messages where topic = (select topic from abd_actor where who = 'owner')),
  0, 'Realtime: other User sees no broadcast on owner''s topic'
);
reset role;

select is(
  (select balance_minor from public.account_balances_daily
   where account_id = 'aaaaaaaa-3000-4000-8000-000000000001' and date = date '2026-10-01'),
  120000::bigint, 'space_isolation_account_balances_daily: other User UPDATE and DELETE leave owner''s row unchanged'
);

select throws_ok(
  $$ insert into public.account_balances_daily (space_id, account_id, date, balance_minor, currency, source)
     select space_id, 'aaaaaaaa-3000-4000-8000-000000000001', date '2026-10-01', 120000, 'GBP', 'derived'
     from abd_actor where who = 'owner' $$,
  '23505', null, 'a second Daily balance for the same Account and date fails 23505'
);
select throws_ok(
  $$ insert into public.account_balances_daily (space_id, account_id, date, balance_minor, currency, source)
     select space_id, 'aaaaaaaa-3000-4000-8000-000000000001', date '2026-10-02', 120000, 'USD', 'provider'
     from abd_actor where who = 'owner' $$,
  '23503', null, 'I12_account_identity_and_currency: Daily balance in another currency than its Account fails 23503'
);
select fk_ok(
  'public', 'account_balances_daily', 'currency',
  'public', 'currencies', 'code',
  'account_balances_daily.currency references public.currencies(code) directly'
);
select throws_ok(
  $$ insert into public.account_balances_daily (space_id, account_id, date, balance_minor, currency, source)
     select space_id, 'aaaaaaaa-3000-4000-8000-000000000001', date '2026-10-02', 120000, 'ZZZ', 'provider'
     from abd_actor where who = 'owner' $$,
  '23503', null, 'Daily balance refuses a currency not in currencies (23503)'
);
select throws_ok(
  $$ insert into public.account_balances_daily (space_id, account_id, date, balance_minor, currency, source)
     select space_id, 'aaaaaaaa-3000-4000-8000-000000000003', date '2026-10-02', 120000, 'XXX', 'provider'
     from abd_actor where who = 'owner' $$,
  '23514', null, 'Daily balance refuses currency XXX (23514)'
);
select throws_ok(
  $$ insert into public.account_balances_daily (space_id, account_id, date, balance_minor, currency, source)
     select space_id, 'bbbbbbbb-3000-4000-8000-000000000001', date '2026-10-02', 100, 'GBP', 'provider'
     from abd_actor where who = 'owner' $$,
  '23503', null, 'Daily balance naming another Space''s Account fails 23503'
);
select throws_ok(
  $$ insert into public.account_balances_daily (space_id, account_id, date, balance_minor, currency, source)
     select space_id, 'aaaaaaaa-3000-4000-8000-000000000001', date '2026-10-02', 100, 'GBP', 'imported'
     from abd_actor where who = 'owner' $$,
  '23514', null, 'Daily balance refuses source outside its 5 values (23514)'
);
select lives_ok(
  $$ insert into public.account_balances_daily (space_id, account_id, date, balance_minor, holdings_minor, currency, source)
     select (select space_id from abd_actor where who = 'owner'), 'aaaaaaaa-3000-4000-8000-000000000001', v.d, v.bal, v.h, 'GBP', v.s
     from (values
       (date '2026-10-02', -300, null, 'derived'),
       (date '2026-10-03', 1000, 500, 'reverse_derived'),
       (date '2026-10-04', 2000, null, 'valuation'),
       (date '2026-10-05', 3000, null, 'adjustment')
     ) v(d, bal, h, s) $$,
  'Daily balance accepts all 5 source values and negative asset balance'
);
select lives_ok(
  $$ insert into public.account_balances_daily (space_id, account_id, date, balance_minor, currency, source) values
       ((select space_id from abd_actor where who = 'owner'), 'aaaaaaaa-3000-4000-8000-000000000002', date '2026-10-01', 50000, 'GBP', 'provider'),
       ((select space_id from abd_actor where who = 'owner'), 'aaaaaaaa-3000-4000-8000-000000000002', date '2026-10-02', -1200, 'GBP', 'provider') $$,
  'I7_balance_roll_forward: liability Daily balance accepts positive (owed) and negative (in credit)'
);

set local role sumdoor_service;
select lives_ok(
  $$ insert into public.account_balances_daily (space_id, account_id, date, balance_minor, currency, source)
     select space_id, 'aaaaaaaa-3000-4000-8000-000000000001', date '2026-10-10', 100, 'GBP', 'provider' from abd_actor where who = 'owner';
     update public.account_balances_daily set balance_minor = 200 where account_id = 'aaaaaaaa-3000-4000-8000-000000000001' and date = date '2026-10-10';
     delete from public.account_balances_daily where account_id = 'aaaaaaaa-3000-4000-8000-000000000001' and date = date '2026-10-10' $$,
  'sumdoor_service holds SELECT, INSERT, UPDATE and DELETE on account_balances_daily'
);
reset role;

set local role sumdoor_jobs;
select lives_ok(
  $$ insert into public.account_balances_daily (space_id, account_id, date, balance_minor, currency, source)
     select space_id, 'aaaaaaaa-3000-4000-8000-000000000001', date '2026-10-11', 100, 'GBP', 'provider' from abd_actor where who = 'owner';
     update public.account_balances_daily set balance_minor = 200 where account_id = 'aaaaaaaa-3000-4000-8000-000000000001' and date = date '2026-10-11';
     delete from public.account_balances_daily where account_id = 'aaaaaaaa-3000-4000-8000-000000000001' and date = date '2026-10-11' $$,
  'sumdoor_jobs holds SELECT, INSERT, UPDATE and DELETE on account_balances_daily'
);
select throws_ok(
  $$ insert into public.account_balances_daily (space_id, account_id, date, balance_minor, currency, source)
     select space_id, 'aaaaaaaa-3000-4000-8000-000000000001', date '2026-10-11', 100, 'USD', 'provider' from abd_actor where who = 'owner' $$,
  '23503', null, 'I12_account_identity_and_currency: sumdoor_jobs cannot store a Daily balance in another currency than its Account (23503)'
);
reset role;

select is(
  (select array_agg(r || ':' || p order by r, p)
   from unnest(array['anon','authenticated','sumdoor_api','sumdoor_service','sumdoor_jobs']) r,
        unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p
   where has_table_privilege(r, 'public.account_balances_daily', p)),
  (select array_agg(r || ':' || p order by r, p)
   from unnest(array['authenticated','sumdoor_jobs','sumdoor_service']) r,
        unnest(array['DELETE','INSERT','SELECT','UPDATE']) p),
  'account_balances_daily grants: DML to authenticated, sumdoor_jobs and sumdoor_service, nothing to anon or sumdoor_api'
);

set local role anon;
select throws_ok('select * from public.account_balances_daily', '42501', null, 'anon is refused on account_balances_daily');
reset role;

set local role sumdoor_api;
select throws_ok('select * from public.account_balances_daily', '42501', null, 'sumdoor_api without role switch is refused on account_balances_daily');
reset role;

select * from finish();
rollback;
