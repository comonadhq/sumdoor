-- Context: Ledger (shared kernel) · Access · Block: B02/S2 · Band: 00–09 (spine)
-- The two global reference tables every money and market column references: `currencies` (ADR 0003
-- D1) and `countries` (DZ-77; declared here because band 00–09 has no free file number). DDL only:
-- the rows come from the hand-written `<ts>_currencies_data.sql` migration, never from seed, and no
-- runtime role may write either table (ADR 0009 D6).

create table public.currencies (
  code char(3) not null,
  exponent smallint not null,
  is_iso boolean not null,
  name text not null,
  symbol text,
  constraint currencies_pkey primary key (code),
  constraint currencies_code_check check (code ~ '^[A-Z]{3}$'),
  constraint currencies_exponent_check check (exponent between 0 and 18),
  constraint currencies_name_check check (name <> ''),
  constraint currencies_symbol_check check (symbol <> '')
);

comment on table public.currencies is
  'ISO 4217 currencies with a numeric minor unit, plus XXX; global, written only by migration, no crypto row (ADR 0003 D1, DZ-80). retention: {"rules":[{"keep":"global","action":"delete"}],"export":false}';
comment on column public.currencies.code is
  'ISO 4217 alphabetic code; the key every currency column references';
comment on column public.currencies.exponent is
  'ISO 4217 minor unit: the power of ten between one major unit and the minor units every *_minor column stores (GBP 2, JPY 0, BHD 3)';
comment on column public.currencies.is_iso is
  'whether the code is on the ISO 4217 list; false only for a non-ISO row, which also carries its own symbol';
comment on column public.currencies.name is
  'the English name ISO 4217 gives the currency; a fallback label where Intl.DisplayNames has no name for the code';
comment on column public.currencies.symbol is
  'display symbol for a non-ISO row, which Intl cannot render; null for every ISO code, whose symbol Intl renders in the User''s locale (ADR 0012 D5)';

alter table public.currencies enable row level security;
alter table public.currencies force row level security;

create policy currencies_select_authenticated on public.currencies
  for select to authenticated using (true);

revoke all on table public.currencies from public, anon;
grant select on table public.currencies to authenticated, sumdoor_service, sumdoor_jobs;

create table public.countries (
  code char(2) not null,
  constraint countries_pkey primary key (code),
  constraint countries_code_check check (code ~ '^[A-Z]{2}$')
);

comment on table public.countries is
  'ISO 3166-1 officially assigned alpha-2 codes plus XK; global, written only by migration; names come from Intl.DisplayNames at render (DZ-77). retention: {"rules":[{"keep":"global","action":"delete"}],"export":false}';
comment on column public.countries.code is
  'the country codes Sumdoor accepts';

alter table public.countries enable row level security;
alter table public.countries force row level security;

create policy countries_select_authenticated on public.countries
  for select to authenticated using (true);

revoke all on table public.countries from public, anon;
grant select on table public.countries to authenticated, sumdoor_service, sumdoor_jobs;
