-- stack lane: c
-- Context: Ledger · Block: B12/S3 · Band: 25–29 · Hand-written from schemas/28_base_currency_run_progress.sql

alter table public.base_currency_runs
  add column progressed_at timestamptz not null default now(),
  add constraint base_currency_runs_progressed_after_started_check check (progressed_at >= started_at);

comment on column public.base_currency_runs.progressed_at is
  'when the run last wrote progress; a running row whose progress is too old is read as failed, because a run that is cancelled, crashes or is stopped writes no end';
