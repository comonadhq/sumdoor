-- Context: Ledger · Block: B07/S1 · Band: 10–17
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
grant usage on schema extensions to sumdoor_api;
grant sumdoor_api, sumdoor_service, sumdoor_jobs to postgres with set true, inherit false;

select plan(31);

select has_table('public', 'valuations', 'public.valuations exists');
select columns_are(
  'public', 'valuations',
  array['space_id', 'account_id', 'date', 'value_minor', 'currency', 'kind', 'note'],
  'valuations has the exact 7 columns of its contract (id, base_* and timestamps omitted)'
);
select col_is_pk(
  'public', 'valuations',
  array['space_id', 'account_id', 'date'],
  'valuations primary key is (space_id, account_id, date)'
);
select results_eq(
  $$ select indexname::text collate "default", indexdef from pg_indexes
     where schemaname = 'public' and tablename = 'valuations' and indexname = 'valuations_pkey' $$,
  $$ values ('valuations_pkey', 'CREATE UNIQUE INDEX valuations_pkey ON public.valuations USING btree (space_id, account_id, date)') $$,
  'valuations_pkey leads with (space_id, account_id, date)'
);
select ok(
  (select relrowsecurity and relforcerowsecurity from pg_class where oid = 'public.valuations'::regclass),
  'valuations enables and forces row level security'
);
select results_eq(
  $$ select a.attname::text collate "default", col_description('public.valuations'::regclass, a.attnum)
     from pg_attribute a
     where a.attrelid = 'public.valuations'::regclass and a.attnum > 0 and not a.attisdropped
     order by a.attnum $$,
  $$ values
    ('space_id', 'the Space that owns the row; the RLS key'),
    ('account_id', 'the Account the anchor values'),
    ('date', 'the day the value holds for'),
    ('value_minor', 'the value of the Account on that day, in minor units of its currency'),
    ('currency', 'the currency of value_minor, the Account currency'),
    ('kind', 'what the anchor is: an opening anchor, a current anchor or a reconciliation'),
    ('note', 'the note the User wrote with the anchor')
  $$,
  'valuations: every column comment matches its contract purpose word for word'
);

insert into auth.users (id, email) values
  ('11111111-1111-4111-8111-111111111111', 'val-owner@test.sumdoor.localhost'),
  ('22222222-2222-4222-8222-222222222222', 'val-other@test.sumdoor.localhost');

create temporary table val_actor on commit drop as
  select case s.owner_id when '11111111-1111-4111-8111-111111111111' then 'owner' else 'other' end as who,
         s.id as space_id,
         'space:' || s.id::text as topic,
         json_build_object('sub', s.owner_id, 'role', 'authenticated')::text as claims
  from public.spaces s
  where s.owner_id in ('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222');
grant select on val_actor to public;

create function pg_temp.as_val_actor(who text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', (select claims from val_actor a where a.who = as_val_actor.who), true);
end;
$$;
grant execute on function pg_temp.as_val_actor(text) to public;

insert into public.accounts (id, space_id, name, kind, classification, currency) values
  ('aaaaaaaa-4000-4000-8000-000000000001', (select space_id from val_actor where who = 'owner'), 'Owner Property', 'property', 'asset', 'GBP'),
  ('aaaaaaaa-4000-4000-8000-000000000002', (select space_id from val_actor where who = 'owner'), 'Owner Unknown', 'property', 'asset', 'XXX'),
  ('bbbbbbbb-4000-4000-8000-000000000001', (select space_id from val_actor where who = 'other'), 'Other Property', 'property', 'asset', 'GBP');

delete from realtime.messages where topic in (select topic from val_actor);

select pg_temp.as_val_actor('owner');
set local role authenticated;
select lives_ok(
  $$ insert into public.valuations (space_id, account_id, date, value_minor, currency, kind, note)
     select space_id, 'aaaaaaaa-4000-4000-8000-000000000001', date '2026-10-01', 42500000, 'GBP', 'opening_anchor', null
     from val_actor where who = 'owner' $$,
  'space_isolation_valuations: owner inserts Valuation with note null'
);
select is(
  (select count(*)::int from public.valuations where account_id = 'aaaaaaaa-4000-4000-8000-000000000001'),
  1, 'space_isolation_valuations: owner reads their own Valuation (positive control)'
);
select throws_ok(
  $$ insert into public.valuations (space_id, account_id, date, value_minor, currency, kind)
     select space_id, 'bbbbbbbb-4000-4000-8000-000000000001', date '2026-10-01', 100, 'GBP', 'reconciliation'
     from val_actor where who = 'other' $$,
  '42501', null, 'space_isolation_valuations: owner cannot insert into another User''s Space'
);
select results_eq(
  $$ select m.topic,
            m.payload ->> 'table',
            m.payload ->> 'operation',
            coalesce(m.payload -> 'record' ->> 'account_id', m.payload -> 'old_record' ->> 'account_id'),
            coalesce(m.payload -> 'record' ->> 'date', m.payload -> 'old_record' ->> 'date')
     from realtime.messages m
     where m.topic = (select topic from val_actor where who = 'owner')
       and m.payload ->> 'table' = 'valuations'
       and coalesce(m.payload -> 'record' ->> 'account_id', m.payload -> 'old_record' ->> 'account_id') = 'aaaaaaaa-4000-4000-8000-000000000001' $$,
  $$ values (
       (select topic from val_actor where who = 'owner'),
       'valuations',
       'INSERT',
       'aaaaaaaa-4000-4000-8000-000000000001',
       '2026-10-01'
     ) $$,
  'Realtime: Valuation INSERT reaches owner''s topic with table, operation and key'
);
insert into public.valuations (space_id, account_id, date, value_minor, currency, kind)
select space_id, 'aaaaaaaa-4000-4000-8000-000000000001', date '2026-10-09', 1000, 'GBP', 'reconciliation'
from val_actor where who = 'owner';
update public.valuations set value_minor = 43000000
where account_id = 'aaaaaaaa-4000-4000-8000-000000000001' and date = date '2026-10-09';
select is(
  (select value_minor from public.valuations
   where account_id = 'aaaaaaaa-4000-4000-8000-000000000001' and date = date '2026-10-09'),
  43000000::bigint, 'space_isolation_valuations: owner updates their own Valuation (positive control)'
);
select throws_ok(
  $$ update public.valuations
     set space_id = (select space_id from val_actor where who = 'other'),
         account_id = 'bbbbbbbb-4000-4000-8000-000000000001'
     where account_id = 'aaaaaaaa-4000-4000-8000-000000000001' and date = date '2026-10-09' $$,
  '42501', null, 'space_isolation_valuations: owner cannot move a Valuation to another User''s Space'
);
delete from public.valuations
where account_id = 'aaaaaaaa-4000-4000-8000-000000000001' and date = date '2026-10-09';
select is(
  (select count(*)::int from public.valuations
   where account_id = 'aaaaaaaa-4000-4000-8000-000000000001' and date = date '2026-10-09'),
  0, 'space_isolation_valuations: owner deletes their own Valuation (positive control)'
);
reset role;

select pg_temp.as_val_actor('other');
set local role authenticated;
insert into public.valuations (space_id, account_id, date, value_minor, currency, kind)
select space_id, 'bbbbbbbb-4000-4000-8000-000000000001', date '2026-10-01', 10000000, 'GBP', 'current_anchor'
from val_actor where who = 'other';
select is(
  (select count(*)::int from public.valuations where account_id = 'bbbbbbbb-4000-4000-8000-000000000001'),
  1, 'space_isolation_valuations: other User reads their own Valuation (positive control)'
);
select is(
  (select count(*)::int from public.valuations where account_id = 'aaaaaaaa-4000-4000-8000-000000000001'),
  0, 'space_isolation_valuations: other User reads none of owner''s Valuations'
);
update public.valuations set value_minor = 0
where account_id = 'aaaaaaaa-4000-4000-8000-000000000001' and date = date '2026-10-01';
delete from public.valuations
where account_id = 'aaaaaaaa-4000-4000-8000-000000000001' and date = date '2026-10-01';
select is(
  (select count(*)::int from realtime.messages where topic = (select topic from val_actor where who = 'owner')),
  0, 'Realtime: other User sees no broadcast on owner''s topic'
);
reset role;

select is(
  (select value_minor from public.valuations
   where account_id = 'aaaaaaaa-4000-4000-8000-000000000001' and date = date '2026-10-01'),
  42500000::bigint, 'space_isolation_valuations: other User UPDATE and DELETE leave owner''s Valuation unchanged'
);

select throws_ok(
  $$ insert into public.valuations (space_id, account_id, date, value_minor, currency, kind)
     select space_id, 'aaaaaaaa-4000-4000-8000-000000000001', date '2026-10-01', 42500000, 'GBP', 'reconciliation'
     from val_actor where who = 'owner' $$,
  '23505', null, 'a second Valuation for the same Account and date fails 23505'
);
select throws_ok(
  $$ insert into public.valuations (space_id, account_id, date, value_minor, currency, kind)
     select space_id, 'aaaaaaaa-4000-4000-8000-000000000001', date '2026-10-02', 42500000, 'USD', 'current_anchor'
     from val_actor where who = 'owner' $$,
  '23503', null, 'I12_account_identity_and_currency: Valuation in another currency than its Account fails 23503'
);
select fk_ok(
  'public', 'valuations', 'currency',
  'public', 'currencies', 'code',
  'valuations.currency references public.currencies(code) directly'
);
select throws_ok(
  $$ insert into public.valuations (space_id, account_id, date, value_minor, currency, kind)
     select space_id, 'aaaaaaaa-4000-4000-8000-000000000001', date '2026-10-02', 42500000, 'ZZZ', 'current_anchor'
     from val_actor where who = 'owner' $$,
  '23503', null, 'Valuation refuses a currency not in currencies (23503)'
);
select throws_ok(
  $$ insert into public.valuations (space_id, account_id, date, value_minor, currency, kind)
     select space_id, 'aaaaaaaa-4000-4000-8000-000000000002', date '2026-10-02', 42500000, 'XXX', 'current_anchor'
     from val_actor where who = 'owner' $$,
  '23514', null, 'Valuation refuses currency XXX (23514)'
);
select throws_ok(
  $$ insert into public.valuations (space_id, account_id, date, value_minor, currency, kind)
     select space_id, 'bbbbbbbb-4000-4000-8000-000000000001', date '2026-10-02', 100, 'GBP', 'current_anchor'
     from val_actor where who = 'owner' $$,
  '23503', null, 'Valuation naming another Space''s Account fails 23503'
);
select throws_ok(
  $$ insert into public.valuations (space_id, account_id, date, value_minor, currency, kind)
     select space_id, 'aaaaaaaa-4000-4000-8000-000000000001', date '2026-10-02', 100, 'GBP', 'estimate'
     from val_actor where who = 'owner' $$,
  '23514', null, 'Valuation refuses kind outside its 3 values (23514)'
);
select lives_ok(
  $$ insert into public.valuations (space_id, account_id, date, value_minor, currency, kind, note) values
       ((select space_id from val_actor where who = 'owner'), 'aaaaaaaa-4000-4000-8000-000000000001', date '2026-10-02', 42600000, 'GBP', 'reconciliation', 'Statement'),
       ((select space_id from val_actor where who = 'owner'), 'aaaaaaaa-4000-4000-8000-000000000001', date '2026-10-03', 42700000, 'GBP', 'current_anchor', null) $$,
  'Valuation accepts reconciliation and current_anchor with or without note'
);

set local role sumdoor_service;
select lives_ok(
  $$ insert into public.valuations (space_id, account_id, date, value_minor, currency, kind)
     select space_id, 'aaaaaaaa-4000-4000-8000-000000000001', date '2026-10-10', 100, 'GBP', 'reconciliation' from val_actor where who = 'owner';
     update public.valuations set value_minor = 200 where account_id = 'aaaaaaaa-4000-4000-8000-000000000001' and date = date '2026-10-10';
     delete from public.valuations where account_id = 'aaaaaaaa-4000-4000-8000-000000000001' and date = date '2026-10-10' $$,
  'sumdoor_service holds SELECT, INSERT, UPDATE and DELETE on valuations'
);
reset role;

set local role sumdoor_jobs;
select lives_ok(
  $$ insert into public.valuations (space_id, account_id, date, value_minor, currency, kind)
     select space_id, 'aaaaaaaa-4000-4000-8000-000000000001', date '2026-10-11', 100, 'GBP', 'reconciliation' from val_actor where who = 'owner';
     update public.valuations set value_minor = 200 where account_id = 'aaaaaaaa-4000-4000-8000-000000000001' and date = date '2026-10-11';
     delete from public.valuations where account_id = 'aaaaaaaa-4000-4000-8000-000000000001' and date = date '2026-10-11' $$,
  'sumdoor_jobs holds SELECT, INSERT, UPDATE and DELETE on valuations'
);
select throws_ok(
  $$ insert into public.valuations (space_id, account_id, date, value_minor, currency, kind)
     select space_id, 'aaaaaaaa-4000-4000-8000-000000000001', date '2026-10-11', 100, 'USD', 'reconciliation' from val_actor where who = 'owner' $$,
  '23503', null, 'I12_account_identity_and_currency: sumdoor_jobs cannot store a Valuation in another currency than its Account (23503)'
);
reset role;

select is(
  (select array_agg(r || ':' || p order by r, p)
   from unnest(array['anon','authenticated','sumdoor_api','sumdoor_service','sumdoor_jobs']) r,
        unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p
   where has_table_privilege(r, 'public.valuations', p)),
  (select array_agg(r || ':' || p order by r, p)
   from unnest(array['authenticated','sumdoor_jobs','sumdoor_service']) r,
        unnest(array['DELETE','INSERT','SELECT','UPDATE']) p),
  'valuations grants: DML to authenticated, sumdoor_jobs and sumdoor_service, nothing to anon or sumdoor_api'
);

set local role anon;
select throws_ok('select * from public.valuations', '42501', null, 'anon is refused on valuations');
reset role;

set local role sumdoor_api;
select throws_ok('select * from public.valuations', '42501', null, 'sumdoor_api without role switch is refused on valuations');
reset role;

select * from finish();
rollback;
