-- stack lane: ops
-- Context: Access · Platform · Block: B02/S1 · Band: 00–09
-- Runtime roles, schema grants and default privileges (ADR 0009 D3–D4). Hand-written: the
-- declarative diff emits none of these (AGENTS.md §9). No credential here — local ones come from
-- seed.sql, hosted ones from the `migrate` job's ALTER ROLE (B04/S4).

-- Runtime roles. Idempotent because roles are cluster objects that survive `supabase db reset`.
do $$
begin
  if not exists (select from pg_roles where rolname = 'nech_api') then
    create role nech_api login nobypassrls;
  end if;
  if not exists (select from pg_roles where rolname = 'nech_jobs') then
    create role nech_jobs login bypassrls;
  end if;
end
$$;

comment on role nech_api is
  'The Fly API. Acts for a User only after SET LOCAL ROLE authenticated; DML on private.* for the service rungs (ADR 0009 D4).';
comment on role nech_jobs is
  'Trigger.dev tasks. RLS bypass on public Space tables; private.* only through named SECURITY DEFINER functions (ADR 0009 D4).';

-- nech_api may SET ROLE authenticated but does not inherit its privileges, so a door that forgets
-- SET LOCAL ROLE runs with nech_api's own grants, never silently as a User.
grant authenticated to nech_api with inherit false, set true;
alter role nech_api set statement_timeout = '25s';

-- public: the runtime roles may see the schema; every table states its own grants. extensions: the
-- trigram operators and pgcrypto functions the service rungs and the dedup jobs call.
grant usage on schema public to nech_api, nech_jobs;
grant usage on schema extensions to nech_api, nech_jobs;

-- Supabase's defaults grant every new public table, sequence and function to anon and authenticated.
-- Revoked, so a table without an explicit grants block answers 42501 instead of leaking (the missing
-- grant is the control, ADR 0009 D3).
alter default privileges for role postgres in schema public revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on sequences from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on functions from anon, authenticated;
alter default privileges for role postgres in schema public revoke execute on functions from public;

-- private: USAGE so policies and SECURITY DEFINER helpers resolve; no table grant to anon,
-- authenticated or nech_jobs; nech_api gets DML on every private table it will ever hold.
revoke all on schema private from public, anon;
grant usage on schema private to authenticated, nech_api, nech_jobs;
alter default privileges for role postgres in schema private
  grant select, insert, update, delete on tables to nech_api;
alter default privileges for role postgres in schema private grant usage, select on sequences to nech_api;
alter default privileges for role postgres in schema private revoke execute on functions from public;

-- util: pure helpers for every authenticated caller and both runtime roles; never anon.
revoke all on schema util from public, anon;
grant usage on schema util to authenticated, nech_api, nech_jobs;
alter default privileges for role postgres in schema util revoke execute on functions from public;
alter default privileges for role postgres in schema util
  grant execute on functions to authenticated, nech_api, nech_jobs;
