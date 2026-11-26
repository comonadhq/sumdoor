-- stack lane: ops
-- Context: Ledger · Block: B07/S1 · Band: 10–17 · Hand-written from schemas/10_accounts.sql

create table public.wallets (
  id uuid not null default gen_random_uuid(),
  space_id uuid not null,
  name text not null,
  institution_id uuid,
  constraint wallets_pkey primary key (id),
  constraint wallets_space_id_id_key unique (space_id, id),
  constraint wallets_space_id_fkey foreign key (space_id) references public.spaces (id) on delete cascade,
  constraint wallets_name_check check (btrim(name) <> '')
);

comment on table public.wallets is
  'Display grouping of sibling Accounts; never holds a balance (D3, D45). retention: {"rules":[{"keep":"space_life","action":"delete"}],"export":true}';
comment on column public.wallets.id is
  'the Wallet id that accounts.wallet_id references';
comment on column public.wallets.space_id is
  'the Space that owns the row; the RLS key';
comment on column public.wallets.name is
  'the name the User sees for the group of sibling Accounts';
comment on column public.wallets.institution_id is
  'the Institution whose sibling Accounts the Wallet groups; null while none is set';

alter table public.wallets enable row level security;
alter table public.wallets force row level security;

create policy wallets_select_own on public.wallets
  for select to authenticated
  using (space_id in (select private.space_ids_for_user()));
create policy wallets_insert_own on public.wallets
  for insert to authenticated
  with check (space_id in (select private.space_ids_for_user()));
create policy wallets_update_own on public.wallets
  for update to authenticated
  using (space_id in (select private.space_ids_for_user()))
  with check (space_id in (select private.space_ids_for_user()));
create policy wallets_delete_own on public.wallets
  for delete to authenticated
  using (space_id in (select private.space_ids_for_user()));

revoke all on table public.wallets from public, anon;
grant select, insert, update, delete on table public.wallets to authenticated, nech_service, nech_jobs;

create trigger wallets_broadcast
  after insert or update or delete on public.wallets
  for each row execute function private.broadcast_space_change();

create table public.accounts (
  id uuid not null default gen_random_uuid(),
  space_id uuid not null,
  connection_id uuid,
  wallet_id uuid,
  provider_account_id text,
  persistent_account_id text,
  mask text,
  name text not null,
  kind text not null,
  classification text not null,
  currency char(3) not null,
  current_minor bigint,
  available_minor bigint,
  credit_limit_minor bigint,
  cost_basis_method text,
  enabled boolean not null default true,
  manual boolean not null default false,
  opened_at date,
  sync_from_date date,
  history_complete_from date,
  constraint accounts_pkey primary key (id),
  constraint accounts_space_id_id_key unique (space_id, id),
  constraint accounts_space_id_id_currency_key unique (space_id, id, currency),
  constraint accounts_space_id_fkey foreign key (space_id) references public.spaces (id) on delete cascade,
  constraint accounts_wallet_fkey foreign key (space_id, wallet_id) references public.wallets (space_id, id) on delete no action,
  constraint accounts_currency_fkey foreign key (currency) references public.currencies (code),
  constraint accounts_name_check check (btrim(name) <> ''),
  constraint accounts_kind_check check (
    kind in (
      'checking', 'savings', 'credit_card', 'loan', 'mortgage', 'investment',
      'crypto', 'ewallet', 'cash', 'property', 'vehicle', 'pension', 'other'
    )
  ),
  constraint accounts_classification_check check (classification in ('asset', 'liability')),
  constraint accounts_cost_basis_method_check check (
    cost_basis_method in ('section_104', 'fifo', 'average', 'specific_id')
  )
);

create index accounts_space_id_wallet_id_idx on public.accounts (space_id, wallet_id);

comment on table public.accounts is
  'Financial accounts owned by a Space; stable identity across relinks and immutable currency once set (ADR 0014 D1, ADR 0003 D1, I12). retention: {"rules":[{"keep":"space_life","action":"delete"}],"export":true}';
comment on column public.accounts.id is
  'the Account id that the rows of the Account reference';
comment on column public.accounts.space_id is
  'the Space that owns the row; the RLS key';
comment on column public.accounts.connection_id is
  'the Connection that feeds the Account; null when none does';
comment on column public.accounts.wallet_id is
  'the Wallet that groups the Account with its sibling Accounts for display';
comment on column public.accounts.provider_account_id is
  'the Provider id of the account; it can change on a Relink, so it never defines the Account';
comment on column public.accounts.persistent_account_id is
  'the stable account id a Provider gives where it has one; the first identity tier across a Relink';
comment on column public.accounts.mask is
  'the masked account number, as the Provider reports it or as the adapter cuts it from a whole number; part of the second identity tier; a whole account number is never stored';
comment on column public.accounts.name is
  'the name of the Account; with currency and kind the last identity tier within an Institution';
comment on column public.accounts.kind is
  'what the Account is; net worth groups by it when no Wrapper is set, and only some kinds can back a Budget';
comment on column public.accounts.classification is
  'asset or liability; a liability balance is stored positive = owed and its flows count with factor -1 (I7)';
comment on column public.accounts.currency is
  'the one currency of the Account; XXX until the Provider reports it; it changes only from XXX, once (I12)';
comment on column public.accounts.current_minor is
  'the current balance of the Account in its currency, as last reported or anchored; null while none is known';
comment on column public.accounts.available_minor is
  'the available balance in the Account currency, where the Provider reports one';
comment on column public.accounts.credit_limit_minor is
  'the credit limit in the Account currency, where the Provider reports one';
comment on column public.accounts.cost_basis_method is
  'the cost-basis method the User chose for this Account; null by default and valid only where a cost_basis_rules row with scope account allows it (DZ-80)';
comment on column public.accounts.enabled is
  'whether the Account is in use: a disconnect sets it false and keeps the history, and an Account with it false is left out of live totals';
comment on column public.accounts.manual is
  'true for an Account the User keeps by hand; a sync never reads it';
comment on column public.accounts.opened_at is
  'when the Account was opened; for a manual Account it can set history_complete_from';
comment on column public.accounts.sync_from_date is
  'the per-Account cutover date a Connection syncs from, so the first sync never doubles imported history (I18)';
comment on column public.accounts.history_complete_from is
  'the earliest date for which balances and Transactions are complete; earlier periods are not available, never 0';

alter table public.accounts enable row level security;
alter table public.accounts force row level security;

create policy accounts_select_own on public.accounts
  for select to authenticated
  using (space_id in (select private.space_ids_for_user()));
create policy accounts_insert_own on public.accounts
  for insert to authenticated
  with check (space_id in (select private.space_ids_for_user()));
create policy accounts_update_own on public.accounts
  for update to authenticated
  using (space_id in (select private.space_ids_for_user()))
  with check (space_id in (select private.space_ids_for_user()));
create policy accounts_delete_own on public.accounts
  for delete to authenticated
  using (space_id in (select private.space_ids_for_user()));

revoke all on table public.accounts from public, anon;
grant select, insert, update, delete on table public.accounts to authenticated, nech_service, nech_jobs;

create function private.accounts_currency_fixed()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.currency is distinct from old.currency and old.currency <> 'XXX' then
    raise exception 'accounts.currency is immutable once set (only XXX may change once)'
      using errcode = '23514';
  end if;
  return new;
end;
$$;

comment on function private.accounts_currency_fixed() is
  'BEFORE UPDATE OF currency on public.accounts: refuses any change of currency whose old value is not XXX (23514; I12).';

revoke all on function private.accounts_currency_fixed() from public;

create trigger accounts_currency_fixed
  before update of currency on public.accounts
  for each row execute function private.accounts_currency_fixed();

create trigger accounts_broadcast
  after insert or update or delete on public.accounts
  for each row execute function private.broadcast_space_change();

create table private.account_identifiers (
  account_id uuid not null,
  space_id uuid not null,
  iban_enc bytea,
  sort_code_enc bytea,
  key_version integer not null,
  constraint account_identifiers_pkey primary key (account_id),
  constraint account_identifiers_space_id_fkey foreign key (space_id) references public.spaces (id) on delete cascade,
  constraint account_identifiers_account_fkey foreign key (space_id, account_id) references public.accounts (space_id, id) on delete cascade,
  constraint account_identifiers_value_check check (iban_enc is not null or sort_code_enc is not null),
  constraint account_identifiers_key_version_check check (key_version > 0)
);

create index account_identifiers_space_id_idx on private.account_identifiers (space_id);

comment on table private.account_identifiers is
  'Encrypted Account IBAN and sort code under AES-256-GCM with NECH_ENCRYPTION_KEY (ADR 0022 D9); decrypted only in the Fly API on a service rung. retention: {"rules":[{"keep":"space_life","action":"delete"}],"export":true}';
comment on column private.account_identifiers.account_id is
  'the Account the identifiers belong to; the key of the row and part of the AAD of each value';
comment on column private.account_identifiers.space_id is
  'the Space that owns the row; the row leaves with the Space';
comment on column private.account_identifiers.iban_enc is
  'the IBAN of the Account as ciphertext (IV, ciphertext and tag); with the mask the second identity tier across a Relink, and a hint when Transfers are detected';
comment on column private.account_identifiers.sort_code_enc is
  'the sort code of the Account as ciphertext (IV, ciphertext and tag); with the mask the second identity tier across a Relink, and a hint when Transfers are detected';
comment on column private.account_identifiers.key_version is
  'the version of NECH_ENCRYPTION_KEY that encrypted the values; part of the AAD, and how the yearly rotation finds the rows to re-encrypt';

alter table private.account_identifiers enable row level security;
alter table private.account_identifiers force row level security;

create policy account_identifiers_require_aal2 on private.account_identifiers
  as restrictive for all to authenticated
  using (private.is_aal2())
  with check (private.is_aal2());

revoke all on table private.account_identifiers from public, anon, authenticated, nech_jobs;
grant select, insert, update, delete on table private.account_identifiers to nech_service;
