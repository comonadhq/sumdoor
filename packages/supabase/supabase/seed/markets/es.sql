-- Source: packages/supabase/supabase/seed/reference, written by `bun run seed:generate`

insert into public.country_profiles (code, currency_default, locale_default, timezone_default, tax_year_start) values
  ('ES', 'EUR', 'es-ES', 'Europe/Madrid', '{"month":1,"day":1}')
on conflict (code) do update set
  currency_default = excluded.currency_default,
  locale_default = excluded.locale_default,
  timezone_default = excluded.timezone_default,
  tax_year_start = excluded.tax_year_start
where (country_profiles.currency_default, country_profiles.locale_default, country_profiles.timezone_default, country_profiles.tax_year_start)
  is distinct from (excluded.currency_default, excluded.locale_default, excluded.timezone_default, excluded.tax_year_start);

insert into public.account_kind_labels (country_code, kind, labels) values
  ('ES', 'checking', '{"en-GB":"Current account"}'),
  ('ES', 'savings', '{"en-GB":"Savings account"}'),
  ('ES', 'credit_card', '{"en-GB":"Credit card"}'),
  ('ES', 'loan', '{"en-GB":"Loan"}'),
  ('ES', 'mortgage', '{"en-GB":"Mortgage"}'),
  ('ES', 'investment', '{"en-GB":"Investment account"}'),
  ('ES', 'crypto', '{"en-GB":"Crypto"}'),
  ('ES', 'ewallet', '{"en-GB":"E-wallet"}'),
  ('ES', 'cash', '{"en-GB":"Cash"}'),
  ('ES', 'property', '{"en-GB":"Property"}'),
  ('ES', 'vehicle', '{"en-GB":"Vehicle"}'),
  ('ES', 'pension', '{"en-GB":"Pension"}'),
  ('ES', 'other', '{"en-GB":"Other"}')
on conflict (country_code, kind) do update set
  labels = excluded.labels
where (account_kind_labels.labels)
  is distinct from (excluded.labels);
