-- stack lane: a
-- Context: Recurring & Calendar · Block: B20/S3 · Band: 40–44 · Hand-written from schemas/40_recurring_series.sql

create function private.recurring_rule_valid(rule jsonb) returns boolean
language sql immutable strict set search_path = '' as $$
  select coalesce(
    jsonb_typeof(rule) = 'object'
    and rule - array['name_key','target_account_id','amount_min_minor','amount_max_minor','day_window','account_id'] = '{}'
    and (rule ? 'name_key') <> (rule ? 'target_account_id')
    and (not rule ? 'name_key' or (jsonb_typeof(rule->'name_key') = 'string' and btrim(rule->>'name_key') <> ''))
    and (not rule ? 'target_account_id' or jsonb_typeof(rule->'target_account_id') = 'string')
    and (not rule ? 'account_id' or jsonb_typeof(rule->'account_id') = 'string')
    and jsonb_typeof(rule->'amount_min_minor') = 'number'
    and jsonb_typeof(rule->'amount_max_minor') = 'number'
    and jsonb_typeof(rule->'day_window') = 'number'
    and rule->>'amount_min_minor' ~ '^[0-9]+$'
    and rule->>'amount_max_minor' ~ '^[0-9]+$'
    and rule->>'day_window' ~ '^[0-9]+$'
    and (rule->>'amount_min_minor')::numeric <= (rule->>'amount_max_minor')::numeric
    and (rule->>'amount_max_minor')::numeric <= 9007199254740991, false)
$$;
revoke all on function private.recurring_rule_valid(jsonb) from public, anon, authenticated, sumdoor_api;
grant execute on function private.recurring_rule_valid(jsonb) to sumdoor_service, sumdoor_jobs;

create function private.recurring_members_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if exists (
    select 1 from unnest(new.evidence_ids || new.member_transaction_ids) m(id)
    where not exists (select 1 from public.transactions t where t.space_id = new.space_id and t.id = m.id)
  ) then
    raise foreign_key_violation using message = 'Recurring evidence must belong to the Space';
  end if;
  if cardinality(new.member_transaction_ids) <> (select count(distinct id) from unnest(new.member_transaction_ids) m(id))
    or cardinality(new.evidence_ids) <> (select count(distinct id) from unnest(new.evidence_ids) m(id)) then
    raise check_violation using message = 'Repeated Recurring evidence';
  end if;
  return new;
end
$$;
revoke all on function private.recurring_members_guard() from public, anon, authenticated, sumdoor_api, sumdoor_service, sumdoor_jobs;

create table public.recurring_series (
  id uuid primary key default gen_random_uuid(),
  space_id uuid not null references public.spaces (id) on delete cascade,
  merchant_id uuid references public.merchants (id),
  name_key text,
  target_account_id uuid generated always as ((match_rule->>'target_account_id')::uuid) stored,
  direction text not null check (direction in ('inflow','outflow')),
  amount_cluster_id uuid not null,
  match_rule jsonb not null check (private.recurring_rule_valid(match_rule)),
  account_id uuid generated always as ((match_rule->>'account_id')::uuid) stored,
  evidence_ids uuid[] not null check (array_ndims(evidence_ids) = 1 and cardinality(evidence_ids) > 0),
  member_transaction_ids uuid[] not null check (array_ndims(member_transaction_ids) = 1),
  primary_account_id uuid not null,
  cadence text not null check (cadence in ('weekly','biweekly','semi_monthly','monthly','quarterly','annual','irregular')),
  day_rule jsonb not null check (jsonb_typeof(day_rule) = 'object'),
  expected_minor bigint not null check (expected_minor >= 0),
  currency char(3) not null references public.currencies (code) check (currency <> 'XXX'),
  membership_tolerance_pct integer not null default 25 check (membership_tolerance_pct between 0 and 100),
  expected_tolerance_pct integer not null check (expected_tolerance_pct between 0 and 100),
  amount_agnostic boolean not null default false,
  next_expected date,
  last_seen date check ((last_seen is null) = (cardinality(member_transaction_ids) = 0)),
  status text not null check (status in ('early_detection','mature','tombstoned','muted')),
  user_confirmed boolean not null default false,
  importance text not null default 'other' check (importance in ('essential','subscription','income','transfer','other')),
  flow_type_override text check (flow_type_override in ('income','essential_regular','discretionary_irregular','fees_interest',
    'savings_investment','loan_principal','refund','transfer','uncategorised')),
  source text not null default 'own' check (source in ('own','plaid')),
  provider_stream_id text check (btrim(provider_stream_id) <> ''),
  unique (space_id, id),
  unique (space_id, amount_cluster_id),
  foreign key (space_id, target_account_id) references public.accounts (space_id, id),
  foreign key (space_id, account_id) references public.accounts (space_id, id),
  foreign key (space_id, primary_account_id) references public.accounts (space_id, id),
  check (num_nonnulls(merchant_id, name_key, target_account_id) = 1),
  check (name_key is null or name_key = match_rule->>'name_key'),
  check (target_account_id <> account_id and target_account_id <> primary_account_id),
  check ((source = 'plaid') = (provider_stream_id is not null))
);

create index recurring_series_merchant_idx on public.recurring_series (merchant_id, space_id);
create index recurring_series_target_idx on public.recurring_series (space_id, target_account_id);
create index recurring_series_payer_idx on public.recurring_series (space_id, account_id);
create index recurring_series_primary_idx on public.recurring_series (space_id, primary_account_id);
create trigger recurring_series_members before insert or update of space_id, evidence_ids, member_transaction_ids
  on public.recurring_series for each row execute function private.recurring_members_guard();

alter table public.transactions add constraint transactions_recurring_series_fkey
  foreign key (space_id, recurring_series_id) references public.recurring_series (space_id, id);
create index transactions_recurring_series_idx on public.transactions (space_id, recurring_series_id)
  where recurring_series_id is not null;

comment on table public.recurring_series is
  'Payment streams and membership decisions. retention: {"rules":[{"keep":"space_life","action":"delete"}],"export":true}';
comment on column public.recurring_series.id is 'the stable row ID for replay';
comment on column public.recurring_series.space_id is 'the Space that owns this row and controls access';
comment on column public.recurring_series.merchant_id is 'the Merchant that identifies the group';
comment on column public.recurring_series.name_key is 'the normalised name that identifies a group without a Merchant';
comment on column public.recurring_series.target_account_id is 'the Account that receives the payment and identifies the obligation';
comment on column public.recurring_series.direction is 'the direction that separates incoming and outgoing streams';
comment on column public.recurring_series.amount_cluster_id is 'the stable ID of the amount cluster within a Space';
comment on column public.recurring_series.match_rule is 'the editable criteria for series membership';
comment on column public.recurring_series.account_id is 'the optional paying Account in the rule';
comment on column public.recurring_series.evidence_ids is 'the original Transaction IDs for restoring evidence after Undo';
comment on column public.recurring_series.member_transaction_ids is 'the current canonical Transaction IDs for replay and renames';
comment on column public.recurring_series.primary_account_id is 'the current paying Account';
comment on column public.recurring_series.cadence is 'the interval between expected payments';
comment on column public.recurring_series.day_rule is 'the calendar rule that determines payment dates';
comment on column public.recurring_series.expected_minor is 'the expected amount in minor units';
comment on column public.recurring_series.currency is 'the currency of the amounts in minor units';
comment on column public.recurring_series.membership_tolerance_pct is 'the percentage variation allowed for membership';
comment on column public.recurring_series.expected_tolerance_pct is 'the learned percentage variation of expected payments';
comment on column public.recurring_series.amount_agnostic is 'whether membership ignores amount variation';
comment on column public.recurring_series.next_expected is 'the next expected date on the timeline';
comment on column public.recurring_series.last_seen is 'the latest effective date among current members, absent when none remain';
comment on column public.recurring_series.status is 'the lifecycle state for admission';
comment on column public.recurring_series.user_confirmed is 'whether the User confirmed the series for admission and classification';
comment on column public.recurring_series.importance is 'the classification signal for confirmed members';
comment on column public.recurring_series.flow_type_override is 'the Flow type chosen for confirmed members';
comment on column public.recurring_series.source is 'the source of corroboration';
comment on column public.recurring_series.provider_stream_id is 'the optional Plaid stream ID for corroboration';

alter table public.recurring_series enable row level security;
alter table public.recurring_series force row level security;
create policy recurring_series_own on public.recurring_series
  for all to authenticated
  using (space_id in (select private.space_ids_for_user()))
  with check (space_id in (select private.space_ids_for_user()));

revoke all on table public.recurring_series from public, anon, authenticated, sumdoor_api, sumdoor_service, sumdoor_jobs;
grant select on table public.recurring_series to authenticated;
grant select, insert, update on table public.recurring_series to sumdoor_service, sumdoor_jobs;
