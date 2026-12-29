-- stack lane: c
-- Context: Inbox & Documents · Block: B19/S1 · Band: 65–69 · Hand-written from schemas/66_match_suggestions.sql

create table public.match_suggestions (
  id uuid primary key default gen_random_uuid(),
  space_id uuid not null references public.spaces (id) on delete cascade,
  inbox_item_id uuid not null,
  transaction_id uuid not null,
  name_score integer not null check (name_score between 0 and 1000),
  amount_score integer not null check (amount_score between 0 and 1000),
  date_score integer not null check (date_score between 0 and 1000),
  currency_score integer not null check (currency_score between 0 and 1000),
  confidence integer not null check (confidence between 0 and 1000),
  match_type text not null check (match_type in ('suggested', 'high_confidence')),
  evidence jsonb not null check (jsonb_typeof(evidence) = 'object'),
  status text not null default 'open' check (status in ('open', 'confirmed', 'declined', 'expired')),
  decided_at timestamptz,
  unique (space_id, id),
  foreign key (space_id, inbox_item_id) references public.inbox_items (space_id, id) on delete cascade,
  foreign key (space_id, transaction_id) references public.transactions (space_id, id),
  constraint match_suggestions_decision_check check ((status = 'open') = (decided_at is null))
);

create index match_suggestions_inbox_idx on public.match_suggestions (space_id, inbox_item_id);
create index match_suggestions_transaction_idx on public.match_suggestions (space_id, transaction_id);
create unique index match_suggestions_one_open on public.match_suggestions (space_id, transaction_id)
  where status = 'open';

comment on table public.match_suggestions is
  'Evidence and decisions for a proposed pair. retention: {"rules":[{"where":{"status":["declined","expired"]},"keep":"P90D","from":"decided_at","action":"delete"},{"where":{"status":["open","confirmed"]},"keep":"space_life","action":"delete"}],"export":true}';
comment on column public.match_suggestions.id is 'the Match suggestion id for review';
comment on column public.match_suggestions.space_id is 'the Space that owns the row; the RLS key';
comment on column public.match_suggestions.inbox_item_id is 'the Inbox item in the proposed pair';
comment on column public.match_suggestions.transaction_id is 'the Transaction in the proposed pair';
comment on column public.match_suggestions.name_score is 'the name score in thousandths';
comment on column public.match_suggestions.amount_score is 'the amount score in thousandths';
comment on column public.match_suggestions.date_score is 'the date score in thousandths';
comment on column public.match_suggestions.currency_score is 'the currency score in thousandths';
comment on column public.match_suggestions.confidence is 'the combined confidence in thousandths';
comment on column public.match_suggestions.match_type is 'the confidence band shown for the suggestion';
comment on column public.match_suggestions.evidence is 'the normalised name pair and scoring inputs for explanation and decline memory';
comment on column public.match_suggestions.status is 'the decision on the proposed pair';
comment on column public.match_suggestions.decided_at is 'the decision time for retention, calibration and decay';

alter table public.match_suggestions enable row level security;
alter table public.match_suggestions force row level security;
create policy match_suggestions_select_own on public.match_suggestions
  for select to authenticated using (space_id in (select private.space_ids_for_user()));

revoke all on table public.match_suggestions from public, anon, authenticated;
grant select on table public.match_suggestions to authenticated;
grant select, insert, update, delete on table public.match_suggestions to sumdoor_service, sumdoor_jobs;

create trigger match_suggestions_broadcast after insert or update or delete on public.match_suggestions
  for each row execute function private.broadcast_space_change('space_id', 'id');
