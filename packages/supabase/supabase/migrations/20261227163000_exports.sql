-- stack lane: c
-- Context: Ledger · Block: B09/S7 · Band: 10–17 · Hand-written from schemas/14_exports.sql

create table public.exports (
  id uuid primary key default gen_random_uuid(),
  space_id uuid not null references public.spaces (id) on delete cascade,
  kind text not null check (kind in ('transactions', 'space')),
  status text not null default 'pending' check (status in ('pending', 'running', 'completed', 'failed')),
  path text generated always as (space_id::text || '/exports/' || id::text || '.zip') stored,
  row_count integer check (row_count >= 0),
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  delimiter text not null check (delimiter in ('comma', 'semicolon', 'tab')),
  transaction_ids uuid[],
  constraint exports_completed_at_check check ((status = 'completed') = (completed_at is not null)),
  constraint exports_row_count_when_completed_check check ((status = 'completed') = (row_count is not null)),
  constraint exports_selection_check check ((kind = 'space') = (transaction_ids is null)),
  constraint exports_transaction_ids_check check (
    case when transaction_ids is null then true
         when cardinality(transaction_ids) = 0 or array_ndims(transaction_ids) <> 1 then false
         else array_position(transaction_ids, null) is null end
  )
);

create index exports_space_created_at_idx on public.exports (space_id, created_at);

comment on table public.exports is
  'the export jobs of a Space: what each export holds, where it stands and where its zip lies in the Vault retention: {"rules":[{"keep":"P7D","from":"created_at","action":"delete","objects":"path"}],"export":false}';
comment on column public.exports.id is
  'the id of the export; job_status and the export events name the export by it, and the zip''s path is made from it';
comment on column public.exports.space_id is
  'the Space that owns the row; the RLS key';
comment on column public.exports.kind is
  'what the export holds: transactions, the Transactions the User chose, or space, the whole Space';
comment on column public.exports.status is
  'where the export stands: pending until its run starts, running, then completed or failed; the run writes it and job_status reports it';
comment on column public.exports.path is
  'the Vault path of the zip, made from the Space and the export id; job_status signs it once the export has completed, and the retention sweep deletes the object with the row';
comment on column public.exports.row_count is
  'how many rows the zip holds, Transactions for an export of kind transactions; null until the export has completed; job_status reports it';
comment on column public.exports.created_at is
  'when the export was asked for; the 7 days the row and its zip are kept run from it';
comment on column public.exports.completed_at is
  'when the zip was in the Vault and the export completed; null until then';
comment on column public.exports.delimiter is
  'the delimiter the User chose for the CSV files of the zip; the export writes them with it';
comment on column public.exports.transaction_ids is
  'the Transactions the User chose for an export of kind transactions; the export reads them; null for an export of the whole Space';

alter table public.exports enable row level security;
alter table public.exports force row level security;

create policy exports_select_own on public.exports
  for select to authenticated
  using (space_id in (select private.space_ids_for_user()));
create policy exports_insert_own on public.exports
  for insert to authenticated
  with check (space_id in (select private.space_ids_for_user())
    and status = 'pending' and completed_at is null and row_count is null);

revoke all on table public.exports from public, anon;
grant select, insert on table public.exports to authenticated;
grant select, update (status, row_count, completed_at) on table public.exports to sumdoor_service, sumdoor_jobs;

create trigger exports_broadcast
  after insert or update or delete on public.exports
  for each row execute function private.broadcast_space_change();
