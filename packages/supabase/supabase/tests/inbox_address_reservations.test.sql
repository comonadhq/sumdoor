-- Context: Access · Block: B19 · Band: 90–99
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
grant usage on schema extensions to sumdoor_api;
grant sumdoor_api, sumdoor_service, sumdoor_jobs to postgres with set true, inherit false;

select plan(44);

select columns_are('private', 'inbox_address_reservations', array['slug_hash'],
  '[control:T42-SHAPE] no routing, identity or time column');
select col_type_is('private', 'inbox_address_reservations', 'slug_hash', 'bytea', 'a binary digest');
select col_not_null('private', 'inbox_address_reservations', 'slug_hash', 'the digest is required');
select col_is_pk('private', 'inbox_address_reservations', 'slug_hash', 'one reservation per digest');
select throws_ok(format(
  'insert into private.inbox_address_reservations values (decode(repeat(''00'', %s), ''hex''))', n),
  '23514', null, n || ' bytes cannot be a SHA-256 digest') from (values (31), (33)) lengths(n);
select ok(
  (select relrowsecurity and relforcerowsecurity and not exists (
     select from pg_policy where polrelid = c.oid
   ) from pg_class c where oid = 'private.inbox_address_reservations'::regclass),
  'RLS is enabled and forced with no policies'
);
select ok(
  (select prosecdef and provolatile = 'v' and proconfig = array['search_path=""']
          and proowner = 'postgres'::regrole
   from pg_proc where oid = 'private.allocate_inbox_slug()'::regprocedure),
  'the volatile allocator runs as postgres with an empty search path'
);
select set_eq(
  $$ select distinct grantee::regrole::text from pg_proc cross join lateral aclexplode(proacl)
     where oid = 'private.allocate_inbox_slug()'::regprocedure $$,
  array['postgres'], 'only the owner can execute the allocator'
);

select ok(
  (select prosecdef and provolatile = 'v' and proconfig = array['search_path=""']
          and proowner = 'postgres'::regrole
   from pg_proc where oid = 'private.rotate_inbox_slug(uuid)'::regprocedure),
  'rotation runs as postgres with an empty search path'
);

set local role anon;
select throws_ok('select private.allocate_inbox_slug()', '42501', null, 'DENY anon');
reset role;
set local role authenticated;
select throws_ok('select private.allocate_inbox_slug()', '42501', null, 'DENY authenticated');
reset role;
set local role sumdoor_api;
select throws_ok('select private.allocate_inbox_slug()', '42501', null, 'DENY the login role');
reset role;
set local role sumdoor_jobs;
select throws_ok('select private.allocate_inbox_slug()', '42501', null, 'DENY jobs');
reset role;

select is_empty(
  $$ select digest(convert_to(inbox_slug, 'UTF8'), 'sha256') from public.spaces
     except select slug_hash from private.inbox_address_reservations $$,
  '[control:T42-BACKFILL] every existing Space has a reservation'
);
select is_empty(
  $$ select from public.activities where type = 'space_created' and payload <> '{}'::jsonb $$,
  '[control:T42-CREATION] even pre-existing creation Activities have empty payloads'
);

insert into auth.users (id, email)
values ('aaaaaaaa-0000-4000-8000-000000000004', 't42-before@test.sumdoor.localhost');
update public.spaces set inbox_slug = 't420000004' where owner_id = 'aaaaaaaa-0000-4000-8000-000000000004';
insert into public.activities (space_id, type, band, priority, actor_kind, payload, dedup_key, correlation_id)
select id, 'space_created', 'audit', 4, 'system', '{"inboxSlug":"t420000005"}', 'legacy', id::text
from public.spaces where owner_id = 'aaaaaaaa-0000-4000-8000-000000000004';
insert into realtime.messages (topic, extension, private, payload)
select 'space:' || id::text, 'broadcast', true,
  '{"schema":"public","table":"spaces","record":{"inbox_slug":"t420000004"},"old_record":{"inbox_slug":"t420000006"}}'
from public.spaces where owner_id = 'aaaaaaaa-0000-4000-8000-000000000004';

select lives_ok(
  (select statement from supabase_migrations.schema_migrations cross join lateral unnest(statements) statement
   where version = '20261228130000' and strpos(statement, 'do $backfill$') > 0),
  '[control:T42-UPGRADE] replay the migration backfill with pre-existing rows'
);
select results_eq(
  $$ select (select count(*)::int from private.inbox_address_reservations
             where slug_hash in (digest('t420000004', 'sha256'), digest('t420000005', 'sha256'), digest('t420000006', 'sha256'))),
            (select payload from public.activities where type = 'space_created' and dedup_key = 'legacy') $$,
  $$ values (3, '{}'::jsonb) $$,
  'reserve the current slug and both historical slugs before redaction'
);

create temporary sequence draws;
create or replace function util.generate_inbox(size integer default 10)
returns text language sql volatile set search_path = '' as $$
  select (string_to_array(current_setting('test.draws'), ','))[nextval('pg_temp.draws')]
$$;
set local test.draws = 'ilou000000';
select throws_ok('select private.allocate_inbox_slug()', '22023', null, 'a malformed draw fails');

alter sequence draws restart;
set local test.draws = 't420000001,t420000002';
create trigger test_spaces_insert_broadcast
  after insert on public.spaces
  for each row execute function private.broadcast_space_change('id');
insert into auth.users (id, email) values ('aaaaaaaa-0000-4000-8000-000000000001', 't42@test.sumdoor.localhost');
select results_eq(
  $$ select s.inbox_slug, s.inbox_slug_rotated_at, a.payload from public.spaces s
     join private.inbox_address_reservations r on r.slug_hash = digest(s.inbox_slug, 'sha256')
     join public.activities a on a.space_id = s.id and a.type = 'space_created'
     where s.owner_id = 'aaaaaaaa-0000-4000-8000-000000000001' $$,
  $$ values ('t420000001', null::timestamptz, '{}'::jsonb) $$,
  '[control:T42-SIGNUP] sign-up reserves the slug and records no address in the Activity'
);

select set_config('test.space_id', id::text, true) from public.spaces
where owner_id = 'aaaaaaaa-0000-4000-8000-000000000001';
select results_eq(
  $$ select payload -> 'old_record', payload #>> '{record,inbox_slug}', payload #>> '{record,id}'
     from realtime.messages
     where private and extension = 'broadcast' and topic = 'space:' || current_setting('test.space_id')
       and payload ->> 'table' = 'spaces' and payload ->> 'operation' = 'INSERT' $$,
  $$ values ('null'::jsonb, null::text, current_setting('test.space_id')) $$,
  '[control:T42-INSERT] a Space insert hides the slug and keeps the absent old record as JSON null'
);
set local role sumdoor_service;
select is_empty($$ select * from private.rotate_inbox_slug(gen_random_uuid()) $$,
  '[control:T42-MISSING] an unknown Space has no rotation result');
select is_empty($$ select * from private.rotate_inbox_slug(null) $$, 'a null Space has no rotation result');
reset role;
select is((select last_value from draws), 1::bigint, 'missing Spaces never draw or reserve a slug');

savepoint before_rotation;
set local role sumdoor_service;
select * from private.rotate_inbox_slug(current_setting('test.space_id')::uuid);
reset role;
rollback to before_rotation;
select is_empty(
  $$ select from private.inbox_address_reservations where slug_hash = digest('t420000002', 'sha256') $$,
  '[control:T42-ROLLBACK] rollback removes the new reservation'
);
select results_eq(
  $$ select inbox_slug, inbox_slug_rotated_at from public.spaces
     where owner_id = 'aaaaaaaa-0000-4000-8000-000000000001' $$,
  $$ values ('t420000001', null::timestamptz) $$,
  'rollback restores the current address and timestamp'
);

alter sequence draws restart;
set local test.draws = 't420000001,t420000002';
set local role sumdoor_service;
select * from private.rotate_inbox_slug(current_setting('test.space_id')::uuid);
reset role;
select is((select last_value from draws), 2::bigint, 'rotation retries one collision');
select is((select inbox_slug from public.spaces where owner_id = 'aaaaaaaa-0000-4000-8000-000000000001'),
  't420000002', 'rotation assigns the second draw');
select is_empty($$ select from public.spaces where inbox_slug = 't420000001' $$,
  '[control:T42-RETIRE] a retired address routes to no Space');
select is(
  (select count(*)::int from private.inbox_address_reservations
   where slug_hash in (digest('t420000001', 'sha256'), digest('t420000002', 'sha256'))),
  2, 'both reservations survive rotation'
);
select is_empty(
  $$ select from realtime.messages
     where private and extension = 'broadcast' and topic like 'space:%' and payload ->> 'schema' = 'public'
       and (payload #>> '{record,inbox_slug}' is not null or payload #>> '{old_record,inbox_slug}' is not null
            or payload #>> '{record,payload,inboxSlug}' is not null or payload #>> '{old_record,payload,inboxSlug}' is not null) $$,
  'the Space broadcast carries neither address'
);

alter sequence draws restart;
set local test.draws = 't420000001,t420000007';
set local role sumdoor_service;
select throws_ok(
  $$ update public.spaces set inbox_slug = 't420000001' where id = current_setting('test.space_id')::uuid $$,
  '42501', null, '[control:T42-WRITER] the service cannot restore a retired address'
);
select results_eq(
  $$ select * from private.rotate_inbox_slug(current_setting('test.space_id')::uuid) $$,
  $$ values ('t420000007', now() + interval '1 microsecond') $$,
  '[control:T42-TIME] a second rotation skips the retired slug and advances the event time'
);
reset role;
alter sequence draws restart;
set local test.draws = 't420000001,t420000002,t420000007,t420000008';
set local role sumdoor_service;
select throws_ok(
  $$ select * from private.rotate_inbox_slug(current_setting('test.space_id')::uuid) $$,
  '23505', 'could not allocate an unused inbox slug after 3 attempts',
  'rotation stops after three collisions with retired or current addresses'
);
reset role;
select is((select last_value from draws), 3::bigint, 'rotation draws no fourth candidate');
select results_eq(
  $$ select inbox_slug, inbox_slug_rotated_at from public.spaces where id = current_setting('test.space_id')::uuid $$,
  $$ values ('t420000007', now() + interval '1 microsecond') $$,
  'a failed rotation leaves the last assignment and timestamp intact'
);

alter sequence draws restart;
set local test.draws = 't420000001,t420000001,t420000003';
insert into auth.users (id, email) values ('aaaaaaaa-0000-4000-8000-000000000002', 't42-next@test.sumdoor.localhost');
select is((select last_value from draws), 3::bigint, 'sign-up retries two retired draws');
select is((select inbox_slug from public.spaces where owner_id = 'aaaaaaaa-0000-4000-8000-000000000002'),
  't420000003', 'only the third draw was free');

delete from auth.users where id = 'aaaaaaaa-0000-4000-8000-000000000001';
select is_empty(
  $$ select id from public.users where id = 'aaaaaaaa-0000-4000-8000-000000000001'
     union all select id from public.spaces where owner_id = 'aaaaaaaa-0000-4000-8000-000000000001' $$,
  'erasure removes the User and Space'
);
select is(
  (select count(*)::int from private.inbox_address_reservations
   where slug_hash in (digest('t420000001', 'sha256'), digest('t420000002', 'sha256'), digest('t420000007', 'sha256'))),
  3, '[control:T42-ERASURE] erasure retains the current and retired reservations'
);

alter sequence draws restart;
set local test.draws = 't420000002,t420000002,t420000002,t420000004';
create temporary table before_failure as select count(*) as n from private.inbox_address_reservations;
select throws_ok(
  $$ insert into auth.users (id, email) values ('aaaaaaaa-0000-4000-8000-000000000003', 't42-fail@test.sumdoor.localhost') $$,
  '23505', 'could not allocate an unused inbox slug after 3 attempts',
  '[control:T42-EXHAUST] a new Space cannot take an erased address'
);
select is((select last_value from draws), 3::bigint, 'no fourth draw');
select is((select count(*) from private.inbox_address_reservations), (select n from before_failure),
  'exhaustion reserves nothing');
select is_empty(
  $$ select id from public.users where id = 'aaaaaaaa-0000-4000-8000-000000000003'
     union all select id from public.spaces where owner_id = 'aaaaaaaa-0000-4000-8000-000000000003' $$,
  'exhaustion leaves no partial sign-up'
);
select * from finish();
rollback;
