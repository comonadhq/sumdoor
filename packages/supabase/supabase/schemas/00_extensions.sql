-- Context: Platform · Block: B02 · Band: 00–09 (spine)
-- Extensions every later band relies on. pgTAP is test-only: each test file creates it inside its
-- own transaction, so it never reaches a migration.

create extension if not exists pg_trgm with schema extensions;
create extension if not exists unaccent with schema extensions;
create extension if not exists pgcrypto with schema extensions;
