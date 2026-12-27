-- Context: Enrichment · Platform · Block: B10/S2 · Band: 30–32
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;

select plan(46);

create temp view tree as
  select c.*, p.slug as parent
  from public.categories c
  left join public.categories p on (p.id = c.parent_id)
  where c.space_id is null;

create temp view commitments as
  select * from tree where cardinality(country_codes) > 0;

create temp view account_kinds as
  select unnest(array['checking', 'savings', 'credit_card', 'loan', 'mortgage', 'investment', 'crypto',
    'ewallet', 'cash', 'property', 'vehicle', 'pension', 'other']) as kind;

select results_eq(
  $$ select code::text, currency_default::text, locale_default, timezone_default,
            (tax_year_start ->> 'month')::int, (tax_year_start ->> 'day')::int
     from public.country_profiles order by code $$,
  $$ values
    ('CA', 'CAD', 'en-CA', 'America/Toronto', 1, 1),
    ('DE', 'EUR', 'de-DE', 'Europe/Berlin', 1, 1),
    ('ES', 'EUR', 'es-ES', 'Europe/Madrid', 1, 1),
    ('FR', 'EUR', 'fr-FR', 'Europe/Paris', 1, 1),
    ('GB', 'GBP', 'en-GB', 'Europe/London', 4, 6),
    ('IE', 'EUR', 'en-IE', 'Europe/Dublin', 1, 1),
    ('IT', 'EUR', 'it-IT', 'Europe/Rome', 1, 1),
    ('NL', 'EUR', 'nl-NL', 'Europe/Amsterdam', 1, 1),
    ('US', 'USD', 'en-US', 'America/New_York', 1, 1) $$,
  'country_profiles holds the nine seeded countries with their defaults and tax-year starts'
);
select is(util.tax_year('GB', date '2026-04-05'), '2025-26', 'GB 5 April 2026 is in 2025-26');
select is(util.tax_year('GB', date '2026-04-06'), '2026-27', 'GB 6 April 2026 is in 2026-27');
select is(util.tax_year('IE', date '2026-04-05'), '2026', 'IE keeps the calendar year');

select is_empty(
  $$ select slug from tree where parent_id is not null and parent is null $$,
  'every child Category has its global parent'
);
select is_empty(
  $$ select slug from tree where name is not null or coalesce(btrim(labels ->> 'en-GB'), '') = '' $$,
  'every global Category has a label under the source copy locale and no name'
);
select is_empty(
  $$ select t.slug, u.code from tree t cross join unnest(t.country_codes) as u (code)
     where not exists (select 1 from public.countries k where k.code = u.code) $$,
  'every element of country_codes is a country'
);
select results_eq(
  $$ select labels ->> 'en-GB', flow_type_default from tree where system order by slug $$,
  $$ values
    ('Cash', 'discretionary_irregular'),
    ('Fees & interest', 'fees_interest'),
    ('Refund', null),
    ('Transfer', null),
    ('Uncategorised', null) $$,
  'the five system Categories carry the defaults of their contract'
);

select set_eq(
  $$ select slug from tree where parent is null and flow_type_default = 'essential_regular' $$,
  array['childcare-education', 'housing', 'insurance', 'taxes', 'telecom', 'utilities'],
  'the parents of the fixed commitments, taxes and telecom among them, default to essential_regular'
);
select is_empty(
  $$ select c.slug from tree c join tree p on (p.slug = c.parent)
     where c.flow_type_default is distinct from p.flow_type_default $$,
  'every child carries the default band of its parent, or none where the parent has none'
);
select is_empty(
  $$ select slug from commitments where flow_type_default is distinct from 'essential_regular' $$,
  'every country commitment child defaults to essential_regular'
);
select set_has(
  $$ select slug from tree where flow_type_default = 'fees_interest' $$,
  $$ values ('loan-interest'), ('card-interest'), ('bank-fees'), ('fx-fees'), ('atm-fees') $$,
  'interest paid and bank, card, FX and ATM fees default to fees_interest'
);
select set_eq(
  $$ select slug from tree where flow_type_default = 'loan_principal' $$,
  array['loan-repayments', 'car-loan', 'student-loan', 'personal-loan'],
  'repayments of a loan other than a mortgage default to loan_principal'
);
select set_eq(
  $$ select slug from tree where parent is null and flow_type_default is null $$,
  array['income', 'savings-investing', 'refund', 'transfer', 'uncategorised'],
  'only income, money put aside and three system Categories have no default at the top level'
);
select set_eq(
  $$ select slug from tree where parent is null and flow_type_default = 'discretionary_irregular' $$,
  array['cash', 'children', 'entertainment', 'food-drink', 'gifts-donations', 'health-wellbeing',
    'home-garden', 'pets', 'services', 'shopping', 'transport', 'travel'],
  'every other spend Category defaults to discretionary_irregular'
);
select set_has(
  $$ select slug from tree where parent = 'housing' $$,
  $$ values ('rent'), ('mortgage') $$,
  'rent and mortgage are housing commitments'
);

select results_eq(
  $$ select labels ->> 'en-GB', array_to_string(country_codes, ',') from tree
     where slug in ('council-tax', 'domestic-rates', 'property-tax') order by slug $$,
  $$ values ('Council tax', 'GB'), ('Domestic rates', 'GB'), ('Property tax', 'US,CA') $$,
  'Council tax and Domestic rates are shown in GB and Property tax in the US and CA'
);
select results_eq(
  $$ select slug, parent, array_to_string(country_codes, ',') from commitments order by slug $$,
  $$ values
    ('canone-tv', 'taxes', 'IT'),
    ('council-tax', 'taxes', 'GB'),
    ('domestic-rates', 'taxes', 'GB'),
    ('estimated-tax', 'taxes', 'US'),
    ('gemeentelijke-belastingen', 'taxes', 'NL'),
    ('grundsteuer', 'taxes', 'DE'),
    ('hausgeld', 'housing', 'DE'),
    ('hoa-dues', 'housing', 'US,CA'),
    ('ibi', 'taxes', 'ES'),
    ('imu', 'taxes', 'IT'),
    ('ivtm', 'taxes', 'ES'),
    ('property-tax', 'taxes', 'US,CA'),
    ('rundfunkbeitrag', 'taxes', 'DE'),
    ('self-assessment', 'taxes', 'GB'),
    ('tax-instalments', 'taxes', 'CA'),
    ('taxe-fonciere', 'taxes', 'FR'),
    ('tv-licence', 'taxes', 'GB'),
    ('vehicle-tax', 'taxes', 'GB'),
    ('waterschapsbelasting', 'taxes', 'NL'),
    ('zorgverzekering', 'insurance', 'NL') $$,
  'the commitment children sit under their parent and are shown in their countries'
);
select results_eq(
  $$ select slug, cadence_hint from tree where cadence_hint is not null order by slug $$,
  $$ values
    ('council-tax', '{"every": "month", "count": 10, "starts": "04"}'::jsonb),
    ('estimated-tax', '{"months": ["01", "04", "06", "09"]}'::jsonb),
    ('grundsteuer', '{"months": ["02", "05", "08", "11"]}'::jsonb),
    ('imu', '{"months": ["06", "12"]}'::jsonb),
    ('self-assessment', '{"months": ["01", "07"]}'::jsonb),
    ('tax-instalments', '{"months": ["03", "06", "09", "12"]}'::jsonb),
    ('taxe-fonciere', '{"every": "month", "count": 10, "starts": "01"}'::jsonb) $$,
  'only the commitments with known instalment months carry a cadence hint'
);
select set_eq(
  $$ select slug from commitments where cardinality(payee_hints) = 0 $$,
  array['canone-tv'],
  'the canone, which has no Transaction of its own, is the one commitment with no payee hint'
);
select is_empty(
  $$ select slug from tree where cardinality(payee_hints) > 0 and cardinality(country_codes) = 0 $$,
  'only a country commitment carries payee hints'
);
select is_empty(
  $$ select t.slug, u.hint from tree t cross join unnest(t.payee_hints) as u (hint)
     where u.hint <> lower(btrim(u.hint)) or char_length(u.hint) not between 3 and 40 $$,
  'every payee hint is lower case, trimmed and 3 to 40 characters'
);
select is_empty(
  $$ select slug from tree
     where cardinality(payee_hints) <> (select count(distinct u.hint) from unnest(payee_hints) as u (hint)) $$,
  'no payee hint is in its array twice'
);
select set_eq(
  $$ select slug from tree where amount_agnostic $$,
  array['utilities', 'electricity-gas', 'water', 'sewerage-waste', 'telecom', 'phone', 'internet'],
  'the utilities and telecom Categories are amount agnostic and no other is'
);
select is_empty(
  $$ select slug from tree where 'IE' = any (country_codes) $$,
  'no global Category names IE before gate g of its market review'
);
select is_empty(
  $$ select slug from tree where slug = 'comunidad' $$,
  'the comunidad record, marked not verified, has no row'
);

select results_eq(
  $$ select m.provider, m.provider_code, c.slug, m.match
     from public.category_mappings m join public.categories c on (c.id = m.category_id)
     where m.provider_code in ('GOVERNMENT_AND_NON_PROFIT_TAX_PAYMENT', 'fees_and_charges.taxes')
        or m.provider = 'mcc'
     order by m.provider, m.provider_code $$,
  $$ values
    ('mcc', '4814', 'phone', 'exact'),
    ('mcc', '4900', 'utilities', 'parent_only'),
    ('mcc', '6300', 'insurance', 'parent_only'),
    ('mcc', '6513', 'housing', 'parent_only'),
    ('mcc', '8351', 'childcare', 'exact'),
    ('mcc', '9311', 'taxes', 'parent_only'),
    ('mcc', '9399', 'government-services', 'exact'),
    ('plaid_pfc_v2', 'GOVERNMENT_AND_NON_PROFIT_TAX_PAYMENT', 'taxes', 'parent_only'),
    ('saltedge_v6', 'fees_and_charges.taxes', 'taxes', 'parent_only') $$,
  'the merged tax codes and the seeded MCCs reach their Category'
);
select is_empty(
  $$ select m.provider_code from public.category_mappings m join commitments c on (c.id = m.category_id) $$,
  'no code reaches a country commitment'
);
select is_empty(
  $$ select provider_code from public.category_mappings where country is not null $$,
  'every seeded mapping is for every market'
);
select results_eq(
  $$ select provider, count(*)::int from public.category_mappings group by provider order by provider $$,
  $$ values ('mcc', 7), ('plaid_pfc_v2', 127), ('saltedge_v6', 69) $$,
  'every Plaid detailed code and every Salt Edge personal code of the lists has its row'
);

select set_eq(
  $$ select p.code::text || ' ' || k.kind from public.country_profiles p cross join account_kinds k $$,
  $$ select country_code::text || ' ' || kind from public.account_kind_labels $$,
  'every profiled country names each of the thirteen Account kinds, and no other kind'
);
select is_empty(
  $$ select country_code, kind from public.account_kind_labels
     where coalesce(btrim(labels ->> 'en-GB'), '') = '' $$,
  'every Account kind has a name under the source copy locale'
);
select results_eq(
  $$ select country_code::text, labels ->> 'en-GB' from public.account_kind_labels
     where kind = 'checking' and country_code in ('CA', 'DE', 'GB', 'US') order by country_code $$,
  $$ values ('CA', 'Chequing account'), ('DE', 'Current account'), ('GB', 'Current account'),
            ('US', 'Checking account') $$,
  'a market keeps its own English name for a kind and otherwise takes the GB name'
);

select results_eq(
  $$ select code, country_code::text, kind, net_worth_group, liquidity, tax ->> 'growth', allowance_group
     from public.account_wrappers order by code $$,
  $$ values
    ('ca.rrsp', 'CA', 'pension', 'pension', 'instant', 'deferred', 'ca.rrsp'),
    ('ca.tfsa', 'CA', 'investment', 'investment', 'instant', 'exempt', 'ca.tfsa'),
    ('de.altersvorsorgedepot', 'DE', 'pension', 'pension', 'locked', 'deferred', null),
    ('de.riester', 'DE', 'pension', 'pension', 'locked', 'deferred', null),
    ('fr.livret-a', 'FR', 'savings', 'cash', 'instant', 'exempt', null),
    ('fr.pea', 'FR', 'investment', 'investment', 'locked', 'deferred', null),
    ('gb.isa.cash', 'GB', 'savings', 'cash', 'instant', 'exempt', 'gb.isa'),
    ('gb.isa.lifetime', 'GB', 'investment', 'investment', 'locked', 'exempt', 'gb.isa'),
    ('gb.isa.stocks', 'GB', 'investment', 'investment', 'instant', 'exempt', 'gb.isa'),
    ('gb.sipp', 'GB', 'pension', 'pension', 'locked', 'deferred', null),
    ('us.401k', 'US', 'pension', 'pension', 'locked', 'deferred', null),
    ('us.ira', 'US', 'pension', 'pension', 'locked', 'deferred', 'us.ira'),
    ('us.ira.roth', 'US', 'pension', 'pension', 'locked', 'exempt', 'us.ira') $$,
  'the seeded wrappers with their kind, group, liquidity, growth and allowance group'
);
select is_empty(
  $$ select code from public.account_wrappers
     where kind not in (select kind from account_kinds) or net_worth_group not in (select kind from account_kinds) $$,
  'every wrapper kind and net worth group is one of the thirteen Account kinds'
);
select is_empty(
  $$ select code from public.account_wrappers where kind in ('investment', 'pension')
     and coalesce(tax ->> 'growth', '') not in ('exempt', 'deferred', 'taxable') $$,
  'every investment and pension wrapper says how growth is taxed'
);
select is_empty(
  $$ select code from public.account_wrappers where coalesce(btrim(labels ->> 'en-GB'), '') = '' $$,
  'every wrapper has a name under the source copy locale'
);
select results_eq(
  $$ select code, available_from, available_to from public.account_wrappers
     where available_from is not null or available_to is not null order by code $$,
  $$ values
    ('de.altersvorsorgedepot', date '2027-01-01', null::date),
    ('de.riester', null::date, date '2027-01-01') $$,
  'Riester closes on the day the Altersvorsorgedepot opens'
);
select is(
  (select provider_subtypes from public.account_wrappers where code = 'gb.isa.cash'),
  '{"plaid": ["cash isa"]}'::jsonb,
  'the Plaid subtype cash isa suggests the cash ISA wrapper'
);

select results_eq(
  $$ select code, country_code::text, kind, "group", limit_minor, currency::text, condition, attribution,
            effective_from, effective_to
     from public.tax_rules order by code, effective_from $$,
  $$ values
    ('ca.rrsp', 'CA', 'allowance', 'ca.rrsp', 3381000::bigint, 'CAD', '{}'::jsonb, null::jsonb, date '2026-01-01', date '2027-01-01'),
    ('ca.rrsp', 'CA', 'allowance', 'ca.rrsp', 3539000, 'CAD', '{}', null, '2027-01-01', null),
    ('ca.rrsp.window', 'CA', 'attribution', 'ca.rrsp', null, null, '{}', '{"day_of_next_year": 60, "weekend": "next_business_day"}', '2025-01-01', null),
    ('ca.tfsa', 'CA', 'allowance', 'ca.tfsa', 700000, 'CAD', '{}', null, '2026-01-01', '2027-01-01'),
    ('ca.tfsa', 'CA', 'allowance', 'ca.tfsa', 750000, 'CAD', '{}', null, '2027-01-01', null),
    ('gb.isa', 'GB', 'allowance', 'gb.isa', 2000000, 'GBP', '{}', null, '2026-04-06', null),
    ('gb.isa.lifetime', 'GB', 'allowance', 'gb.isa', 400000, 'GBP', '{"wrapper_codes": ["gb.isa.lifetime"]}', null, '2026-04-06', null),
    ('us.ira.50-plus', 'US', 'allowance', 'us.ira', 860000, 'USD', '{"age_gte": 50}', null, '2026-01-01', null),
    ('us.ira.under-50', 'US', 'allowance', 'us.ira', 750000, 'USD', '{"age_lt": 50}', null, '2026-01-01', null),
    ('us.ira.window', 'US', 'attribution', 'us.ira', null, null, '{}', '"return_due_date_excl_extensions"', '2025-01-01', null) $$,
  'tax_rules holds the sourced allowances and windows, and no other row'
);
select is_empty(
  $$ select r.code from public.tax_rules r
     where not starts_with(r."group", lower(r.country_code::text) || '.')
        or not exists (select 1 from public.account_wrappers w
                       where w.country_code = r.country_code and w.allowance_group = r."group") $$,
  'every rule group belongs to its country and to a seeded wrapper of it'
);
select is_empty(
  $$ select r.code, u.wrapper from public.tax_rules r
     cross join jsonb_array_elements_text(coalesce(r.condition -> 'wrapper_codes', '[]')) as u (wrapper)
     where not exists (select 1 from public.account_wrappers w
                       where w.code = u.wrapper and w.allowance_group = r."group") $$,
  'every sub-limit names wrappers of its own group'
);
select is_empty(
  $$ select a.code from public.tax_rules a join public.tax_rules b
       on (a.code = b.code and a.effective_from < b.effective_from)
     where coalesce(a.effective_to, 'infinity'::date) > b.effective_from $$,
  'no two rows of one rule overlap in time'
);
select is_empty(
  $$ select a.code, b.code from public.tax_rules a join public.tax_rules b
       on (a."group" = b."group" and a.kind = b.kind and a.code < b.code)
     where a.condition -> 'wrapper_codes' is not distinct from b.condition -> 'wrapper_codes'
       and daterange(a.effective_from, a.effective_to) && daterange(b.effective_from, b.effective_to)
       and int4range((a.condition ->> 'age_gte')::int, (a.condition ->> 'age_lt')::int)
        && int4range((b.condition ->> 'age_gte')::int, (b.condition ->> 'age_lt')::int) $$,
  'no two rules of one group, date and wrapper scope cover the same age'
);
select is_empty(
  $$ select code from public.tax_rules where source_url !~ '^https://' $$,
  'every rule names a public source'
);
select is_empty(
  $$ select code from public.account_wrappers where country_code = 'IE'
     union all select code from public.tax_rules where country_code = 'IE' $$,
  'IE has no wrapper and no rule before gate g of its market review'
);

select * from finish();
rollback;
