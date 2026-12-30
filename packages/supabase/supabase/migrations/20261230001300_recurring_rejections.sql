-- stack lane: a
-- Context: Recurring & Calendar · Block: B20/S3 · Band: 40–44 · Hand-written from schemas/43_recurring_rejections.sql

create table public.recurring_rejections (
  id uuid primary key default gen_random_uuid(),
  space_id uuid not null references public.spaces (id) on delete cascade,
  merchant_id uuid references public.merchants (id),
  direction text not null check (direction in ('inflow','outflow')),
  currency char(3) not null references public.currencies (code) check (currency <> 'XXX'),
  match_rule jsonb not null check (private.recurring_rule_valid(match_rule)),
  target_account_id uuid generated always as ((match_rule->>'target_account_id')::uuid) stored,
  account_id uuid generated always as ((match_rule->>'account_id')::uuid) stored,
  rejection_key jsonb generated always as (case when match_rule ? 'target_account_id'
    then match_rule - 'account_id' else match_rule end) stored,
  evidence_ids uuid[] not null check (array_ndims(evidence_ids) = 1 and cardinality(evidence_ids) > 0),
  member_transaction_ids uuid[] not null check (array_ndims(member_transaction_ids) = 1),
  at timestamptz not null default now(),
  unique (space_id, id),
  unique nulls not distinct (space_id, direction, currency, merchant_id, rejection_key),
  foreign key (space_id, target_account_id) references public.accounts (space_id, id),
  foreign key (space_id, account_id) references public.accounts (space_id, id),
  check (target_account_id <> account_id),
  check (target_account_id is null or merchant_id is null)
);
create index recurring_rejections_merchant_idx on public.recurring_rejections (merchant_id, space_id);
create index recurring_rejections_target_idx on public.recurring_rejections (space_id, target_account_id);
create index recurring_rejections_payer_idx on public.recurring_rejections (space_id, account_id);
create trigger recurring_rejections_members before insert or update of space_id, evidence_ids, member_transaction_ids
  on public.recurring_rejections for each row execute function private.recurring_members_guard();

comment on table public.recurring_rejections is
  'Decisions to dismiss proposed series. retention: {"rules":[{"keep":"space_life","action":"delete"}],"export":true}';
comment on column public.recurring_rejections.id is 'the stable row ID for replay';
comment on column public.recurring_rejections.space_id is 'the Space that owns this row and controls access';
comment on column public.recurring_rejections.merchant_id is 'the Merchant that identifies the group';
comment on column public.recurring_rejections.direction is 'the direction that separates incoming and outgoing streams';
comment on column public.recurring_rejections.currency is 'the currency of the amounts in minor units';
comment on column public.recurring_rejections.match_rule is 'the membership rule of the dismissed proposal';
comment on column public.recurring_rejections.target_account_id is 'the Account that receives the payment and identifies the obligation';
comment on column public.recurring_rejections.account_id is 'the optional paying Account in the rule';
comment on column public.recurring_rejections.rejection_key is 'the refusal identity that keeps a target through a payer change';
comment on column public.recurring_rejections.evidence_ids is 'the original Transaction IDs for restoring evidence after Undo';
comment on column public.recurring_rejections.member_transaction_ids is 'the current canonical Transaction IDs for replay and renames';
comment on column public.recurring_rejections.at is 'the time of the dismissal';

alter table public.recurring_rejections enable row level security;
alter table public.recurring_rejections force row level security;
create policy recurring_rejections_own on public.recurring_rejections
  for all to authenticated
  using (space_id in (select private.space_ids_for_user()))
  with check (space_id in (select private.space_ids_for_user()));

revoke all on table public.recurring_rejections from public, anon, authenticated, sumdoor_api, sumdoor_service, sumdoor_jobs;
grant select on table public.recurring_rejections to authenticated;
grant select, insert, update on table public.recurring_rejections to sumdoor_service, sumdoor_jobs;
grant delete on table public.recurring_rejections to sumdoor_service;
