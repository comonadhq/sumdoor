-- stack lane: ops
-- Context: Ledger · Block: B07/S1 · Band: 10–17 · Hand-written from schemas/11_balances.sql

create table public.account_balances_daily (
  space_id uuid not null,
  account_id uuid not null,
  date date not null,
  balance_minor bigint not null,
  holdings_minor bigint,
  currency char(3) not null,
  source text not null,
  constraint account_balances_daily_pkey primary key (space_id, account_id, date),
  constraint account_balances_daily_space_id_fkey foreign key (space_id) references public.spaces (id) on delete cascade,
  constraint account_balances_daily_account_fkey foreign key (space_id, account_id, currency) references public.accounts (space_id, id, currency) on delete cascade on update no action,
  constraint account_balances_daily_currency_fkey foreign key (currency) references public.currencies (code),
  constraint account_balances_daily_currency_check check (currency <> 'XXX'),
  constraint account_balances_daily_source_check check (
    source in ('provider', 'derived', 'reverse_derived', 'valuation', 'adjustment')
  )
);

comment on table public.account_balances_daily is
  'End-of-day balances per Account in the Account currency; liabilities stored positive = owed (I7). retention: {"rules":[{"keep":"space_life","action":"delete"}],"export":true}';
comment on column public.account_balances_daily.space_id is
  'the Space that owns the row; the RLS key';
comment on column public.account_balances_daily.account_id is
  'the Account the balance belongs to';
comment on column public.account_balances_daily.date is
  'the day whose end-of-day balance the row holds';
comment on column public.account_balances_daily.balance_minor is
  'the end-of-day balance in the Account currency; a liability is stored positive = owed (I7)';
comment on column public.account_balances_daily.holdings_minor is
  'the part of the balance held as Holdings; null while the Holdings of the Account are not valued for the day';
comment on column public.account_balances_daily.currency is
  'the currency of the amounts, the Account currency';
comment on column public.account_balances_daily.source is
  'how the balance was obtained: reported by the Provider, rolled forward, derived backwards, anchored by a Valuation, or an adjustment';

alter table public.account_balances_daily enable row level security;
alter table public.account_balances_daily force row level security;

create policy account_balances_daily_select_own on public.account_balances_daily
  for select to authenticated
  using (space_id in (select private.space_ids_for_user()));
create policy account_balances_daily_insert_own on public.account_balances_daily
  for insert to authenticated
  with check (space_id in (select private.space_ids_for_user()));
create policy account_balances_daily_update_own on public.account_balances_daily
  for update to authenticated
  using (space_id in (select private.space_ids_for_user()))
  with check (space_id in (select private.space_ids_for_user()));
create policy account_balances_daily_delete_own on public.account_balances_daily
  for delete to authenticated
  using (space_id in (select private.space_ids_for_user()));

revoke all on table public.account_balances_daily from public, anon;
grant select, insert, update, delete on table public.account_balances_daily to authenticated, nech_service, nech_jobs;

create trigger account_balances_daily_broadcast
  after insert or update or delete on public.account_balances_daily
  for each row execute function private.broadcast_space_change();

create table public.valuations (
  space_id uuid not null,
  account_id uuid not null,
  date date not null,
  value_minor bigint not null,
  currency char(3) not null,
  kind text not null,
  note text,
  constraint valuations_pkey primary key (space_id, account_id, date),
  constraint valuations_space_id_fkey foreign key (space_id) references public.spaces (id) on delete cascade,
  constraint valuations_account_fkey foreign key (space_id, account_id, currency) references public.accounts (space_id, id, currency) on delete cascade on update no action,
  constraint valuations_currency_fkey foreign key (currency) references public.currencies (code),
  constraint valuations_currency_check check (currency <> 'XXX'),
  constraint valuations_kind_check check (kind in ('reconciliation', 'opening_anchor', 'current_anchor'))
);

comment on table public.valuations is
  'Dated manual value anchors for an Account in the Account currency (I7). retention: {"rules":[{"keep":"space_life","action":"delete"}],"export":true}';
comment on column public.valuations.space_id is
  'the Space that owns the row; the RLS key';
comment on column public.valuations.account_id is
  'the Account the anchor values';
comment on column public.valuations.date is
  'the day the value holds for';
comment on column public.valuations.value_minor is
  'the value of the Account on that day, in minor units of its currency';
comment on column public.valuations.currency is
  'the currency of value_minor, the Account currency';
comment on column public.valuations.kind is
  'what the anchor is: an opening anchor, a current anchor or a reconciliation';
comment on column public.valuations.note is
  'the note the User wrote with the anchor';

alter table public.valuations enable row level security;
alter table public.valuations force row level security;

create policy valuations_select_own on public.valuations
  for select to authenticated
  using (space_id in (select private.space_ids_for_user()));
create policy valuations_insert_own on public.valuations
  for insert to authenticated
  with check (space_id in (select private.space_ids_for_user()));
create policy valuations_update_own on public.valuations
  for update to authenticated
  using (space_id in (select private.space_ids_for_user()))
  with check (space_id in (select private.space_ids_for_user()));
create policy valuations_delete_own on public.valuations
  for delete to authenticated
  using (space_id in (select private.space_ids_for_user()));

revoke all on table public.valuations from public, anon;
grant select, insert, update, delete on table public.valuations to authenticated, nech_service, nech_jobs;

create trigger valuations_broadcast
  after insert or update or delete on public.valuations
  for each row execute function private.broadcast_space_change();
