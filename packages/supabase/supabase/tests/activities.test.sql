-- Context: Notifications & Audit · Block: B07/S3 · Band: 85–89
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
grant usage on schema extensions to sumdoor_api;
grant sumdoor_api, sumdoor_service, sumdoor_jobs to postgres with set true, inherit false;

select plan(80);

select has_table('public', 'activities', 'public.activities exists');
select columns_are(
  'public', 'activities',
  array[
    'id', 'space_id', 'type', 'band', 'priority', 'actor_kind', 'actor_id', 'door', 'payload',
    'undo', 'status', 'group_id', 'dedup_key', 'correlation_id', 'user_id', 'created_at'
  ],
  'activities has the exact 16 columns of its contract'
);
select col_is_pk('public', 'activities', array['id'], 'activities primary key is (id)');
select ok(
  (select relrowsecurity and relforcerowsecurity from pg_class where oid = 'public.activities'::regclass),
  'activities enables and forces row level security'
);

select results_eq(
  $$ select a.attname::text collate "default", col_description('public.activities'::regclass, a.attnum)
     from pg_attribute a
     where a.attrelid = 'public.activities'::regclass and a.attnum > 0 and not a.attisdropped
     order by a.attnum $$,
  $$ values
    ('id', 'the Activity id; deliveries and undo reference it'),
    ('space_id', 'the Space that owns the row; the RLS key'),
    ('type', 'the activity type from the registry, as the Activity column of domain/events.md gives it for the event'),
    ('band', 'notify for a notice the User sees, audit for history with undo'),
    ('priority', 'the rank of the Activity: 1 to 3 on the notify band, 4 to 10 on the audit band'),
    ('actor_kind', 'who caused it: the User, an agent, a Platform Admin shown as Sumdoor, or the system'),
    ('actor_id', 'the User who acted, or for whom an agent acted; null for a Platform Admin action and for the system, so no employee is named on a row a User can read'),
    ('door', 'the way the change came in, as the event''s envelope gives it; null when it gives none'),
    ('payload', 'ids and the values a consumer or the notice text needs; never a provider token or personal data'),
    ('undo', 'the inverse of the change, which the producing context executes to undo it; null when the change cannot be reversed'),
    ('status', 'unread or read, on the notify band'),
    ('group_id', 'the combine group: Activities that share it are shown as one'),
    ('dedup_key', 'the idempotency key of the event; a redelivery with the same key writes nothing'),
    ('correlation_id', 'the id of the request, tool call or run that produced the Activity; it joins the Activities of one command to each other and to their log lines, and tells a redelivery from a repeated command'),
    ('user_id', 'the User the notice is for; null on the audit band'),
    ('created_at', 'when the Activity was recorded; the 90 days of the notify band run from it')
  $$,
  'activities: every column comment matches its contract purpose word for word'
);

select is(
  substring(obj_description('public.activities'::regclass, 'pg_class') from 'retention: (\{.*\})\s*$')::jsonb,
  '{"rules":[{"keep":"P90D","from":"created_at","where":{"band":["notify"]},"action":"delete"},{"keep":"space_life","where":{"band":["audit"]},"action":"delete"}],"export":true}'::jsonb,
  'activities carries the two-band retention clause matching PRIVACY.md'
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
  pg_temp.holdings('public.activities'),
  array[
    'authenticated:INSERT', 'authenticated:SELECT', 'authenticated:UPDATE',
    'sumdoor_jobs:INSERT', 'sumdoor_jobs:SELECT',
    'sumdoor_service:INSERT', 'sumdoor_service:SELECT'
  ],
  'activities grants SELECT and INSERT to authenticated, sumdoor_service and sumdoor_jobs, UPDATE only on authenticated (status), and DELETE to no runtime role'
);

select results_eq(
  $$ select a.attname::text collate "default"
     from pg_attribute a
     where a.attrelid = 'public.activities'::regclass
       and a.attnum > 0 and not a.attisdropped
       and has_column_privilege('authenticated', 'public.activities', a.attname, 'UPDATE')
     order by a.attnum $$,
  $$ values ('status') $$,
  'authenticated holds UPDATE on activities.status and no other column'
);

select ok(
  has_table_privilege('authenticated', 'public.activities', 'SELECT'),
  'authenticated holds whole-row SELECT on activities (no column-level SELECT grant)'
);

insert into auth.users (id, email) values
  ('81111111-1111-4111-8111-111111111111', 'act-a@test.sumdoor.localhost'),
  ('82222222-2222-4222-8222-222222222222', 'act-b@test.sumdoor.localhost');

create temporary table p on commit drop as
  select case s.owner_id when '81111111-1111-4111-8111-111111111111' then 'a' else 'b' end as who,
         s.owner_id as user_id, s.id as space_id, 'space:' || s.id::text as topic,
         json_build_object('sub', s.owner_id, 'role', 'authenticated', 'aal', 'aal1')::text as claims
  from public.spaces s
  where s.owner_id in ('81111111-1111-4111-8111-111111111111', '82222222-2222-4222-8222-222222222222');
grant select on p to public;

select lives_ok(
  $$ insert into public.activities (id, space_id, type, band, priority, actor_kind, actor_id, door, payload, status, dedup_key, correlation_id, user_id)
     select '83000000-0000-4000-8000-000000000001', space_id, 'fixture_notice', 'notify', 2, 'user', user_id, 'trpc',
            '{"k":"v"}'::jsonb, 'unread', 'notice-k1', 'corr-1', user_id
     from p where who = 'a' $$,
  'valid notify-band Activity lands'
);
select lives_ok(
  $$ insert into public.activities (id, space_id, type, band, priority, actor_kind, actor_id, door, payload, undo, dedup_key, correlation_id)
     select '83000000-0000-4000-8000-000000000002', space_id, 'fixture_audit', 'audit', 4, 'user', user_id, 'trpc',
            '{"id":"1"}'::jsonb, '{"op":"revert"}'::jsonb, 'audit-k1', 'corr-1'
     from p where who = 'a' $$,
  'valid audit-band Activity lands'
);
select lives_ok(
  $$ insert into public.activities (id, space_id, type, band, priority, actor_kind, actor_id, door, payload, status, dedup_key, correlation_id, user_id)
     select '83000000-0000-4000-8000-000000000003', space_id, 'fixture_audit', 'notify', 3, 'system', null, 'email',
            '{}'::jsonb, 'unread', 'audit-k1', 'corr-2', user_id
     from p where who = 'a' $$,
  'same (space_id, type, dedup_key) across notify and audit bands both land and door=email is admitted'
);
select lives_ok(
  $$ insert into public.activities (id, space_id, type, band, priority, actor_kind, actor_id, door, payload, status, dedup_key, correlation_id, user_id)
     select '84000000-0000-4000-8000-000000000001', space_id, 'fixture_notice', 'notify', 1, 'platform', null, null,
            '{}'::jsonb, 'unread', 'notice-k1', 'corr-b1', user_id
     from p where who = 'b' $$,
  'valid Space B notify-band Activity lands with platform actor and null door'
);

select throws_ok(
  $$ insert into public.activities (space_id, type, band, priority, actor_kind, actor_id, status, dedup_key, correlation_id, user_id)
     select space_id, 'fixture_notice', 'notify', 2, 'user', user_id, 'unread', 'notice-k1', 'corr-other', user_id
     from p where who = 'a' $$,
  '23505', null,
  'notify band refuses duplicate (space_id, type, dedup_key) even with another correlation_id (23505)'
);
select throws_ok(
  $$ insert into public.activities (space_id, type, band, priority, actor_kind, actor_id, dedup_key, correlation_id)
     select space_id, 'fixture_audit', 'audit', 4, 'user', user_id, 'audit-k1', 'corr-1'
     from p where who = 'a' $$,
  '23505', null,
  'audit band refuses duplicate (space_id, type, dedup_key, correlation_id) (23505)'
);
select lives_ok(
  $$ insert into public.activities (id, space_id, type, band, priority, actor_kind, actor_id, dedup_key, correlation_id)
     select '83000000-0000-4000-8000-000000000004', space_id, 'fixture_audit', 'audit', 4, 'user', user_id, 'audit-k1', 'corr-2'
     from p where who = 'a' $$,
  'audit band admits same (space_id, type, dedup_key) under a different correlation_id'
);

select throws_ok(
  $$ insert into public.activities (space_id, type, band, priority, actor_kind, actor_id, dedup_key, correlation_id)
     select space_id, 'x', 'other', 4, 'system', null, 'k', 'c' from p where who = 'a' $$,
  '23514', null, 'activities refuses band outside notify|audit (23514)'
);
select throws_ok(
  $$ insert into public.activities (space_id, type, band, priority, actor_kind, actor_id, dedup_key, correlation_id)
     select space_id, 'x', 'audit', 4, 'bot', null, 'k', 'c' from p where who = 'a' $$,
  '23514', null, 'activities refuses actor_kind outside user|agent|platform|system (23514)'
);
select throws_ok(
  $$ insert into public.activities (space_id, type, band, priority, actor_kind, actor_id, door, dedup_key, correlation_id)
     select space_id, 'x', 'audit', 4, 'system', null, 'webhook', 'k', 'c' from p where who = 'a' $$,
  '23514', null, 'activities refuses door outside vocabulary (23514)'
);
select throws_ok(
  $$ insert into public.activities (space_id, type, band, priority, actor_kind, actor_id, status, dedup_key, correlation_id, user_id)
     select space_id, 'x', 'notify', 2, 'system', null, 'archived', 'k', 'c', user_id from p where who = 'a' $$,
  '23514', null, 'activities refuses notify status outside unread|read (23514)'
);
select throws_ok(
  $$ insert into public.activities (space_id, type, band, priority, actor_kind, actor_id, dedup_key, correlation_id, user_id)
     select space_id, 'x', 'notify', 2, 'system', null, 'k', 'c', user_id from p where who = 'a' $$,
  '23514', null, 'activities refuses notify row with null status (no default, 23514)'
);
select throws_ok(
  $$ insert into public.activities (space_id, type, band, priority, actor_kind, actor_id, status, dedup_key, correlation_id)
     select space_id, 'x', 'audit', 4, 'system', null, 'unread', 'k', 'c' from p where who = 'a' $$,
  '23514', null, 'activities refuses audit row with non-null status (23514)'
);
select throws_ok(
  $$ insert into public.activities (space_id, type, band, priority, actor_kind, actor_id, dedup_key, correlation_id, user_id)
     select space_id, 'x', 'audit', 4, 'system', null, 'k', 'c', user_id from p where who = 'a' $$,
  '23514', null, 'activities refuses audit row with non-null user_id (23514)'
);
select throws_ok(
  $$ insert into public.activities (space_id, type, band, priority, actor_kind, actor_id, status, dedup_key, correlation_id)
     select space_id, 'x', 'notify', 2, 'system', null, 'unread', 'k', 'c' from p where who = 'a' $$,
  '23514', null, 'activities refuses notify row without user_id (23514)'
);
select throws_ok(
  $$ insert into public.activities (space_id, type, band, priority, actor_kind, actor_id, status, dedup_key, correlation_id, user_id)
     select space_id, 'x', 'notify', 4, 'system', null, 'unread', 'k', 'c', user_id from p where who = 'a' $$,
  '23514', null, 'activities refuses notify priority outside 1..3 (23514)'
);
select throws_ok(
  $$ insert into public.activities (space_id, type, band, priority, actor_kind, actor_id, dedup_key, correlation_id)
     select space_id, 'x', 'audit', 3, 'system', null, 'k', 'c' from p where who = 'a' $$,
  '23514', null, 'activities refuses audit priority outside 4..10 (23514)'
);
select throws_ok(
  $$ insert into public.activities (space_id, type, band, priority, actor_kind, actor_id, dedup_key, correlation_id)
     select space_id, 'x', 'audit', 4, 'platform', user_id, 'k', 'c' from p where who = 'a' $$,
  '23514', null, 'activities refuses actor_kind=platform with actor_id set (23514)'
);
select throws_ok(
  $$ insert into public.activities (space_id, type, band, priority, actor_kind, actor_id, dedup_key, correlation_id)
     select space_id, 'x', 'audit', 4, 'system', user_id, 'k', 'c' from p where who = 'a' $$,
  '23514', null, 'activities refuses actor_kind=system with actor_id set (23514)'
);
select throws_ok(
  $$ insert into public.activities (space_id, type, band, priority, actor_kind, actor_id, dedup_key, correlation_id)
     select space_id, 'x', 'audit', 4, 'user', null, 'k', 'c' from p where who = 'a' $$,
  '23514', null, 'activities refuses actor_kind=user with actor_id null (23514)'
);
select throws_ok(
  $$ insert into public.activities (space_id, type, band, priority, actor_kind, actor_id, dedup_key, correlation_id)
     select space_id, 'x', 'audit', 4, 'agent', null, 'k', 'c' from p where who = 'a' $$,
  '23514', null, 'activities refuses actor_kind=agent with actor_id null (23514)'
);
select throws_ok(
  $$ insert into public.activities (space_id, type, band, priority, actor_kind, actor_id, dedup_key, correlation_id)
     select space_id, 'x', 'audit', 4, 'system', null, 'k', '' from p where who = 'a' $$,
  '23514', null, 'activities refuses empty correlation_id (23514)'
);
select throws_ok(
  $$ insert into public.activities (space_id, type, band, priority, actor_kind, actor_id, dedup_key, correlation_id)
     select space_id, 'x', 'audit', 4, 'system', null, '   ', 'c' from p where who = 'a' $$,
  '23514', null, 'activities refuses blank dedup_key (23514)'
);
select throws_ok(
  $$ insert into public.activities (space_id, type, band, priority, actor_kind, actor_id, group_id, dedup_key, correlation_id)
     select space_id, 'x', 'audit', 4, 'system', null, '   ', 'k', 'c' from p where who = 'a' $$,
  '23514', null, 'activities refuses blank group_id (23514)'
);

select set_config('request.jwt.claims', (select claims from p where who = 'a'), true);
set local role authenticated;
select throws_ok(
  $$ insert into public.activities (space_id, type, band, priority, actor_kind, actor_id, dedup_key, correlation_id)
     select space_id, 'x', 'audit', 4, 'platform', null, 'k-auth-plat', 'c1' from p where who = 'a' $$,
  '42501', null, 'authenticated INSERT with actor_kind=platform is refused by RLS (42501)'
);
select throws_ok(
  $$ insert into public.activities (space_id, type, band, priority, actor_kind, actor_id, dedup_key, correlation_id)
     select space_id, 'x', 'audit', 4, 'system', null, 'k-auth-sys', 'c1' from p where who = 'a' $$,
  '42501', null, 'authenticated INSERT with actor_kind=system is refused by RLS (42501)'
);
select lives_ok(
  $$ insert into public.activities (space_id, type, band, priority, actor_kind, actor_id, door, dedup_key, correlation_id)
     select space_id, 'x', 'audit', 4, 'agent', user_id, 'mcp', 'k-auth-agent', 'c1' from p where who = 'a' $$,
  'authenticated INSERT with actor_kind=agent in own Space lands'
);
select lives_ok(
  $$ insert into public.activities (space_id, type, band, priority, actor_kind, actor_id, door, status, dedup_key, correlation_id, user_id)
     select space_id, 'x', 'notify', 2, 'user', user_id, 'trpc', 'unread', 'k-auth-notify-own', 'c1', user_id from p where who = 'a' $$,
  'authenticated INSERT of notify-band row with own user_id and actor_id in own Space lands (positive control)'
);
select throws_ok(
  $$ insert into public.activities (space_id, type, band, priority, actor_kind, actor_id, door, status, dedup_key, correlation_id, user_id)
     select a.space_id, 'x', 'notify', 2, 'user', a.user_id, 'trpc', 'unread', 'k-auth-other-uid', 'c1', b.user_id
     from p a join p b on (a.who = 'a' and b.who = 'b') $$,
  '42501', null, 'authenticated INSERT into own Space with another User user_id is refused by RLS (42501)'
);
select throws_ok(
  $$ insert into public.activities (space_id, type, band, priority, actor_kind, actor_id, door, dedup_key, correlation_id)
     select a.space_id, 'x', 'audit', 4, 'user', b.user_id, 'trpc', 'k-auth-other-actor', 'c1'
     from p a join p b on (a.who = 'a' and b.who = 'b') $$,
  '42501', null, 'authenticated INSERT into own Space with another User actor_id is refused by RLS (42501)'
);
select lives_ok(
  $$ update public.activities set status = 'read' where id = '83000000-0000-4000-8000-000000000001' $$,
  'authenticated can update status on own notify-band row'
);
select throws_ok(
  $$ update public.activities set payload = '{"tampered":true}'::jsonb where id = '83000000-0000-4000-8000-000000000001' $$,
  '42501', null, 'authenticated cannot update non-status column on notify-band row (42501)'
);
update public.activities set status = 'read' where id = '83000000-0000-4000-8000-000000000002';
select throws_ok(
  $$ delete from public.activities where id = '83000000-0000-4000-8000-000000000002' $$,
  '42501', null, 'authenticated cannot delete an audit-band row (42501)'
);
select is(
  (select count(*)::int from public.activities where id in ('83000000-0000-4000-8000-000000000001', '83000000-0000-4000-8000-000000000002', '83000000-0000-4000-8000-000000000003', '83000000-0000-4000-8000-000000000004')),
  4,
  'space_isolation_activities: owner reads own Activities (positive control)'
);
select is(
  (select count(*)::int from public.activities where id = '84000000-0000-4000-8000-000000000001'),
  0,
  'space_isolation_activities: owner reads 0 of other Space Activities'
);
reset role;

select is(
  (select status from public.activities where id = '83000000-0000-4000-8000-000000000002'),
  null,
  'authenticated UPDATE status on own audit-band row updates 0 rows (policy limits UPDATE to notify band)'
);

select set_config('request.jwt.claims', (select claims from p where who = 'b'), true);
set local role authenticated;
select is(
  (select count(*)::int from public.activities where id = '83000000-0000-4000-8000-000000000001'),
  0,
  'space_isolation_activities: other User reads 0 of owner Activities'
);
select is(
  (select count(*)::int from public.activities where id = '84000000-0000-4000-8000-000000000001'),
  1,
  'space_isolation_activities: other User reads own Activity (positive control)'
);
select throws_ok(
  $$ insert into public.activities (space_id, type, band, priority, actor_kind, actor_id, dedup_key, correlation_id)
     select space_id, 'x', 'audit', 4, 'user', user_id, 'hijack', 'c1' from p where who = 'a' $$,
  '42501', null,
  'space_isolation_activities: other User cannot insert into owner Space'
);
update public.activities set status = 'unread' where id = '83000000-0000-4000-8000-000000000001';
reset role;

select is(
  (select status from public.activities where id = '83000000-0000-4000-8000-000000000001'),
  'read',
  'space_isolation_activities: other User update left owner notify-band row unchanged'
);

set local role anon;
select throws_ok('select count(*) from public.activities', '42501', null,
  'space_isolation_activities: anon cannot read activities');
reset role;

set local role sumdoor_service;
select throws_ok(
  $$ update public.activities set status = 'unread' where id = '83000000-0000-4000-8000-000000000002' $$,
  '42501', null, 'sumdoor_service cannot update audit-band row (42501)'
);
select throws_ok(
  $$ delete from public.activities where id = '83000000-0000-4000-8000-000000000002' $$,
  '42501', null, 'sumdoor_service cannot delete audit-band row (42501)'
);
reset role;

set local role sumdoor_jobs;
select throws_ok(
  $$ update public.activities set status = 'unread' where id = '83000000-0000-4000-8000-000000000002' $$,
  '42501', null, 'sumdoor_jobs cannot update audit-band row (42501)'
);
select throws_ok(
  $$ delete from public.activities where id = '83000000-0000-4000-8000-000000000002' $$,
  '42501', null, 'sumdoor_jobs cannot delete audit-band row (42501)'
);
reset role;

set local role service_role;
select throws_ok(
  $$ update public.activities set payload = '{"x":1}'::jsonb where id = '83000000-0000-4000-8000-000000000002' $$,
  '42501', null, 'service_role cannot update audit-band row (42501)'
);
select throws_ok(
  $$ delete from public.activities where id = '83000000-0000-4000-8000-000000000002' $$,
  '42501', null, 'service_role cannot delete audit-band row while its Space exists (42501)'
);
select throws_ok(
  $$ truncate table public.activities, public.activity_undo_receipts, public.notification_deliveries $$,
  '42501', null, 'service_role cannot TRUNCATE activities (42501)'
);
select lives_ok(
  $$ update public.activities set status = 'unread' where id = '83000000-0000-4000-8000-000000000001' $$,
  'service_role can change status on a notify-band row'
);
select throws_ok(
  $$ update public.activities set payload = '{"changed":1}'::jsonb where id = '83000000-0000-4000-8000-000000000001' $$,
  '42501', null, 'service_role cannot change any non-status column on a notify-band row (42501)'
);
select throws_ok(
  $$ update public.activities set undo = 'null'::jsonb where id = '83000000-0000-4000-8000-000000000001' $$,
  '42501', null, 'service_role cannot change null undo to jsonb null on a notify-band row (42501)'
);
reset role;

select throws_ok(
  $$ update public.activities set payload = '{"x":1}'::jsonb where id = '83000000-0000-4000-8000-000000000002' $$,
  '42501', null, 'table owner cannot update audit-band row (42501)'
);
select throws_ok(
  $$ delete from public.activities where id = '83000000-0000-4000-8000-000000000002' $$,
  '42501', null, 'table owner cannot delete audit-band row while its Space exists (42501)'
);
select throws_ok(
  $$ truncate table public.activities, public.activity_undo_receipts, public.notification_deliveries $$,
  '42501', null, 'table owner cannot TRUNCATE activities (42501)'
);
select throws_ok(
  $$ truncate table public.spaces cascade $$,
  '42501', null, 'TRUNCATE spaces CASCADE is refused once activities is attached (42501)'
);
select lives_ok(
  $$ update public.activities set status = 'read' where id = '83000000-0000-4000-8000-000000000001' $$,
  'table owner can change status on a notify-band row'
);
select throws_ok(
  $$ update public.activities set band = 'audit', status = null, user_id = null, priority = 4 where id = '83000000-0000-4000-8000-000000000001' $$,
  '42501', null, 'table owner cannot change band or any non-status column on a notify-band row (42501)'
);
select lives_ok(
  $$ delete from public.activities where id = '83000000-0000-4000-8000-000000000003' $$,
  'table owner can delete a notify-band row (retention sweep path)'
);

select set_config('request.jwt.claims', (select claims from p where who = 'a'), true);
set local role authenticated;
select ok(
  exists (
    select 1 from realtime.messages m
    where m.topic = (select topic from p where who = 'a')
      and m.payload ->> 'table' = 'activities'
      and m.payload ->> 'operation' = 'INSERT'
      and (m.payload -> 'record' ->> 'id') = '83000000-0000-4000-8000-000000000001'
  ),
  'activities broadcast reaches owner topic with table, operation and key'
);
select is(
  (select count(*)::int from realtime.messages m
   where m.topic = (select topic from p where who = 'b')
     and m.payload ->> 'table' = 'activities'),
  0,
  'activities broadcast for Space B is invisible to Space A'
);
reset role;

select set_config('request.jwt.claims', (select claims from p where who = 'b'), true);
set local role authenticated;
select ok(
  exists (
    select 1 from realtime.messages m
    where m.topic = (select topic from p where who = 'b')
      and m.payload ->> 'table' = 'activities'
      and m.payload ->> 'operation' = 'INSERT'
      and (m.payload -> 'record' ->> 'id') = '84000000-0000-4000-8000-000000000001'
  ),
  'activities broadcast reaches Space B owner topic (positive control)'
);
select is(
  (select count(*)::int from realtime.messages m
   where m.topic = (select topic from p where who = 'a')
     and m.payload ->> 'table' = 'activities'),
  0,
  'activities broadcast for Space A is invisible to Space B'
);
reset role;

insert into public.accounts (id, space_id, name, kind, classification, currency)
select
  case who when 'a' then '85000000-0000-4000-8000-000000000001'::uuid else '85000000-0000-4000-8000-000000000002'::uuid end,
  space_id, 'Cascade Current', 'checking', 'asset', 'GBP'
from p;

insert into public.import_batches (id, space_id, account_id, source, file_path, file_sha256, signage, status)
select
  case who when 'a' then '85000000-0000-4000-8000-000000000011'::uuid else '85000000-0000-4000-8000-000000000012'::uuid end,
  space_id,
  case who when 'a' then '85000000-0000-4000-8000-000000000001'::uuid else '85000000-0000-4000-8000-000000000002'::uuid end,
  'csv', 'vault/cascade.csv', repeat('c', 64), 'outflow_negative', 'completed'
from p;

insert into public.transactions (id, space_id, account_id, booked_date, amount_minor, currency, status, raw_description, import_batch_id)
select
  case who when 'a' then '85000000-0000-4000-8000-000000000021'::uuid else '85000000-0000-4000-8000-000000000022'::uuid end,
  space_id,
  case who when 'a' then '85000000-0000-4000-8000-000000000001'::uuid else '85000000-0000-4000-8000-000000000002'::uuid end,
  date '2026-11-01', -1000, 'GBP', 'posted', 'Cascade txn',
  case who when 'a' then '85000000-0000-4000-8000-000000000011'::uuid else '85000000-0000-4000-8000-000000000012'::uuid end
from p;

insert into public.transaction_splits (space_id, transaction_id, amount_minor, currency)
select
  space_id,
  case who when 'a' then '85000000-0000-4000-8000-000000000021'::uuid else '85000000-0000-4000-8000-000000000022'::uuid end,
  split_amt, 'GBP'
from p cross join (values (-600), (-400)) as v(split_amt);

insert into public.tags (id, space_id, name)
select
  case who when 'a' then '85000000-0000-4000-8000-000000000031'::uuid else '85000000-0000-4000-8000-000000000032'::uuid end,
  space_id, 'CascadeTag'
from p;

insert into public.transaction_tags (space_id, transaction_id, tag_id)
select
  space_id,
  case who when 'a' then '85000000-0000-4000-8000-000000000021'::uuid else '85000000-0000-4000-8000-000000000022'::uuid end,
  case who when 'a' then '85000000-0000-4000-8000-000000000031'::uuid else '85000000-0000-4000-8000-000000000032'::uuid end
from p;

insert into public.attachments (space_id, transaction_id, path, kind)
select
  space_id,
  case who when 'a' then '85000000-0000-4000-8000-000000000021'::uuid else '85000000-0000-4000-8000-000000000022'::uuid end,
  'vault/cascade-receipt.pdf', 'receipt'
from p;

select lives_ok(
  $$ delete from auth.users where id = '81111111-1111-4111-8111-111111111111';
     set constraints all immediate; $$,
  '[control:B07-S3-ACTIVITIES-SCHEMA] deleting auth user of Space A cascades cleanly across all six S3 tables and activities_append_only'
);
select is(
  (select count(*)::int from public.activities where space_id = (select space_id from p where who = 'a')),
  0,
  'Space cascade removes all activities of both notify and audit bands for Space A'
);
select is(
  (select count(*)::int from public.transaction_splits where space_id = (select space_id from p where who = 'a')),
  0,
  'Space cascade removes all transaction_splits for Space A'
);
select is(
  (select count(*)::int from public.tags where space_id = (select space_id from p where who = 'a')),
  0,
  'Space cascade removes all tags for Space A'
);
select is(
  (select count(*)::int from public.transaction_tags where space_id = (select space_id from p where who = 'a')),
  0,
  'Space cascade removes all transaction_tags for Space A'
);
select is(
  (select count(*)::int from public.attachments where space_id = (select space_id from p where who = 'a')),
  0,
  'Space cascade removes all attachments for Space A'
);
select is(
  (select count(*)::int from public.import_batches where space_id = (select space_id from p where who = 'a')),
  0,
  'Space cascade removes all import_batches for Space A'
);
select is(
  (select count(*)::int from public.activities where id = '84000000-0000-4000-8000-000000000001'),
  1,
  'Space cascade leaves Space B activities intact (positive control)'
);
select is(
  array[
    (select count(*)::int from public.transaction_splits where space_id = (select space_id from p where who = 'b')),
    (select count(*)::int from public.tags where space_id = (select space_id from p where who = 'b')),
    (select count(*)::int from public.transaction_tags where space_id = (select space_id from p where who = 'b')),
    (select count(*)::int from public.attachments where space_id = (select space_id from p where who = 'b')),
    (select count(*)::int from public.import_batches where space_id = (select space_id from p where who = 'b'))
  ],
  array[2, 1, 1, 1, 1],
  'Space cascade leaves Space B rows across all five Ledger and import S3 tables intact (positive control)'
);

select * from finish();
rollback;
