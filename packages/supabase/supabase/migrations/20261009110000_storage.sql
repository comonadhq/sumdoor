-- stack lane: ops
-- Context: Inbox & Documents (vault) · Platform (media, pr-screenshots) · Block: B02/S3 · Band: 00–09
-- The three Storage buckets and their storage.objects policies. Hand-written and migration-only:
-- schemas/ holds no storage DDL, and a bucket is a row, not DDL.
-- Measured on CLI 2.117.0 (pg-delta) with this file out of the migrations: `db diff` emitted the two
-- policies and the trigger below and not the bucket rows, so its output is never pasted for this
-- file.
--   vault           private: receipts, statements, exports and a Space's own uploads. Every path
--                   starts `{space_id}/`; an authenticated User reads and creates objects only under
--                   a Space they own — what supabase-js's signed download and upload URLs need —
--                   while overwrite and delete go through a door that calls the Storage API with
--                   the secret key (AGENTS.md §6: a Vault object is never deleted by SQL).
--   media           public: approved Merchant and Institution logos, never an avatar (DZ-81). Read
--                   through the public URL; written by the API through the Storage API with the
--                   secret key (docs/DEPLOYMENT.md §5.1, SUPABASE_SECRET_KEY), which the database
--                   sees as service_role — no policy admits a role that honours RLS. PNG, JPEG or
--                   WebP up to 1 MB, never SVG (ADR 0018 D3), so the public origin serves no script.
--   pr-screenshots  public: CI's PR screenshots of synthetic data only (D64), written through
--                   Storage's S3 keys, which act as service_role; no policy admits a writer.
--                   PNG only, up to 300 KiB (D64); its lifecycle lands in B04/S6.
-- A public bucket's objects are served by URL without these policies; no SELECT policy lists them.
-- service_role bypasses RLS and holds Supabase's own grant on storage.objects, so the secret key
-- and the S3 keys reach every bucket, `vault` included. The three roles Nech creates — nech_api,
-- nech_service and nech_jobs — hold no USAGE on schema `storage` and no grant on any of its
-- tables, so a service rung (nech_service) or a job (nech_jobs) that names an object row in SQL is
-- refused with 42501 (DS-109; storage.test.sql reads the grants from the catalog). A User's door
-- is not held that way: it runs as authenticated, which keeps Supabase's own grants on
-- storage.objects, and the two vault policies below admit its SELECT and its INSERT under the
-- User's own Space. The database therefore does not stop a User's door from inserting a vault row
-- that has no object behind it (measured on a nech_api connection after SET LOCAL ROLE
-- authenticated); that the API writes Storage through the Storage API is DS-109's rule, which no
-- grant enforces for such a door.
-- Supabase's own grants on storage.* stay as they are: on the local stack anon and authenticated
-- hold every table privilege on storage.objects and storage.buckets, TRUNCATE, TRIGGER and
-- REFERENCES among them, granted by supabase_storage_admin, the tables' owner, so a revoke by
-- postgres changes nothing. TRUNCATE ignores RLS, so the objects_no_truncate trigger below refuses
-- it on storage.objects whichever role runs it (storage.test.sql: anon, authenticated, service_role
-- and postgres). A TRUNCATE of storage.buckets is refused for each of those four by the foreign
-- keys onto it (0A000). With CASCADE, anon and authenticated are refused by the missing privilege
-- on storage.s3_multipart_uploads; service_role and postgres hold TRUNCATE on every table that
-- cascade reaches, and theirs is refused only because it reaches storage.objects, where the same
-- trigger fires (each measured on the local stack).

-- A plain insert, with no `on conflict`: a bucket of one of these ids that is there before this
-- migration fails it with 23505, naming the row, where `do nothing` kept whatever that row held and
-- reported success — a `vault` left public is served by URL past the policies below. The insert
-- never meets its own rows: `db reset` rebuilds the database, and `db push` skips an applied
-- version.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('vault', 'vault', false, null, null),
  ('media', 'media', true, 1048576, array['image/png', 'image/jpeg', 'image/webp']),
  ('pr-screenshots', 'pr-screenshots', true, 307200, array['image/png']);

-- vault: the first path segment is the Space id, compared as text with the caller's own Spaces, so
-- a path whose first segment is not a uuid is refused rather than raising 22P02 for every listing
-- that meets it (the same answer private.owns_space() gives, without its uuid argument).
create policy vault_select_own_space on storage.objects
  for select to authenticated
  using (
    bucket_id = 'vault'
    and (storage.foldername(name))[1] in (select s.id::text from private.space_ids_for_user() s (id))
  );

create policy vault_insert_own_space on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'vault'
    and (storage.foldername(name))[1] in (select s.id::text from private.space_ids_for_user() s (id))
  );

-- TRUNCATE: refused on storage.objects, whichever role runs it. private.storage_no_truncate() is
-- declared in schemas/06_private_platform.sql and created by 20261009100700 (a `private` function);
-- the trigger is here, beside the buckets, because schemas/ holds no storage DDL.
create trigger objects_no_truncate
  before truncate on storage.objects
  for each statement execute function private.storage_no_truncate();
