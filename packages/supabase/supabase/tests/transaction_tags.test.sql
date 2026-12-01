-- Context: Ledger · Block: B07/S3 · Band: 10–17
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
grant usage on schema extensions to sumdoor_api;
grant sumdoor_api, sumdoor_service, sumdoor_jobs to postgres with set true, inherit false;

select plan(27);

select has_table('public', 'transaction_tags', 'public.transaction_tags exists');
select columns_are(
  'public', 'transaction_tags',
  array['space_id', 'transaction_id', 'tag_id'],
  'transaction_tags has the exact 3 columns of its contract (no id or timestamps)'
);
select col_is_pk(
  'public', 'transaction_tags',
  array['space_id', 'transaction_id', 'tag_id'],
  'transaction_tags primary key is (space_id, transaction_id, tag_id)'
);
select ok(
  (select relrowsecurity and relforcerowsecurity from pg_class where oid = 'public.transaction_tags'::regclass),
  'transaction_tags enables and forces row level security'
);

select results_eq(
  $$ select a.attname::text collate "default", col_description('public.transaction_tags'::regclass, a.attnum)
     from pg_attribute a
     where a.attrelid = 'public.transaction_tags'::regclass and a.attnum > 0 and not a.attisdropped
     order by a.attnum $$,
  $$ values
    ('space_id', 'the Space that owns the row; the RLS key'),
    ('transaction_id', 'the tagged Transaction'),
    ('tag_id', 'the Tag on it')
  $$,
  'transaction_tags: every column comment matches its contract purpose word for word'
);

select is(
  substring(obj_description('public.transaction_tags'::regclass, 'pg_class') from 'retention: (\{.*\})\s*$')::jsonb,
  '{"rules":[{"keep":"space_life","action":"delete"}],"export":true}'::jsonb,
  'transaction_tags carries the space_life exportable retention clause'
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

select ok(pg_temp.index_leads_with('public.transaction_tags', array['space_id', 'transaction_id']),
  'transaction_tags has a non-partial index led by (space_id, transaction_id)');
select ok(pg_temp.index_leads_with('public.transaction_tags', array['space_id', 'tag_id']),
  'transaction_tags has a non-partial index led by (space_id, tag_id)');

create function pg_temp.holdings(tbl regclass) returns text[] language sql as $$
  select coalesce(array_agg(r || ':' || p order by r, p), '{}')
  from unnest(array['anon','authenticated','sumdoor_api','sumdoor_service','sumdoor_jobs']) r,
       unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p
  where case when p in ('SELECT', 'INSERT', 'UPDATE', 'REFERENCES')
             then has_any_column_privilege(r, tbl, p)
             else has_table_privilege(r, tbl, p) end
$$;

select is(
  pg_temp.holdings('public.transaction_tags'),
  array[
    'authenticated:DELETE', 'authenticated:INSERT', 'authenticated:SELECT', 'authenticated:UPDATE',
    'sumdoor_jobs:DELETE', 'sumdoor_jobs:INSERT', 'sumdoor_jobs:SELECT', 'sumdoor_jobs:UPDATE',
    'sumdoor_service:DELETE', 'sumdoor_service:INSERT', 'sumdoor_service:SELECT', 'sumdoor_service:UPDATE'
  ],
  'transaction_tags grants SELECT, INSERT, UPDATE and DELETE to authenticated, sumdoor_service and sumdoor_jobs only'
);

insert into auth.users (id, email) values
  ('51111111-1111-4111-8111-111111111111', 'txntags-a@test.sumdoor.localhost'),
  ('52222222-2222-4222-8222-222222222222', 'txntags-b@test.sumdoor.localhost');

create temporary table p on commit drop as
  select case s.owner_id when '51111111-1111-4111-8111-111111111111' then 'a' else 'b' end as who,
         s.owner_id as user_id, s.id as space_id, 'space:' || s.id::text as topic,
         json_build_object('sub', s.owner_id, 'role', 'authenticated', 'aal', 'aal1')::text as claims
  from public.spaces s
  where s.owner_id in ('51111111-1111-4111-8111-111111111111', '52222222-2222-4222-8222-222222222222');
grant select on p to public;

insert into public.accounts (id, space_id, name, kind, classification, currency)
select '5a111111-1111-4111-8111-111111111111', space_id, 'A GBP', 'checking', 'asset', 'GBP' from p where who = 'a';
insert into public.accounts (id, space_id, name, kind, classification, currency)
select '5b111111-1111-4111-8111-111111111111', space_id, 'B GBP', 'checking', 'asset', 'GBP' from p where who = 'b';

insert into public.transactions (id, space_id, account_id, booked_date, amount_minor, currency, status)
select '51000000-0000-4000-8000-000000000001', space_id, '5a111111-1111-4111-8111-111111111111', '2026-10-01', -1000, 'GBP', 'posted' from p where who = 'a';
insert into public.transactions (id, space_id, account_id, booked_date, amount_minor, currency, status)
select '52000000-0000-4000-8000-000000000001', space_id, '5b111111-1111-4111-8111-111111111111', '2026-10-01', -1000, 'GBP', 'posted' from p where who = 'b';

insert into public.tags (id, space_id, name)
select '53000000-0000-4000-8000-000000000001', space_id, 'Work' from p where who = 'a';
insert into public.tags (id, space_id, name)
select '54000000-0000-4000-8000-000000000001', space_id, 'Work' from p where who = 'b';

select lives_ok(
  $$ insert into public.transaction_tags (space_id, transaction_id, tag_id)
     select space_id, '51000000-0000-4000-8000-000000000001', '53000000-0000-4000-8000-000000000001' from p where who = 'a' $$,
  'a same-Space Transaction and Tag pair lands'
);
select throws_ok(
  $$ insert into public.transaction_tags (space_id, transaction_id, tag_id)
     select space_id, '51000000-0000-4000-8000-000000000001', '53000000-0000-4000-8000-000000000001' from p where who = 'a' $$,
  '23505', null,
  'duplicate (space_id, transaction_id, tag_id) fails 23505'
);
select throws_ok(
  $$ insert into public.transaction_tags (space_id, transaction_id, tag_id)
     select space_id, '52000000-0000-4000-8000-000000000001', '53000000-0000-4000-8000-000000000001' from p where who = 'a' $$,
  '23503', null,
  'transaction_tags refuses another Space Transaction (23503)'
);
select throws_ok(
  $$ insert into public.transaction_tags (space_id, transaction_id, tag_id)
     select space_id, '51000000-0000-4000-8000-000000000001', '54000000-0000-4000-8000-000000000001' from p where who = 'a' $$,
  '23503', null,
  'transaction_tags refuses another Space Tag (23503)'
);
select throws_ok(
  $$ delete from public.tags where id = '53000000-0000-4000-8000-000000000001' $$,
  '23503', null,
  'deleting a Tag attached to a Transaction is refused (ON DELETE NO ACTION, 23503)'
);

insert into public.transaction_tags (space_id, transaction_id, tag_id)
select space_id, '52000000-0000-4000-8000-000000000001', '54000000-0000-4000-8000-000000000001' from p where who = 'b';

select set_config('request.jwt.claims', (select claims from p where who = 'a'), true);
set local role authenticated;
select is(
  (select count(*)::int from public.transaction_tags where transaction_id = '51000000-0000-4000-8000-000000000001'),
  1,
  'space_isolation_transaction_tags: owner reads own row (positive control)'
);
select is(
  (select count(*)::int from public.transaction_tags where transaction_id = '52000000-0000-4000-8000-000000000001'),
  0,
  'space_isolation_transaction_tags: owner reads 0 of other Space rows'
);
reset role;

select set_config('request.jwt.claims', (select claims from p where who = 'b'), true);
set local role authenticated;
select is(
  (select count(*)::int from public.transaction_tags where transaction_id = '51000000-0000-4000-8000-000000000001'),
  0,
  'space_isolation_transaction_tags: other User reads 0 of owner rows'
);
select is(
  (select count(*)::int from public.transaction_tags where transaction_id = '52000000-0000-4000-8000-000000000001'),
  1,
  'space_isolation_transaction_tags: other User reads own row (positive control)'
);
select throws_ok(
  $$ insert into public.transaction_tags (space_id, transaction_id, tag_id)
     select space_id, '51000000-0000-4000-8000-000000000001', '53000000-0000-4000-8000-000000000001' from p where who = 'a' $$,
  '42501', null,
  'space_isolation_transaction_tags: other User cannot insert into owner Space'
);
delete from public.transaction_tags where transaction_id = '51000000-0000-4000-8000-000000000001';
reset role;

select is(
  (select count(*)::int from public.transaction_tags where transaction_id = '51000000-0000-4000-8000-000000000001'),
  1,
  'space_isolation_transaction_tags: other User delete left owner row intact'
);

set local role anon;
select throws_ok('select count(*) from public.transaction_tags', '42501', null,
  'space_isolation_transaction_tags: anon cannot read transaction_tags');
reset role;

select set_config('request.jwt.claims', (select claims from p where who = 'a'), true);
set local role authenticated;
select ok(
  exists (
    select 1 from realtime.messages m
    where m.topic = (select topic from p where who = 'a')
      and m.payload ->> 'table' = 'transaction_tags'
      and m.payload ->> 'operation' = 'INSERT'
      and (m.payload -> 'record' ->> 'transaction_id') = '51000000-0000-4000-8000-000000000001'
      and (m.payload -> 'record' ->> 'tag_id') = '53000000-0000-4000-8000-000000000001'
  ),
  'transaction_tags broadcast reaches owner topic with table, operation and key'
);
select is(
  (select count(*)::int from realtime.messages m
   where m.topic = (select topic from p where who = 'b')
     and m.payload ->> 'table' = 'transaction_tags'),
  0,
  'transaction_tags broadcast for Space B is invisible to Space A'
);
reset role;

select set_config('request.jwt.claims', (select claims from p where who = 'b'), true);
set local role authenticated;
select ok(
  exists (
    select 1 from realtime.messages m
    where m.topic = (select topic from p where who = 'b')
      and m.payload ->> 'table' = 'transaction_tags'
      and m.payload ->> 'operation' = 'INSERT'
      and (m.payload -> 'record' ->> 'transaction_id') = '52000000-0000-4000-8000-000000000001'
      and (m.payload -> 'record' ->> 'tag_id') = '54000000-0000-4000-8000-000000000001'
  ),
  'transaction_tags broadcast reaches Space B owner topic (positive control)'
);
select is(
  (select count(*)::int from realtime.messages m
   where m.topic = (select topic from p where who = 'a')
     and m.payload ->> 'table' = 'transaction_tags'),
  0,
  'transaction_tags broadcast for Space A is invisible to Space B'
);
reset role;

delete from auth.users where id = '51111111-1111-4111-8111-111111111111';
select is(
  (select count(*)::int from public.transaction_tags where transaction_id = '51000000-0000-4000-8000-000000000001'),
  0,
  'Space cascade removes transaction_tags for Space A'
);
select is(
  (select count(*)::int from public.transaction_tags where transaction_id = '52000000-0000-4000-8000-000000000001'),
  1,
  'Space cascade leaves Space B transaction_tags intact (positive control)'
);

select * from finish();
rollback;
