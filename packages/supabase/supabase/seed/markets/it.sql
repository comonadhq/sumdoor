-- Source: packages/supabase/supabase/seed/reference, written by `bun run seed:generate`

insert into public.country_profiles (code, currency_default, locale_default, timezone_default, tax_year_start) values
  ('IT', 'EUR', 'it-IT', 'Europe/Rome', '{"month":1,"day":1}')
on conflict (code) do update set
  currency_default = excluded.currency_default,
  locale_default = excluded.locale_default,
  timezone_default = excluded.timezone_default,
  tax_year_start = excluded.tax_year_start
where (country_profiles.currency_default, country_profiles.locale_default, country_profiles.timezone_default, country_profiles.tax_year_start)
  is distinct from (excluded.currency_default, excluded.locale_default, excluded.timezone_default, excluded.tax_year_start);

insert into public.account_kind_labels (country_code, kind, labels) values
  ('IT', 'checking', '{"en-GB":"Current account"}'),
  ('IT', 'savings', '{"en-GB":"Savings account"}'),
  ('IT', 'credit_card', '{"en-GB":"Credit card"}'),
  ('IT', 'loan', '{"en-GB":"Loan"}'),
  ('IT', 'mortgage', '{"en-GB":"Mortgage"}'),
  ('IT', 'investment', '{"en-GB":"Investment account"}'),
  ('IT', 'crypto', '{"en-GB":"Crypto"}'),
  ('IT', 'ewallet', '{"en-GB":"E-wallet"}'),
  ('IT', 'cash', '{"en-GB":"Cash"}'),
  ('IT', 'property', '{"en-GB":"Property"}'),
  ('IT', 'vehicle', '{"en-GB":"Vehicle"}'),
  ('IT', 'pension', '{"en-GB":"Pension"}'),
  ('IT', 'other', '{"en-GB":"Other"}')
on conflict (country_code, kind) do update set
  labels = excluded.labels
where (account_kind_labels.labels)
  is distinct from (excluded.labels);
