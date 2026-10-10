-- Context: Ledger (shared kernel) · Block: B02/S2 · Band: 00–09
-- currencies: ISO 4217 codes with a numeric minor unit plus XXX, global, written only by migration;
-- the exponent every *_minor column is read with (ADR 0003 D1).
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
-- The acting roles below call pgTAP as themselves: its functions belong to supabase_admin and stay
-- executable by PUBLIC.
-- The owner may administer the runtime roles but not act as them (PostgreSQL 16+; AGENTS.md §9).
grant nech_api, nech_service, nech_jobs to postgres with set true, inherit false;

select plan(35);

select has_table('public', 'currencies', 'public.currencies exists');
select columns_are('public', 'currencies', array['code', 'exponent', 'is_iso', 'name', 'symbol'],
  'currencies has exactly code, exponent, is_iso, name, symbol');
select col_type_is('public', 'currencies', 'code', 'character(3)', 'code is char(3)');
select col_type_is('public', 'currencies', 'exponent', 'smallint', 'exponent is smallint');
select col_is_pk('public', 'currencies', 'code', 'code is the primary key');
select is(
  (select array_agg(a.attname::text order by a.attnum) from pg_attribute a
   where a.attrelid = 'public.currencies'::regclass and a.attnum > 0 and not a.attisdropped and a.attnotnull),
  array['code', 'exponent', 'is_iso', 'name'],
  'code, exponent, is_iso and name are not null; only symbol may be null'
);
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
-- Every code whose minor unit is not 2, restated from ISO 4217 list one: a wrong exponent on any row
-- moves a code into or out of one of these sets.
select results_eq(
  $$ select exponent::int, string_agg(code::text, ',' order by code collate "C")
     from public.currencies where exponent <> 2 group by exponent order by exponent $$,
  $$ values (0, 'BIF,CLP,DJF,GNF,ISK,JPY,KMF,KRW,PYG,RWF,UGX,UYI,VND,VUV,XAF,XOF,XPF'),
            (3, 'BHD,IQD,JOD,KWD,LYD,OMR,TND'),
            (4, 'CLF,UYW') $$,
  'the codes at exponent 0, 3 and 4 are exactly ISO 4217''s; every other code is at 2'
);
-- The code set, pinned: a code swapped for another keeps the count, so the count alone cannot see it.
-- A new ISO 4217 list changes this line in the same migration that changes the rows.
select is(
  (select md5(string_agg(code::text, ',' order by code collate "C")) from public.currencies),
  '2809e336246dd07dd050e88ccedfb635',
  'the codes are those of ISO 4217 list one of 2026-09-17 plus XXX (md5 of the ordered codes)'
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
  $$ insert into public.currencies values ('QQQ', -1, false, 'Negative', 'Q') $$,
  '23514', null, 'an exponent below 0 is refused'
);
select lives_ok(
  $$ insert into public.currencies values ('QQA', 0, false, 'Zero', 'Q'), ('QQB', 18, false, 'Eighteen', 'Q') $$,
  'exponents 0 and 18, the two bounds, are accepted'
);
delete from public.currencies where code in ('QQA', 'QQB');
select throws_ok(
  $$ insert into public.currencies values ('qqq', 2, false, 'Lower case', 'Q') $$,
  '23514', null, 'a lower-case code is refused'
);
select throws_ok(
  $$ insert into public.currencies values ('QQQ', 2, false, '', 'Q') $$,
  '23514', null, 'an empty name is refused'
);
select throws_ok(
  $$ insert into public.currencies values ('QQQ', 2, false, 'No symbol', '') $$,
  '23514', null, 'an empty symbol is refused: a row without one stores null'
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

-- Grants, over the five roles below: SELECT to authenticated, nech_service and nech_jobs, and
-- nothing else to any of them. (service_role, owner-run tooling only, keeps Supabase's default
-- grants in public, ADR 0009 D4.)
select is(
  (select array_agg(r || ':' || p order by r, p)
   from unnest(array['anon','authenticated','nech_api','nech_service','nech_jobs']) r,
        unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p
   where has_table_privilege(r, 'public.currencies', p)),
  array['authenticated:SELECT', 'nech_jobs:SELECT', 'nech_service:SELECT'],
  'currencies, over the five roles: SELECT to authenticated, nech_jobs and nech_service, and nothing else'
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
select is(
  substring(obj_description('public.currencies'::regclass, 'pg_class') from 'retention: (.*)$'),
  '{"rules":[{"keep":"global","action":"delete"}],"export":false}',
  'the currencies comment ends with its retention clause: global, delete, not exported (DS-79)'
);
-- Every column's type and nullability, in column order: ADR 0003 D1 states exponent smallint, is_iso
-- boolean and name text, the contract row code char(3); symbol is as 02_currencies.sql declares it.
-- As char(n), name would reach every reader padded with spaces.
select results_eq(
  $$ select a.attname::text collate "default", format_type(a.atttypid, a.atttypmod), a.attnotnull
     from pg_attribute a
     where a.attrelid = 'public.currencies'::regclass and a.attnum > 0 and not a.attisdropped
     order by a.attnum $$,
  $$ values ('code', 'character(3)', true), ('exponent', 'smallint', true), ('is_iso', 'boolean', true),
            ('name', 'text', true), ('symbol', 'text', false) $$,
  'currencies: every column has its type and nullability; is_iso is boolean, name and symbol are text'
);

select * from finish();
rollback;
