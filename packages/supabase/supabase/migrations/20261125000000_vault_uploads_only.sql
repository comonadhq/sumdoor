-- stack lane: ops
-- Context: Inbox & Documents (vault) · Block: B02/S3 · Band: 00–09
-- Narrows vault_insert_own_space from any path under {space_id}/ to {space_id}/uploads/… (T32, DS-173).
-- Hand-written and migration-only: schemas/ holds no storage DDL (20261009110000_storage.sql).
alter policy vault_insert_own_space on storage.objects
  with check (
    bucket_id = 'vault'
    and (storage.foldername(name))[1] in (select s.id::text from private.space_ids_for_user() s (id))
    and (storage.foldername(name))[2] = 'uploads'
    and not (string_to_array(name, '/') && array['', '.', '..'])
  );
