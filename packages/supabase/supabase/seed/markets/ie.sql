-- Source: packages/supabase/supabase/seed/reference, written by `bun run seed:generate`

insert into public.country_profiles (code, currency_default, locale_default, timezone_default, tax_year_start) values
  ('IE', 'EUR', 'en-IE', 'Europe/Dublin', '{"month":1,"day":1}')
on conflict (code) do update set
  currency_default = excluded.currency_default,
  locale_default = excluded.locale_default,
  timezone_default = excluded.timezone_default,
  tax_year_start = excluded.tax_year_start
where (country_profiles.currency_default, country_profiles.locale_default, country_profiles.timezone_default, country_profiles.tax_year_start)
  is distinct from (excluded.currency_default, excluded.locale_default, excluded.timezone_default, excluded.tax_year_start);

insert into public.account_kind_labels (country_code, kind, labels) values
  ('IE', 'checking', '{"en-GB":"Current account"}'),
  ('IE', 'savings', '{"en-GB":"Savings account"}'),
  ('IE', 'credit_card', '{"en-GB":"Credit card"}'),
  ('IE', 'loan', '{"en-GB":"Loan"}'),
  ('IE', 'mortgage', '{"en-GB":"Mortgage"}'),
  ('IE', 'investment', '{"en-GB":"Investment account"}'),
  ('IE', 'crypto', '{"en-GB":"Crypto"}'),
  ('IE', 'ewallet', '{"en-GB":"E-wallet"}'),
  ('IE', 'cash', '{"en-GB":"Cash"}'),
  ('IE', 'property', '{"en-GB":"Property"}'),
  ('IE', 'vehicle', '{"en-GB":"Vehicle"}'),
  ('IE', 'pension', '{"en-GB":"Pension"}'),
  ('IE', 'other', '{"en-GB":"Other"}')
on conflict (country_code, kind) do update set
  labels = excluded.labels
where (account_kind_labels.labels)
  is distinct from (excluded.labels);
