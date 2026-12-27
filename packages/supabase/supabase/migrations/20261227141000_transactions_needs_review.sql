-- stack lane: a
-- Context: Ledger · Block: B08/S5 · Band: 10–17 · Hand-written from schemas/13_transactions_needs_review.sql

alter table public.transactions alter column amount_minor drop not null;
alter table public.transactions
  add constraint transactions_amount_minor_known_check check (amount_minor is not null or status = 'needs_review');

comment on column public.transactions.amount_minor is
  'the amount in minor units of the Account currency; negative is an outflow; null only on a row held for review because its amount could not be given in the Account currency';
comment on column public.transactions.base_amount_minor is
  'the amount in the Base currency at the rate of the Effective date; null while that rate is missing (I10), while the Space has no Base currency or while the amount itself is not known';
comment on column public.transactions.counterparty_name is
  'the raw bank-side name of the other party as the Provider or the imported file delivered it';

create function private.transactions_unknown_amount_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  parent_id uuid;
  amount_unknown boolean;
begin
  if tg_table_name = 'transactions' then
    parent_id := new.id;
  else
    parent_id := new.transaction_id;
  end if;

  select t.amount_minor is null
  into amount_unknown
  from public.transactions t
  where t.space_id = new.space_id and t.id = parent_id
  for no key update;

  if amount_unknown and exists (
    select 1 from public.transaction_splits s
    where s.space_id = new.space_id and s.transaction_id = parent_id
  ) then
    raise exception 'transactions: a Transaction with no known amount_minor holds no Split'
      using errcode = '23514';
  end if;

  return null;
end;
$$;

comment on function private.transactions_unknown_amount_guard() is
  'DEFERRABLE INITIALLY DEFERRED constraint trigger on public.transactions and public.transaction_splits: refuses a Split under a Transaction whose amount_minor is null (23514; I1).';

revoke all on function private.transactions_unknown_amount_guard() from public;

create constraint trigger transactions_unknown_amount_guard
  after insert or update of id, space_id, amount_minor on public.transactions
  deferrable initially deferred
  for each row when (new.amount_minor is null)
  execute function private.transactions_unknown_amount_guard();

create constraint trigger transaction_splits_unknown_amount_guard
  after insert or update of transaction_id, space_id on public.transaction_splits
  deferrable initially deferred
  for each row execute function private.transactions_unknown_amount_guard();
