-- Context: Access · Platform · Block: B02 · Band: 00–09 (spine)
-- The two non-public schemas. Roles are cluster objects; schema grants and default privileges are
-- per-database. The declarative diff emits none of the three (grants: AGENTS.md §9), so they live in
-- the hand-written `<ts>_roles_grants.sql` migration (ADR 0009 D3–D4), never here, and no password
-- appears in either.

create schema if not exists private;
comment on schema private is
  'Credentials, platform administration and other secrets. No table grant to anon or authenticated; reached only through the service rungs and SECURITY DEFINER helpers (ADR 0009 D3).';

create schema if not exists util;
comment on schema util is
  'Pure helper functions with no table access, executable by authenticated, nech_service and nech_jobs, never anon (ADR 0009 D4; DS-72, DS-73).';
