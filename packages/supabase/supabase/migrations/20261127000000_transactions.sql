-- stack lane: ops
-- Context: Ledger · Block: B07/S2 · Band: 10–17 · Hand-written from schemas/12_transactions.sql

create table public.transactions (
  id uuid not null default gen_random_uuid(),
  space_id uuid not null,
  account_id uuid not null,
  provider_txn_id text,
  provider_bank_ref text,
  pending_provider_id text,
  fingerprint text,
  booked_date date,
  authorized_date date,
  effective_date date not null generated always as (coalesce(authorized_date, booked_date)) stored,
  amount_minor bigint not null,
  currency char(3) not null,
  base_amount_minor bigint,
  base_currency char(3),
  fx_rate numeric(20,10),
  fx_rate_date date,
  original_amount_minor bigint,
  original_currency char(3),
  status text not null,
  kind text not null default 'standard',
  flow_type text not null default 'uncategorised',
  flow_type_override text,
  category_id uuid,
  raw_description text,
  display_name text,
  counterparty_name text,
  method text,
  mcc text,
  payment_channel text,
  provider_category text,
  provider_mode text,
  provider_merchant_id text,
  country_code char(2),
  country_source text,
  country_confidence smallint,
  lat double precision,
  lon double precision,
  recurring_series_id uuid,
  reconciled_at timestamptz,
  merged_into_id uuid,
  superseded_by_id uuid,
  removed_at timestamptz,
  locked_fields text[] not null default '{}',
  splits_stale boolean not null default false,
  synthetic boolean not null default false,
  notes text,
  manual boolean not null default false,
  import_batch_id uuid,
  constraint transactions_pkey primary key (id),
  constraint transactions_space_id_id_key unique (space_id, id),
  constraint transactions_space_id_fkey foreign key (space_id) references public.spaces (id) on delete cascade,
  constraint transactions_account_currency_fkey foreign key (space_id, account_id, currency) references public.accounts (space_id, id, currency) on delete no action on update no action,
  constraint transactions_currency_fkey foreign key (currency) references public.currencies (code),
  constraint transactions_base_currency_fkey foreign key (base_currency) references public.currencies (code),
  constraint transactions_original_currency_fkey foreign key (original_currency) references public.currencies (code),
  constraint transactions_category_id_fkey foreign key (category_id) references public.categories (id) on delete no action,
  constraint transactions_country_code_fkey foreign key (country_code) references public.countries (code),
  constraint transactions_merged_into_fkey foreign key (space_id, merged_into_id) references public.transactions (space_id, id) on delete no action,
  constraint transactions_superseded_by_fkey foreign key (space_id, superseded_by_id) references public.transactions (space_id, id) on delete no action,
  constraint transactions_currency_known_check check (currency <> 'XXX'),
  constraint transactions_base_currency_known_check check (base_currency <> 'XXX'),
  constraint transactions_original_currency_known_check check (original_currency <> 'XXX'),
  constraint transactions_provider_txn_id_not_blank_check check (
    provider_txn_id is null or btrim(provider_txn_id) <> ''
  ),
  constraint transactions_fingerprint_check check (fingerprint is null or fingerprint ~ '^[0-9a-f]{64}$'),
  constraint transactions_fx_snapshot_check check (
    (base_amount_minor is null and base_currency is null and fx_rate is null and fx_rate_date is null)
    or (base_amount_minor is not null and base_currency is not null and fx_rate is not null and fx_rate_date is not null)
  ),
  constraint transactions_fx_rate_positive_check check (fx_rate > 0 and fx_rate < 'Infinity'::numeric),
  constraint transactions_original_pair_check check ((original_amount_minor is null) = (original_currency is null)),
  constraint transactions_status_check check (status in ('pending', 'posted', 'excluded', 'needs_review')),
  constraint transactions_kind_check check (
    kind in (
      'standard', 'transfer', 'cc_payment', 'cash_advance', 'balance_transfer',
      'loan_payment', 'loan_interest', 'refund', 'adjustment', 'cash_withdrawal'
    )
  ),
  constraint transactions_flow_type_check check (
    flow_type in (
      'income', 'essential_regular', 'discretionary_irregular', 'fees_interest',
      'savings_investment', 'loan_principal', 'refund', 'transfer', 'uncategorised'
    )
  ),
  constraint transactions_flow_type_override_check check (
    flow_type_override in (
      'income', 'essential_regular', 'discretionary_irregular', 'fees_interest',
      'savings_investment', 'loan_principal', 'refund', 'transfer', 'uncategorised'
    )
  ),
  constraint transactions_method_check check (
    method in (
      'payment', 'card_purchase', 'card_atm', 'transfer', 'ach',
      'wire', 'deposit', 'interest', 'fee', 'other', 'unknown'
    )
  ),
  constraint transactions_provider_mode_check check (provider_mode in ('normal', 'fee', 'transfer')),
  constraint transactions_country_source_check check (
    country_source in ('provider_location', 'merchant', 'original_currency', 'mcc')
  ),
  constraint transactions_country_pair_check check ((country_code is null) = (country_source is null)),
  constraint transactions_country_confidence_check check (
    country_confidence is null or (country_code is not null and country_confidence between 0 and 100)
  ),
  constraint transactions_coords_pair_check check ((lat is null) = (lon is null)),
  constraint transactions_lat_check check (lat between -90 and 90),
  constraint transactions_lon_check check (lon between -180 and 180),
  constraint transactions_merged_into_self_check check (merged_into_id <> id),
  constraint transactions_superseded_by_self_check check (superseded_by_id <> id),
  constraint transactions_locked_fields_check check (
    cardinality(locked_fields) = 0
    or (
      array_ndims(locked_fields) = 1
      and array_position(locked_fields, null) is null
    )
  )
);

comment on table public.transactions is
  'Ledger transactions in Account minor units with per-row FX snapshot, generated effective_date and non-destructive hiding (ADR 0003 D1, D4; ADR 0012 D3; ADR 0014 D1, D3, D4, D7). retention: {"rules":[{"keep":"space_life","action":"delete"}],"export":true}';
comment on column public.transactions.id is
  'the Transaction id; the rows that hang off the Transaction reference it, and it breaks ties in the list order';
comment on column public.transactions.space_id is
  'the Space that owns the row; the RLS key';
comment on column public.transactions.account_id is
  'the Account the money moved on; with provider_txn_id the identity of a Provider row (I4)';
comment on column public.transactions.provider_txn_id is
  'the Provider id of the Transaction; null on a row the User, an import or Nech created';
comment on column public.transactions.provider_bank_ref is
  'the reference the bank itself gave the Transaction, where the Institution declares it; dedup tier 1.5';
comment on column public.transactions.pending_provider_id is
  'the Provider id of the pending Transaction this row replaces; it carries the edits of the User from the pending row to the posted one (dedup tier 2)';
comment on column public.transactions.fingerprint is
  'a hash of Account, amount, currency and normalised description; it finds the same Transaction across an import and a sync (dedup tier 4)';
comment on column public.transactions.booked_date is
  'the date the bank booked the Transaction; reconciliation and dedup joins read it';
comment on column public.transactions.authorized_date is
  'the date the payment was authorised, where the Provider gives one; never read directly by a report';
comment on column public.transactions.effective_date is
  'coalesce(authorized_date, booked_date), generated; the one date FX, Budgets, Recurring detection, Sankey periods and month boundaries read';
comment on column public.transactions.amount_minor is
  'the amount in minor units of the Account currency; negative is an outflow';
comment on column public.transactions.currency is
  'the currency of amount_minor, always the Account currency (I12)';
comment on column public.transactions.base_amount_minor is
  'the amount in the Base currency at the rate of the Effective date; null while that rate is missing (I10)';
comment on column public.transactions.base_currency is
  'the Base currency base_amount_minor was converted into';
comment on column public.transactions.fx_rate is
  'the rate the snapshot used';
comment on column public.transactions.fx_rate_date is
  'the date of the rate the snapshot used';
comment on column public.transactions.original_amount_minor is
  'the amount in the foreign currency the payment was made in, as the Provider reports it; kept to show the card-side amount and to compute the implied fee against the mid rate';
comment on column public.transactions.original_currency is
  'the currency of original_amount_minor';
comment on column public.transactions.status is
  'where the row is in its life: pending or posted as the Provider reports; left out of every report and Envelope by the User, who still sees the row in the list, or by Nech when the window of a pending row closes with no successor, where removed_at takes the row out of the list as well; or held for review because its amount could not be reconciled to the Account currency';
comment on column public.transactions.kind is
  'the structural nature of the row; Transfer kinds never count as spend or income (I3)';
comment on column public.transactions.flow_type is
  'the Sankey band the Flow type precedence derived for the row';
comment on column public.transactions.flow_type_override is
  'the Flow type the User chose for this row; it ends the precedence';
comment on column public.transactions.category_id is
  'the Category of the row in the Category tree';
comment on column public.transactions.raw_description is
  'the description as the Provider or the imported file delivered it; search and the fingerprint read it';
comment on column public.transactions.display_name is
  'the Nice name shown for the row: the canonical name of its Merchant, the override of the Space or the edit of the User; null until one of them sets it, and a reader then shows raw_description';
comment on column public.transactions.counterparty_name is
  'the raw bank-side name of the other party as the Provider delivered it';
comment on column public.transactions.method is
  'how the money moved, normalised by each adapter; ATM and transfer methods are hints for the Kind';
comment on column public.transactions.mcc is
  'the merchant category code the Provider reports; the last step of the country precedence';
comment on column public.transactions.payment_channel is
  'the payment channel the Provider reports for the row; the pending-link rule reads it to admit a larger posted amount on a card-present purchase';
comment on column public.transactions.provider_category is
  'the Provider category of the row; a fee signal for the Flow type and a late hint for the Category';
comment on column public.transactions.provider_mode is
  'the mode the Provider gives the row: normal, fee or transfer; a fee signal for the Flow type and a hint for Transfer detection';
comment on column public.transactions.provider_merchant_id is
  'the id the Provider gives the merchant of this row, where it gives one; the first step of the Resolution chain reads it';
comment on column public.transactions.country_code is
  'the country the Transaction took place in, as the country precedence resolved it; Trips read it';
comment on column public.transactions.country_source is
  'the step of the country precedence that gave country_code';
comment on column public.transactions.country_confidence is
  'how confident that step was';
comment on column public.transactions.lat is
  'the latitude the Provider located the Transaction at; the first step of the country precedence';
comment on column public.transactions.lon is
  'the longitude the Provider located the Transaction at';
comment on column public.transactions.recurring_series_id is
  'the Recurring series the row belongs to';
comment on column public.transactions.reconciled_at is
  'when a Reconciliation marked the row as agreed with a statement';
comment on column public.transactions.merged_into_id is
  'the canonical Transaction this duplicate was merged into; the row is hidden and never deleted (I14)';
comment on column public.transactions.superseded_by_id is
  'the posted Transaction that replaced this pending row; the row is hidden and never deleted (I4)';
comment on column public.transactions.removed_at is
  'when the row was taken out of the ledger with no row replacing it; a row with it set is absent from every list, search and report and is never deleted, and clearing it puts the row back as it was';
comment on column public.transactions.locked_fields is
  'the columns the User edited; sync, enrichment, Rules and merge never overwrite them (I5)';
comment on column public.transactions.splits_stale is
  'true when the amount changed between the pending and the posted row; the row waits in the review queue and is not merged automatically (I1)';
comment on column public.transactions.synthetic is
  'true for a row Nech created (a one-sided Transfer mirror, a loan interest accrual); it counts in reports and never in Provider reconciliation or dedup tiers 1 to 4';
comment on column public.transactions.notes is
  'the note the User wrote on the Transaction';
comment on column public.transactions.manual is
  'true when the User added the Transaction by hand';
comment on column public.transactions.import_batch_id is
  'the Import batch that brought the row in; undo and rollup rebuilds key on it';

alter table public.transactions enable row level security;
alter table public.transactions force row level security;

create policy transactions_select_own on public.transactions
  for select to authenticated
  using (space_id in (select private.space_ids_for_user()));
create policy transactions_insert_own on public.transactions
  for insert to authenticated
  with check (space_id in (select private.space_ids_for_user()));
create policy transactions_update_own on public.transactions
  for update to authenticated
  using (space_id in (select private.space_ids_for_user()))
  with check (space_id in (select private.space_ids_for_user()));

revoke all on table public.transactions from public, anon;
grant select, insert, update on table public.transactions to authenticated;
grant select, insert, update, delete on table public.transactions to nech_service, nech_jobs;

create function private.transactions_category_lineage()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_space uuid;
begin
  if tg_table_name = 'categories' then
    if new.space_id is not null and new.space_id is distinct from old.space_id and exists (
      select 1 from public.transactions t
      where t.category_id = new.id and t.space_id <> new.space_id
    ) then
      raise exception 'transactions: cannot move Category to another Space while Transactions reference it'
        using errcode = '23514';
    end if;
    return null;
  end if;

  if new.category_id is null then
    return null;
  end if;

  select c.space_id into target_space
  from public.categories c
  where c.id = new.category_id
  for share;

  if found and target_space is not null and target_space <> new.space_id then
    raise exception 'transactions: category_id must reference a global Category or a Category of the same Space'
      using errcode = '23514';
  end if;

  return null;
end;
$$;

comment on function private.transactions_category_lineage() is
  'AFTER INSERT OR UPDATE on public.transactions and AFTER UPDATE OF space_id on public.categories: enforces that category_id references a global Category or one of the same Space (23514).';

revoke all on function private.transactions_category_lineage() from public;

create trigger transactions_category_lineage
  after insert or update of category_id, space_id on public.transactions
  for each row execute function private.transactions_category_lineage();

create trigger categories_transactions_lineage
  after update of space_id on public.categories
  for each row execute function private.transactions_category_lineage();

create trigger transactions_broadcast
  after insert or update or delete on public.transactions
  for each row execute function private.broadcast_space_change();
