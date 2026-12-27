-- Source: packages/supabase/supabase/seed/reference, written by `bun run seed:generate`

insert into public.country_profiles (code, currency_default, locale_default, timezone_default, tax_year_start) values
  ('GB', 'GBP', 'en-GB', 'Europe/London', '{"month":4,"day":6}')
on conflict (code) do update set
  currency_default = excluded.currency_default,
  locale_default = excluded.locale_default,
  timezone_default = excluded.timezone_default,
  tax_year_start = excluded.tax_year_start
where (country_profiles.currency_default, country_profiles.locale_default, country_profiles.timezone_default, country_profiles.tax_year_start)
  is distinct from (excluded.currency_default, excluded.locale_default, excluded.timezone_default, excluded.tax_year_start);

insert into public.account_kind_labels (country_code, kind, labels) values
  ('GB', 'checking', '{"en-GB":"Current account"}'),
  ('GB', 'savings', '{"en-GB":"Savings account"}'),
  ('GB', 'credit_card', '{"en-GB":"Credit card"}'),
  ('GB', 'loan', '{"en-GB":"Loan"}'),
  ('GB', 'mortgage', '{"en-GB":"Mortgage"}'),
  ('GB', 'investment', '{"en-GB":"Investment account"}'),
  ('GB', 'crypto', '{"en-GB":"Crypto"}'),
  ('GB', 'ewallet', '{"en-GB":"E-wallet"}'),
  ('GB', 'cash', '{"en-GB":"Cash"}'),
  ('GB', 'property', '{"en-GB":"Property"}'),
  ('GB', 'vehicle', '{"en-GB":"Vehicle"}'),
  ('GB', 'pension', '{"en-GB":"Pension"}'),
  ('GB', 'other', '{"en-GB":"Other"}')
on conflict (country_code, kind) do update set
  labels = excluded.labels
where (account_kind_labels.labels)
  is distinct from (excluded.labels);

insert into public.account_wrappers (code, country_code, kind, net_worth_group, liquidity, tax, allowance_group, available_from, available_to, provider_subtypes, labels) values
  ('gb.isa.cash', 'GB', 'savings', 'cash', 'instant', '{"growth":"exempt"}', 'gb.isa', null, null, '{"plaid":["cash isa"]}', '{"en-GB":"Cash ISA"}'),
  ('gb.isa.stocks', 'GB', 'investment', 'investment', 'instant', '{"growth":"exempt"}', 'gb.isa', null, null, '{"plaid":["isa"]}', '{"en-GB":"Stocks and shares ISA"}'),
  ('gb.isa.lifetime', 'GB', 'investment', 'investment', 'locked', '{"growth":"exempt"}', 'gb.isa', null, null, '{}', '{"en-GB":"Lifetime ISA"}'),
  ('gb.sipp', 'GB', 'pension', 'pension', 'locked', '{"in":"pre_tax","growth":"deferred","out":"taxable"}', null, null, null, '{"plaid":["sipp"]}', '{"en-GB":"Self-invested personal pension (SIPP)"}')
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
  ('gb.isa', 'GB', 'allowance', 'gb.isa', 2000000, 'GBP', '{}', null, '2026-04-06', null, 'https://www.gov.uk/individual-savings-accounts'),
  ('gb.isa.lifetime', 'GB', 'allowance', 'gb.isa', 400000, 'GBP', '{"wrapper_codes":["gb.isa.lifetime"]}', null, '2026-04-06', null, 'https://www.gov.uk/lifetime-isa')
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
