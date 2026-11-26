-- Context: Platform · Block: B10/S1 · Band: 30–32
-- Platform market tables (`country_profiles`, `account_kind_labels`, `account_wrappers`,
-- `tax_rules`): exact column sets, primary keys, word-for-word column purposes, FORCE RLS,
-- globals_write_refused on all four tables, country FKs, tax_year_start CHECK, liquidity/kind
-- CHECKs, tax_rules allowance/attribution pairing, condition object CHECK and date range CHECKs.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
grant usage on schema extensions to nech_api;
grant nech_api, nech_service, nech_jobs to postgres with set true, inherit false;

select plan(107);

-- ── Shape, primary keys, FORCE RLS and word-for-word column purposes (D68) ───────────────────────
select has_table('public', 'country_profiles', 'public.country_profiles exists');
select columns_are(
  'public', 'country_profiles',
  array['code', 'currency_default', 'locale_default', 'timezone_default', 'tax_year_start'],
  'country_profiles has the exact 5 columns of its contract (name omitted)'
);
select col_is_pk('public', 'country_profiles', array['code'], 'country_profiles primary key is (code)');
select ok(
  (select relrowsecurity and relforcerowsecurity from pg_class where oid = 'public.country_profiles'::regclass),
  'country_profiles enables and forces row level security'
);
select results_eq(
  $$ select a.attname::text collate "default", col_description('public.country_profiles'::regclass, a.attnum)
     from pg_attribute a
     where a.attrelid = 'public.country_profiles'::regclass and a.attnum > 0 and not a.attisdropped
     order by a.attnum $$,
  $$ values
    ('code', 'the country the profile describes'),
    ('currency_default', 'the currency onboarding prefills as the Base currency for this country, and the tax currency its cost basis is computed in (DZ-77, DZ-80)'),
    ('locale_default', 'the BCP 47 tag formatting falls back to when the browser offers no locale of this country; a tag, never a format (ADR 0012 D5)'),
    ('timezone_default', 'the time zone profile.options returns as this country''s default (DZ-77)'),
    ('tax_year_start', 'the month and day the country''s tax year starts on, read by util.tax_year (ADR 0012 D8)')
  $$,
  'country_profiles: every column comment matches its contract purpose word for word'
);

select has_table('public', 'account_kind_labels', 'public.account_kind_labels exists');
select columns_are(
  'public', 'account_kind_labels',
  array['country_code', 'kind', 'labels'],
  'account_kind_labels has the exact 3 columns of its contract'
);
select col_is_pk('public', 'account_kind_labels', array['country_code', 'kind'], 'account_kind_labels primary key is (country_code, kind)');
select ok(
  (select relrowsecurity and relforcerowsecurity from pg_class where oid = 'public.account_kind_labels'::regclass),
  'account_kind_labels enables and forces row level security'
);
select results_eq(
  $$ select a.attname::text collate "default", col_description('public.account_kind_labels'::regclass, a.attnum)
     from pg_attribute a
     where a.attrelid = 'public.account_kind_labels'::regclass and a.attnum > 0 and not a.attisdropped
     order by a.attnum $$,
  $$ values
    ('country_code', 'the market the display names are for'),
    ('kind', 'the accounts.kind value being named'),
    ('labels', 'the display name of that Account kind in this market, keyed by copy-locale tag (ADR 0012 D1)')
  $$,
  'account_kind_labels: every column comment matches its contract purpose word for word'
);

select has_table('public', 'account_wrappers', 'public.account_wrappers exists');
select columns_are(
  'public', 'account_wrappers',
  array[
    'code', 'country_code', 'kind', 'net_worth_group', 'liquidity', 'tax',
    'allowance_group', 'available_from', 'available_to', 'provider_subtypes', 'labels'
  ],
  'account_wrappers has the exact 11 columns of its contract'
);
select col_is_pk('public', 'account_wrappers', array['code'], 'account_wrappers primary key is (code)');
select ok(
  (select relrowsecurity and relforcerowsecurity from pg_class where oid = 'public.account_wrappers'::regclass),
  'account_wrappers enables and forces row level security'
);
select results_eq(
  $$ select a.attname::text collate "default", col_description('public.account_wrappers'::regclass, a.attnum)
     from pg_attribute a
     where a.attrelid = 'public.account_wrappers'::regclass and a.attnum > 0 and not a.attisdropped
     order by a.attnum $$,
  $$ values
    ('code', 'the key of the wrapper (gb.isa.cash); accounts.wrapper_code points at it'),
    ('country_code', 'the country whose tax rules define the wrapper'),
    ('kind', 'the accounts.kind an Account in this wrapper has; the wrapper sits beside the kind and never replaces it (ADR 0012 D7)'),
    ('net_worth_group', 'the group net worth files the Account under, ahead of its kind'),
    ('liquidity', 'whether the money is accessible at once, on notice or locked; net worth splits accessible from locked by it'),
    ('tax', 'how tax treats money going in, growing and coming out; growth (exempt, deferred or taxable) decides whether Disposals in the Account are reported (ADR 0021 D2)'),
    ('allowance_group', 'the allowance group the contributions to this wrapper count toward (gb.isa), as tax_rules.group names it; null where Nech tracks no allowance for the wrapper'),
    ('available_from', 'the first date the wrapper can be opened on, where it has one (the DE Altersvorsorgedepot from 1 January 2027)'),
    ('available_to', 'the date from which a wrapper closed to new contracts is no longer offered; its row stays (ADR 0012 D7)'),
    ('provider_subtypes', 'the Provider account subtypes that suggest this wrapper ({plaid: ["cash isa"]}); a suggestion only, set when the User confirms'),
    ('labels', 'the display name of the wrapper, keyed by copy-locale tag (ADR 0012 D1)')
  $$,
  'account_wrappers: every column comment matches its contract purpose word for word'
);

select has_table('public', 'tax_rules', 'public.tax_rules exists');
select columns_are(
  'public', 'tax_rules',
  array[
    'code', 'country_code', 'kind', 'group', 'limit_minor', 'currency',
    'condition', 'attribution', 'effective_from', 'effective_to', 'source_url'
  ],
  'tax_rules has the exact 11 columns of its contract'
);
select col_is_pk('public', 'tax_rules', array['code', 'effective_from'], 'tax_rules primary key is (code, effective_from)');
select ok(
  (select relrowsecurity and relforcerowsecurity from pg_class where oid = 'public.tax_rules'::regclass),
  'tax_rules enables and forces row level security'
);
select results_eq(
  $$ select a.attname::text collate "default", col_description('public.tax_rules'::regclass, a.attnum)
     from pg_attribute a
     where a.attrelid = 'public.tax_rules'::regclass and a.attnum > 0 and not a.attisdropped
     order by a.attnum $$,
  $$ values
    ('code', 'the key of the rule (gb.isa.cash.under-65): the generated seed recognises the rule''s dated rows by it, so a corrected condition or source keeps its row'),
    ('country_code', 'the country whose rule this is'),
    ('kind', 'allowance (a contribution limit) or attribution (the window in which a contribution may still count for the previous tax year)'),
    ('group', 'the allowance group the rule applies to (gb.isa): the value account_wrappers.allowance_group carries on the wrappers it counts'),
    ('limit_minor', 'the allowance, in minor units of currency (ADR 0003 D1); null on an attribution rule, which states none'),
    ('currency', 'the currency of limit_minor; null with it'),
    ('condition', 'who and what the rule counts: an age bound ({age_lt: 65}), the flow kinds that count toward the allowance, and the wrappers a sub-limit is confined to ({wrapper_codes: ["gb.isa.cash"]}); {} when it counts everything in the group'),
    ('attribution', 'how long after a tax year ends a contribution may still count for it: return_due_date_excl_extensions, or {day_of_next_year, weekend}; null on an allowance rule'),
    ('effective_from', 'the first date the rule applies on: it governs a tax year whose first day falls on or after it'),
    ('effective_to', 'the first date the rule no longer applies on; null while it is in force'),
    ('source_url', 'the public source the rule was taken from')
  $$,
  'tax_rules: every column comment matches its contract purpose word for word'
);

-- ── Fixtures (upsert by country code or use zz-prefixed codes; never assume empty tables) ────────
insert into auth.users (id, email) values
  ('11111111-1111-4111-8111-111111111111', 'markets-owner@test.nech.localhost');

insert into public.country_profiles (code, currency_default, locale_default, timezone_default, tax_year_start)
values ('GB', 'GBP', 'en-GB', 'Europe/London', '{"month": 4, "day": 6}'::jsonb)
on conflict (code) do update
  set currency_default = excluded.currency_default,
      locale_default = excluded.locale_default,
      timezone_default = excluded.timezone_default,
      tax_year_start = excluded.tax_year_start;

insert into public.account_kind_labels (country_code, kind, labels)
values ('GB', 'zz_checking', '{"en-GB":"ZZ Current account"}'::jsonb)
on conflict (country_code, kind) do update set labels = excluded.labels;

insert into public.account_wrappers (code, country_code, kind, net_worth_group, liquidity, tax, allowance_group, available_from, available_to, provider_subtypes, labels) values
  ('zz.isa.instant', 'GB', 'savings', 'savings', 'instant', '{"growth":"exempt"}'::jsonb, 'zz.isa', '2026-01-01', '2027-01-01', '{"plaid":["cash isa"]}'::jsonb, '{"en-GB":"ZZ Instant"}'::jsonb),
  ('zz.isa.notice', 'GB', 'savings', 'savings', 'notice', '{"growth":"exempt"}'::jsonb, 'zz.isa', null, null, '{}'::jsonb, '{"en-GB":"ZZ Notice"}'::jsonb),
  ('zz.isa.locked', 'GB', 'pension', 'pension', 'locked', '{"growth":"deferred"}'::jsonb, 'zz.pension', null, null, '{}'::jsonb, '{"en-GB":"ZZ Locked"}'::jsonb);

insert into public.tax_rules (code, country_code, kind, "group", limit_minor, currency, condition, attribution, effective_from, effective_to, source_url) values
  ('zz.isa.main', 'GB', 'allowance', 'zz.isa', 2000000, 'GBP', '{}'::jsonb, null, '2026-04-06', '2027-04-06', 'https://www.gov.uk/individual-savings-accounts'),
  ('zz.isa.sub', 'GB', 'allowance', 'zz.isa', 1200000, 'GBP', '{"age_lt":65,"wrapper_codes":["zz.isa.instant"]}'::jsonb, null, '2026-04-06', null, 'https://www.gov.uk/individual-savings-accounts'),
  ('zz.ira.window', 'US', 'attribution', 'zz.ira', null, null, '{}'::jsonb, '"return_due_date_excl_extensions"'::jsonb, '2025-01-01', null, 'https://www.irs.gov/retirement-plans');

-- ── Country FKs ('XX' -> 23503) ──────────────────────────────────────────────────────────────────
select throws_ok(
  $$ insert into public.country_profiles (code, currency_default, locale_default, timezone_default, tax_year_start)
     values ('XX', 'GBP', 'en-GB', 'Europe/London', '{"month": 1, "day": 1}'::jsonb) $$,
  '23503', null, 'country_profiles refuses country XX (23503)'
);
select throws_ok(
  $$ insert into public.account_kind_labels (country_code, kind, labels)
     values ('XX', 'zz_checking', '{"en-GB":"X"}'::jsonb) $$,
  '23503', null, 'account_kind_labels refuses country XX (23503)'
);
select throws_ok(
  $$ insert into public.account_wrappers (code, country_code, kind, net_worth_group, liquidity, tax, labels)
     values ('zz.bad.cc', 'XX', 'savings', 'savings', 'instant', '{}'::jsonb, '{"en-GB":"X"}'::jsonb) $$,
  '23503', null, 'account_wrappers refuses country XX (23503)'
);
select throws_ok(
  $$ insert into public.tax_rules (code, country_code, kind, "group", limit_minor, currency, effective_from, source_url)
     values ('zz.bad.cc', 'XX', 'allowance', 'zz.g', 100, 'GBP', '2026-01-01', 'https://example.org') $$,
  '23503', null, 'tax_rules refuses country XX (23503)'
);

-- ── country_profiles CHECKs ──────────────────────────────────────────────────────────────────────
select throws_ok(
  $$ insert into public.country_profiles (code, currency_default, locale_default, timezone_default, tax_year_start)
     values ('JP', 'XXX', 'ja-JP', 'Asia/Tokyo', '{"month": 1, "day": 1}'::jsonb)
     on conflict (code) do update set currency_default = excluded.currency_default $$,
  '23514', null, 'country_profiles refuses currency_default XXX'
);
select throws_ok(
  $$ update public.country_profiles set tax_year_start = '{"month": 13, "day": 1}'::jsonb where code = 'GB' $$,
  '23514', null, 'tax_year_start refuses month 13'
);
select throws_ok(
  $$ update public.country_profiles set tax_year_start = '{"month": 4}'::jsonb where code = 'GB' $$,
  '23514', null, 'tax_year_start refuses missing day key'
);
select throws_ok(
  $$ update public.country_profiles set tax_year_start = '{"month": "4", "day": 6}'::jsonb where code = 'GB' $$,
  '23514', null, 'tax_year_start refuses string month'
);
select throws_ok(
  $$ update public.country_profiles set tax_year_start = '{"month": 4, "day": 6, "x": 1}'::jsonb where code = 'GB' $$,
  '23514', null, 'tax_year_start refuses extra key x'
);
select throws_ok(
  $$ update public.country_profiles set tax_year_start = '[4, 6]'::jsonb where code = 'GB' $$,
  '23514', null, 'tax_year_start refuses array shape [4, 6]'
);
select throws_ok(
  $$ update public.country_profiles set tax_year_start = '{"month": 4.5, "day": 6}'::jsonb where code = 'GB' $$,
  '23514', null, 'tax_year_start refuses fractional month 4.5'
);
select throws_ok(
  $$ update public.country_profiles set tax_year_start = '{"month": 4, "day": 0}'::jsonb where code = 'GB' $$,
  '23514', null, 'tax_year_start refuses day 0'
);
select throws_ok(
  $$ update public.country_profiles set tax_year_start = '{"month": 4, "day": 32}'::jsonb where code = 'GB' $$,
  '23514', null, 'tax_year_start refuses day 32'
);
select throws_ok(
  $$ update public.country_profiles set tax_year_start = '{"month": 4, "day": 6.5}'::jsonb where code = 'GB' $$,
  '23514', null, 'tax_year_start refuses fractional day 6.5'
);

-- ── account_wrappers CHECKs ──────────────────────────────────────────────────────────────────────
select throws_ok(
  $$ insert into public.account_wrappers (code, country_code, kind, net_worth_group, liquidity, tax, labels)
     values ('zz.bad.liq', 'GB', 'savings', 'savings', 'weekly', '{}'::jsonb, '{"en-GB":"X"}'::jsonb) $$,
  '23514', null, 'account_wrappers refuses liquidity outside instant|notice|locked'
);
select throws_ok(
  $$ insert into public.account_wrappers (code, country_code, kind, net_worth_group, liquidity, tax, available_from, available_to, labels)
     values ('zz.bad.avail.eq', 'GB', 'savings', 'savings', 'instant', '{}'::jsonb, '2027-01-01', '2027-01-01', '{"en-GB":"X"}'::jsonb) $$,
  '23514', null, 'account_wrappers refuses available_to equal to available_from'
);
select throws_ok(
  $$ insert into public.account_wrappers (code, country_code, kind, net_worth_group, liquidity, tax, available_from, available_to, labels)
     values ('zz.bad.avail.lt', 'GB', 'savings', 'savings', 'instant', '{}'::jsonb, '2027-01-02', '2027-01-01', '{"en-GB":"X"}'::jsonb) $$,
  '23514', null, 'account_wrappers refuses available_to before available_from'
);

-- ── tax_rules CHECKs and primary key ─────────────────────────────────────────────────────────────
select throws_ok(
  $$ insert into public.tax_rules (code, country_code, kind, "group", limit_minor, currency, effective_from, source_url)
     values ('zz.bad.kind', 'GB', 'credit', 'zz.isa', 100, 'GBP', '2026-04-06', 'https://example.org') $$,
  '23514', null, 'tax_rules refuses kind outside allowance|attribution'
);
select throws_ok(
  $$ insert into public.tax_rules (code, country_code, kind, "group", limit_minor, currency, effective_from, source_url)
     values ('zz.a.nolim', 'GB', 'allowance', 'zz.isa', null, 'GBP', '2026-04-06', 'https://example.org') $$,
  '23514', null, 'tax_rules allowance refuses null limit_minor'
);
select throws_ok(
  $$ insert into public.tax_rules (code, country_code, kind, "group", limit_minor, currency, effective_from, source_url)
     values ('zz.a.zero', 'GB', 'allowance', 'zz.isa', 0, 'GBP', '2026-04-06', 'https://example.org') $$,
  '23514', null, 'tax_rules allowance refuses limit_minor of 0'
);
select throws_ok(
  $$ insert into public.tax_rules (code, country_code, kind, "group", limit_minor, currency, effective_from, source_url)
     values ('zz.a.nocur', 'GB', 'allowance', 'zz.isa', 100, null, '2026-04-06', 'https://example.org') $$,
  '23514', null, 'tax_rules allowance refuses null currency'
);
select throws_ok(
  $$ insert into public.tax_rules (code, country_code, kind, "group", limit_minor, currency, attribution, effective_from, source_url)
     values ('zz.a.attr', 'GB', 'allowance', 'zz.isa', 100, 'GBP', '"x"'::jsonb, '2026-04-06', 'https://example.org') $$,
  '23514', null, 'tax_rules allowance refuses non-null attribution'
);
select throws_ok(
  $$ insert into public.tax_rules (code, country_code, kind, "group", limit_minor, currency, attribution, effective_from, source_url)
     values ('zz.t.lim', 'US', 'attribution', 'zz.ira', 100, null, '"x"'::jsonb, '2026-01-01', 'https://example.org') $$,
  '23514', null, 'tax_rules attribution refuses non-null limit_minor'
);
select throws_ok(
  $$ insert into public.tax_rules (code, country_code, kind, "group", limit_minor, currency, attribution, effective_from, source_url)
     values ('zz.t.cur', 'US', 'attribution', 'zz.ira', null, 'USD', '"x"'::jsonb, '2026-01-01', 'https://example.org') $$,
  '23514', null, 'tax_rules attribution refuses non-null currency'
);
select throws_ok(
  $$ insert into public.tax_rules (code, country_code, kind, "group", limit_minor, currency, attribution, effective_from, source_url)
     values ('zz.t.noattr', 'US', 'attribution', 'zz.ira', null, null, null, '2026-01-01', 'https://example.org') $$,
  '23514', null, 'tax_rules attribution refuses null attribution'
);
select throws_ok(
  $$ insert into public.tax_rules (code, country_code, kind, "group", limit_minor, currency, effective_from, source_url)
     values ('zz.a.xxx', 'GB', 'allowance', 'zz.isa', 100, 'XXX', '2026-04-06', 'https://example.org') $$,
  '23514', null, 'tax_rules refuses currency XXX [control:B10-MARKETS-TAX-YEAR]'
);
select throws_ok(
  $$ insert into public.tax_rules (code, country_code, kind, "group", limit_minor, currency, effective_from, source_url)
     values ('zz.isa.main', 'GB', 'allowance', 'zz.isa', 2500000, 'GBP', '2026-04-06', 'https://example.org') $$,
  '23505', null, 'tax_rules refuses duplicate (code, effective_from) with 23505'
);
select is(
  (select count(*)::int from public.tax_rules where "group" = 'zz.isa' and effective_from = '2026-04-06'),
  2,
  'two tax_rules of the same group and effective_from with different codes are both kept'
);
select throws_ok(
  $$ insert into public.tax_rules (code, country_code, kind, "group", limit_minor, currency, condition, effective_from, source_url)
     values ('zz.a.badcond', 'GB', 'allowance', 'zz.isa', 100, 'GBP', '[]'::jsonb, '2026-04-06', 'https://example.org') $$,
  '23514', null, 'tax_rules refuses condition that is not a JSON object'
);
select throws_ok(
  $$ insert into public.tax_rules (code, country_code, kind, "group", limit_minor, currency, effective_from, effective_to, source_url)
     values ('zz.a.eff.eq', 'GB', 'allowance', 'zz.isa', 100, 'GBP', '2026-04-06', '2026-04-06', 'https://example.org') $$,
  '23514', null, 'tax_rules refuses effective_to equal to effective_from'
);
select throws_ok(
  $$ insert into public.tax_rules (code, country_code, kind, "group", limit_minor, currency, effective_from, effective_to, source_url)
     values ('zz.a.eff.lt', 'GB', 'allowance', 'zz.isa', 100, 'GBP', '2026-04-06', '2026-04-05', 'https://example.org') $$,
  '23514', null, 'tax_rules refuses effective_to before effective_from'
);

-- ── globals_write_refused across all four Platform tables ────────────────────────────────────────
select set_config('request.jwt.claims',
  '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);

-- country_profiles
set local role authenticated;
select is((select currency_default::text from public.country_profiles where code = 'GB'), 'GBP', 'authenticated reads country_profiles');
select throws_ok($$ insert into public.country_profiles (code, currency_default, locale_default, timezone_default, tax_year_start) values ('JP', 'JPY', 'ja-JP', 'Asia/Tokyo', '{"month":1,"day":1}'::jsonb) $$, '42501', null, 'globals_write_refused: authenticated INSERT on country_profiles');
select throws_ok($$ update public.country_profiles set locale_default = 'en-US' where code = 'GB' $$, '42501', null, 'globals_write_refused: authenticated UPDATE on country_profiles');
select throws_ok($$ delete from public.country_profiles where code = 'GB' $$, '42501', null, 'globals_write_refused: authenticated DELETE on country_profiles');
reset role;
set local role nech_service;
select is((select currency_default::text from public.country_profiles where code = 'GB'), 'GBP', 'nech_service reads country_profiles');
select throws_ok($$ insert into public.country_profiles (code, currency_default, locale_default, timezone_default, tax_year_start) values ('JP', 'JPY', 'ja-JP', 'Asia/Tokyo', '{"month":1,"day":1}'::jsonb) $$, '42501', null, 'globals_write_refused: nech_service INSERT on country_profiles');
select throws_ok($$ update public.country_profiles set locale_default = 'en-US' where code = 'GB' $$, '42501', null, 'globals_write_refused: nech_service UPDATE on country_profiles');
select throws_ok($$ delete from public.country_profiles where code = 'GB' $$, '42501', null, 'globals_write_refused: nech_service DELETE on country_profiles');
reset role;
set local role nech_jobs;
select is((select currency_default::text from public.country_profiles where code = 'GB'), 'GBP', 'nech_jobs reads country_profiles');
select throws_ok($$ insert into public.country_profiles (code, currency_default, locale_default, timezone_default, tax_year_start) values ('JP', 'JPY', 'ja-JP', 'Asia/Tokyo', '{"month":1,"day":1}'::jsonb) $$, '42501', null, 'globals_write_refused: nech_jobs INSERT on country_profiles');
select throws_ok($$ update public.country_profiles set locale_default = 'en-US' where code = 'GB' $$, '42501', null, 'globals_write_refused: nech_jobs UPDATE on country_profiles');
select throws_ok($$ delete from public.country_profiles where code = 'GB' $$, '42501', null, 'globals_write_refused: nech_jobs DELETE on country_profiles');
reset role;

-- account_kind_labels
set local role authenticated;
select is((select labels ->> 'en-GB' from public.account_kind_labels where country_code = 'GB' and kind = 'zz_checking'), 'ZZ Current account', 'authenticated reads account_kind_labels');
select throws_ok($$ insert into public.account_kind_labels (country_code, kind, labels) values ('US', 'zz_checking', '{"en-GB":"X"}'::jsonb) $$, '42501', null, 'globals_write_refused: authenticated INSERT on account_kind_labels');
select throws_ok($$ update public.account_kind_labels set labels = '{}'::jsonb where country_code = 'GB' and kind = 'zz_checking' $$, '42501', null, 'globals_write_refused: authenticated UPDATE on account_kind_labels');
select throws_ok($$ delete from public.account_kind_labels where country_code = 'GB' and kind = 'zz_checking' $$, '42501', null, 'globals_write_refused: authenticated DELETE on account_kind_labels');
reset role;
set local role nech_service;
select is((select labels ->> 'en-GB' from public.account_kind_labels where country_code = 'GB' and kind = 'zz_checking'), 'ZZ Current account', 'nech_service reads account_kind_labels');
select throws_ok($$ insert into public.account_kind_labels (country_code, kind, labels) values ('US', 'zz_checking', '{"en-GB":"X"}'::jsonb) $$, '42501', null, 'globals_write_refused: nech_service INSERT on account_kind_labels');
select throws_ok($$ update public.account_kind_labels set labels = '{}'::jsonb where country_code = 'GB' and kind = 'zz_checking' $$, '42501', null, 'globals_write_refused: nech_service UPDATE on account_kind_labels');
select throws_ok($$ delete from public.account_kind_labels where country_code = 'GB' and kind = 'zz_checking' $$, '42501', null, 'globals_write_refused: nech_service DELETE on account_kind_labels');
reset role;
set local role nech_jobs;
select is((select labels ->> 'en-GB' from public.account_kind_labels where country_code = 'GB' and kind = 'zz_checking'), 'ZZ Current account', 'nech_jobs reads account_kind_labels');
select throws_ok($$ insert into public.account_kind_labels (country_code, kind, labels) values ('US', 'zz_checking', '{"en-GB":"X"}'::jsonb) $$, '42501', null, 'globals_write_refused: nech_jobs INSERT on account_kind_labels');
select throws_ok($$ update public.account_kind_labels set labels = '{}'::jsonb where country_code = 'GB' and kind = 'zz_checking' $$, '42501', null, 'globals_write_refused: nech_jobs UPDATE on account_kind_labels');
select throws_ok($$ delete from public.account_kind_labels where country_code = 'GB' and kind = 'zz_checking' $$, '42501', null, 'globals_write_refused: nech_jobs DELETE on account_kind_labels');
reset role;

-- account_wrappers
set local role authenticated;
select is((select liquidity from public.account_wrappers where code = 'zz.isa.instant'), 'instant', 'authenticated reads account_wrappers');
select throws_ok($$ insert into public.account_wrappers (code, country_code, kind, net_worth_group, liquidity, tax, labels) values ('zz.w.auth', 'GB', 'savings', 'savings', 'instant', '{}'::jsonb, '{"en-GB":"X"}'::jsonb) $$, '42501', null, 'globals_write_refused: authenticated INSERT on account_wrappers');
select throws_ok($$ update public.account_wrappers set liquidity = 'locked' where code = 'zz.isa.instant' $$, '42501', null, 'globals_write_refused: authenticated UPDATE on account_wrappers');
select throws_ok($$ delete from public.account_wrappers where code = 'zz.isa.instant' $$, '42501', null, 'globals_write_refused: authenticated DELETE on account_wrappers');
reset role;
set local role nech_service;
select is((select liquidity from public.account_wrappers where code = 'zz.isa.instant'), 'instant', 'nech_service reads account_wrappers');
select throws_ok($$ insert into public.account_wrappers (code, country_code, kind, net_worth_group, liquidity, tax, labels) values ('zz.w.svc', 'GB', 'savings', 'savings', 'instant', '{}'::jsonb, '{"en-GB":"X"}'::jsonb) $$, '42501', null, 'globals_write_refused: nech_service INSERT on account_wrappers');
select throws_ok($$ update public.account_wrappers set liquidity = 'locked' where code = 'zz.isa.instant' $$, '42501', null, 'globals_write_refused: nech_service UPDATE on account_wrappers');
select throws_ok($$ delete from public.account_wrappers where code = 'zz.isa.instant' $$, '42501', null, 'globals_write_refused: nech_service DELETE on account_wrappers');
reset role;
set local role nech_jobs;
select is((select liquidity from public.account_wrappers where code = 'zz.isa.instant'), 'instant', 'nech_jobs reads account_wrappers');
select throws_ok($$ insert into public.account_wrappers (code, country_code, kind, net_worth_group, liquidity, tax, labels) values ('zz.w.jobs', 'GB', 'savings', 'savings', 'instant', '{}'::jsonb, '{"en-GB":"X"}'::jsonb) $$, '42501', null, 'globals_write_refused: nech_jobs INSERT on account_wrappers');
select throws_ok($$ update public.account_wrappers set liquidity = 'locked' where code = 'zz.isa.instant' $$, '42501', null, 'globals_write_refused: nech_jobs UPDATE on account_wrappers');
select throws_ok($$ delete from public.account_wrappers where code = 'zz.isa.instant' $$, '42501', null, 'globals_write_refused: nech_jobs DELETE on account_wrappers');
reset role;

-- tax_rules
set local role authenticated;
select is((select limit_minor from public.tax_rules where code = 'zz.isa.main' and effective_from = '2026-04-06'), 2000000::bigint, 'authenticated reads tax_rules');
select throws_ok($$ insert into public.tax_rules (code, country_code, kind, "group", limit_minor, currency, effective_from, source_url) values ('zz.r.auth', 'GB', 'allowance', 'zz.isa', 100, 'GBP', '2026-04-06', 'https://example.org') $$, '42501', null, 'globals_write_refused: authenticated INSERT on tax_rules');
select throws_ok($$ update public.tax_rules set limit_minor = 100 where code = 'zz.isa.main' $$, '42501', null, 'globals_write_refused: authenticated UPDATE on tax_rules');
select throws_ok($$ delete from public.tax_rules where code = 'zz.isa.main' $$, '42501', null, 'globals_write_refused: authenticated DELETE on tax_rules');
reset role;
set local role nech_service;
select is((select limit_minor from public.tax_rules where code = 'zz.isa.main' and effective_from = '2026-04-06'), 2000000::bigint, 'nech_service reads tax_rules');
select throws_ok($$ insert into public.tax_rules (code, country_code, kind, "group", limit_minor, currency, effective_from, source_url) values ('zz.r.svc', 'GB', 'allowance', 'zz.isa', 100, 'GBP', '2026-04-06', 'https://example.org') $$, '42501', null, 'globals_write_refused: nech_service INSERT on tax_rules');
select throws_ok($$ update public.tax_rules set limit_minor = 100 where code = 'zz.isa.main' $$, '42501', null, 'globals_write_refused: nech_service UPDATE on tax_rules');
select throws_ok($$ delete from public.tax_rules where code = 'zz.isa.main' $$, '42501', null, 'globals_write_refused: nech_service DELETE on tax_rules');
reset role;
set local role nech_jobs;
select is((select limit_minor from public.tax_rules where code = 'zz.isa.main' and effective_from = '2026-04-06'), 2000000::bigint, 'nech_jobs reads tax_rules');
select throws_ok($$ insert into public.tax_rules (code, country_code, kind, "group", limit_minor, currency, effective_from, source_url) values ('zz.r.jobs', 'GB', 'allowance', 'zz.isa', 100, 'GBP', '2026-04-06', 'https://example.org') $$, '42501', null, 'globals_write_refused: nech_jobs INSERT on tax_rules');
select throws_ok($$ update public.tax_rules set limit_minor = 100 where code = 'zz.isa.main' $$, '42501', null, 'globals_write_refused: nech_jobs UPDATE on tax_rules');
select throws_ok($$ delete from public.tax_rules where code = 'zz.isa.main' $$, '42501', null, 'globals_write_refused: nech_jobs DELETE on tax_rules');
reset role;

-- anon and nech_api refused on all four tables
set local role anon;
select throws_ok('select * from public.country_profiles', '42501', null, 'anon refused on country_profiles');
select throws_ok('select * from public.account_kind_labels', '42501', null, 'anon refused on account_kind_labels');
select throws_ok('select * from public.account_wrappers', '42501', null, 'anon refused on account_wrappers');
select throws_ok('select * from public.tax_rules', '42501', null, 'anon refused on tax_rules');
reset role;

set local role nech_api;
select throws_ok('select * from public.country_profiles', '42501', null, 'nech_api without role switch refused on country_profiles');
select throws_ok('select * from public.account_kind_labels', '42501', null, 'nech_api without role switch refused on account_kind_labels');
select throws_ok('select * from public.account_wrappers', '42501', null, 'nech_api without role switch refused on account_wrappers');
select throws_ok('select * from public.tax_rules', '42501', null, 'nech_api without role switch refused on tax_rules');
reset role;

select * from finish();
rollback;
