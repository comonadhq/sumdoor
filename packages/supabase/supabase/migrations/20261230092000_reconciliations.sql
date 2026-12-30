-- stack lane: b
-- Context: Ledger · Block: B21/S9 · Band: 45–49 · Hand-written from schemas/46_reconciliations.sql

create table public.reconciliations (
  id uuid primary key default gen_random_uuid(),
  space_id uuid not null references public.spaces (id) on delete cascade,
  account_id uuid not null,
  currency char(3) not null check (currency <> 'XXX'),
  statement_date date not null,
  statement_balance_minor bigint not null,
  ledger_balance_minor bigint,
  difference_minor bigint,
  status text not null check (status in ('agreed', 'mismatch', 'not_available')),
  reason text check (reason in ('history_shallow', 'no_balance', 'needs_review')),
  complete_from date,
  inbox_item_id uuid,
  request_key text not null,
  unique (space_id, id),
  unique (space_id, request_key),
  foreign key (space_id, account_id, currency) references public.accounts (space_id, id, currency),
  foreign key (space_id, inbox_item_id) references public.inbox_items (space_id, id)
    on delete set null (inbox_item_id),
  check (
    (status = 'not_available' and reason is not null and ledger_balance_minor is null and difference_minor is null)
    or (status in ('agreed', 'mismatch') and reason is null
      and ledger_balance_minor is not null and difference_minor is not null
      and difference_minor = statement_balance_minor - ledger_balance_minor
      and (status = 'agreed') = (difference_minor = 0)
      and (complete_from is null or complete_from <= statement_date))
  )
);

create index reconciliations_account_idx on public.reconciliations (space_id, account_id, currency, statement_date);
create index reconciliations_inbox_idx on public.reconciliations (space_id, inbox_item_id)
  where inbox_item_id is not null;

comment on table public.reconciliations is
  'Statement comparisons in the Account currency. retention: {"rules":[{"keep":"space_life","action":"delete"}],"export":true}';
comment on column public.reconciliations.id is 'the statement check to read back';
comment on column public.reconciliations.space_id is 'the Space that owns the comparison';
comment on column public.reconciliations.account_id is 'the Account on the statement';
comment on column public.reconciliations.currency is 'the Account unit for all three amounts';
comment on column public.reconciliations.statement_date is 'the closing date on the statement';
comment on column public.reconciliations.statement_balance_minor is 'the supplied closing balance';
comment on column public.reconciliations.ledger_balance_minor is 'the comparable Ledger balance when available';
comment on column public.reconciliations.difference_minor is 'the statement balance less the Ledger balance';
comment on column public.reconciliations.status is 'whether the balances agree, differ or cannot be compared';
comment on column public.reconciliations.reason is 'why a comparison lacks a balance';
comment on column public.reconciliations.complete_from is 'the start of complete Account history at comparison time';
comment on column public.reconciliations.inbox_item_id is 'the optional statement while Inbox retains it';
comment on column public.reconciliations.request_key is 'the request digest for returning the same result on retry';

alter table public.reconciliations enable row level security;
alter table public.reconciliations force row level security;
create policy reconciliations_own on public.reconciliations
  for all to authenticated
  using (space_id in (select private.space_ids_for_user()))
  with check (space_id in (select private.space_ids_for_user()));

revoke all on table public.reconciliations from public, anon, authenticated, sumdoor_api, sumdoor_service, sumdoor_jobs;
grant select, insert on table public.reconciliations to authenticated;
grant select on table public.reconciliations to sumdoor_service;
