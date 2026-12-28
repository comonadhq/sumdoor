-- stack lane: a
-- Context: Ledger · Block: B14/S1 · Band: 10–17 · Hand-written from schemas/16_transfer_suggestions.sql

create table public.transfer_suggestions (
  id uuid primary key default gen_random_uuid(),
  space_id uuid not null references public.spaces (id) on delete cascade,
  a_id uuid not null,
  b_id uuid not null,
  kind text not null check (kind in ('transfer', 'cc_payment', 'cash_advance', 'balance_transfer', 'loan_payment', 'cash_withdrawal')),
  score numeric(5,4) not null check (score >= 0 and score <= 1),
  evidence jsonb not null default '{}'::jsonb check (private.transfer_evidence_valid(evidence)),
  status text not null check (status in ('open', 'accepted', 'rejected')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (space_id, id),
  foreign key (space_id, a_id) references public.transactions (space_id, id),
  foreign key (space_id, b_id) references public.transactions (space_id, id),
  constraint transfer_suggestions_order_check check (a_id < b_id)
);

create unique index transfer_suggestions_open_key on public.transfer_suggestions (space_id, a_id, b_id)
  where status = 'open';
create index transfer_suggestions_space_a_idx on public.transfer_suggestions (space_id, a_id);
create index transfer_suggestions_space_b_idx on public.transfer_suggestions (space_id, b_id);

create trigger transfer_suggestions_set_updated_at
  before update on public.transfer_suggestions
  for each row execute function util.set_updated_at();

comment on table public.transfer_suggestions is
  'Candidate pairs and their review outcomes (ADR 0015 D3). retention: {"rules":[{"keep":"space_life","action":"delete"}],"export":true}';
comment on column public.transfer_suggestions.id is 'the suggestion to review';
comment on column public.transfer_suggestions.space_id is 'the Space that owns both candidates';
comment on column public.transfer_suggestions.a_id is 'the lower Transaction id of the candidate pair';
comment on column public.transfer_suggestions.b_id is 'the higher Transaction id of the candidate pair';
comment on column public.transfer_suggestions.kind is 'the proposed direction by Account class';
comment on column public.transfer_suggestions.score is 'the strength of the proposed match';
comment on column public.transfer_suggestions.evidence is 'signal codes that explain the proposal without bank details';
comment on column public.transfer_suggestions.status is 'whether the pair awaits review or the User accepted or rejected it';
comment on column public.transfer_suggestions.created_at is 'when detection proposed the match';
comment on column public.transfer_suggestions.updated_at is 'when the proposal or its review status last changed';

alter table public.transfer_suggestions enable row level security;
alter table public.transfer_suggestions force row level security;

create policy transfer_suggestions_own on public.transfer_suggestions
  for all to authenticated
  using (space_id in (select private.space_ids_for_user()))
  with check (space_id in (select private.space_ids_for_user()));

revoke all on table public.transfer_suggestions from public, anon, authenticated, sumdoor_api, sumdoor_jobs, sumdoor_service;
grant select, update on table public.transfer_suggestions to authenticated;
grant select, insert, update on table public.transfer_suggestions to sumdoor_service, sumdoor_jobs;

create table public.rejected_transfers (
  id uuid primary key default gen_random_uuid(),
  space_id uuid not null references public.spaces (id) on delete cascade,
  a_id uuid not null,
  b_id uuid not null,
  reason text,
  at timestamptz not null default now(),
  unique (space_id, id),
  unique (space_id, a_id, b_id),
  foreign key (space_id, a_id) references public.transactions (space_id, id),
  foreign key (space_id, b_id) references public.transactions (space_id, id),
  constraint rejected_transfers_order_check check (a_id < b_id)
);

create index rejected_transfers_space_b_idx on public.rejected_transfers (space_id, b_id);

comment on table public.rejected_transfers is
  'Refusals that prevent repeat suggestions (ADR 0015 D5). retention: {"rules":[{"keep":"space_life","action":"delete"}],"export":true}';
comment on column public.rejected_transfers.id is 'the refusal to restore on Undo';
comment on column public.rejected_transfers.space_id is 'the Space that owns the refusal';
comment on column public.rejected_transfers.a_id is 'the lower Transaction id of the refused pair';
comment on column public.rejected_transfers.b_id is 'the higher Transaction id of the refused pair';
comment on column public.rejected_transfers.reason is 'why the User refused the proposed link';
comment on column public.rejected_transfers.at is 'when the User refused the proposed link';

alter table public.rejected_transfers enable row level security;
alter table public.rejected_transfers force row level security;

create policy rejected_transfers_own on public.rejected_transfers
  for all to authenticated
  using (space_id in (select private.space_ids_for_user()))
  with check (space_id in (select private.space_ids_for_user()));

revoke all on table public.rejected_transfers from public, anon, authenticated, sumdoor_api, sumdoor_jobs, sumdoor_service;
grant select, insert, update, delete on table public.rejected_transfers to authenticated;
grant select, update, delete on table public.rejected_transfers to sumdoor_service, sumdoor_jobs;
