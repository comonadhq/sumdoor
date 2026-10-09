-- Context: Ledger (shared kernel) · Block: B02/S2
-- currencies: ISO 4217 codes with a numeric minor unit plus XXX, global, written only by migration;
-- the exponent every *_minor column is read with (ADR 0003 D1).
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
-- pgTAP's functions, when this transaction creates them, start callable by no one (DS-73); the acting
-- roles below need them, for this transaction only.
grant execute on all functions in schema extensions to public;
-- The owner may administer the runtime roles but not act as them (PostgreSQL 16+; AGENTS.md §9).
grant nech_api, nech_service, nech_jobs to postgres with set true, inherit false;

select plan(26);

select has_table('public', 'currencies', 'public.currencies exists');
select columns_are('public', 'currencies', array['code', 'exponent', 'is_iso', 'name', 'symbol'],
  'currencies has exactly code, exponent, is_iso, name, symbol');
select col_type_is('public', 'currencies', 'code', 'character(3)', 'code is char(3)');
select col_type_is('public', 'currencies', 'exponent', 'smallint', 'exponent is smallint');
select ok(
  (select relrowsecurity and relforcerowsecurity from pg_class where oid = 'public.currencies'::regclass),
  'currencies enables and forces row level security'
);

-- The rows.
select is((select count(*)::int from public.currencies), 166,
  '166 rows: the 165 ISO 4217 codes with a numeric minor unit plus XXX');
select results_eq(
  $$ select code::text, exponent::int from public.currencies
     where code in ('BHD', 'CLF', 'GBP', 'JPY', 'KWD', 'USD') order by code $$,
  $$ values ('BHD', 3), ('CLF', 4), ('GBP', 2), ('JPY', 0), ('KWD', 3), ('USD', 2) $$,
  'exponents follow ISO 4217: GBP 2, JPY 0, BHD 3, CLF 4'
);
select results_eq(
  $$ select exponent::int, is_iso from public.currencies where code = 'XXX' $$,
  $$ values (2, true) $$,
  'XXX is kept, with exponent 2'
);
select is_empty(
  $$ select code from public.currencies
     where code in ('XAG', 'XAU', 'XPD', 'XPT', 'XBA', 'XBB', 'XBC', 'XBD', 'XDR', 'XSU', 'XUA', 'XTS') $$,
  'no code whose minor unit is N.A. (metals, bond units, XDR, XSU, XUA, the testing code)'
);
select is_empty(
  $$ select code from public.currencies where code in ('BTC', 'ETH', 'USDT', 'GBX', 'HRK', 'SLL') $$,
  'no crypto, quote unit or withdrawn code'
);
select ok(
  (select bool_and(is_iso and symbol is null) from public.currencies),
  'every row is ISO 4217 and leaves its symbol to Intl'
);

-- Constraints.
select throws_ok(
  $$ insert into public.currencies values ('QQQ', 19, false, 'Too fine', 'Q') $$,
  '23514', null, 'an exponent above 18 is refused'
);
select throws_ok(
  $$ insert into public.currencies values ('qqq', 2, false, 'Lower case', 'Q') $$,
  '23514', null, 'a lower-case code is refused'
);
insert into auth.users (id, email) values
  ('11111111-1111-4111-8111-111111111111', 'currencies-owner@test.nech.localhost');
select throws_ok(
  $$ update public.spaces set base_currency = 'ZZZ'
     where owner_id = '11111111-1111-4111-8111-111111111111' $$,
  '23503', null, 'the spaces.base_currency FK refuses an unknown code'
);
select throws_ok(
  $$ update public.spaces set base_currency = 'XXX'
     where owner_id = '11111111-1111-4111-8111-111111111111' $$,
  '23514', null, 'XXX is refused as a Base currency (ADR 0012 D2)'
);
select lives_ok(
  $$ update public.spaces set base_currency = 'JPY'
     where owner_id = '11111111-1111-4111-8111-111111111111' $$,
  'a zero-exponent Base currency is accepted'
);

-- Grants: SELECT to authenticated, nech_service and nech_jobs; nothing else to anyone.
select is(
  (select array_agg(r || ':' || p order by r, p)
   from unnest(array['anon','authenticated','nech_api','nech_service','nech_jobs']) r,
        unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p
   where has_table_privilege(r, 'public.currencies', p)),
  array['authenticated:SELECT', 'nech_jobs:SELECT', 'nech_service:SELECT'],
  'currencies is SELECT-only, to authenticated, nech_jobs and nech_service'
);

select set_config('request.jwt.claims',
  '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);
set local role authenticated;
select is((select count(*)::int from public.currencies), 166, 'authenticated reads every currency');
select throws_ok(
  $$ update public.currencies set exponent = 3 where code = 'GBP' $$, '42501', null,
  'authenticated cannot write a global'
);
reset role;

set local role nech_jobs;
select is((select exponent::int from public.currencies where code = 'GBP'), 2, 'nech_jobs reads exponents');
select throws_ok(
  $$ insert into public.currencies values ('QQQ', 2, false, 'Job row', 'Q') $$, '42501', null,
  'nech_jobs cannot write currencies'
);
reset role;

set local role nech_service;
select is((select count(*)::int from public.currencies), 166, 'nech_service reads every currency');
select throws_ok(
  $$ delete from public.currencies where code = 'GBP' $$, '42501', null,
  'nech_service cannot write currencies: written only by migration'
);
reset role;

set local role anon;
select throws_ok(
  $$ select count(*) from public.currencies $$, '42501', null, 'anon is refused'
);
reset role;

select is_empty(
  $$ select a.attname from pg_attribute a
     where a.attrelid = 'public.currencies'::regclass and a.attnum > 0 and not a.attisdropped
       and coalesce(col_description(a.attrelid, a.attnum), '') = '' $$,
  'every currencies column states its purpose'
);
select matches(
  obj_description('public.currencies'::regclass, 'pg_class'), 'retention: \{"rules":\[\{"keep":"global"',
  'currencies declares a global retention clause'
);

select * from finish();
rollback;
