-- stack lane: a
-- Context: Enrichment · Block: B14/S5 · Band: 33–34 · Hand-written from schemas/34_rule_runs.sql

create table public.rule_runs (
  id uuid primary key default gen_random_uuid(),
  space_id uuid not null references public.spaces (id) on delete cascade,
  rule_id uuid not null,
  mutation_id uuid not null,
  request_hash text not null,
  preview_revision text not null,
  target_ids uuid[] not null check (array_ndims(target_ids) = 1 and array_position(target_ids, null) is null),
  status text not null check (status in ('pending', 'running', 'completed', 'failed')),
  failure_code text,
  at timestamptz not null default now(),
  affected_count integer not null default 0 check (affected_count >= 0),
  applied_ids uuid[] not null default '{}',
  action_codes text[] not null default '{}',
  skipped jsonb not null default '[]'::jsonb check (jsonb_typeof(skipped) = 'array'),
  undo jsonb check (jsonb_typeof(undo) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (space_id, id),
  unique (space_id, mutation_id),
  foreign key (space_id, rule_id) references public.rules (space_id, id),
  check (cardinality(applied_ids) = 0 or
    (array_ndims(applied_ids) = 1 and array_position(applied_ids, null) is null)),
  check (cardinality(action_codes) = 0 or
    (array_ndims(action_codes) = 1 and array_position(action_codes, null) is null)),
  check (affected_count = cardinality(applied_ids)),
  check (case when status = 'failed' then failure_code is not null
    and failure_code in ('dispatch_failed', 'stale_preview', 'execution_failed', 'cancelled', 'aborted')
    else failure_code is null end)
);

create index rule_runs_rule_idx on public.rule_runs (space_id, rule_id);

create trigger rule_runs_set_updated_at
  before update on public.rule_runs
  for each row execute function util.set_updated_at();

comment on table public.rule_runs is
  'Rule run history and reversible changes. retention: {"rules":[{"keep":"space_life","action":"delete"}],"export":true}';
comment on column public.rule_runs.id is 'identity for read-back';
comment on column public.rule_runs.space_id is 'the Space that owns this row';
comment on column public.rule_runs.rule_id is 'the Rule in this Space, retained after removal';
comment on column public.rule_runs.mutation_id is 'deduplicates requests within the Space';
comment on column public.rule_runs.request_hash is 'rejects a different request on replay without storing the draft';
comment on column public.rule_runs.preview_revision is 'binds the approved preview to its ordered Rules and Transaction versions';
comment on column public.rule_runs.target_ids is 'the exact Transactions to recheck under lock';
comment on column public.rule_runs.status is 'progress of the job';
comment on column public.rule_runs.failure_code is 'bounded reason for failure';
comment on column public.rule_runs.at is 'time of the request';
comment on column public.rule_runs.affected_count is 'number of Transactions changed';
comment on column public.rule_runs.applied_ids is 'IDs of the changed Transactions for read-back';
comment on column public.rule_runs.action_codes is 'action names for replay of the committed event';
comment on column public.rule_runs.skipped is 'Transaction IDs and reasons for skips';
comment on column public.rule_runs.undo is 'original and expected values of changed fields and Tags for Undo';
comment on column public.rule_runs.created_at is 'when the row was created';
comment on column public.rule_runs.updated_at is 'when the row last changed';

alter table public.rule_runs enable row level security;
alter table public.rule_runs force row level security;

create policy rule_runs_own on public.rule_runs
  for all to authenticated
  using (space_id in (select private.space_ids_for_user()))
  with check (space_id in (select private.space_ids_for_user()));

revoke all on table public.rule_runs from public, anon, authenticated, sumdoor_api, sumdoor_jobs, sumdoor_service;
grant select, insert, update (undo) on table public.rule_runs to authenticated;
create policy rule_runs_request on public.rule_runs as restrictive for insert to authenticated
  with check (status = 'pending' and affected_count = 0 and undo is null and skipped = '[]' and action_codes = '{}');
create policy rule_runs_clear on public.rule_runs as restrictive for update to authenticated
  using (status = 'completed') with check (undo is null);
grant select, update (status, failure_code, affected_count, applied_ids, skipped, action_codes, undo) on table public.rule_runs to sumdoor_service;
grant select (space_id, id, rule_id, status, applied_ids, action_codes, affected_count), update (status, failure_code) on table public.rule_runs to sumdoor_jobs;

create trigger rule_runs_broadcast
  after insert or update or delete on public.rule_runs
  for each row execute function private.broadcast_space_change('space_id', 'id');
