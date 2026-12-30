-- stack lane: a
-- Context: Recurring & Calendar · Block: B20/S3 · Band: 40–44 · Hand-written from schemas/41_recurring_events.sql

create table public.recurring_events (
  id uuid primary key default gen_random_uuid(),
  space_id uuid not null references public.spaces (id) on delete cascade,
  series_id uuid not null,
  kind text not null check (kind in ('amount_changed','account_changed','missed','resumed','matured','tombstoned')),
  at timestamptz not null,
  payload jsonb not null check (jsonb_typeof(payload) = 'object'),
  unique (space_id, id),
  foreign key (space_id, series_id) references public.recurring_series (space_id, id) on delete cascade
);
create unique index recurring_events_transition on public.recurring_events
  (space_id, series_id, kind, at, (coalesce(payload->>'transactionId',payload->>'expectedDate','')));

comment on table public.recurring_events is
  'Evidence of changes to a series. retention: {"rules":[{"keep":"space_life","action":"delete"}],"export":true}';
comment on column public.recurring_events.id is 'the stable row ID for replay';
comment on column public.recurring_events.space_id is 'the Space that owns this row and controls access';
comment on column public.recurring_events.series_id is 'the Recurring series whose history includes the event';
comment on column public.recurring_events.kind is 'the transition in the series history';
comment on column public.recurring_events.at is 'the time of the transition';
comment on column public.recurring_events.payload is 'the changed facts that explain the transition';

alter table public.recurring_events enable row level security;
alter table public.recurring_events force row level security;
create policy recurring_events_own on public.recurring_events
  for all to authenticated
  using (space_id in (select private.space_ids_for_user()))
  with check (space_id in (select private.space_ids_for_user()));

revoke all on table public.recurring_events from public, anon, authenticated, sumdoor_api, sumdoor_service, sumdoor_jobs;
grant select on table public.recurring_events to authenticated;
grant select, insert on table public.recurring_events to sumdoor_service, sumdoor_jobs;
