-- stack lane: a
-- Context: Enrichment · Block: B14/S5 · Band: 33–34 · Hand-written from schemas/33_rules.sql

create table public.rules (
  id uuid not null default gen_random_uuid(),
  space_id uuid not null references public.spaces (id) on delete cascade,
  name text not null check (name ~ '[^[:space:]]'),
  priority integer not null,
  active boolean not null default true,
  effective_from date not null,
  conditions jsonb not null check (jsonb_typeof(conditions) = 'object'
    and conditions ? 'all' and jsonb_typeof(conditions -> 'all') = 'array'
    and jsonb_array_length(conditions -> 'all') > 0),
  actions jsonb not null check (jsonb_typeof(actions) = 'object' and actions <> '{}'::jsonb),
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (space_id, id)
);

create index rules_display_idx on public.rules (space_id, priority, id) where deleted_at is null;

create trigger rules_set_updated_at
  before update on public.rules
  for each row execute function util.set_updated_at();

comment on table public.rules is
  'Ordered Rules for explicit preview and apply. retention: {"rules":[{"keep":"space_life","action":"delete"}],"export":true}';
comment on column public.rules.id is 'identity for read-back';
comment on column public.rules.space_id is 'the Space that owns this row';
comment on column public.rules.name is 'identifies the Rule in the list';
comment on column public.rules.priority is 'orders Rules before the ID tie break';
comment on column public.rules.active is 'controls eligibility for preview and apply';
comment on column public.rules.effective_from is 'the first eligible Effective date';
comment on column public.rules.conditions is 'the predicates to match before any change';
comment on column public.rules.actions is 'the proposed edits for each match';
comment on column public.rules.deleted_at is 'marks a removed Rule for Undo';
comment on column public.rules.created_at is 'when the row was created';
comment on column public.rules.updated_at is 'when the row last changed';

alter table public.rules enable row level security;
alter table public.rules force row level security;

create policy rules_own on public.rules
  for all to authenticated
  using (space_id in (select private.space_ids_for_user()))
  with check (space_id in (select private.space_ids_for_user()));

revoke all on table public.rules from public, anon, authenticated, sumdoor_api, sumdoor_jobs, sumdoor_service;
grant select, insert, update on table public.rules to authenticated;
grant select on table public.rules to sumdoor_service;

create trigger rules_broadcast
  after insert or update or delete on public.rules
  for each row execute function private.broadcast_space_change('space_id', 'id');
