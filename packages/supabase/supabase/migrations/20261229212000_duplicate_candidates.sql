-- stack lane: b
-- Context: Ledger · Block: B21/S3 · Band: 45–49 · Hand-written from schemas/45_duplicate_candidates.sql

create table public.duplicate_candidates (
  id uuid primary key default gen_random_uuid(),
  space_id uuid not null references public.spaces (id) on delete cascade,
  a_id uuid not null,
  b_id uuid not null,
  tier smallint not null check (tier in (3, 4, 5)),
  score double precision not null check (score between 0 and 1),
  evidence jsonb not null check (jsonb_typeof(evidence) = 'object'),
  status text not null default 'open' check (status in ('open', 'merged', 'dismissed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (space_id, id),
  unique (space_id, a_id, b_id),
  check (a_id < b_id),
  foreign key (space_id, a_id) references public.transactions (space_id, id),
  foreign key (space_id, b_id) references public.transactions (space_id, id)
);

create index duplicate_candidates_space_b_idx on public.duplicate_candidates (space_id, b_id);
create index duplicate_candidates_open_idx on public.duplicate_candidates (space_id, created_at, id)
  where status = 'open';
create index transactions_duplicate_window_idx on public.transactions (space_id, account_id, amount_minor, booked_date)
  where status = 'posted' and not synthetic and merged_into_id is null and superseded_by_id is null and removed_at is null;

create trigger duplicate_candidates_set_updated_at
  before update on public.duplicate_candidates
  for each row execute function util.set_updated_at();

comment on table public.duplicate_candidates is
  'Review decisions for possible duplicates (ADR 0014 D3). retention: {"rules":[{"keep":"space_life","action":"delete"}],"export":true}';
comment on column public.duplicate_candidates.id is 'the proposal to review';
comment on column public.duplicate_candidates.space_id is 'the Space that owns both Transactions';
comment on column public.duplicate_candidates.a_id is 'the lower Transaction ID in the Account pair';
comment on column public.duplicate_candidates.b_id is 'the higher Transaction ID in the Account pair';
comment on column public.duplicate_candidates.tier is 'the proposal rule (3, 4 or 5)';
comment on column public.duplicate_candidates.score is 'confidence in the match from 0 to 1';
comment on column public.duplicate_candidates.evidence is 'signals that explain the proposal and conflict values retained on merge (I20)';
comment on column public.duplicate_candidates.status is 'whether the pair is open, merged or dismissed';
comment on column public.duplicate_candidates.created_at is 'when detection first proposed the pair for oldestAt';
comment on column public.duplicate_candidates.updated_at is 'when the evidence or decision last changed';

alter table public.duplicate_candidates enable row level security;
alter table public.duplicate_candidates force row level security;
create policy duplicate_candidates_own on public.duplicate_candidates
  for all to authenticated
  using (space_id in (select private.space_ids_for_user()))
  with check (space_id in (select private.space_ids_for_user()));

revoke all on table public.duplicate_candidates from public, anon, authenticated, sumdoor_api, sumdoor_service, sumdoor_jobs;
grant select on table public.duplicate_candidates to authenticated;
grant select, insert, update on table public.duplicate_candidates to sumdoor_service, sumdoor_jobs;
