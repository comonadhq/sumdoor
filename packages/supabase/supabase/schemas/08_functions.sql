-- Context: Platform (shared kernel) · Block: B02/S2 · Band: 00–09 (spine)
-- Pure helpers shared across contexts, in `util` (ADR 0003 D5): no table access, `set search_path = ''`
-- with every name qualified. `util`'s default privileges grant EXECUTE to authenticated, sumdoor_service
-- and sumdoor_jobs, never anon (DS-73); each function still states its grant. The `updated_at` triggers
-- of the tables declared before this file (users, spaces) are attached here, beside their function;
-- every later table attaches its own. `private.platform_settings` gets its own in 09_realtime.sql:
-- this file's migration (20261009100600) runs before the one that creates that table.

-- unaccent() is STABLE because its dictionary can be reloaded; this wrapper pins the dictionary by
-- name so slugs and search vectors may use it in generated columns and indexes.
create function util.immutable_unaccent(value text)
returns text
language sql
immutable
parallel safe
strict
set search_path = ''
as $$
  select extensions.unaccent('extensions.unaccent'::regdictionary, value)
$$;

comment on function util.immutable_unaccent(text) is
  'unaccent() with the extensions.unaccent dictionary pinned, IMMUTABLE so generated columns and indexes may call it.';

grant execute on function util.immutable_unaccent(text) to authenticated, sumdoor_service, sumdoor_jobs;

-- "Côte d'Or" → 'cote-d-or'. A value with no ASCII letter or digit left after unaccent gives null,
-- never '', so a not-null slug column refuses it instead of storing an empty key.
create function util.slugify(value text)
returns text
language sql
immutable
parallel safe
strict
set search_path = ''
as $$
  select nullif(
    trim(both '-' from regexp_replace(lower(util.immutable_unaccent(value)), '[^a-z0-9]+', '-', 'g')),
    ''
  )
$$;

comment on function util.slugify(text) is
  'URL slug: unaccent, lower case, every run of characters outside [a-z0-9] becomes one hyphen, hyphens trimmed; null when nothing is left.';

grant execute on function util.slugify(text) to authenticated, sumdoor_service, sumdoor_jobs;

-- Crockford base32 in lower case, without i, l, o and u: 32 symbols, so one random byte modulo 32 is
-- unbiased. The bytes come from pgcrypto's CSPRNG, because the slug is the address a Space's
-- documents are mailed to (D57).
create function util.generate_inbox(size integer default 10)
returns text
language plpgsql
volatile
set search_path = ''
as $$
declare
  alphabet constant text := '0123456789abcdefghjkmnpqrstvwxyz';
  bytes bytea;
  slug text := '';
begin
  if size is null or size < 1 or size > 64 then
    raise exception 'util.generate_inbox: size must be between 1 and 64, got %', coalesce(size::text, 'null')
      using errcode = '22023';
  end if;
  bytes := extensions.gen_random_bytes(size);
  for i in 0 .. size - 1 loop
    slug := slug || substr(alphabet, (get_byte(bytes, i) % 32) + 1, 1);
  end loop;
  return slug;
end;
$$;

comment on function util.generate_inbox(integer) is
  'A random Inbox slug of size characters (default 10) in lower-case Crockford base32 without i, l, o and u (D57).';

grant execute on function util.generate_inbox(integer) to authenticated, sumdoor_service, sumdoor_jobs;

-- The search vector B19's Inbox items store: the display name weighted A, product names weighted B,
-- unaccented, under the language-neutral `simple` configuration, because a document's language is
-- not known and no market is the default (ADR 0012 D1).
create function util.generate_inbox_fts(display_name text, product_names text)
returns tsvector
language sql
immutable
parallel safe
set search_path = ''
as $$
  select setweight(
           to_tsvector('pg_catalog.simple'::regconfig, util.immutable_unaccent(coalesce(display_name, ''))),
           'A'
         )
      || setweight(
           to_tsvector('pg_catalog.simple'::regconfig, util.immutable_unaccent(coalesce(product_names, ''))),
           'B'
         )
$$;

comment on function util.generate_inbox_fts(text, text) is
  'Search vector over an Inbox item''s display name (weight A) and product names (weight B), unaccented, simple configuration (B19).';

grant execute on function util.generate_inbox_fts(text, text) to authenticated, sumdoor_service, sumdoor_jobs;

-- A trigger function: it fires without EXECUTE, and no role has a reason to call it, so util's
-- default grant is taken back.
create function util.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

comment on function util.set_updated_at() is
  'BEFORE UPDATE trigger: stamps updated_at with the transaction time.';

revoke all on function util.set_updated_at() from public, authenticated, sumdoor_service, sumdoor_jobs;

create trigger users_set_updated_at
  before update on public.users
  for each row execute function util.set_updated_at();

create trigger spaces_set_updated_at
  before update on public.spaces
  for each row execute function util.set_updated_at();
