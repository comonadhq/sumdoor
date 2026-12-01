-- Context: Ledger · Block: B07/S3 · Band: 10–17
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
grant usage on schema extensions to sumdoor_api;
grant sumdoor_api, sumdoor_service, sumdoor_jobs to postgres with set true, inherit false;

select plan(26);

select has_table('public', 'tags', 'public.tags exists');
select columns_are(
  'public', 'tags',
  array['id', 'space_id', 'name'],
  'tags has the exact 3 columns of its contract (colour and timestamps withheld)'
);
select col_is_pk('public', 'tags', array['id'], 'tags primary key is (id)');
select ok(
  (select relrowsecurity and relforcerowsecurity from pg_class where oid = 'public.tags'::regclass),
  'tags enables and forces row level security'
);

select results_eq(
  $$ select a.attname::text collate "default", col_description('public.tags'::regclass, a.attnum)
     from pg_attribute a
     where a.attrelid = 'public.tags'::regclass and a.attnum > 0 and not a.attisdropped
     order by a.attnum $$,
  $$ values
    ('id', 'the Tag id that transaction_tags references'),
    ('space_id', 'the Space that owns the row; the RLS key'),
    ('name', 'the name of the Tag')
  $$,
  'tags: every column comment matches its contract purpose word for word'
);

select is(
  substring(obj_description('public.tags'::regclass, 'pg_class') from 'retention: (\{.*\})\s*$')::jsonb,
  '{"rules":[{"keep":"space_life","action":"delete"}],"export":true}'::jsonb,
  'tags carries the space_life exportable retention clause'
);

create function pg_temp.holdings(tbl regclass) returns text[] language sql as $$
  select coalesce(array_agg(r || ':' || p order by r, p), '{}')
  from unnest(array['anon','authenticated','sumdoor_api','sumdoor_service','sumdoor_jobs']) r,
       unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p
  where case when p in ('SELECT', 'INSERT', 'UPDATE', 'REFERENCES')
             then has_any_column_privilege(r, tbl, p)
             else has_table_privilege(r, tbl, p) end
$$;

select is(
  pg_temp.holdings('public.tags'),
  array[
    'authenticated:DELETE', 'authenticated:INSERT', 'authenticated:SELECT', 'authenticated:UPDATE',
    'sumdoor_jobs:DELETE', 'sumdoor_jobs:INSERT', 'sumdoor_jobs:SELECT', 'sumdoor_jobs:UPDATE',
    'sumdoor_service:DELETE', 'sumdoor_service:INSERT', 'sumdoor_service:SELECT', 'sumdoor_service:UPDATE'
  ],
  'tags grants SELECT, INSERT, UPDATE and DELETE to authenticated, sumdoor_service and sumdoor_jobs only'
);

insert into auth.users (id, email) values
  ('41111111-1111-4111-8111-111111111111', 'tags-a@test.sumdoor.localhost'),
  ('42222222-2222-4222-8222-222222222222', 'tags-b@test.sumdoor.localhost');

create temporary table p on commit drop as
  select case s.owner_id when '41111111-1111-4111-8111-111111111111' then 'a' else 'b' end as who,
         s.owner_id as user_id, s.id as space_id, 'space:' || s.id::text as topic,
         json_build_object('sub', s.owner_id, 'role', 'authenticated', 'aal', 'aal1')::text as claims
  from public.spaces s
  where s.owner_id in ('41111111-1111-4111-8111-111111111111', '42222222-2222-4222-8222-222222222222');
grant select on p to public;

select lives_ok(
  $$ insert into public.tags (id, space_id, name)
     select '4a000000-0000-4000-8000-000000000001', space_id, 'Travel' from p where who = 'a' $$,
  'a valid Tag lands in Space A'
);
select throws_ok(
  $$ insert into public.tags (space_id, name)
     select space_id, 'travel' from p where who = 'a' $$,
  '23505', null,
  'a second Tag in the same Space differing only in case fails 23505'
);
select throws_ok(
  $$ insert into public.tags (space_id, name)
     select space_id, '  Travel  ' from p where who = 'a' $$,
  '23505', null,
  'a second Tag in the same Space differing only by leading or trailing spaces fails 23505'
);
select throws_ok(
  $$ insert into public.tags (space_id, name)
     select space_id, '   ' from p where who = 'a' $$,
  '23514', null,
  'a blank Tag name fails 23514'
);
select throws_ok(
  $$ insert into public.tags (space_id, name)
     select space_id, '' from p where who = 'a' $$,
  '23514', null,
  'an empty Tag name fails 23514'
);
select lives_ok(
  $$ insert into public.tags (id, space_id, name)
     select '4b000000-0000-4000-8000-000000000001', space_id, 'Travel' from p where who = 'b' $$,
  'the same Tag name lands in another Space'
);

select set_config('request.jwt.claims', (select claims from p where who = 'a'), true);
set local role authenticated;
select is(
  (select count(*)::int from public.tags where id in ('4a000000-0000-4000-8000-000000000001', '4b000000-0000-4000-8000-000000000001')),
  1,
  'space_isolation_tags: owner reads own Tag only (positive control)'
);
select is(
  (select count(*)::int from public.tags where id = '4b000000-0000-4000-8000-000000000001'),
  0,
  'space_isolation_tags: owner reads 0 of other Space Tags'
);
reset role;

select set_config('request.jwt.claims', (select claims from p where who = 'b'), true);
set local role authenticated;
select is(
  (select count(*)::int from public.tags where id = '4a000000-0000-4000-8000-000000000001'),
  0,
  'space_isolation_tags: other User reads 0 of owner Tags'
);
select is(
  (select count(*)::int from public.tags where id = '4b000000-0000-4000-8000-000000000001'),
  1,
  'space_isolation_tags: other User reads own Tag (positive control)'
);
select throws_ok(
  $$ insert into public.tags (space_id, name)
     select space_id, 'Intruder' from p where who = 'a' $$,
  '42501', null,
  'space_isolation_tags: other User cannot insert a Tag into owner Space'
);
update public.tags set name = 'Hijacked' where id = '4a000000-0000-4000-8000-000000000001';
delete from public.tags where id = '4a000000-0000-4000-8000-000000000001';
reset role;

select is(
  (select name from public.tags where id = '4a000000-0000-4000-8000-000000000001'),
  'Travel',
  'space_isolation_tags: other User update and delete left owner Tag unchanged'
);

set local role anon;
select throws_ok('select count(*) from public.tags', '42501', null,
  'space_isolation_tags: anon cannot read tags');
reset role;

select set_config('request.jwt.claims', (select claims from p where who = 'a'), true);
set local role authenticated;
select ok(
  exists (
    select 1 from realtime.messages m
    where m.topic = (select topic from p where who = 'a')
      and m.payload ->> 'table' = 'tags'
      and m.payload ->> 'operation' = 'INSERT'
      and (m.payload -> 'record' ->> 'id') = '4a000000-0000-4000-8000-000000000001'
  ),
  'tags broadcast reaches owner topic with table, operation and key'
);
select is(
  (select count(*)::int from realtime.messages m
   where m.topic = (select topic from p where who = 'b')
     and m.payload ->> 'table' = 'tags'),
  0,
  'tags broadcast for Space B is invisible to Space A'
);
reset role;

select set_config('request.jwt.claims', (select claims from p where who = 'b'), true);
set local role authenticated;
select ok(
  exists (
    select 1 from realtime.messages m
    where m.topic = (select topic from p where who = 'b')
      and m.payload ->> 'table' = 'tags'
      and m.payload ->> 'operation' = 'INSERT'
      and (m.payload -> 'record' ->> 'id') = '4b000000-0000-4000-8000-000000000001'
  ),
  'tags broadcast reaches Space B owner topic (positive control)'
);
select is(
  (select count(*)::int from realtime.messages m
   where m.topic = (select topic from p where who = 'a')
     and m.payload ->> 'table' = 'tags'),
  0,
  'tags broadcast for Space A is invisible to Space B'
);
reset role;

delete from auth.users where id = '41111111-1111-4111-8111-111111111111';
select is(
  (select count(*)::int from public.tags where id = '4a000000-0000-4000-8000-000000000001'),
  0,
  'Space cascade removes all tags of Space A'
);
select is(
  (select count(*)::int from public.tags where id = '4b000000-0000-4000-8000-000000000001'),
  1,
  'Space cascade leaves Space B tags intact (positive control)'
);

select * from finish();
rollback;
