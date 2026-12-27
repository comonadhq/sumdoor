-- Source: packages/supabase/supabase/seed/reference, written by `bun run seed:generate`

insert into public.country_profiles (code, currency_default, locale_default, timezone_default, tax_year_start) values
  ('DE', 'EUR', 'de-DE', 'Europe/Berlin', '{"month":1,"day":1}')
on conflict (code) do update set
  currency_default = excluded.currency_default,
  locale_default = excluded.locale_default,
  timezone_default = excluded.timezone_default,
  tax_year_start = excluded.tax_year_start
where (country_profiles.currency_default, country_profiles.locale_default, country_profiles.timezone_default, country_profiles.tax_year_start)
  is distinct from (excluded.currency_default, excluded.locale_default, excluded.timezone_default, excluded.tax_year_start);

insert into public.account_kind_labels (country_code, kind, labels) values
  ('DE', 'checking', '{"en-GB":"Current account"}'),
  ('DE', 'savings', '{"en-GB":"Savings account"}'),
  ('DE', 'credit_card', '{"en-GB":"Credit card"}'),
  ('DE', 'loan', '{"en-GB":"Loan"}'),
  ('DE', 'mortgage', '{"en-GB":"Mortgage"}'),
  ('DE', 'investment', '{"en-GB":"Investment account"}'),
  ('DE', 'crypto', '{"en-GB":"Crypto"}'),
  ('DE', 'ewallet', '{"en-GB":"E-wallet"}'),
  ('DE', 'cash', '{"en-GB":"Cash"}'),
  ('DE', 'property', '{"en-GB":"Property"}'),
  ('DE', 'vehicle', '{"en-GB":"Vehicle"}'),
  ('DE', 'pension', '{"en-GB":"Pension"}'),
  ('DE', 'other', '{"en-GB":"Other"}')
on conflict (country_code, kind) do update set
  labels = excluded.labels
where (account_kind_labels.labels)
  is distinct from (excluded.labels);

insert into public.account_wrappers (code, country_code, kind, net_worth_group, liquidity, tax, allowance_group, available_from, available_to, provider_subtypes, labels) values
  ('de.riester', 'DE', 'pension', 'pension', 'locked', '{"in":"pre_tax","growth":"deferred","out":"taxable"}', null, null, '2027-01-01', '{}', '{"en-GB":"Riester pension"}'),
  ('de.altersvorsorgedepot', 'DE', 'pension', 'pension', 'locked', '{"in":"pre_tax","growth":"deferred","out":"taxable"}', null, '2027-01-01', null, '{}', '{"en-GB":"Altersvorsorgedepot (pension investment account)"}')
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
