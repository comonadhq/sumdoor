-- Context: Notifications & Audit · Block: B16b/S1 · Band: 85–89
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
grant sumdoor_api, sumdoor_jobs, sumdoor_service to postgres with set true, inherit false;
select no_plan();

insert into auth.users (id, email) values
  ('00000000-0000-4000-8b16-000000000001', 'notice-owner@test.sumdoor.localhost'),
  ('00000000-0000-4000-8b16-000000000002', 'notice-other@test.sumdoor.localhost'),
  ('00000000-0000-4000-8b16-000000000003', 'notice-admin@test.sumdoor.localhost');
insert into private.platform_admin (user_id, capabilities)
  values ('00000000-0000-4000-8b16-000000000003', array['governance']);
create temp table person as
  select id as space, owner_id as uid, right(owner_id::text, 1)::int as n, gen_random_uuid() as notice,
    json_build_object('sub', owner_id, 'role', 'authenticated', 'aal', 'aal2', 'scope', 'notifications.read')::text as claims
  from public.spaces where owner_id::text like '00000000-0000-4000-8b16-00000000000%';
grant select on person to public;
insert into public.activities (id, space_id, user_id, type, band, priority, actor_kind, status, dedup_key, correlation_id)
  select notice, space, uid, 'export_completed', 'notify', 2, 'system', 'unread', 'one', 'one' from person;
insert into public.activities (space_id, user_id, type, band, priority, actor_kind, status, dedup_key, correlation_id)
  select space, (select uid from person where n=2), 'export_completed', 'notify', 2, 'system', 'unread', 'wrong', 'two'
  from person where n=1;
insert into public.activities (space_id, type, band, priority, actor_kind, dedup_key, correlation_id)
  select space, 'api_key_created', 'audit', 4, 'system', 'audit', 'three' from person where n=1;

select ok(relrowsecurity and relforcerowsecurity, relname || ' forces RLS')
from pg_class where oid in ('public.notification_settings'::regclass, 'public.notification_deliveries'::regclass);
select ok(not has_table_privilege(r, t, 'select,insert,update,delete,truncate,references,trigger'), r || ' holds no rights on ' || t)
from unnest(array['anon','sumdoor_api']) r cross join unnest(array['public.notification_settings','public.notification_deliveries']) t;
select ok(not has_table_privilege('authenticated','public.notification_deliveries','select,insert,update,delete'),
  'authenticated has no direct outbox access');
select ok(not has_table_privilege('sumdoor_service','public.notification_deliveries','delete'), 'dispatch cannot purge');
select ok(not has_table_privilege('sumdoor_jobs', t, 'insert,update,delete'), 'jobs cannot write ' || t)
from unnest(array['public.notification_settings','public.notification_deliveries']) t;

set local role authenticated;
select set_config('request.jwt.claims', claims, true) from person where n=1;
insert into notification_settings select space, 'export_completed', 'email', false from person where n=1;
update notification_settings set enabled = true;
select is((select enabled from notification_settings), true, 'owner edits and reads a sparse override');
select throws_ok($$insert into notification_settings select space, 'export_completed', 'email', false from person where n=2$$,
  '42501', null, 'owner cannot write another Space');
select throws_ok($$select * from notification_deliveries$$, '42501', null, 'no direct read');
select throws_ok($$insert into notification_deliveries default values$$, '42501', null, 'no direct write');
select throws_ok($$select private.user_email(space) from person where n=1$$, '42501', null, 'address is service only');
select throws_ok($$select private.enqueue_deliveries(space, notice, 'email', null, 'pending', null, now(), 'minimal')
  from person where n=2$$, '42501', null, '[control:B16B-SPACE] foreign Space refused under User claims');
select throws_ok($$select private.enqueue_deliveries(space, notice, 'email', null,
  p_status => null, p_reason => null, p_scheduled_for => now(), p_detail => 'minimal')
  from person where n=1$$, '23514', 'Expected an open delivery', 'enqueue rejects a null status');
select lives_ok($$select private.enqueue_deliveries(space, notice, 'email', 'same', 'pending', null, now(), 'minimal')
  from person where n=1$$, 'owner can enqueue');
select set_config('request.jwt.claims', claims, true) from person where n=2;
select is_empty('select * from notification_settings', 'other User sees no owner override');
delete from notification_settings;
select set_config('request.jwt.claims', claims, true) from person where n=3;
select is_empty('select * from notification_settings', 'scoped Platform Admin has no cross-Space read');
select throws_ok($$select private.enqueue_deliveries(space, notice, 'push', null, 'pending', null, now(), 'minimal')
  from person where n=1$$, '42501', null, 'Platform Admin cannot enqueue for the owner');

set local role sumdoor_jobs;
select is((select count(*) from notification_settings where space_id=(select space from person where n=1)), 1::bigint, 'jobs read overrides');
select is((select count(*) from notification_deliveries where activity_id in (select notice from person)), 1::bigint, 'jobs read deliveries');
select throws_ok('delete from notification_settings', '42501', null, 'jobs cannot delete overrides');
select throws_ok('update notification_deliveries set attempts=1', '42501', null, 'jobs cannot claim directly');
select throws_ok($$select private.user_email(space) from person where n=1$$, '42501', null, 'jobs cannot call user_email');
select throws_ok($$select private.enqueue_deliveries(space, (select notice from person where n=2), 'push', null, 'pending', null, now(), 'minimal')
  from person where n=1$$, '42501', null, 'jobs cannot attach another Space Activity');
select throws_ok($$select private.enqueue_deliveries(space_id, id, 'email', null, 'pending', null, now(), 'minimal')
  from activities where space_id=(select space from person where n=1) and dedup_key='wrong'$$,
  '42501', null, 'wrong recipient refused');
select lives_ok($$select private.enqueue_deliveries(space, notice, 'email', 'same', 'held', 'quiet_hours', now(), 'full')
  from person where n=2$$, 'jobs can enqueue for the other Space with an independent leader');

set local role sumdoor_service;
select is((select link_key_version from notification_deliveries where activity_id=(select notice from person where n=1)),
  null::integer, 'a new delivery has no unsubscribe key version');
select lives_ok(format('update notification_deliveries set link_key_version=%L where activity_id=(select notice from person where n=1)', v),
  'delivery accepts unsubscribe key version ' || coalesce(v::text, 'null')) from unnest(array[1, 2, null]) v;
select throws_ok(format('update notification_deliveries set link_key_version=%L where activity_id=(select notice from person where n=1)', v),
  '23514', null, 'delivery refuses unsubscribe key version ' || v) from unnest(array[0, -1]) v;
select is((select private.user_email(space) from person where n=1), 'notice-owner@test.sumdoor.localhost', 'service reads the current address');
select throws_ok($$select private.enqueue_deliveries(space_id, id, 'email', null, 'pending', null, now(), 'minimal')
  from activities where space_id=(select space from person where n=1) and dedup_key='audit'$$,
  '42501', null, 'service cannot enqueue an audit Activity');
select lives_ok($$select private.enqueue_deliveries(space, notice, 'push', 'same', 'pending', null, now(), 'minimal')
  from person where n=2$$, 'service can enqueue a second channel');
select throws_ok($$update notification_deliveries set status='combined', finished_at=now(),
  combined_into_id=(select id from notification_deliveries where activity_id=(select notice from person where n=1))
  where activity_id=(select notice from person where n=2) and channel='email'$$,
  '23503', null, 'leader must share the Space');
select throws_ok($$update notification_deliveries set status='combined', finished_at=now(),
  combined_into_id=(select id from notification_deliveries where activity_id=(select notice from person where n=2) and channel='email')
  where activity_id=(select notice from person where n=2) and channel='push'$$,
  '23503', null, 'leader must share the channel');
select throws_ok(format('insert into notification_deliveries (space_id, channel, status) select space, ''email'', %L from person where n=1', state),
  '23514', null, state || ' must keep its Activity') from unnest(array['pending','held','sending']) state;
select throws_ok(format('insert into notification_deliveries (space_id, activity_id, channel, status)
  select space, (select notice from person where n=3), ''push'', %L from person where n=1', state),
  '23503', null, state || ' refuses a foreign Activity') from unnest(array['pending','held','sending']) state;
select throws_ok($$update notification_deliveries set status='sent' where activity_id=(select notice from person where n=1)$$,
  '23514', null, 'sent requires finished_at');
select throws_ok($$update notification_deliveries set finished_at=now() where activity_id=(select notice from person where n=1)$$,
  '23514', null, 'pending refuses finished_at');
select lives_ok($$update notification_deliveries set status='sent', finished_at='2026-05-01 10:00Z'
  where activity_id=(select notice from person where n=1)$$, 'sent accepts finished_at');
reset role;

create role enqueue_probe nologin;
grant enqueue_probe to postgres with set true, inherit false;
grant usage on schema extensions, private to enqueue_probe;
grant execute on function private.enqueue_deliveries(uuid, uuid, text, text, text, text, timestamptz, text)
  to enqueue_probe;
set local role enqueue_probe;
select set_config('request.jwt.claims', claims, true) from person where n=1;
select throws_ok($$select private.enqueue_deliveries(space, notice, 'email', null, 'pending', null, now(), 'minimal')
  from person where n=3$$, '42501', 'Notice is not accessible', 'a new caller role cannot enqueue for another Space');
reset role;

delete from activities where id=(select notice from person where n=1);
select results_eq($$select space_id, activity_id, finished_at + interval '90 days' from notification_deliveries
  where space_id=(select space from person where n=1)$$,
  $$select space, null::uuid, '2026-07-30 10:00Z'::timestamptz from person where n=1$$,
  '[control:B16B-RETENTION] Activity expiry clears only the source link and preserves the original 90-day window');
delete from auth.users where id in (select uid from person);
select is_empty('select * from notification_deliveries where space_id in (select space from person)', 'erasure removes active and terminal deliveries');
select is_empty('select * from notification_settings where space_id in (select space from person)', 'erasure removes overrides');
select * from finish();
rollback;
