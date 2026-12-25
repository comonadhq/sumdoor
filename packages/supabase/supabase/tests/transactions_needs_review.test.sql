-- Context: Ledger · Block: B08/S5 · Band: 10–17
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
grant sumdoor_api, sumdoor_service, sumdoor_jobs to postgres with set true, inherit false;

select plan(55);

select results_eq(
  $$ select a.attname::text collate "default", col_description(a.attrelid, a.attnum)
     from pg_attribute a
     where a.attrelid = 'public.transactions'::regclass
       and a.attname in ('amount_minor', 'base_amount_minor', 'counterparty_name')
     order by a.attnum $$,
  $$ values
    ('amount_minor', 'the amount in minor units of the Account currency; negative is an outflow; null only on a row held for review because its amount could not be given in the Account currency'),
    ('base_amount_minor', 'the amount in the Base currency at the rate of the Effective date; null while that rate is missing (I10), while the Space has no Base currency or while the amount itself is not known'),
    ('counterparty_name', 'the raw bank-side name of the other party as the Provider or the imported file delivered it') $$,
  'the three purposes match their contract word for word'
);
select is_empty(
  $$ select r from unnest(array['anon', 'authenticated', 'sumdoor_api', 'sumdoor_service', 'sumdoor_jobs']) r
     where has_function_privilege(r, 'private.transactions_unknown_amount_guard()', 'EXECUTE') $$,
  'transactions_unknown_amount_guard is executable by no runtime role'
);

insert into auth.users (id, email) values
  ('11111111-1111-4111-8111-111111111111', 'review-owner@test.sumdoor.localhost');
create temporary table review_actor on commit drop as
  select s.id as space_id, json_build_object('sub', s.owner_id, 'role', 'authenticated')::text as claims
  from public.spaces s where s.owner_id = '11111111-1111-4111-8111-111111111111';
grant select on review_actor to public;
insert into public.accounts (id, space_id, name, kind, classification, currency)
select 'aaaaaaaa-6000-4000-8000-000000000001', space_id, 'Review', 'checking', 'asset', 'GBP' from review_actor;

create temporary sequence review_row;
grant usage on sequence review_row to public;
create function pg_temp.txn(status text, amount bigint) returns uuid language plpgsql as $$
declare
  new_id uuid := ('bbbbbbbb-6000-4000-8000-' || lpad(nextval('pg_temp.review_row')::text, 12, '0'))::uuid;
begin
  insert into public.transactions (id, space_id, account_id, booked_date, amount_minor, currency, status)
  select new_id, space_id, 'aaaaaaaa-6000-4000-8000-000000000001', date '2026-03-02', amount, 'GBP', status
  from review_actor;
  return new_id;
end;
$$;
create function pg_temp.split(txn uuid, amount bigint) returns void language sql as $$
  insert into public.transaction_splits (space_id, transaction_id, amount_minor, currency)
  select space_id, txn, amount, 'GBP' from review_actor;
$$;
create function pg_temp.settle() returns void language plpgsql as $$
begin
  set constraints all immediate;
  set constraints all deferred;
end;
$$;
grant execute on function pg_temp.txn(text, bigint), pg_temp.split(uuid, bigint), pg_temp.settle() to public;

create function pg_temp.review_cases(acting text) returns setof text language plpgsql as $$
declare
  refused text;
  held uuid;
  known uuid;
  divided uuid;
begin
  foreach refused in array array['posted', 'pending', 'excluded'] loop
    return next throws_ok(
      format('select pg_temp.txn(%L, null)', refused), '23514',
      'new row for relation "transactions" violates check constraint "transactions_amount_minor_known_check"',
      format('DENY %s · a null amount on a %s row', acting, refused));
  end loop;
  return next lives_ok($q$ select pg_temp.txn('needs_review', null) $q$,
    format('ALLOW %s · a null amount on a needs_review row', acting));
  held := pg_temp.txn('needs_review', null);
  return next results_eq(
    format('select amount_minor, base_amount_minor from public.transactions where id = %L', held),
    $q$ values (null::bigint, null::bigint) $q$, format('%s reads the held row back with no amount', acting));

  return next throws_ok(
    format($q$ update public.transactions set status = 'posted' where id = %L $q$, held), '23514', null,
    format('DENY %s · a held row posted with no amount', acting));
  return next lives_ok(
    format('select pg_temp.split(%L, -100); select pg_temp.settle()', pg_temp.txn('posted', -100)),
    format('ALLOW %s · a Split under a known amount', acting));
  return next throws_ok(
    format('select pg_temp.split(%L, -100); select pg_temp.settle()', held), '23514',
    'transactions: a Transaction with no known amount_minor holds no Split',
    format('DENY %s · a Split under a Transaction with no amount', acting));

  known := pg_temp.txn('needs_review', -100);
  return next lives_ok(
    format('update public.transactions set amount_minor = null where id = %L; select pg_temp.settle()', known),
    format('ALLOW %s · an amount to null with no Split', acting));

  divided := pg_temp.txn('needs_review', -100);
  perform pg_temp.split(divided, -60), pg_temp.split(divided, -40);
  perform pg_temp.settle();
  return next throws_ok(
    format('update public.transactions set amount_minor = null where id = %L; select pg_temp.settle()', divided),
    '23514', 'transactions: a Transaction with no known amount_minor holds no Split',
    format('DENY %s · an amount to null while a Split exists', acting));
  return next results_eq(
    format('select amount_minor from public.transactions where id = %L', divided),
    $q$ values (-100::bigint) $q$, format('%s reads the divided row back with its amount', acting));

  return next throws_ok(
    format($q$ with moved as (update public.transactions set id = gen_random_uuid() where id = %1$L returning id)
               update public.transactions set id = %1$L
               where id = %2$L and (select count(*) from moved) = 1;
               select pg_temp.settle() $q$, divided, held),
    '23514', 'transactions: a Transaction with no known amount_minor holds no Split',
    format('DENY %s · a row with no amount that takes the id of a divided Transaction', acting));
  if acting <> 'authenticated' then
    return next throws_ok(
      format($q$ with gone as (delete from public.transactions where id = %L returning *)
                 insert into public.transactions (id, space_id, account_id, booked_date, currency, status)
                 select id, space_id, account_id, booked_date, currency, 'needs_review' from gone;
                 select pg_temp.settle() $q$, divided),
      '23514', 'transactions: a Transaction with no known amount_minor holds no Split',
      format('DENY %s · a divided Transaction replaced by a row with no amount', acting));
  end if;

  return next throws_ok(
    format($q$ update public.transaction_splits set transaction_id = %L
               where transaction_id = %L; select pg_temp.settle() $q$, held, divided),
    '23514', 'transactions: a Transaction with no known amount_minor holds no Split',
    format('DENY %s · Splits moved to a Transaction with no amount', acting));
  return next lives_ok(
    format($q$ select pg_temp.split(%1$L, -5);
               update public.transactions set amount_minor = -5, status = 'posted' where id = %1$L;
               select pg_temp.settle() $q$, held),
    format('ALLOW %s · a Split and the amount in one transaction', acting));
  return next lives_ok(
    format($q$ update public.transactions set amount_minor = null where id = %1$L;
               delete from public.transaction_splits where transaction_id = %1$L;
               select pg_temp.settle() $q$, divided),
    format('ALLOW %s · an amount to null with its Splits deleted in one transaction', acting));
  return next results_eq(
    format('select amount_minor, status from public.transactions where id in (%L, %L) order by amount_minor nulls last',
      held, divided),
    $q$ values (-5::bigint, 'posted'::text), (null, 'needs_review') $q$,
    format('%s reads both rows back after the allowed changes', acting));
end;
$$;
grant execute on function pg_temp.review_cases(text) to public;

select set_config('request.jwt.claims', (select claims from review_actor), true);
set local role authenticated;
select * from pg_temp.review_cases('authenticated');
reset role;
select set_config('request.jwt.claims', '', true);
set local role sumdoor_service;
select * from pg_temp.review_cases('sumdoor_service');
reset role;
set local role sumdoor_jobs;
select * from pg_temp.review_cases('sumdoor_jobs');
reset role;

select throws_ok(
  $$ select pg_temp.split(pg_temp.txn('needs_review', null), -1); select pg_temp.settle() $$, '23514',
  'transactions: a Transaction with no known amount_minor holds no Split', 'DENY the table owner · a Split with no amount'
);
select lives_ok(
  $$ delete from auth.users where id = '11111111-1111-4111-8111-111111111111'; select pg_temp.settle() $$,
  'a Space with held rows is deleted whole'
);
select is(
  (select count(*)::int from public.transactions where account_id = 'aaaaaaaa-6000-4000-8000-000000000001'), 0,
  'no held row outlives its Space'
);

select * from finish();
rollback;
