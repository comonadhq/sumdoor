-- Context: Ledger · Block: B07/S8 · Band: 10–17
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;

select plan(24);

create temporary table persona on commit drop as
  select v.who, s.id as space_id,
         json_build_object('sub', s.owner_id, 'role', 'authenticated', 'aal', 'aal1')::text as claims
  from (values
    ('owner', '00000000-0000-4000-8000-000000000001'::uuid),
    ('other', '00000000-0000-4000-8000-000000000002'::uuid)
  ) v (who, user_id)
  join public.spaces s on (s.owner_id = v.user_id);

create temporary view seeded_accounts as
  select p.who, a.* from public.accounts a join persona p on (p.space_id = a.space_id)
  where a.id::text like '00000000-0000-4000-8002-%';
create temporary view seeded_transactions as
  select p.who, t.* from public.transactions t join persona p on (p.space_id = t.space_id)
  where t.id::text like '00000000-0000-4000-8003-%';

create function pg_temp.rows_read() returns table (tbl text, who text, total bigint)
language sql as $$
  select r.tbl, p.who, count(*)
  from (
    select 'wallets' as tbl, space_id from public.wallets
    union all select 'accounts', space_id from public.accounts
    union all select 'transactions', space_id from public.transactions
    union all select 'transaction_splits', space_id from public.transaction_splits
    union all select 'tags', space_id from public.tags
    union all select 'transaction_tags', space_id from public.transaction_tags
  ) r
  join persona p on (p.space_id = r.space_id)
  group by r.tbl, p.who
$$;
create temporary table stored on commit drop as select * from pg_temp.rows_read();
grant select on persona, stored to authenticated;
grant execute on function pg_temp.rows_read() to authenticated;

select set_eq(
  $$ select a.currency::text from public.accounts a join persona p on (p.space_id = a.space_id) where p.who = 'owner' $$,
  $$ values ('GBP'), ('EUR'), ('USD') $$,
  'the owner holds Accounts in exactly GBP, EUR and USD'
);
select bag_eq(
  $$ select kind, currency::text, wallet_id is not null from seeded_accounts where who = 'owner' $$,
  $$ values ('checking', 'GBP', false), ('credit_card', 'GBP', false),
            ('ewallet', 'GBP', true), ('ewallet', 'EUR', true), ('ewallet', 'USD', true),
            ('checking', 'EUR', false), ('checking', 'USD', false) $$,
  'the owner is seeded a checking and a credit_card in GBP, three ewallet Accounts in a Wallet, and a checking in EUR and in USD'
);
select results_eq(
  $$ select count(distinct a.wallet_id)::int, count(distinct a.currency)::int, count(*)::int
     from seeded_accounts a join public.wallets w on (w.space_id = a.space_id and w.id = a.wallet_id)
     where w.institution_id is null $$,
  $$ values (1, 3, 3) $$,
  'one Wallet, with no Institution, groups three sibling Accounts in three currencies'
);
select results_eq(
  $$ select kind, currency::text, current_minor > 0 from seeded_accounts
     where who = 'owner' and classification = 'liability' $$,
  $$ values ('credit_card', 'GBP', true) $$,
  'I7_balance_roll_forward: the one liability Account of the owner stores what is owed as a positive current_minor'
);
select is_empty(
  $$ select id from seeded_accounts where (classification = 'liability') <> (kind = 'credit_card') $$,
  'only the credit_card Accounts are liabilities'
);
select results_eq(
  $$ select who, count(*)::int from seeded_accounts where manual and connection_id is null group by who order by who $$,
  $$ values ('other', 3), ('owner', 7) $$,
  'every seeded Account is manual and names no Connection: three of the other User and seven of the owner'
);
select set_eq(
  $$ select history_complete_from from seeded_accounts $$,
  $$ values (date '2025-11-01') $$,
  'history_complete_from of every seeded Account is the first seeded day'
);
select is(
  (select min(effective_date) from seeded_transactions), date '2025-11-01',
  'the first seeded Transaction falls on the first seeded day'
);

select results_eq(
  $$ select a.id, count(distinct date_trunc('month', t.effective_date))::int,
            min(date_trunc('month', t.effective_date))::date, max(date_trunc('month', t.effective_date))::date
     from seeded_accounts a join seeded_transactions t on (t.account_id = a.id)
     where a.who = 'owner' group by a.id order by a.id $$,
  $$ select id, 12, date '2025-11-01', date '2026-10-01' from seeded_accounts where who = 'owner' order by id $$,
  'every Account of the owner has Transactions in each of the twelve months 2025-11 to 2026-10 [control:B07-S8-LEDGER-SEED]'
);
select results_eq(
  $$ select a.id, count(t.id) > 0 from seeded_accounts a left join seeded_transactions t on (t.account_id = a.id)
     where a.who = 'other' group by a.id order by a.id $$,
  $$ select id, true from seeded_accounts where who = 'other' order by id $$,
  'each of the three Accounts of the other User has a Transaction'
);
select results_eq(
  $$ select count(*) > 0, bool_and(manual), bool_or(synthetic) from seeded_transactions $$,
  $$ values (true, true, false) $$,
  'every seeded Transaction is manual and none is synthetic'
);
select is_empty(
  $$ select id from seeded_transactions
     where provider_txn_id is not null or provider_bank_ref is not null or pending_provider_id is not null
        or import_batch_id is not null $$,
  'no seeded Transaction carries a Provider id or an Import batch'
);
select is_empty(
  $$ select t.id from seeded_transactions t join seeded_accounts a on (a.id = t.account_id)
     where a.classification = 'liability' and t.amount_minor >= 0 $$,
  'no inflow lands on a liability Account'
);

select results_eq(
  $$ select v.date, v.currency::text, v.kind, v.value_minor
     from public.valuations v join seeded_accounts a on (a.space_id = v.space_id and a.id = v.account_id) $$,
  $$ select a.history_complete_from, a.currency::text, 'opening_anchor',
            (a.current_minor - sum(t.amount_minor))::bigint
     from seeded_accounts a
     join seeded_transactions t on (t.account_id = a.id and t.effective_date > a.history_complete_from)
     where a.who = 'owner' and a.kind = 'checking' and a.currency = 'EUR'
     group by a.history_complete_from, a.currency, a.current_minor $$,
  'I7_balance_roll_forward: the one seeded Valuation is the current balance less each later flow of its Account'
);

select results_eq(
  $$ select a.id, count(*)::int, min(b.date), max(b.date),
            max(b.balance_minor) filter (where b.date = date '2026-10-31')
     from public.account_balances_daily b
     join seeded_accounts a on (a.space_id = b.space_id and a.id = b.account_id)
     group by a.id order by a.id $$,
  $$ select id, 365, history_complete_from, date '2026-10-31', current_minor from seeded_accounts order by id $$,
  'I7_balance_roll_forward: each seeded Account holds a Daily balance for each day of its history, and the last one is its current balance'
);
select is_empty(
  $$ select d.id, d.date
     from (
       select a.id, a.classification, b.date, b.balance_minor,
              lag(b.balance_minor) over (partition by a.id order by b.date) as day_before
       from public.account_balances_daily b
       join seeded_accounts a on (a.space_id = b.space_id and a.id = b.account_id)
     ) d
     left join seeded_transactions t on (t.account_id = d.id and t.effective_date = d.date)
     where d.day_before is not null
     group by d.id, d.classification, d.date, d.balance_minor, d.day_before
     having d.balance_minor - d.day_before
       <> case when d.classification = 'liability' then -1 else 1 end * coalesce(sum(t.amount_minor), 0) $$,
  'I7_balance_roll_forward: each seeded Daily balance is the one of the day before and the flows of its day, subtracted for a liability [control:B08-S3-SEED-ROLL]'
);

select results_eq(
  $$ select t.amount_minor, count(*)::int, sum(s.amount_minor)::bigint, bool_and(s.currency = t.currency)
     from seeded_transactions t join public.transaction_splits s on (s.space_id = t.space_id and s.transaction_id = t.id)
     group by t.id, t.amount_minor $$,
  $$ values (-18450::bigint, 2, -18450::bigint, true) $$,
  'I1_splits_sum_to_parent: one seeded Transaction carries two Splits that sum to it in its currency'
);
select results_eq(
  $$ select g.name, count(t.id) > 0
     from public.tags g
     join persona p on (p.space_id = g.space_id and p.who = 'owner')
     left join public.transaction_tags x on (x.space_id = g.space_id and x.tag_id = g.id)
     left join seeded_transactions t on (t.id = x.transaction_id)
     where g.id::text like '00000000-0000-4000-8005-%'
     group by g.id, g.name order by g.name $$,
  $$ values ('Lisbon trip', true), ('Side project', true) $$,
  'two Tags of the owner each mark a Transaction'
);

select set_eq(
  $$ select tbl from stored where who = 'owner' and total > 0 $$,
  $$ values ('wallets'), ('accounts'), ('transactions'), ('transaction_splits'), ('tags'), ('transaction_tags') $$,
  'positive control: the owner has rows to miss in all six seeded tables'
);
select set_has(
  $$ select tbl from stored where who = 'other' and total > 0 $$,
  $$ values ('accounts'), ('transactions') $$,
  'positive control: the other User has Accounts and Transactions to miss'
);

select set_config('request.jwt.claims', (select claims from persona where who = 'owner'), true);
set local role authenticated;
select results_eq(
  $$ select tbl, total from pg_temp.rows_read() where who = 'owner' order by tbl $$,
  $$ select tbl, total from stored where who = 'owner' order by tbl $$,
  'space_isolation_ledger_seed: the owner reads every row of their own Space'
);
select is_empty(
  $$ select tbl, total from pg_temp.rows_read() where who = 'other' $$,
  'space_isolation_ledger_seed: the owner reads no row of the other User'
);
reset role;

select set_config('request.jwt.claims', (select claims from persona where who = 'other'), true);
set local role authenticated;
select results_eq(
  $$ select tbl, total from pg_temp.rows_read() where who = 'other' order by tbl $$,
  $$ select tbl, total from stored where who = 'other' order by tbl $$,
  'space_isolation_ledger_seed: the other User reads every row of their own Space'
);
select is_empty(
  $$ select tbl, total from pg_temp.rows_read() where who = 'owner' $$,
  'space_isolation_ledger_seed: the other User reads no row of the owner [control:B07-S8-SEED-ISOLATION]'
);
reset role;

select * from finish();
rollback;
