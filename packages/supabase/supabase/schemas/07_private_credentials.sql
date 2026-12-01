-- Context: Agentic · Connections · Block: B02/S3 · Band: 00–09 (spine)
-- The credentials plane (ADR 0009 D3, D5; ADR 0011 D3–D4; D49 as amended by D68): API keys and the
-- OAuth 2.1 authorisation server's state (Agentic: api_keys, oauth_*), Provider tokens and the Salt
-- Edge Partner customer (Connections: provider_credentials, saltedge_customers). Only hashes or
-- ciphertext of a secret are stored. Each table is ENABLE + FORCE RLS; no role that honours
-- RLS holds a grant (the missing grant is the control), and each carries a restrictive
-- `private.is_aal2()` policy, so any permissive policy a later Block adds for a credential view
-- answers only an AAL2 session. The service rungs run as sumdoor_service, which bypasses RLS: AAL2 for
-- a service write is checked by privilegedProcedure in the API (B05), not by these policies. Every
-- Space-owned row is deleted with its Space or its User (ADR 0022 D3).

-- ── private.api_keys ───────────────────────────────────────────────────────────────────────────────

create table private.api_keys (
  id uuid not null default gen_random_uuid(),
  space_id uuid not null,
  user_id uuid not null,
  name text not null,
  hash text not null,
  prefix text not null default 'sumdoor_pat_',
  hint text not null,
  scopes text[] not null,
  disabled_tools text[] not null default '{}',
  last_used_at timestamptz,
  expires_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  constraint api_keys_pkey primary key (id),
  constraint api_keys_hash_key unique (hash),
  constraint api_keys_space_id_fkey foreign key (space_id) references public.spaces (id) on delete cascade,
  constraint api_keys_user_id_fkey foreign key (user_id) references public.users (id) on delete cascade,
  constraint api_keys_name_check check (name <> ''),
  constraint api_keys_hash_check check (hash <> ''),
  constraint api_keys_prefix_check check (prefix <> ''),
  constraint api_keys_hint_check check (hint <> '')
);

create index api_keys_space_id_idx on private.api_keys (space_id);
create index api_keys_user_id_idx on private.api_keys (user_id);

comment on table private.api_keys is
  'API keys (sumdoor_pat_…) a User mints for agents and the CLI; only a hash of each key is stored, and a request carries the key''s scopes (ADR 0011 D4). Written by privilegedProcedure (B05). retention: {"rules":[{"keep":"P90D","from":"revoked_at","where":{"revoked_at":"not_null"},"action":"delete"},{"keep":"P90D","from":"expires_at","where":{"revoked_at":"null","expires_at":"not_null"},"action":"delete"},{"keep":"space_life","where":{"revoked_at":"null","expires_at":"null"},"action":"delete"}],"export":false}';
comment on column private.api_keys.id is
  'the key''s id, used by the doors that list and revoke keys';
comment on column private.api_keys.space_id is
  'the Space the key acts in; the key is deleted with the Space';
comment on column private.api_keys.user_id is
  'the User the key acts as: the claims statement carries this id, so a key never sees more than its owner (ADR 0009 D1)';
comment on column private.api_keys.name is
  'the label the User gave the key, shown in the list of keys';
comment on column private.api_keys.hash is
  'a one-way hash of the whole key, looked up on every request; the key itself is shown once and never stored';
comment on column private.api_keys.prefix is
  'the key''s visible type prefix, sumdoor_pat_, by which a bearer token reaches the API-key resolver (ADR 0011 D4)';
comment on column private.api_keys.hint is
  'the last characters of the key, shown so the User can tell keys apart';
comment on column private.api_keys.scopes is
  'the scopes the key holds; tools/list and every door check them (ADR 0011 D4)';
comment on column private.api_keys.disabled_tools is
  'MCP tools the User switched off for this key; never registered for it (ADR 0011 D4, D5)';
comment on column private.api_keys.last_used_at is
  'when the key last authenticated a request, shown beside it so an unused key can be revoked';
comment on column private.api_keys.expires_at is
  'when the key stops working; null for a key without expiry; the 90-day retention runs from it when the key was never revoked';
comment on column private.api_keys.revoked_at is
  'when the User revoked the key; it stops working at once, and the 90-day retention runs from it (DZ-81)';
comment on column private.api_keys.created_at is
  'when the key was minted';

alter table private.api_keys enable row level security;
alter table private.api_keys force row level security;

create policy api_keys_require_aal2 on private.api_keys
  as restrictive for all to authenticated
  using (private.is_aal2())
  with check (private.is_aal2());

-- Grants. Of the runtime roles only sumdoor_service holds anything: privilegedProcedure mints and
-- revokes keys, and the principal resolver reads them and stamps last_used_at; anon, authenticated,
-- sumdoor_api and sumdoor_jobs hold nothing. Default privileges already give sumdoor_service this DML; the
-- block states it, here and on every table below.
revoke all on table private.api_keys from public, anon, authenticated, sumdoor_jobs;
grant select, insert, update, delete on table private.api_keys to sumdoor_service;

-- ── private.oauth_clients ──────────────────────────────────────────────────────────────────────────

create table private.oauth_clients (
  id uuid not null default gen_random_uuid(),
  client_id text not null,
  client_secret_hash text,
  name text not null,
  redirect_uris text[] not null,
  scopes text[] not null,
  registration_kind text not null,
  client_metadata_url text,
  created_at timestamptz not null default now(),
  constraint oauth_clients_pkey primary key (id),
  constraint oauth_clients_client_id_key unique (client_id),
  constraint oauth_clients_client_id_check check (client_id <> ''),
  constraint oauth_clients_name_check check (name <> ''),
  constraint oauth_clients_redirect_uris_check check (cardinality(redirect_uris) > 0),
  constraint oauth_clients_registration_kind_check check (registration_kind in ('dcr', 'cimd', 'static')),
  constraint oauth_clients_client_metadata_url_check check (
    client_metadata_url is null or registration_kind = 'cimd'
  )
);

comment on table private.oauth_clients is
  'OAuth 2.1 clients that may ask a User for consent, registered by DCR, by a client ID metadata document (CIMD, B33) or statically (ADR 0011 D3); global. retention: {"rules":[{"keep":"global","action":"delete"}],"export":false}';
comment on column private.oauth_clients.id is
  'the client row id';
comment on column private.oauth_clients.client_id is
  'the public client identifier the client sends in every OAuth request; codes and tokens reference it';
comment on column private.oauth_clients.client_secret_hash is
  'a one-way hash of a confidential client''s secret; null for a public client, which proves itself with PKCE alone';
comment on column private.oauth_clients.name is
  'the client name shown on the consent page';
comment on column private.oauth_clients.redirect_uris is
  'the redirect URIs the client registered; an authorisation request to any other URI is refused (ADR 0011 D3)';
comment on column private.oauth_clients.scopes is
  'the scopes the client may request; consent grants no more';
comment on column private.oauth_clients.registration_kind is
  'how the client was registered: dcr, cimd or static (ADR 0011 D3)';
comment on column private.oauth_clients.client_metadata_url is
  'the client ID metadata document of a cimd client, fetched to refresh its redirect URIs (B33); null for every other client';
comment on column private.oauth_clients.created_at is
  'when the client was registered';

alter table private.oauth_clients enable row level security;
alter table private.oauth_clients force row level security;

create policy oauth_clients_require_aal2 on private.oauth_clients
  as restrictive for all to authenticated
  using (private.is_aal2())
  with check (private.is_aal2());

revoke all on table private.oauth_clients from public, anon, authenticated, sumdoor_jobs;
grant select, insert, update, delete on table private.oauth_clients to sumdoor_service;

-- ── private.oauth_codes ────────────────────────────────────────────────────────────────────────────

create table private.oauth_codes (
  code_hash text not null,
  client_id text not null,
  user_id uuid not null,
  space_id uuid not null,
  scopes text[] not null,
  code_challenge text not null,
  code_challenge_method text not null,
  redirect_uri text not null,
  resource text,
  expires_at timestamptz not null,
  used_at timestamptz,
  constraint oauth_codes_pkey primary key (code_hash),
  constraint oauth_codes_client_id_fkey foreign key (client_id) references private.oauth_clients (client_id) on delete cascade,
  constraint oauth_codes_user_id_fkey foreign key (user_id) references public.users (id) on delete cascade,
  constraint oauth_codes_space_id_fkey foreign key (space_id) references public.spaces (id) on delete cascade,
  constraint oauth_codes_code_hash_check check (code_hash <> ''),
  constraint oauth_codes_code_challenge_check check (code_challenge <> ''),
  constraint oauth_codes_code_challenge_method_check check (code_challenge_method = 'S256')
);

create index oauth_codes_client_id_idx on private.oauth_codes (client_id);
create index oauth_codes_user_id_idx on private.oauth_codes (user_id);
create index oauth_codes_space_id_idx on private.oauth_codes (space_id);

comment on table private.oauth_codes is
  'Single-use OAuth authorisation codes between consent and the token exchange; only a hash of each code is stored (ADR 0011 D3). retention: {"rules":[{"keep":"P1D","from":"expires_at","action":"delete"}],"export":false}';
comment on column private.oauth_codes.code_hash is
  'a one-way hash of the authorisation code; the code itself goes once to the client''s redirect URI';
comment on column private.oauth_codes.client_id is
  'the client the code was issued to; only that client may exchange it';
comment on column private.oauth_codes.user_id is
  'the User who consented';
comment on column private.oauth_codes.space_id is
  'the Space the consent covers; the code is deleted with the Space';
comment on column private.oauth_codes.scopes is
  'the scopes the User consented to';
comment on column private.oauth_codes.code_challenge is
  'the PKCE challenge the token exchange must answer';
comment on column private.oauth_codes.code_challenge_method is
  'the PKCE method: S256 only (ADR 0011 D3)';
comment on column private.oauth_codes.redirect_uri is
  'the redirect URI of the authorisation request, which the token exchange must repeat';
comment on column private.oauth_codes.resource is
  'the RFC 8707 resource the client asked for, carried to the token as its audience; null when the client sent none (ADR 0011 D3)';
comment on column private.oauth_codes.expires_at is
  'when the code stops being exchangeable; the 1-day retention runs from it';
comment on column private.oauth_codes.used_at is
  'when the code was exchanged; a second exchange is refused';

alter table private.oauth_codes enable row level security;
alter table private.oauth_codes force row level security;

create policy oauth_codes_require_aal2 on private.oauth_codes
  as restrictive for all to authenticated
  using (private.is_aal2())
  with check (private.is_aal2());

revoke all on table private.oauth_codes from public, anon, authenticated, sumdoor_jobs;
grant select, insert, update, delete on table private.oauth_codes to sumdoor_service;

-- ── private.oauth_tokens ───────────────────────────────────────────────────────────────────────────

create table private.oauth_tokens (
  token_hash text not null,
  refresh_token_hash text not null,
  client_id text not null,
  user_id uuid not null,
  space_id uuid not null,
  scopes text[] not null,
  resource text,
  expires_at timestamptz not null,
  refresh_expires_at timestamptz not null,
  revoked_at timestamptz,
  last_used_at timestamptz,
  constraint oauth_tokens_pkey primary key (token_hash),
  constraint oauth_tokens_refresh_token_hash_key unique (refresh_token_hash),
  constraint oauth_tokens_client_id_fkey foreign key (client_id) references private.oauth_clients (client_id) on delete cascade,
  constraint oauth_tokens_user_id_fkey foreign key (user_id) references public.users (id) on delete cascade,
  constraint oauth_tokens_space_id_fkey foreign key (space_id) references public.spaces (id) on delete cascade,
  constraint oauth_tokens_token_hash_check check (token_hash <> ''),
  constraint oauth_tokens_refresh_token_hash_check check (refresh_token_hash <> '')
);

create index oauth_tokens_client_id_idx on private.oauth_tokens (client_id);
create index oauth_tokens_user_id_idx on private.oauth_tokens (user_id);
create index oauth_tokens_space_id_idx on private.oauth_tokens (space_id);

comment on table private.oauth_tokens is
  'OAuth access and refresh tokens (sumdoor_at_…) issued to a client for a User''s Space; only hashes are stored, and reusing a rotated refresh token revokes the grant (ADR 0011 D3). retention: {"rules":[{"keep":"P30D","from":"revoked_at","where":{"revoked_at":"not_null"},"action":"delete"},{"keep":"P30D","from":"refresh_expires_at","where":{"revoked_at":"null"},"action":"delete"}],"export":false}';
comment on column private.oauth_tokens.token_hash is
  'a one-way hash of the access token, looked up on every request';
comment on column private.oauth_tokens.refresh_token_hash is
  'a one-way hash of the refresh token that renews this grant; rotated on every use';
comment on column private.oauth_tokens.client_id is
  'the client the tokens were issued to';
comment on column private.oauth_tokens.user_id is
  'the User the tokens act as: the claims statement carries this id (ADR 0009 D1)';
comment on column private.oauth_tokens.space_id is
  'the Space the tokens act in; they are deleted with the Space';
comment on column private.oauth_tokens.scopes is
  'the scopes the User consented to; tools/list and every door check them';
comment on column private.oauth_tokens.resource is
  'the audience the tokens were issued for (RFC 8707), present from B02 so B33 can refuse a token whose resource is not the API''s without a migration (ADR 0011 D3)';
comment on column private.oauth_tokens.expires_at is
  'when the access token stops working';
comment on column private.oauth_tokens.refresh_expires_at is
  'when the refresh token stops working; the 30-day retention runs from it while the grant is not revoked';
comment on column private.oauth_tokens.revoked_at is
  'when the grant was revoked, by the User or by refresh-token reuse; the 30-day retention runs from it';
comment on column private.oauth_tokens.last_used_at is
  'when the access token last authenticated a request, shown in the list of connected clients';

alter table private.oauth_tokens enable row level security;
alter table private.oauth_tokens force row level security;

create policy oauth_tokens_require_aal2 on private.oauth_tokens
  as restrictive for all to authenticated
  using (private.is_aal2())
  with check (private.is_aal2());

revoke all on table private.oauth_tokens from public, anon, authenticated, sumdoor_jobs;
grant select, insert, update, delete on table private.oauth_tokens to sumdoor_service;

-- ── private.provider_credentials ───────────────────────────────────────────────────────────────────

-- The foreign key from connection_id to connections, on delete cascade, lands with `connections`
-- (B13); until then nothing writes a row.
create table private.provider_credentials (
  connection_id uuid not null,
  provider text not null,
  access_token_enc bytea not null,
  refresh_token_enc bytea,
  key_version integer not null,
  rotated_at timestamptz not null default now(),
  constraint provider_credentials_pkey primary key (connection_id),
  constraint provider_credentials_provider_check check (provider in ('saltedge', 'plaid')),
  constraint provider_credentials_key_version_check check (key_version > 0)
);

comment on table private.provider_credentials is
  'A Connection''s Provider tokens under AES-256-GCM with SUMDOOR_ENCRYPTION_KEY: a fresh 12-byte IV per value and AAD bound to the primary key, the column and key_version (ADR 0022 D9); decrypted only in the Fly API behind internalProcedure, never on Trigger (ADR 0009 D3). retention: {"rules":[{"keep":"space_life","action":"delete"}],"export":false}';
comment on column private.provider_credentials.connection_id is
  'the Connection the tokens belong to (foreign key from B13); part of each value''s AAD';
comment on column private.provider_credentials.provider is
  'the Provider that issued the tokens, saltedge or plaid; manual and csv Connections hold none';
comment on column private.provider_credentials.access_token_enc is
  'the encrypted access token or connection secret the Provider issued, as IV, ciphertext and tag';
comment on column private.provider_credentials.refresh_token_enc is
  'the encrypted refresh token, when the Provider issues one; null otherwise';
comment on column private.provider_credentials.key_version is
  'the version of SUMDOOR_ENCRYPTION_KEY that encrypted the values; part of the AAD, so the yearly rotation finds the rows to re-encrypt';
comment on column private.provider_credentials.rotated_at is
  'when the values were last written or re-encrypted';

alter table private.provider_credentials enable row level security;
alter table private.provider_credentials force row level security;

create policy provider_credentials_require_aal2 on private.provider_credentials
  as restrictive for all to authenticated
  using (private.is_aal2())
  with check (private.is_aal2());

revoke all on table private.provider_credentials from public, anon, authenticated, sumdoor_jobs;
grant select, insert, update, delete on table private.provider_credentials to sumdoor_service;

-- ── private.saltedge_customers ─────────────────────────────────────────────────────────────────────

-- Nothing about the person but the Salt Edge customer id and the moment the EULA was accepted
-- (DZ-68, ADR 0009 D5). The row is written only once the EULA is accepted (B16), so
-- eula_accepted_at is never null; B31 calls Salt Edge's DELETE /customers before the row goes.
create table private.saltedge_customers (
  space_id uuid not null,
  customer_id text not null,
  eula_accepted_at timestamptz not null,
  created_at timestamptz not null default now(),
  constraint saltedge_customers_pkey primary key (space_id),
  constraint saltedge_customers_customer_id_key unique (customer_id),
  constraint saltedge_customers_space_id_fkey foreign key (space_id) references public.spaces (id) on delete cascade,
  constraint saltedge_customers_customer_id_check check (customer_id <> '')
);

comment on table private.saltedge_customers is
  'The Salt Edge Partner customer of a Space and when its User accepted the Salt Edge EULA, and nothing else about the person (ADR 0009 D5, DZ-68); written by privilegedProcedure at the EULA step (B16). retention: {"rules":[{"keep":"space_life","action":"delete"}],"export":true}';
comment on column private.saltedge_customers.space_id is
  'the Space the customer belongs to: one customer per Space, deleted with it';
comment on column private.saltedge_customers.customer_id is
  'the customer id Salt Edge returned from POST /customers, sent on every Salt Edge connect and on DELETE /customers at erasure';
comment on column private.saltedge_customers.eula_accepted_at is
  'when the User accepted the Salt Edge EULA on the first Salt Edge connect; Salt Edge requires it';
comment on column private.saltedge_customers.created_at is
  'when the customer was created at Salt Edge';

alter table private.saltedge_customers enable row level security;
alter table private.saltedge_customers force row level security;

create policy saltedge_customers_require_aal2 on private.saltedge_customers
  as restrictive for all to authenticated
  using (private.is_aal2())
  with check (private.is_aal2());

revoke all on table private.saltedge_customers from public, anon, authenticated, sumdoor_jobs;
grant select, insert, update, delete on table private.saltedge_customers to sumdoor_service;

-- ── private.space_has_active_client(space) ─────────────────────────────────────────────────────────

-- The onboarding `ai_client` step is done once the Space has an agent client (DZ-77): an API key
-- that is neither revoked nor expired, or an OAuth grant that is not revoked and can still be used or
-- renewed — an access token is short-lived and the client renews it while its refresh token lasts
-- (B05 sets both lifetimes).
-- False unless the caller owns the Space, so it answers nothing about another User's Space. SECURITY
-- DEFINER, because authenticated holds no grant on the tables it reads.
create function private.space_has_active_client(space uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.owns_space(space_has_active_client.space)
    and (
      exists (
        select 1 from private.api_keys k
        where k.space_id = space_has_active_client.space
          and k.revoked_at is null
          and (k.expires_at is null or k.expires_at > now())
      )
      or exists (
        select 1 from private.oauth_tokens t
        where t.space_id = space_has_active_client.space
          and t.revoked_at is null
          and greatest(t.expires_at, t.refresh_expires_at) > now()
      )
    )
$$;

comment on function private.space_has_active_client(uuid) is
  'Whether the caller''s own Space has an active agent client: an unrevoked, unexpired API key or OAuth grant; false for another User''s Space (DZ-77).';

revoke all on function private.space_has_active_client(uuid) from public;
grant execute on function private.space_has_active_client(uuid) to authenticated;
