-- Context: Platform · Block: B02/S3 · Band: 00–09
-- Broadcast-from-DB on private per-Space topics (D46, ADR 0005 D1; 09_realtime.sql): a `spaces`
-- update lands in realtime.messages on `space:<id>`, whoever wrote it, and of the Users only the
-- owner of that Space reads it; another User reads nothing of it, and anon, sumdoor_jobs and
-- sumdoor_service read no broadcast. No table is published for Postgres Changes. The trigger function
-- also skips global rows and rows whose Space is gone (the erasure cascade).
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
-- The acting roles below call pgTAP as themselves: its functions belong to supabase_admin and stay
-- executable by PUBLIC; sumdoor_api needs only USAGE on extensions, for this transaction only.
grant usage on schema extensions to sumdoor_api;
-- The owner may administer the runtime roles but not act as them (PostgreSQL 16+; AGENTS.md §9).
grant sumdoor_api, sumdoor_service, sumdoor_jobs to postgres with set true, inherit false;

select plan(36);

insert into auth.users (id, email) values
  ('11111111-1111-4111-8111-111111111111', 'realtime-owner@test.sumdoor.localhost'),
  ('22222222-2222-4222-8222-222222222222', 'realtime-other@test.sumdoor.localhost');
create temporary table topic on commit drop as
  select case s.owner_id when '11111111-1111-4111-8111-111111111111' then 'owner' else 'other' end as who,
         s.id as space_id, 'space:' || s.id::text as name
  from public.spaces s
  where s.owner_id in ('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222');
grant select on topic to public;

-- ── Wiring ────────────────────────────────────────────────────────────────────────────────────────
select ok(
  (select p.prosecdef and p.proconfig = array['search_path=""']
   from pg_proc p where p.oid = 'private.broadcast_space_change()'::regprocedure),
  'broadcast_space_change is SECURITY DEFINER with an empty search_path'
);
select is_empty(
  $$ select r from unnest(array['anon','authenticated','service_role','sumdoor_api','sumdoor_service','sumdoor_jobs']) r
     where has_function_privilege(r, 'private.broadcast_space_change()', 'EXECUTE') $$,
  'broadcast_space_change is executable by no runtime role (a trigger)'
);
select is(
  (select pg_get_triggerdef(t.oid) from pg_trigger t
   where t.tgrelid = 'public.spaces'::regclass and t.tgname = 'spaces_broadcast'),
  'CREATE TRIGGER spaces_broadcast AFTER UPDATE ON public.spaces FOR EACH ROW EXECUTE FUNCTION private.broadcast_space_change(''id'')',
  'spaces broadcasts its updates, row by row, keyed on its id'
);
select is_empty(
  $$ select schemaname || '.' || tablename from pg_publication_tables where schemaname in ('public', 'private') $$,
  'no public or private table is published: never Postgres Changes (D46)'
);
select is(
  (select string_agg(polname || ' ' || polpermissive || ' ' || polcmd::text || ' ' || polroles::regrole[]::text, '; ')
   from pg_policy where polrelid = 'realtime.messages'::regclass),
  'space_topics_receive_own true r {authenticated}',
  'realtime.messages has one policy: SELECT for authenticated; no client may broadcast'
);
select lives_ok(
  $$ insert into realtime.messages (topic, extension, private) values ('probe:partition', 'broadcast', true) $$,
  'a realtime.messages partition covers today (broadcasts would otherwise be dropped with a warning)'
);

-- ── Two Users ─────────────────────────────────────────────────────────────────────────────────────
select set_config('request.jwt.claims',
  '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);
set local role authenticated;
select lives_ok($$ update public.spaces set name = 'Broadcast me' $$, 'the owner updates their Space');
reset role;
select results_eq(
  $$ select m.event, m.private, m.payload ->> 'table', m.payload #>> '{record,name}', m.payload #>> '{record,id}'
     from realtime.messages m
     where m.topic = (select name from topic where who = 'owner') and m.payload ->> 'table' = 'spaces' $$,
  $$ select 'UPDATE'::text, true, 'spaces'::text, 'Broadcast me'::text, space_id::text from topic where who = 'owner' $$,
  'the update is broadcast once, privately, on the owner''s space:<id> topic'
);
-- Only broadcasts are received: a message of another extension on the owner's own topic stays hidden.
insert into realtime.messages (topic, extension, private)
select name, 'presence', true from topic where who = 'owner';
select is(
  (select count(*)::int from realtime.messages
   where topic = (select name from topic where who = 'owner') and extension = 'presence'),
  1, 'control: a presence message sits on the owner''s topic'
);

select set_config('request.jwt.claims',
  '{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated"}', true);
set local role authenticated;
select lives_ok($$ update public.spaces set name = 'Other' $$, 'the other User updates their Space');
select is(
  (select count(*)::int from realtime.messages where topic = (select name from topic where who = 'owner')), 0,
  'the other User reads nothing on the owner''s topic'
);
select is(
  (select count(*)::int from realtime.messages
   where topic = (select name from topic where who = 'other') and payload ->> 'table' = 'spaces'), 1,
  'the other User reads their own topic'
);
reset role;

-- A job's write broadcasts too: the trigger, not the writer, holds the realtime grant.
set local role sumdoor_jobs;
select lives_ok(
  $$ update public.spaces set settings = '{"sankey":{"basis":"posted"}}'
     where id = (select space_id from topic where who = 'owner') $$,
  'sumdoor_jobs updates the owner''s Space'
);
reset role;
set local role sumdoor_service;
select lives_ok(
  $$ update public.spaces set plan = 'comp' where id = (select space_id from topic where who = 'owner') $$,
  'a service transaction updates the owner''s Space'
);
reset role;

select set_config('request.jwt.claims',
  '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);
set local role authenticated;
select is(
  (select count(*)::int from realtime.messages
   where topic = (select name from topic where who = 'owner') and payload ->> 'table' = 'spaces'), 3,
  'the owner reads all three broadcasts on their topic, whoever wrote'
);
select is(
  (select array_agg(distinct topic) from realtime.messages), (select array_agg(name) from topic where who = 'owner'),
  'an unfiltered read shows the owner only their own topic'
);
select is(
  (select count(*)::int from realtime.messages where extension <> 'broadcast'), 0,
  'the owner reads broadcasts only: the presence message on their own topic is not shown'
);
reset role;

-- A topic that is not a Space id is refused, not raised on.
insert into realtime.messages (topic, extension, private) values ('space:not-a-uuid', 'broadcast', true);
select set_config('request.jwt.claims',
  '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);
set local role authenticated;
select lives_ok($$ select count(*) from realtime.messages $$, 'a malformed topic raises nothing for a reader');
select throws_ok(
  $$ insert into realtime.messages (topic, extension, private)
     select name, 'broadcast', true from topic where who = 'owner' $$,
  '42501', null, 'a client cannot broadcast on its own Space topic'
);
reset role;

-- Roles that read no broadcast.
set local role anon;
select is((select count(*)::int from realtime.messages), 0, 'anon reads no broadcast');
reset role;
set local role sumdoor_jobs;
select throws_ok('select count(*) from realtime.messages', '42501', null, 'sumdoor_jobs is refused on realtime.messages');
reset role;
set local role sumdoor_service;
select throws_ok('select count(*) from realtime.messages', '42501', null,
  'sumdoor_service is refused on realtime.messages');
reset role;

-- ── The trigger on a later Space table ────────────────────────────────────────────────────────────
create table public.realtime_probe (
  id integer primary key, space_id uuid references public.spaces (id) on delete cascade, note text
);
create trigger realtime_probe_broadcast after insert or update or delete on public.realtime_probe
  for each row execute function private.broadcast_space_change();
insert into public.realtime_probe values (1, (select space_id from topic where who = 'other'), 'row');
select is(
  (select count(*)::int from realtime.messages
   where topic = (select name from topic where who = 'other') and payload ->> 'table' = 'realtime_probe'),
  1, 'a Space table broadcasts on its space_id topic'
);
insert into public.realtime_probe values (2, null, 'global row');
select is(
  (select count(*)::int from realtime.messages where payload ->> 'table' = 'realtime_probe'), 1,
  'a row with no Space is not broadcast'
);
delete from public.realtime_probe where id = 1;
select is(
  (select count(*)::int from realtime.messages
   where topic = (select name from topic where who = 'other') and payload ->> 'table' = 'realtime_probe'
     and payload ->> 'operation' = 'DELETE' and payload #>> '{old_record,note}' = 'row'),
  1, 'a deleted row of a Space table is broadcast on its Space topic, from the old row'
);
insert into public.realtime_probe values (3, (select space_id from topic where who = 'other'), 'cascaded');
delete from public.spaces where id = (select space_id from topic where who = 'other');
select is((select count(*)::int from public.realtime_probe where id = 3), 0,
  'control: deleting the Space removed its row of the Space table');
select is(
  (select count(*)::int from realtime.messages
   where topic = (select name from topic where who = 'other') and payload ->> 'operation' = 'DELETE'
     and payload #>> '{old_record,note}' = 'cascaded'),
  0, 'the erasure cascade broadcasts nothing: the Space is gone (I27)'
);
create table public.realtime_probe_wired_wrong (id integer primary key);
create trigger realtime_probe_wired_wrong_broadcast after insert on public.realtime_probe_wired_wrong
  for each row execute function private.broadcast_space_change();
select throws_ok($$ insert into public.realtime_probe_wired_wrong values (1) $$, '42703', null,
  'a trigger argument naming a missing column raises instead of broadcasting nowhere');

create table public.realtime_key_probe (id text primary key, space_id uuid, secret text);
create trigger key_probe after insert or update or delete on public.realtime_key_probe
  for each row execute function private.broadcast_space_change('space_id', 'id');
insert into public.realtime_key_probe select 'before', space_id, 'private' from topic where who = 'owner';
update public.realtime_key_probe set id = 'after', secret = 'changed';
delete from public.realtime_key_probe;
insert into public.realtime_key_probe values ('global', null, 'private');
insert into public.realtime_key_probe select 'erased', space_id, 'private' from topic where who = 'other';
select results_eq(
  $$ select event, private, topic, payload ->> 'id' = id::text, payload - 'id'
     from realtime.messages where payload ->> 'table' = 'realtime_key_probe' order by event $$,
  $$ select op, true, name, true, jsonb_build_object(
       'schema', 'public', 'table', 'realtime_key_probe', 'operation', op,
       'record', current_key, 'old_record', previous_key)
     from topic cross join (values
       ('DELETE', null, '{"id":"after"}'::jsonb),
       ('INSERT', '{"id":"before"}'::jsonb, null),
       ('UPDATE', '{"id":"after"}'::jsonb, '{"id":"before"}'::jsonb)
     ) changes(op, current_key, previous_key) where who = 'owner' order by op $$,
  '[control:RT-KEYS] each private event carries the message ID and only the applicable row IDs'
);

create table public.realtime_bad_mode (id integer, space_id uuid, secret text);
create trigger bad_mode after insert on public.realtime_bad_mode
  for each row execute function private.broadcast_space_change('space_id', 'ids');
select throws_ok(
  $$ insert into public.realtime_bad_mode select 1, space_id, 'private' from topic where who = 'owner' $$,
  '22023', null, '[control:RT-MODE] an unknown mode fails before delivery'
);
create or replace trigger bad_mode after insert on public.realtime_bad_mode
  for each row execute function private.broadcast_space_change('space_id', '');
select throws_ok(
  $$ insert into public.realtime_bad_mode select 2, space_id, 'private' from topic where who = 'owner' $$,
  '22023', null, 'an empty mode fails before delivery'
);
create or replace trigger bad_mode after insert on public.realtime_bad_mode
  for each row execute function private.broadcast_space_change('space_id', 'ID');
select throws_ok(
  $$ insert into public.realtime_bad_mode select 3, space_id, 'private' from topic where who = 'owner' $$,
  '22023', null, 'uppercase ID fails before delivery'
);
create or replace trigger bad_mode after insert on public.realtime_bad_mode
  for each row execute function private.broadcast_space_change('', 'id');
select throws_ok(
  $$ insert into public.realtime_bad_mode select 4, space_id, 'private' from topic where who = 'owner' $$,
  '42703', null, 'an empty Space column name fails even with a valid mode'
);
create or replace trigger bad_mode after insert on public.realtime_bad_mode
  for each row execute function private.broadcast_space_change('space_id', 'id', 'extra');
select throws_ok(
  $$ insert into public.realtime_bad_mode select 5, space_id, 'private' from topic where who = 'owner' $$,
  '22023', null, '[control:RT-ARGS] a third argument fails even with a valid mode'
);
alter table public.realtime_bad_mode drop column id;
create or replace trigger bad_mode after insert on public.realtime_bad_mode
  for each row execute function private.broadcast_space_change('space_id', 'id');
select throws_ok(
  $$ insert into public.realtime_bad_mode select space_id, 'private' from topic where who = 'owner' $$,
  '42703', 'private.broadcast_space_change: public.realtime_bad_mode has no column id',
  '[control:RT-ID] key delivery requires an id column'
);
select is_empty(
  $$ select 1 from realtime.messages where payload ->> 'table' = 'realtime_bad_mode' $$,
  '[control:RT-EMPTY] no invalid trigger writes a message'
);

select * from finish();
rollback;
