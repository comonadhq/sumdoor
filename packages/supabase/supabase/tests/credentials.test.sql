-- Context: Agentic · Connections · Block: B02/S3
-- The credentials plane of 07_private_credentials.sql (ADR 0009 D3, D5; ADR 0011 D3–D4; DZ-68): six
-- tables behind the missing grant and a restrictive AAL2 policy, `resource` on codes and tokens, the
-- cascades from spaces and users, saltedge_customers' EULA timestamp, and
-- private.space_has_active_client(space).
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
-- pgTAP's functions, when this transaction creates them, start callable by no one (DS-73); the acting
-- roles below need them, for this transaction only.
grant execute on all functions in schema extensions to public;
-- The owner may administer the runtime roles but not act as them (PostgreSQL 16+; AGENTS.md §9).
grant nech_api, nech_service, nech_jobs to postgres with set true, inherit false;

select plan(68);

insert into auth.users (id, email) values
  ('11111111-1111-4111-8111-111111111111', 'credentials-owner@test.nech.localhost'),
  ('22222222-2222-4222-8222-222222222222', 'credentials-other@test.nech.localhost');
create temporary table persona on commit drop as
  select s.owner_id as user_id, s.id as space_id,
         case s.owner_id when '11111111-1111-4111-8111-111111111111' then 'owner' else 'other' end as who
  from public.spaces s
  where s.owner_id in ('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222');
grant select on persona to public;

-- ── Shape ─────────────────────────────────────────────────────────────────────────────────────────
select has_table('private', t, 'private.' || t || ' exists')
from unnest(array['api_keys', 'oauth_clients', 'oauth_codes', 'oauth_tokens', 'provider_credentials',
                  'saltedge_customers']) t;
select is_empty(
  $$ select c.relname from pg_class c
     where c.relnamespace = 'private'::regnamespace
       and c.relname in ('api_keys', 'oauth_clients', 'oauth_codes', 'oauth_tokens', 'provider_credentials',
                         'saltedge_customers')
       and not (c.relrowsecurity and c.relforcerowsecurity) $$,
  'every credential table is ENABLE + FORCE ROW LEVEL SECURITY'
);
-- Exactly one policy on each: restrictive, for all commands, to authenticated, requiring AAL2.
select is_empty(
  $$ select t from unnest(array['api_keys', 'oauth_clients', 'oauth_codes', 'oauth_tokens',
                                'provider_credentials', 'saltedge_customers']) t
     where (select count(*) from pg_policy p
            where p.polrelid = ('private.' || t)::regclass and not p.polpermissive and p.polcmd = '*'
              and p.polroles = array['authenticated'::regrole::oid]
              and pg_get_expr(p.polqual, p.polrelid) = 'private.is_aal2()'
              and pg_get_expr(p.polwithcheck, p.polrelid) = 'private.is_aal2()') <> 1
        or (select count(*) from pg_policy p where p.polrelid = ('private.' || t)::regclass) <> 1 $$,
  'each credential table carries one restrictive private.is_aal2() policy and nothing else'
);
select columns_are('private', 'api_keys',
  array['id', 'space_id', 'user_id', 'name', 'hash', 'prefix', 'hint', 'scopes', 'disabled_tools',
        'last_used_at', 'expires_at', 'revoked_at', 'created_at'],
  'api_keys has exactly the contract''s columns');
select columns_are('private', 'oauth_clients',
  array['id', 'client_id', 'client_secret_hash', 'name', 'redirect_uris', 'scopes', 'registration_kind',
        'client_metadata_url', 'created_at'],
  'oauth_clients has exactly the contract''s columns');
select columns_are('private', 'oauth_codes',
  array['code_hash', 'client_id', 'user_id', 'space_id', 'scopes', 'code_challenge', 'code_challenge_method',
        'redirect_uri', 'resource', 'expires_at', 'used_at'],
  'oauth_codes has exactly the contract''s columns, resource included');
select columns_are('private', 'oauth_tokens',
  array['token_hash', 'refresh_token_hash', 'client_id', 'user_id', 'space_id', 'scopes', 'resource',
        'expires_at', 'refresh_expires_at', 'revoked_at', 'last_used_at'],
  'oauth_tokens has exactly the contract''s columns, resource included');
select columns_are('private', 'provider_credentials',
  array['connection_id', 'provider', 'access_token_enc', 'refresh_token_enc', 'key_version', 'rotated_at'],
  'provider_credentials has exactly the contract''s columns');
select columns_are('private', 'saltedge_customers',
  array['space_id', 'customer_id', 'eula_accepted_at', 'created_at'],
  'saltedge_customers holds the customer id and the EULA timestamp, nothing about the person');
select col_not_null('private', 'saltedge_customers', 'eula_accepted_at', 'eula_accepted_at is NOT NULL');
select col_default_is('private', 'api_keys', 'prefix', 'nech_pat_', 'the key prefix defaults to nech_pat_');

-- ── The missing grant is the control ──────────────────────────────────────────────────────────────
select is(
  (select count(*)::int from information_schema.role_table_grants
   where table_schema = 'private' and grantee = 'authenticated'),
  0, 'role_table_grants: authenticated holds no grant on any private table'
);
grant select on private.api_keys to authenticated;
select is(
  (select count(*)::int from information_schema.role_table_grants
   where table_schema = 'private' and grantee = 'authenticated'),
  1, 'planted: a grant to authenticated on private.api_keys is counted'
);
revoke select on private.api_keys from authenticated;
select is_empty(
  $$ select r || ' ' || t from unnest(array['anon', 'authenticated', 'nech_api', 'nech_jobs']) r,
       unnest(array['api_keys', 'oauth_clients', 'oauth_codes', 'oauth_tokens', 'provider_credentials',
                     'saltedge_customers']) t
     where has_table_privilege(r, 'private.' || t, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
        or has_any_column_privilege(r, 'private.' || t, 'SELECT,INSERT,UPDATE,REFERENCES') $$,
  'anon, authenticated, nech_api and nech_jobs hold nothing on any credential table'
);
-- Each privilege on its own: has_table_privilege() with a list answers true when any one is held.
select ok(
  (select bool_and(has_table_privilege('nech_service', 'private.' || t, p))
   from unnest(array['api_keys', 'oauth_clients', 'oauth_codes', 'oauth_tokens', 'provider_credentials',
                     'saltedge_customers']) t,
        unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE']) p)
  and not (select bool_or(has_table_privilege('nech_service', 'private.' || t, 'TRUNCATE'))
           from unnest(array['api_keys', 'oauth_clients', 'oauth_codes', 'oauth_tokens', 'provider_credentials',
                             'saltedge_customers']) t),
  'nech_service holds DML, never TRUNCATE, on every credential table'
);

set local role nech_jobs;
select throws_ok(format('select * from private.%I', t), '42501', null, 'nech_jobs is refused on private.' || t)
from unnest(array['api_keys', 'oauth_clients', 'oauth_codes', 'oauth_tokens', 'provider_credentials',
                  'saltedge_customers']) t;
reset role;
select set_config('request.jwt.claims',
  '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated","aal":"aal2"}', true);
set local role authenticated;
select throws_ok(format('select * from private.%I', t), '42501', null,
  'authenticated is refused on private.' || t || ', even at AAL2')
from unnest(array['api_keys', 'oauth_clients', 'oauth_codes', 'oauth_tokens', 'provider_credentials',
                  'saltedge_customers']) t;
reset role;

-- ── privilegedProcedure-shaped writes, as nech_service ───────────────────────────────────────────
set local role nech_service;
select lives_ok(
  $$ insert into private.oauth_clients (client_id, name, redirect_uris, scopes, registration_kind)
     values ('client-claude', 'Claude', array['https://claude.ai/api/mcp/auth_callback'], array['read'], 'dcr') $$,
  'nech_service registers an OAuth client'
);
select lives_ok(
  $$ insert into private.api_keys (space_id, user_id, name, hash, hint, scopes)
     select space_id, user_id, 'CLI', 'hash-' || who, who, array['read'] from persona $$,
  'nech_service mints an API key for each Space'
);
select lives_ok(
  $$ insert into private.oauth_codes (code_hash, client_id, user_id, space_id, scopes, code_challenge,
                                      code_challenge_method, redirect_uri, resource, expires_at)
     select 'code-' || who, 'client-claude', user_id, space_id, array['read'], 'challenge', 'S256',
            'https://claude.ai/api/mcp/auth_callback', 'https://api.nech.ai', now() + interval '10 minutes'
     from persona $$,
  'nech_service stores an authorisation code with its resource'
);
select lives_ok(
  $$ insert into private.oauth_tokens (token_hash, refresh_token_hash, client_id, user_id, space_id, scopes,
                                       resource, expires_at, refresh_expires_at)
     select 'token-' || who, 'refresh-' || who, 'client-claude', user_id, space_id, array['read'],
            'https://api.nech.ai', now() + interval '1 hour', now() + interval '30 days'
     from persona $$,
  'nech_service issues tokens with their resource'
);
select lives_ok(
  $$ insert into private.saltedge_customers (space_id, customer_id, eula_accepted_at)
     select space_id, 'se-' || who, now() from persona $$,
  'nech_service records a Salt Edge customer with its EULA time'
);
select lives_ok(
  $$ insert into private.provider_credentials (connection_id, provider, access_token_enc, key_version)
     values ('77777777-7777-4777-8777-777777777777', 'plaid', '\x00112233', 1) $$,
  'nech_service stores encrypted Provider tokens'
);
select results_eq(
  $$ select (select count(*)::int from private.api_keys k join persona p using (space_id)),
            (select count(*)::int from private.oauth_codes c join persona p using (space_id)),
            (select count(*)::int from private.oauth_tokens t join persona p using (space_id)),
            (select count(*)::int from private.saltedge_customers s join persona p using (space_id)) $$,
  $$ values (2, 2, 2, 2) $$,
  'read-back as nech_service: every write landed, across both Spaces (BYPASSRLS)'
);
select is(
  (select resource from private.oauth_tokens where token_hash = 'token-owner'), 'https://api.nech.ai',
  'read-back: the token carries its resource audience'
);

-- Constraints.
select throws_ok(
  $$ insert into private.saltedge_customers (space_id, customer_id)
     select space_id, 'se-no-eula' from persona where who = 'owner' $$,
  '23502', null, 'a saltedge_customers row without eula_accepted_at is refused (23502)'
);
select throws_ok(
  $$ update private.saltedge_customers set customer_id = 'se-owner'
     where space_id = (select space_id from persona where who = 'other') $$,
  '23505', null, 'a Salt Edge customer id belongs to one Space'
);
select throws_ok(
  $$ insert into private.api_keys (space_id, user_id, name, hash, hint, scopes)
     select space_id, user_id, 'Copy', 'hash-owner', 'x', array['read'] from persona where who = 'owner' $$,
  '23505', null, 'a key hash is unique'
);
select throws_ok(
  $$ insert into private.oauth_codes (code_hash, client_id, user_id, space_id, scopes, code_challenge,
                                      code_challenge_method, redirect_uri, expires_at)
     select 'code-plain', 'client-claude', user_id, space_id, array['read'], 'c', 'plain', 'https://x', now()
     from persona where who = 'owner' $$,
  '23514', null, 'PKCE is S256 only'
);
select throws_ok(
  $$ insert into private.oauth_clients (client_id, name, redirect_uris, scopes, registration_kind)
     values ('client-x', 'X', array['https://x'], array['read'], 'implicit') $$,
  '23514', null, 'registration_kind is dcr, cimd or static'
);
select throws_ok(
  $$ insert into private.oauth_clients (client_id, name, redirect_uris, scopes, registration_kind,
                                        client_metadata_url)
     values ('client-y', 'Y', array['https://y'], array['read'], 'dcr', 'https://y/meta.json') $$,
  '23514', null, 'only a cimd client carries a metadata document URL'
);
select throws_ok(
  $$ insert into private.provider_credentials (connection_id, provider, access_token_enc, key_version)
     values (gen_random_uuid(), 'manual', '\x00', 1) $$,
  '23514', null, 'a manual or csv Connection holds no Provider tokens'
);
reset role;

-- ── The restrictive AAL2 policy ───────────────────────────────────────────────────────────────────
-- Planted for this transaction: the grant and the permissive policy a future credential view would
-- add. The restrictive policy must still hold an aal1 session to nothing.
grant select on private.api_keys to authenticated;
create policy api_keys_probe_own on private.api_keys for select to authenticated
  using (space_id in (select private.space_ids_for_user()));
select set_config('request.jwt.claims',
  '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated","aal":"aal1"}', true);
set local role authenticated;
select is((select count(*)::int from private.api_keys), 0,
  'restrictive policy: an aal1 session reads no key, even with a grant and a permissive policy');
reset role;
select set_config('request.jwt.claims',
  '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated","aal":"aal2"}', true);
set local role authenticated;
select is((select array_agg(hint) from private.api_keys), array['owner'],
  'restrictive policy: an aal2 session reads its own key only');
reset role;
drop policy api_keys_probe_own on private.api_keys;
revoke select on private.api_keys from authenticated;

-- ── private.space_has_active_client(space) ───────────────────────────────────────────────────────
select ok(
  (select p.prosecdef and p.provolatile = 's' and p.proconfig = array['search_path=""']
   from pg_proc p where p.oid = 'private.space_has_active_client(uuid)'::regprocedure),
  'space_has_active_client is STABLE, SECURITY DEFINER, with an empty search_path'
);
select is(
  (select array_agg(r order by r) from unnest(array['anon','authenticated','nech_api','nech_service','nech_jobs']) r
   where has_function_privilege(r, 'private.space_has_active_client(uuid)', 'EXECUTE')),
  array['authenticated'], 'space_has_active_client: EXECUTE to authenticated only'
);
-- Start from the OAuth grant alone: the owner's key is revoked first.
update private.api_keys set revoked_at = now() where hint = 'owner';
create function pg_temp.owner_active(space_of text) returns boolean language plpgsql as $$
declare
  answer boolean;
begin
  perform set_config('request.jwt.claims',
    '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);
  set local role authenticated;
  select private.space_has_active_client((select space_id from persona where who = space_of)) into answer;
  reset role;
  return answer;
end;
$$;
select is(pg_temp.owner_active('owner'), true, 'true with an unrevoked, unexpired OAuth grant');
update private.oauth_tokens set expires_at = now() - interval '1 minute' where token_hash = 'token-owner';
select is(pg_temp.owner_active('owner'), true,
  'true while the refresh token lasts, though the access token has expired');
update private.oauth_tokens set refresh_expires_at = now() - interval '1 minute' where token_hash = 'token-owner';
select is(pg_temp.owner_active('owner'), false,
  'false once the refresh token has expired too: the grant can no longer be used or renewed (DS-80)');
update private.oauth_tokens set refresh_expires_at = now() + interval '30 days' where token_hash = 'token-owner';
update private.oauth_tokens set revoked_at = now() where token_hash = 'token-owner';
select is(pg_temp.owner_active('owner'), false, 'false once the OAuth grant is revoked');
update private.api_keys set revoked_at = null where hint = 'owner';
select is(pg_temp.owner_active('owner'), true, 'true with an unrevoked key without expiry');
update private.api_keys set expires_at = now() - interval '1 minute' where hint = 'owner';
select is(pg_temp.owner_active('owner'), false, 'false once the key has expired');
update private.api_keys set expires_at = now() + interval '1 day' where hint = 'owner';
select is(pg_temp.owner_active('owner'), true, 'true with a key that expires later');
update private.api_keys set revoked_at = now() where hint = 'owner';
select is(pg_temp.owner_active('owner'), false, 'false after the key is revoked');
select is(pg_temp.owner_active('other'), false,
  'false for another User''s Space, though it has an active key and grant');
select set_config('request.jwt.claims',
  '{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated"}', true);
set local role authenticated;
select is(private.space_has_active_client((select space_id from persona where who = 'other')), true,
  'control: the other User''s own Space answers true for them');
select is(private.space_has_active_client(null), false, 'false for a null Space');
reset role;
set local role nech_jobs;
select throws_ok($$ select private.space_has_active_client(gen_random_uuid()) $$, '42501', null,
  'nech_jobs cannot call space_has_active_client');
reset role;
set local role anon;
select throws_ok($$ select private.space_has_active_client(gen_random_uuid()) $$, '42501', null,
  'anon cannot call space_has_active_client');
reset role;

-- ── Cascades from spaces and users (ADR 0022 D3) ──────────────────────────────────────────────────
delete from public.spaces where id = (select space_id from persona where who = 'other');
select results_eq(
  $$ select (select count(*)::int from private.saltedge_customers where customer_id = 'se-other'),
            (select count(*)::int from private.api_keys where hash = 'hash-other'),
            (select count(*)::int from private.oauth_codes where code_hash = 'code-other'),
            (select count(*)::int from private.oauth_tokens where token_hash = 'token-other') $$,
  $$ values (0, 0, 0, 0) $$,
  'deleting a Space removes its saltedge_customers row, keys, codes and tokens'
);
select is((select count(*)::int from private.saltedge_customers where customer_id = 'se-owner'), 1,
  'control: the owner''s Salt Edge customer stays');
delete from auth.users where id = '11111111-1111-4111-8111-111111111111';
select results_eq(
  $$ select (select count(*)::int from private.saltedge_customers where customer_id = 'se-owner'),
            (select count(*)::int from private.api_keys where hash = 'hash-owner'),
            (select count(*)::int from private.oauth_codes where code_hash = 'code-owner'),
            (select count(*)::int from private.oauth_tokens where token_hash = 'token-owner') $$,
  $$ values (0, 0, 0, 0) $$,
  'deleting the auth user cascades through users and spaces to every credential row of the Space'
);
insert into private.oauth_clients (client_id, name, redirect_uris, scopes, registration_kind)
values ('client-gone', 'Gone', array['https://gone'], array['read'], 'dcr');
insert into private.oauth_tokens (token_hash, refresh_token_hash, client_id, user_id, space_id, scopes,
                                  expires_at, refresh_expires_at)
select 'token-gone', 'refresh-gone', 'client-gone', s.owner_id, s.id, array['read'], now(), now()
from public.spaces s limit 1;
delete from private.oauth_clients where client_id = 'client-gone';
select is((select count(*)::int from private.oauth_tokens where token_hash = 'token-gone'), 0,
  'deleting an OAuth client removes its tokens');

select * from finish();
rollback;
