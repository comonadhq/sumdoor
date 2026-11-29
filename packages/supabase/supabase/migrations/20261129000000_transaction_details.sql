-- stack lane: ops
-- Context: Ledger · Block: B07/S3 · Band: 10–17 · Hand-written from schemas/13_transaction_details.sql

create table public.transaction_splits (
  id uuid not null default gen_random_uuid(),
  space_id uuid not null,
  transaction_id uuid not null,
  amount_minor bigint not null,
  currency char(3) not null,
  category_id uuid,
  flow_type text,
  note text,
  constraint transaction_splits_pkey primary key (id),
  constraint transaction_splits_space_id_id_key unique (space_id, id),
  constraint transaction_splits_space_id_fkey foreign key (space_id) references public.spaces (id) on delete cascade,
  constraint transaction_splits_transaction_fkey foreign key (space_id, transaction_id) references public.transactions (space_id, id) on delete no action on update no action,
  constraint transaction_splits_currency_fkey foreign key (currency) references public.currencies (code),
  constraint transaction_splits_category_id_fkey foreign key (category_id) references public.categories (id) on delete no action,
  constraint transaction_splits_currency_known_check check (currency <> 'XXX'),
  constraint transaction_splits_flow_type_check check (
    flow_type in (
      'income', 'essential_regular', 'discretionary_irregular', 'fees_interest',
      'savings_investment', 'loan_principal', 'refund', 'transfer', 'uncategorised'
    )
  )
);

create index transaction_splits_space_transaction_idx on public.transaction_splits (space_id, transaction_id);
create index transaction_splits_category_id_idx on public.transaction_splits (category_id);

comment on table public.transaction_splits is
  'Split lines dividing a Transaction across Categories, constrained at commit to sum to the parent amount in the parent currency (I1; ADR 0003 D2). retention: {"rules":[{"keep":"space_life","action":"delete"}],"export":true}';
comment on column public.transaction_splits.id is
  'the Split id; Envelope activity and the budgetRows read contract name it';
comment on column public.transaction_splits.space_id is
  'the Space that owns the row; the RLS key';
comment on column public.transaction_splits.transaction_id is
  'the Transaction the Split divides';
comment on column public.transaction_splits.amount_minor is
  'the part of the parent amount this Split carries, in minor units of the Account currency; the parts sum to the parent (I1)';
comment on column public.transaction_splits.currency is
  'the currency of amount_minor, the Account currency';
comment on column public.transaction_splits.category_id is
  'the Category this part of the Transaction belongs to';
comment on column public.transaction_splits.flow_type is
  'the Flow type of this part';
comment on column public.transaction_splits.note is
  'the note the User wrote on the Split';

alter table public.transaction_splits enable row level security;
alter table public.transaction_splits force row level security;

create policy transaction_splits_select_own on public.transaction_splits
  for select to authenticated
  using (space_id in (select private.space_ids_for_user()));
create policy transaction_splits_insert_own on public.transaction_splits
  for insert to authenticated
  with check (space_id in (select private.space_ids_for_user()));
create policy transaction_splits_update_own on public.transaction_splits
  for update to authenticated
  using (space_id in (select private.space_ids_for_user()))
  with check (space_id in (select private.space_ids_for_user()));
create policy transaction_splits_delete_own on public.transaction_splits
  for delete to authenticated
  using (space_id in (select private.space_ids_for_user()));

revoke all on table public.transaction_splits from public, anon;
grant select, insert, update, delete on table public.transaction_splits to authenticated, nech_service, nech_jobs;

create function private.transaction_splits_sum_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  space_ids uuid[];
  txn_ids uuid[];
  idx integer;
  check_space_id uuid;
  check_txn_id uuid;
  parent_amount bigint;
  parent_currency char(3);
  split_count bigint;
  split_sum numeric;
  has_wrong_currency boolean;
begin
  if tg_table_name = 'transactions' then
    space_ids := array[new.space_id];
    txn_ids := array[new.id];
  elsif tg_op = 'INSERT' then
    space_ids := array[new.space_id];
    txn_ids := array[new.transaction_id];
  elsif tg_op = 'DELETE' then
    space_ids := array[old.space_id];
    txn_ids := array[old.transaction_id];
  elsif old.space_id = new.space_id and old.transaction_id = new.transaction_id then
    space_ids := array[new.space_id];
    txn_ids := array[new.transaction_id];
  else
    space_ids := array[old.space_id, new.space_id];
    txn_ids := array[old.transaction_id, new.transaction_id];
  end if;

  for idx in 1 .. cardinality(txn_ids) loop
    check_space_id := space_ids[idx];
    check_txn_id := txn_ids[idx];

    select t.amount_minor, t.currency
    into parent_amount, parent_currency
    from public.transactions t
    where t.space_id = check_space_id and t.id = check_txn_id
    for update;

    if not found then
      continue;
    end if;

    select count(*), sum(s.amount_minor), bool_or(s.currency <> parent_currency)
    into split_count, split_sum, has_wrong_currency
    from public.transaction_splits s
    where s.space_id = check_space_id and s.transaction_id = check_txn_id;

    if split_count = 0 then
      continue;
    end if;

    if has_wrong_currency then
      raise exception 'transaction_splits: split currency must match its Transaction currency'
        using errcode = '23514';
    end if;

    if split_sum <> parent_amount::numeric then
      raise exception 'transaction_splits: splits must sum to Transaction amount_minor'
        using errcode = '23514';
    end if;
  end loop;

  return null;
end;
$$;

comment on function private.transaction_splits_sum_guard() is
  'DEFERRABLE INITIALLY DEFERRED constraint trigger on public.transaction_splits and public.transactions: enforces I1 (splits sum to parent amount_minor) and I12 (each split matches parent currency), raising 23514.';

revoke all on function private.transaction_splits_sum_guard() from public;

create constraint trigger transaction_splits_sum_guard
  after insert or update or delete on public.transaction_splits
  deferrable initially deferred
  for each row execute function private.transaction_splits_sum_guard();

create constraint trigger transactions_splits_sum_guard
  after update of amount_minor, currency, account_id on public.transactions
  deferrable initially deferred
  for each row execute function private.transaction_splits_sum_guard();

create function private.transaction_splits_category_lineage()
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
      select 1 from public.transaction_splits s
      where s.category_id = new.id and s.space_id <> new.space_id
    ) then
      raise exception 'transaction_splits: cannot move Category to another Space while Splits reference it'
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
    raise exception 'transaction_splits: category_id must reference a global Category or a Category of the same Space'
      using errcode = '23514';
  end if;

  return null;
end;
$$;

comment on function private.transaction_splits_category_lineage() is
  'AFTER INSERT OR UPDATE on public.transaction_splits and AFTER UPDATE OF space_id on public.categories: enforces that category_id references a global Category or one of the same Space (23514).';

revoke all on function private.transaction_splits_category_lineage() from public;

create trigger transaction_splits_category_lineage
  after insert or update of category_id, space_id on public.transaction_splits
  for each row execute function private.transaction_splits_category_lineage();

create trigger categories_transaction_splits_lineage
  after update of space_id on public.categories
  for each row execute function private.transaction_splits_category_lineage();

create trigger transaction_splits_broadcast
  after insert or update or delete on public.transaction_splits
  for each row execute function private.broadcast_space_change();

create table public.tags (
  id uuid not null default gen_random_uuid(),
  space_id uuid not null,
  name text not null,
  constraint tags_pkey primary key (id),
  constraint tags_space_id_id_key unique (space_id, id),
  constraint tags_space_id_fkey foreign key (space_id) references public.spaces (id) on delete cascade,
  constraint tags_name_not_blank_check check (name ~ '\S')
);

create unique index tags_space_name_unique_idx on public.tags (space_id, lower(btrim(name)));

comment on table public.tags is
  'Free markers on Transactions, unique per Space trimmed and lower-cased. retention: {"rules":[{"keep":"space_life","action":"delete"}],"export":true}';
comment on column public.tags.id is
  'the Tag id that transaction_tags references';
comment on column public.tags.space_id is
  'the Space that owns the row; the RLS key';
comment on column public.tags.name is
  'the name of the Tag';

alter table public.tags enable row level security;
alter table public.tags force row level security;

create policy tags_select_own on public.tags
  for select to authenticated
  using (space_id in (select private.space_ids_for_user()));
create policy tags_insert_own on public.tags
  for insert to authenticated
  with check (space_id in (select private.space_ids_for_user()));
create policy tags_update_own on public.tags
  for update to authenticated
  using (space_id in (select private.space_ids_for_user()))
  with check (space_id in (select private.space_ids_for_user()));
create policy tags_delete_own on public.tags
  for delete to authenticated
  using (space_id in (select private.space_ids_for_user()));

revoke all on table public.tags from public, anon;
grant select, insert, update, delete on table public.tags to authenticated, nech_service, nech_jobs;

create trigger tags_broadcast
  after insert or update or delete on public.tags
  for each row execute function private.broadcast_space_change();

create table public.transaction_tags (
  space_id uuid not null,
  transaction_id uuid not null,
  tag_id uuid not null,
  constraint transaction_tags_pkey primary key (space_id, transaction_id, tag_id),
  constraint transaction_tags_space_id_fkey foreign key (space_id) references public.spaces (id) on delete cascade,
  constraint transaction_tags_transaction_fkey foreign key (space_id, transaction_id) references public.transactions (space_id, id) on delete no action on update no action,
  constraint transaction_tags_tag_fkey foreign key (space_id, tag_id) references public.tags (space_id, id) on delete no action on update no action
);

create index transaction_tags_space_tag_idx on public.transaction_tags (space_id, tag_id);

comment on table public.transaction_tags is
  'Join table attaching Tags to Transactions within one Space. retention: {"rules":[{"keep":"space_life","action":"delete"}],"export":true}';
comment on column public.transaction_tags.space_id is
  'the Space that owns the row; the RLS key';
comment on column public.transaction_tags.transaction_id is
  'the tagged Transaction';
comment on column public.transaction_tags.tag_id is
  'the Tag on it';

alter table public.transaction_tags enable row level security;
alter table public.transaction_tags force row level security;

create policy transaction_tags_select_own on public.transaction_tags
  for select to authenticated
  using (space_id in (select private.space_ids_for_user()));
create policy transaction_tags_insert_own on public.transaction_tags
  for insert to authenticated
  with check (space_id in (select private.space_ids_for_user()));
create policy transaction_tags_update_own on public.transaction_tags
  for update to authenticated
  using (space_id in (select private.space_ids_for_user()))
  with check (space_id in (select private.space_ids_for_user()));
create policy transaction_tags_delete_own on public.transaction_tags
  for delete to authenticated
  using (space_id in (select private.space_ids_for_user()));

revoke all on table public.transaction_tags from public, anon;
grant select, insert, update, delete on table public.transaction_tags to authenticated, nech_service, nech_jobs;

create trigger transaction_tags_broadcast
  after insert or update or delete on public.transaction_tags
  for each row execute function private.broadcast_space_change();

create table public.attachments (
  id uuid not null default gen_random_uuid(),
  space_id uuid not null,
  transaction_id uuid not null,
  path text not null,
  kind text not null,
  extracted jsonb,
  line_items jsonb,
  constraint attachments_pkey primary key (id),
  constraint attachments_space_id_id_key unique (space_id, id),
  constraint attachments_space_id_fkey foreign key (space_id) references public.spaces (id) on delete cascade,
  constraint attachments_transaction_fkey foreign key (space_id, transaction_id) references public.transactions (space_id, id) on delete no action on update no action,
  constraint attachments_path_not_blank_check check (path ~ '\S'),
  constraint attachments_kind_check check (kind in ('receipt', 'invoice', 'statement'))
);

create index attachments_space_transaction_idx on public.attachments (space_id, transaction_id);

comment on table public.attachments is
  'Files attached to Transactions in the private vault bucket with optional extracted data (ADR 0022 D2, D3). retention: {"rules":[{"keep":"space_life","action":"delete","objects":"path"}],"export":true}';
comment on column public.attachments.id is
  'the Attachment id; a confirmed match names it';
comment on column public.attachments.space_id is
  'the Space that owns the row; the RLS key';
comment on column public.attachments.transaction_id is
  'the Transaction the file is attached to';
comment on column public.attachments.path is
  'the Vault path of the file';
comment on column public.attachments.kind is
  'what the file is: a receipt, an invoice or a statement';
comment on column public.attachments.extracted is
  'the fields extraction read from the file';
comment on column public.attachments.line_items is
  'the line items extraction read from the file';

alter table public.attachments enable row level security;
alter table public.attachments force row level security;

create policy attachments_select_own on public.attachments
  for select to authenticated
  using (space_id in (select private.space_ids_for_user()));
create policy attachments_insert_own on public.attachments
  for insert to authenticated
  with check (space_id in (select private.space_ids_for_user()));
create policy attachments_update_own on public.attachments
  for update to authenticated
  using (space_id in (select private.space_ids_for_user()))
  with check (space_id in (select private.space_ids_for_user()));
create policy attachments_delete_own on public.attachments
  for delete to authenticated
  using (space_id in (select private.space_ids_for_user()));

revoke all on table public.attachments from public, anon;
grant select, insert, update, delete on table public.attachments to authenticated, nech_service, nech_jobs;

create trigger attachments_broadcast
  after insert or update or delete on public.attachments
  for each row execute function private.broadcast_space_change();
