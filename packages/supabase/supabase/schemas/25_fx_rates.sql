-- Context: Ledger · Block: B04/S3 · Band: 25–29
-- Global daily FX reference rates published by the ECB (ADR 0003 D3, ADR 0005 D3, ADR 0012 D4).

create table public.fx_rates (
  date date not null,
  base char(3) not null references public.currencies(code),
  quote char(3) not null references public.currencies(code),
  rate numeric(20, 10) not null,
  provider text not null,
  constraint fx_rates_pkey primary key (date, base, quote),
  constraint fx_rates_rate_positive check (rate > 0),
  constraint fx_rates_distinct_currencies check (quote <> base),
  constraint fx_rates_provider_check check (provider in ('ecb', 'ecb-carry'))
);

comment on table public.fx_rates is
  'Dated ECB reference exchange rates in ten-decimal EUR-based form; global, written by system jobs and readable by authenticated Users (ADR 0003 D3, ADR 0012 D4). retention: {"rules":[{"keep":"global","action":"delete"}],"export":false}';
comment on column public.fx_rates.date is
  'Calendar date the ECB published the rate, or the carried date on a weekend or holiday';
comment on column public.fx_rates.base is
  'Base currency code in public.currencies; EUR for ECB reference rates';
comment on column public.fx_rates.quote is
  'Quote currency code in public.currencies; distinct from base';
comment on column public.fx_rates.rate is
  'Mid-market units of quote bought by one unit of base on date at ten-decimal precision';
comment on column public.fx_rates.provider is
  'Rate source provenance: ecb for a published ECB reference rate or ecb-carry for a carried day';

alter table public.fx_rates enable row level security;
alter table public.fx_rates force row level security;

create policy fx_rates_select_authenticated on public.fx_rates
  for select to authenticated using (true);

revoke all on table public.fx_rates from public, anon;
grant select on table public.fx_rates to authenticated;
grant select, insert, update on table public.fx_rates to sumdoor_jobs, sumdoor_service;
