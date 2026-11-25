-- stack lane: ops
-- Context: Inbox & Documents (vault) · Block: B02/S3 · Band: 00–09
alter policy vault_insert_own_space on storage.objects
  with check (
    bucket_id = 'vault'
    and (storage.foldername(name))[1] in (select s.id::text from private.space_ids_for_user() s (id))
    and (storage.foldername(name))[2] = 'uploads'
    and not (string_to_array(name, '/') && array['', '.', '..'])
  );
