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

  with monthly (line_no, account_no, day_of_month, amount_minor, monthly_step_minor, raw_description, category_slug) as (
    values
      (1, 1, 1, -125000, 0, 'RIVERSIDE LETTINGS RENT', 'rent'),
      (2, 1, 3, -9850, -310, 'BRIGHTWATER ENERGY', 'electricity-gas'),
      (3, 1, 6, -6420, -385, 'GREENFIELD GROCERS 0412', 'groceries'),
      (4, 1, 9, -3200, 0, 'SKYLARK BROADBAND', 'internet'),
      (5, 1, 13, -5875, -240, 'GREENFIELD GROCERS 0412', 'groceries'),
      (6, 1, 17, -1840, -120, 'METROLINE TRAVEL', 'public-transport'),
      (7, 1, 20, -7130, -415, 'GREENFIELD GROCERS 0977', 'groceries'),
      (8, 1, 28, 325000, 0, 'NORTHGATE STUDIO SALARY', 'salary'),
      (9, 2, 4, -1250, -45, 'HARBOUR COFFEE ROOMS', 'eating-out'),
      (10, 2, 11, -4675, -520, 'LANTERN KITCHEN', 'eating-out'),
      (11, 2, 18, -1099, 0, 'NIMBUS FILMS', 'streaming-music-film'),
      (12, 2, 24, -8900, -730, 'PAPER AND PINE HOME', 'furniture'),
      (13, 3, 5, -2360, -175, 'CITYLOOP CABS', 'taxis'),
      (14, 3, 15, 27500, 0, 'SATURDAY CRAFT STALL', 'freelance-income'),
      (15, 4, 7, -3450, -260, 'BOULANGERIE DU PORT', 'groceries'),
      (16, 4, 16, 33000, 0, 'ATELIER LUMEN FACTURE', 'freelance-income'),
      (17, 5, 8, -2199, 0, 'CLOUDLET HOSTING', 'services'),
      (18, 5, 19, 41000, 0, 'PRAIRIE PRESS ROYALTIES', 'freelance-income'),
      (19, 6, 1, -64000, 0, 'CASA AZUL ALQUILER', 'rent'),
      (20, 6, 10, -5520, -290, 'MERCADO DEL SOL', 'groceries'),
      (21, 6, 25, 98000, 0, 'INSTITUTO NOVA CLASES', 'freelance-income'),
      (22, 7, 2, -1599, 0, 'BLUEBIRD RADIO', 'streaming-music-film'),
      (23, 7, 12, -7425, -350, 'HARVEST LANE FOODS', 'groceries'),
      (24, 7, 27, 240000, 0, 'LAKESIDE MEDIA CONTRACT', 'freelance-income')
  ),
  lines (transaction_no, account_no, booked_date, amount_minor, raw_description, category_slug) as (
    select
      m.line_no * 100 + n.month_no, m.account_no,
      make_date(2025, 11, m.day_of_month) + make_interval(months => n.month_no - 1),
      m.amount_minor + m.monthly_step_minor * (n.month_no * 3 % 5),
      m.raw_description, m.category_slug
    from monthly m
    cross join generate_series(1, 12) n (month_no)
    union all
    values
      (9001, 1, timestamp '2026-03-21', -18450, 'GREENFIELD GROCERS 0412', 'groceries'),
      (9002, 4, timestamp '2026-07-22', -21800, 'HOTEL MIRADOR LISBOA', 'accommodation'),
      (9003, 4, timestamp '2026-07-24', -4650, 'TASCA DA RIBEIRA', 'eating-out'),
      (9101, 101, timestamp '2025-11-03', -89000, 'HAUSVERWALTUNG LINDENHOF MIETE', 'rent'),
      (9102, 102, timestamp '2026-04-30', 1540, 'ZINSGUTSCHRIFT', 'interest-earned'),
      (9103, 103, timestamp '2026-10-14', -3990, 'BUCHHANDLUNG AM MARKT', 'books-news')
  )
  insert into public.transactions (
    id, space_id, account_id, booked_date, amount_minor, currency, status, category_id, flow_type,
    raw_description, manual, base_amount_minor, base_currency, fx_rate, fx_rate_date
  )
  select
    ('00000000-0000-4000-8003-' || lpad(l.transaction_no::text, 12, '0'))::uuid, a.space_id, a.id,
    l.booked_date::date, l.amount_minor, a.currency, 'posted', c.id,
    case when l.amount_minor > 0 then 'income' else coalesce(c.flow_type_default, 'uncategorised') end,
    l.raw_description, true,
    case when a.currency = s.base_currency then l.amount_minor end,
    case when a.currency = s.base_currency then s.base_currency end,
    case when a.currency = s.base_currency then 1 end,
    case when a.currency = s.base_currency then l.booked_date::date end
  from lines l
  join public.accounts a on (a.id = ('00000000-0000-4000-8002-' || lpad(l.account_no::text, 12, '0'))::uuid)
  join public.spaces s on (s.id = a.space_id)
  left join public.categories c on (c.space_id is null and c.slug = l.category_slug)
  on conflict do nothing;

  update public.transactions t
  set
    base_amount_minor = t.amount_minor,
    base_currency = s.base_currency,
    fx_rate = 1,
    fx_rate_date = coalesce(t.authorized_date, t.booked_date)
  from public.spaces s
  where s.id = t.space_id
    and t.space_id in (owner_space, other_space)
    and t.id::text like '00000000-0000-4000-8003-%'
    and t.currency = s.base_currency
    and t.amount_minor is not null
    and t.base_amount_minor is null;

  insert into public.valuations (space_id, account_id, date, value_minor, currency, kind)
  values (owner_space, '00000000-0000-4000-8002-000000000006', date '2025-11-01', 185160, 'EUR', 'opening_anchor')
  on conflict do nothing;

  insert into public.account_balances_daily (space_id, account_id, date, balance_minor, currency, source)
  select a.space_id, a.id, d.day::date, r.balance_minor, a.currency, r.source
  from (
    values
      (1, date '2025-11-01', date '2025-11-02', 226770, 'reverse_derived'),
      (1, date '2025-11-03', date '2025-11-05', 215990, 'reverse_derived'),
      (1, date '2025-11-06', date '2025-11-08', 208415, 'reverse_derived'),
      (1, date '2025-11-09', date '2025-11-12', 205215, 'reverse_derived'),
      (1, date '2025-11-13', date '2025-11-16', 198620, 'reverse_derived'),
      (1, date '2025-11-17', date '2025-11-19', 196420, 'reverse_derived'),
      (1, date '2025-11-20', date '2025-11-27', 188045, 'reverse_derived'),
      (1, date '2025-11-28', date '2025-11-30', 513045, 'reverse_derived'),
      (1, date '2025-12-01', date '2025-12-02', 388045, 'reverse_derived'),
      (1, date '2025-12-03', date '2025-12-05', 377885, 'reverse_derived'),
      (1, date '2025-12-06', date '2025-12-08', 371080, 'reverse_derived'),
      (1, date '2025-12-09', date '2025-12-12', 367880, 'reverse_derived'),
      (1, date '2025-12-13', date '2025-12-16', 361765, 'reverse_derived'),
      (1, date '2025-12-17', date '2025-12-19', 359805, 'reverse_derived'),
      (1, date '2025-12-20', date '2025-12-27', 352260, 'reverse_derived'),
      (1, date '2025-12-28', date '2025-12-31', 677260, 'reverse_derived'),
      (1, date '2026-01-01', date '2026-01-02', 552260, 'reverse_derived'),
      (1, date '2026-01-03', date '2026-01-05', 541170, 'reverse_derived'),
      (1, date '2026-01-06', date '2026-01-08', 533210, 'reverse_derived'),
      (1, date '2026-01-09', date '2026-01-12', 530010, 'reverse_derived'),
      (1, date '2026-01-13', date '2026-01-16', 523175, 'reverse_derived'),
      (1, date '2026-01-17', date '2026-01-19', 520855, 'reverse_derived'),
      (1, date '2026-01-20', date '2026-01-27', 512065, 'reverse_derived'),
      (1, date '2026-01-28', date '2026-01-31', 837065, 'reverse_derived'),
      (1, date '2026-02-01', date '2026-02-02', 712065, 'reverse_derived'),
      (1, date '2026-02-03', date '2026-02-05', 701595, 'reverse_derived'),
      (1, date '2026-02-06', date '2026-02-08', 694405, 'reverse_derived'),
      (1, date '2026-02-09', date '2026-02-12', 691205, 'reverse_derived'),
      (1, date '2026-02-13', date '2026-02-16', 684850, 'reverse_derived'),
      (1, date '2026-02-17', date '2026-02-19', 682770, 'reverse_derived'),
      (1, date '2026-02-20', date '2026-02-27', 674810, 'reverse_derived'),
      (1, date '2026-02-28', date '2026-02-28', 999810, 'reverse_derived'),
      (1, date '2026-03-01', date '2026-03-02', 874810, 'reverse_derived'),
      (1, date '2026-03-03', date '2026-03-05', 864960, 'reverse_derived'),
      (1, date '2026-03-06', date '2026-03-08', 858540, 'reverse_derived'),
      (1, date '2026-03-09', date '2026-03-12', 855340, 'reverse_derived'),
      (1, date '2026-03-13', date '2026-03-16', 849465, 'reverse_derived'),
      (1, date '2026-03-17', date '2026-03-19', 847625, 'reverse_derived'),
      (1, date '2026-03-20', date '2026-03-20', 840495, 'reverse_derived'),
      (1, date '2026-03-21', date '2026-03-27', 822045, 'reverse_derived'),
      (1, date '2026-03-28', date '2026-03-31', 1147045, 'reverse_derived'),
      (1, date '2026-04-01', date '2026-04-02', 1022045, 'reverse_derived'),
      (1, date '2026-04-03', date '2026-04-05', 1011265, 'reverse_derived'),
      (1, date '2026-04-06', date '2026-04-08', 1003690, 'reverse_derived'),
      (1, date '2026-04-09', date '2026-04-12', 1000490, 'reverse_derived'),
      (1, date '2026-04-13', date '2026-04-16', 993895, 'reverse_derived'),
      (1, date '2026-04-17', date '2026-04-19', 991695, 'reverse_derived'),
      (1, date '2026-04-20', date '2026-04-27', 983320, 'reverse_derived'),
      (1, date '2026-04-28', date '2026-04-30', 1308320, 'reverse_derived'),
      (1, date '2026-05-01', date '2026-05-02', 1183320, 'reverse_derived'),
      (1, date '2026-05-03', date '2026-05-05', 1173160, 'reverse_derived'),
      (1, date '2026-05-06', date '2026-05-08', 1166355, 'reverse_derived'),
      (1, date '2026-05-09', date '2026-05-12', 1163155, 'reverse_derived'),
      (1, date '2026-05-13', date '2026-05-16', 1157040, 'reverse_derived'),
      (1, date '2026-05-17', date '2026-05-19', 1155080, 'reverse_derived'),
      (1, date '2026-05-20', date '2026-05-27', 1147535, 'reverse_derived'),
      (1, date '2026-05-28', date '2026-05-31', 1472535, 'reverse_derived'),
      (1, date '2026-06-01', date '2026-06-02', 1347535, 'reverse_derived'),
      (1, date '2026-06-03', date '2026-06-05', 1336445, 'reverse_derived'),
      (1, date '2026-06-06', date '2026-06-08', 1328485, 'reverse_derived'),
      (1, date '2026-06-09', date '2026-06-12', 1325285, 'reverse_derived'),
      (1, date '2026-06-13', date '2026-06-16', 1318450, 'reverse_derived'),
      (1, date '2026-06-17', date '2026-06-19', 1316130, 'reverse_derived'),
      (1, date '2026-06-20', date '2026-06-27', 1307340, 'reverse_derived'),
      (1, date '2026-06-28', date '2026-06-30', 1632340, 'reverse_derived'),
      (1, date '2026-07-01', date '2026-07-02', 1507340, 'reverse_derived'),
      (1, date '2026-07-03', date '2026-07-05', 1496870, 'reverse_derived'),
      (1, date '2026-07-06', date '2026-07-08', 1489680, 'reverse_derived'),
      (1, date '2026-07-09', date '2026-07-12', 1486480, 'reverse_derived'),
      (1, date '2026-07-13', date '2026-07-16', 1480125, 'reverse_derived'),
      (1, date '2026-07-17', date '2026-07-19', 1478045, 'reverse_derived'),
      (1, date '2026-07-20', date '2026-07-27', 1470085, 'reverse_derived'),
      (1, date '2026-07-28', date '2026-07-31', 1795085, 'reverse_derived'),
      (1, date '2026-08-01', date '2026-08-02', 1670085, 'reverse_derived'),
      (1, date '2026-08-03', date '2026-08-05', 1660235, 'reverse_derived'),
      (1, date '2026-08-06', date '2026-08-08', 1653815, 'reverse_derived'),
      (1, date '2026-08-09', date '2026-08-12', 1650615, 'reverse_derived'),
      (1, date '2026-08-13', date '2026-08-16', 1644740, 'reverse_derived'),
      (1, date '2026-08-17', date '2026-08-19', 1642900, 'reverse_derived'),
      (1, date '2026-08-20', date '2026-08-27', 1635770, 'reverse_derived'),
      (1, date '2026-08-28', date '2026-08-31', 1960770, 'reverse_derived'),
      (1, date '2026-09-01', date '2026-09-02', 1835770, 'reverse_derived'),
      (1, date '2026-09-03', date '2026-09-05', 1824990, 'reverse_derived'),
      (1, date '2026-09-06', date '2026-09-08', 1817415, 'reverse_derived'),
      (1, date '2026-09-09', date '2026-09-12', 1814215, 'reverse_derived'),
      (1, date '2026-09-13', date '2026-09-16', 1807620, 'reverse_derived'),
      (1, date '2026-09-17', date '2026-09-19', 1805420, 'reverse_derived'),
      (1, date '2026-09-20', date '2026-09-27', 1797045, 'reverse_derived'),
      (1, date '2026-09-28', date '2026-09-30', 2122045, 'reverse_derived'),
      (1, date '2026-10-01', date '2026-10-02', 1997045, 'reverse_derived'),
      (1, date '2026-10-03', date '2026-10-05', 1986885, 'reverse_derived'),
      (1, date '2026-10-06', date '2026-10-08', 1980080, 'reverse_derived'),
      (1, date '2026-10-09', date '2026-10-12', 1976880, 'reverse_derived'),
      (1, date '2026-10-13', date '2026-10-16', 1970765, 'reverse_derived'),
      (1, date '2026-10-17', date '2026-10-19', 1968805, 'reverse_derived'),
      (1, date '2026-10-20', date '2026-10-27', 1961260, 'reverse_derived'),
      (1, date '2026-10-28', date '2026-10-31', 2286260, 'reverse_derived'),
      (2, date '2025-11-01', date '2025-11-03', 2140, 'reverse_derived'),
      (2, date '2025-11-04', date '2025-11-10', 3525, 'reverse_derived'),
      (2, date '2025-11-11', date '2025-11-17', 9760, 'reverse_derived'),
      (2, date '2025-11-18', date '2025-11-23', 10859, 'reverse_derived'),
      (2, date '2025-11-24', date '2025-12-03', 21949, 'reverse_derived'),
      (2, date '2025-12-04', date '2025-12-10', 23244, 'reverse_derived'),
      (2, date '2025-12-11', date '2025-12-17', 28439, 'reverse_derived'),
      (2, date '2025-12-18', date '2025-12-23', 29538, 'reverse_derived'),
      (2, date '2025-12-24', date '2026-01-03', 39168, 'reverse_derived'),
      (2, date '2026-01-04', date '2026-01-10', 40598, 'reverse_derived'),
      (2, date '2026-01-11', date '2026-01-17', 47353, 'reverse_derived'),
      (2, date '2026-01-18', date '2026-01-23', 48452, 'reverse_derived'),
      (2, date '2026-01-24', date '2026-02-03', 60272, 'reverse_derived'),
      (2, date '2026-02-04', date '2026-02-10', 61612, 'reverse_derived'),
      (2, date '2026-02-11', date '2026-02-17', 67327, 'reverse_derived'),
      (2, date '2026-02-18', date '2026-02-23', 68426, 'reverse_derived'),
      (2, date '2026-02-24', date '2026-03-03', 78786, 'reverse_derived'),
      (2, date '2026-03-04', date '2026-03-10', 80036, 'reverse_derived'),
      (2, date '2026-03-11', date '2026-03-17', 84711, 'reverse_derived'),
      (2, date '2026-03-18', date '2026-03-23', 85810, 'reverse_derived'),
      (2, date '2026-03-24', date '2026-04-03', 94710, 'reverse_derived'),
      (2, date '2026-04-04', date '2026-04-10', 96095, 'reverse_derived'),
      (2, date '2026-04-11', date '2026-04-17', 102330, 'reverse_derived'),
      (2, date '2026-04-18', date '2026-04-23', 103429, 'reverse_derived'),
      (2, date '2026-04-24', date '2026-05-03', 114519, 'reverse_derived'),
      (2, date '2026-05-04', date '2026-05-10', 115814, 'reverse_derived'),
      (2, date '2026-05-11', date '2026-05-17', 121009, 'reverse_derived'),
      (2, date '2026-05-18', date '2026-05-23', 122108, 'reverse_derived'),
      (2, date '2026-05-24', date '2026-06-03', 131738, 'reverse_derived'),
      (2, date '2026-06-04', date '2026-06-10', 133168, 'reverse_derived'),
      (2, date '2026-06-11', date '2026-06-17', 139923, 'reverse_derived'),
      (2, date '2026-06-18', date '2026-06-23', 141022, 'reverse_derived'),
      (2, date '2026-06-24', date '2026-07-03', 152842, 'reverse_derived'),
      (2, date '2026-07-04', date '2026-07-10', 154182, 'reverse_derived'),
      (2, date '2026-07-11', date '2026-07-17', 159897, 'reverse_derived'),
      (2, date '2026-07-18', date '2026-07-23', 160996, 'reverse_derived'),
      (2, date '2026-07-24', date '2026-08-03', 171356, 'reverse_derived'),
      (2, date '2026-08-04', date '2026-08-10', 172606, 'reverse_derived'),
      (2, date '2026-08-11', date '2026-08-17', 177281, 'reverse_derived'),
      (2, date '2026-08-18', date '2026-08-23', 178380, 'reverse_derived'),
      (2, date '2026-08-24', date '2026-09-03', 187280, 'reverse_derived'),
      (2, date '2026-09-04', date '2026-09-10', 188665, 'reverse_derived'),
      (2, date '2026-09-11', date '2026-09-17', 194900, 'reverse_derived'),
      (2, date '2026-09-18', date '2026-09-23', 195999, 'reverse_derived'),
      (2, date '2026-09-24', date '2026-10-03', 207089, 'reverse_derived'),
      (2, date '2026-10-04', date '2026-10-10', 208384, 'reverse_derived'),
      (2, date '2026-10-11', date '2026-10-17', 213579, 'reverse_derived'),
      (2, date '2026-10-18', date '2026-10-23', 214678, 'reverse_derived'),
      (2, date '2026-10-24', date '2026-10-31', 224308, 'reverse_derived'),
      (3, date '2025-11-01', date '2025-11-04', 31320, 'reverse_derived'),
      (3, date '2025-11-05', date '2025-11-14', 28435, 'reverse_derived'),
      (3, date '2025-11-15', date '2025-12-04', 55935, 'reverse_derived'),
      (3, date '2025-12-05', date '2025-12-14', 53400, 'reverse_derived'),
      (3, date '2025-12-15', date '2026-01-04', 80900, 'reverse_derived'),
      (3, date '2026-01-05', date '2026-01-14', 77840, 'reverse_derived'),
      (3, date '2026-01-15', date '2026-02-04', 105340, 'reverse_derived'),
      (3, date '2026-02-05', date '2026-02-14', 102630, 'reverse_derived'),
      (3, date '2026-02-15', date '2026-03-04', 130130, 'reverse_derived'),
      (3, date '2026-03-05', date '2026-03-14', 127770, 'reverse_derived'),
      (3, date '2026-03-15', date '2026-04-04', 155270, 'reverse_derived'),
      (3, date '2026-04-05', date '2026-04-14', 152385, 'reverse_derived'),
      (3, date '2026-04-15', date '2026-05-04', 179885, 'reverse_derived'),
      (3, date '2026-05-05', date '2026-05-14', 177350, 'reverse_derived'),
      (3, date '2026-05-15', date '2026-06-04', 204850, 'reverse_derived'),
      (3, date '2026-06-05', date '2026-06-14', 201790, 'reverse_derived'),
      (3, date '2026-06-15', date '2026-07-04', 229290, 'reverse_derived'),
      (3, date '2026-07-05', date '2026-07-14', 226580, 'reverse_derived'),
      (3, date '2026-07-15', date '2026-08-04', 254080, 'reverse_derived'),
      (3, date '2026-08-05', date '2026-08-14', 251720, 'reverse_derived'),
      (3, date '2026-08-15', date '2026-09-04', 279220, 'reverse_derived'),
      (3, date '2026-09-05', date '2026-09-14', 276335, 'reverse_derived'),
      (3, date '2026-09-15', date '2026-10-04', 303835, 'reverse_derived'),
      (3, date '2026-10-05', date '2026-10-14', 301300, 'reverse_derived'),
      (3, date '2026-10-15', date '2026-10-31', 328800, 'reverse_derived'),
      (4, date '2025-11-01', date '2025-11-06', 74270, 'reverse_derived'),
      (4, date '2025-11-07', date '2025-11-15', 70040, 'reverse_derived'),
      (4, date '2025-11-16', date '2025-12-06', 103040, 'reverse_derived'),
      (4, date '2025-12-07', date '2025-12-15', 99330, 'reverse_derived'),
      (4, date '2025-12-16', date '2026-01-06', 132330, 'reverse_derived'),
      (4, date '2026-01-07', date '2026-01-15', 127840, 'reverse_derived'),
      (4, date '2026-01-16', date '2026-02-06', 160840, 'reverse_derived'),
      (4, date '2026-02-07', date '2026-02-15', 156870, 'reverse_derived'),
      (4, date '2026-02-16', date '2026-03-06', 189870, 'reverse_derived'),
      (4, date '2026-03-07', date '2026-03-15', 186420, 'reverse_derived'),
      (4, date '2026-03-16', date '2026-04-06', 219420, 'reverse_derived'),
      (4, date '2026-04-07', date '2026-04-15', 215190, 'reverse_derived'),
      (4, date '2026-04-16', date '2026-05-06', 248190, 'reverse_derived'),
      (4, date '2026-05-07', date '2026-05-15', 244480, 'reverse_derived'),
      (4, date '2026-05-16', date '2026-06-06', 277480, 'reverse_derived'),
      (4, date '2026-06-07', date '2026-06-15', 272990, 'reverse_derived'),
      (4, date '2026-06-16', date '2026-07-06', 305990, 'reverse_derived'),
      (4, date '2026-07-07', date '2026-07-15', 302020, 'reverse_derived'),
      (4, date '2026-07-16', date '2026-07-21', 335020, 'reverse_derived'),
      (4, date '2026-07-22', date '2026-07-23', 313220, 'reverse_derived'),
      (4, date '2026-07-24', date '2026-08-06', 308570, 'reverse_derived'),
      (4, date '2026-08-07', date '2026-08-15', 305120, 'reverse_derived'),
      (4, date '2026-08-16', date '2026-09-06', 338120, 'reverse_derived'),
      (4, date '2026-09-07', date '2026-09-15', 333890, 'reverse_derived'),
      (4, date '2026-09-16', date '2026-10-06', 366890, 'reverse_derived'),
      (4, date '2026-10-07', date '2026-10-15', 363180, 'reverse_derived'),
      (4, date '2026-10-16', date '2026-10-31', 396180, 'reverse_derived'),
      (5, date '2025-11-01', date '2025-11-07', 47000, 'reverse_derived'),
      (5, date '2025-11-08', date '2025-11-18', 44801, 'reverse_derived'),
      (5, date '2025-11-19', date '2025-12-07', 85801, 'reverse_derived'),
      (5, date '2025-12-08', date '2025-12-18', 83602, 'reverse_derived'),
      (5, date '2025-12-19', date '2026-01-07', 124602, 'reverse_derived'),
      (5, date '2026-01-08', date '2026-01-18', 122403, 'reverse_derived'),
      (5, date '2026-01-19', date '2026-02-07', 163403, 'reverse_derived'),
      (5, date '2026-02-08', date '2026-02-18', 161204, 'reverse_derived'),
      (5, date '2026-02-19', date '2026-03-07', 202204, 'reverse_derived'),
      (5, date '2026-03-08', date '2026-03-18', 200005, 'reverse_derived'),
      (5, date '2026-03-19', date '2026-04-07', 241005, 'reverse_derived'),
      (5, date '2026-04-08', date '2026-04-18', 238806, 'reverse_derived'),
      (5, date '2026-04-19', date '2026-05-07', 279806, 'reverse_derived'),
      (5, date '2026-05-08', date '2026-05-18', 277607, 'reverse_derived'),
      (5, date '2026-05-19', date '2026-06-07', 318607, 'reverse_derived'),
      (5, date '2026-06-08', date '2026-06-18', 316408, 'reverse_derived'),
      (5, date '2026-06-19', date '2026-07-07', 357408, 'reverse_derived'),
      (5, date '2026-07-08', date '2026-07-18', 355209, 'reverse_derived'),
      (5, date '2026-07-19', date '2026-08-07', 396209, 'reverse_derived'),
      (5, date '2026-08-08', date '2026-08-18', 394010, 'reverse_derived'),
      (5, date '2026-08-19', date '2026-09-07', 435010, 'reverse_derived'),
      (5, date '2026-09-08', date '2026-09-18', 432811, 'reverse_derived'),
      (5, date '2026-09-19', date '2026-10-07', 473811, 'reverse_derived'),
      (5, date '2026-10-08', date '2026-10-18', 471612, 'reverse_derived'),
      (5, date '2026-10-19', date '2026-10-31', 512612, 'reverse_derived'),
      (6, date '2025-11-01', date '2025-11-01', 185160, 'valuation'),
      (6, date '2025-11-02', date '2025-11-09', 185160, 'derived'),
      (6, date '2025-11-10', date '2025-11-24', 178770, 'derived'),
      (6, date '2025-11-25', date '2025-11-30', 276770, 'derived'),
      (6, date '2025-12-01', date '2025-12-09', 212770, 'derived'),
      (6, date '2025-12-10', date '2025-12-24', 206960, 'derived'),
      (6, date '2025-12-25', date '2025-12-31', 304960, 'derived'),
      (6, date '2026-01-01', date '2026-01-09', 240960, 'derived'),
      (6, date '2026-01-10', date '2026-01-24', 234280, 'derived'),
      (6, date '2026-01-25', date '2026-01-31', 332280, 'derived'),
      (6, date '2026-02-01', date '2026-02-09', 268280, 'derived'),
      (6, date '2026-02-10', date '2026-02-24', 262180, 'derived'),
      (6, date '2026-02-25', date '2026-02-28', 360180, 'derived'),
      (6, date '2026-03-01', date '2026-03-09', 296180, 'derived'),
      (6, date '2026-03-10', date '2026-03-24', 290660, 'derived'),
      (6, date '2026-03-25', date '2026-03-31', 388660, 'derived'),
      (6, date '2026-04-01', date '2026-04-09', 324660, 'derived'),
      (6, date '2026-04-10', date '2026-04-24', 318270, 'derived'),
      (6, date '2026-04-25', date '2026-04-30', 416270, 'derived'),
      (6, date '2026-05-01', date '2026-05-09', 352270, 'derived'),
      (6, date '2026-05-10', date '2026-05-24', 346460, 'derived'),
      (6, date '2026-05-25', date '2026-05-31', 444460, 'derived'),
      (6, date '2026-06-01', date '2026-06-09', 380460, 'derived'),
      (6, date '2026-06-10', date '2026-06-24', 373780, 'derived'),
      (6, date '2026-06-25', date '2026-06-30', 471780, 'derived'),
      (6, date '2026-07-01', date '2026-07-09', 407780, 'derived'),
      (6, date '2026-07-10', date '2026-07-24', 401680, 'derived'),
      (6, date '2026-07-25', date '2026-07-31', 499680, 'derived'),
      (6, date '2026-08-01', date '2026-08-09', 435680, 'derived'),
      (6, date '2026-08-10', date '2026-08-24', 430160, 'derived'),
      (6, date '2026-08-25', date '2026-08-31', 528160, 'derived'),
      (6, date '2026-09-01', date '2026-09-09', 464160, 'derived'),
      (6, date '2026-09-10', date '2026-09-24', 457770, 'derived'),
      (6, date '2026-09-25', date '2026-09-30', 555770, 'derived'),
      (6, date '2026-10-01', date '2026-10-09', 491770, 'derived'),
      (6, date '2026-10-10', date '2026-10-24', 485960, 'derived'),
      (6, date '2026-10-25', date '2026-10-31', 583960, 'derived'),
      (7, date '2025-11-01', date '2025-11-01', 111000, 'reverse_derived'),
      (7, date '2025-11-02', date '2025-11-11', 109401, 'reverse_derived'),
      (7, date '2025-11-12', date '2025-11-26', 100926, 'reverse_derived'),
      (7, date '2025-11-27', date '2025-12-01', 340926, 'reverse_derived'),
      (7, date '2025-12-02', date '2025-12-11', 339327, 'reverse_derived'),
      (7, date '2025-12-12', date '2025-12-26', 331552, 'reverse_derived'),
      (7, date '2025-12-27', date '2026-01-01', 571552, 'reverse_derived'),
      (7, date '2026-01-02', date '2026-01-11', 569953, 'reverse_derived'),
      (7, date '2026-01-12', date '2026-01-26', 561128, 'reverse_derived'),
      (7, date '2026-01-27', date '2026-02-01', 801128, 'reverse_derived'),
      (7, date '2026-02-02', date '2026-02-11', 799529, 'reverse_derived'),
      (7, date '2026-02-12', date '2026-02-26', 791404, 'reverse_derived'),
      (7, date '2026-02-27', date '2026-03-01', 1031404, 'reverse_derived'),
      (7, date '2026-03-02', date '2026-03-11', 1029805, 'reverse_derived'),
      (7, date '2026-03-12', date '2026-03-26', 1022380, 'reverse_derived'),
      (7, date '2026-03-27', date '2026-04-01', 1262380, 'reverse_derived'),
      (7, date '2026-04-02', date '2026-04-11', 1260781, 'reverse_derived'),
      (7, date '2026-04-12', date '2026-04-26', 1252306, 'reverse_derived'),
      (7, date '2026-04-27', date '2026-05-01', 1492306, 'reverse_derived'),
      (7, date '2026-05-02', date '2026-05-11', 1490707, 'reverse_derived'),
      (7, date '2026-05-12', date '2026-05-26', 1482932, 'reverse_derived'),
      (7, date '2026-05-27', date '2026-06-01', 1722932, 'reverse_derived'),
      (7, date '2026-06-02', date '2026-06-11', 1721333, 'reverse_derived'),
      (7, date '2026-06-12', date '2026-06-26', 1712508, 'reverse_derived'),
      (7, date '2026-06-27', date '2026-07-01', 1952508, 'reverse_derived'),
      (7, date '2026-07-02', date '2026-07-11', 1950909, 'reverse_derived'),
      (7, date '2026-07-12', date '2026-07-26', 1942784, 'reverse_derived'),
      (7, date '2026-07-27', date '2026-08-01', 2182784, 'reverse_derived'),
      (7, date '2026-08-02', date '2026-08-11', 2181185, 'reverse_derived'),
      (7, date '2026-08-12', date '2026-08-26', 2173760, 'reverse_derived'),
      (7, date '2026-08-27', date '2026-09-01', 2413760, 'reverse_derived'),
      (7, date '2026-09-02', date '2026-09-11', 2412161, 'reverse_derived'),
      (7, date '2026-09-12', date '2026-09-26', 2403686, 'reverse_derived'),
      (7, date '2026-09-27', date '2026-10-01', 2643686, 'reverse_derived'),
      (7, date '2026-10-02', date '2026-10-11', 2642087, 'reverse_derived'),
      (7, date '2026-10-12', date '2026-10-26', 2634312, 'reverse_derived'),
      (7, date '2026-10-27', date '2026-10-31', 2874312, 'reverse_derived'),
      (101, date '2025-11-01', date '2025-11-02', 430250, 'reverse_derived'),
      (101, date '2025-11-03', date '2026-10-31', 341250, 'reverse_derived'),
      (102, date '2025-11-01', date '2026-04-29', 903860, 'reverse_derived'),
      (102, date '2026-04-30', date '2026-10-31', 905400, 'reverse_derived'),
      (103, date '2025-11-01', date '2026-10-13', 9000, 'reverse_derived'),
      (103, date '2026-10-14', date '2026-10-31', 12990, 'reverse_derived')
  ) r (account_no, first_day, last_day, balance_minor, source)
  join public.accounts a on (a.id = ('00000000-0000-4000-8002-' || lpad(r.account_no::text, 12, '0'))::uuid)
  cross join lateral generate_series(r.first_day, r.last_day, interval '1 day') d (day)
  on conflict do nothing;

  insert into public.transaction_splits (
    id, space_id, transaction_id, amount_minor, currency, category_id, flow_type, note
  )
  select
    p.id::uuid, owner_space, '00000000-0000-4000-8003-000000009001', p.amount_minor, 'GBP', c.id,
    case when p.amount_minor > 0 then 'income' else coalesce(c.flow_type_default, 'uncategorised') end, p.note
  from (
    values
      ('00000000-0000-4000-8004-000000000001', -11200, 'groceries', 'Food'),
      ('00000000-0000-4000-8004-000000000002', -7250, 'home-garden', 'Garden tools')
  ) p (id, amount_minor, category_slug, note)
  left join public.categories c on (c.space_id is null and c.slug = p.category_slug)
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

-- Context: Ledger · Block: B14/S1 · Band: 10–17
do $transfer_candidates$
declare
  owner_space uuid;
  other_space uuid;
  fixture_date date := date '2025-11-02';
begin
  select id into strict owner_space from public.spaces where owner_id = '00000000-0000-4000-8000-000000000001';
  select id into strict other_space from public.spaces where owner_id = '00000000-0000-4000-8000-000000000002';

  insert into public.accounts (id, space_id, name, kind, classification, currency, current_minor, manual, history_complete_from)
  select ('00000000-0000-4000-8140-' || lpad(a.n::text, 12, '0'))::uuid,
         a.space_id, a.name, 'checking', 'asset', a.currency, a.balance, true, date '2025-11-01'
  from (values
    (1, owner_space, 'Transfer source', 'GBP', 6108),
    (2, owner_space, 'Transfer destination', 'GBP', 5000),
    (3, owner_space, 'Transfer EUR', 'EUR', 10000),
    (4, owner_space, 'Transfer USD', 'USD', 11554),
    (101, other_space, 'Transfer source', 'EUR', 4900),
    (102, other_space, 'Transfer destination', 'EUR', 5000)
  ) a(n, space_id, name, currency, balance)
  on conflict do nothing;

  insert into public.transactions (
    id, space_id, account_id, booked_date, amount_minor, currency, status, manual,
    provider_txn_id, provider_mode, method, flow_type, base_amount_minor, base_currency, fx_rate, fx_rate_date
  )
  select ('00000000-0000-4000-8141-' || lpad(t.n::text, 12, '0'))::uuid,
         a.space_id, a.id, fixture_date, t.amount, a.currency, t.status, t.fee_id is null,
         t.fee_id, case when t.fee_id is not null then 'fee' end,
         case when t.fee_id is not null then 'fee' else 'transfer' end,
         case when t.fee_id is not null then 'fees_interest' else 'uncategorised' end,
         t.base_amount, t.base_currency, t.rate, fixture_date
  from (values
    (1, 1, -5000, 'posted', null, -5000, 'GBP', 1),
    (2, 2, 5000, 'posted', null, 5000, 'GBP', 1),
    (3, 1, -38, 'posted', 'fixture-fee-3', -38, 'GBP', 1),
    (4, 1, -8854, 'posted', null, -8854, 'GBP', 1),
    (5, 3, 10000, 'posted', null, 8816, 'GBP', 0.8816000000),
    (6, 4, 11554, 'needs_review', null, 8816, 'GBP', 0.7630257919),
    (101, 101, -5000, 'posted', null, -5000, 'EUR', 1),
    (102, 102, 5000, 'posted', null, 5000, 'EUR', 1),
    (103, 101, -100, 'posted', 'fixture-fee-103', -100, 'EUR', 1)
  ) t(n, account_no, amount, status, fee_id, base_amount, base_currency, rate)
  join public.accounts a on a.id = ('00000000-0000-4000-8140-' || lpad(t.account_no::text, 12, '0'))::uuid
  on conflict do nothing;

  insert into public.account_balances_daily (space_id, account_id, date, balance_minor, currency, source)
  select a.space_id, a.id, d.day::date,
         case when d.day < fixture_date then a.current_minor - coalesce(posted.amount, 0) else a.current_minor end,
         a.currency, 'reverse_derived'
  from public.accounts a
  left join (
    select space_id, account_id, sum(amount_minor) as amount
    from public.transactions
    where id::text like '00000000-0000-4000-8141-%' and status = 'posted'
    group by space_id, account_id
  ) posted on (posted.space_id = a.space_id and posted.account_id = a.id)
  cross join lateral generate_series(a.history_complete_from, date '2026-10-31', interval '1 day') d(day)
  where a.space_id in (owner_space, other_space) and a.id::text like '00000000-0000-4000-8140-%'
  on conflict do nothing;
end
$transfer_candidates$;
