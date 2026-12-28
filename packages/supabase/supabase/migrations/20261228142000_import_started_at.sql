-- stack lane: b
-- Context: Ledger · Block: B11/S3 · Band: 18–19 · Hand-written from schemas/19_import_started_at.sql

alter table public.import_batches add column started_at timestamptz;
comment on column public.import_batches.started_at is
  'when the job first took the batch, so a read can recognise a running import that outlived its task';

revoke insert, update on table public.import_batches from authenticated;
grant insert (
  id, space_id, account_id, source, file_path, file_sha256, mapping, signage,
  row_count, invalid_rows, status, undone_at, superseded_from_date, created_at
), update (
  id, space_id, account_id, source, file_path, file_sha256, mapping, signage,
  row_count, invalid_rows, status, undone_at, superseded_from_date, created_at
) on table public.import_batches to authenticated;
