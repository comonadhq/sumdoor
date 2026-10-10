-- stack lane: ops
-- Context: Platform · Access · Block: B02/S1 · Band: 00–09
-- Hand-written from schemas/00_extensions.sql and schemas/01_schemas_roles.sql (the local `db diff`
-- never reads schemas/, AGENTS.md §9). tooling/supabase-layout.test.ts holds the two to the same
-- statements; B02/S4's schema:drift compares the two schemas and their comments as built, and does
-- not see an extension (DS-112).

create extension if not exists pg_trgm with schema extensions;
create extension if not exists unaccent with schema extensions;
create extension if not exists pgcrypto with schema extensions;

create schema if not exists private;
comment on schema private is
  'Credentials, platform administration and other secrets. No table grant to anon or authenticated; reached only through the service rungs and SECURITY DEFINER helpers (ADR 0009 D3).';

create schema if not exists util;
comment on schema util is
  'Pure helper functions with no table access, executable by authenticated, nech_service and nech_jobs, never anon (ADR 0009 D4; DS-72, DS-73).';
