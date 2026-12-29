do $transfer_review$
declare
  owner_space uuid;
  base_code text;
  start_on date := date '2025-11-01';
  pair_id uuid := '00000000-0000-4000-8150-000000000001';
  tx_prefix text := '00000000-0000-4000-8149-';
begin
  select id, base_currency into strict owner_space, base_code from public.spaces where owner_id = 'OWNER_ID';

  insert into public.accounts (id, space_id, name, kind, classification, currency, current_minor, manual, history_complete_from)
  select ('00000000-0000-4000-8148-' || lpad(n::text, 12, '0'))::uuid,
         owner_space, name, 'checking', 'asset', currency, balance, true, start_on
  from (values (1, 'Daily spending', base_code, 47508), (2, 'Euro reserve', 'EUR', 10000),
               (3, 'Rainy day', base_code, 37000)) a(n, name, currency, balance)
  on conflict do nothing;

  insert into public.transactions (id, space_id, account_id, booked_date, amount_minor, currency, status,
    raw_description, manual, method, provider_txn_id, flow_type, kind, transfer_id,
    base_amount_minor, base_currency, fx_rate, fx_rate_date)
  select (tx_prefix || lpad(t.n::text, 12, '0'))::uuid, owner_space, a.id, start_on + t.day_no,
         t.amount, a.currency, 'posted', t.description, t.method <> 'fee', t.method,
         case when t.method = 'fee' then 'fixture-exchange-fee' end,
         case when t.n in (1,2) then 'transfer' when t.method = 'fee' then 'fees_interest'
              when t.method = 'card_atm' then 'discretionary_irregular' else 'uncategorised' end,
         case when t.n in (1,2) then 'transfer' else 'standard' end,
         case when t.n in (1,2) then pair_id end,
         case when t.n = 2 then 8816 else t.amount end, base_code,
         case when t.n = 2 then 0.8816000000 else 1 end, start_on + t.day_no
  from (values
    (1, 1, 1, -8854, 'Exchange into euros', 'transfer'),
    (2, 2, 1, 10000, 'Euro deposit received', 'transfer'),
    (3, 1, 1, -38, 'Currency exchange fee', 'fee'),
    (4, 1, 2, -25000, 'Reserve deposit', 'transfer'),
    (5, 3, 2, 25000, 'Reserve deposit received', 'transfer'),
    (6, 1, 3, -12000, 'Reserve top up', 'transfer'),
    (7, 3, 3, 12000, 'Reserve top up received', 'transfer'),
    (8, 1, 4, -4000, 'Station cash withdrawal', 'card_atm'),
    (9, 1, 5, -475, 'Orchard Bakery', 'card_purchase'),
    (10, 1, 6, -825, 'Orchard Bakery', 'card_purchase'),
    (11, 1, 7, -1300, 'Orchard Bakery', 'card_purchase')
  ) t(n, account_no, day_no, amount, description, method)
  join public.accounts a on a.id = ('00000000-0000-4000-8148-' || lpad(t.account_no::text, 12, '0'))::uuid
  on conflict do nothing;

  insert into public.transfers (id, space_id, outflow_txn_id, inflow_txn_id, kind, status, score,
    evidence, fee_txn_ids, fx_rate_date)
  values (pair_id, owner_space, (tx_prefix || '000000000001')::uuid, (tx_prefix || '000000000002')::uuid,
    'transfer', 'confirmed', 1, '{"cross_currency":true}', array[(tx_prefix || '000000000003')::uuid], start_on + 1)
  on conflict do nothing;

  insert into public.transfer_suggestions (id, space_id, a_id, b_id, kind, status, score, evidence)
  select ('00000000-0000-4000-8151-' || lpad(n::text,12,'0'))::uuid, owner_space,
    (tx_prefix || lpad(n::text,12,'0'))::uuid, (tx_prefix || lpad((n+1)::text,12,'0'))::uuid,
    'transfer', 'open', 0.8500, '{"exact_amount":true,"domestic":true}'::jsonb
  from (values (4),(6)) v(n)
  on conflict do nothing;

  insert into public.account_balances_daily (space_id, account_id, date, balance_minor, currency, source)
  select owner_space, a.id, d.day::date, a.current_minor - coalesce((
    select sum(t.amount_minor) from public.transactions t
    where t.space_id = owner_space and t.account_id = a.id and t.effective_date > d.day
  ), 0), a.currency, 'reverse_derived'
  from public.accounts a
  cross join generate_series(start_on, date '2026-10-31', interval '1 day') d(day)
  where a.space_id = owner_space and a.id::text like '00000000-0000-4000-8148-%'
  on conflict do nothing;
end
$transfer_review$;
