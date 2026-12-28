-- stack lane: b
-- Context: Ledger · Block: B11/S3 · Band: 18–19 · Hand-written from schemas/19_import_started_at.sql

alter table public.import_batches add column started_at timestamptz;
comment on column public.import_batches.started_at is
  'when the job first took the batch, so a read can recognise a running import that outlived its task';
