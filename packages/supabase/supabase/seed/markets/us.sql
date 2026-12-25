-- Source: packages/supabase/supabase/seed/reference, written by `bun run seed:generate`

insert into public.country_profiles (code, currency_default, locale_default, timezone_default, tax_year_start) values
  ('US', 'USD', 'en-US', 'America/New_York', '{"month":1,"day":1}')
on conflict (code) do update set
  currency_default = excluded.currency_default,
  locale_default = excluded.locale_default,
  timezone_default = excluded.timezone_default,
  tax_year_start = excluded.tax_year_start
where (country_profiles.currency_default, country_profiles.locale_default, country_profiles.timezone_default, country_profiles.tax_year_start)
  is distinct from (excluded.currency_default, excluded.locale_default, excluded.timezone_default, excluded.tax_year_start);

insert into public.account_kind_labels (country_code, kind, labels) values
  ('US', 'checking', '{"en-GB":"Checking account"}'),
  ('US', 'savings', '{"en-GB":"Savings account"}'),
  ('US', 'credit_card', '{"en-GB":"Credit card"}'),
  ('US', 'loan', '{"en-GB":"Loan"}'),
  ('US', 'mortgage', '{"en-GB":"Mortgage"}'),
  ('US', 'investment', '{"en-GB":"Investment account"}'),
  ('US', 'crypto', '{"en-GB":"Crypto"}'),
  ('US', 'ewallet', '{"en-GB":"E-wallet"}'),
  ('US', 'cash', '{"en-GB":"Cash"}'),
  ('US', 'property', '{"en-GB":"Property"}'),
  ('US', 'vehicle', '{"en-GB":"Vehicle"}'),
  ('US', 'pension', '{"en-GB":"Retirement account"}'),
  ('US', 'other', '{"en-GB":"Other"}')
on conflict (country_code, kind) do update set
  labels = excluded.labels
where (account_kind_labels.labels)
  is distinct from (excluded.labels);

insert into public.account_wrappers (code, country_code, kind, net_worth_group, liquidity, tax, allowance_group, available_from, available_to, provider_subtypes, labels) values
  ('us.401k', 'US', 'pension', 'pension', 'locked', '{"in":"pre_tax","growth":"deferred","out":"taxable"}', null, null, null, '{"plaid":["401k"]}', '{"en-GB":"401(k)"}'),
  ('us.ira', 'US', 'pension', 'pension', 'locked', '{"growth":"deferred","out":"taxable"}', 'us.ira', null, null, '{"plaid":["ira"]}', '{"en-GB":"Traditional IRA"}'),
  ('us.ira.roth', 'US', 'pension', 'pension', 'locked', '{"in":"post_tax","growth":"exempt","out":"exempt"}', 'us.ira', null, null, '{"plaid":["roth"]}', '{"en-GB":"Roth IRA"}')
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
  ('us.ira.under-50', 'US', 'allowance', 'us.ira', 750000, 'USD', '{"age_lt":50}', null, '2026-01-01', null, 'https://www.irs.gov/retirement-plans/plan-participant-employee/retirement-topics-ira-contribution-limits'),
  ('us.ira.50-plus', 'US', 'allowance', 'us.ira', 860000, 'USD', '{"age_gte":50}', null, '2026-01-01', null, 'https://www.irs.gov/retirement-plans/plan-participant-employee/retirement-topics-ira-contribution-limits'),
  ('us.ira.window', 'US', 'attribution', 'us.ira', null, null, '{}', '"return_due_date_excl_extensions"', '2025-01-01', null, 'https://www.irs.gov/publications/p590a')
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
