-- Context: Ledger · Block: B07/S1 · Band: 10–17
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
grant usage on schema extensions to sumdoor_api;
grant sumdoor_api, sumdoor_service, sumdoor_jobs to postgres with set true, inherit false;

select plan(27);

select has_table('public', 'wallets', 'public.wallets exists');
select columns_are(
  'public', 'wallets',
  array['id', 'space_id', 'name', 'institution_id'],
  'wallets has the exact 4 columns of its contract (sort, created_at and updated_at omitted)'
);
select col_is_pk('public', 'wallets', array['id'], 'wallets primary key is (id)');
select ok(
  (select relrowsecurity and relforcerowsecurity from pg_class where oid = 'public.wallets'::regclass),
  'wallets enables and forces row level security'
);
select results_eq(
  $$ select a.attname::text collate "default", col_description('public.wallets'::regclass, a.attnum)
     from pg_attribute a
     where a.attrelid = 'public.wallets'::regclass and a.attnum > 0 and not a.attisdropped
     order by a.attnum $$,
  $$ values
    ('id', 'the Wallet id that accounts.wallet_id references'),
    ('space_id', 'the Space that owns the row; the RLS key'),
    ('name', 'the name the User sees for the group of sibling Accounts'),
    ('institution_id', 'the Institution whose sibling Accounts the Wallet groups; null while none is set')
  $$,
  'wallets: every column comment matches its contract purpose word for word'
);
select ok(
  exists (
    select 1 from pg_constraint
    where conrelid = 'public.wallets'::regclass
      and conname = 'wallets_space_id_id_key'
      and contype = 'u'
  ),
  'wallets declares unique (space_id, id)'
);
select results_eq(
  $$ select indexname::text collate "default", indexdef from pg_indexes
     where schemaname = 'public' and tablename = 'wallets' and indexname = 'wallets_space_id_id_key' $$,
  $$ values ('wallets_space_id_id_key', 'CREATE UNIQUE INDEX wallets_space_id_id_key ON public.wallets USING btree (space_id, id)') $$,
  'wallets_space_id_id_key leads with (space_id, id)'
);

insert into auth.users (id, email) values
  ('11111111-1111-4111-8111-111111111111', 'wal-owner@test.sumdoor.localhost'),
  ('22222222-2222-4222-8222-222222222222', 'wal-other@test.sumdoor.localhost'),
  ('33333333-3333-4333-8333-333333333333', 'wal-cascade@test.sumdoor.localhost');

create temporary table wal_actor on commit drop as
  select case s.owner_id
           when '11111111-1111-4111-8111-111111111111' then 'owner'
           when '22222222-2222-4222-8222-222222222222' then 'other'
           else 'cascade'
         end as who,
         s.id as space_id,
         'space:' || s.id::text as topic,
         json_build_object('sub', s.owner_id, 'role', 'authenticated')::text as claims
  from public.spaces s
  where s.owner_id in (
    '11111111-1111-4111-8111-111111111111',
    '22222222-2222-4222-8222-222222222222',
    '33333333-3333-4333-8333-333333333333'
  );
grant select on wal_actor to public;

create function pg_temp.as_wal_actor(who text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', (select claims from wal_actor a where a.who = as_wal_actor.who), true);
end;
$$;
grant execute on function pg_temp.as_wal_actor(text) to public;

delete from realtime.messages where topic in (select topic from wal_actor);

select pg_temp.as_wal_actor('owner');
set local role authenticated;
select lives_ok(
  $$ insert into public.wallets (id, space_id, name, institution_id)
     select 'aaaaaaaa-1001-4000-8000-000000000001', space_id, 'Monzo Group', null
     from wal_actor where who = 'owner' $$,
  'space_isolation_wallets: owner inserts a Wallet with institution_id null'
);
select throws_ok(
  $$ insert into public.wallets (space_id, name)
     select space_id, '   ' from wal_actor where who = 'owner' $$,
  '23514', null, 'wallets refuses a space-only blank name'
);
select throws_ok(
  $$ insert into public.wallets (space_id, name)
     select space_id, E'\t\n' from wal_actor where who = 'owner' $$,
  '23514', null, 'wallets refuses a tab/newline blank name'
);
select throws_ok(
  $$ insert into public.wallets (space_id, name)
     select space_id, 'Cross Space' from wal_actor where who = 'other' $$,
  '42501', null, 'space_isolation_wallets: owner cannot insert into another User''s Space'
);
select is(
  (select count(*)::int from public.wallets where id = 'aaaaaaaa-1001-4000-8000-000000000001'),
  1, 'space_isolation_wallets: owner reads their own Wallet (positive control)'
);
select results_eq(
  $$ select m.topic,
            m.payload ->> 'table',
            m.payload ->> 'operation',
            coalesce(m.payload -> 'record' ->> 'id', m.payload -> 'old_record' ->> 'id')
     from realtime.messages m
     where m.topic = (select topic from wal_actor where who = 'owner')
       and m.payload ->> 'table' = 'wallets'
       and coalesce(m.payload -> 'record' ->> 'id', m.payload -> 'old_record' ->> 'id') = 'aaaaaaaa-1001-4000-8000-000000000001' $$,
  $$ values (
       (select topic from wal_actor where who = 'owner'),
       'wallets',
       'INSERT',
       'aaaaaaaa-1001-4000-8000-000000000001'
     ) $$,
  'Realtime: Wallet INSERT reaches the owner''s topic with table, operation and key'
);
insert into public.wallets (id, space_id, name)
select 'aaaaaaaa-1009-4000-8000-000000000009', space_id, 'Disposable' from wal_actor where who = 'owner';
update public.wallets set name = 'Disposable Updated' where id = 'aaaaaaaa-1009-4000-8000-000000000009';
select is(
  (select name from public.wallets where id = 'aaaaaaaa-1009-4000-8000-000000000009'),
  'Disposable Updated', 'space_isolation_wallets: owner updates their own Wallet (positive control)'
);
select throws_ok(
  $$ update public.wallets set space_id = (select space_id from wal_actor where who = 'other')
     where id = 'aaaaaaaa-1009-4000-8000-000000000009' $$,
  '42501', null, 'space_isolation_wallets: owner cannot move a Wallet to another User''s Space'
);
delete from public.wallets where id = 'aaaaaaaa-1009-4000-8000-000000000009';
select is(
  (select count(*)::int from public.wallets where id = 'aaaaaaaa-1009-4000-8000-000000000009'),
  0, 'space_isolation_wallets: owner deletes their own ungrouped Wallet (positive control)'
);
reset role;

select pg_temp.as_wal_actor('other');
set local role authenticated;
insert into public.wallets (id, space_id, name)
select 'bbbbbbbb-1001-4000-8000-000000000001', space_id, 'Other Group'
from wal_actor where who = 'other';
select is(
  (select count(*)::int from public.wallets where id = 'bbbbbbbb-1001-4000-8000-000000000001'),
  1, 'space_isolation_wallets: other User reads their own Wallet (positive control)'
);
select is(
  (select count(*)::int from public.wallets where id = 'aaaaaaaa-1001-4000-8000-000000000001'),
  0, 'space_isolation_wallets: other User reads none of owner''s Wallets'
);
update public.wallets set name = 'Hijacked' where id = 'aaaaaaaa-1001-4000-8000-000000000001';
delete from public.wallets where id = 'aaaaaaaa-1001-4000-8000-000000000001';
select is(
  (select count(*)::int from realtime.messages where topic = (select topic from wal_actor where who = 'owner')),
  0, 'Realtime: other User sees no broadcast on owner''s topic'
);
reset role;

select is(
  (select name from public.wallets where id = 'aaaaaaaa-1001-4000-8000-000000000001'),
  'Monzo Group', 'space_isolation_wallets: other User UPDATE and DELETE leave owner''s Wallet unchanged'
);

insert into public.accounts (id, space_id, wallet_id, name, kind, classification, currency)
select 'aaaaaaaa-2001-4000-8000-000000000001', space_id, 'aaaaaaaa-1001-4000-8000-000000000001', 'Grouped', 'checking', 'asset', 'GBP'
from wal_actor where who = 'owner';
select throws_ok(
  $$ delete from public.wallets where id = 'aaaaaaaa-1001-4000-8000-000000000001' $$,
  '23503', null, 'deleting a Wallet that groups an Account is refused (23503)'
);

set local role sumdoor_service;
select lives_ok(
  $$ insert into public.wallets (id, space_id, name)
     select 'aaaaaaaa-1002-4000-8000-000000000002', space_id, 'Svc Wallet' from wal_actor where who = 'owner';
     update public.wallets set name = 'Svc Wallet 2' where id = 'aaaaaaaa-1002-4000-8000-000000000002';
     delete from public.wallets where id = 'aaaaaaaa-1002-4000-8000-000000000002' $$,
  'sumdoor_service holds SELECT, INSERT, UPDATE and DELETE on wallets'
);
reset role;

set local role sumdoor_jobs;
select lives_ok(
  $$ insert into public.wallets (id, space_id, name)
     select 'aaaaaaaa-1003-4000-8000-000000000003', space_id, 'Jobs Wallet' from wal_actor where who = 'owner';
     update public.wallets set name = 'Jobs Wallet 2' where id = 'aaaaaaaa-1003-4000-8000-000000000003';
     delete from public.wallets where id = 'aaaaaaaa-1003-4000-8000-000000000003' $$,
  'sumdoor_jobs holds SELECT, INSERT, UPDATE and DELETE on wallets'
);
reset role;

select is(
  (select array_agg(r || ':' || p order by r, p)
   from unnest(array['anon','authenticated','sumdoor_api','sumdoor_service','sumdoor_jobs']) r,
        unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p
   where has_table_privilege(r, 'public.wallets', p)),
  (select array_agg(r || ':' || p order by r, p)
   from unnest(array['authenticated','sumdoor_jobs','sumdoor_service']) r,
        unnest(array['DELETE','INSERT','SELECT','UPDATE']) p),
  'wallets grants: DML to authenticated, sumdoor_jobs and sumdoor_service, nothing to anon or sumdoor_api'
);

set local role anon;
select throws_ok('select * from public.wallets', '42501', null, 'anon is refused on wallets');
reset role;

set local role sumdoor_api;
select throws_ok('select * from public.wallets', '42501', null, 'sumdoor_api without role switch is refused on wallets');
reset role;

insert into public.wallets (id, space_id, name)
select 'cccccccc-1001-4000-8000-000000000001', space_id, 'Cascade Wallet'
from wal_actor where who = 'cascade';
delete from auth.users where id = '33333333-3333-4333-8333-333333333333';
select is(
  (select count(*)::int from public.wallets where id = 'cccccccc-1001-4000-8000-000000000001'),
  0, 'deleting the auth user cascades and removes the Space''s Wallets'
);

select * from finish();
rollback;
