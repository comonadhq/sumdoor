-- stack lane: c
-- Context: Ledger · Block: B12/S3 · Band: 25–29 · Hand-written from schemas/27_base_currency_recompute.sql

create table public.base_currency_runs (
  id uuid not null default gen_random_uuid(),
  space_id uuid not null,
  from_currency char(3) not null,
  to_currency char(3) not null,
  status text not null default 'running',
  rows_total integer not null default 0,
  rows_recomputed integer not null default 0,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  constraint base_currency_runs_pkey primary key (id),
  constraint base_currency_runs_space_id_id_key unique (space_id, id),
  constraint base_currency_runs_space_id_fkey foreign key (space_id) references public.spaces (id) on delete cascade,
  constraint base_currency_runs_from_currency_fkey foreign key (from_currency) references public.currencies (code),
  constraint base_currency_runs_to_currency_fkey foreign key (to_currency) references public.currencies (code),
  constraint base_currency_runs_from_currency_known_check check (from_currency <> 'XXX'),
  constraint base_currency_runs_to_currency_known_check check (to_currency <> 'XXX'),
  constraint base_currency_runs_status_check check (status in ('running', 'completed', 'failed')),
  constraint base_currency_runs_finished_when_ended_check check ((status = 'running') = (finished_at is null)),
  constraint base_currency_runs_finished_after_started_check check (finished_at >= started_at),
  constraint base_currency_runs_rows_total_check check (rows_total >= 0),
  constraint base_currency_runs_rows_recomputed_check check (rows_recomputed >= 0)
);

create unique index base_currency_runs_one_running_per_space_key on public.base_currency_runs (space_id)
  where status = 'running';
create index base_currency_runs_space_started_at_idx on public.base_currency_runs (space_id, started_at);

comment on table public.base_currency_runs is
  'Base-currency recompute runs of a Space, one open run at a time, written only by ledger.recompute_base (ADR 0012 D2). retention: {"rules":[{"keep":"P90D","from":"finished_at","where":{"finished_at":"not_null"},"keep_latest_per":"space_id","action":"delete"}],"export":true}';
comment on column public.base_currency_runs.id is
  'the run''s id, minted by the Door that starts the run: the key a broadcast carries and a reader names the run by';
comment on column public.base_currency_runs.space_id is
  'the Space whose Transactions the run re-snapshots';
comment on column public.base_currency_runs.from_currency is
  'the Base currency the Space reported in when the run started; reports stay in it until the run ends (ADR 0012 D2)';
comment on column public.base_currency_runs.to_currency is
  'the Base currency the run converts the Space''s Transactions into';
comment on column public.base_currency_runs.status is
  'where the run stands, written at its start, on progress and at its end, so that a failed run stays visible and a reader knows a recompute is open';
comment on column public.base_currency_runs.rows_total is
  'how many Transactions of the Space the run takes the snapshot of again, counted when it starts; with rows_recomputed it says how far the run has come';
comment on column public.base_currency_runs.rows_recomputed is
  'how far the run has come: the Transactions it has re-snapshotted so far, written on progress; at its end the count base_currency.recomputed carries';
comment on column public.base_currency_runs.started_at is
  'when the run started; with the Space and the new Base currency it tells one run from the next';
comment on column public.base_currency_runs.finished_at is
  'when the run finished or failed';

alter table public.base_currency_runs enable row level security;
alter table public.base_currency_runs force row level security;

create policy base_currency_runs_select_own on public.base_currency_runs
  for select to authenticated
  using (space_id in (select private.space_ids_for_user()));

revoke all on table public.base_currency_runs from public, anon;
grant select on table public.base_currency_runs to authenticated;
grant select, insert, update on table public.base_currency_runs to sumdoor_service, sumdoor_jobs;

create trigger base_currency_runs_broadcast
  after insert or update or delete on public.base_currency_runs
  for each row execute function private.broadcast_space_change();
