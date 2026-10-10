-- stack lane: ops
-- Context: Access · Platform · Block: B02/S1 · Band: 00–09
-- Runtime roles, schema grants and default privileges (ADR 0009 D3–D4). Hand-written, never pasted
-- from `db diff`: with this file out of the baseline the diff (CLI 2.117.0, pg-delta) does emit
-- roles, schema grants and default privileges, but it writes `grant nech_service to nech_api` without
-- `with inherit false, set true` and leaves out the grant of authenticated to nech_api and the USAGE
-- on extensions. No credential here — local ones come from seed.sql, hosted ones from the `migrate`
-- job's ALTER ROLE (B04/S4).

-- Roles are cluster-wide objects, so creation is guarded for a cluster that already holds one (which
-- keeps its attributes). A local `supabase db reset` recreates the cluster: locally they are always
-- created fresh.
--   nech_api      the Fly API's login. Holds nothing itself: it acts only after SET LOCAL ROLE.
--   nech_service  the service rungs (privileged, internal, superAdmin): RLS bypass and the service
--                 grants, never a login (DS-72).
--   nech_jobs     Trigger.dev tasks: RLS bypass on public Space tables, private.* only through
--                 named SECURITY DEFINER functions.
do $$
begin
  if not exists (select from pg_roles where rolname = 'nech_api') then
    create role nech_api login nobypassrls;
  end if;
  if not exists (select from pg_roles where rolname = 'nech_service') then
    create role nech_service nologin bypassrls;
  end if;
  if not exists (select from pg_roles where rolname = 'nech_jobs') then
    create role nech_jobs login bypassrls;
  end if;
end
$$;

comment on role nech_api is
  'The Fly API login. No privileges of its own: SET LOCAL ROLE authenticated for a User, nech_service for a service rung (ADR 0009 D4; DS-69, DS-72).';
comment on role nech_service is
  'The service rungs (privilegedProcedure, internalProcedure, superAdminProcedure): RLS off, DML on private.*; entered only from nech_api by SET LOCAL ROLE (DS-72).';
comment on role nech_jobs is
  'Trigger.dev tasks. RLS bypass on public Space tables; private.* only through named SECURITY DEFINER functions (ADR 0009 D4).';

-- nech_api may become either role but inherits neither, so a door that forgets SET LOCAL ROLE has no
-- privilege at all and fails with 42501 (DS-69, DS-72).
grant authenticated to nech_api with inherit false, set true;
grant nech_service to nech_api with inherit false, set true;
alter role nech_api set statement_timeout = '25s';

-- Functions: PostgreSQL grants EXECUTE on every new function to PUBLIC unless the owner's global
-- default says otherwise; a per-schema default cannot remove that grant. So every function the owner
-- creates starts callable by no runtime role (service_role keeps Supabase's default in public; util
-- grants its own below), and each states its own EXECUTE grant (DS-73).
alter default privileges for role postgres revoke execute on functions from public;

-- public: schema usage for the roles that act there; every table states its own grants. extensions:
-- the trigram operators and pgcrypto functions the service rungs and the dedup jobs call (DS-71).
grant usage on schema public to nech_service, nech_jobs;
grant usage on schema extensions to nech_service, nech_jobs;

-- Supabase's defaults grant every new public table, sequence and function to anon, authenticated and
-- service_role. The owner's are revoked here for anon and authenticated, so a table the owner creates
-- without an explicit grants block refuses them with 42501 instead of leaking (the missing grant is the
-- control, ADR 0009 D3; DS-70); service_role, owner-run tooling only, keeps them (ADR 0009 D4).
-- supabase_admin's defaults, which the owner cannot alter, still grant all three the tables, sequences
-- and functions it creates in public, such as those of an extension installed there.
alter default privileges for role postgres in schema public revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on sequences from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on functions from anon, authenticated;

-- private: USAGE so policies and SECURITY DEFINER helpers resolve; no table grant to anon,
-- authenticated or nech_jobs; nech_service gets DML on every private table it will ever hold.
revoke all on schema private from public, anon;
grant usage on schema private to authenticated, nech_service, nech_jobs;
alter default privileges for role postgres in schema private
  grant select, insert, update, delete on tables to nech_service;
alter default privileges for role postgres in schema private grant usage, select on sequences to nech_service;

-- util: pure helpers for every authenticated caller and the acting roles; never anon.
revoke all on schema util from public, anon;
grant usage on schema util to authenticated, nech_service, nech_jobs;
alter default privileges for role postgres in schema util
  grant execute on functions to authenticated, nech_service, nech_jobs;
