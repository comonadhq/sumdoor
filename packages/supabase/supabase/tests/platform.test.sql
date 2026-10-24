-- Context: Platform · Block: B02/S3 · Band: 00–09
-- The staff plane of 06_private_platform.sql (ADR 0009 D3, D6; DZ-81): platform_admin is never
-- self-granted, platform_audit is written only by private.record_platform_operation() and changed
-- only by its two app.privacy_op writers, and platform_settings is reached only on a service
-- transaction, as superAdminProcedure reaches it.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
-- The acting roles below call pgTAP as themselves: its functions belong to supabase_admin and stay
-- executable by PUBLIC; nech_api needs only USAGE on extensions, for this transaction only.
grant usage on schema extensions to nech_api;
-- The owner may administer the runtime roles but not act as them (PostgreSQL 16+; AGENTS.md §9).
grant nech_api, nech_service, nech_jobs to postgres with set true, inherit false;

select plan(100);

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
-- Every column's type, nullability and default, in column order: the contract row names the
-- columns, 06_private_platform.sql declares the rest.
create function pg_temp.columns_of(tbl regclass)
returns table (col text, typ text, not_null boolean, def text) language sql as $$
  select a.attname::text collate "default", format_type(a.atttypid, a.atttypmod), a.attnotnull,
         pg_get_expr(d.adbin, d.adrelid)
  from pg_attribute a
  left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
  where a.attrelid = tbl and a.attnum > 0 and not a.attisdropped
  order by a.attnum
$$;
select results_eq(
  $$ select * from pg_temp.columns_of('private.platform_admin') $$,
  $$ values ('user_id', 'uuid', true, null::text), ('capabilities', 'text[]', true, null),
            ('granted_at', 'timestamp with time zone', true, 'now()'), ('granted_by', 'uuid', false, null) $$,
  'platform_admin: every column has its type, nullability and default'
);
select results_eq(
  $$ select * from pg_temp.columns_of('private.platform_audit') $$,
  $$ values ('id', 'uuid', true, 'gen_random_uuid()'), ('admin_id', 'uuid', false, null),
            ('capability', 'text', false, null), ('door', 'text', true, null), ('target_kind', 'text', true, null),
            ('target_id', 'text', true, null), ('space_id', 'uuid', false, null), ('before', 'jsonb', false, null),
            ('after', 'jsonb', false, null), ('request_id', 'text', true, null),
            ('at', 'timestamp with time zone', true, 'now()') $$,
  'platform_audit: every column has its type, nullability and default'
);
select results_eq(
  $$ select * from pg_temp.columns_of('private.platform_settings') $$,
  $$ values ('key', 'text', true, null::text), ('value', 'jsonb', true, null), ('updated_by', 'uuid', false, null),
            ('updated_at', 'timestamp with time zone', true, 'now()') $$,
  'platform_settings: every column has its type, nullability and default'
);
-- Every primary, unique and foreign key, with the table and column a foreign key points at and what
-- it does on delete (c = cascade, n = set null). platform_audit has a primary key and no foreign key.
create function pg_temp.keys_of(tbl regclass)
returns table (name text, kind text, cols text, target text, target_cols text, on_delete text) language sql as $$
  select c.conname::text collate "default", c.contype::text,
         (select string_agg(a.attname::text, ',' order by k.ord)
          from unnest(c.conkey) with ordinality k (num, ord)
          join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.num),
         (select n.nspname::text || '.' || r.relname::text
          from pg_class r join pg_namespace n on n.oid = r.relnamespace where r.oid = c.confrelid),
         (select string_agg(a.attname::text, ',' order by k.ord)
          from unnest(c.confkey) with ordinality k (num, ord)
          join pg_attribute a on a.attrelid = c.confrelid and a.attnum = k.num),
         case when c.contype = 'f' then c.confdeltype::text end
  from pg_constraint c
  where c.conrelid = tbl and c.contype in ('p', 'u', 'f')
  order by c.conname
$$;
select results_eq(
  $$ select * from pg_temp.keys_of('private.platform_admin') $$,
  $$ values ('platform_admin_pkey', 'p', 'user_id', null::text, null::text, null::text),
            ('platform_admin_user_id_fkey', 'f', 'user_id', 'public.users', 'id', 'c') $$,
  'platform_admin: user_id is the primary key and references public.users, on delete cascade'
);
select results_eq(
  $$ select * from pg_temp.keys_of('private.platform_audit') $$,
  $$ values ('platform_audit_pkey', 'p', 'id', null::text, null::text, null::text) $$,
  'platform_audit: id is the primary key, and no foreign key ties a row to an admin or a Space'
);
select results_eq(
  $$ select * from pg_temp.keys_of('private.platform_settings') $$,
  $$ values ('platform_settings_pkey', 'p', 'key', null::text, null::text, null::text),
            ('platform_settings_updated_by_fkey', 'f', 'updated_by', 'public.users', 'id', 'n') $$,
  'platform_settings: key is the primary key; updated_by references public.users, on delete set null'
);
select results_eq(
  $$ select i.indexname::text collate "default", i.indexdef from pg_indexes i
     where i.schemaname = 'private' and i.tablename in ('platform_admin', 'platform_audit', 'platform_settings')
       and i.indexname not in (select c.conname from pg_constraint c where c.connamespace = 'private'::regnamespace)
     order by 1 $$,
  $$ values ('platform_audit_at_idx', 'CREATE INDEX platform_audit_at_idx ON private.platform_audit USING btree (at)'),
            ('platform_audit_space_id_idx',
             'CREATE INDEX platform_audit_space_id_idx ON private.platform_audit USING btree (space_id) WHERE (space_id IS NOT NULL)') $$,
  'platform_audit is indexed on at, which its retention runs from, and on space_id where a row has one'
);
select is_empty(
  $$ select p.polrelid::regclass::text || ': ' || p.polname from pg_policy p
     where p.polrelid in ('private.platform_admin'::regclass, 'private.platform_audit'::regclass,
                          'private.platform_settings'::regclass) $$,
  'no platform table carries a policy: under FORCE RLS a row is reached only by a BYPASSRLS role that holds a grant'
);
-- Every trigger on the three tables, with its timing, events and level. guard_platform_admin is on
-- INSERT and UPDATE only: a DELETE is not guarded (the contract row; DS-110). Measured with DELETE
-- added to its events: every other assertion of the suite still passed, a nech_service DELETE that
-- names no acting User was refused, and an owner session's DELETE that names none, the cascade from
-- the deletion of the row's User included, left the row in place.
select results_eq(
  $$ select t.tgrelid::regclass::text, pg_get_triggerdef(t.oid) from pg_trigger t
     where t.tgrelid in ('private.platform_admin'::regclass, 'private.platform_audit'::regclass,
                         'private.platform_settings'::regclass)
       and not t.tgisinternal
     order by 1, 2 $$,
  $$ values
       ('private.platform_admin',
        'CREATE TRIGGER guard_platform_admin BEFORE INSERT OR UPDATE ON private.platform_admin FOR EACH ROW EXECUTE FUNCTION private.guard_platform_admin()'),
       ('private.platform_audit',
        'CREATE TRIGGER platform_audit_append_only BEFORE DELETE OR UPDATE ON private.platform_audit FOR EACH ROW EXECUTE FUNCTION private.platform_audit_append_only()'),
       ('private.platform_audit',
        'CREATE TRIGGER platform_audit_no_truncate BEFORE TRUNCATE ON private.platform_audit FOR EACH STATEMENT EXECUTE FUNCTION private.platform_audit_append_only()'),
       ('private.platform_settings',
        'CREATE TRIGGER platform_settings_set_updated_at BEFORE UPDATE ON private.platform_settings FOR EACH ROW EXECUTE FUNCTION util.set_updated_at()') $$,
  'the platform tables carry exactly these triggers: the guard on INSERT or UPDATE and not on DELETE, the append-only pair on UPDATE, DELETE and TRUNCATE, updated_at on UPDATE'
);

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
  'platform_admin: of the runtime roles, only nech_service holds DML');
select is(pg_temp.holdings('private.platform_audit'), array['nech_service:SELECT'],
  'platform_audit: of the runtime roles, only nech_service holds SELECT, and none writes it in its own name');
select is(pg_temp.holdings('private.platform_settings'),
  array['nech_service:DELETE', 'nech_service:INSERT', 'nech_service:SELECT', 'nech_service:UPDATE'],
  'platform_settings: of the runtime roles, only nech_service holds DML; nothing to authenticated or nech_jobs');

create function pg_temp.executors(fn regprocedure) returns text[] language sql as $$
  select coalesce(array_agg(r order by r), '{}')
  from unnest(array['anon','authenticated','nech_api','nech_service','nech_jobs']) r
  where has_function_privilege(r, fn, 'EXECUTE')
$$;
select is(pg_temp.executors('private.record_platform_operation(text,text,text,text,uuid,jsonb,jsonb,text)'),
  array['nech_service'], 'record_platform_operation: of the runtime roles, only nech_service executes it');
select is(pg_temp.executors('private.guard_platform_admin()'), '{}'::text[],
  'guard_platform_admin: executable by no runtime role (a trigger)');
select is(pg_temp.executors('private.platform_audit_append_only()'), '{}'::text[],
  'platform_audit_append_only: executable by no runtime role (a trigger)');
select ok(
  (select p.prosecdef and p.proconfig = array['search_path=""']
   from pg_proc p where p.oid = 'private.record_platform_operation(text,text,text,text,uuid,jsonb,jsonb,text)'::regprocedure),
  'record_platform_operation is SECURITY DEFINER with an empty search_path'
);
-- The four functions of 06_private_platform.sql as declared: only the two that read past the caller's
-- grants are SECURITY DEFINER, and every one pins an empty search_path.
select results_eq(
  $$ select p.proname::text collate "default", p.prosecdef, p.provolatile::text collate "default",
            array_to_string(p.proconfig, ',') collate "default"
     from pg_proc p
     where p.pronamespace = 'private'::regnamespace
       and p.proname in ('guard_platform_admin', 'platform_audit_append_only', 'record_platform_operation',
                         'storage_no_truncate')
     order by p.proname $$,
  $$ values ('guard_platform_admin', true, 'v', 'search_path=""'),
            ('platform_audit_append_only', false, 'v', 'search_path=""'),
            ('record_platform_operation', true, 'v', 'search_path=""'),
            ('storage_no_truncate', false, 'v', 'search_path=""') $$,
  'guard_platform_admin and record_platform_operation are SECURITY DEFINER, the two refusing triggers are not; each has an empty search_path'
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
-- The statement names another granter and an older time; the guard overwrites both. The claims name
-- a User who is no Platform Admin: app.audit_actor_id, not the JWT subject, is the acting User.
select set_config('request.jwt.claims',
  '{"sub":"33333333-3333-4333-8333-333333333333","role":"authenticated","aal":"aal2"}', true);
select lives_ok(
  $$ insert into private.platform_admin (user_id, capabilities, granted_at, granted_by)
     values ('22222222-2222-4222-8222-222222222222', array['support'], now() - interval '1 day',
             '33333333-3333-4333-8333-333333333333') $$,
  'a governance Platform Admin grants another User'
);
reset role;
select is(
  (select granted_by from private.platform_admin where user_id = '22222222-2222-4222-8222-222222222222'),
  '11111111-1111-4111-8111-111111111111'::uuid,
  'the grant is stamped with the acting admin, whatever granter the statement wrote'
);
select is(
  (select granted_at from private.platform_admin where user_id = '22222222-2222-4222-8222-222222222222'),
  now(), 'the grant is stamped with the time of the grant, whatever time the statement wrote'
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
-- Without app.audit_actor_id, the JWT subject is the acting User. The message is matched: a guard
-- that did not read the JWT subject would refuse this statement too, with the same SQLSTATE, as an
-- INSERT or UPDATE that names no acting User.
select set_config('app.audit_actor_id', '', true);
select set_config('request.jwt.claims',
  '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated","aal":"aal2"}', true);
select throws_ok(
  $$ update private.platform_admin set capabilities = array['governance', 'support']
     where user_id = '11111111-1111-4111-8111-111111111111' $$,
  '42501', 'private.platform_admin: a Platform Admin cannot grant themselves',
  'the JWT subject cannot widen their own row either'
);
reset role;
select set_config('request.jwt.claims', '', true);
-- With neither app.audit_actor_id nor a JWT subject, an INSERT or UPDATE is the owner's bootstrap
-- alone (the first insert of this section). A service transaction that names no acting User is
-- refused: it can neither mint a Platform Admin nor widen one (DS-110). A DELETE is not guarded.
set local role nech_service;
select throws_ok(
  $$ insert into private.platform_admin (user_id, capabilities)
     values ('33333333-3333-4333-8333-333333333333', array['governance']) $$,
  '42501', 'private.platform_admin: a write that names no acting User is refused outside the owner''s bootstrap',
  'nech_service with no acting User cannot mint a Platform Admin'
);
select throws_ok(
  $$ update private.platform_admin set capabilities = array['governance', 'support']
     where user_id = '22222222-2222-4222-8222-222222222222' $$,
  '42501', 'private.platform_admin: a write that names no acting User is refused outside the owner''s bootstrap',
  'nech_service with no acting User cannot widen a Platform Admin'
);
reset role;
select results_eq(
  $$ select user_id, capabilities from private.platform_admin
     where user_id in ('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222',
                       '33333333-3333-4333-8333-333333333333')
     order by user_id $$,
  $$ values ('11111111-1111-4111-8111-111111111111'::uuid, array['governance']),
            ('22222222-2222-4222-8222-222222222222'::uuid, array['support']) $$,
  'read-back: the two refused service writes changed nothing'
);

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
-- The other capability: admin B holds support, and only support.
select set_config('app.audit_actor_id', '22222222-2222-4222-8222-222222222222', true);
select lives_ok(
  $$ select private.record_platform_operation('support', 'support_lookup', 'spaces', 's-1', null, null, null,
       'req-support') $$,
  'nech_service records a support write by an admin who holds support'
);
select set_config('app.audit_actor_id', '11111111-1111-4111-8111-111111111111', true);
select throws_ok(
  $$ select private.record_platform_operation('owner', 'merchants_approve', 'merchants', 'm-1', null, null, null,
       'req-4') $$,
  '22023', null, 'an unknown capability raises 22023'
);
select throws_ok(
  $$ select private.record_platform_operation('governance', '', 'merchants', 'm-1', null, null, null, 'req-5') $$,
  '23514', null, 'an empty door is refused'
);
-- Only app.audit_actor_id names the actor, never the JWT subject: with the governance admin's claims
-- and no actor, a capability write is refused and a system write records no admin.
select set_config('app.audit_actor_id', '', true);
select set_config('request.jwt.claims',
  '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated","aal":"aal2"}', true);
select throws_ok(
  $$ select private.record_platform_operation('governance', 'merchants_approve', 'merchants', 'm-1', null, null,
       null, 'req-6') $$,
  '42501', 'record_platform_operation: the acting User does not hold governance',
  'a capability write with no acting admin is refused, though the JWT subject holds governance'
);
select lives_ok(
  $$ select private.record_platform_operation(null, 'erase_space', 'platform_settings', 'saltedge.test_access',
       '55555555-5555-4555-8555-555555555555', '{"countries":["GB"]}', null, 'run-1') $$,
  'a system write carries no actor and no capability, whatever the JWT subject'
);
select set_config('probe.audit_id',
  private.record_platform_operation(null, 'erase_space', 'spaces', 's-2', null, null, null, 'run-2')::text, true);
select is(
  (select request_id from private.platform_audit where id = current_setting('probe.audit_id')::uuid), 'run-2',
  'record_platform_operation returns the id of the row it wrote'
);
select throws_ok(
  $$ insert into private.platform_audit (door, target_kind, target_id, request_id)
     values ('x', 'y', 'z', 'req-7') $$,
  '42501', 'permission denied for table platform_audit', 'nech_service cannot INSERT past the writer'
);
-- The message is matched on these three as well: the append-only triggers raise the same SQLSTATE,
-- and it is the missing privilege, checked before a trigger fires, that refuses nech_service.
select throws_ok($$ update private.platform_audit set door = 'x' $$,
  '42501', 'permission denied for table platform_audit', 'nech_service cannot UPDATE the trail');
select throws_ok($$ delete from private.platform_audit $$,
  '42501', 'permission denied for table platform_audit', 'nech_service cannot DELETE the trail');
select throws_ok($$ truncate private.platform_audit $$,
  '42501', 'permission denied for table platform_audit', 'nech_service cannot TRUNCATE the trail');
reset role;
-- The writer is the only path by which a column of the trail is filled, so the read-backs name
-- every column: a writer that swapped two arguments, or dropped one, would otherwise go unseen.
select results_eq(
  $$ select admin_id, capability, door, target_kind, target_id, space_id, before, after, at
     from private.platform_audit where request_id = 'req-1' $$,
  $$ values ('11111111-1111-4111-8111-111111111111'::uuid, 'governance'::text, 'merchants_approve'::text,
             'merchants'::text, 'm-1'::text, null::uuid, '{"status":"pending"}'::jsonb,
             '{"status":"approved"}'::jsonb, now()) $$,
  'read-back: each argument is in its own column, beside the acting admin from app.audit_actor_id and the transaction time'
);
select results_eq(
  $$ select admin_id, capability from private.platform_audit where request_id = 'req-support' $$,
  $$ values ('22222222-2222-4222-8222-222222222222'::uuid, 'support'::text) $$,
  'read-back: the support write names admin B and the support capability'
);
select results_eq(
  $$ select admin_id, capability, door, target_kind, target_id, space_id, before, after
     from private.platform_audit where request_id = 'run-1' $$,
  $$ values (null::uuid, null::text, 'erase_space'::text, 'platform_settings'::text,
             'saltedge.test_access'::text, '55555555-5555-4555-8555-555555555555'::uuid,
             '{"countries":["GB"]}'::jsonb, null::jsonb) $$,
  'read-back: the system write has neither admin nor capability, and its Space, its before and its null after are as passed'
);

set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated","aal":"aal2"}', true);
select throws_ok(
  $$ select private.record_platform_operation('governance', 'x', 'y', 'z', null, null, null, 'r') $$,
  '42501', 'permission denied for function record_platform_operation',
  'authenticated cannot call the writer, even as an AAL2 Platform Admin: the missing EXECUTE refuses, before the function runs'
);
reset role;
set local role nech_jobs;
select throws_ok(
  $$ select private.record_platform_operation(null, 'x', 'y', 'z', null, null, null, 'r') $$,
  '42501', 'permission denied for function record_platform_operation', 'nech_jobs cannot call the writer'
);
reset role;
select set_config('request.jwt.claims', '', true);

-- The CHECK constraints hold whoever writes, the table owner included: a row names an admin and one
-- of the two capabilities, or neither, and its door, target and request are never empty.
select throws_ok(
  $$ insert into private.platform_audit (admin_id, capability, door, target_kind, target_id, request_id)
     values ('11111111-1111-4111-8111-111111111111', null, 'd', 'k', 't', 'check-1') $$,
  '23514', 'new row for relation "platform_audit" violates check constraint "platform_audit_actor_check"',
  'an audit row that names an admin names its capability'
);
select throws_ok(
  $$ insert into private.platform_audit (admin_id, capability, door, target_kind, target_id, request_id)
     values (null, 'governance', 'd', 'k', 't', 'check-2') $$,
  '23514', 'new row for relation "platform_audit" violates check constraint "platform_audit_actor_check"',
  'an audit row with a capability names its admin'
);
select throws_ok(
  $$ insert into private.platform_audit (admin_id, capability, door, target_kind, target_id, request_id)
     values ('11111111-1111-4111-8111-111111111111', 'owner', 'd', 'k', 't', 'check-3') $$,
  '23514', 'new row for relation "platform_audit" violates check constraint "platform_audit_actor_check"',
  'an audit row''s capability is governance or support'
);
select throws_ok(
  $$ insert into private.platform_audit (door, target_kind, target_id, request_id) values ('d', '', 't', 'check-4') $$,
  '23514', 'new row for relation "platform_audit" violates check constraint "platform_audit_target_kind_check"',
  'an empty target kind is refused'
);
select throws_ok(
  $$ insert into private.platform_audit (door, target_kind, target_id, request_id) values ('d', 'k', '', 'check-5') $$,
  '23514', 'new row for relation "platform_audit" violates check constraint "platform_audit_target_id_check"',
  'an empty target id is refused'
);
select throws_ok(
  $$ insert into private.platform_audit (door, target_kind, target_id, request_id) values ('d', 'k', 't', '') $$,
  '23514', 'new row for relation "platform_audit" violates check constraint "platform_audit_request_id_check"',
  'an empty request id is refused'
);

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
select throws_ok(
  $$ update private.platform_audit set before = null, after = null where request_id = 'fixture-redact' $$,
  '42501', null, 'under redact_platform_audit, a redaction that keeps space_id is refused'
);
select throws_ok(
  $$ update private.platform_audit set space_id = null, after = null where request_id = 'fixture-redact' $$,
  '42501', null, 'under redact_platform_audit, a redaction that keeps before is refused'
);
select throws_ok(
  $$ update private.platform_audit set space_id = null, before = null where request_id = 'fixture-redact' $$,
  '42501', null, 'under redact_platform_audit, a redaction that keeps after is refused'
);
select throws_ok(
  $$ update private.platform_audit set space_id = null, before = null, after = null, door = 'rewritten'
     where request_id = 'fixture-redact' $$,
  '42501', null, 'under redact_platform_audit, a redaction that also changes another column is refused'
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
select throws_ok(
  $$ insert into private.platform_settings (key, value) values ('probe', '1') $$,
  '23514', null, 'a key with no namespace is refused'
);
select throws_ok(
  $$ insert into private.platform_settings (key, value) values ('Probe.platform_test', '1') $$,
  '23514', null, 'a key in upper case is refused'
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
