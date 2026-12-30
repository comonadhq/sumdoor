-- Context: Access · Platform · Agentic · Connections · Block: B02/S3 · Band: 00–09 · step 11 (persona review)
-- The persona matrix on private.* and realtime.messages (ADR 0009 D8; REVIEW.md persona pairs): the
-- owner, another User, a Platform Admin (an AAL2 User with a platform_admin row), sumdoor_jobs and
-- sumdoor_service (a service transaction), plus anon and sumdoor_api before its role switch. A DENY by
-- grant reads as 42501; a DENY under RLS reads as absence. Every ALLOW write is read back as the
-- table owner. A Platform Admin is still only a User outside superAdminProcedure: never inside
-- another User's Space, and no private.* through a JWT.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
-- The acting roles below call pgTAP as themselves: its functions belong to supabase_admin and stay
-- executable by PUBLIC; sumdoor_api needs only USAGE on extensions, for this transaction only.
grant usage on schema extensions to sumdoor_api;
-- The owner may administer the runtime roles but not act as them (PostgreSQL 16+; AGENTS.md §9).
grant sumdoor_api, sumdoor_service, sumdoor_jobs to postgres with set true, inherit false;

select plan(146);

insert into auth.users (id, email) values
  ('11111111-1111-4111-8111-111111111111', 'pp-owner@test.sumdoor.localhost'),
  ('22222222-2222-4222-8222-222222222222', 'pp-other@test.sumdoor.localhost'),
  ('33333333-3333-4333-8333-333333333333', 'pp-admin@test.sumdoor.localhost');
create temporary table persona on commit drop as
  select case s.owner_id when '11111111-1111-4111-8111-111111111111' then 'owner'
                         when '22222222-2222-4222-8222-222222222222' then 'other'
                         else 'admin' end as who,
         s.owner_id as user_id, s.id as space_id, 'space:' || s.id::text as topic,
         json_build_object('sub', s.owner_id, 'role', 'authenticated', 'aal', 'aal2')::text as claims
  from public.spaces s
  where s.owner_id in ('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222',
                       '33333333-3333-4333-8333-333333333333');
grant select on persona to public;
create temporary table private_table on commit drop as
  select unnest(array['platform_admin', 'platform_audit', 'platform_settings', 'api_keys', 'oauth_clients',
                      'oauth_codes', 'oauth_tokens', 'provider_credentials', 'saltedge_customers',
                      'account_identifiers', 'inbox_address_reservations', 'provider_webhooks']) as name;
grant select on private_table to public;

select set_eq(
  $$ select relname::text from pg_class where relnamespace = 'private'::regnamespace and relkind in ('r', 'p') $$,
  $$ select name from private_table $$,
  'the matrix covers every private table (a new table must join it)'
);

-- Fixture, as the bootstrap and the service rungs write it.
insert into private.platform_admin (user_id, capabilities)
values ('33333333-3333-4333-8333-333333333333', array['governance', 'support']);
set local role sumdoor_service;
insert into private.oauth_clients (client_id, name, redirect_uris, scopes, registration_kind)
values ('pp-client', 'Client', array['https://claude.ai/api/mcp/auth_callback'], array['read'], 'dcr');
insert into private.api_keys (space_id, user_id, name, hash, hint, scopes)
select space_id, user_id, 'CLI', 'pp-hash-' || who, who, array['read'] from persona where who in ('owner', 'other');
insert into private.oauth_tokens (token_hash, refresh_token_hash, client_id, user_id, space_id, scopes, expires_at,
                                  refresh_expires_at)
select 'pp-token-' || who, 'pp-refresh-' || who, 'pp-client', user_id, space_id, array['read'],
       now() + interval '1 hour', now() + interval '30 days'
from persona where who in ('owner', 'other');
insert into private.saltedge_customers (space_id, customer_id, eula_accepted_at)
select space_id, 'pp-se-' || who, now() from persona where who in ('owner', 'other');
insert into public.accounts (id, space_id, name, kind, classification, currency)
select 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', space_id, 'PP Account', 'checking', 'asset', 'GBP'
from persona where who = 'owner';
insert into private.account_identifiers (account_id, space_id, iban_enc, key_version)
select 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', space_id, '\x00112233', 1
from persona where who = 'owner';
-- A `probe.` key, never a real Provider fact, so a stack that already holds one changes nothing.
insert into private.platform_settings (key, value) values ('probe.personas_requested_at', '"2026-10-09"');
reset role;

create function pg_temp.as_user(who text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', (select claims from persona p where p.who = as_user.who), true);
end;
$$;
-- Functions the owner creates start callable by no runtime role (DS-73); the acting roles call this
-- one inside the transaction.
grant execute on function pg_temp.as_user(text) to public;

create function pg_temp.deny_reservation_writes() returns setof text language sql as $$
  select throws_ok(statement, '42501', null, 'DENY ' || current_user || ' · ' || statement)
  from (values
    ('insert into private.inbox_address_reservations values (decode(repeat(''00'', 32), ''hex''))'),
    ('update private.inbox_address_reservations set slug_hash = slug_hash'),
    ('delete from private.inbox_address_reservations')
  ) as writes(statement)
$$;
grant execute on function pg_temp.deny_reservation_writes() to public;

select pg_temp.as_user('owner');
set local role authenticated;
select throws_ok(format('select * from private.%I', name), '42501', null, 'DENY owner · private.' || name || ' SELECT')
from private_table order by name;
select throws_ok($$ select * from private.rotate_inbox_slug((select space_id from persona where who = 'owner')) $$,
  '42501', null, 'DENY authenticated · Inbox rotation');
select * from pg_temp.deny_reservation_writes();
reset role;
select pg_temp.as_user('other');
set local role authenticated;
select throws_ok(format('select * from private.%I', name), '42501', null,
  'DENY other User · private.' || name || ' SELECT')
from private_table order by name;
select * from pg_temp.deny_reservation_writes();
reset role;
select pg_temp.as_user('admin');
set local role authenticated;
select throws_ok(format('select * from private.%I', name), '42501', null,
  'DENY Platform Admin (AAL2 JWT) · private.' || name || ' SELECT')
from private_table order by name;
select * from pg_temp.deny_reservation_writes();
reset role;
set local role sumdoor_jobs;
select throws_ok(format('select * from private.%I', name), '42501', null,
  'DENY sumdoor_jobs · private.' || name || ' SELECT')
from private_table order by name;
select throws_ok($$ select * from private.rotate_inbox_slug((select space_id from persona where who = 'owner')) $$,
  '42501', null, 'DENY sumdoor_jobs · Inbox rotation');
select * from pg_temp.deny_reservation_writes();
reset role;
set local role anon;
select throws_ok(format('select * from private.%I', name), '42501', null, 'DENY anon · private.' || name || ' SELECT')
from private_table order by name;
select throws_ok($$ select * from private.rotate_inbox_slug((select space_id from persona where who = 'owner')) $$,
  '42501', null, 'DENY anon · Inbox rotation');
select * from pg_temp.deny_reservation_writes();
reset role;
set local role sumdoor_api;
select throws_ok(format('select * from private.%I', name), '42501', null,
  'DENY sumdoor_api without its role switch · private.' || name || ' SELECT')
from private_table order by name;
select throws_ok($$ select * from private.rotate_inbox_slug((select space_id from persona where who = 'owner')) $$,
  '42501', null, 'DENY sumdoor_api · Inbox rotation');
select * from pg_temp.deny_reservation_writes();
reset role;
set local role sumdoor_service;
select lives_ok(format('select * from private.%I', name), 'ALLOW sumdoor_service · private.' || name || ' SELECT')
from private_table where name <> 'inbox_address_reservations' order by name;
select lives_ok(
  $$ insert into private.provider_webhooks (provider, event_type, payload, idempotency_key)
     values ('resend', 'email.received', '{}', 'resend:pp') $$,
  '[control:CALLBACK-GRANTS] ALLOW sumdoor_service · insert a verified callback'
);
select is((select event_type from private.provider_webhooks where idempotency_key = 'resend:pp'),
  'email.received', 'ALLOW sumdoor_service · read the callback it stored');
select throws_ok($$ update private.provider_webhooks set subject_ref = null $$,
  '42501', null, 'DENY sumdoor_service · rewrite a callback');
select throws_ok($$ delete from private.provider_webhooks $$,
  '42501', null, 'DENY sumdoor_service · delete a callback');
select throws_ok('select * from private.inbox_address_reservations', '42501', null,
  '[control:T42-GRANTS] DENY sumdoor_service · private.inbox_address_reservations SELECT');
select throws_ok($$ select private.allocate_inbox_slug() $$,
  '42501', null, 'DENY sumdoor_service · direct allocation');
select * from pg_temp.deny_reservation_writes();
select is(
  (select count(*)::int from private.api_keys where hash like 'pp-hash-%'), 2,
  'ALLOW sumdoor_service · reads both Spaces'' keys past FORCE RLS'
);
select is(
  (select count(*)::int from private.account_identifiers where account_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1'), 1,
  'ALLOW sumdoor_service · reads the account_identifiers row it wrote'
);
reset role;

-- ── Writes ────────────────────────────────────────────────────────────────────────────────────────
select pg_temp.as_user('owner');
set local role authenticated;
select throws_ok(
  $$ insert into private.api_keys (space_id, user_id, name, hash, hint, scopes)
     select space_id, user_id, 'Self-minted', 'pp-self', 'x', array['all'] from persona where who = 'owner' $$,
  '42501', null, 'DENY owner · mint an API key past privilegedProcedure'
);
select throws_ok($$ update private.api_keys set revoked_at = null $$, '42501', null,
  'DENY owner · un-revoke a key');
select throws_ok($$ update private.saltedge_customers set eula_accepted_at = now() $$, '42501', null,
  'DENY owner · rewrite the EULA time');
reset role;
select pg_temp.as_user('other');
set local role authenticated;
select throws_ok($$ delete from private.oauth_tokens $$, '42501', null, 'DENY other User · delete tokens');
reset role;
select pg_temp.as_user('admin');
set local role authenticated;
select throws_ok(
  $$ insert into private.platform_settings (key, value) values ('probe.personas_granted_at', '"2026-10-09"') $$,
  '42501', null, 'DENY Platform Admin (AAL2 JWT) · write platform_settings outside superAdminProcedure'
);
select throws_ok(
  $$ update private.platform_admin set capabilities = array['governance', 'support'] $$, '42501', null,
  'DENY Platform Admin (AAL2 JWT) · write platform_admin'
);
select throws_ok(
  $$ select private.record_platform_operation('governance', 'x', 'y', 'z', null, null, null, 'r') $$,
  '42501', 'permission denied for function record_platform_operation',
  'DENY Platform Admin (AAL2 JWT) · call the audit writer'
);
reset role;
set local role sumdoor_jobs;
select throws_ok(
  $$ insert into private.saltedge_customers (space_id, customer_id, eula_accepted_at)
     select space_id, 'pp-se-job', now() from persona where who = 'admin' $$,
  '42501', null, 'DENY sumdoor_jobs · write saltedge_customers'
);
select throws_ok($$ update private.provider_credentials set key_version = 2 $$, '42501', null,
  'DENY sumdoor_jobs · rewrite provider_credentials');
select throws_ok(
  $$ select private.record_platform_operation(null, 'x', 'y', 'z', null, null, null, 'r') $$,
  '42501', 'permission denied for function record_platform_operation', 'DENY sumdoor_jobs · call the audit writer'
);
select throws_ok(
  $$ select private.space_has_active_client((select space_id from persona where who = 'owner')) $$,
  '42501', null, 'DENY sumdoor_jobs · space_has_active_client'
);
reset role;

-- sumdoor_service: a privilegedProcedure write and a superAdminProcedure write with its tee.
set local role sumdoor_service;
select lives_ok(
  $$ update private.api_keys set last_used_at = now() where hash = 'pp-hash-owner' $$,
  'ALLOW sumdoor_service · stamp a key''s last use'
);
select throws_ok(
  $$ insert into private.platform_audit (door, target_kind, target_id, request_id) values ('x', 'y', 'z', 'r') $$,
  '42501', null, 'DENY sumdoor_service · write platform_audit past its writer'
);
select pg_temp.as_user('admin');
select set_config('app.audit_actor_id', '33333333-3333-4333-8333-333333333333', true);
select lives_ok(
  $$ update private.platform_settings set value = '"2026-10-10"', updated_by = '33333333-3333-4333-8333-333333333333'
     where key = 'probe.personas_requested_at';
     select private.record_platform_operation('governance', 'superadmin_settings_set', 'platform_settings',
       'probe.personas_requested_at', null, '{"value":"2026-10-09"}', '{"value":"2026-10-10"}', 'pp-req') $$,
  'ALLOW sumdoor_service · a superAdminProcedure write and its audit tee'
);
select set_config('app.audit_actor_id', '', true);
reset role;
select results_eq(
  $$ select (select last_used_at from private.api_keys where hash = 'pp-hash-owner'),
            (select value from private.platform_settings where key = 'probe.personas_requested_at'),
            (select admin_id from private.platform_audit where request_id = 'pp-req') $$,
  $$ values (now(), '"2026-10-10"'::jsonb, '33333333-3333-4333-8333-333333333333'::uuid) $$,
  'read-back: the service writes landed, and the audit row names the Platform Admin'
);

-- ── space_has_active_client: own Space only, the Platform Admin included ──────────────────────
create function pg_temp.active_for(asker text, about text) returns boolean language plpgsql as $$
declare
  answer boolean;
begin
  perform pg_temp.as_user(asker);
  set local role authenticated;
  select private.space_has_active_client((select space_id from persona where who = about)) into answer;
  reset role;
  return answer;
end;
$$;
select is(pg_temp.active_for('owner', 'owner'), true, 'ALLOW owner · space_has_active_client on their Space');
select is(pg_temp.active_for('other', 'other'), true, 'ALLOW other User · space_has_active_client on their Space');
select is(pg_temp.active_for('owner', 'other'), false, 'DENY owner · answers false for the other User''s Space');
select is(pg_temp.active_for('admin', 'owner'), false,
  'DENY Platform Admin · answers false for the owner''s Space: an admin never reads another Space');

-- ── realtime.messages ─────────────────────────────────────────────────────────────────────────────
set local role sumdoor_service;
update public.spaces set name = 'Renamed' where id in (select space_id from persona);
reset role;
create function pg_temp.topics_seen_by(who text) returns text[] language plpgsql as $$
declare
  seen text[];
begin
  perform pg_temp.as_user(who);
  set local role authenticated;
  select array_agg(distinct m.topic order by m.topic) into seen
  from realtime.messages m where m.topic in (select topic from persona);
  reset role;
  return seen;
end;
$$;
select is(pg_temp.topics_seen_by('owner'), (select array_agg(topic) from persona where who = 'owner'),
  'ALLOW owner · realtime.messages: their own Space topic only');
select is(pg_temp.topics_seen_by('other'), (select array_agg(topic) from persona where who = 'other'),
  'ALLOW other User · realtime.messages: their own Space topic only');
select is(pg_temp.topics_seen_by('admin'), (select array_agg(topic) from persona where who = 'admin'),
  'DENY Platform Admin · realtime.messages: their own topic, never the owner''s or the other User''s');
set local role sumdoor_jobs;
select throws_ok('select count(*) from realtime.messages', '42501', null, 'DENY sumdoor_jobs · realtime.messages');
reset role;
set local role sumdoor_service;
select throws_ok('select count(*) from realtime.messages', '42501', null, 'DENY sumdoor_service · realtime.messages');
reset role;
set local role sumdoor_api;
select throws_ok('select count(*) from realtime.messages', '42501', null,
  'DENY sumdoor_api without its role switch · realtime.messages');
reset role;
set local role anon;
select is((select count(*)::int from realtime.messages), 0, 'DENY anon · realtime.messages: nothing visible');
reset role;

-- The grants matrix behind the rows above, so a widened grant reds even where no row exercises it,
-- and a lost one reds too: the expected array names every privilege sumdoor_service holds.
select is(
  (select array_agg(g order by g) from (
     select r || ':' || t.name || ':' || p as g
     from private_table t,
          unnest(array['anon','authenticated','sumdoor_api','sumdoor_service','sumdoor_jobs']) r,
          unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p
     where case when p in ('SELECT', 'INSERT', 'UPDATE', 'REFERENCES')
                then has_any_column_privilege(r, ('private.' || t.name)::regclass, p)
                else has_table_privilege(r, ('private.' || t.name)::regclass, p) end) held),
  (select array_agg(g order by g) from (
     select 'sumdoor_service:' || t || ':' || p as g
     from unnest(array['platform_admin', 'platform_settings', 'api_keys', 'oauth_clients', 'oauth_codes',
                       'oauth_tokens', 'provider_credentials', 'saltedge_customers', 'account_identifiers']) t,
          unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE']) p
     union all select 'sumdoor_service:provider_webhooks:SELECT'
     union all select 'sumdoor_service:provider_webhooks:INSERT'
     union all select 'sumdoor_service:platform_audit:SELECT') expected),
  'private grants: of the five runtime roles, sumdoor_service holds SELECT, INSERT, UPDATE and DELETE except on platform_audit (SELECT only), provider_webhooks (SELECT and INSERT) and Inbox reservations (no grants), and the other four hold nothing'
);
-- The same grants read from the catalog's ACLs, which name every grantee and not only the five roles
-- walked above: each private table is owned by postgres and names no grantee but its owner and
-- sumdoor_service, and each private function names, beside its owner, the roles its migration grants.
-- service_role is in neither list (it holds no USAGE on `private` either, roles.test.sql).
select is_empty(
  $$ select c.relname::text || ': ' || case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end
     from pg_class c
     left join lateral aclexplode(c.relacl) a on true
     where c.relnamespace = 'private'::regnamespace and c.relkind in ('r', 'p')
       and (c.relowner::regrole::text <> 'postgres' or a.grantee is null or a.grantee = 0
            or a.grantee::regrole::text not in ('postgres', 'sumdoor_service')
            or (c.relname = 'inbox_address_reservations' and a.grantee <> c.relowner)) $$,
  'relacl: every private table is owned by postgres and grants access only to its owner or sumdoor_service, with owner access alone for Inbox reservations'
);
select results_eq(
  $$ select p.oid::regprocedure::text collate "default",
            case when p.proacl is null then 'PUBLIC'
                 else coalesce((select string_agg(g.role, ',' order by g.role)
                                from (select case when a.grantee = 0 then 'PUBLIC'
                                                  else a.grantee::regrole::text end as role
                                      from aclexplode(p.proacl) a where a.grantee <> p.proowner) g), '') end
     from pg_proc p
     where p.pronamespace = 'private'::regnamespace
     order by p.proname $$,
  $$ values ('private.accounts_currency_fixed()', ''),
            ('private.accounts_history_earlier_only()', ''),
            ('private.activities_append_only()', ''),
            ('private.allocate_inbox_slug()', ''),
            ('private.assignment_merge_winners(uuid)', 'authenticated'),
            ('private.broadcast_merchant_takedown(uuid,uuid,boolean)', 'sumdoor_service'),
            ('private.broadcast_space_change()', ''),
            ('private.categories_lineage()', ''),
            ('private.categories_slug()', ''),
            ('private.category_mappings_lineage()', ''),
            ('private.enqueue_deliveries(uuid,uuid,text,text,text,text,timestamp with time zone,text)', 'authenticated,sumdoor_jobs,sumdoor_service'),
            ('private.guard_platform_admin()', ''),
            ('private.handle_new_user()', ''),
            ('private.has_platform_capability(text)', 'authenticated,sumdoor_service'),
            ('private.is_aal2()', 'authenticated,sumdoor_service'),
            ('private.is_platform_admin()', 'authenticated,sumdoor_service'),
            ('private.lock_rule_merchants(uuid[])', 'authenticated'),
            ('private.merchants_guard()', ''),
            ('private.owns_space(uuid)', 'authenticated'),
            ('private.platform_audit_append_only()', ''),
            ('private.prepare_inbox_item()', ''),
            ('private.record_platform_operation(text,text,text,text,uuid,jsonb,jsonb,text)', 'sumdoor_service'),
            ('private.recurring_members_guard()', ''),
            ('private.recurring_rule_valid(jsonb)', 'sumdoor_jobs,sumdoor_service'),
            ('private.rotate_inbox_slug(uuid)', 'sumdoor_service'),
            ('private.search_transaction_ids(uuid,text,text)', 'authenticated,sumdoor_service'),
            ('private.space_has_active_client(uuid)', 'authenticated'),
            ('private.space_ids_for_user()', 'authenticated'),
            ('private.spaces_created_activity()', ''),
            ('private.storage_no_truncate()', ''),
            ('private.sync_user_email()', ''),
            ('private.transaction_splits_category_lineage()', ''),
            ('private.transaction_splits_sum_guard()', ''),
            ('private.transactions_category_lineage()', ''),
            ('private.transactions_unknown_amount_guard()', ''),
            ('private.transfer_evidence_valid(jsonb)', 'authenticated,sumdoor_jobs,sumdoor_service'),
            ('private.transfer_pair_guard()', ''),
            ('private.user_email(uuid)', 'sumdoor_service') $$,
  'proacl: every private function names, beside its owner, exactly the roles its migration grants'
);

select * from finish();
rollback;
