-- Context: Agentic · Connections · Block: B02/S3 · Band: 00–09
-- The credentials plane of 07_private_credentials.sql (ADR 0009 D3, D5; ADR 0011 D3–D4; DZ-68): six
-- tables behind the missing grant and a restrictive AAL2 policy, `resource` on codes and tokens, the
-- cascades from spaces and users, saltedge_customers' EULA timestamp, and
-- private.space_has_active_client(space).
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
-- The acting roles below call pgTAP as themselves: its functions belong to supabase_admin and stay
-- executable by PUBLIC.
-- The owner may administer the runtime roles but not act as them (PostgreSQL 16+; AGENTS.md §9).
grant sumdoor_api, sumdoor_service, sumdoor_jobs to postgres with set true, inherit false;

select plan(81);

insert into auth.users (id, email) values
  ('11111111-1111-4111-8111-111111111111', 'credentials-owner@test.sumdoor.localhost'),
  ('22222222-2222-4222-8222-222222222222', 'credentials-other@test.sumdoor.localhost');
create temporary table persona on commit drop as
  select s.owner_id as user_id, s.id as space_id,
         case s.owner_id when '11111111-1111-4111-8111-111111111111' then 'owner' else 'other' end as who
  from public.spaces s
  where s.owner_id in ('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222');
grant select on persona to public;

-- ── Shape ─────────────────────────────────────────────────────────────────────────────────────────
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
select columns_are('private', 'saltedge_customers',
  array['space_id', 'customer_id', 'eula_accepted_at', 'created_at'],
  'saltedge_customers holds the customer id and the EULA timestamp, nothing about the person');
select col_not_null('private', 'saltedge_customers', 'eula_accepted_at', 'eula_accepted_at is NOT NULL');
-- Every primary, unique and foreign key, with the table and column a foreign key points at and what
-- it does on delete (c = cascade).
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
  $$ select * from pg_temp.keys_of('private.api_keys') $$,
  $$ values ('api_keys_hash_key', 'u', 'hash', null::text, null::text, null::text),
            ('api_keys_pkey', 'p', 'id', null, null, null),
            ('api_keys_space_id_fkey', 'f', 'space_id', 'public.spaces', 'id', 'c'),
            ('api_keys_user_id_fkey', 'f', 'user_id', 'public.users', 'id', 'c') $$,
  'api_keys: id is the primary key, hash is unique, and the row goes with public.spaces and public.users'
);
select results_eq(
  $$ select * from pg_temp.keys_of('private.oauth_clients') $$,
  $$ values ('oauth_clients_client_id_key', 'u', 'client_id', null::text, null::text, null::text),
            ('oauth_clients_pkey', 'p', 'id', null, null, null) $$,
  'oauth_clients: id is the primary key and client_id is unique; a global table with no foreign key'
);
select results_eq(
  $$ select * from pg_temp.keys_of('private.oauth_codes') $$,
  $$ values ('oauth_codes_client_id_fkey', 'f', 'client_id', 'private.oauth_clients', 'client_id', 'c'),
            ('oauth_codes_pkey', 'p', 'code_hash', null, null, null),
            ('oauth_codes_space_id_fkey', 'f', 'space_id', 'public.spaces', 'id', 'c'),
            ('oauth_codes_user_id_fkey', 'f', 'user_id', 'public.users', 'id', 'c') $$,
  'oauth_codes: code_hash is the primary key, and the row goes with its client, public.spaces and public.users'
);
select results_eq(
  $$ select * from pg_temp.keys_of('private.oauth_tokens') $$,
  $$ values ('oauth_tokens_client_id_fkey', 'f', 'client_id', 'private.oauth_clients', 'client_id', 'c'),
            ('oauth_tokens_pkey', 'p', 'token_hash', null, null, null),
            ('oauth_tokens_refresh_token_hash_key', 'u', 'refresh_token_hash', null, null, null),
            ('oauth_tokens_space_id_fkey', 'f', 'space_id', 'public.spaces', 'id', 'c'),
            ('oauth_tokens_user_id_fkey', 'f', 'user_id', 'public.users', 'id', 'c') $$,
  'oauth_tokens: token_hash is the primary key, refresh_token_hash is unique, and the row goes with its client, public.spaces and public.users'
);
select results_eq(
  $$ select * from pg_temp.keys_of('private.provider_credentials') $$,
  $$ values ('provider_credentials_pkey', 'p', 'connection_id', null::text, null::text, null::text) $$,
  'provider_credentials: connection_id is the primary key; its foreign key lands with connections (B13)'
);
select results_eq(
  $$ select * from pg_temp.keys_of('private.saltedge_customers') $$,
  $$ values ('saltedge_customers_customer_id_key', 'u', 'customer_id', null::text, null::text, null::text),
            ('saltedge_customers_pkey', 'p', 'space_id', null, null, null),
            ('saltedge_customers_space_id_fkey', 'f', 'space_id', 'public.spaces', 'id', 'c') $$,
  'saltedge_customers: space_id is the primary key and goes with public.spaces; customer_id is unique'
);
select results_eq(
  $$ select i.indexname::text collate "default", i.indexdef from pg_indexes i
     where i.schemaname = 'private'
       and i.tablename in ('api_keys', 'oauth_clients', 'oauth_codes', 'oauth_tokens', 'provider_credentials',
                           'saltedge_customers')
       and i.indexname not in (select c.conname from pg_constraint c where c.connamespace = 'private'::regnamespace)
     order by 1 $$,
  $$ values
     ('api_keys_space_id_idx', 'CREATE INDEX api_keys_space_id_idx ON private.api_keys USING btree (space_id)'),
     ('api_keys_user_id_idx', 'CREATE INDEX api_keys_user_id_idx ON private.api_keys USING btree (user_id)'),
     ('oauth_codes_client_id_idx', 'CREATE INDEX oauth_codes_client_id_idx ON private.oauth_codes USING btree (client_id)'),
     ('oauth_codes_space_id_idx', 'CREATE INDEX oauth_codes_space_id_idx ON private.oauth_codes USING btree (space_id)'),
     ('oauth_codes_user_id_idx', 'CREATE INDEX oauth_codes_user_id_idx ON private.oauth_codes USING btree (user_id)'),
     ('oauth_tokens_client_id_idx', 'CREATE INDEX oauth_tokens_client_id_idx ON private.oauth_tokens USING btree (client_id)'),
     ('oauth_tokens_space_id_idx', 'CREATE INDEX oauth_tokens_space_id_idx ON private.oauth_tokens USING btree (space_id)'),
     ('oauth_tokens_user_id_idx', 'CREATE INDEX oauth_tokens_user_id_idx ON private.oauth_tokens USING btree (user_id)') $$,
  'every foreign key column that no key already indexes has its own index, so a cascade never scans the table'
);
-- The one purpose the Data minimisation contract row quotes for this plane, word for word (D68).
select is(
  (select col_description(a.attrelid, a.attnum) from pg_attribute a
   where a.attrelid = 'private.saltedge_customers'::regclass and a.attname = 'eula_accepted_at'),
  'when the User accepted the Salt Edge EULA on the first Salt Edge connect; Salt Edge requires it',
  'eula_accepted_at states the purpose the contract row gives it, word for word'
);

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
  $$ select r || ' ' || t from unnest(array['anon', 'authenticated', 'sumdoor_api', 'sumdoor_jobs']) r,
       unnest(array['api_keys', 'oauth_clients', 'oauth_codes', 'oauth_tokens', 'provider_credentials',
                     'saltedge_customers']) t
     where has_table_privilege(r, 'private.' || t, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
        or has_any_column_privilege(r, 'private.' || t, 'SELECT,INSERT,UPDATE,REFERENCES') $$,
  'anon, authenticated, sumdoor_api and sumdoor_jobs hold nothing on any credential table'
);
-- Each privilege on its own: has_table_privilege() with a list answers true when any one is held.
select ok(
  (select bool_and(has_table_privilege('sumdoor_service', 'private.' || t, p))
   from unnest(array['api_keys', 'oauth_clients', 'oauth_codes', 'oauth_tokens', 'provider_credentials',
                     'saltedge_customers']) t,
        unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE']) p)
  and not (select bool_or(has_table_privilege('sumdoor_service', 'private.' || t, 'TRUNCATE'))
           from unnest(array['api_keys', 'oauth_clients', 'oauth_codes', 'oauth_tokens', 'provider_credentials',
                             'saltedge_customers']) t),
  'sumdoor_service holds DML, never TRUNCATE, on every credential table'
);

set local role sumdoor_jobs;
select throws_ok(format('select * from private.%I', t), '42501', null, 'sumdoor_jobs is refused on private.' || t)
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

-- ── privilegedProcedure-shaped writes, as sumdoor_service ───────────────────────────────────────────
set local role sumdoor_service;
select lives_ok(
  $$ insert into private.oauth_clients (client_id, name, redirect_uris, scopes, registration_kind)
     values ('client-claude', 'Claude', array['https://claude.ai/api/mcp/auth_callback'], array['read'], 'dcr') $$,
  'sumdoor_service registers an OAuth client'
);
select lives_ok(
  $$ insert into private.api_keys (space_id, user_id, name, hash, hint, scopes)
     select space_id, user_id, 'CLI', 'hash-' || who, who, array['read'] from persona $$,
  'sumdoor_service mints an API key for each Space'
);
select lives_ok(
  $$ insert into private.oauth_codes (code_hash, client_id, user_id, space_id, scopes, code_challenge,
                                      code_challenge_method, redirect_uri, resource, expires_at)
     select 'code-' || who, 'client-claude', user_id, space_id, array['read'], 'challenge', 'S256',
            'https://claude.ai/api/mcp/auth_callback', 'https://api.sumdoor.com', now() + interval '10 minutes'
     from persona $$,
  'sumdoor_service stores an authorisation code with its resource'
);
select lives_ok(
  $$ insert into private.oauth_tokens (token_hash, refresh_token_hash, client_id, user_id, space_id, scopes,
                                       resource, expires_at, refresh_expires_at)
     select 'token-' || who, 'refresh-' || who, 'client-claude', user_id, space_id, array['read'],
            'https://api.sumdoor.com', now() + interval '1 hour', now() + interval '30 days'
     from persona $$,
  'sumdoor_service issues tokens with their resource'
);
select lives_ok(
  $$ insert into private.saltedge_customers (space_id, customer_id, eula_accepted_at)
     select space_id, 'se-' || who, now() from persona $$,
  'sumdoor_service records a Salt Edge customer with its EULA time'
);
select lives_ok(
  $$ insert into private.provider_credentials (connection_id, provider, access_token_enc, key_version)
     values ('77777777-7777-4777-8777-777777777777', 'plaid', '\x00112233', 1) $$,
  'sumdoor_service stores encrypted Provider tokens'
);
select results_eq(
  $$ select (select count(*)::int from private.api_keys k join persona p using (space_id)),
            (select count(*)::int from private.oauth_codes c join persona p using (space_id)),
            (select count(*)::int from private.oauth_tokens t join persona p using (space_id)),
            (select count(*)::int from private.saltedge_customers s join persona p using (space_id)) $$,
  $$ values (2, 2, 2, 2) $$,
  'read-back as sumdoor_service: every write landed, across both Spaces (BYPASSRLS)'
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
select lives_ok(
  $$ insert into private.provider_credentials (connection_id, provider, access_token_enc, key_version)
     values ('88888888-8888-4888-8888-888888888888', 'saltedge', '\x00', 1) $$,
  'a saltedge Connection holds Provider tokens, as a plaid one does'
);
select throws_ok(
  $$ insert into private.provider_credentials (connection_id, provider, access_token_enc, key_version)
     values (gen_random_uuid(), 'plaid', '\x00', 0) $$,
  '23514', 'new row for relation "provider_credentials" violates check constraint "provider_credentials_key_version_check"',
  'a key version starts at 1'
);
select lives_ok(
  $$ insert into private.oauth_clients (client_id, name, redirect_uris, scopes, registration_kind,
                                        client_metadata_url)
     values ('https://client.example/meta.json', 'CIMD', array['https://client.example/cb'], array['read'], 'cimd',
             'https://client.example/meta.json') $$,
  'a cimd client is registered with its metadata document URL'
);
select lives_ok(
  $$ insert into private.oauth_clients (client_id, name, redirect_uris, scopes, registration_kind)
     values ('client-static', 'Static', array['https://static.example/cb'], array['read'], 'static') $$,
  'a static client is registered'
);
select throws_ok(
  $$ insert into private.oauth_clients (client_id, name, redirect_uris, scopes, registration_kind)
     values ('', 'X', array['https://x'], array['read'], 'dcr') $$,
  '23514', 'new row for relation "oauth_clients" violates check constraint "oauth_clients_client_id_check"',
  'a client has a client id'
);
select throws_ok(
  $$ insert into private.oauth_clients (client_id, name, redirect_uris, scopes, registration_kind)
     values ('client-nameless', '', array['https://x'], array['read'], 'dcr') $$,
  '23514', 'new row for relation "oauth_clients" violates check constraint "oauth_clients_name_check"',
  'a client has a name for the consent page'
);
select throws_ok(
  $$ insert into private.oauth_clients (client_id, name, redirect_uris, scopes, registration_kind)
     values ('client-no-redirect', 'X', '{}', array['read'], 'dcr') $$,
  '23514', 'new row for relation "oauth_clients" violates check constraint "oauth_clients_redirect_uris_check"',
  'a client registers at least one redirect URI'
);
select throws_ok(
  $$ insert into private.api_keys (space_id, user_id, name, hash, hint, scopes)
     select space_id, user_id, '', 'hash-check-name', 'x', array['read'] from persona where who = 'owner' $$,
  '23514', 'new row for relation "api_keys" violates check constraint "api_keys_name_check"', 'a key has a name'
);
select throws_ok(
  $$ insert into private.api_keys (space_id, user_id, name, hash, hint, scopes)
     select space_id, user_id, 'CLI', '', 'x', array['read'] from persona where who = 'owner' $$,
  '23514', 'new row for relation "api_keys" violates check constraint "api_keys_hash_check"', 'a key has a hash'
);
select throws_ok(
  $$ insert into private.api_keys (space_id, user_id, name, hash, prefix, hint, scopes)
     select space_id, user_id, 'CLI', 'hash-check-prefix', '', 'x', array['read'] from persona where who = 'owner' $$,
  '23514', 'new row for relation "api_keys" violates check constraint "api_keys_prefix_check"', 'a key has a prefix'
);
select throws_ok(
  $$ insert into private.api_keys (space_id, user_id, name, hash, hint, scopes)
     select space_id, user_id, 'CLI', 'hash-check-hint', '', array['read'] from persona where who = 'owner' $$,
  '23514', 'new row for relation "api_keys" violates check constraint "api_keys_hint_check"', 'a key has a hint'
);
select throws_ok(
  $$ insert into private.oauth_codes (code_hash, client_id, user_id, space_id, scopes, code_challenge,
                                      code_challenge_method, redirect_uri, expires_at)
     select '', 'client-claude', user_id, space_id, array['read'], 'c', 'S256', 'https://x', now()
     from persona where who = 'owner' $$,
  '23514', 'new row for relation "oauth_codes" violates check constraint "oauth_codes_code_hash_check"',
  'a code has a hash'
);
select throws_ok(
  $$ insert into private.oauth_codes (code_hash, client_id, user_id, space_id, scopes, code_challenge,
                                      code_challenge_method, redirect_uri, expires_at)
     select 'code-no-challenge', 'client-claude', user_id, space_id, array['read'], '', 'S256', 'https://x', now()
     from persona where who = 'owner' $$,
  '23514', 'new row for relation "oauth_codes" violates check constraint "oauth_codes_code_challenge_check"',
  'a code has a PKCE challenge'
);
select throws_ok(
  $$ insert into private.oauth_tokens (token_hash, refresh_token_hash, client_id, user_id, space_id, scopes,
                                       expires_at, refresh_expires_at)
     select '', 'refresh-check-1', 'client-claude', user_id, space_id, array['read'], now(), now()
     from persona where who = 'owner' $$,
  '23514', 'new row for relation "oauth_tokens" violates check constraint "oauth_tokens_token_hash_check"',
  'an access token has a hash'
);
select throws_ok(
  $$ insert into private.oauth_tokens (token_hash, refresh_token_hash, client_id, user_id, space_id, scopes,
                                       expires_at, refresh_expires_at)
     select 'token-check-2', '', 'client-claude', user_id, space_id, array['read'], now(), now()
     from persona where who = 'owner' $$,
  '23514', 'new row for relation "oauth_tokens" violates check constraint "oauth_tokens_refresh_token_hash_check"',
  'a refresh token has a hash'
);
select throws_ok(
  $$ insert into private.oauth_tokens (token_hash, refresh_token_hash, client_id, user_id, space_id, scopes,
                                       expires_at, refresh_expires_at)
     select 'token-check-3', 'refresh-owner', 'client-claude', user_id, space_id, array['read'], now(), now()
     from persona where who = 'other' $$,
  '23505', 'duplicate key value violates unique constraint "oauth_tokens_refresh_token_hash_key"',
  'a refresh token hash is unique: it renews one grant'
);
select throws_ok(
  $$ update private.saltedge_customers set customer_id = ''
     where space_id = (select space_id from persona where who = 'owner') $$,
  '23514', 'new row for relation "saltedge_customers" violates check constraint "saltedge_customers_customer_id_check"',
  'a Salt Edge customer has an id'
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
  (select array_agg(r order by r) from unnest(array['anon','authenticated','sumdoor_api','sumdoor_service','sumdoor_jobs']) r
   where has_function_privilege(r, 'private.space_has_active_client(uuid)', 'EXECUTE')),
  array['authenticated'], 'space_has_active_client: of the runtime roles, only authenticated executes it'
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
set local role sumdoor_jobs;
select throws_ok($$ select private.space_has_active_client(gen_random_uuid()) $$, '42501', null,
  'sumdoor_jobs cannot call space_has_active_client');
reset role;
set local role anon;
select throws_ok($$ select private.space_has_active_client(gen_random_uuid()) $$, '42501', null,
  'anon cannot call space_has_active_client');
reset role;

-- ── Cascades from an OAuth client, from spaces and from users (ADR 0022 D3) ────────────────────
insert into private.oauth_clients (client_id, name, redirect_uris, scopes, registration_kind)
values ('client-gone', 'Gone', array['https://gone'], array['read'], 'dcr');
insert into private.oauth_codes (code_hash, client_id, user_id, space_id, scopes, code_challenge,
                                 code_challenge_method, redirect_uri, expires_at)
select 'code-gone', 'client-gone', user_id, space_id, array['read'], 'c', 'S256', 'https://gone', now()
from persona where who = 'other';
insert into private.oauth_tokens (token_hash, refresh_token_hash, client_id, user_id, space_id, scopes,
                                  expires_at, refresh_expires_at)
select 'token-gone', 'refresh-gone', 'client-gone', user_id, space_id, array['read'], now(), now()
from persona where who = 'other';
select results_eq(
  $$ select (select count(*)::int from private.oauth_codes where code_hash = 'code-gone'),
            (select count(*)::int from private.oauth_tokens where token_hash = 'token-gone') $$,
  $$ values (1, 1) $$,
  'control: the client''s code and token are present before the client is deleted'
);
delete from private.oauth_clients where client_id = 'client-gone';
select results_eq(
  $$ select (select count(*)::int from private.oauth_codes where code_hash = 'code-gone'),
            (select count(*)::int from private.oauth_tokens where token_hash = 'token-gone') $$,
  $$ values (0, 0) $$,
  'deleting an OAuth client removes its codes and tokens'
);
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

select * from finish();
rollback;
