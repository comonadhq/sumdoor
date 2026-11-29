-- stack lane: ops
-- Context: Ledger · Block: B07/S3 · Band: 18–19 · Hand-written from schemas/18_import_batches.sql

create table public.import_batches (
  id uuid not null default gen_random_uuid(),
  space_id uuid not null,
  account_id uuid not null,
  source text not null,
  file_path text,
  file_sha256 text not null,
  mapping jsonb not null default '{}'::jsonb,
  signage text not null,
  row_count integer not null default 0,
  invalid_rows jsonb not null default '[]'::jsonb,
  status text not null,
  undone_at timestamptz,
  superseded_from_date date,
  created_at timestamptz not null default now(),
  constraint import_batches_pkey primary key (id),
  constraint import_batches_space_id_id_key unique (space_id, id),
  constraint import_batches_space_id_fkey foreign key (space_id) references public.spaces (id) on delete cascade,
  constraint import_batches_account_fkey foreign key (space_id, account_id) references public.accounts (space_id, id) on delete no action on update no action,
  constraint import_batches_source_check check (source in ('csv', 'ofx', 'qif', 'preset')),
  constraint import_batches_file_path_not_blank_check check (file_path is null or file_path ~ '\S'),
  constraint import_batches_file_sha256_check check (file_sha256 ~ '^[0-9a-f]{64}$'),
  constraint import_batches_signage_check check (signage in ('outflow_negative', 'outflow_positive')),
  constraint import_batches_row_count_check check (row_count >= 0),
  constraint import_batches_status_check check (status in ('pending', 'running', 'completed', 'failed'))
);

create index import_batches_space_account_idx on public.import_batches (space_id, account_id);
create index import_batches_space_file_sha256_idx on public.import_batches (space_id, file_sha256);

alter table public.transactions
  add constraint transactions_import_batch_fkey foreign key (space_id, import_batch_id) references public.import_batches (space_id, id) on delete no action on update no action;

create index transactions_space_import_batch_idx on public.transactions (space_id, import_batch_id);

comment on table public.import_batches is
  'Per-Account file import loads with SHA-256 deduplication, mapping, status, undo and cutover metadata (ADR 0014 D5, D6; ADR 0005 D1). retention: {"rules":[{"keep":"P90D","from":"created_at","action":{"null":["file_path"]},"objects":"file_path"},{"keep":"space_life","action":"delete"}],"export":true}';
comment on column public.import_batches.id is
  'the Import batch id that transactions.import_batch_id references';
comment on column public.import_batches.space_id is
  'the Space that owns the row; the RLS key';
comment on column public.import_batches.account_id is
  'the Account the load targets';
comment on column public.import_batches.source is
  'the kind of load: a CSV, OFX or QIF file, or a preset';
comment on column public.import_batches.file_path is
  'the Vault path of the uploaded file; nulled when the file is removed after 90 days';
comment on column public.import_batches.file_sha256 is
  'the hash of the uploaded file; it recognises the same file once the file itself is gone, so a second load of it is refused';
comment on column public.import_batches.mapping is
  'the column mapping the load used';
comment on column public.import_batches.signage is
  'how the file signs its amounts, so the load stores an outflow as negative';
comment on column public.import_batches.row_count is
  'the number of rows the load brought in; the import notice and the list of Import batches show it';
comment on column public.import_batches.invalid_rows is
  'the rows of the file that failed validation and were not inserted, each as its line number and a reason code; never the content of a row';
comment on column public.import_batches.status is
  'the state of the load, written by the job that runs it and shown while it runs';
comment on column public.import_batches.undone_at is
  'when the load was undone (I19)';
comment on column public.import_batches.superseded_from_date is
  'the cut from which the first sync of a Connection supersedes the rows of the load (I18)';
comment on column public.import_batches.created_at is
  'when the load was made; the 90 days before the file is removed run from it';

alter table public.import_batches enable row level security;
alter table public.import_batches force row level security;

create policy import_batches_select_own on public.import_batches
  for select to authenticated
  using (space_id in (select private.space_ids_for_user()));
create policy import_batches_insert_own on public.import_batches
  for insert to authenticated
  with check (space_id in (select private.space_ids_for_user()));
create policy import_batches_update_own on public.import_batches
  for update to authenticated
  using (space_id in (select private.space_ids_for_user()))
  with check (space_id in (select private.space_ids_for_user()));

revoke all on table public.import_batches from public, anon;
grant select, insert, update on table public.import_batches to authenticated, nech_service, nech_jobs;

create trigger import_batches_broadcast
  after insert or update or delete on public.import_batches
  for each row execute function private.broadcast_space_change();
