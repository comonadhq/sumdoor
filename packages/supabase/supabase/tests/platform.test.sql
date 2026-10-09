-- Context: Platform · Block: B02/S3
-- The staff plane of 06_private_platform.sql (ADR 0009 D3, D6; DZ-81): platform_admin is never
-- self-granted, platform_audit is written only by private.record_platform_operation() and changed
-- only by its two app.privacy_op writers, and platform_settings is reached only on a service
-- transaction, as superAdminProcedure reaches it.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
-- pgTAP's functions, when this transaction creates them, start callable by no one (DS-73); the acting
-- roles below need them, for this transaction only.
grant execute on all functions in schema extensions to public;
grant usage on schema extensions to nech_api;
-- The owner may administer the runtime roles but not act as them (PostgreSQL 16+; AGENTS.md §9).
grant nech_api, nech_service, nech_jobs to postgres with set true, inherit false;

select plan(71);

-- Admin A (governance), admin B (support only, granted below), a plain User C, and D, whose
-- deletion shows platform_settings.updated_by going null.
insert into auth.users (id, email) values
  ('11111111-1111-4111-8111-111111111111', 'platform-a@test.nech.localhost'),
  ('22222222-2222-4222-8222-222222222222', 'platform-b@test.nech.localhost'),
  ('33333333-3333-4333-8333-333333333333', 'platform-c@test.nech.localhost'),
  ('44444444-4444-4444-8444-444444444444', 'platform-d@test.nech.localhost');

-- ── Shape ─────────────────────────────────────────────────────────────────────────────────────────
select has_table('private', 'platform_admin', 'private.platform_admin exists');
select has_table('private', 'platform_audit', 'private.platform_audit exists');
select has_table('private', 'platform_settings', 'private.platform_settings exists');
select is_empty(
  $$ select c.relname from pg_class c
     where c.oid in ('private.platform_admin'::regclass, 'private.platform_audit'::regclass,
                     'private.platform_settings'::regclass)
       and not (c.relrowsecurity and c.relforcerowsecurity) $$,
  'every platform table is ENABLE + FORCE ROW LEVEL SECURITY'
);
select columns_are('private', 'platform_admin', array['user_id', 'capabilities', 'granted_at', 'granted_by'],
  'platform_admin has exactly the contract''s columns');
select columns_are('private', 'platform_audit',
  array['id', 'admin_id', 'capability', 'door', 'target_kind', 'target_id', 'space_id', 'before', 'after',
        'request_id', 'at'],
  'platform_audit has exactly the contract''s columns');
select columns_are('private', 'platform_settings', array['key', 'value', 'updated_by', 'updated_at'],
  'platform_settings has exactly the contract''s columns');

-- ── Grants ────────────────────────────────────────────────────────────────────────────────────────
create function pg_temp.holdings(tbl regclass) returns text[] language sql as $$
  select coalesce(array_agg(r || ':' || p order by r, p), '{}')
  from unnest(array['anon','authenticated','nech_api','nech_service','nech_jobs']) r,
       unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p
  where case when p in ('SELECT', 'INSERT', 'UPDATE', 'REFERENCES')
             then has_any_column_privilege(r, tbl, p)
             else has_table_privilege(r, tbl, p) end
$$;
select is(pg_temp.holdings('private.platform_admin'),
  array['nech_service:DELETE', 'nech_service:INSERT', 'nech_service:SELECT', 'nech_service:UPDATE'],
  'platform_admin: DML to nech_service only');
select is(pg_temp.holdings('private.platform_audit'), array['nech_service:SELECT'],
  'platform_audit: SELECT to nech_service only; no role writes it in its own name');
select is(pg_temp.holdings('private.platform_settings'),
  array['nech_service:DELETE', 'nech_service:INSERT', 'nech_service:SELECT', 'nech_service:UPDATE'],
  'platform_settings: DML to nech_service only; nothing to authenticated or nech_jobs');

create function pg_temp.executors(fn regprocedure) returns text[] language sql as $$
  select coalesce(array_agg(r order by r), '{}')
  from unnest(array['anon','authenticated','nech_api','nech_service','nech_jobs']) r
  where has_function_privilege(r, fn, 'EXECUTE')
$$;
select is(pg_temp.executors('private.record_platform_operation(text,text,text,text,uuid,jsonb,jsonb,text)'),
  array['nech_service'], 'record_platform_operation: EXECUTE to nech_service only');
select is(pg_temp.executors('private.guard_platform_admin()'), '{}'::text[],
  'guard_platform_admin: executable by no role (a trigger)');
select is(pg_temp.executors('private.platform_audit_append_only()'), '{}'::text[],
  'platform_audit_append_only: executable by no role (a trigger)');
select ok(
  (select p.prosecdef and p.proconfig = array['search_path=""']
   from pg_proc p where p.oid = 'private.record_platform_operation(text,text,text,text,uuid,jsonb,jsonb,text)'::regprocedure),
  'record_platform_operation is SECURITY DEFINER with an empty search_path'
);

-- ── platform_admin: never self-granted ────────────────────────────────────────────────────────────
-- The owner-run bootstrap: no acting User.
select lives_ok(
  $$ insert into private.platform_admin (user_id, capabilities)
     values ('11111111-1111-4111-8111-111111111111', array['governance']) $$,
  'the bootstrap writes the first Platform Admin with no acting User'
);
select is(
  (select granted_by from private.platform_admin where user_id = '11111111-1111-4111-8111-111111111111'),
  null, 'the first Platform Admin has no granter'
);
select throws_ok(
  $$ insert into private.platform_admin (user_id, capabilities)
     values ('33333333-3333-4333-8333-333333333333', '{}') $$,
  '23514', null, 'capabilities may not be empty'
);
select throws_ok(
  $$ insert into private.platform_admin (user_id, capabilities)
     values ('33333333-3333-4333-8333-333333333333', array['owner']) $$,
  '23514', null, 'a capability outside governance and support is refused'
);
select throws_ok(
  $$ insert into private.platform_admin (user_id, capabilities)
     values ('33333333-3333-4333-8333-333333333333', array['governance', null]) $$,
  '23514', null, 'a null capability is refused'
);
select throws_ok(
  $$ insert into private.platform_admin (user_id, capabilities, granted_by)
     values ('33333333-3333-4333-8333-333333333333', array['support'], '33333333-3333-4333-8333-333333333333') $$,
  '23514', null, 'granted_by may never be the row''s own User'
);

-- The superadmin door: nech_service on a service transaction with app.audit_actor_id.
set local role nech_service;
select set_config('app.audit_actor_id', '11111111-1111-4111-8111-111111111111', true);
select throws_ok(
  $$ update private.platform_admin set capabilities = array['governance', 'support']
     where user_id = '11111111-1111-4111-8111-111111111111' $$,
  '42501', 'private.platform_admin: a Platform Admin cannot grant themselves',
  'a Platform Admin cannot widen their own row'
);
select lives_ok(
  $$ insert into private.platform_admin (user_id, capabilities)
     values ('22222222-2222-4222-8222-222222222222', array['support']) $$,
  'a governance Platform Admin grants another User'
);
reset role;
select is(
  (select granted_by from private.platform_admin where user_id = '22222222-2222-4222-8222-222222222222'),
  '11111111-1111-4111-8111-111111111111'::uuid, 'the grant is stamped with the acting admin'
);
set local role nech_service;
select set_config('app.audit_actor_id', '22222222-2222-4222-8222-222222222222', true);
select throws_ok(
  $$ insert into private.platform_admin (user_id, capabilities)
     values ('33333333-3333-4333-8333-333333333333', array['governance']) $$,
  '42501', 'private.platform_admin: only a Platform Admin holding governance grants capabilities',
  'a support-only Platform Admin cannot grant'
);
select set_config('app.audit_actor_id', '33333333-3333-4333-8333-333333333333', true);
select throws_ok(
  $$ insert into private.platform_admin (user_id, capabilities)
     values ('44444444-4444-4444-8444-444444444444', array['support']) $$,
  '42501', null, 'a User who is not a Platform Admin cannot grant'
);
-- Without app.audit_actor_id, the JWT subject is the acting User.
select set_config('app.audit_actor_id', '', true);
select set_config('request.jwt.claims',
  '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated","aal":"aal2"}', true);
select throws_ok(
  $$ update private.platform_admin set capabilities = array['governance', 'support']
     where user_id = '11111111-1111-4111-8111-111111111111' $$,
  '42501', null, 'the JWT subject cannot widen their own row either'
);
reset role;
select set_config('request.jwt.claims', '', true);

-- ── platform_audit: the single writer ─────────────────────────────────────────────────────────────
set local role nech_service;
select set_config('app.audit_actor_id', '11111111-1111-4111-8111-111111111111', true);
select lives_ok(
  $$ select private.record_platform_operation('governance', 'merchants_approve', 'merchants', 'm-1', null,
       '{"status":"pending"}', '{"status":"approved"}', 'req-1') $$,
  'nech_service records a governance write by the acting admin'
);
select throws_ok(
  $$ select private.record_platform_operation('support', 'support_lookup', 'spaces', 's-1', null, null, null,
       'req-2') $$,
  '42501', null, 'a capability the acting admin lacks is refused'
);
select throws_ok(
  $$ select private.record_platform_operation(null, 'merchants_approve', 'merchants', 'm-1', null, null, null,
       'req-3') $$,
  '22023', null, 'an admin''s write names its capability'
);
select throws_ok(
  $$ select private.record_platform_operation('owner', 'merchants_approve', 'merchants', 'm-1', null, null, null,
       'req-4') $$,
  '22023', null, 'an unknown capability raises 22023'
);
select throws_ok(
  $$ select private.record_platform_operation('governance', '', 'merchants', 'm-1', null, null, null, 'req-5') $$,
  '23514', null, 'an empty door is refused'
);
select set_config('app.audit_actor_id', '', true);
select throws_ok(
  $$ select private.record_platform_operation('governance', 'merchants_approve', 'merchants', 'm-1', null, null,
       null, 'req-6') $$,
  '42501', null, 'a capability write with no acting admin is refused'
);
select lives_ok(
  $$ select private.record_platform_operation(null, 'erase_space', 'platform_settings', 'saltedge.test_access',
       '55555555-5555-4555-8555-555555555555', '{"countries":["GB"]}', null, 'run-1') $$,
  'a system write carries no actor and no capability'
);
select throws_ok(
  $$ insert into private.platform_audit (door, target_kind, target_id, request_id)
     values ('x', 'y', 'z', 'req-7') $$,
  '42501', null, 'nech_service cannot INSERT past the writer'
);
select throws_ok($$ update private.platform_audit set door = 'x' $$, '42501', null,
  'nech_service cannot UPDATE the trail');
select throws_ok($$ delete from private.platform_audit $$, '42501', null, 'nech_service cannot DELETE the trail');
select throws_ok($$ truncate private.platform_audit $$, '42501', null, 'nech_service cannot TRUNCATE the trail');
reset role;
select results_eq(
  $$ select admin_id, capability, door, at from private.platform_audit where request_id = 'req-1' $$,
  $$ values ('11111111-1111-4111-8111-111111111111'::uuid, 'governance'::text, 'merchants_approve'::text, now()) $$,
  'read-back: the row names the acting admin from app.audit_actor_id, its capability and the transaction time'
);
select results_eq(
  $$ select admin_id, capability, space_id from private.platform_audit where request_id = 'run-1' $$,
  $$ values (null::uuid, null::text, '55555555-5555-4555-8555-555555555555'::uuid) $$,
  'read-back: the system write has neither admin nor capability'
);

set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated","aal":"aal2"}', true);
select throws_ok(
  $$ select private.record_platform_operation('governance', 'x', 'y', 'z', null, null, null, 'r') $$,
  '42501', null, 'authenticated cannot call the writer, even as an AAL2 Platform Admin'
);
reset role;
set local role nech_jobs;
select throws_ok(
  $$ select private.record_platform_operation(null, 'x', 'y', 'z', null, null, null, 'r') $$,
  '42501', null, 'nech_jobs cannot call the writer'
);
reset role;
select set_config('request.jwt.claims', '', true);

-- ── platform_audit: append-only, two app.privacy_op writers ──────────────────────────────────────
-- Fixture rows written as the table owner, which the grants do not stop: the trigger must.
insert into private.platform_audit (id, admin_id, capability, door, target_kind, target_id, space_id, before,
                                    after, request_id, at)
values
  ('aaaaaaaa-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 'governance', 'd', 'k', 't',
   '66666666-6666-4666-8666-666666666666', '{"a":1}', '{"a":2}', 'fixture-redact', now()),
  ('aaaaaaaa-0000-4000-8000-000000000002', '11111111-1111-4111-8111-111111111111', 'governance', 'd', 'k', 't',
   null, null, null, 'fixture-old', now() - interval '6 years 1 day'),
  ('aaaaaaaa-0000-4000-8000-000000000003', '11111111-1111-4111-8111-111111111111', 'governance', 'd', 'k', 't',
   null, null, null, 'fixture-young', now() - interval '5 years 364 days');

select throws_ok(
  $$ update private.platform_audit set door = 'rewritten' where request_id = 'fixture-redact' $$,
  '42501', 'private.platform_audit is append-only: UPDATE refused outside its app.privacy_op writers',
  'an UPDATE outside app.privacy_op is refused, the table owner included'
);
select throws_ok(
  $$ update private.platform_audit set space_id = null, before = null, after = null
     where request_id = 'fixture-redact' $$,
  '42501', null, 'even a redaction is refused without app.privacy_op'
);
select throws_ok(
  $$ delete from private.platform_audit where request_id = 'fixture-old' $$,
  '42501', 'private.platform_audit is append-only: DELETE refused outside its app.privacy_op writers',
  'a DELETE outside app.privacy_op is refused, the table owner included'
);
select throws_ok($$ truncate private.platform_audit $$, '42501',
  'private.platform_audit is append-only: TRUNCATE refused outside its app.privacy_op writers',
  'TRUNCATE is refused, the table owner included');

-- The redaction writer's shape (private.redact_platform_audit, B31).
select set_config('app.privacy_op', 'redact_platform_audit', true);
select throws_ok(
  $$ update private.platform_audit set door = 'rewritten' where request_id = 'fixture-redact' $$,
  '42501', null, 'under redact_platform_audit, an UPDATE of any other column is refused'
);
select throws_ok(
  $$ update private.platform_audit set space_id = null where request_id = 'fixture-redact' $$,
  '42501', null, 'under redact_platform_audit, a partial redaction is refused'
);
select lives_ok(
  $$ update private.platform_audit set space_id = null, before = null, after = null
     where space_id = '66666666-6666-4666-8666-666666666666' $$,
  'under redact_platform_audit, nulling space_id, before and after is admitted'
);
select throws_ok(
  $$ delete from private.platform_audit where request_id = 'fixture-old' $$,
  '42501', null, 'under redact_platform_audit, a DELETE is refused'
);
select results_eq(
  $$ select space_id, before, after, door from private.platform_audit where request_id = 'fixture-redact' $$,
  $$ values (null::uuid, null::jsonb, null::jsonb, 'd'::text) $$,
  'read-back: the row is redacted and otherwise unchanged'
);

-- The retention writer's shape (private.retention_apply, B31): rows older than P6Y only.
select set_config('app.privacy_op', 'retention_apply', true);
select throws_ok(
  $$ delete from private.platform_audit where request_id = 'fixture-young' $$,
  '42501', null, 'under retention_apply, a row younger than 6 years is refused'
);
select lives_ok(
  $$ delete from private.platform_audit where request_id = 'fixture-old' $$,
  'under retention_apply, a row older than 6 years is deleted'
);
select throws_ok(
  $$ update private.platform_audit set space_id = null, before = null, after = null
     where request_id = 'fixture-young' $$,
  '42501', null, 'under retention_apply, an UPDATE is refused'
);
select set_config('app.privacy_op', 'something_else', true);
select throws_ok(
  $$ delete from private.platform_audit where request_id = 'fixture-young' $$,
  '42501', null, 'an unknown app.privacy_op value admits nothing'
);
select set_config('app.privacy_op', '', true);
select is(
  (select array_agg(request_id order by request_id) from private.platform_audit where request_id like 'fixture-%'),
  array['fixture-redact', 'fixture-young'], 'read-back: only the 6-year-old row is gone'
);

-- The trigger's window is the table's clause, and only the admitted writers mention the GUC.
select is(
  (select (substring(obj_description('private.platform_audit'::regclass, 'pg_class') from 'retention: (\{.*\})\s*$')::jsonb)
          #>> '{rules,0,keep}'),
  'P6Y', 'the retention clause keeps rows P6Y, the window the trigger admits'
);
create function pg_temp.privacy_op_functions() returns setof text language sql as $$
  select p.oid::regprocedure::text
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname not like 'pg\_temp%' and n.nspname not like 'pg\_toast%'
    and n.nspname not in ('pg_catalog', 'information_schema')
    and (p.prosrc like '%privacy_op%' or array_to_string(p.proconfig, ',') like '%privacy_op%')
    and not (n.nspname = 'private'
             and p.proname in ('platform_audit_append_only', 'redact_platform_audit', 'retention_apply'))
$$;
select is_empty('select * from pg_temp.privacy_op_functions()',
  'no function but the trigger and its two admitted writers mentions app.privacy_op');
create function private.platform_probe_rogue() returns void language plpgsql as $$
begin
  perform set_config('app.privacy_op', 'retention_apply', true);
end;
$$;
select set_eq('select * from pg_temp.privacy_op_functions()', array['private.platform_probe_rogue()'],
  'planted: a function that sets app.privacy_op outside the allow-list is caught');
drop function private.platform_probe_rogue();

-- ── platform_settings ─────────────────────────────────────────────────────────────────────────────
-- Keys under `probe.`, never a real Provider fact such as saltedge.test_granted_at, so a stack that
-- already holds one changes nothing here.
set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated","aal":"aal2"}', true);
select throws_ok('select * from private.platform_settings', '42501', null,
  'authenticated is refused on platform_settings, even as an AAL2 Platform Admin');
select throws_ok(
  $$ insert into private.platform_settings (key, value) values ('probe.platform_test_granted_at', '"2026-10-09"') $$,
  '42501', null, 'authenticated cannot write platform_settings'
);
reset role;
set local role nech_jobs;
select throws_ok('select * from private.platform_settings', '42501', null, 'nech_jobs is refused on platform_settings');
select throws_ok(
  $$ insert into private.platform_settings (key, value) values ('probe.platform_test_granted_at', '"2026-10-09"') $$,
  '42501', null, 'nech_jobs cannot write platform_settings'
);
reset role;

-- A superAdminProcedure-shaped write: one service transaction with the admin's claims and
-- app.audit_actor_id, the checks it makes, the write and its tee.
set local role nech_service;
select set_config('request.jwt.claims',
  '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated","aal":"aal2"}', true);
select set_config('app.audit_actor_id', '11111111-1111-4111-8111-111111111111', true);
select ok(
  private.is_platform_admin() and private.has_platform_capability('governance') and private.is_aal2(),
  'the service transaction sees the Platform Admin row, its capability and AAL2'
);
select lives_ok(
  $$ insert into private.platform_settings (key, value, updated_by)
     values ('probe.platform_test_granted_at', '"2026-10-09"', '11111111-1111-4111-8111-111111111111');
     select private.record_platform_operation('governance', 'superadmin_settings_set', 'platform_settings',
       'probe.platform_test_granted_at', null, null, '{"value":"2026-10-09"}', 'req-settings') $$,
  'superAdminProcedure-shaped: the write and its tee succeed as nech_service'
);
select throws_ok(
  $$ insert into private.platform_settings (key, value) values ('Not A Key', '1') $$,
  '23514', null, 'a key outside <namespace>.<name> is refused'
);
reset role;
select results_eq(
  $$ select s.value, a.door from private.platform_settings s
     join private.platform_audit a on a.target_id = s.key
     where s.key = 'probe.platform_test_granted_at' $$,
  $$ values ('"2026-10-09"'::jsonb, 'superadmin_settings_set'::text) $$,
  'read-back: the setting landed with its audit row'
);
insert into private.platform_settings (key, value, updated_by, updated_at)
values ('probe.platform_test_counter', '1', '44444444-4444-4444-8444-444444444444', now() - interval '1 day');
update private.platform_settings set value = '2' where key = 'probe.platform_test_counter';
select is((select updated_at from private.platform_settings where key = 'probe.platform_test_counter'), now(),
  'util.set_updated_at() stamps updated_at on update');
delete from auth.users where id = '44444444-4444-4444-8444-444444444444';
select is(
  (select updated_by from private.platform_settings where key = 'probe.platform_test_counter'), null,
  'updated_by goes null when its User is deleted; the global fact stays'
);
select is(
  (select count(*)::int from private.platform_admin where user_id = '22222222-2222-4222-8222-222222222222'), 1,
  'control: admin B''s row is present before B is deleted'
);
delete from auth.users where id = '22222222-2222-4222-8222-222222222222';
select is(
  (select count(*)::int from private.platform_admin where user_id = '22222222-2222-4222-8222-222222222222'), 0,
  'a Platform Admin row is deleted with its User'
);
delete from auth.users where id = '11111111-1111-4111-8111-111111111111';
select is(
  (select count(*)::int from private.platform_audit where admin_id = '11111111-1111-4111-8111-111111111111'), 4,
  'the trail outlives its admin: admin A''s four rows stay after A is deleted (no foreign key)'
);

select * from finish();
rollback;
