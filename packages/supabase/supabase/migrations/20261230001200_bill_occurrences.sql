-- stack lane: a
-- Context: Recurring & Calendar · Block: B20/S3 · Band: 40–44 · Hand-written from schemas/42_bill_occurrences.sql

create table public.bill_occurrences (
  id uuid primary key default gen_random_uuid(),
  space_id uuid not null references public.spaces (id) on delete cascade,
  source text not null check (source in ('series','invoice','manual','card_due','loan_payment')),
  series_id uuid,
  inbox_item_id uuid,
  expected_date date not null,
  target_account_id uuid,
  cadence text check (cadence in ('weekly','biweekly','semi_monthly','monthly','quarterly','annual','irregular')),
  expected_minor bigint,
  override_amount_minor bigint,
  currency char(3) references public.currencies (code) check (currency <> 'XXX'),
  transaction_id uuid,
  status text not null default 'expected' check (status in ('expected','overdue','paid','paid_different','late','missed','skipped')),
  unique (space_id, id),
  unique (space_id, inbox_item_id),
  unique (space_id, series_id, expected_date),
  unique (space_id, target_account_id, cadence, expected_date),
  foreign key (space_id, series_id) references public.recurring_series (space_id, id),
  foreign key (space_id, inbox_item_id) references public.inbox_items (space_id, id) on delete cascade,
  foreign key (space_id, target_account_id) references public.accounts (space_id, id),
  foreign key (space_id, transaction_id) references public.transactions (space_id, id),
  check ((source = 'invoice') = (inbox_item_id is not null)),
  check ((source = 'series') = (series_id is not null)),
  check ((target_account_id is null) = (cadence is null)),
  check (source not in ('card_due','loan_payment') or target_account_id is not null),
  check (source not in ('invoice','manual') or target_account_id is null),
  check (source = 'invoice' or expected_minor is not null),
  check ((expected_minor is null and override_amount_minor is null) = (currency is null)),
  check (transaction_id is null or status in ('paid','paid_different','late'))
);
create index bill_occurrences_payment_idx on public.bill_occurrences (space_id, transaction_id);

comment on table public.bill_occurrences is
  'Expected payments and settlement evidence. retention: {"rules":[{"keep":"space_life","action":"delete"}],"export":true}';
comment on column public.bill_occurrences.id is 'the stable row ID for replay';
comment on column public.bill_occurrences.space_id is 'the Space that owns this row and controls access';
comment on column public.bill_occurrences.source is 'the origin of the obligation';
comment on column public.bill_occurrences.series_id is 'the series that produced this occurrence';
comment on column public.bill_occurrences.inbox_item_id is 'the original invoice and its related files';
comment on column public.bill_occurrences.expected_date is 'the date the obligation falls due';
comment on column public.bill_occurrences.target_account_id is 'the Account that receives the payment and identifies the obligation';
comment on column public.bill_occurrences.cadence is 'the cadence that distinguishes scheduled obligations';
comment on column public.bill_occurrences.expected_minor is 'the expected amount in minor units';
comment on column public.bill_occurrences.override_amount_minor is 'the edited payment in minor units';
comment on column public.bill_occurrences.currency is 'the currency of the amounts in minor units';
comment on column public.bill_occurrences.transaction_id is 'the Transaction that proves payment';
comment on column public.bill_occurrences.status is 'the settlement state';

alter table public.bill_occurrences enable row level security;
alter table public.bill_occurrences force row level security;
create policy bill_occurrences_own on public.bill_occurrences
  for all to authenticated
  using (space_id in (select private.space_ids_for_user()))
  with check (space_id in (select private.space_ids_for_user()));

revoke all on table public.bill_occurrences from public, anon, authenticated, sumdoor_api, sumdoor_service, sumdoor_jobs;
grant select on table public.bill_occurrences to authenticated;
grant select, insert, update on table public.bill_occurrences to sumdoor_service, sumdoor_jobs;
