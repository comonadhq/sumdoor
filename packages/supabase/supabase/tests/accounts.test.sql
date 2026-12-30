-- Context: Ledger · Block: B07/S1 · Band: 10–17
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
grant usage on schema extensions to sumdoor_api;
grant sumdoor_api, sumdoor_service, sumdoor_jobs to postgres with set true, inherit false;

select plan(61);

select has_table('public', 'accounts', 'public.accounts exists');
select columns_are(
  'public', 'accounts',
  array[
    'id', 'space_id', 'connection_id', 'wallet_id', 'provider_account_id', 'persistent_account_id',
    'mask', 'name', 'kind', 'classification', 'currency', 'current_minor', 'available_minor',
    'credit_limit_minor', 'cost_basis_method', 'enabled', 'manual', 'opened_at',
    'sync_from_date', 'history_complete_from', 'wrapper_code'
  ],
  'accounts has the exact 21 columns of its contract (balance_type, closed_at, flows_factor, iban, sort_code and timestamps omitted)'
);
select col_is_pk('public', 'accounts', array['id'], 'accounts primary key is (id)');
select ok(
  (select relrowsecurity and relforcerowsecurity from pg_class where oid = 'public.accounts'::regclass),
  'accounts enables and forces row level security'
);
select results_eq(
  $$ select a.attname::text collate "default", col_description('public.accounts'::regclass, a.attnum)
     from pg_attribute a
     where a.attrelid = 'public.accounts'::regclass and a.attnum > 0 and not a.attisdropped
     order by a.attnum $$,
  $$ values
    ('id', 'the Account id that the rows of the Account reference'),
    ('space_id', 'the Space that owns the row; the RLS key'),
    ('connection_id', 'the Connection that feeds the Account; null when none does'),
    ('wallet_id', 'the Wallet that groups the Account with its sibling Accounts for display'),
    ('provider_account_id', 'the Provider id of the account; it can change on a Relink, so it never defines the Account'),
    ('persistent_account_id', 'the stable account id a Provider gives where it has one; the first identity tier across a Relink'),
    ('mask', 'the masked account number, as the Provider reports it or as the adapter cuts it from a whole number; part of the second identity tier; a whole account number is never stored'),
    ('name', 'the name of the Account; with currency and kind the last identity tier within an Institution'),
    ('kind', 'what the Account is; net worth groups by it when no Wrapper is set, and only some kinds can back a Budget'),
    ('classification', 'asset or liability; a liability balance is stored positive = owed and its flows count with factor -1 (I7)'),
    ('currency', 'the one currency of the Account; XXX until the Provider reports it; it changes only from XXX, once (I12)'),
    ('current_minor', 'the current balance of the Account in its currency, as last reported or anchored; null while none is known'),
    ('available_minor', 'the available balance in the Account currency, where the Provider reports one'),
    ('credit_limit_minor', 'the credit limit in the Account currency, where the Provider reports one'),
    ('cost_basis_method', 'the cost-basis method the User chose for this Account; null by default and valid only where a cost_basis_rules row with scope account allows it (DZ-80)'),
    ('enabled', 'whether the Account is in use: a disconnect sets it false and keeps the history, and an Account with it false is left out of live totals'),
    ('manual', 'true for an Account the User keeps by hand; a sync never reads it'),
    ('opened_at', 'when the Account was opened; for a manual Account it can set history_complete_from'),
    ('sync_from_date', 'the per-Account cutover date a Connection syncs from, so the first sync never doubles imported history (I18)'),
    ('history_complete_from', 'the earliest date for which balances and Transactions are complete; earlier periods are not available, never 0'),
    ('wrapper_code', 'The Wrapper the User confirmed for grouping net worth and determining how gains are taxed.')
  $$,
  'accounts: every column comment matches its contract purpose word for word'
);

select has_table('private', 'account_identifiers', 'private.account_identifiers exists');
select columns_are(
  'private', 'account_identifiers',
  array['account_id', 'space_id', 'iban_enc', 'sort_code_enc', 'key_version'],
  'private.account_identifiers has the exact 5 columns of its contract'
);
select col_is_pk('private', 'account_identifiers', array['account_id'], 'private.account_identifiers primary key is (account_id)');
select ok(
  (select relrowsecurity and relforcerowsecurity from pg_class where oid = 'private.account_identifiers'::regclass),
  'private.account_identifiers enables and forces row level security'
);
select ok(
  (select count(*) = 1 from pg_policy where polrelid = 'private.account_identifiers'::regclass)
  and (select count(*) = 1 from pg_policy p
       where p.polrelid = 'private.account_identifiers'::regclass
         and not p.polpermissive and p.polcmd = '*'
         and p.polroles = array['authenticated'::regrole::oid]
         and pg_get_expr(p.polqual, p.polrelid) = 'private.is_aal2()'
         and pg_get_expr(p.polwithcheck, p.polrelid) = 'private.is_aal2()'),
  'private.account_identifiers carries solely one restrictive private.is_aal2() policy'
);
select is(
  (select count(*)::int from pg_trigger
   where tgrelid = 'private.account_identifiers'::regclass and not tgisinternal),
  0, 'private.account_identifiers attaches no non-internal triggers (no broadcast trigger)'
);
select results_eq(
  $$ select a.attname::text collate "default", col_description('private.account_identifiers'::regclass, a.attnum)
     from pg_attribute a
     where a.attrelid = 'private.account_identifiers'::regclass and a.attnum > 0 and not a.attisdropped
     order by a.attnum $$,
  $$ values
    ('account_id', 'the Account the identifiers belong to; the key of the row and part of the AAD of each value'),
    ('space_id', 'the Space that owns the row; the row leaves with the Space'),
    ('iban_enc', 'the IBAN of the Account as ciphertext (IV, ciphertext and tag); with the mask the second identity tier across a Relink, and a hint when Transfers are detected'),
    ('sort_code_enc', 'the sort code of the Account as ciphertext (IV, ciphertext and tag); with the mask the second identity tier across a Relink, and a hint when Transfers are detected'),
    ('key_version', 'the version of SUMDOOR_ENCRYPTION_KEY that encrypted the values; part of the AAD, and how the yearly rotation finds the rows to re-encrypt')
  $$,
  'private.account_identifiers: every column comment matches its contract purpose word for word'
);
select results_eq(
  $$ select i.indexname::text collate "default", i.indexdef from pg_indexes i
     where (i.schemaname = 'public' and i.tablename = 'accounts' and i.indexname = 'accounts_space_id_wallet_id_idx')
        or (i.schemaname = 'private' and i.tablename = 'account_identifiers' and i.indexname = 'account_identifiers_space_id_idx')
     order by 1 $$,
  $$ values
    ('account_identifiers_space_id_idx', 'CREATE INDEX account_identifiers_space_id_idx ON private.account_identifiers USING btree (space_id)'),
    ('accounts_space_id_wallet_id_idx', 'CREATE INDEX accounts_space_id_wallet_id_idx ON public.accounts USING btree (space_id, wallet_id)')
  $$,
  'accounts (space_id, wallet_id) and private.account_identifiers (space_id) are indexed'
);

insert into auth.users (id, email) values
  ('11111111-1111-4111-8111-111111111111', 'acc-owner@test.sumdoor.localhost'),
  ('22222222-2222-4222-8222-222222222222', 'acc-other@test.sumdoor.localhost'),
  ('33333333-3333-4333-8333-333333333333', 'acc-cascade@test.sumdoor.localhost');

create temporary table acc_actor on commit drop as
  select case s.owner_id
           when '11111111-1111-4111-8111-111111111111' then 'owner'
           when '22222222-2222-4222-8222-222222222222' then 'other'
           else 'cascade'
         end as who,
         s.id as space_id,
         'space:' || s.id::text as topic,
         json_build_object('sub', s.owner_id, 'role', 'authenticated')::text as claims
  from public.spaces s
  where s.owner_id in (
    '11111111-1111-4111-8111-111111111111',
    '22222222-2222-4222-8222-222222222222',
    '33333333-3333-4333-8333-333333333333'
  );
grant select on acc_actor to public;

create function pg_temp.as_acc_actor(who text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', (select claims from acc_actor a where a.who = as_acc_actor.who), true);
end;
$$;
grant execute on function pg_temp.as_acc_actor(text) to public;

insert into public.wallets (id, space_id, name) values
  ('aaaaaaaa-1000-4000-8000-000000000001', (select space_id from acc_actor where who = 'owner'), 'Owner Wallet'),
  ('bbbbbbbb-1000-4000-8000-000000000001', (select space_id from acc_actor where who = 'other'), 'Other Wallet');

delete from realtime.messages where topic in (select topic from acc_actor);

select pg_temp.as_acc_actor('owner');
set local role authenticated;
select lives_ok(
  $$ insert into public.accounts (id, space_id, connection_id, wallet_id, name, kind, classification, currency, current_minor, available_minor, credit_limit_minor)
     select 'aaaaaaaa-2000-4000-8000-000000000001', space_id, null, 'aaaaaaaa-1000-4000-8000-000000000001',
            'Owner Checking', 'checking', 'asset', 'GBP', null, null, null
     from acc_actor where who = 'owner' $$,
  'space_isolation_accounts: owner inserts Account with null connection_id and null balances'
);
select results_eq(
  $$ select enabled, manual, cost_basis_method, sync_from_date
     from public.accounts where id = 'aaaaaaaa-2000-4000-8000-000000000001' $$,
  $$ values (true, false, null::text, null::date) $$,
  'accounts SQL defaults: enabled = true, manual = false, cost_basis_method and sync_from_date null'
);
select is(
  (select count(*)::int from public.accounts where id = 'aaaaaaaa-2000-4000-8000-000000000001'),
  1, 'space_isolation_accounts: owner reads their own Account (positive control)'
);
select throws_ok(
  $$ insert into public.accounts (space_id, name, kind, classification, currency)
     select space_id, 'Cross Space', 'checking', 'asset', 'GBP' from acc_actor where who = 'other' $$,
  '42501', null, 'space_isolation_accounts: owner cannot insert into another User''s Space'
);
select results_eq(
  $$ select m.topic,
            m.payload ->> 'table',
            m.payload ->> 'operation',
            coalesce(m.payload -> 'record' ->> 'id', m.payload -> 'old_record' ->> 'id')
     from realtime.messages m
     where m.topic = (select topic from acc_actor where who = 'owner')
       and m.payload ->> 'table' = 'accounts'
       and coalesce(m.payload -> 'record' ->> 'id', m.payload -> 'old_record' ->> 'id') = 'aaaaaaaa-2000-4000-8000-000000000001' $$,
  $$ values (
       (select topic from acc_actor where who = 'owner'),
       'accounts',
       'INSERT',
       'aaaaaaaa-2000-4000-8000-000000000001'
     ) $$,
  'Realtime: Account INSERT reaches owner''s topic with table, operation and key'
);
insert into public.accounts (id, space_id, name, kind, classification, currency)
select 'aaaaaaaa-2009-4000-8000-000000000009', space_id, 'Temp Acc', 'cash', 'asset', 'GBP'
from acc_actor where who = 'owner';
update public.accounts set name = 'Temp Acc Updated' where id = 'aaaaaaaa-2009-4000-8000-000000000009';
select is(
  (select name from public.accounts where id = 'aaaaaaaa-2009-4000-8000-000000000009'),
  'Temp Acc Updated', 'space_isolation_accounts: owner updates their own Account (positive control)'
);
select throws_ok(
  $$ update public.accounts set space_id = (select space_id from acc_actor where who = 'other')
     where id = 'aaaaaaaa-2009-4000-8000-000000000009' $$,
  '42501', null, 'space_isolation_accounts: owner cannot move an Account to another User''s Space'
);
delete from public.accounts where id = 'aaaaaaaa-2009-4000-8000-000000000009';
select is(
  (select count(*)::int from public.accounts where id = 'aaaaaaaa-2009-4000-8000-000000000009'),
  0, 'space_isolation_accounts: owner deletes their own Account (positive control)'
);
reset role;

select pg_temp.as_acc_actor('other');
set local role authenticated;
insert into public.accounts (id, space_id, name, kind, classification, currency)
select 'bbbbbbbb-2000-4000-8000-000000000001', space_id, 'Other Checking', 'checking', 'asset', 'USD'
from acc_actor where who = 'other';
select is(
  (select count(*)::int from public.accounts where id = 'bbbbbbbb-2000-4000-8000-000000000001'),
  1, 'space_isolation_accounts: other User reads their own Account (positive control)'
);
select is(
  (select count(*)::int from public.accounts where id = 'aaaaaaaa-2000-4000-8000-000000000001'),
  0, 'space_isolation_accounts: other User reads none of owner''s Accounts'
);
update public.accounts set name = 'Hijacked' where id = 'aaaaaaaa-2000-4000-8000-000000000001';
delete from public.accounts where id = 'aaaaaaaa-2000-4000-8000-000000000001';
select is(
  (select count(*)::int from realtime.messages where topic = (select topic from acc_actor where who = 'owner')),
  0, 'Realtime: other User sees no broadcast on owner''s topic'
);
reset role;

select is(
  (select name from public.accounts where id = 'aaaaaaaa-2000-4000-8000-000000000001'),
  'Owner Checking', 'space_isolation_accounts: other User UPDATE and DELETE leave owner''s Account unchanged'
);

select throws_ok(
  $$ insert into public.accounts (space_id, wallet_id, name, kind, classification, currency)
     select space_id, 'bbbbbbbb-1000-4000-8000-000000000001', 'Cross Wallet', 'checking', 'asset', 'GBP'
     from acc_actor where who = 'owner' $$,
  '23503', null, 'an Account naming another Space''s Wallet is refused (23503) [control:B07-SPACE-KEYS]'
);

select throws_ok(
  $$ insert into public.accounts (space_id, name, kind, classification, currency)
     select space_id, 'Bad Currency', 'checking', 'asset', 'ZZZ' from acc_actor where who = 'owner' $$,
  '23503', null, 'accounts refuses a currency code not in currencies (23503)'
);
select throws_ok(
  $$ insert into public.accounts (space_id, name, kind, classification, currency)
     select space_id, 'Bad Kind', 'isa', 'asset', 'GBP' from acc_actor where who = 'owner' $$,
  '23514', null, 'accounts refuses a kind outside its 13 values (23514)'
);
select throws_ok(
  $$ insert into public.accounts (space_id, name, kind, classification, currency)
     select space_id, 'Bad Class', 'checking', 'equity', 'GBP' from acc_actor where who = 'owner' $$,
  '23514', null, 'accounts refuses a classification outside asset|liability (23514)'
);
select throws_ok(
  $$ insert into public.accounts (space_id, name, kind, classification, currency, cost_basis_method)
     select space_id, 'Bad CBM', 'investment', 'asset', 'GBP', 'lifo' from acc_actor where who = 'owner' $$,
  '23514', null, 'accounts refuses a cost_basis_method outside its 4 values (23514)'
);
select throws_ok(
  $$ insert into public.accounts (space_id, name, kind, classification, currency)
     select space_id, '   ', 'checking', 'asset', 'GBP' from acc_actor where who = 'owner' $$,
  '23514', null, 'accounts refuses a space-only blank name (23514)'
);
select throws_ok(
  $$ insert into public.accounts (space_id, name, kind, classification, currency)
     select space_id, E'\t\n', 'checking', 'asset', 'GBP' from acc_actor where who = 'owner' $$,
  '23514', null, 'accounts refuses a tab/newline blank name (23514)'
);
select lives_ok(
  $$ insert into public.accounts (space_id, name, kind, classification, currency, cost_basis_method)
     select (select space_id from acc_actor where who = 'owner'), 'Kind ' || v.k, v.k, 'asset', 'GBP', v.cbm
     from (values
       ('checking', null), ('savings', null), ('credit_card', null), ('loan', null),
       ('mortgage', null), ('investment', 'section_104'), ('crypto', 'fifo'),
       ('ewallet', null), ('cash', null), ('property', 'average'),
       ('vehicle', null), ('pension', 'specific_id'), ('other', null)
     ) v(k, cbm) $$,
  'accounts accepts all 13 kinds and all 4 cost_basis_method values'
);

insert into public.accounts (id, space_id, name, kind, classification, currency)
select 'aaaaaaaa-2010-4000-8000-000000000010', space_id, 'Healing Account', 'checking', 'asset', 'XXX'
from acc_actor where who = 'owner';

select lives_ok(
  $$ update public.accounts set currency = 'GBP' where id = 'aaaaaaaa-2010-4000-8000-000000000010' $$,
  'I12_account_identity_and_currency: one change from XXX to a known code succeeds [control:B07-ACCOUNT-CURRENCY]'
);
select throws_ok(
  $$ update public.accounts set currency = 'USD' where id = 'aaaaaaaa-2010-4000-8000-000000000010' $$,
  '23514', null, 'I12_account_identity_and_currency: a second currency change fails 23514'
);
select throws_ok(
  $$ update public.accounts set currency = 'EUR' where id = 'aaaaaaaa-2000-4000-8000-000000000001' $$,
  '23514', null, 'I12_account_identity_and_currency: a change from a known code fails 23514 even with no child rows'
);
select throws_ok(
  $$ update public.accounts set currency = 'XXX' where id = 'aaaaaaaa-2000-4000-8000-000000000001' $$,
  '23514', null, 'I12_account_identity_and_currency: reverting a known code back to XXX fails 23514'
);
select lives_ok(
  $$ update public.accounts set currency = 'GBP', name = 'Healing Account Confirmed' where id = 'aaaaaaaa-2010-4000-8000-000000000010' $$,
  'I12_account_identity_and_currency: full-row UPDATE keeping the same known currency succeeds'
);
select is(
  (select proconfig from pg_proc where oid = 'private.accounts_currency_fixed()'::regprocedure),
  array['search_path=""'],
  'private.accounts_currency_fixed() pins search_path = ""'
);

insert into public.accounts (id, space_id, name, kind, classification, currency) values
  ('aaaaaaaa-2011-4000-8000-000000000011', (select space_id from acc_actor where who = 'owner'), 'Has Balance', 'checking', 'asset', 'GBP'),
  ('aaaaaaaa-2012-4000-8000-000000000012', (select space_id from acc_actor where who = 'owner'), 'Has Valuation', 'property', 'asset', 'GBP');
insert into public.account_balances_daily (space_id, account_id, date, balance_minor, currency, source)
select space_id, 'aaaaaaaa-2011-4000-8000-000000000011', date '2026-10-01', 10000, 'GBP', 'provider'
from acc_actor where who = 'owner';
insert into public.valuations (space_id, account_id, date, value_minor, currency, kind)
select space_id, 'aaaaaaaa-2012-4000-8000-000000000012', date '2026-10-01', 25000000, 'GBP', 'current_anchor'
from acc_actor where who = 'owner';

alter table public.accounts disable trigger accounts_currency_fixed;
select throws_ok(
  $$ update public.accounts set currency = 'USD' where id = 'aaaaaaaa-2011-4000-8000-000000000011' $$,
  '23503', null, 'I12_account_identity_and_currency: with trigger disabled, FK still refuses currency change when a Daily balance exists'
);
select throws_ok(
  $$ update public.accounts set currency = 'USD' where id = 'aaaaaaaa-2012-4000-8000-000000000012' $$,
  '23503', null, 'I12_account_identity_and_currency: with trigger disabled, FK still refuses currency change when a Valuation exists'
);
alter table public.accounts enable trigger accounts_currency_fixed;

select col_not_null('public', 'accounts', 'classification', 'I7_balance_roll_forward: accounts.classification is not null');
select lives_ok(
  $$ insert into public.accounts (space_id, name, kind, classification, currency, current_minor) values
       ((select space_id from acc_actor where who = 'owner'), 'Card Owed', 'credit_card', 'liability', 'GBP', 150000),
       ((select space_id from acc_actor where who = 'owner'), 'Card Credit', 'credit_card', 'liability', 'GBP', -5000),
       ((select space_id from acc_actor where who = 'owner'), 'Asset Overdrawn', 'checking', 'asset', 'GBP', -2500) $$,
  'I7_balance_roll_forward: liability accepts positive (owed) and negative (in credit) balances, asset accepts negative'
);
select ok(
  not exists (
    select 1 from pg_attribute
    where attrelid in ('public.accounts'::regclass, 'public.account_balances_daily'::regclass)
      and attname = 'flows_factor' and not attisdropped
  ),
  'I7_balance_roll_forward: neither accounts nor account_balances_daily has a flows_factor column'
);

set local role sumdoor_service;
select throws_ok(
  $$ insert into private.account_identifiers (account_id, space_id, iban_enc, sort_code_enc, key_version)
     select 'aaaaaaaa-2000-4000-8000-000000000001', space_id, null, null, 1 from acc_actor where who = 'owner' $$,
  '23514', null, 'private.account_identifiers refuses a row with both iban_enc and sort_code_enc null (23514)'
);
select throws_ok(
  $$ insert into private.account_identifiers (account_id, space_id, iban_enc, key_version)
     select 'aaaaaaaa-2000-4000-8000-000000000001', space_id, '\x0102', 0 from acc_actor where who = 'owner' $$,
  '23514', null, 'private.account_identifiers refuses key_version <= 0 (23514)'
);
select throws_ok(
  $$ insert into private.account_identifiers (account_id, space_id, iban_enc, key_version)
     select 'bbbbbbbb-2000-4000-8000-000000000001', space_id, '\x0102', 1 from acc_actor where who = 'owner' $$,
  '23503', null, 'private.account_identifiers refuses an Account of another Space (23503)'
);
select lives_ok(
  $$ insert into private.account_identifiers (account_id, space_id, iban_enc, key_version)
     select 'aaaaaaaa-2011-4000-8000-000000000011', space_id, '\x010203', 1 from acc_actor where who = 'owner' $$,
  'sumdoor_service inserts private.account_identifiers row for own Space Account'
);
select lives_ok(
  $$ insert into public.accounts (id, space_id, name, kind, classification, currency)
     select 'aaaaaaaa-2020-4000-8000-000000000020', space_id, 'Svc Acc', 'cash', 'asset', 'GBP' from acc_actor where who = 'owner';
     update public.accounts set name = 'Svc Acc 2' where id = 'aaaaaaaa-2020-4000-8000-000000000020';
     delete from public.accounts where id = 'aaaaaaaa-2020-4000-8000-000000000020' $$,
  'sumdoor_service holds SELECT, INSERT, UPDATE and DELETE on accounts'
);
reset role;

select is(
  (select count(*)::int from realtime.messages where payload ->> 'table' = 'account_identifiers'),
  0, 'private.account_identifiers write emits zero realtime.messages rows'
);

set local role sumdoor_jobs;
select lives_ok(
  $$ insert into public.accounts (id, space_id, name, kind, classification, currency)
     select 'aaaaaaaa-2021-4000-8000-000000000021', space_id, 'Jobs Acc', 'cash', 'asset', 'GBP' from acc_actor where who = 'owner';
     update public.accounts set name = 'Jobs Acc 2' where id = 'aaaaaaaa-2021-4000-8000-000000000021';
     delete from public.accounts where id = 'aaaaaaaa-2021-4000-8000-000000000021' $$,
  'sumdoor_jobs holds SELECT, INSERT, UPDATE and DELETE on accounts'
);
select lives_ok(
  $$ insert into public.accounts (id, space_id, name, kind, classification, currency)
     select 'aaaaaaaa-2022-4000-8000-000000000022', space_id, 'Jobs Healing', 'checking', 'asset', 'XXX' from acc_actor where who = 'owner';
     update public.accounts set currency = 'GBP' where id = 'aaaaaaaa-2022-4000-8000-000000000022' $$,
  'I12_account_identity_and_currency: sumdoor_jobs changes a currency once from XXX (positive control)'
);
select throws_ok(
  $$ update public.accounts set currency = 'USD' where id = 'aaaaaaaa-2022-4000-8000-000000000022' $$,
  '23514', null, 'I12_account_identity_and_currency: sumdoor_jobs cannot change a known currency (23514)'
);
select throws_ok(
  $$ update public.accounts set currency = 'XXX' where id = 'aaaaaaaa-2022-4000-8000-000000000022' $$,
  '23514', null, 'I12_account_identity_and_currency: sumdoor_jobs cannot change a known currency back to XXX (23514)'
);
select throws_ok(
  $$ update public.accounts set id = 'aaaaaaaa-2023-4000-8000-000000000023' where id = 'aaaaaaaa-2011-4000-8000-000000000011' $$,
  '23503', null, 'I12_account_identity_and_currency: sumdoor_jobs cannot change the id of an Account that has rows (23503)'
);
reset role;

select is(
  (select array_agg(r || ':' || p order by r, p)
   from unnest(array['anon','authenticated','sumdoor_api','sumdoor_service','sumdoor_jobs']) r,
        unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p
   where has_table_privilege(r, 'public.accounts', p)),
  (select array_agg(r || ':' || p order by r, p)
   from unnest(array['authenticated','sumdoor_jobs','sumdoor_service']) r,
        unnest(array['DELETE','INSERT','SELECT','UPDATE']) p),
  'accounts grants: DML to authenticated, sumdoor_jobs and sumdoor_service, nothing to anon or sumdoor_api'
);

set local role anon;
select throws_ok('select * from public.accounts', '42501', null, 'anon is refused on accounts');
reset role;

set local role sumdoor_api;
select throws_ok('select * from public.accounts', '42501', null, 'sumdoor_api without role switch is refused on accounts');
reset role;

insert into public.valuations (space_id, account_id, date, value_minor, currency, kind)
select space_id, 'aaaaaaaa-2011-4000-8000-000000000011', date '2026-10-02', 10000, 'GBP', 'opening_anchor'
from acc_actor where who = 'owner';
delete from public.accounts where id = 'aaaaaaaa-2011-4000-8000-000000000011';
select results_eq(
  $$ select
       (select count(*)::int from public.account_balances_daily where account_id = 'aaaaaaaa-2011-4000-8000-000000000011'),
       (select count(*)::int from public.valuations where account_id = 'aaaaaaaa-2011-4000-8000-000000000011'),
       (select count(*)::int from private.account_identifiers where account_id = 'aaaaaaaa-2011-4000-8000-000000000011') $$,
  $$ values (0, 0, 0) $$,
  'deleting an Account cascades and removes its Daily balances, Valuations and account_identifiers row'
);

insert into public.wallets (id, space_id, name)
select 'cccccccc-1000-4000-8000-000000000001', space_id, 'Cascade Wallet' from acc_actor where who = 'cascade';
insert into public.accounts (id, space_id, wallet_id, name, kind, classification, currency)
select 'cccccccc-2000-4000-8000-000000000001', space_id, 'cccccccc-1000-4000-8000-000000000001', 'Cascade Acc', 'checking', 'asset', 'GBP'
from acc_actor where who = 'cascade';
insert into private.account_identifiers (account_id, space_id, sort_code_enc, key_version)
select 'cccccccc-2000-4000-8000-000000000001', space_id, '\x040506', 1 from acc_actor where who = 'cascade';
insert into public.account_balances_daily (space_id, account_id, date, balance_minor, currency, source)
select space_id, 'cccccccc-2000-4000-8000-000000000001', date '2026-10-01', 5000, 'GBP', 'provider'
from acc_actor where who = 'cascade';
insert into public.valuations (space_id, account_id, date, value_minor, currency, kind)
select space_id, 'cccccccc-2000-4000-8000-000000000001', date '2026-10-01', 5000, 'GBP', 'reconciliation'
from acc_actor where who = 'cascade';

select lives_ok(
  $$ delete from auth.users where id = '33333333-3333-4333-8333-333333333333' $$,
  'deleting the auth user cascades through all five B07/S1 tables'
);
select results_eq(
  $$ select
       (select count(*)::int from public.wallets where id = 'cccccccc-1000-4000-8000-000000000001'),
       (select count(*)::int from public.accounts where id = 'cccccccc-2000-4000-8000-000000000001'),
       (select count(*)::int from private.account_identifiers where account_id = 'cccccccc-2000-4000-8000-000000000001'),
       (select count(*)::int from public.account_balances_daily where account_id = 'cccccccc-2000-4000-8000-000000000001'),
       (select count(*)::int from public.valuations where account_id = 'cccccccc-2000-4000-8000-000000000001') $$,
  $$ values (0, 0, 0, 0, 0) $$,
  'deleting the auth user leaves zero rows across wallets, accounts, account_identifiers, account_balances_daily and valuations'
);

select * from finish();
rollback;
