-- Context: Ledger · Block: B12/S1 · Band: 25–29
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
grant sumdoor_api, sumdoor_service, sumdoor_jobs to postgres with set true, inherit false;

select plan(31);

delete from public.fx_rates;
select lives_ok(
  $$ insert into public.fx_rates (date, base, quote, rate, provider) values
       ('2026-10-29', 'EUR', 'GBP', 0.83578, 'ecb'),
       ('2026-10-30', 'EUR', 'GBP', 0.8338, 'ecb'),
       ('2026-10-30', 'EUR', 'ISK', 136, 'ecb'),
       ('2026-10-30', 'EUR', 'JPY', 175.68, 'ecb'),
       ('2026-10-31', 'EUR', 'GBP', 0.8338, 'ecb-carry'),
       ('2026-10-31', 'EUR', 'JPY', 175.68, 'ecb-carry') $$,
  'published and carried rows are stored'
);
select throws_ok(
  $$ insert into public.fx_rates (date, base, quote, rate, provider) values ('2026-10-30', 'EUR', 'USD', null, 'ecb') $$,
  '23502', null, 'a null rate is refused'
);
select throws_ok(
  $$ insert into public.fx_rates (date, base, quote, rate, provider) values ('2026-10-30', 'EUR', 'USD', 1.1172, null) $$,
  '23502', null, 'a null provider is refused'
);

select is(
  (select concat_ws(' ', p.provolatile, p.proisstrict, p.prosecdef, p.prorows, array_to_string(p.proconfig, ','))
   from pg_proc p where p.oid = 'util.fx_rates_on(date, character, character)'::regprocedure),
  's t f 1 search_path=""',
  'util.fx_rates_on is STABLE, STRICT and SECURITY INVOKER, expects one row and empties search_path'
);
select is(
  has_function_privilege(r.role, 'util.fx_rates_on(date, char(3), char(3))', 'EXECUTE'), r.expected,
  format('%s %s EXECUTE on util.fx_rates_on', r.role, case when r.expected then 'holds' else 'does not hold' end)
)
from (values ('authenticated', true), ('sumdoor_service', true), ('sumdoor_jobs', true), ('sumdoor_api', false), ('anon', false))
  as r (role, expected);
select is_empty(
  $$ select p.privilege
     from unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) as p (privilege)
     where has_table_privilege('sumdoor_jobs', 'public.fx_rates', p.privilege)
       and not has_table_privilege('sumdoor_service', 'public.fx_rates', p.privilege) $$,
  'sumdoor_service holds every privilege that sumdoor_jobs holds on fx_rates'
);
select ok(has_table_privilege('sumdoor_jobs', 'public.fx_rates', 'INSERT'), 'sumdoor_jobs holds INSERT on fx_rates');

select results_eq(
  format('select * from util.fx_rates_on(%L, %L, %L)', c.d, c.base, c.quote),
  format('values (%L::date, %s::numeric, %s::numeric)', c.rate_date, c.base_rate, c.quote_rate),
  c.name
)
from (values
  ('a stored pair', '2026-10-30', 'EUR', 'GBP', '2026-10-30', '1', '0.8338'),
  ('the inverse of a stored pair', '2026-10-30', 'GBP', 'EUR', '2026-10-30', '0.8338', '1'),
  ('a cross pair', '2026-10-30', 'JPY', 'GBP', '2026-10-30', '175.68', '0.8338'),
  ('a carried Saturday answers its own date', '2026-10-31', 'EUR', 'JPY', '2026-10-31', '1', '175.68'),
  ('a later date answers the latest loaded date', '2026-12-24', 'GBP', 'JPY', '2026-10-31', '0.8338', '175.68'),
  ('a currency into itself needs no row', '1990-01-01', 'CHF', 'CHF', '1990-01-01', '1', '1'),
  ('EUR into itself', '2026-10-30', 'EUR', 'EUR', '2026-10-30', '1', '1')
) as c (name, d, base, quote, rate_date, base_rate, quote_rate);

select is_empty(
  format('select * from util.fx_rates_on(%L, %L, %L)', c.d, c.base, c.quote),
  'I10_missing_rate_blocks: ' || c.name
)
from (values
  ('a currency that the resolved date leaves out has no rate', '2026-10-31', 'EUR', 'ISK'),
  ('a cross pair with one rate missing has no rate', '2026-10-29', 'GBP', 'JPY'),
  ('a date before the first row has no rate', '2026-10-28', 'EUR', 'GBP'),
  ('a code that currencies lacks has no rate', '2026-10-30', 'EUR', 'HRK'),
  ('a code that currencies lacks has no rate into itself', '2026-10-30', 'HRK', 'HRK'),
  ('XXX has no rate into itself', '2026-10-30', 'XXX', 'XXX'),
  ('XXX has no rate into another currency', '2026-10-30', 'XXX', 'EUR'),
  ('a null date has no rate', null, 'EUR', 'EUR')
) as c (name, d, base, quote);

set local role authenticated;
select results_eq($$ select quote_rate from util.fx_rates_on('2026-10-30', 'EUR', 'GBP') $$, $$ values (0.8338::numeric) $$, 'authenticated reads a rate');
reset role;
set local role sumdoor_service;
select results_eq($$ select quote_rate from util.fx_rates_on('2026-10-30', 'EUR', 'GBP') $$, $$ values (0.8338::numeric) $$, 'sumdoor_service reads a rate');
reset role;
set local role sumdoor_jobs;
select results_eq($$ select quote_rate from util.fx_rates_on('2026-10-30', 'EUR', 'GBP') $$, $$ values (0.8338::numeric) $$, 'sumdoor_jobs reads a rate');
reset role;
set local role anon;
select throws_ok($$ select * from util.fx_rates_on('2026-10-30', 'EUR', 'GBP') $$, '42501', null, 'anon is refused');
reset role;
select is((select count(*)::int from public.fx_rates), 6, 'no read stores a row');

select * from finish();
rollback;
