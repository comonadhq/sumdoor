-- stack lane: ops
-- Context: Inbox & Documents (vault) · Platform (media, pr-screenshots) · Block: B02/S3 · Band: 00–09
-- The three Storage buckets and their storage.objects policies. Hand-written and migration-only:
-- schemas/ holds the DDL of Nech's own schemas only, and a bucket is a row, which a diff never emits.
-- Measured on CLI 2.117.0 (pg-delta) with this file out of the migrations: `db diff` emitted the two
-- policies and the trigger below, and neither the bucket rows nor the three grants to nech_service,
-- so its output is never pasted for this file.
--   vault           private: receipts, statements, exports and a Space's own uploads. Every path
--                   starts `{space_id}/`; an authenticated User reads and creates objects only under
--                   a Space they own — what supabase-js's signed download and upload URLs need —
--                   while overwrite and delete go through a door on a service transaction.
--   media           public: approved Merchant and Institution logos, never an avatar (DZ-81). Read
--                   through the public URL; written only as nech_service on a service transaction
--                   (DS-72) — no policy admits any role that honours RLS. PNG, JPEG or WebP up to
--                   1 MB, never SVG (ADR 0018 D3), so the public origin serves no script.
--   pr-screenshots  public: CI's PR screenshots of synthetic data only (D64), written through
--                   Storage's S3 keys, which act as service_role; no policy admits a runtime role.
--                   PNG only, up to 300 KiB (D64); its lifecycle lands in B04/S6.
-- A public bucket's objects are served by URL without these policies; no SELECT policy lists them.
-- Supabase's own grants on storage.* stay as they are: on the local stack anon and authenticated
-- hold every table privilege on storage.objects and storage.buckets, TRUNCATE, TRIGGER and
-- REFERENCES among them, granted by supabase_storage_admin, the tables' owner, so a revoke by
-- postgres changes nothing. TRUNCATE ignores RLS, so the objects_no_truncate trigger below refuses
-- it on storage.objects whichever role runs it (storage.test.sql: anon, authenticated, service_role
-- and postgres); a TRUNCATE of storage.buckets is already refused by the foreign keys onto it and,
-- with CASCADE, by the missing privilege on storage.s3_multipart_uploads.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('vault', 'vault', false, null, null),
  ('media', 'media', true, 1048576, array['image/png', 'image/jpeg', 'image/webp']),
  ('pr-screenshots', 'pr-screenshots', true, 307200, array['image/png'])
on conflict (id) do nothing;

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

-- nech_service: the service rungs write media and manage vault objects for a Space. It bypasses
-- RLS, so its reach on storage.objects is this grant, on every bucket — the same reach it has on
-- `public` and `private` (DS-72). nech_jobs and nech_api hold nothing here.
grant usage on schema storage to nech_service;
grant select on table storage.buckets to nech_service;
grant select, insert, update, delete on table storage.objects to nech_service;

-- TRUNCATE: refused on storage.objects, whichever role runs it. private.storage_no_truncate() is
-- declared in schemas/06_private_platform.sql and created by 20261009100700 (a `private` function);
-- the trigger is here, beside the buckets, because schemas/ holds no storage DDL.
create trigger objects_no_truncate
  before truncate on storage.objects
  for each statement execute function private.storage_no_truncate();
