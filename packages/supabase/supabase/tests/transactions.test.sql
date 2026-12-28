-- Context: Ledger · Block: B07/S2 · Band: 10–17
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
grant usage on schema extensions to sumdoor_api;
grant sumdoor_api, sumdoor_service, sumdoor_jobs to postgres with set true, inherit false;

select plan(119);

select has_table('public', 'transactions', 'public.transactions exists');
select columns_are(
  'public', 'transactions',
  array[
    'id', 'space_id', 'account_id', 'provider_txn_id', 'provider_bank_ref', 'pending_provider_id',
    'fingerprint', 'booked_date', 'authorized_date', 'effective_date', 'amount_minor', 'currency',
    'base_amount_minor', 'base_currency', 'fx_rate', 'fx_rate_date', 'original_amount_minor',
    'original_currency', 'status', 'kind', 'flow_type', 'flow_type_override', 'category_id',
    'raw_description', 'display_name', 'counterparty_name', 'method', 'mcc', 'payment_channel',
    'provider_category', 'provider_mode', 'provider_merchant_id', 'country_code', 'country_source',
    'country_confidence', 'lat', 'lon', 'recurring_series_id', 'reconciled_at', 'merged_into_id',
    'superseded_by_id', 'removed_at', 'locked_fields', 'splits_stale', 'synthetic', 'notes',
    'manual', 'import_batch_id', 'merchant_id', 'merchant_source', 'merchant_confidence', 'transfer_id'
  ],
  'transactions keeps the Ledger and Merchant columns and adds the Transfer link'
);
select col_is_pk('public', 'transactions', array['id'], 'transactions primary key is (id)');
select ok(
  (select relrowsecurity and relforcerowsecurity from pg_class where oid = 'public.transactions'::regclass),
  'transactions enables and forces row level security'
);

select results_eq(
  $$ select a.attname::text collate "default", col_description('public.transactions'::regclass, a.attnum)
     from pg_attribute a
     where a.attrelid = 'public.transactions'::regclass and a.attnum > 0 and not a.attisdropped
     order by a.attnum $$,
  $$ values
    ('id', 'the Transaction id; the rows that hang off the Transaction reference it, and it breaks ties in the list order'),
    ('space_id', 'the Space that owns the row; the RLS key'),
    ('account_id', 'the Account the money moved on; with provider_txn_id the identity of a Provider row (I4)'),
    ('provider_txn_id', 'the Provider id of the Transaction; null on a row the User, an import or Sumdoor created'),
    ('provider_bank_ref', 'the reference the bank itself gave the Transaction, where the Institution declares it; dedup tier 1.5'),
    ('pending_provider_id', 'the Provider id of the pending Transaction this row replaces; it carries the edits of the User from the pending row to the posted one (dedup tier 2)'),
    ('fingerprint', 'a hash of Account, amount, currency and normalised description; it finds the same Transaction across an import and a sync (dedup tier 4)'),
    ('booked_date', 'the date the bank booked the Transaction; reconciliation and dedup joins read it'),
    ('authorized_date', 'the date the payment was authorised, where the Provider gives one; never read directly by a report'),
    ('effective_date', 'coalesce(authorized_date, booked_date), generated; the one date FX, Budgets, Recurring detection, Sankey periods and month boundaries read'),
    ('amount_minor', 'the amount in minor units of the Account currency; negative is an outflow; null only on a row held for review because its amount could not be given in the Account currency'),
    ('currency', 'the currency of amount_minor, always the Account currency (I12)'),
    ('base_amount_minor', 'the amount in the Base currency at the rate of the Effective date; null while that rate is missing (I10), while the Space has no Base currency or while the amount itself is not known'),
    ('base_currency', 'the Base currency base_amount_minor was converted into'),
    ('fx_rate', 'the rate the snapshot used'),
    ('fx_rate_date', 'the date of the rate the snapshot used'),
    ('original_amount_minor', 'the amount in the foreign currency the payment was made in, as the Provider reports it; kept to show the card-side amount and to compute the implied fee against the mid rate'),
    ('original_currency', 'the currency of original_amount_minor'),
    ('status', 'where the row is in its life: pending or posted as the Provider reports; left out of every report and Envelope by the User, who still sees the row in the list, or by Sumdoor when the window of a pending row closes with no successor, where removed_at takes the row out of the list as well; or held for review because its amount could not be reconciled to the Account currency'),
    ('kind', 'the structural nature of the row; Transfer kinds never count as spend or income (I3)'),
    ('flow_type', 'the Sankey band the Flow type precedence derived for the row'),
    ('flow_type_override', 'the Flow type the User chose for this row; it ends the precedence'),
    ('category_id', 'the Category of the row in the Category tree'),
    ('raw_description', 'the description as the Provider or the imported file delivered it; search and the fingerprint read it'),
    ('display_name', 'the Nice name shown for the row: the canonical name of its Merchant, the override of the Space or the edit of the User; null until one of them sets it, and a reader then shows raw_description'),
    ('counterparty_name', 'the raw bank-side name of the other party as the Provider or the imported file delivered it'),
    ('method', 'how the money moved, normalised by each adapter; ATM and transfer methods are hints for the Kind'),
    ('mcc', 'the merchant category code the Provider reports; the last step of the country precedence'),
    ('payment_channel', 'the payment channel the Provider reports for the row; the pending-link rule reads it to admit a larger posted amount on a card-present purchase'),
    ('provider_category', 'the Provider category of the row; a fee signal for the Flow type and a late hint for the Category'),
    ('provider_mode', 'the mode the Provider gives the row: normal, fee or transfer; a fee signal for the Flow type and a hint for Transfer detection'),
    ('provider_merchant_id', 'the id the Provider gives the merchant of this row, where it gives one; the first step of the Resolution chain reads it'),
    ('country_code', 'the country the Transaction took place in, as the country precedence resolved it; Trips read it'),
    ('country_source', 'the step of the country precedence that gave country_code'),
    ('country_confidence', 'how confident that step was'),
    ('lat', 'the latitude the Provider located the Transaction at; the first step of the country precedence'),
    ('lon', 'the longitude the Provider located the Transaction at'),
    ('recurring_series_id', 'the Recurring series the row belongs to'),
    ('reconciled_at', 'when a Reconciliation marked the row as agreed with a statement'),
    ('merged_into_id', 'the canonical Transaction this duplicate was merged into; the row is hidden and never deleted (I14)'),
    ('superseded_by_id', 'the posted Transaction that replaced this pending row; the row is hidden and never deleted (I4)'),
    ('removed_at', 'when the row was taken out of the ledger with no row replacing it; a row with it set is absent from every list, search and report and is never deleted, and clearing it puts the row back as it was'),
    ('locked_fields', 'the columns the User edited; sync, enrichment, Rules and merge never overwrite them (I5)'),
    ('splits_stale', 'true when the amount changed between the pending and the posted row; the row waits in the review queue and is not merged automatically (I1)'),
    ('synthetic', 'true for a row Sumdoor created (a one-sided Transfer mirror, a loan interest accrual); it counts in reports and never in Provider reconciliation or dedup tiers 1 to 4'),
    ('notes', 'the note the User wrote on the Transaction'),
    ('manual', 'true when the User added the Transaction by hand'),
    ('import_batch_id', 'the Import batch that brought the row in; undo and rollup rebuilds key on it'),
    ('merchant_id', 'the canonical Merchant'),
    ('merchant_source', 'the step that supplied the result'),
    ('merchant_confidence', 'the confidence of that step, from 0 to 100'),
    ('transfer_id', 'the Transfer for which this Transaction is a leg')
  $$,
  'transactions: every column comment matches its contract purpose word for word'
);

select fk_ok('public', 'transactions', 'currency', 'public', 'currencies', 'code', 'transactions.currency references currencies(code)');
select fk_ok('public', 'transactions', 'base_currency', 'public', 'currencies', 'code', 'transactions.base_currency references currencies(code)');
select fk_ok('public', 'transactions', 'original_currency', 'public', 'currencies', 'code', 'transactions.original_currency references currencies(code)');
select fk_ok('public', 'transactions', 'country_code', 'public', 'countries', 'code', 'transactions.country_code references countries(code)');
select fk_ok('public', 'transactions', 'category_id', 'public', 'categories', 'id', 'transactions.category_id references categories(id)');
select ok(
  (select not condeferrable and confdeltype = 'a'
   from pg_constraint
   where conrelid = 'public.transactions'::regclass
     and conname = 'transactions_category_id_fkey'),
  'transactions.category_id FK is ON DELETE NO ACTION and not deferrable'
);

select ok(
  exists (
    select 1 from pg_indexes
    where schemaname = 'public' and tablename = 'transactions'
      and indexname = 'transactions_account_id_fingerprint_booked_date_idx'
      and indexdef = 'CREATE INDEX transactions_account_id_fingerprint_booked_date_idx ON public.transactions USING btree (account_id, fingerprint, booked_date)'
  ),
  'fingerprint_index_present: (account_id, fingerprint, booked_date) index exists'
);

select results_eq(
  $$ select i.indexname::text collate "default", i.indexdef
     from pg_indexes i
     where i.schemaname = 'public'
       and i.tablename = 'transactions'
       and i.indexname in (
         'transactions_account_id_provider_txn_id_key',
         'transactions_space_effective_id_idx',
         'transactions_space_account_effective_id_idx',
         'transactions_space_id_account_id_idx',
         'transactions_space_id_merged_into_id_idx',
         'transactions_space_id_superseded_by_id_idx',
         'transactions_category_id_idx',
         'transactions_fts_idx',
         'transactions_raw_description_trgm_idx',
         'transactions_display_name_trgm_idx',
         'transactions_counterparty_name_trgm_idx'
       )
     order by 1 $$,
  $$ values
    ('transactions_account_id_provider_txn_id_key', 'CREATE UNIQUE INDEX transactions_account_id_provider_txn_id_key ON public.transactions USING btree (account_id, provider_txn_id)'),
    ('transactions_category_id_idx', 'CREATE INDEX transactions_category_id_idx ON public.transactions USING btree (category_id)'),
    ('transactions_counterparty_name_trgm_idx', 'CREATE INDEX transactions_counterparty_name_trgm_idx ON public.transactions USING gin (counterparty_name gin_trgm_ops)'),
    ('transactions_display_name_trgm_idx', 'CREATE INDEX transactions_display_name_trgm_idx ON public.transactions USING gin (display_name gin_trgm_ops)'),
    ('transactions_fts_idx', 'CREATE INDEX transactions_fts_idx ON public.transactions USING gin (util.generate_transactions_fts(raw_description, display_name, counterparty_name))'),
    ('transactions_raw_description_trgm_idx', 'CREATE INDEX transactions_raw_description_trgm_idx ON public.transactions USING gin (raw_description gin_trgm_ops)'),
    ('transactions_space_account_effective_id_idx', 'CREATE INDEX transactions_space_account_effective_id_idx ON public.transactions USING btree (space_id, account_id, effective_date DESC, id DESC) WHERE ((merged_into_id IS NULL) AND (superseded_by_id IS NULL) AND (removed_at IS NULL))'),
    ('transactions_space_effective_id_idx', 'CREATE INDEX transactions_space_effective_id_idx ON public.transactions USING btree (space_id, effective_date DESC, id DESC) WHERE ((merged_into_id IS NULL) AND (superseded_by_id IS NULL) AND (removed_at IS NULL))'),
    ('transactions_space_id_account_id_idx', 'CREATE INDEX transactions_space_id_account_id_idx ON public.transactions USING btree (space_id, account_id)'),
    ('transactions_space_id_merged_into_id_idx', 'CREATE INDEX transactions_space_id_merged_into_id_idx ON public.transactions USING btree (space_id, merged_into_id) WHERE (merged_into_id IS NOT NULL)'),
    ('transactions_space_id_superseded_by_id_idx', 'CREATE INDEX transactions_space_id_superseded_by_id_idx ON public.transactions USING btree (space_id, superseded_by_id) WHERE (superseded_by_id IS NOT NULL)')
  $$,
  'transactions identity, keyset, FK-serving, FTS and trigram indexes are present with exact definitions'
);

select results_eq(
  $$ select ic.relname::text collate "default", (n.nspname::text || '.' || oc.opcname::text) collate "default"
     from pg_index ix
     join pg_class ic on ic.oid = ix.indexrelid
     join pg_opclass oc on oc.oid = ix.indclass[0]
     join pg_namespace n on n.oid = oc.opcnamespace
     where ix.indrelid = 'public.transactions'::regclass
       and ic.relname in (
         'transactions_raw_description_trgm_idx',
         'transactions_display_name_trgm_idx',
         'transactions_counterparty_name_trgm_idx'
       )
     order by 1 $$,
  $$ values
    ('transactions_counterparty_name_trgm_idx', 'extensions.gin_trgm_ops'),
    ('transactions_display_name_trgm_idx', 'extensions.gin_trgm_ops'),
    ('transactions_raw_description_trgm_idx', 'extensions.gin_trgm_ops') $$,
  'all three trigram indexes bind extensions.gin_trgm_ops'
);

select ok(
  (select provolatile = 'i' and proparallel = 's' and not prosecdef and proconfig = array['search_path=""']
   from pg_proc
   where oid = 'util.generate_transactions_fts(text,text,text)'::regprocedure),
  'util.generate_transactions_fts is IMMUTABLE, PARALLEL SAFE, SECURITY INVOKER with search_path = ""'
);
select is(
  (select coalesce(array_agg(r order by r), '{}')
   from unnest(array['anon','authenticated','sumdoor_api','sumdoor_service','sumdoor_jobs']) r
   where has_function_privilege(r, 'util.generate_transactions_fts(text,text,text)'::regprocedure, 'EXECUTE')),
  array['authenticated', 'sumdoor_jobs', 'sumdoor_service'],
  'util.generate_transactions_fts EXECUTE granted to authenticated, sumdoor_jobs and sumdoor_service, never anon or sumdoor_api'
);
select is(
  util.generate_transactions_fts('RAW Café', 'The Crème', 'Counterparty Élan'),
  util.generate_transactions_fts('RAW Cafe', 'The Creme', 'Counterparty Elan'),
  'util.generate_transactions_fts folds accented and unaccented text to one vector'
);
select is(
  util.generate_transactions_fts('the raw item', 'The Café', 'The Counterparty')::text,
  $$'cafe':2A 'counterparty':4B 'item':7C 'raw':6C 'the':1A,3B,5C$$,
  'util.generate_transactions_fts weights display_name A, counterparty_name B, raw_description C and keeps stopword the'
);
select is(
  util.generate_transactions_fts(null, null, null),
  ''::tsvector,
  'util.generate_transactions_fts returns empty vector for all-null inputs'
);
select ok(
  (select prosecdef and proconfig = array['search_path=""']
   from pg_proc
   where oid = 'private.transactions_category_lineage()'::regprocedure),
  'private.transactions_category_lineage() is SECURITY DEFINER with search_path = ""'
);

select is(
  (select array_agg(r || ':' || p order by r, p)
   from unnest(array['anon','authenticated','sumdoor_api','sumdoor_service','sumdoor_jobs']) r,
        unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p
   where has_table_privilege(r, 'public.transactions', p)),
  array[
    'authenticated:INSERT', 'authenticated:SELECT', 'authenticated:UPDATE',
    'sumdoor_jobs:DELETE', 'sumdoor_jobs:INSERT', 'sumdoor_jobs:SELECT', 'sumdoor_jobs:UPDATE',
    'sumdoor_service:DELETE', 'sumdoor_service:INSERT', 'sumdoor_service:SELECT', 'sumdoor_service:UPDATE'
  ],
  'I4_provider_identity: authenticated holds SELECT/INSERT/UPDATE only (no DELETE); sumdoor_service and sumdoor_jobs hold full DML; anon and sumdoor_api hold none'
);

insert into auth.users (id, email) values
  ('11111111-1111-4111-8111-111111111111', 'txn-owner@test.sumdoor.localhost'),
  ('22222222-2222-4222-8222-222222222222', 'txn-other@test.sumdoor.localhost'),
  ('33333333-3333-4333-8333-333333333333', 'txn-cascade@test.sumdoor.localhost');

create temporary table txn_actor on commit drop as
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
grant select on txn_actor to public;

create function pg_temp.as_txn_actor(who text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', (select claims from txn_actor a where a.who = as_txn_actor.who), true);
end;
$$;
grant execute on function pg_temp.as_txn_actor(text) to public;

insert into public.accounts (id, space_id, name, kind, classification, currency) values
  ('aaaaaaaa-2000-4000-8000-000000000001', (select space_id from txn_actor where who = 'owner'), 'Owner GBP', 'checking', 'asset', 'GBP'),
  ('aaaaaaaa-2000-4000-8000-000000000002', (select space_id from txn_actor where who = 'owner'), 'Owner GBP 2', 'savings', 'asset', 'GBP'),
  ('aaaaaaaa-2000-4000-8000-000000000003', (select space_id from txn_actor where who = 'owner'), 'Owner Unknown', 'checking', 'asset', 'XXX'),
  ('bbbbbbbb-2000-4000-8000-000000000001', (select space_id from txn_actor where who = 'other'), 'Other USD', 'checking', 'asset', 'USD');

insert into public.categories (id, space_id, slug, name, labels) values
  ('00000000-3000-4000-8000-000000000001', null, 'txn-test-global-cat', null, '{"en-GB":"Global Cat"}'::jsonb),
  ('aaaaaaaa-3000-4000-8000-000000000001', (select space_id from txn_actor where who = 'owner'), 'owner-cat', 'Owner Cat', null),
  ('bbbbbbbb-3000-4000-8000-000000000001', (select space_id from txn_actor where who = 'other'), 'other-cat', 'Other Cat', null);

delete from realtime.messages where topic in (select topic from txn_actor);

select pg_temp.as_txn_actor('owner');
set local role authenticated;
select lives_ok(
  $$ insert into public.transactions (id, space_id, account_id, booked_date, amount_minor, currency, status, raw_description)
     select 'aaaaaaaa-4000-4000-8000-000000000001', space_id, 'aaaaaaaa-2000-4000-8000-000000000001',
            date '2026-10-05', -1250, 'GBP', 'posted', 'Coffee Shop'
     from txn_actor where who = 'owner' $$,
  'space_isolation_transactions: owner inserts Transaction in own Space with defaults'
);
select results_eq(
  $$ select kind, flow_type, locked_fields, splits_stale, synthetic, manual, removed_at, base_amount_minor, fingerprint
     from public.transactions where id = 'aaaaaaaa-4000-4000-8000-000000000001' $$,
  $$ values ('standard', 'uncategorised', '{}'::text[], false, false, false, null::timestamptz, null::bigint, null::text) $$,
  'transactions defaults: kind=standard, flow_type=uncategorised, locked_fields={}, flags false, removed_at/snapshot/fingerprint null'
);
select is(
  (select count(*)::int from public.transactions where id = 'aaaaaaaa-4000-4000-8000-000000000001'),
  1, 'space_isolation_transactions: owner reads own Transaction (positive control)'
);
select lives_ok(
  $$ select util.generate_transactions_fts('Coffee', 'Coffee', null) $$,
  'authenticated calls util.generate_transactions_fts (positive control)'
);
select results_eq(
  $$ select m.topic,
            m.payload ->> 'table',
            m.payload ->> 'operation',
            coalesce(m.payload -> 'record' ->> 'id', m.payload -> 'old_record' ->> 'id')
     from realtime.messages m
     where m.topic = (select topic from txn_actor where who = 'owner')
       and m.payload ->> 'table' = 'transactions'
       and coalesce(m.payload -> 'record' ->> 'id', m.payload -> 'old_record' ->> 'id') = 'aaaaaaaa-4000-4000-8000-000000000001' $$,
  $$ values (
       (select topic from txn_actor where who = 'owner'),
       'transactions',
       'INSERT',
       'aaaaaaaa-4000-4000-8000-000000000001'
     ) $$,
  'Realtime: Transaction INSERT reaches owner''s topic with table, operation and key'
);
update public.transactions set notes = 'Morning coffee' where id = 'aaaaaaaa-4000-4000-8000-000000000001';
select is(
  (select notes from public.transactions where id = 'aaaaaaaa-4000-4000-8000-000000000001'),
  'Morning coffee', 'space_isolation_transactions: owner updates own Transaction (positive control)'
);
select throws_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, status)
     select space_id, 'bbbbbbbb-2000-4000-8000-000000000001', date '2026-10-05', -100, 'USD', 'posted'
     from txn_actor where who = 'other' $$,
  '42501', null, 'space_isolation_transactions: owner cannot insert into another User''s Space'
);
select throws_ok(
  $$ update public.transactions set space_id = (select space_id from txn_actor where who = 'other')
     where id = 'aaaaaaaa-4000-4000-8000-000000000001' $$,
  '42501', null, 'space_isolation_transactions: owner cannot move a Transaction to another User''s Space'
);
select throws_ok(
  $$ delete from public.transactions where id = 'aaaaaaaa-4000-4000-8000-000000000001' $$,
  '42501', null, 'I4_provider_identity: authenticated cannot DELETE a Transaction (42501) [control:B07-S2-TXN-IDENTITY]'
);
select lives_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, status, category_id)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-05', -500, 'GBP', 'posted',
            '00000000-3000-4000-8000-000000000001'
     from txn_actor where who = 'owner' $$,
  'Category lineage as authenticated: global Category accepted'
);
select lives_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, status, category_id)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-05', -600, 'GBP', 'posted',
            'aaaaaaaa-3000-4000-8000-000000000001'
     from txn_actor where who = 'owner' $$,
  'Category lineage as authenticated: own Space Category accepted'
);
select throws_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, status, category_id)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-05', -700, 'GBP', 'posted',
            'bbbbbbbb-3000-4000-8000-000000000001'
     from txn_actor where who = 'owner' $$,
  '23514', null, 'Category lineage as authenticated: another Space''s Category refused on INSERT (23514) [control:B07-S2-TXN-LINEAGE]'
);
select throws_ok(
  $$ update public.transactions set category_id = 'bbbbbbbb-3000-4000-8000-000000000001'
     where id = 'aaaaaaaa-4000-4000-8000-000000000001' $$,
  '23514', null, 'Category lineage as authenticated: another Space''s Category refused on UPDATE (23514)'
);
reset role;

select pg_temp.as_txn_actor('other');
set local role authenticated;
insert into public.transactions (id, space_id, account_id, booked_date, amount_minor, currency, status)
select 'bbbbbbbb-4000-4000-8000-000000000001', space_id, 'bbbbbbbb-2000-4000-8000-000000000001',
       date '2026-10-05', -2500, 'USD', 'posted'
from txn_actor where who = 'other';
select is(
  (select count(*)::int from public.transactions where id = 'bbbbbbbb-4000-4000-8000-000000000001'),
  1, 'space_isolation_transactions: other User reads own Transaction (positive control)'
);
select is(
  (select count(*)::int from public.transactions where id = 'aaaaaaaa-4000-4000-8000-000000000001'),
  0, 'space_isolation_transactions: other User reads none of owner''s Transactions'
);
update public.transactions set notes = 'Hijacked' where id = 'aaaaaaaa-4000-4000-8000-000000000001';
select throws_ok(
  $$ delete from public.transactions where id = 'aaaaaaaa-4000-4000-8000-000000000001' $$,
  '42501', null, 'space_isolation_transactions: other User cannot DELETE owner''s Transaction (42501)'
);
select is(
  (select count(*)::int from realtime.messages where topic = (select topic from txn_actor where who = 'owner')),
  0, 'Realtime: other User sees no broadcast on owner''s topic'
);
reset role;

select is(
  (select notes from public.transactions where id = 'aaaaaaaa-4000-4000-8000-000000000001'),
  'Morning coffee', 'space_isolation_transactions: other User UPDATE leaves owner''s Transaction unchanged'
);

set local role anon;
select throws_ok('select * from public.transactions', '42501', null, 'anon is refused on transactions');
select throws_ok($$ select util.generate_transactions_fts('a', 'b', 'c') $$, '42501', null, 'anon cannot call util.generate_transactions_fts');
reset role;

set local role sumdoor_api;
select throws_ok('select * from public.transactions', '42501', null, 'sumdoor_api without role switch is refused on transactions');
reset role;

set local role sumdoor_service;
select lives_ok(
  $$ insert into public.transactions (id, space_id, account_id, booked_date, amount_minor, currency, status, category_id)
     select 'aaaaaaaa-4010-4000-8000-000000000010', space_id, 'aaaaaaaa-2000-4000-8000-000000000001',
            date '2026-10-05', -100, 'GBP', 'posted', '00000000-3000-4000-8000-000000000001'
     from txn_actor where who = 'owner';
     update public.transactions set category_id = 'aaaaaaaa-3000-4000-8000-000000000001', notes = 'Svc'
     where id = 'aaaaaaaa-4010-4000-8000-000000000010';
     delete from public.transactions where id = 'aaaaaaaa-4010-4000-8000-000000000010' $$,
  'sumdoor_service holds SELECT, INSERT, UPDATE and DELETE on transactions and accepts global and own-Space Categories'
);
select throws_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, status, category_id)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-05', -100, 'GBP', 'posted',
            'bbbbbbbb-3000-4000-8000-000000000001'
     from txn_actor where who = 'owner' $$,
  '23514', null, 'Category lineage as sumdoor_service (RLS-bypass role): another Space''s Category refused on INSERT (23514)'
);
select throws_ok(
  $$ update public.transactions set category_id = 'bbbbbbbb-3000-4000-8000-000000000001'
     where id = 'aaaaaaaa-4000-4000-8000-000000000001' $$,
  '23514', null, 'Category lineage as sumdoor_service (RLS-bypass role): another Space''s Category refused on UPDATE (23514)'
);
reset role;

set local role sumdoor_jobs;
select lives_ok(
  $$ insert into public.transactions (id, space_id, account_id, booked_date, amount_minor, currency, status)
     select 'aaaaaaaa-4011-4000-8000-000000000011', space_id, 'aaaaaaaa-2000-4000-8000-000000000001',
            date '2026-10-05', -200, 'GBP', 'posted'
     from txn_actor where who = 'owner';
     update public.transactions set notes = 'Jobs' where id = 'aaaaaaaa-4011-4000-8000-000000000011';
     delete from public.transactions where id = 'aaaaaaaa-4011-4000-8000-000000000011' $$,
  'sumdoor_jobs holds SELECT, INSERT, UPDATE and DELETE on transactions'
);
select throws_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, status)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-05', -200, 'USD', 'posted'
     from txn_actor where who = 'owner' $$,
  '23503', null, 'I12_account_identity_and_currency: sumdoor_jobs cannot store a Transaction in another currency than its Account (23503)'
);
reset role;

select lives_ok(
  $$ insert into public.transactions (space_id, account_id, provider_txn_id, booked_date, amount_minor, currency, status)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', 'prov-001', date '2026-10-06', -900, 'GBP', 'posted'
     from txn_actor where who = 'owner' $$,
  'transactions_identity_unique: first Provider row lands'
);
select throws_ok(
  $$ insert into public.transactions (space_id, account_id, provider_txn_id, booked_date, amount_minor, currency, status)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', 'prov-001', date '2026-10-06', -900, 'GBP', 'posted'
     from txn_actor where who = 'owner' $$,
  '23505', null, 'transactions_identity_unique: duplicate (account_id, provider_txn_id) fails 23505'
);
select lives_ok(
  $$ insert into public.transactions (space_id, account_id, provider_txn_id, booked_date, amount_minor, currency, status)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000002', 'prov-001', date '2026-10-06', -900, 'GBP', 'posted'
     from txn_actor where who = 'owner' $$,
  'transactions_identity_unique: same provider_txn_id on another Account lands'
);
select lives_ok(
  $$ insert into public.transactions (space_id, account_id, provider_txn_id, booked_date, amount_minor, currency, status) values
       ((select space_id from txn_actor where who = 'owner'), 'aaaaaaaa-2000-4000-8000-000000000001', null, date '2026-10-06', -100, 'GBP', 'posted'),
       ((select space_id from txn_actor where who = 'owner'), 'aaaaaaaa-2000-4000-8000-000000000001', null, date '2026-10-06', -100, 'GBP', 'posted') $$,
  'transactions_identity_unique: multiple rows on one Account with provider_txn_id null both land'
);
select throws_ok(
  $$ insert into public.transactions (space_id, account_id, provider_txn_id, booked_date, amount_minor, currency, status)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', '', date '2026-10-06', -100, 'GBP', 'posted'
     from txn_actor where who = 'owner' $$,
  '23514', null, 'transactions_identity_unique: empty provider_txn_id is refused (23514)'
);
select throws_ok(
  $$ insert into public.transactions (space_id, account_id, provider_txn_id, booked_date, amount_minor, currency, status)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', '   ', date '2026-10-06', -100, 'GBP', 'posted'
     from txn_actor where who = 'owner' $$,
  '23514', null, 'transactions_identity_unique: whitespace-only provider_txn_id is refused (23514)'
);
select throws_ok(
  $$ insert into public.transactions (space_id, account_id, provider_txn_id, booked_date, amount_minor, currency, status)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', E'\t\n', date '2026-10-06', -100, 'GBP', 'posted'
     from txn_actor where who = 'owner' $$,
  '23514', null, 'transactions_identity_unique: tab and newline provider_txn_id is refused (23514)'
);

insert into public.transactions (id, space_id, account_id, authorized_date, booked_date, amount_minor, currency, status) values
  ('aaaaaaaa-4020-4000-8000-000000000020', (select space_id from txn_actor where who = 'owner'), 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-01', date '2026-10-03', -100, 'GBP', 'posted'),
  ('aaaaaaaa-4021-4000-8000-000000000021', (select space_id from txn_actor where who = 'owner'), 'aaaaaaaa-2000-4000-8000-000000000001', null, date '2026-10-04', -100, 'GBP', 'posted'),
  ('aaaaaaaa-4022-4000-8000-000000000022', (select space_id from txn_actor where who = 'owner'), 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-02', null, -100, 'GBP', 'pending');

select results_eq(
  $$ select id, effective_date from public.transactions
     where id in (
       'aaaaaaaa-4020-4000-8000-000000000020',
       'aaaaaaaa-4021-4000-8000-000000000021',
       'aaaaaaaa-4022-4000-8000-000000000022'
     )
     order by id $$,
  $$ values
    ('aaaaaaaa-4020-4000-8000-000000000020'::uuid, date '2026-10-01'),
    ('aaaaaaaa-4021-4000-8000-000000000021'::uuid, date '2026-10-04'),
    ('aaaaaaaa-4022-4000-8000-000000000022'::uuid, date '2026-10-02') $$,
  'effective_date_is_generated: equals authorized_date when set, else booked_date [control:B07-S2-TXN-EFFECTIVE-DATE]'
);
select throws_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, effective_date, amount_minor, currency, status)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-05', date '2026-10-05', -100, 'GBP', 'posted'
     from txn_actor where who = 'owner' $$,
  '428C9', null, 'effective_date_is_generated: INSERT naming effective_date is refused (428C9)'
);
select throws_ok(
  $$ update public.transactions set effective_date = date '2026-10-09'
     where id = 'aaaaaaaa-4020-4000-8000-000000000020' $$,
  '428C9', null, 'effective_date_is_generated: UPDATE naming effective_date is refused (428C9)'
);
select throws_ok(
  $$ insert into public.transactions (space_id, account_id, authorized_date, booked_date, amount_minor, currency, status)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', null, null, -100, 'GBP', 'posted'
     from txn_actor where who = 'owner' $$,
  '23502', null, 'effective_date_is_generated: row with neither authorized_date nor booked_date fails 23502'
);

select throws_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, status)
     select space_id, null, date '2026-10-05', -100, 'GBP', 'posted'
     from txn_actor where who = 'owner' $$,
  '23502', null, 'transactions refuses null account_id (23502)'
);
select throws_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, status)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000003', date '2026-10-05', -100, 'XXX', 'posted'
     from txn_actor where who = 'owner' $$,
  '23514', null, 'I12_account_identity_and_currency: Transaction in XXX fails 23514 [control:B07-S2-TXN-CURRENCY]'
);
select throws_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, status)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-05', -100, 'USD', 'posted'
     from txn_actor where who = 'owner' $$,
  '23503', null, 'I12_account_identity_and_currency: Transaction in another currency than its Account fails 23503'
);
alter table public.accounts disable trigger accounts_currency_fixed;
select throws_ok(
  $$ update public.accounts set currency = 'USD' where id = 'aaaaaaaa-2000-4000-8000-000000000001' $$,
  '23503', null, 'I12_account_identity_and_currency: with trigger disabled, FK refuses accounts.currency change when a Transaction exists'
);
alter table public.accounts enable trigger accounts_currency_fixed;

select throws_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, status)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-05', -100, 'ZZZ', 'posted'
     from txn_actor where who = 'owner' $$,
  '23503', null, 'transactions refuses unknown currency code (23503)'
);
select throws_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, base_amount_minor, base_currency, fx_rate, fx_rate_date, status)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-05', -100, 'GBP', -100, 'ZZZ', 1.0, date '2026-10-05', 'posted'
     from txn_actor where who = 'owner' $$,
  '23503', null, 'transactions refuses unknown base_currency code (23503)'
);
select throws_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, base_amount_minor, base_currency, fx_rate, fx_rate_date, status)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-05', -100, 'GBP', -100, 'XXX', 1.0, date '2026-10-05', 'posted'
     from txn_actor where who = 'owner' $$,
  '23514', null, 'transactions refuses XXX in base_currency (23514)'
);
select throws_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, original_amount_minor, original_currency, status)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-05', -100, 'GBP', -120, 'ZZZ', 'posted'
     from txn_actor where who = 'owner' $$,
  '23503', null, 'transactions refuses unknown original_currency code (23503)'
);
select throws_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, original_amount_minor, original_currency, status)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-05', -100, 'GBP', -120, 'XXX', 'posted'
     from txn_actor where who = 'owner' $$,
  '23514', null, 'transactions refuses XXX in original_currency (23514)'
);
select lives_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, original_amount_minor, original_currency, status)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-05', -100, 'GBP', -118, 'EUR', 'posted'
     from txn_actor where who = 'owner' $$,
  'transactions accepts matching original_amount_minor and original_currency pair'
);
select throws_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, original_amount_minor, original_currency, status)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-05', -100, 'GBP', -118, null, 'posted'
     from txn_actor where who = 'owner' $$,
  '23514', null, 'transactions refuses original_amount_minor without original_currency (23514)'
);
select throws_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, original_amount_minor, original_currency, status)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-05', -100, 'GBP', null, 'EUR', 'posted'
     from txn_actor where who = 'owner' $$,
  '23514', null, 'transactions refuses original_currency without original_amount_minor (23514)'
);

select lives_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, base_amount_minor, base_currency, fx_rate, fx_rate_date, status)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-05', -1000, 'GBP', -1180, 'EUR', 1.1800000000, date '2026-10-05', 'posted'
     from txn_actor where who = 'owner' $$,
  'transactions accepts complete 4-column FX snapshot with positive rate'
);
select throws_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, base_amount_minor, base_currency, fx_rate, fx_rate_date, status)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-05', -1000, 'GBP', null, 'EUR', 1.18, date '2026-10-05', 'posted'
     from txn_actor where who = 'owner' $$,
  '23514', null, 'transactions refuses partial FX snapshot missing base_amount_minor (23514)'
);
select throws_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, base_amount_minor, base_currency, fx_rate, fx_rate_date, status)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-05', -1000, 'GBP', -1180, null, 1.18, date '2026-10-05', 'posted'
     from txn_actor where who = 'owner' $$,
  '23514', null, 'transactions refuses partial FX snapshot missing base_currency (23514)'
);
select throws_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, base_amount_minor, base_currency, fx_rate, fx_rate_date, status)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-05', -1000, 'GBP', -1180, 'EUR', null, date '2026-10-05', 'posted'
     from txn_actor where who = 'owner' $$,
  '23514', null, 'transactions refuses partial FX snapshot missing fx_rate (23514)'
);
select throws_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, base_amount_minor, base_currency, fx_rate, fx_rate_date, status)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-05', -1000, 'GBP', -1180, 'EUR', 1.18, null, 'posted'
     from txn_actor where who = 'owner' $$,
  '23514', null, 'transactions refuses partial FX snapshot missing fx_rate_date (23514)'
);
select throws_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, base_amount_minor, base_currency, fx_rate, fx_rate_date, status)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-05', -1000, 'GBP', -1180, 'EUR', 0, date '2026-10-05', 'posted'
     from txn_actor where who = 'owner' $$,
  '23514', null, 'transactions refuses zero fx_rate (23514)'
);
select throws_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, base_amount_minor, base_currency, fx_rate, fx_rate_date, status)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-05', -1000, 'GBP', -1180, 'EUR', -1.18, date '2026-10-05', 'posted'
     from txn_actor where who = 'owner' $$,
  '23514', null, 'transactions refuses negative fx_rate (23514)'
);
select throws_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, base_amount_minor, base_currency, fx_rate, fx_rate_date, status)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-05', -1000, 'GBP', -1180, 'EUR', 'NaN'::numeric, date '2026-10-05', 'posted'
     from txn_actor where who = 'owner' $$,
  '23514', null, 'transactions refuses NaN fx_rate (23514)'
);
select throws_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, base_amount_minor, base_currency, fx_rate, fx_rate_date, status)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-05', -1000, 'GBP', -1180, 'EUR', 'Infinity'::numeric, date '2026-10-05', 'posted'
     from txn_actor where who = 'owner' $$,
  '22003', null, 'transactions refuses Infinity fx_rate (22003)'
);
select throws_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, base_amount_minor, base_currency, fx_rate, fx_rate_date, status)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-05', -1000, 'GBP', -1180, 'EUR', '-Infinity'::numeric, date '2026-10-05', 'posted'
     from txn_actor where who = 'owner' $$,
  '22003', null, 'transactions refuses -Infinity fx_rate (22003)'
);

select throws_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-05', -100, 'GBP'
     from txn_actor where who = 'owner' $$,
  '23502', null, 'transactions refuses omitted status (no SQL default, 23502)'
);
select throws_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, status)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-05', -100, 'GBP', 'settled'
     from txn_actor where who = 'owner' $$,
  '23514', null, 'transactions refuses invalid status (23514)'
);
select throws_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, status, kind)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-05', -100, 'GBP', 'posted', 'other'
     from txn_actor where who = 'owner' $$,
  '23514', null, 'transactions refuses invalid kind (23514)'
);
select throws_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, status, flow_type)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-05', -100, 'GBP', 'posted', 'spend'
     from txn_actor where who = 'owner' $$,
  '23514', null, 'transactions refuses invalid flow_type (23514)'
);
select throws_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, status, flow_type_override)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-05', -100, 'GBP', 'posted', 'spend'
     from txn_actor where who = 'owner' $$,
  '23514', null, 'transactions refuses invalid flow_type_override (23514)'
);
select throws_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, status, method)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-05', -100, 'GBP', 'posted', 'crypto'
     from txn_actor where who = 'owner' $$,
  '23514', null, 'transactions refuses invalid method (23514)'
);
select throws_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, status, provider_mode)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-05', -100, 'GBP', 'posted', 'refund'
     from txn_actor where who = 'owner' $$,
  '23514', null, 'transactions refuses invalid provider_mode (23514)'
);
select throws_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, status, country_code, country_source)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-05', -100, 'GBP', 'posted', 'GB', 'gps'
     from txn_actor where who = 'owner' $$,
  '23514', null, 'transactions refuses invalid country_source (23514)'
);
select throws_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, status, country_code, country_source)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-05', -100, 'GBP', 'posted', 'GB', null
     from txn_actor where who = 'owner' $$,
  '23514', null, 'transactions refuses country_code without country_source (23514)'
);
select throws_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, status, country_code, country_source)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-05', -100, 'GBP', 'posted', null, 'mcc'
     from txn_actor where who = 'owner' $$,
  '23514', null, 'transactions refuses country_source without country_code (23514)'
);
select throws_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, status, country_code, country_source)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-05', -100, 'GBP', 'posted', 'ZZ', 'mcc'
     from txn_actor where who = 'owner' $$,
  '23503', null, 'transactions refuses unknown country_code (23503)'
);
select throws_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, status, country_code, country_source, country_confidence)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-05', -100, 'GBP', 'posted', 'GB', 'mcc', 101
     from txn_actor where who = 'owner' $$,
  '23514', null, 'transactions refuses country_confidence above 100 (23514)'
);
select throws_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, status, country_code, country_source, country_confidence)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-05', -100, 'GBP', 'posted', 'GB', 'mcc', -1
     from txn_actor where who = 'owner' $$,
  '23514', null, 'transactions refuses negative country_confidence (23514)'
);
select throws_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, status, country_code, country_source, country_confidence)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-05', -100, 'GBP', 'posted', null, null, 80
     from txn_actor where who = 'owner' $$,
  '23514', null, 'transactions refuses country_confidence when country_code is null (23514)'
);
select throws_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, status, lat, lon)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-05', -100, 'GBP', 'posted', 51.5, null
     from txn_actor where who = 'owner' $$,
  '23514', null, 'transactions refuses lat without lon (23514)'
);
select throws_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, status, lat, lon)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-05', -100, 'GBP', 'posted', 'NaN'::double precision, 0.0
     from txn_actor where who = 'owner' $$,
  '23514', null, 'transactions refuses NaN latitude (23514)'
);
select throws_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, status, lat, lon)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-05', -100, 'GBP', 'posted', 51.5, 181.0
     from txn_actor where who = 'owner' $$,
  '23514', null, 'transactions refuses longitude outside -180..180 (23514)'
);
select lives_ok(
  $$ insert into public.transactions (
       space_id, account_id, booked_date, amount_minor, currency, status, kind, flow_type,
       flow_type_override, method, provider_mode, country_code, country_source, country_confidence,
       lat, lon
     )
     select (select space_id from txn_actor where who = 'owner'),
            'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-05', -100, 'GBP',
            v.st, v.k, v.ft, v.fto, v.m, v.pm, v.cc, v.cs, v.conf, v.la, v.lo
     from (values
       ('pending',      'standard',         'income',                  'income',                  'payment',       'normal',   'GB', 'provider_location', 100::smallint, 51.5074::double precision, -0.1278::double precision),
       ('posted',       'transfer',         'essential_regular',       'essential_regular',       'card_purchase', 'fee',      'FR', 'merchant',          80::smallint,  null::double precision,    null::double precision),
       ('excluded',     'cc_payment',       'discretionary_irregular', 'discretionary_irregular', 'card_atm',      'transfer', 'US', 'original_currency', 60::smallint,  null::double precision,    null::double precision),
       ('needs_review', 'cash_advance',     'fees_interest',           'fees_interest',           'transfer',      null,       'DE', 'mcc',               0::smallint,   null::double precision,    null::double precision),
       ('posted',       'balance_transfer', 'savings_investment',      'savings_investment',      'ach',           null,       null, null,                null::smallint, null::double precision,   null::double precision),
       ('posted',       'loan_payment',     'loan_principal',          'loan_principal',          'wire',          null,       null, null,                null::smallint, null::double precision,   null::double precision),
       ('posted',       'loan_interest',    'refund',                  'refund',                  'deposit',       null,       null, null,                null::smallint, null::double precision,   null::double precision),
       ('posted',       'refund',           'transfer',                'transfer',                'interest',      null,       null, null,                null::smallint, null::double precision,   null::double precision),
       ('posted',       'adjustment',       'uncategorised',           'uncategorised',           'fee',           null,       null, null,                null::smallint, null::double precision,   null::double precision),
       ('posted',       'cash_withdrawal',  'uncategorised',           null,                      'other',         null,       null, null,                null::smallint, null::double precision,   null::double precision),
       ('posted',       'standard',         'uncategorised',           null,                      'unknown',       null,       null, null,                null::smallint, null::double precision,   null::double precision)
     ) v(st, k, ft, fto, m, pm, cc, cs, conf, la, lo) $$,
  'transactions accepts every valid value of all 7 vocabularies plus valid country, confidence and coordinates'
);

select lives_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, status, fingerprint)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-05', -100, 'GBP', 'posted',
            repeat('a1b2c3d4', 8)
     from txn_actor where who = 'owner' $$,
  'transactions accepts a 64 lower-case hexadecimal fingerprint'
);
select throws_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, status, fingerprint)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-05', -100, 'GBP', 'posted',
            repeat('A1B2C3D4', 8)
     from txn_actor where who = 'owner' $$,
  '23514', null, 'transactions refuses an upper-case hexadecimal fingerprint (23514)'
);
select throws_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, status, fingerprint)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-05', -100, 'GBP', 'posted',
            repeat('a', 63)
     from txn_actor where who = 'owner' $$,
  '23514', null, 'transactions refuses a 63-character fingerprint (23514)'
);

select lives_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, status, locked_fields)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-05', -100, 'GBP', 'posted',
            array['notes', 'category_id']
     from txn_actor where who = 'owner' $$,
  'transactions accepts 1-D non-null locked_fields'
);
select throws_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, status, locked_fields)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-05', -100, 'GBP', 'posted',
            array['notes', null]
     from txn_actor where who = 'owner' $$,
  '23514', null, 'transactions refuses a NULL element in locked_fields (23514)'
);
select throws_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, status, locked_fields)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-05', -100, 'GBP', 'posted',
            array[array['notes']]
     from txn_actor where who = 'owner' $$,
  '23514', null, 'transactions refuses a 2-D array in locked_fields (23514)'
);

select throws_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, status)
     select space_id, 'bbbbbbbb-2000-4000-8000-000000000001', date '2026-10-05', -100, 'USD', 'posted'
     from txn_actor where who = 'owner' $$,
  '23503', null, 'transactions refuses another Space''s Account (23503)'
);
select throws_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, status, merged_into_id)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-05', -100, 'GBP', 'posted',
            'bbbbbbbb-4000-4000-8000-000000000001'
     from txn_actor where who = 'owner' $$,
  '23503', null, 'transactions refuses merged_into_id in another Space (23503)'
);
select lives_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, status, merged_into_id)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-05', -100, 'GBP', 'posted',
            'aaaaaaaa-4000-4000-8000-000000000001'
     from txn_actor where who = 'owner' $$,
  'transactions accepts merged_into_id in the same Space'
);
select throws_ok(
  $$ insert into public.transactions (id, space_id, account_id, booked_date, amount_minor, currency, status, merged_into_id)
     select 'aaaaaaaa-4030-4000-8000-000000000030', space_id, 'aaaaaaaa-2000-4000-8000-000000000001',
            date '2026-10-05', -100, 'GBP', 'posted', 'aaaaaaaa-4030-4000-8000-000000000030'
     from txn_actor where who = 'owner' $$,
  '23514', null, 'transactions refuses self-referential merged_into_id (23514)'
);
select throws_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, status, superseded_by_id)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-05', -100, 'GBP', 'pending',
            'bbbbbbbb-4000-4000-8000-000000000001'
     from txn_actor where who = 'owner' $$,
  '23503', null, 'transactions refuses superseded_by_id in another Space (23503)'
);
select lives_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, status, superseded_by_id)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-05', -100, 'GBP', 'pending',
            'aaaaaaaa-4000-4000-8000-000000000001'
     from txn_actor where who = 'owner' $$,
  'transactions accepts superseded_by_id in the same Space'
);
select throws_ok(
  $$ insert into public.transactions (id, space_id, account_id, booked_date, amount_minor, currency, status, superseded_by_id)
     select 'aaaaaaaa-4031-4000-8000-000000000031', space_id, 'aaaaaaaa-2000-4000-8000-000000000001',
            date '2026-10-05', -100, 'GBP', 'pending', 'aaaaaaaa-4031-4000-8000-000000000031'
     from txn_actor where who = 'owner' $$,
  '23514', null, 'transactions refuses self-referential superseded_by_id (23514)'
);
select throws_ok(
  $$ insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, status, category_id)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-05', -100, 'GBP', 'posted',
            'ffffffff-ffff-4fff-8fff-ffffffffffff'
     from txn_actor where who = 'owner' $$,
  '23503', null, 'transactions refuses non-existent category_id with FK error (23503)'
);

select throws_ok(
  $$ delete from public.categories where id = 'aaaaaaaa-3000-4000-8000-000000000001' $$,
  '23503', null, 'deleting a Category referenced by a Transaction is refused (23503)'
);
select throws_ok(
  $$ update public.categories
     set space_id = (select space_id from txn_actor where who = 'other')
     where id = 'aaaaaaaa-3000-4000-8000-000000000001' $$,
  '23514', null, 'Category lineage: moving a Space Category to another Space while Transactions reference it is refused (23514)'
);
select throws_ok(
  $$ update public.categories
     set space_id = (select space_id from txn_actor where who = 'other'),
         name = 'Moved Global', labels = null, system = false
     where id = '00000000-3000-4000-8000-000000000001' $$,
  '23514', null, 'Category lineage: moving a global Category into another Space while Transactions reference it is refused (23514)'
);
select lives_ok(
  $$ insert into public.categories (id, space_id, slug, name)
     select 'aaaaaaaa-3009-4000-8000-000000000009', space_id, 'owner-cat-promote', 'Promote Cat'
     from txn_actor where who = 'owner';
     insert into public.transactions (space_id, account_id, booked_date, amount_minor, currency, status, category_id)
     select space_id, 'aaaaaaaa-2000-4000-8000-000000000001', date '2026-10-05', -100, 'GBP', 'posted',
            'aaaaaaaa-3009-4000-8000-000000000009'
     from txn_actor where who = 'owner';
     update public.categories
     set space_id = null, name = null, labels = '{"en-GB":"Promoted Cat"}'::jsonb
     where id = 'aaaaaaaa-3009-4000-8000-000000000009' $$,
  'Category lineage: promoting a Space Category referenced by Transactions to global succeeds'
);
select throws_ok(
  $$ delete from public.accounts where id = 'aaaaaaaa-2000-4000-8000-000000000001' $$,
  '23503', null, 'deleting an Account referenced by a Transaction is refused (23503)'
);

insert into public.accounts (id, space_id, name, kind, classification, currency)
select 'cccccccc-2000-4000-8000-000000000001', space_id, 'Cascade Acc', 'checking', 'asset', 'GBP'
from txn_actor where who = 'cascade';
insert into public.categories (id, space_id, slug, name)
select 'cccccccc-3000-4000-8000-000000000001', space_id, 'cascade-cat', 'Cascade Cat'
from txn_actor where who = 'cascade';
insert into public.transactions (id, space_id, account_id, booked_date, amount_minor, currency, status, category_id)
select 'cccccccc-4000-4000-8000-000000000001', space_id, 'cccccccc-2000-4000-8000-000000000001',
       date '2026-10-05', -1500, 'GBP', 'posted', 'cccccccc-3000-4000-8000-000000000001'
from txn_actor where who = 'cascade';
insert into public.transactions (id, space_id, account_id, booked_date, amount_minor, currency, status, merged_into_id)
select 'cccccccc-4000-4000-8000-000000000002', space_id, 'cccccccc-2000-4000-8000-000000000001',
       date '2026-10-05', -1500, 'GBP', 'posted', 'cccccccc-4000-4000-8000-000000000001'
from txn_actor where who = 'cascade';
insert into public.transactions (id, space_id, account_id, authorized_date, amount_minor, currency, status, superseded_by_id)
select 'cccccccc-4000-4000-8000-000000000003', space_id, 'cccccccc-2000-4000-8000-000000000001',
       date '2026-10-04', -1500, 'GBP', 'pending', 'cccccccc-4000-4000-8000-000000000001'
from txn_actor where who = 'cascade';

select lives_ok(
  $$ delete from auth.users where id = '33333333-3333-4333-8333-333333333333' $$,
  'deleting the auth user cascades cleanly across transactions, Space Categories and Accounts'
);
select results_eq(
  $$ select
       (select count(*)::int from public.transactions where id in (
          'cccccccc-4000-4000-8000-000000000001',
          'cccccccc-4000-4000-8000-000000000002',
          'cccccccc-4000-4000-8000-000000000003'
       )),
       (select count(*)::int from public.categories where id = 'cccccccc-3000-4000-8000-000000000001'),
       (select count(*)::int from public.accounts where id = 'cccccccc-2000-4000-8000-000000000001') $$,
  $$ values (0, 0, 0) $$,
  'deleting the auth user leaves zero rows across transactions, categories and accounts'
);

select * from finish();
rollback;
