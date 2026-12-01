-- Context: Ledger · Block: B04/S3 · Band: 25–29
-- Global fx_rates schema, constraints, RLS, and role isolation (ADR 0003 D3, ADR 0005 D3).
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
grant sumdoor_api, sumdoor_service, sumdoor_jobs to postgres with set true, inherit false;
grant usage on schema extensions to sumdoor_api;
delete from public.fx_rates where date in ('2026-10-08', '2026-10-09', '2026-10-10');

select plan(32);

select has_table('public', 'fx_rates', 'public.fx_rates exists');
select columns_are('public', 'fx_rates', array['date', 'base', 'quote', 'rate', 'provider'],
  'fx_rates has exactly date, base, quote, rate, provider');
select col_type_is('public', 'fx_rates', 'date', 'date', 'date is date');
select col_type_is('public', 'fx_rates', 'base', 'character(3)', 'base is char(3)');
select col_type_is('public', 'fx_rates', 'quote', 'character(3)', 'quote is char(3)');
select col_type_is('public', 'fx_rates', 'rate', 'numeric(20,10)', 'rate is numeric(20,10)');
select col_type_is('public', 'fx_rates', 'provider', 'text', 'provider is text');
select col_is_pk('public', 'fx_rates', array['date', 'base', 'quote'],
  'primary key is (date, base, quote)');
select is(
  (select array_agg(a.attname::text order by a.attnum) from pg_attribute a
   where a.attrelid = 'public.fx_rates'::regclass and a.attnum > 0 and not a.attisdropped and a.attnotnull),
  array['date', 'base', 'quote', 'rate', 'provider'],
  'every fx_rates column is not null'
);
select ok(
  (select relrowsecurity and relforcerowsecurity from pg_class where oid = 'public.fx_rates'::regclass),
  'fx_rates enables and forces row level security'
);

select throws_ok(
  $$ insert into public.fx_rates (date, base, quote, rate, provider)
     values ('2026-10-08', 'EUR', 'GBP', 0, 'ecb') $$,
  '23514', null, 'zero rate is refused'
);
select throws_ok(
  $$ insert into public.fx_rates (date, base, quote, rate, provider)
     values ('2026-10-08', 'EUR', 'GBP', -0.85, 'ecb') $$,
  '23514', null, 'negative rate is refused'
);
select throws_ok(
  $$ insert into public.fx_rates (date, base, quote, rate, provider)
     values ('2026-10-08', 'EUR', 'EUR', 1.0000000000, 'ecb') $$,
  '23514', null, 'same base and quote is refused'
);
select throws_ok(
  $$ insert into public.fx_rates (date, base, quote, rate, provider)
     values ('2026-10-08', 'ZZZ', 'GBP', 0.8500000000, 'ecb') $$,
  '23503', null, 'unknown base currency is refused'
);
select throws_ok(
  $$ insert into public.fx_rates (date, base, quote, rate, provider)
     values ('2026-10-08', 'EUR', 'ZZZ', 0.8500000000, 'ecb') $$,
  '23503', null, 'unknown quote currency is refused'
);
select throws_ok(
  $$ insert into public.fx_rates (date, base, quote, rate, provider)
     values ('2026-10-08', 'EUR', 'GBP', 0.8500000000, 'manual') $$,
  '23514', null, 'unknown provider is refused'
);

set local role sumdoor_jobs;
select lives_ok(
  $$ insert into public.fx_rates (date, base, quote, rate, provider)
     values ('2026-10-08', 'EUR', 'GBP', 0.8512345678, 'ecb') $$,
  'sumdoor_jobs writes published ecb row'
);
select lives_ok(
  $$ insert into public.fx_rates (date, base, quote, rate, provider)
     values ('2026-10-10', 'EUR', 'GBP', 0.8512345678, 'ecb-carry') $$,
  'sumdoor_jobs writes carried ecb-carry row'
);
select is(
  (select count(*)::int from public.fx_rates where base = 'EUR' and quote = 'GBP' and date in ('2026-10-08', '2026-10-10')),
  2,
  'sumdoor_jobs reads written fx_rates'
);
select throws_ok(
  $$ delete from public.fx_rates where date = '2026-10-08' $$,
  '42501', null, 'sumdoor_jobs cannot delete fx_rates'
);
select throws_ok('select * from private.api_keys', '42501', null, 'sumdoor_jobs refused on private.api_keys');
select throws_ok('select * from private.provider_credentials', '42501', null, 'sumdoor_jobs refused on private.provider_credentials');
select throws_ok('select * from private.platform_admin', '42501', null, 'sumdoor_jobs refused on private.platform_admin');
reset role;

set local role sumdoor_service;
select lives_ok(
  $$ insert into public.fx_rates (date, base, quote, rate, provider)
     values ('2026-10-08', 'EUR', 'USD', 1.1025000000, 'ecb') $$,
  'sumdoor_service writes fx_rates for inline execution'
);
select is(
  (select count(*)::int from public.fx_rates where date in ('2026-10-08', '2026-10-10')),
  3,
  'sumdoor_service reads fx_rates'
);
select throws_ok(
  $$ delete from public.fx_rates where date = '2026-10-08' $$,
  '42501', null, 'sumdoor_service cannot delete fx_rates'
);
reset role;

set local role authenticated;
select is(
  (select count(*)::int from public.fx_rates where date in ('2026-10-08', '2026-10-10')),
  3,
  'authenticated reads fx_rates'
);
select throws_ok(
  $$ insert into public.fx_rates (date, base, quote, rate, provider)
     values ('2026-10-09', 'EUR', 'JPY', 162.5000000000, 'ecb') $$,
  '42501', null, 'authenticated cannot insert fx_rates'
);
select throws_ok(
  $$ update public.fx_rates set rate = 1.0 where date = '2026-10-08' $$,
  '42501', null, 'authenticated cannot update fx_rates'
);
select throws_ok(
  $$ delete from public.fx_rates where date = '2026-10-08' $$,
  '42501', null, 'authenticated cannot delete fx_rates'
);
reset role;

set local role anon;
select throws_ok('select * from public.fx_rates', '42501', null, 'anon cannot read fx_rates');
reset role;

set local role sumdoor_api;
select throws_ok('select * from public.fx_rates', '42501', null, 'sumdoor_api cannot read fx_rates directly');
reset role;

select * from finish();
rollback;
