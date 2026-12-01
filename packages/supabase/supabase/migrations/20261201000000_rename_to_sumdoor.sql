-- stack lane: ops
-- Context: Access · Platform · Block: B02/S1 · Band: 00–09
-- Additive project rename from nech to sumdoor: renames the three runtime roles in place (preserving
-- their OIDs, memberships, statement_timeout, ACLs and default privileges), moves the API key prefix
-- default to sumdoor_pat_, and updates object comments to match schemas/.

do $$
begin
  if exists (select from pg_roles where rolname = 'nech_api')
     and not exists (select from pg_roles where rolname = 'sumdoor_api') then
    alter role nech_api rename to sumdoor_api;
  end if;
  if exists (select from pg_roles where rolname = 'nech_service')
     and not exists (select from pg_roles where rolname = 'sumdoor_service') then
    alter role nech_service rename to sumdoor_service;
  end if;
  if exists (select from pg_roles where rolname = 'nech_jobs')
     and not exists (select from pg_roles where rolname = 'sumdoor_jobs') then
    alter role nech_jobs rename to sumdoor_jobs;
  end if;
end
$$;

comment on role sumdoor_api is
  'The Fly API login. No privileges of its own: SET LOCAL ROLE authenticated for a User, sumdoor_service for a service rung (ADR 0009 D4; DS-69, DS-72).';
comment on role sumdoor_service is
  'The service rungs (privilegedProcedure, internalProcedure, superAdminProcedure): RLS off, DML on private.*; entered only from sumdoor_api by SET LOCAL ROLE (DS-72).';
comment on role sumdoor_jobs is
  'Trigger.dev tasks. RLS bypass on public Space tables; private.* only through named SECURITY DEFINER functions (ADR 0009 D4).';

alter table private.api_keys
  alter column prefix set default 'sumdoor_pat_';

comment on schema util is
  'Pure helper functions with no table access, executable by authenticated, sumdoor_service and sumdoor_jobs, never anon (ADR 0009 D4; DS-72, DS-73).';
comment on column public.countries.code is
  'the country codes Sumdoor accepts';
comment on column public.users.email is
  'the sign-in email Supabase Auth holds for the User, copied at sign-up and kept equal to it by private.sync_user_email(); where Sumdoor''s service emails go';
comment on column public.users.terms_version is
  'the version of Sumdoor''s Terms the User accepted, confirming they are 18 or over; onboarding asks again when the Terms change (DZ-77)';
comment on column public.spaces.inbox_slug is
  'the random local part of the Space''s Inbox address {slug}@inbox.sumdoor.com, from util.generate_inbox(); rotatable (D57)';
comment on function private.guard_platform_admin() is
  'BEFORE INSERT OR UPDATE on private.platform_admin: when the transaction names an acting User, refuses a self-grant and a grant by anyone but a governance Platform Admin, and stamps granted_by and granted_at with the acting admin; an INSERT or UPDATE that names no acting User passes as written only when the session''s role is the table''s owner or a member of it, the bootstrap of the first Platform Admin, and is refused for sumdoor_service; a DELETE is not guarded (ADR 0009 D6; DS-110).';
comment on table private.platform_settings is
  'Keyed, non-secret platform facts: the Salt Edge Test-clock dates, the written Test extension (DZ-82), the Test-access record <provider>.test_access (DZ-84) and the Test Connection counter (ADR 0008 D3). Written only through superAdminProcedure and the erasure saga''s system write; authenticated and sumdoor_jobs hold no grant and read it only through private.provider_access(provider) (B13/S2). retention: {"rules":[{"keep":"global","action":"delete"}],"export":false}';
comment on table private.api_keys is
  'API keys (sumdoor_pat_…) a User mints for agents and the CLI; only a hash of each key is stored, and a request carries the key''s scopes (ADR 0011 D4). Written by privilegedProcedure (B05). retention: {"rules":[{"keep":"P90D","from":"revoked_at","where":{"revoked_at":"not_null"},"action":"delete"},{"keep":"P90D","from":"expires_at","where":{"revoked_at":"null","expires_at":"not_null"},"action":"delete"},{"keep":"space_life","where":{"revoked_at":"null","expires_at":"null"},"action":"delete"}],"export":false}';
comment on column private.api_keys.prefix is
  'the key''s visible type prefix, sumdoor_pat_, by which a bearer token reaches the API-key resolver (ADR 0011 D4)';
comment on table private.oauth_tokens is
  'OAuth access and refresh tokens (sumdoor_at_…) issued to a client for a User''s Space; only hashes are stored, and reusing a rotated refresh token revokes the grant (ADR 0011 D3). retention: {"rules":[{"keep":"P30D","from":"revoked_at","where":{"revoked_at":"not_null"},"action":"delete"},{"keep":"P30D","from":"refresh_expires_at","where":{"revoked_at":"null"},"action":"delete"}],"export":false}';
comment on table private.provider_credentials is
  'A Connection''s Provider tokens under AES-256-GCM with SUMDOOR_ENCRYPTION_KEY: a fresh 12-byte IV per value and AAD bound to the primary key, the column and key_version (ADR 0022 D9); decrypted only in the Fly API behind internalProcedure, never on Trigger (ADR 0009 D3). retention: {"rules":[{"keep":"space_life","action":"delete"}],"export":false}';
comment on column private.provider_credentials.key_version is
  'the version of SUMDOOR_ENCRYPTION_KEY that encrypted the values; part of the AAD, so the yearly rotation finds the rows to re-encrypt';
comment on table private.account_identifiers is
  'Encrypted Account IBAN and sort code under AES-256-GCM with SUMDOOR_ENCRYPTION_KEY (ADR 0022 D9); decrypted only in the Fly API on a service rung. retention: {"rules":[{"keep":"space_life","action":"delete"}],"export":true}';
comment on column private.account_identifiers.key_version is
  'the version of SUMDOOR_ENCRYPTION_KEY that encrypted the values; part of the AAD, and how the yearly rotation finds the rows to re-encrypt';
comment on column public.transactions.provider_txn_id is
  'the Provider id of the Transaction; null on a row the User, an import or Sumdoor created';
comment on column public.transactions.status is
  'where the row is in its life: pending or posted as the Provider reports; left out of every report and Envelope by the User, who still sees the row in the list, or by Sumdoor when the window of a pending row closes with no successor, where removed_at takes the row out of the list as well; or held for review because its amount could not be reconciled to the Account currency';
comment on column public.transactions.synthetic is
  'true for a row Sumdoor created (a one-sided Transfer mirror, a loan interest accrual); it counts in reports and never in Provider reconciliation or dedup tiers 1 to 4';
comment on column public.categories.system is
  'true on the Categories that Sumdoor''s own rules name and seed: Cash, Uncategorised, Refund, Fees & interest, Transfer';
comment on column public.account_wrappers.allowance_group is
  'the allowance group the contributions to this wrapper count toward (gb.isa), as tax_rules.group names it; null where Sumdoor tracks no allowance for the wrapper';
comment on column public.activities.actor_kind is
  'who caused it: the User, an agent, a Platform Admin shown as Sumdoor, or the system';
