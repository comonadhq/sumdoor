-- Context: Connections · Block: B13/S4 · Band: 20–24
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
grant usage on schema extensions to sumdoor_api;
grant sumdoor_api, sumdoor_service, sumdoor_jobs to postgres with set true, inherit false;
select plan(40);

select has_table('private', 'provider_webhooks', '[control:CALLBACK-SHAPE] Connections stores callbacks in private');
select ok((select relrowsecurity and relforcerowsecurity from pg_class
  where oid = 'private.provider_webhooks'::regclass), 'RLS enabled and forced');
select is_empty($$ select from pg_policy where polrelid = 'private.provider_webhooks'::regclass $$,
  'no policies');
select is_empty($$ select from pg_trigger where tgrelid = 'private.provider_webhooks'::regclass $$,
  'no Broadcast or other triggers');
select col_is_pk('private', 'provider_webhooks', 'idempotency_key', 'the sender key is the primary key');
select is((select count(*) from pg_index where indrelid = 'private.provider_webhooks'::regclass),
  1::bigint, 'only the primary key has an index');
select results_eq(
  $$ select attname::text collate "default", format_type(atttypid, atttypmod), attnotnull, col_description(attrelid, attnum)
     from pg_attribute where attrelid = 'private.provider_webhooks'::regclass and attnum > 0 and not attisdropped
     order by attnum $$,
  $$ values
    ('provider', 'text', true, 'who sent the callback; it picks the verifier and the processor'),
    ('event_type', 'text', true, 'the type of the callback as its sender names it; the sender''s adapter reads it to give the signal that processing acts on'),
    ('subject_ref', 'text', false, 'the reference the sender gives what the callback is about — the Provider reference of a Connection, or the Inbox slug of an inbound email — by which processing finds its Connection or Inbox and erasure finds the rows of a Space; null for a callback about neither'),
    ('payload', 'jsonb', true, 'the body as received and verified, stored as parsed JSON, kept for processing and replay'),
    ('received_at', 'timestamp with time zone', true, 'when the callback arrived; its retention counts from it'),
    ('idempotency_key', 'text', true, 'makes a repeated callback a no-op; the key by which processing and replay address the row') $$,
  'exactly the six columns and purposes of B13/S4'
);
select is(substring(obj_description('private.provider_webhooks'::regclass, 'pg_class') from 'retention: .*$'),
  'retention: {"rules":[{"keep":"P90D","from":"received_at","action":"delete"}],"export":false}',
  'I28 · delete after 90 days from receipt, no export');

set local role sumdoor_service;
select lives_ok(
  $$ insert into private.provider_webhooks (provider, event_type, subject_ref, payload, idempotency_key) values
    ('plaid', 'signal', null, '{}', 'plaid:probe'),
    ('saltedge', 'success', 'ref', '{}', 'saltedge:probe'),
    ('resend', 'email.received', 'slug', '{}', 'resend:probe') returning idempotency_key $$,
  'service can store and return a key for each sender');
select results_eq(
  $$ select provider, subject_ref, received_at from private.provider_webhooks
     where idempotency_key in ('plaid:probe', 'resend:probe', 'saltedge:probe') order by provider $$,
  $$ values ('plaid', null::text, now()), ('resend', 'slug', now()), ('saltedge', 'ref', now()) $$,
  'service reads all three callbacks, including a null subject and default receipt time');
select throws_ok(
  $$ insert into private.provider_webhooks (provider, event_type, payload, idempotency_key)
     values ('resend', 'email.received', '{}', 'resend:probe') $$,
  '23505', null, 'a repeated idempotency key is refused');
select throws_ok(
  $$ insert into private.provider_webhooks (provider, event_type, payload, idempotency_key)
     values ('manual', 'other', '{}', 'manual:probe') $$,
  '23514', null, 'an unknown sender is refused');
select throws_ok($$ update private.provider_webhooks set subject_ref = null where idempotency_key = 'resend:probe' $$,
  '42501', null, 'service cannot rewrite a callback');
select throws_ok($$ delete from private.provider_webhooks where idempotency_key = 'resend:probe' $$,
  '42501', null, 'service cannot delete a callback');
reset role;

create function pg_temp.deny_callback_access(persona text) returns setof text language sql as $$
  select throws_ok(statement, '42501', null, 'space_isolation_provider_webhooks · ' || persona || ' cannot ' || action)
  from (values
    ('select', 'select * from private.provider_webhooks'),
    ('insert', 'insert into private.provider_webhooks (provider, event_type, payload, idempotency_key)
                values (''resend'', ''email.received'', ''{}'', ''resend:denied'')'),
    ('update', 'update private.provider_webhooks set subject_ref = null where idempotency_key = ''resend:probe'''),
    ('delete', 'delete from private.provider_webhooks where idempotency_key = ''resend:probe''')
  ) as attempts(action, statement)
$$;
grant execute on function pg_temp.deny_callback_access(text) to public;

set local role anon;
select * from pg_temp.deny_callback_access('anon');
reset role;
set local role sumdoor_api;
select * from pg_temp.deny_callback_access('sumdoor_api');
reset role;
set local role sumdoor_jobs;
select * from pg_temp.deny_callback_access('sumdoor_jobs');
reset role;

insert into auth.users (id, email) values
  ('11111111-1111-4111-8111-111111111111', 'callback-owner@test.sumdoor.localhost'),
  ('22222222-2222-4222-8222-222222222222', 'callback-other@test.sumdoor.localhost'),
  ('33333333-3333-4333-8333-333333333333', 'callback-admin@test.sumdoor.localhost');
insert into private.platform_admin (user_id, capabilities)
values ('33333333-3333-4333-8333-333333333333', array['governance', 'support']);
set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated","aal":"aal2"}';
select * from pg_temp.deny_callback_access('owner');
set local request.jwt.claims = '{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated","aal":"aal2"}';
select * from pg_temp.deny_callback_access('other User');
set local request.jwt.claims = '{"sub":"33333333-3333-4333-8333-333333333333","role":"authenticated","aal":"aal2"}';
select * from pg_temp.deny_callback_access('Platform Admin AAL2');
reset role;

select results_eq(
  $$ update private.provider_webhooks set subject_ref = null where idempotency_key = 'resend:probe' returning subject_ref $$,
  $$ values (null::text) $$, 'table owner can update the same row');
select results_eq(
  $$ delete from private.provider_webhooks where idempotency_key = 'resend:probe' returning idempotency_key $$,
  $$ values ('resend:probe') $$, 'table owner can delete the same row');

select * from finish();
rollback;
