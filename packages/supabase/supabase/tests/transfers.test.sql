-- Context: Ledger · Block: B14/S1 · Band: 10–17
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
grant sumdoor_api, sumdoor_service, sumdoor_jobs to postgres with set true, inherit false;
grant usage on schema extensions to sumdoor_api;

select plan(116);

create function pg_temp.tx(n integer) returns uuid language sql immutable as $$
  select ('00000000-0000-4000-8141-' || lpad(n::text, 12, '0'))::uuid
$$;
grant execute on function pg_temp.tx(integer) to public;

create temp table fixture on commit drop as
  select t.space_id, t.id as outflow, pg_temp.tx(v.credit) as inflow, pg_temp.tx(v.fee) as fee,
         gen_random_uuid() as pair_id, v.n, json_build_object(
           'sub', s.owner_id, 'role', 'authenticated', 'aal', 'aal1'
         )::text as claims
  from (values (1, 2, 3), (4, 5, 3), (101, 102, 103)) v(n, credit, fee)
  join public.transactions t on t.id = pg_temp.tx(v.n)
  join public.spaces s on s.id = t.space_id;
grant select on fixture to authenticated, sumdoor_service, sumdoor_jobs;

select results_eq(
  $$ select count(*), count(distinct a.space_id), count(distinct b.account_id),
            count(*) filter (where t.status = 'needs_review'),
            count(*) filter (where t.fx_rate_date = t.effective_date and t.base_currency = s.base_currency
              and t.fx_rate = round(r.quote_rate / r.base_rate, 10)
              and t.base_amount_minor = round(t.amount_minor * t.fx_rate))
     from public.transactions t join public.accounts a on a.id = t.account_id and a.space_id = t.space_id
     join public.spaces s on s.id = a.space_id
     join public.account_balances_daily b on b.account_id = a.id and b.space_id = a.space_id
       and b.date = t.effective_date and b.balance_minor = a.current_minor
     cross join lateral util.fx_rates_on(t.effective_date, t.currency, s.base_currency) r
     where t.id::text like '00000000-0000-4000-8141-%' $$,
  $$ values (9::bigint, 2::bigint, 6::bigint, 1::bigint, 9::bigint) $$,
  '[control:B14-SEED] two Spaces have candidate legs, Daily balances and complete B12 snapshots');

select is((select count(*) from pg_class where relrowsecurity and relforcerowsecurity and oid in
  ('public.transfers'::regclass, 'public.transfer_suggestions'::regclass, 'public.rejected_transfers'::regclass)),
  3::bigint, 'all three tables force RLS');

select results_eq(
  $$ select r, t, string_agg(p, ',' order by p)
     from unnest(array['anon','authenticated','sumdoor_api','sumdoor_service','sumdoor_jobs']) r
     cross join unnest(array['transfers','transfer_suggestions','rejected_transfers']) t
     cross join unnest(array['SELECT','INSERT','UPDATE','DELETE','REFERENCES','TRIGGER','TRUNCATE']) p
     where has_table_privilege(r, 'public.' || t, p)
     group by r, t order by r, t $$,
  $$ values ('authenticated','rejected_transfers','DELETE,INSERT,SELECT,UPDATE'),
            ('authenticated','transfer_suggestions','SELECT,UPDATE'),
            ('authenticated','transfers','DELETE,INSERT,SELECT,UPDATE'),
            ('sumdoor_jobs','rejected_transfers','DELETE,SELECT,UPDATE'),
            ('sumdoor_jobs','transfer_suggestions','INSERT,SELECT,UPDATE'),
            ('sumdoor_jobs','transfers','INSERT,SELECT,UPDATE'),
            ('sumdoor_service','rejected_transfers','DELETE,SELECT,UPDATE'),
            ('sumdoor_service','transfer_suggestions','INSERT,SELECT,UPDATE'),
            ('sumdoor_service','transfers','INSERT,SELECT,UPDATE') $$,
  '[control:B14-GRANTS] exact pair, review and refusal privileges for every runtime role');

create function pg_temp.link(candidate integer, with_fee boolean) returns void language plpgsql as $$
begin
  insert into public.transfers (id, space_id, outflow_txn_id, inflow_txn_id, kind, status, score,
                                evidence, fee_txn_ids, fx_rate_date, updated_at)
  select pair_id, space_id, outflow, inflow, 'transfer', 'confirmed', 0, '{"own_account":true}',
         case when with_fee then array[fee] else '{}'::uuid[] end, date '2025-11-02', timestamptz '2025-01-01T00:00:00Z'
  from fixture where n = candidate;
  update public.transactions t set transfer_id = f.pair_id, kind = 'transfer'
  from fixture f where f.n = candidate and t.space_id = f.space_id and t.id in (f.outflow, f.inflow);
  set constraints all immediate;
  set constraints all deferred;
end;
$$;
grant execute on function pg_temp.link(integer, boolean) to authenticated, sumdoor_service, sumdoor_jobs;

select results_eq(
  $$ select a.attname from pg_trigger g
     join pg_attribute a on a.attrelid = g.tgrelid and a.attnum = any(g.tgattr)
     where g.tgrelid = 'public.transactions'::regclass and g.tgname = 'transactions_pair_guard'
       and a.attname in ('notes', 'flow_type') $$,
  $$ values ('flow_type'::name) $$, 'the pair guard watches flow_type and leaves notes unwatched');

create temp table fee_writes (target text) on commit drop;
grant insert on fee_writes to sumdoor_service;
create function pg_temp.record_fee_write() returns trigger language plpgsql as $$
begin
  insert into pg_temp.fee_writes values (tg_argv[0]);
  return null;
end;
$$;
create trigger fee_flow_write after update of flow_type on public.transactions
  for each row when (new.id = pg_temp.tx(3)) execute function pg_temp.record_fee_write('flow_type');
create trigger fee_notes_write after update of notes on public.transactions
  for each row when (new.id = pg_temp.tx(3)) execute function pg_temp.record_fee_write('notes');

set local role sumdoor_service;
select throws_ok($$
  insert into public.transfers (space_id, outflow_txn_id, inflow_txn_id, kind, status, score)
  select space_id, outflow, inflow, 'transfer', 'confirmed', 1 from fixture where n = 1;
  set constraints all immediate
$$, '23514', null, '[control:B14-PAIR] I2_transfer_legs_and_derived_spread: a pair without back-links fails at commit');
select throws_ok($$
  insert into public.transfers (space_id, outflow_txn_id, inflow_txn_id, kind, status, score)
  select space_id, outflow, pg_temp.tx(102), 'transfer', 'confirmed', 1 from fixture where n = 1;
  set constraints all immediate
$$, '23503', null, 'I2: BYPASSRLS cannot link a leg in another Space');
select throws_ok($$
  update public.transactions set transfer_id = gen_random_uuid() where id = pg_temp.tx(1);
  set constraints all immediate
$$, '23503', null, 'I2: a Transaction cannot point to a missing pair');
select is((select count(*) from public.transactions where transfer_id is not null), 0::bigint,
  'failed links leave no pointer');
select is_empty('select * from public.transfers', 'failed links leave no pair');

select throws_ok(format($$
  do $test$
  begin
    update public.transactions set status = %L where id = pg_temp.tx(%s);
    perform pg_temp.link(1, true);
    raise exception 'linked an invalid Transaction';
  end
  $test$
$$, status, n), '23514', null, 'I2: a new pair refuses a ' || part || ' with status ' || status)
from (values (1, 'debit'), (2, 'credit'), (3, 'fee')) candidate(n, part)
cross join (values ('excluded'), ('needs_review')) invalid(status);

select lives_ok('select pg_temp.link(1, false)', 'service links both legs at score 0');
insert into public.transfer_suggestions (space_id, a_id, b_id, kind, status, score, updated_at)
select space_id, outflow, inflow, 'transfer', 'open', 0, timestamptz '2025-01-01T00:00:00Z' from fixture where n = 1;
update public.transfer_suggestions set score = 1;
update public.transfers set score = 1, status = 'auto';
select cmp_ok((select updated_at from public.transfers), '>', timestamptz '2025-01-01T00:00:00Z',
  'updating the pair advances updated_at');
select cmp_ok((select updated_at from public.transfer_suggestions), '>', timestamptz '2025-01-01T00:00:00Z',
  'updating the suggestion advances updated_at');
select results_eq($$ select t.score, s.score from public.transfers t join public.transfer_suggestions s using (space_id) $$,
  $$ values (1::numeric, 1::numeric) $$, '[control:B14-REVIEW] service can write scores 0 and 1 in both tables');

set local role sumdoor_jobs;
select lives_ok('select pg_temp.link(101, true)', 'jobs can link the other Space and a fee');
insert into public.transfer_suggestions (space_id, a_id, b_id, kind, status, score)
select space_id, outflow, inflow, 'cc_payment', 'open', 1 from fixture where n = 101;
update public.transfer_suggestions set status = 'accepted' where a_id = pg_temp.tx(101);
update public.transfers set score = 1 where outflow_txn_id = pg_temp.tx(101);
select results_eq($$ select t.score, s.status from public.transfers t join public.transfer_suggestions s using (space_id)
                      where s.a_id = pg_temp.tx(101) $$, $$ values (1::numeric, 'accepted') $$,
  'jobs can read and update both tables');

set local role authenticated;
select set_config('request.jwt.claims', (select claims from fixture where n = 1), true);
select lives_ok('select pg_temp.link(4, true)', 'owner links an FX pair and a real fee');
update public.transfers set fx_spread_minor = 0, fx_spread_currency = 'GBP' where outflow_txn_id = pg_temp.tx(4);
update public.transfer_suggestions set status = 'rejected' where a_id = pg_temp.tx(1);
insert into public.rejected_transfers (space_id, a_id, b_id, reason)
select space_id, outflow, inflow, 'different_move' from fixture where n = 1;
select results_eq(
  $$ select (select count(*) from public.transfers), (select fx_spread_minor from public.transfers where outflow_txn_id = pg_temp.tx(4)),
            (select status from public.transfer_suggestions), (select reason from public.rejected_transfers) $$,
  $$ values (2::bigint, 0::bigint, 'rejected', 'different_move') $$,
  '[control:B14-SPACE] owner reads the linked cost, review decision and refusal only in their Space');
select throws_ok($$ insert into public.transfer_suggestions (space_id, a_id, b_id, kind, status, score)
  select space_id, outflow, inflow, 'transfer', 'open', 1 from fixture where n = 4 $$,
  '42501', null, 'review cannot create a suggestion');

select set_config('request.jwt.claims', (select claims from fixture where n = 101), true);
select results_eq(
  $$ select (select outflow_txn_id from public.transfers), (select a_id from public.transfer_suggestions),
            (select count(*) from public.rejected_transfers) $$,
  $$ select pg_temp.tx(101), pg_temp.tx(101), 0::bigint $$, 'other User sees their own pair and review only');
select is_empty(format('update public.%I set id = id where space_id = (select space_id from fixture where n = 1) returning id', t),
  'other User cannot update ' || t)
from unnest(array['transfers','transfer_suggestions','rejected_transfers']) t;
select throws_ok($$ insert into public.rejected_transfers (space_id, a_id, b_id)
  select space_id, outflow, inflow from fixture where n = 4 $$, '42501', null, 'other User cannot create a foreign refusal');
select throws_ok($$ insert into public.transfers (space_id, outflow_txn_id, inflow_txn_id, kind, status, score)
  select space_id, outflow, inflow, 'transfer', 'confirmed', 1 from fixture where n = 1 $$,
  '42501', null, 'other User cannot create a foreign pair');

set local role anon;
select throws_ok(format('select * from public.%I', t), '42501', null, 'anonymous access denied on ' || t)
from unnest(array['transfers','transfer_suggestions','rejected_transfers']) t;

set local role sumdoor_service;
set constraints all immediate;

select throws_ok(format('update public.%I set score = %s', t, value), code, null,
  t || ' refuses score ' || value)
from unnest(array['transfers','transfer_suggestions']) t
cross join (values ('null','23502'), ('-0.0001','23514'), ('1.0001','23514')) invalid(value, code);
select throws_ok(format('update public.%I set %s', t, change), '23514', null,
  t || ' refuses ' || change)
from unnest(array['transfers','transfer_suggestions']) t
cross join (values ($$kind = 'standard'$$), ($$status = 'invalid'$$),
                   ($$evidence = '{"description":"fixture"}'$$), ($$evidence = '{"own_account":"fixture"}'$$)) invalid(change);

select throws_ok($$ insert into public.transfers (space_id, outflow_txn_id, inflow_txn_id, kind, status, score)
  select space_id, outflow, pg_temp.tx(6), 'transfer', 'auto', 1 from fixture where n = 1 $$,
  '23505', null, 'I2: an outflow cannot serve a second pair');
select throws_ok($$ insert into public.transfers (space_id, outflow_txn_id, inflow_txn_id, kind, status, score)
  select space_id, pg_temp.tx(6), inflow, 'transfer', 'auto', 1 from fixture where n = 1 $$,
  '23505', null, 'I2: an inflow cannot serve a second pair');
select throws_ok(format('update public.transfers set %s where outflow_txn_id = pg_temp.tx(1)', change),
  '23514', null, 'I2: pair refuses ' || change)
from (values
  ('inflow_txn_id = outflow_txn_id'), ('inflow_txn_id = pg_temp.tx(6)'),
  ($$kind = 'cc_payment'$$), ($$fx_rate_date = date '2025-11-01'$$),
  ('fx_spread_minor = 100'), ($$fx_spread_currency = 'GBP'$$),
  ($$fx_spread_minor = 100, fx_spread_currency = 'XXX'$$)
) invalid(change);

select lives_ok($$
  update public.transactions set status = 'pending' where id in (pg_temp.tx(1), pg_temp.tx(2), pg_temp.tx(3));
  update public.transactions set status = 'posted' where id in (pg_temp.tx(1), pg_temp.tx(2), pg_temp.tx(3))
$$, 'I5: linked legs and fees can move from pending to posted');
select throws_ok(format('update public.transactions set status = %L where id = pg_temp.tx(%s)', status, n),
  '23514', null, 'I2: a linked ' || part || ' cannot become ' || status)
from (values (1, 'debit'), (2, 'credit'), (3, 'fee')) linked(n, part)
cross join (values ('excluded'), ('needs_review')) invalid(status);

select lives_ok('update public.transactions set synthetic = true where id = pg_temp.tx(2)',
  'I2: one synthetic mirror can pair with a real leg');
select throws_ok('update public.transactions set synthetic = true where id = pg_temp.tx(1)',
  '23514', null, 'I2: both legs cannot be synthetic');
update public.transactions set synthetic = false where id in (pg_temp.tx(1), pg_temp.tx(2));

select throws_ok(format('update public.transactions set %s where id = pg_temp.tx(%s)', change, n),
  '23514', null, 'I2: linked Transaction refuses ' || change)
from (values
  (1, 'amount_minor = 1'), (2, 'amount_minor = -1'), (1, 'amount_minor = 0'), (2, 'amount_minor = 0'),
  (1, $$amount_minor = null, status = 'needs_review'$$), (2, $$amount_minor = null, status = 'needs_review'$$),
  (1, 'account_id = (select account_id from public.transactions where id = pg_temp.tx(2))'),
  (2, 'transfer_id = null'), (1, $$kind = 'cc_payment'$$), (1, $$authorized_date = date '2025-11-01'$$),
  (1, 'merged_into_id = pg_temp.tx(4)'), (2, 'superseded_by_id = pg_temp.tx(5)'), (2, 'removed_at = now()'),
  (6, 'transfer_id = (select pair_id from fixture where n = 1)')
) invalid(n, change);
select throws_ok($$ insert into public.transactions
    (space_id, account_id, currency, booked_date, amount_minor, status, kind, transfer_id)
    select space_id, account_id, currency, booked_date, amount_minor, status, kind, transfer_id
    from public.transactions where id = pg_temp.tx(1) $$,
  '23514', null, 'I2: a new Transaction cannot join an existing pair as a third leg');
select throws_ok($$ update public.transactions set transfer_id = (select pair_id from fixture where n = 101)
                    where id = pg_temp.tx(6) $$, '23503', null, 'I2: even service cannot point to a foreign pair');
select throws_ok($$ delete from public.transactions where id = pg_temp.tx(4) $$,
  '23503', null, 'I2: a linked leg cannot disappear');

select throws_ok(format('update public.transfers set fee_txn_ids = %s where outflow_txn_id = pg_temp.tx(4)', fees),
  '23514', null, 'I2: invalid fee array ' || fees)
from (values
  ('array[null::uuid]'), ('array[[pg_temp.tx(3)]]'), ('array[pg_temp.tx(3),pg_temp.tx(3)]'),
  ('array[pg_temp.tx(4)]'), ('array[pg_temp.tx(5)]'), ('array[pg_temp.tx(103)]'),
  ('array[pg_temp.tx(6)]'), ('array[gen_random_uuid()]')
) invalid(fees);
select throws_ok($$ update public.transfers set fee_txn_ids = array[pg_temp.tx(3)] where outflow_txn_id = pg_temp.tx(1) $$,
  '23514', null, '[control:B14-FEES] I2: two pairs cannot count the same fee');
select throws_ok(format('update public.transactions set %s where id = pg_temp.tx(3)', change),
  '23514', null, 'I2: referenced fee refuses ' || change)
from (values
  ('synthetic = true'), ('manual = true'), ($$flow_type = 'transfer'$$), ('amount_minor = 1'), ('provider_mode = null, method = null'),
  ('merged_into_id = pg_temp.tx(4)'), ('superseded_by_id = pg_temp.tx(5)'), ('removed_at = now()'),
  ('id = gen_random_uuid()')
) invalid(change);
select throws_ok('delete from public.transactions where id = pg_temp.tx(3)',
  '23514', null, 'I2: removing a referenced fee fails');

insert into public.transfer_suggestions (space_id, a_id, b_id, kind, status, score)
select space_id, outflow, inflow, 'transfer', 'open', 1 from fixture where n = 1;
select is((select count(*) from public.transfer_suggestions where a_id = pg_temp.tx(1)), 2::bigint,
  'closed review history can coexist with one open suggestion');
select throws_ok($$ update public.transfer_suggestions set status = 'open' where status = 'rejected' $$,
  '23505', null, 'one open suggestion per pair');
select throws_ok(format('update public.%I set a_id = b_id, b_id = a_id', t), '23514', null,
  t || ' requires ordered ids')
from unnest(array['transfer_suggestions','rejected_transfers']) t;
select throws_ok(format('update public.%I set b_id = pg_temp.tx(102) where a_id = pg_temp.tx(1)', t),
  '23503', null, t || ' refuses foreign candidates under BYPASSRLS')
from unnest(array['transfer_suggestions','rejected_transfers']) t;

set local role authenticated;
select set_config('request.jwt.claims', (select claims from fixture where n = 1), true);
select throws_ok($$ insert into public.rejected_transfers (space_id, a_id, b_id)
  select space_id, outflow, inflow from fixture where n = 1 $$, '23505', null, 'one refusal per pair');
select throws_ok('delete from public.transfers where outflow_txn_id = pg_temp.tx(1)',
  '23503', null, 'deleting a pair alone leaves dangling links');
set constraints all deferred;
update public.transactions set transfer_id = null, kind = 'standard' where id in (pg_temp.tx(1), pg_temp.tx(2));
delete from public.transfers where outflow_txn_id = pg_temp.tx(1);
set constraints all immediate;
select is((select count(*) from public.transfers), 1::bigint, 'owner can unlink both legs together');

insert into public.rejected_transfers (space_id, a_id, b_id)
select space_id, outflow, inflow from fixture where n = 4;
update public.rejected_transfers set reason = 'other' where a_id = pg_temp.tx(4);
select is((select reason from public.rejected_transfers where a_id = pg_temp.tx(4)), 'other',
  'owner can edit their refusal');

set local role sumdoor_jobs;
delete from public.rejected_transfers where a_id = pg_temp.tx(4);
select is_empty('select id from public.rejected_transfers where a_id = pg_temp.tx(4)',
  'jobs can remove redundant refusals');
update public.rejected_transfers set b_id = pg_temp.tx(5) where a_id = pg_temp.tx(1);
set local role sumdoor_service;
select is((select b_id from public.rejected_transfers where a_id = pg_temp.tx(1)), pg_temp.tx(5),
  'jobs move a refusal to a canonical key and service can read it');

update public.rejected_transfers set b_id = pg_temp.tx(2) where a_id = pg_temp.tx(1);
select is((select b_id from public.rejected_transfers where a_id = pg_temp.tx(1)), pg_temp.tx(2),
  'service can move the canonical key');

reset role;
select results_eq('select target from pg_temp.fee_writes', $$ values ('notes') $$,
  'I2: claiming a fee writes notes once without another flow_type update');
set constraints all deferred;
delete from public.spaces where id = (select space_id from fixture where n = 1);
set constraints all immediate;
select results_eq(
  $$ select (select outflow_txn_id from public.transfers), (select a_id from public.transfer_suggestions),
            (select count(*) from public.rejected_transfers), (select count(*) from public.transactions where id = pg_temp.tx(3)) $$,
  $$ select pg_temp.tx(101), pg_temp.tx(101), 0::bigint, 0::bigint $$,
  '[control:B14-ERASURE] erasure removes legs, fees, pairs, suggestions and refusals only in the erased Space');

select * from finish();
rollback;
