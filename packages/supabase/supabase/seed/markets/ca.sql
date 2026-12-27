-- Source: packages/supabase/supabase/seed/reference, written by `bun run seed:generate`

insert into public.country_profiles (code, currency_default, locale_default, timezone_default, tax_year_start) values
  ('CA', 'CAD', 'en-CA', 'America/Toronto', '{"month":1,"day":1}')
on conflict (code) do update set
  currency_default = excluded.currency_default,
  locale_default = excluded.locale_default,
  timezone_default = excluded.timezone_default,
  tax_year_start = excluded.tax_year_start
where (country_profiles.currency_default, country_profiles.locale_default, country_profiles.timezone_default, country_profiles.tax_year_start)
  is distinct from (excluded.currency_default, excluded.locale_default, excluded.timezone_default, excluded.tax_year_start);

insert into public.account_kind_labels (country_code, kind, labels) values
  ('CA', 'checking', '{"en-GB":"Chequing account"}'),
  ('CA', 'savings', '{"en-GB":"Savings account"}'),
  ('CA', 'credit_card', '{"en-GB":"Credit card"}'),
  ('CA', 'loan', '{"en-GB":"Loan"}'),
  ('CA', 'mortgage', '{"en-GB":"Mortgage"}'),
  ('CA', 'investment', '{"en-GB":"Investment account"}'),
  ('CA', 'crypto', '{"en-GB":"Crypto"}'),
  ('CA', 'ewallet', '{"en-GB":"E-wallet"}'),
  ('CA', 'cash', '{"en-GB":"Cash"}'),
  ('CA', 'property', '{"en-GB":"Property"}'),
  ('CA', 'vehicle', '{"en-GB":"Vehicle"}'),
  ('CA', 'pension', '{"en-GB":"Pension"}'),
  ('CA', 'other', '{"en-GB":"Other"}')
on conflict (country_code, kind) do update set
  labels = excluded.labels
where (account_kind_labels.labels)
  is distinct from (excluded.labels);

insert into public.account_wrappers (code, country_code, kind, net_worth_group, liquidity, tax, allowance_group, available_from, available_to, provider_subtypes, labels) values
  ('ca.rrsp', 'CA', 'pension', 'pension', 'instant', '{"in":"pre_tax","growth":"deferred","out":"taxable"}', 'ca.rrsp', null, null, '{"plaid":["rrsp"]}', '{"en-GB":"Registered Retirement Savings Plan (RRSP)"}'),
  ('ca.tfsa', 'CA', 'investment', 'investment', 'instant', '{"in":"post_tax","growth":"exempt","out":"exempt"}', 'ca.tfsa', null, null, '{"plaid":["tfsa"]}', '{"en-GB":"Tax-Free Savings Account (TFSA)"}')
on conflict (code) do update set
  country_code = excluded.country_code,
  kind = excluded.kind,
  net_worth_group = excluded.net_worth_group,
  liquidity = excluded.liquidity,
  tax = excluded.tax,
  allowance_group = excluded.allowance_group,
  available_from = excluded.available_from,
  available_to = excluded.available_to,
  provider_subtypes = excluded.provider_subtypes,
  labels = excluded.labels
where (account_wrappers.country_code, account_wrappers.kind, account_wrappers.net_worth_group, account_wrappers.liquidity, account_wrappers.tax, account_wrappers.allowance_group, account_wrappers.available_from, account_wrappers.available_to, account_wrappers.provider_subtypes, account_wrappers.labels)
  is distinct from (excluded.country_code, excluded.kind, excluded.net_worth_group, excluded.liquidity, excluded.tax, excluded.allowance_group, excluded.available_from, excluded.available_to, excluded.provider_subtypes, excluded.labels);

insert into public.tax_rules (code, country_code, kind, "group", limit_minor, currency, condition, attribution, effective_from, effective_to, source_url) values
  ('ca.rrsp', 'CA', 'allowance', 'ca.rrsp', 3381000, 'CAD', '{}', null, '2026-01-01', '2027-01-01', 'https://www.canada.ca/en/revenue-agency/services/tax/registered-plans-administrators/pspa/mp-rrsp-dpsp-tfsa-limits-ympe.html'),
  ('ca.rrsp', 'CA', 'allowance', 'ca.rrsp', 3539000, 'CAD', '{}', null, '2027-01-01', null, 'https://www.canada.ca/en/revenue-agency/services/tax/registered-plans-administrators/pspa/mp-rrsp-dpsp-tfsa-limits-ympe.html'),
  ('ca.tfsa', 'CA', 'allowance', 'ca.tfsa', 700000, 'CAD', '{}', null, '2026-01-01', '2027-01-01', 'https://www.canada.ca/en/revenue-agency/services/tax/registered-plans-administrators/pspa/mp-rrsp-dpsp-tfsa-limits-ympe.html'),
  ('ca.tfsa', 'CA', 'allowance', 'ca.tfsa', 750000, 'CAD', '{}', null, '2027-01-01', null, 'https://www.canada.ca/en/revenue-agency/services/tax/registered-plans-administrators/pspa/mp-rrsp-dpsp-tfsa-limits-ympe.html'),
  ('ca.rrsp.window', 'CA', 'attribution', 'ca.rrsp', null, null, '{}', '{"day_of_next_year":60,"weekend":"next_business_day"}', '2025-01-01', null, 'https://www.canada.ca/en/revenue-agency/services/tax/businesses/topics/completing-slips-summaries/financial-slips-summaries/rrsp-contribution-receipt-return/contribution-year.html')
on conflict (code, effective_from) do update set
  country_code = excluded.country_code,
  kind = excluded.kind,
  "group" = excluded."group",
  limit_minor = excluded.limit_minor,
  currency = excluded.currency,
  condition = excluded.condition,
  attribution = excluded.attribution,
  effective_to = excluded.effective_to,
  source_url = excluded.source_url
where (tax_rules.country_code, tax_rules.kind, tax_rules."group", tax_rules.limit_minor, tax_rules.currency, tax_rules.condition, tax_rules.attribution, tax_rules.effective_to, tax_rules.source_url)
  is distinct from (excluded.country_code, excluded.kind, excluded."group", excluded.limit_minor, excluded.currency, excluded.condition, excluded.attribution, excluded.effective_to, excluded.source_url);
