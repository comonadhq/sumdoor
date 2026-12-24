-- stack lane: c
-- Context: Ledger · Block: B12/S1 · Band: 25–29 · Hand-written from schemas/26_fx_rates_history.sql

create function util.fx_rates_on(d date, base char(3), quote char(3))
returns table (rate_date date, base_rate numeric(20, 10), quote_rate numeric(20, 10))
language sql
stable
strict
security invoker
rows 1
set search_path = ''
as $$
  with pair as (
    select b.code as base_code, q.code as quote_code
    from public.currencies b
    cross join public.currencies q
    where b.code = fx_rates_on.base
      and q.code = fx_rates_on.quote
      and b.code <> 'XXX'
      and q.code <> 'XXX'
  ),
  latest as (
    select max(r.date) as day
    from public.fx_rates r
    where r.date <= fx_rates_on.d
  )
  select fx_rates_on.d, 1.0000000000::numeric(20, 10), 1.0000000000::numeric(20, 10)
  from pair p
  where p.base_code = p.quote_code
  union all
  select l.day, base_leg.rate, quote_leg.rate
  from pair p
  cross join latest l
  cross join lateral (
    select 1.0000000000::numeric(20, 10) as rate where p.base_code = 'EUR'
    union all
    select r.rate from public.fx_rates r
    where r.date = l.day and r.base = 'EUR' and r.quote = p.base_code
  ) base_leg
  cross join lateral (
    select 1.0000000000::numeric(20, 10) as rate where p.quote_code = 'EUR'
    union all
    select r.rate from public.fx_rates r
    where r.date = l.day and r.base = 'EUR' and r.quote = p.quote_code
  ) quote_leg
  where l.day is not null
    and p.base_code <> p.quote_code
$$;

comment on function util.fx_rates_on(date, char(3), char(3)) is
  'The EUR rates of two currencies on the latest date on or before d that holds any rate: at most one row, 1 for EUR, 1 and 1 under d for a currency into itself, and no row where a rate is missing (I10, ADR 0003 D3, ADR 0012 D4).';

grant execute on function util.fx_rates_on(date, char(3), char(3)) to authenticated, sumdoor_service, sumdoor_jobs;
