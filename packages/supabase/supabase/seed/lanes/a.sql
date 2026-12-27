-- Context: Ledger · Block: B07/S8 · Band: 10–17 · step 8 (seed)
do $ledger$
declare
  owner_space uuid;
  other_space uuid;
begin
  select s.id into strict owner_space
  from public.spaces s
  where s.owner_id = '00000000-0000-4000-8000-000000000001';
  select s.id into strict other_space
  from public.spaces s
  where s.owner_id = '00000000-0000-4000-8000-000000000002';

  insert into public.wallets (id, space_id, name)
  values ('00000000-0000-4000-8001-000000000001', owner_space, 'Travel Wallet')
  on conflict do nothing;

  insert into public.accounts (
    id, space_id, wallet_id, name, kind, classification, currency, current_minor, manual, history_complete_from
  )
  select
    ('00000000-0000-4000-8002-' || lpad(a.account_no::text, 12, '0'))::uuid, a.space_id, a.wallet_id::uuid,
    a.name, a.kind, a.classification, a.currency, a.current_minor, true, date '2025-11-01'
  from (
    values
      (1, owner_space, null, 'Everyday account', 'checking', 'asset', 'GBP', 2286260),
      (2, owner_space, null, 'Rewards card', 'credit_card', 'liability', 'GBP', 224308),
      (3, owner_space, '00000000-0000-4000-8001-000000000001', 'Travel Wallet GBP', 'ewallet', 'asset', 'GBP', 328800),
      (4, owner_space, '00000000-0000-4000-8001-000000000001', 'Travel Wallet EUR', 'ewallet', 'asset', 'EUR', 396180),
      (5, owner_space, '00000000-0000-4000-8001-000000000001', 'Travel Wallet USD', 'ewallet', 'asset', 'USD', 512612),
      (6, owner_space, null, 'Euro account', 'checking', 'asset', 'EUR', 583960),
      (7, owner_space, null, 'Dollar account', 'checking', 'asset', 'USD', 2874312),
      (101, other_space, null, 'Girokonto', 'checking', 'asset', 'EUR', 341250),
      (102, other_space, null, 'Tagesgeldkonto', 'savings', 'asset', 'EUR', 905400),
      (103, other_space, null, 'Kreditkarte', 'credit_card', 'liability', 'EUR', 12990)
  ) a (account_no, space_id, wallet_id, name, kind, classification, currency, current_minor)
  on conflict do nothing;

  with monthly (line_no, account_no, day_of_month, amount_minor, monthly_step_minor, raw_description) as (
    values
      (1, 1, 1, -125000, 0, 'RIVERSIDE LETTINGS RENT'),
      (2, 1, 3, -9850, -310, 'BRIGHTWATER ENERGY'),
      (3, 1, 6, -6420, -385, 'GREENFIELD GROCERS 0412'),
      (4, 1, 9, -3200, 0, 'SKYLARK BROADBAND'),
      (5, 1, 13, -5875, -240, 'GREENFIELD GROCERS 0412'),
      (6, 1, 17, -1840, -120, 'METROLINE TRAVEL'),
      (7, 1, 20, -7130, -415, 'GREENFIELD GROCERS 0977'),
      (8, 1, 28, 325000, 0, 'NORTHGATE STUDIO SALARY'),
      (9, 2, 4, -1250, -45, 'HARBOUR COFFEE ROOMS'),
      (10, 2, 11, -4675, -520, 'LANTERN KITCHEN'),
      (11, 2, 18, -1099, 0, 'NIMBUS FILMS'),
      (12, 2, 24, -8900, -730, 'PAPER AND PINE HOME'),
      (13, 3, 5, -2360, -175, 'CITYLOOP CABS'),
      (14, 3, 15, 27500, 0, 'SATURDAY CRAFT STALL'),
      (15, 4, 7, -3450, -260, 'BOULANGERIE DU PORT'),
      (16, 4, 16, 33000, 0, 'ATELIER LUMEN FACTURE'),
      (17, 5, 8, -2199, 0, 'CLOUDLET HOSTING'),
      (18, 5, 19, 41000, 0, 'PRAIRIE PRESS ROYALTIES'),
      (19, 6, 1, -64000, 0, 'CASA AZUL ALQUILER'),
      (20, 6, 10, -5520, -290, 'MERCADO DEL SOL'),
      (21, 6, 25, 98000, 0, 'INSTITUTO NOVA CLASES'),
      (22, 7, 2, -1599, 0, 'BLUEBIRD RADIO'),
      (23, 7, 12, -7425, -350, 'HARVEST LANE FOODS'),
      (24, 7, 27, 240000, 0, 'LAKESIDE MEDIA CONTRACT')
  ),
  lines (transaction_no, account_no, booked_date, amount_minor, raw_description) as (
    select
      m.line_no * 100 + n.month_no, m.account_no,
      make_date(2025, 11, m.day_of_month) + make_interval(months => n.month_no - 1),
      m.amount_minor + m.monthly_step_minor * (n.month_no * 3 % 5),
      m.raw_description
    from monthly m
    cross join generate_series(1, 12) n (month_no)
    union all
    values
      (9001, 1, timestamp '2026-03-21', -18450, 'GREENFIELD GROCERS 0412'),
      (9002, 4, timestamp '2026-07-22', -21800, 'HOTEL MIRADOR LISBOA'),
      (9003, 4, timestamp '2026-07-24', -4650, 'TASCA DA RIBEIRA'),
      (9101, 101, timestamp '2025-11-03', -89000, 'HAUSVERWALTUNG LINDENHOF MIETE'),
      (9102, 102, timestamp '2026-04-30', 1540, 'ZINSGUTSCHRIFT'),
      (9103, 103, timestamp '2026-10-14', -3990, 'BUCHHANDLUNG AM MARKT')
  )
  insert into public.transactions (
    id, space_id, account_id, booked_date, amount_minor, currency, status, flow_type, raw_description, manual
  )
  select
    ('00000000-0000-4000-8003-' || lpad(l.transaction_no::text, 12, '0'))::uuid, a.space_id, a.id,
    l.booked_date::date, l.amount_minor, a.currency, 'posted',
    case when l.amount_minor > 0 then 'income' else 'uncategorised' end, l.raw_description, true
  from lines l
  join public.accounts a on (a.id = ('00000000-0000-4000-8002-' || lpad(l.account_no::text, 12, '0'))::uuid)
  on conflict do nothing;

  insert into public.valuations (space_id, account_id, date, value_minor, currency, kind)
  values (owner_space, '00000000-0000-4000-8002-000000000006', date '2025-11-01', 185160, 'EUR', 'opening_anchor')
  on conflict do nothing;

  insert into public.transaction_splits (id, space_id, transaction_id, amount_minor, currency, note)
  values
    ('00000000-0000-4000-8004-000000000001', owner_space, '00000000-0000-4000-8003-000000009001', -11200, 'GBP', 'Food'),
    ('00000000-0000-4000-8004-000000000002', owner_space, '00000000-0000-4000-8003-000000009001', -7250, 'GBP', 'Garden tools')
  on conflict do nothing;

  insert into public.tags (id, space_id, name)
  values
    ('00000000-0000-4000-8005-000000000001', owner_space, 'Lisbon trip'),
    ('00000000-0000-4000-8005-000000000002', owner_space, 'Side project')
  on conflict do nothing;

  insert into public.transaction_tags (space_id, transaction_id, tag_id)
  values
    (owner_space, '00000000-0000-4000-8003-000000009002', '00000000-0000-4000-8005-000000000001'),
    (owner_space, '00000000-0000-4000-8003-000000009003', '00000000-0000-4000-8005-000000000001'),
    (owner_space, '00000000-0000-4000-8003-000000001701', '00000000-0000-4000-8005-000000000002'),
    (owner_space, '00000000-0000-4000-8003-000000001801', '00000000-0000-4000-8005-000000000002')
  on conflict do nothing;
end
$ledger$;
