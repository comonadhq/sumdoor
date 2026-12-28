-- stack lane: a
-- Context: Ledger · Block: B14/S1 · Band: 10–17 · Hand-written from schemas/15_transfers.sql

create function private.transfer_evidence_valid(evidence jsonb)
returns boolean
language sql immutable strict
set search_path = ''
as $$
  select evidence <@ '{
    "same_institution":true, "domestic":true, "international":true, "cross_currency":true,
    "exact_amount":true, "within_floor":true, "fee_explained":true, "within_fx_tolerance":true,
    "provider_transfer":true, "own_account":true, "account_name":true, "atm":true
  }'::jsonb
$$;

revoke all on function private.transfer_evidence_valid(jsonb) from public, anon, authenticated, sumdoor_api, sumdoor_jobs;
grant execute on function private.transfer_evidence_valid(jsonb) to authenticated, sumdoor_service, sumdoor_jobs;

create table public.transfers (
  id uuid primary key default gen_random_uuid(),
  space_id uuid not null references public.spaces (id) on delete cascade,
  outflow_txn_id uuid not null,
  inflow_txn_id uuid not null,
  kind text not null check (kind in ('transfer', 'cc_payment', 'cash_advance', 'balance_transfer', 'loan_payment', 'cash_withdrawal')),
  status text not null check (status in ('auto', 'confirmed')),
  score numeric(5,4) not null check (score >= 0 and score <= 1),
  evidence jsonb not null default '{}'::jsonb check (private.transfer_evidence_valid(evidence)),
  fee_txn_ids uuid[] not null default '{}',
  fx_rate_date date,
  fx_spread_minor bigint,
  fx_spread_currency char(3) references public.currencies (code),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (space_id, id),
  unique (space_id, outflow_txn_id),
  unique (space_id, inflow_txn_id),
  foreign key (space_id, outflow_txn_id) references public.transactions (space_id, id) deferrable initially deferred,
  foreign key (space_id, inflow_txn_id) references public.transactions (space_id, id) deferrable initially deferred,
  constraint transfers_distinct_legs_check check (outflow_txn_id <> inflow_txn_id),
  constraint transfers_fees_check check (
    cardinality(fee_txn_ids) = 0 or (
      array_ndims(fee_txn_ids) = 1 and array_position(fee_txn_ids, null) is null
      and not fee_txn_ids && array[outflow_txn_id, inflow_txn_id]
    )
  ),
  constraint transfers_spread_currency_known_check check (fx_spread_currency <> 'XXX'),
  constraint transfers_spread_check check ((fx_spread_minor is null) = (fx_spread_currency is null))
);

create index transfers_fx_spread_currency_idx on public.transfers (fx_spread_currency);
create index transfers_fee_txn_ids_idx on public.transfers using gin (fee_txn_ids);

create trigger transfers_set_updated_at
  before update on public.transfers
  for each row execute function util.set_updated_at();

comment on table public.transfers is
  'Paired Ledger movements with their linked costs (ADR 0015 D1, D4). retention: {"rules":[{"keep":"space_life","action":"delete"}],"export":true}';
comment on column public.transfers.id is 'the Transfer that both legs reference';
comment on column public.transfers.space_id is 'the Space that owns the pair and its legs';
comment on column public.transfers.outflow_txn_id is 'the negative leg that sets the Effective date for FX';
comment on column public.transfers.inflow_txn_id is 'the positive leg on the receiving Account';
comment on column public.transfers.kind is 'the direction of the movement by Account class';
comment on column public.transfers.status is 'whether detection or User confirmation linked the pair';
comment on column public.transfers.score is 'the strength of the match when the legs were linked';
comment on column public.transfers.evidence is 'signal codes that explain the match without bank details';
comment on column public.transfers.fee_txn_ids is 'real Provider fees to deduct once from the implied cost';
comment on column public.transfers.fx_rate_date is 'the outflow Effective date for the mid rate on both legs and fees';
comment on column public.transfers.fx_spread_minor is 'the derived FX cost in Base currency minor units when available';
comment on column public.transfers.fx_spread_currency is 'the Base currency of the derived cost';
comment on column public.transfers.created_at is 'when the legs were linked';
comment on column public.transfers.updated_at is 'when the pair or its costs last changed';

alter table public.transfers enable row level security;
alter table public.transfers force row level security;

create policy transfers_own on public.transfers
  for all to authenticated
  using (space_id in (select private.space_ids_for_user()))
  with check (space_id in (select private.space_ids_for_user()));

revoke all on table public.transfers from public, anon, authenticated, sumdoor_api, sumdoor_jobs, sumdoor_service;
grant select, insert, update, delete on table public.transfers to authenticated;
grant select, insert, update on table public.transfers to sumdoor_service, sumdoor_jobs;

alter table public.transactions
  add column transfer_id uuid,
  add constraint transactions_transfer_fkey foreign key (space_id, transfer_id)
    references public.transfers (space_id, id) deferrable initially deferred;

comment on column public.transactions.transfer_id is 'the Transfer for which this Transaction is a leg';
create index transactions_space_id_transfer_id_idx on public.transactions (space_id, transfer_id)
  where transfer_id is not null;

create function private.transfer_pair_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  pair public.transfers%rowtype;
  new_pair uuid;
  old_pair uuid;
  possible_fee uuid;
  claimed_fees uuid[];
begin
  if tg_table_name = 'transfers' then
    new_pair := new.id;
    claimed_fees := array(
      select unnest(new.fee_txn_ids) except select unnest(old.fee_txn_ids)
    );
  else
    new_pair := new.transfer_id;
    old_pair := old.transfer_id;
    possible_fee := old.id;
  end if;

  for pair in
    select p.* from public.transfers p
    where (p.space_id = new.space_id and p.id = new_pair)
       or (p.space_id = old.space_id and (p.id = old_pair or p.fee_txn_ids @> array[possible_fee]))
    order by p.id for no key update
  loop
    perform t.id from public.transactions t
    where t.space_id = pair.space_id
      and t.id = any(pair.fee_txn_ids || array[pair.outflow_txn_id, pair.inflow_txn_id])
    order by t.id for no key update;

    if not exists (
      select 1 from public.transactions o
      join public.transactions i on (i.space_id = o.space_id and i.id = pair.inflow_txn_id)
      where o.space_id = pair.space_id and o.id = pair.outflow_txn_id
        and o.transfer_id = pair.id and i.transfer_id = pair.id
        and o.kind = pair.kind and i.kind = pair.kind
        and o.status in ('pending', 'posted') and i.status in ('pending', 'posted')
        and not (o.synthetic and i.synthetic)
        and o.account_id <> i.account_id and o.amount_minor < 0 and i.amount_minor > 0
        and o.merged_into_id is null and o.superseded_by_id is null and o.removed_at is null
        and i.merged_into_id is null and i.superseded_by_id is null and i.removed_at is null
        and (pair.fx_rate_date is null or pair.fx_rate_date = o.effective_date)
    ) or exists (
      select 1 from public.transactions t
      where t.space_id = pair.space_id and t.transfer_id = pair.id
        and t.id not in (pair.outflow_txn_id, pair.inflow_txn_id)
    ) then
      raise exception 'transfers: expected exactly two canonical legs with matching links, Kind and date'
        using errcode = '23514';
    end if;

    if cardinality(pair.fee_txn_ids) > 0 and (
      cardinality(pair.fee_txn_ids) <> (
        select count(*) from public.transactions f
        where f.space_id = pair.space_id and f.id = any(pair.fee_txn_ids)
          and f.merged_into_id is null and f.superseded_by_id is null and f.removed_at is null
          and f.status in ('pending', 'posted')
          and f.transfer_id is null and not f.synthetic and not f.manual
          and (f.provider_mode = 'fee' or f.method = 'fee')
          and f.flow_type = 'fees_interest' and f.amount_minor < 0
      ) or exists (
        select 1 from public.transfers p
        where p.space_id = pair.space_id and p.id <> pair.id and p.fee_txn_ids && pair.fee_txn_ids
      )
    ) then
      raise exception 'transfers: each fee must be a distinct real Provider fee used once'
        using errcode = '23514';
    end if;

    -- ADR 0015 D4: at REPEATABLE READ a row lock alone lets an older snapshot claim or remove the same fee.
    -- Advance the fee row version only for new claims, without changing its Ledger values.
    if cardinality(claimed_fees) > 0 then
      update public.transactions f set flow_type = f.flow_type
      where f.space_id = pair.space_id and f.id = any(claimed_fees) and f.id = any(pair.fee_txn_ids);
    end if;
  end loop;
  return null;
end;
$$;

revoke all on function private.transfer_pair_guard() from public, anon, authenticated, sumdoor_api, sumdoor_jobs, sumdoor_service;
grant execute on function private.transfer_pair_guard() to postgres;

create constraint trigger transfers_pair_guard
  after insert or update on public.transfers
  deferrable initially deferred
  for each row execute function private.transfer_pair_guard();

create constraint trigger transactions_pair_insert_guard
  after insert on public.transactions
  deferrable initially deferred
  for each row when (new.transfer_id is not null)
  execute function private.transfer_pair_guard();

create constraint trigger transactions_pair_guard
  after delete or update of id, space_id, transfer_id, kind, status, account_id, amount_minor, authorized_date,
    booked_date, merged_into_id, superseded_by_id, removed_at, synthetic, manual, provider_mode, method, flow_type
  on public.transactions
  deferrable initially deferred
  for each row execute function private.transfer_pair_guard();
