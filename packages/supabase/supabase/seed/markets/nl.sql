-- Source: packages/supabase/supabase/seed/reference, written by `bun run seed:generate`

insert into public.country_profiles (code, currency_default, locale_default, timezone_default, tax_year_start) values
  ('NL', 'EUR', 'nl-NL', 'Europe/Amsterdam', '{"month":1,"day":1}')
on conflict (code) do update set
  currency_default = excluded.currency_default,
  locale_default = excluded.locale_default,
  timezone_default = excluded.timezone_default,
  tax_year_start = excluded.tax_year_start
where (country_profiles.currency_default, country_profiles.locale_default, country_profiles.timezone_default, country_profiles.tax_year_start)
  is distinct from (excluded.currency_default, excluded.locale_default, excluded.timezone_default, excluded.tax_year_start);

insert into public.account_kind_labels (country_code, kind, labels) values
  ('NL', 'checking', '{"en-GB":"Current account"}'),
  ('NL', 'savings', '{"en-GB":"Savings account"}'),
  ('NL', 'credit_card', '{"en-GB":"Credit card"}'),
  ('NL', 'loan', '{"en-GB":"Loan"}'),
  ('NL', 'mortgage', '{"en-GB":"Mortgage"}'),
  ('NL', 'investment', '{"en-GB":"Investment account"}'),
  ('NL', 'crypto', '{"en-GB":"Crypto"}'),
  ('NL', 'ewallet', '{"en-GB":"E-wallet"}'),
  ('NL', 'cash', '{"en-GB":"Cash"}'),
  ('NL', 'property', '{"en-GB":"Property"}'),
  ('NL', 'vehicle', '{"en-GB":"Vehicle"}'),
  ('NL', 'pension', '{"en-GB":"Pension"}'),
  ('NL', 'other', '{"en-GB":"Other"}')
on conflict (country_code, kind) do update set
  labels = excluded.labels
where (account_kind_labels.labels)
  is distinct from (excluded.labels);
