-- stack lane: ops
-- Context: Enrichment · Platform · Block: B10/S2 · Band: 30–32

insert into public.categories (slug, parent_id, labels, icon, flow_type_default, system, country_codes, cadence_hint, amount_agnostic, payee_hints) values
  ('cash', null, '{"en-GB":"Cash"}', 'banknote', 'discretionary_irregular', true, '{}', null, false, '{}'),
  ('childcare-education', null, '{"en-GB":"Childcare & education"}', 'graduation-cap', 'essential_regular', false, '{}', null, false, '{}'),
  ('children', null, '{"en-GB":"Children"}', 'baby', 'discretionary_irregular', false, '{}', null, false, '{}'),
  ('entertainment', null, '{"en-GB":"Entertainment"}', 'ticket', 'discretionary_irregular', false, '{}', null, false, '{}'),
  ('fees-interest', null, '{"en-GB":"Fees & interest"}', 'percent', 'fees_interest', true, '{}', null, false, '{}'),
  ('food-drink', null, '{"en-GB":"Food & drink"}', 'utensils', 'discretionary_irregular', false, '{}', null, false, '{}'),
  ('gifts-donations', null, '{"en-GB":"Gifts & donations"}', 'gift', 'discretionary_irregular', false, '{}', null, false, '{}'),
  ('health-wellbeing', null, '{"en-GB":"Health & wellbeing"}', 'heart-pulse', 'discretionary_irregular', false, '{}', null, false, '{}'),
  ('home-garden', null, '{"en-GB":"Home & garden"}', 'sofa', 'discretionary_irregular', false, '{}', null, false, '{}'),
  ('housing', null, '{"en-GB":"Housing"}', 'house', 'essential_regular', false, '{}', null, false, '{}'),
  ('income', null, '{"en-GB":"Income"}', 'banknote', null, false, '{}', null, false, '{}'),
  ('insurance', null, '{"en-GB":"Insurance"}', 'shield', 'essential_regular', false, '{}', null, false, '{}'),
  ('loan-repayments', null, '{"en-GB":"Loan repayments"}', 'hand-coins', 'loan_principal', false, '{}', null, false, '{}'),
  ('pets', null, '{"en-GB":"Pets"}', 'paw-print', 'discretionary_irregular', false, '{}', null, false, '{}'),
  ('refund', null, '{"en-GB":"Refund"}', 'undo-2', null, true, '{}', null, false, '{}'),
  ('savings-investing', null, '{"en-GB":"Savings & investing"}', 'piggy-bank', null, false, '{}', null, false, '{}'),
  ('services', null, '{"en-GB":"Services"}', 'handshake', 'discretionary_irregular', false, '{}', null, false, '{}'),
  ('shopping', null, '{"en-GB":"Shopping"}', 'shopping-bag', 'discretionary_irregular', false, '{}', null, false, '{}'),
  ('taxes', null, '{"en-GB":"Taxes"}', 'landmark', 'essential_regular', false, '{}', null, false, '{}'),
  ('telecom', null, '{"en-GB":"Phone, internet & TV"}', 'router', 'essential_regular', false, '{}', null, true, '{}'),
  ('transfer', null, '{"en-GB":"Transfer"}', 'arrow-left-right', null, true, '{}', null, false, '{}'),
  ('transport', null, '{"en-GB":"Transport"}', 'bus', 'discretionary_irregular', false, '{}', null, false, '{}'),
  ('travel', null, '{"en-GB":"Travel"}', 'plane', 'discretionary_irregular', false, '{}', null, false, '{}'),
  ('uncategorised', null, '{"en-GB":"Uncategorised"}', 'circle-help', null, true, '{}', null, false, '{}'),
  ('utilities', null, '{"en-GB":"Utilities"}', 'plug', 'essential_regular', false, '{}', null, true, '{}')
on conflict (slug) where space_id is null do update set
  parent_id = excluded.parent_id,
  labels = excluded.labels,
  icon = excluded.icon,
  flow_type_default = excluded.flow_type_default,
  system = excluded.system,
  country_codes = excluded.country_codes,
  cadence_hint = excluded.cadence_hint,
  amount_agnostic = excluded.amount_agnostic,
  payee_hints = excluded.payee_hints
where (categories.parent_id, categories.labels, categories.icon, categories.flow_type_default, categories.system, categories.country_codes, categories.cadence_hint, categories.amount_agnostic, categories.payee_hints)
  is distinct from (excluded.parent_id, excluded.labels, excluded.icon, excluded.flow_type_default, excluded.system, excluded.country_codes, excluded.cadence_hint, excluded.amount_agnostic, excluded.payee_hints);

insert into public.categories (slug, parent_id, labels, icon, flow_type_default, system, country_codes, cadence_hint, amount_agnostic, payee_hints) values
  ('accommodation', (select c.id from public.categories c where c.space_id is null and c.slug = 'travel'), '{"en-GB":"Accommodation"}', 'bed-double', 'discretionary_irregular', false, '{}', null, false, '{}'),
  ('alcohol-bars', (select c.id from public.categories c where c.space_id is null and c.slug = 'food-drink'), '{"en-GB":"Alcohol & bars"}', 'wine', 'discretionary_irregular', false, '{}', null, false, '{}'),
  ('atm-fees', (select c.id from public.categories c where c.space_id is null and c.slug = 'fees-interest'), '{"en-GB":"ATM fees"}', 'banknote', 'fees_interest', false, '{}', null, false, '{}'),
  ('bank-fees', (select c.id from public.categories c where c.space_id is null and c.slug = 'fees-interest'), '{"en-GB":"Bank fees"}', 'landmark', 'fees_interest', false, '{}', null, false, '{}'),
  ('benefits', (select c.id from public.categories c where c.space_id is null and c.slug = 'income'), '{"en-GB":"Benefits"}', 'hand-coins', null, false, '{}', null, false, '{}'),
  ('books-news', (select c.id from public.categories c where c.space_id is null and c.slug = 'shopping'), '{"en-GB":"Books & news"}', 'book-open', 'discretionary_irregular', false, '{}', null, false, '{}'),
  ('canone-tv', (select c.id from public.categories c where c.space_id is null and c.slug = 'taxes'), '{"en-GB":"Canone TV (TV licence)"}', null, 'essential_regular', false, array['IT'], null, false, '{}'),
  ('car-hire', (select c.id from public.categories c where c.space_id is null and c.slug = 'travel'), '{"en-GB":"Car hire"}', 'car', 'discretionary_irregular', false, '{}', null, false, '{}'),
  ('car-insurance', (select c.id from public.categories c where c.space_id is null and c.slug = 'insurance'), '{"en-GB":"Car insurance"}', 'car', 'essential_regular', false, '{}', null, false, '{}'),
  ('car-loan', (select c.id from public.categories c where c.space_id is null and c.slug = 'loan-repayments'), '{"en-GB":"Car loan"}', 'car', 'loan_principal', false, '{}', null, false, '{}'),
  ('car-maintenance', (select c.id from public.categories c where c.space_id is null and c.slug = 'transport'), '{"en-GB":"Car maintenance"}', 'wrench', 'discretionary_irregular', false, '{}', null, false, '{}'),
  ('card-interest', (select c.id from public.categories c where c.space_id is null and c.slug = 'fees-interest'), '{"en-GB":"Card interest"}', 'credit-card', 'fees_interest', false, '{}', null, false, '{}'),
  ('childcare', (select c.id from public.categories c where c.space_id is null and c.slug = 'childcare-education'), '{"en-GB":"Childcare"}', 'baby', 'essential_regular', false, '{}', null, false, '{}'),
  ('clothing', (select c.id from public.categories c where c.space_id is null and c.slug = 'shopping'), '{"en-GB":"Clothing"}', 'shirt', 'discretionary_irregular', false, '{}', null, false, '{}'),
  ('council-tax', (select c.id from public.categories c where c.space_id is null and c.slug = 'taxes'), '{"en-GB":"Council tax"}', null, 'essential_regular', false, array['GB'], '{"every":"month","count":10,"starts":"04"}', false, array['council']),
  ('days-out', (select c.id from public.categories c where c.space_id is null and c.slug = 'entertainment'), '{"en-GB":"Events & days out"}', 'ferris-wheel', 'discretionary_irregular', false, '{}', null, false, '{}'),
  ('dental-care', (select c.id from public.categories c where c.space_id is null and c.slug = 'health-wellbeing'), '{"en-GB":"Dental care"}', 'smile', 'discretionary_irregular', false, '{}', null, false, '{}'),
  ('dividends', (select c.id from public.categories c where c.space_id is null and c.slug = 'income'), '{"en-GB":"Dividends"}', 'chart-line', null, false, '{}', null, false, '{}'),
  ('domestic-rates', (select c.id from public.categories c where c.space_id is null and c.slug = 'taxes'), '{"en-GB":"Domestic rates"}', null, 'essential_regular', false, array['GB'], null, false, array['domestic rates', 'rates bill', 'rate bill']),
  ('donations', (select c.id from public.categories c where c.space_id is null and c.slug = 'gifts-donations'), '{"en-GB":"Donations"}', 'heart-handshake', 'discretionary_irregular', false, '{}', null, false, '{}'),
  ('eating-out', (select c.id from public.categories c where c.space_id is null and c.slug = 'food-drink'), '{"en-GB":"Eating out"}', 'utensils', 'discretionary_irregular', false, '{}', null, false, '{}'),
  ('electricity-gas', (select c.id from public.categories c where c.space_id is null and c.slug = 'utilities'), '{"en-GB":"Electricity & gas"}', 'zap', 'essential_regular', false, '{}', null, true, '{}'),
  ('electronics', (select c.id from public.categories c where c.space_id is null and c.slug = 'shopping'), '{"en-GB":"Electronics"}', 'monitor', 'discretionary_irregular', false, '{}', null, false, '{}'),
  ('estimated-tax', (select c.id from public.categories c where c.space_id is null and c.slug = 'taxes'), '{"en-GB":"Estimated tax"}', null, 'essential_regular', false, array['US'], '{"months":["01","04","06","09"]}', false, array['estimated tax', '1040-es', '1040es']),
  ('eye-care', (select c.id from public.categories c where c.space_id is null and c.slug = 'health-wellbeing'), '{"en-GB":"Eye care"}', 'glasses', 'discretionary_irregular', false, '{}', null, false, '{}'),
  ('fitness', (select c.id from public.categories c where c.space_id is null and c.slug = 'health-wellbeing'), '{"en-GB":"Fitness"}', 'dumbbell', 'discretionary_irregular', false, '{}', null, false, '{}'),
  ('flights', (select c.id from public.categories c where c.space_id is null and c.slug = 'travel'), '{"en-GB":"Flights"}', 'plane', 'discretionary_irregular', false, '{}', null, false, '{}'),
  ('freelance-income', (select c.id from public.categories c where c.space_id is null and c.slug = 'income'), '{"en-GB":"Freelance income"}', 'laptop', null, false, '{}', null, false, '{}'),
  ('fuel', (select c.id from public.categories c where c.space_id is null and c.slug = 'transport'), '{"en-GB":"Fuel"}', 'fuel', 'discretionary_irregular', false, '{}', null, false, '{}'),
  ('furniture', (select c.id from public.categories c where c.space_id is null and c.slug = 'home-garden'), '{"en-GB":"Furniture"}', 'armchair', 'discretionary_irregular', false, '{}', null, false, '{}'),
  ('fx-fees', (select c.id from public.categories c where c.space_id is null and c.slug = 'fees-interest'), '{"en-GB":"Foreign exchange fees"}', 'arrow-left-right', 'fees_interest', false, '{}', null, false, '{}'),
  ('gambling', (select c.id from public.categories c where c.space_id is null and c.slug = 'entertainment'), '{"en-GB":"Gambling"}', 'dices', 'discretionary_irregular', false, '{}', null, false, '{}'),
  ('games', (select c.id from public.categories c where c.space_id is null and c.slug = 'entertainment'), '{"en-GB":"Games"}', 'gamepad-2', 'discretionary_irregular', false, '{}', null, false, '{}'),
  ('gemeentelijke-belastingen', (select c.id from public.categories c where c.space_id is null and c.slug = 'taxes'), '{"en-GB":"Gemeentelijke belastingen (municipal taxes)"}', null, 'essential_regular', false, array['NL'], null, false, array['gemeentelijke belastingen', 'gemeentebelasting']),
  ('gifts', (select c.id from public.categories c where c.space_id is null and c.slug = 'gifts-donations'), '{"en-GB":"Gifts"}', 'gift', 'discretionary_irregular', false, '{}', null, false, '{}'),
  ('government-services', (select c.id from public.categories c where c.space_id is null and c.slug = 'services'), '{"en-GB":"Government services"}', 'file-text', 'discretionary_irregular', false, '{}', null, false, '{}'),
  ('groceries', (select c.id from public.categories c where c.space_id is null and c.slug = 'food-drink'), '{"en-GB":"Groceries"}', 'shopping-basket', 'discretionary_irregular', false, '{}', null, false, '{}'),
  ('grundsteuer', (select c.id from public.categories c where c.space_id is null and c.slug = 'taxes'), '{"en-GB":"Grundsteuer (property tax)"}', null, 'essential_regular', false, array['DE'], '{"months":["02","05","08","11"]}', false, array['grundsteuer']),
  ('hausgeld', (select c.id from public.categories c where c.space_id is null and c.slug = 'housing'), '{"en-GB":"Hausgeld (owners'' association fee)"}', null, 'essential_regular', false, array['DE'], null, false, array['hausgeld']),
  ('health-insurance', (select c.id from public.categories c where c.space_id is null and c.slug = 'insurance'), '{"en-GB":"Health insurance"}', 'heart-pulse', 'essential_regular', false, '{}', null, false, '{}'),
  ('hoa-dues', (select c.id from public.categories c where c.space_id is null and c.slug = 'housing'), '{"en-GB":"HOA dues"}', null, 'essential_regular', false, array['US', 'CA'], null, false, array['hoa dues', 'hoa fee', 'homeowners association']),
  ('home-insurance', (select c.id from public.categories c where c.space_id is null and c.slug = 'insurance'), '{"en-GB":"Home insurance"}', 'house', 'essential_regular', false, '{}', null, false, '{}'),
  ('home-maintenance', (select c.id from public.categories c where c.space_id is null and c.slug = 'home-garden'), '{"en-GB":"Repairs & maintenance"}', 'hammer', 'discretionary_irregular', false, '{}', null, false, '{}'),
  ('ibi', (select c.id from public.categories c where c.space_id is null and c.slug = 'taxes'), '{"en-GB":"IBI (property tax)"}', null, 'essential_regular', false, array['ES'], null, false, array['recibo ibi', 'ibi urbana', 'bienes inmuebles']),
  ('imu', (select c.id from public.categories c where c.space_id is null and c.slug = 'taxes'), '{"en-GB":"IMU (property tax)"}', null, 'essential_regular', false, array['IT'], '{"months":["06","12"]}', false, array['acconto imu', 'saldo imu', 'imposta municipale propria']),
  ('interest-earned', (select c.id from public.categories c where c.space_id is null and c.slug = 'income'), '{"en-GB":"Interest earned"}', 'percent', null, false, '{}', null, false, '{}'),
  ('internet', (select c.id from public.categories c where c.space_id is null and c.slug = 'telecom'), '{"en-GB":"Internet"}', 'wifi', 'essential_regular', false, '{}', null, true, '{}'),
  ('investing', (select c.id from public.categories c where c.space_id is null and c.slug = 'savings-investing'), '{"en-GB":"Investing"}', 'chart-line', null, false, '{}', null, false, '{}'),
  ('ivtm', (select c.id from public.categories c where c.space_id is null and c.slug = 'taxes'), '{"en-GB":"IVTM (vehicle tax)"}', null, 'essential_regular', false, array['ES'], null, false, array['ivtm', 'impuesto de circulacion', 'impuesto de circulación', 'traccion mecanica', 'tracción mecánica']),
  ('laundry-repairs', (select c.id from public.categories c where c.space_id is null and c.slug = 'services'), '{"en-GB":"Laundry & repairs"}', 'washing-machine', 'discretionary_irregular', false, '{}', null, false, '{}'),
  ('life-insurance', (select c.id from public.categories c where c.space_id is null and c.slug = 'insurance'), '{"en-GB":"Life insurance"}', 'umbrella', 'essential_regular', false, '{}', null, false, '{}'),
  ('loan-interest', (select c.id from public.categories c where c.space_id is null and c.slug = 'fees-interest'), '{"en-GB":"Loan interest"}', 'percent', 'fees_interest', false, '{}', null, false, '{}'),
  ('medical-care', (select c.id from public.categories c where c.space_id is null and c.slug = 'health-wellbeing'), '{"en-GB":"Medical care"}', 'stethoscope', 'discretionary_irregular', false, '{}', null, false, '{}'),
  ('mortgage', (select c.id from public.categories c where c.space_id is null and c.slug = 'housing'), '{"en-GB":"Mortgage"}', 'landmark', 'essential_regular', false, '{}', null, false, '{}'),
  ('parking-tolls', (select c.id from public.categories c where c.space_id is null and c.slug = 'transport'), '{"en-GB":"Parking & tolls"}', 'circle-parking', 'discretionary_irregular', false, '{}', null, false, '{}'),
  ('pension-contributions', (select c.id from public.categories c where c.space_id is null and c.slug = 'savings-investing'), '{"en-GB":"Pension contributions"}', 'landmark', null, false, '{}', null, false, '{}'),
  ('pension-income', (select c.id from public.categories c where c.space_id is null and c.slug = 'income'), '{"en-GB":"Pension income"}', 'landmark', null, false, '{}', null, false, '{}'),
  ('personal-care', (select c.id from public.categories c where c.space_id is null and c.slug = 'health-wellbeing'), '{"en-GB":"Personal care"}', 'scissors', 'discretionary_irregular', false, '{}', null, false, '{}'),
  ('personal-loan', (select c.id from public.categories c where c.space_id is null and c.slug = 'loan-repayments'), '{"en-GB":"Personal loan"}', 'user', 'loan_principal', false, '{}', null, false, '{}'),
  ('pharmacy', (select c.id from public.categories c where c.space_id is null and c.slug = 'health-wellbeing'), '{"en-GB":"Pharmacy"}', 'pill', 'discretionary_irregular', false, '{}', null, false, '{}'),
  ('phone', (select c.id from public.categories c where c.space_id is null and c.slug = 'telecom'), '{"en-GB":"Phone"}', 'smartphone', 'essential_regular', false, '{}', null, true, '{}'),
  ('postage-delivery', (select c.id from public.categories c where c.space_id is null and c.slug = 'services'), '{"en-GB":"Postage & delivery"}', 'package', 'discretionary_irregular', false, '{}', null, false, '{}'),
  ('professional-services', (select c.id from public.categories c where c.space_id is null and c.slug = 'services'), '{"en-GB":"Professional services"}', 'scale', 'discretionary_irregular', false, '{}', null, false, '{}'),
  ('property-tax', (select c.id from public.categories c where c.space_id is null and c.slug = 'taxes'), '{"en-GB":"Property tax"}', null, 'essential_regular', false, array['US', 'CA'], null, false, array['property tax', 'county tax']),
  ('public-transport', (select c.id from public.categories c where c.space_id is null and c.slug = 'transport'), '{"en-GB":"Public transport"}', 'train-front', 'discretionary_irregular', false, '{}', null, false, '{}'),
  ('rent', (select c.id from public.categories c where c.space_id is null and c.slug = 'housing'), '{"en-GB":"Rent"}', 'key-round', 'essential_regular', false, '{}', null, false, '{}'),
  ('rental-income', (select c.id from public.categories c where c.space_id is null and c.slug = 'income'), '{"en-GB":"Rental income"}', 'key-round', null, false, '{}', null, false, '{}'),
  ('rundfunkbeitrag', (select c.id from public.categories c where c.space_id is null and c.slug = 'taxes'), '{"en-GB":"Rundfunkbeitrag (broadcasting fee)"}', null, 'essential_regular', false, array['DE'], null, false, array['rundfunkbeitrag', 'beitragsservice']),
  ('salary', (select c.id from public.categories c where c.space_id is null and c.slug = 'income'), '{"en-GB":"Salary"}', 'briefcase', null, false, '{}', null, false, '{}'),
  ('savings', (select c.id from public.categories c where c.space_id is null and c.slug = 'savings-investing'), '{"en-GB":"Savings"}', 'piggy-bank', null, false, '{}', null, false, '{}'),
  ('school-fees', (select c.id from public.categories c where c.space_id is null and c.slug = 'childcare-education'), '{"en-GB":"School & tuition fees"}', 'school', 'essential_regular', false, '{}', null, false, '{}'),
  ('self-assessment', (select c.id from public.categories c where c.space_id is null and c.slug = 'taxes'), '{"en-GB":"Self Assessment payments on account"}', null, 'essential_regular', false, array['GB'], '{"months":["01","07"]}', false, array['self assessment', 'payment on account']),
  ('sewerage-waste', (select c.id from public.categories c where c.space_id is null and c.slug = 'utilities'), '{"en-GB":"Sewerage & waste"}', 'trash-2', 'essential_regular', false, '{}', null, true, '{}'),
  ('sports-equipment', (select c.id from public.categories c where c.space_id is null and c.slug = 'shopping'), '{"en-GB":"Sports equipment"}', 'dumbbell', 'discretionary_irregular', false, '{}', null, false, '{}'),
  ('storage', (select c.id from public.categories c where c.space_id is null and c.slug = 'services'), '{"en-GB":"Storage"}', 'warehouse', 'discretionary_irregular', false, '{}', null, false, '{}'),
  ('streaming-music-film', (select c.id from public.categories c where c.space_id is null and c.slug = 'entertainment'), '{"en-GB":"Streaming, music & film"}', 'clapperboard', 'discretionary_irregular', false, '{}', null, false, '{}'),
  ('student-loan', (select c.id from public.categories c where c.space_id is null and c.slug = 'loan-repayments'), '{"en-GB":"Student loan"}', 'graduation-cap', 'loan_principal', false, '{}', null, false, '{}'),
  ('tax-instalments', (select c.id from public.categories c where c.space_id is null and c.slug = 'taxes'), '{"en-GB":"Income tax instalments"}', null, 'essential_regular', false, array['CA'], '{"months":["03","06","09","12"]}', false, array['tax instalment', 'tax installment']),
  ('tax-refund', (select c.id from public.categories c where c.space_id is null and c.slug = 'income'), '{"en-GB":"Tax refund"}', 'receipt', null, false, '{}', null, false, '{}'),
  ('taxe-fonciere', (select c.id from public.categories c where c.space_id is null and c.slug = 'taxes'), '{"en-GB":"Taxe foncière (property tax)"}', null, 'essential_regular', false, array['FR'], '{"every":"month","count":10,"starts":"01"}', false, array['taxe fonciere', 'taxe foncière', 'taxes foncieres', 'taxes foncières']),
  ('taxis', (select c.id from public.categories c where c.space_id is null and c.slug = 'transport'), '{"en-GB":"Taxis"}', 'car-taxi-front', 'discretionary_irregular', false, '{}', null, false, '{}'),
  ('tv-licence', (select c.id from public.categories c where c.space_id is null and c.slug = 'taxes'), '{"en-GB":"TV licence"}', null, 'essential_regular', false, array['GB'], null, false, array['tv licence', 'tv licensing']),
  ('vehicle-tax', (select c.id from public.categories c where c.space_id is null and c.slug = 'taxes'), '{"en-GB":"Vehicle tax"}', null, 'essential_regular', false, array['GB'], null, false, array['vehicle tax', 'car tax', 'road tax']),
  ('water', (select c.id from public.categories c where c.space_id is null and c.slug = 'utilities'), '{"en-GB":"Water"}', 'droplets', 'essential_regular', false, '{}', null, true, '{}'),
  ('waterschapsbelasting', (select c.id from public.categories c where c.space_id is null and c.slug = 'taxes'), '{"en-GB":"Waterschapsbelasting (water board tax)"}', null, 'essential_regular', false, array['NL'], null, false, array['waterschap', 'hoogheemraadschap']),
  ('zorgverzekering', (select c.id from public.categories c where c.space_id is null and c.slug = 'insurance'), '{"en-GB":"Zorgverzekering (basic health insurance)"}', null, 'essential_regular', false, array['NL'], null, false, array['zorgverzekering', 'zorgpremie', 'premie zorg'])
on conflict (slug) where space_id is null do update set
  parent_id = excluded.parent_id,
  labels = excluded.labels,
  icon = excluded.icon,
  flow_type_default = excluded.flow_type_default,
  system = excluded.system,
  country_codes = excluded.country_codes,
  cadence_hint = excluded.cadence_hint,
  amount_agnostic = excluded.amount_agnostic,
  payee_hints = excluded.payee_hints
where (categories.parent_id, categories.labels, categories.icon, categories.flow_type_default, categories.system, categories.country_codes, categories.cadence_hint, categories.amount_agnostic, categories.payee_hints)
  is distinct from (excluded.parent_id, excluded.labels, excluded.icon, excluded.flow_type_default, excluded.system, excluded.country_codes, excluded.cadence_hint, excluded.amount_agnostic, excluded.payee_hints);

insert into public.category_mappings (provider, provider_code, country, category_id, match) values
  ('plaid_pfc_v2', 'BANK_FEES_ATM_FEES', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'atm-fees'), 'exact'),
  ('plaid_pfc_v2', 'BANK_FEES_CASH_ADVANCE', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'fees-interest'), 'parent_only'),
  ('plaid_pfc_v2', 'BANK_FEES_FOREIGN_TRANSACTION_FEES', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'fx-fees'), 'exact'),
  ('plaid_pfc_v2', 'BANK_FEES_INSUFFICIENT_FUNDS', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'bank-fees'), 'exact'),
  ('plaid_pfc_v2', 'BANK_FEES_INTEREST_CHARGE', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'card-interest'), 'exact'),
  ('plaid_pfc_v2', 'BANK_FEES_LATE_FEES', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'bank-fees'), 'exact'),
  ('plaid_pfc_v2', 'BANK_FEES_OTHER_BANK_FEES', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'bank-fees'), 'exact'),
  ('plaid_pfc_v2', 'BANK_FEES_OVERDRAFT_FEES', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'bank-fees'), 'exact'),
  ('plaid_pfc_v2', 'ENTERTAINMENT_CASINOS_AND_GAMBLING', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'gambling'), 'exact'),
  ('plaid_pfc_v2', 'ENTERTAINMENT_MUSIC_AND_AUDIO', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'streaming-music-film'), 'exact'),
  ('plaid_pfc_v2', 'ENTERTAINMENT_OTHER_ENTERTAINMENT', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'entertainment'), 'parent_only'),
  ('plaid_pfc_v2', 'ENTERTAINMENT_SPORTING_EVENTS_AMUSEMENT_PARKS_AND_MUSEUMS', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'days-out'), 'exact'),
  ('plaid_pfc_v2', 'ENTERTAINMENT_TV_AND_MOVIES', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'streaming-music-film'), 'exact'),
  ('plaid_pfc_v2', 'ENTERTAINMENT_VIDEO_GAMES', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'games'), 'exact'),
  ('plaid_pfc_v2', 'FOOD_AND_DRINK_BEER_WINE_AND_LIQUOR', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'alcohol-bars'), 'exact'),
  ('plaid_pfc_v2', 'FOOD_AND_DRINK_COFFEE', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'eating-out'), 'exact'),
  ('plaid_pfc_v2', 'FOOD_AND_DRINK_FAST_FOOD', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'eating-out'), 'exact'),
  ('plaid_pfc_v2', 'FOOD_AND_DRINK_GROCERIES', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'groceries'), 'exact'),
  ('plaid_pfc_v2', 'FOOD_AND_DRINK_OTHER_FOOD_AND_DRINK', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'food-drink'), 'parent_only'),
  ('plaid_pfc_v2', 'FOOD_AND_DRINK_RESTAURANT', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'eating-out'), 'exact'),
  ('plaid_pfc_v2', 'FOOD_AND_DRINK_VENDING_MACHINES', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'food-drink'), 'parent_only'),
  ('plaid_pfc_v2', 'GENERAL_MERCHANDISE_BOOKSTORES_AND_NEWSSTANDS', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'books-news'), 'exact'),
  ('plaid_pfc_v2', 'GENERAL_MERCHANDISE_CLOTHING_AND_ACCESSORIES', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'clothing'), 'exact'),
  ('plaid_pfc_v2', 'GENERAL_MERCHANDISE_CONVENIENCE_STORES', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'shopping'), 'parent_only'),
  ('plaid_pfc_v2', 'GENERAL_MERCHANDISE_DEPARTMENT_STORES', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'shopping'), 'parent_only'),
  ('plaid_pfc_v2', 'GENERAL_MERCHANDISE_DISCOUNT_STORES', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'shopping'), 'parent_only'),
  ('plaid_pfc_v2', 'GENERAL_MERCHANDISE_ELECTRONICS', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'electronics'), 'exact'),
  ('plaid_pfc_v2', 'GENERAL_MERCHANDISE_GIFTS_AND_NOVELTIES', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'gifts'), 'exact'),
  ('plaid_pfc_v2', 'GENERAL_MERCHANDISE_OFFICE_SUPPLIES', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'shopping'), 'parent_only'),
  ('plaid_pfc_v2', 'GENERAL_MERCHANDISE_ONLINE_MARKETPLACES', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'shopping'), 'parent_only'),
  ('plaid_pfc_v2', 'GENERAL_MERCHANDISE_OTHER_GENERAL_MERCHANDISE', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'shopping'), 'parent_only'),
  ('plaid_pfc_v2', 'GENERAL_MERCHANDISE_PET_SUPPLIES', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'pets'), 'exact'),
  ('plaid_pfc_v2', 'GENERAL_MERCHANDISE_SPORTING_GOODS', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'sports-equipment'), 'exact'),
  ('plaid_pfc_v2', 'GENERAL_MERCHANDISE_SUPERSTORES', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'shopping'), 'parent_only'),
  ('plaid_pfc_v2', 'GENERAL_MERCHANDISE_TOBACCO_AND_VAPE', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'shopping'), 'parent_only'),
  ('plaid_pfc_v2', 'GENERAL_SERVICES_ACCOUNTING_AND_FINANCIAL_PLANNING', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'professional-services'), 'exact'),
  ('plaid_pfc_v2', 'GENERAL_SERVICES_AUTOMOTIVE', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'car-maintenance'), 'exact'),
  ('plaid_pfc_v2', 'GENERAL_SERVICES_CHILDCARE', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'childcare'), 'exact'),
  ('plaid_pfc_v2', 'GENERAL_SERVICES_CONSULTING_AND_LEGAL', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'professional-services'), 'exact'),
  ('plaid_pfc_v2', 'GENERAL_SERVICES_EDUCATION', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'school-fees'), 'exact'),
  ('plaid_pfc_v2', 'GENERAL_SERVICES_INSURANCE', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'insurance'), 'parent_only'),
  ('plaid_pfc_v2', 'GENERAL_SERVICES_OTHER_GENERAL_SERVICES', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'services'), 'parent_only'),
  ('plaid_pfc_v2', 'GENERAL_SERVICES_POSTAGE_AND_SHIPPING', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'postage-delivery'), 'exact'),
  ('plaid_pfc_v2', 'GENERAL_SERVICES_STORAGE', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'storage'), 'exact'),
  ('plaid_pfc_v2', 'GOVERNMENT_AND_NON_PROFIT_DONATIONS', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'donations'), 'exact'),
  ('plaid_pfc_v2', 'GOVERNMENT_AND_NON_PROFIT_GOVERNMENT_DEPARTMENTS_AND_AGENCIES', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'government-services'), 'exact'),
  ('plaid_pfc_v2', 'GOVERNMENT_AND_NON_PROFIT_OTHER_GOVERNMENT_AND_NON_PROFIT', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'services'), 'parent_only'),
  ('plaid_pfc_v2', 'GOVERNMENT_AND_NON_PROFIT_TAX_PAYMENT', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'taxes'), 'parent_only'),
  ('plaid_pfc_v2', 'HOME_IMPROVEMENT_FURNITURE', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'furniture'), 'exact'),
  ('plaid_pfc_v2', 'HOME_IMPROVEMENT_HARDWARE', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'home-maintenance'), 'exact'),
  ('plaid_pfc_v2', 'HOME_IMPROVEMENT_OTHER_HOME_IMPROVEMENT', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'home-garden'), 'parent_only'),
  ('plaid_pfc_v2', 'HOME_IMPROVEMENT_REPAIR_AND_MAINTENANCE', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'home-maintenance'), 'exact'),
  ('plaid_pfc_v2', 'HOME_IMPROVEMENT_SECURITY', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'home-garden'), 'parent_only'),
  ('plaid_pfc_v2', 'INCOME_CHILD_SUPPORT', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'income'), 'parent_only'),
  ('plaid_pfc_v2', 'INCOME_CONTRACTOR', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'freelance-income'), 'exact'),
  ('plaid_pfc_v2', 'INCOME_DIVIDENDS', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'dividends'), 'exact'),
  ('plaid_pfc_v2', 'INCOME_GIG_ECONOMY', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'freelance-income'), 'exact'),
  ('plaid_pfc_v2', 'INCOME_INTEREST_EARNED', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'interest-earned'), 'exact'),
  ('plaid_pfc_v2', 'INCOME_LONG_TERM_DISABILITY', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'benefits'), 'exact'),
  ('plaid_pfc_v2', 'INCOME_MILITARY', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'benefits'), 'exact'),
  ('plaid_pfc_v2', 'INCOME_OTHER', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'income'), 'parent_only'),
  ('plaid_pfc_v2', 'INCOME_RENTAL', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'rental-income'), 'exact'),
  ('plaid_pfc_v2', 'INCOME_RETIREMENT_PENSION', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'pension-income'), 'exact'),
  ('plaid_pfc_v2', 'INCOME_SALARY', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'salary'), 'exact'),
  ('plaid_pfc_v2', 'INCOME_TAX_REFUND', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'tax-refund'), 'exact'),
  ('plaid_pfc_v2', 'INCOME_UNEMPLOYMENT', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'benefits'), 'exact'),
  ('plaid_pfc_v2', 'LOAN_DISBURSEMENTS_AUTO', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'transfer'), 'parent_only'),
  ('plaid_pfc_v2', 'LOAN_DISBURSEMENTS_CASH_ADVANCES', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'transfer'), 'parent_only'),
  ('plaid_pfc_v2', 'LOAN_DISBURSEMENTS_EWA', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'transfer'), 'parent_only'),
  ('plaid_pfc_v2', 'LOAN_DISBURSEMENTS_MORTGAGE', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'transfer'), 'parent_only'),
  ('plaid_pfc_v2', 'LOAN_DISBURSEMENTS_OTHER_DISBURSEMENT', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'transfer'), 'parent_only'),
  ('plaid_pfc_v2', 'LOAN_DISBURSEMENTS_PERSONAL', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'transfer'), 'parent_only'),
  ('plaid_pfc_v2', 'LOAN_DISBURSEMENTS_STUDENT', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'transfer'), 'parent_only'),
  ('plaid_pfc_v2', 'LOAN_PAYMENTS_BNPL', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'loan-repayments'), 'parent_only'),
  ('plaid_pfc_v2', 'LOAN_PAYMENTS_CAR_PAYMENT', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'car-loan'), 'exact'),
  ('plaid_pfc_v2', 'LOAN_PAYMENTS_CASH_ADVANCES', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'loan-repayments'), 'parent_only'),
  ('plaid_pfc_v2', 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'transfer'), 'parent_only'),
  ('plaid_pfc_v2', 'LOAN_PAYMENTS_EWA', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'loan-repayments'), 'parent_only'),
  ('plaid_pfc_v2', 'LOAN_PAYMENTS_MORTGAGE_PAYMENT', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'mortgage'), 'exact'),
  ('plaid_pfc_v2', 'LOAN_PAYMENTS_OTHER_PAYMENT', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'loan-repayments'), 'parent_only'),
  ('plaid_pfc_v2', 'LOAN_PAYMENTS_PERSONAL_LOAN_PAYMENT', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'personal-loan'), 'exact'),
  ('plaid_pfc_v2', 'LOAN_PAYMENTS_STUDENT_LOAN_PAYMENT', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'student-loan'), 'exact'),
  ('plaid_pfc_v2', 'MEDICAL_DENTAL_CARE', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'dental-care'), 'exact'),
  ('plaid_pfc_v2', 'MEDICAL_EYE_CARE', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'eye-care'), 'exact'),
  ('plaid_pfc_v2', 'MEDICAL_NURSING_CARE', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'medical-care'), 'exact'),
  ('plaid_pfc_v2', 'MEDICAL_OTHER_MEDICAL', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'medical-care'), 'exact'),
  ('plaid_pfc_v2', 'MEDICAL_PHARMACIES_AND_SUPPLEMENTS', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'pharmacy'), 'exact'),
  ('plaid_pfc_v2', 'MEDICAL_PRIMARY_CARE', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'medical-care'), 'exact'),
  ('plaid_pfc_v2', 'MEDICAL_VETERINARY_SERVICES', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'pets'), 'exact'),
  ('plaid_pfc_v2', 'OTHER_OTHER', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'uncategorised'), 'exact'),
  ('plaid_pfc_v2', 'PERSONAL_CARE_GYMS_AND_FITNESS_CENTERS', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'fitness'), 'exact'),
  ('plaid_pfc_v2', 'PERSONAL_CARE_HAIR_AND_BEAUTY', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'personal-care'), 'exact'),
  ('plaid_pfc_v2', 'PERSONAL_CARE_LAUNDRY_AND_DRY_CLEANING', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'laundry-repairs'), 'exact'),
  ('plaid_pfc_v2', 'PERSONAL_CARE_OTHER_PERSONAL_CARE', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'health-wellbeing'), 'parent_only'),
  ('plaid_pfc_v2', 'RENT_AND_UTILITIES_GAS_AND_ELECTRICITY', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'electricity-gas'), 'exact'),
  ('plaid_pfc_v2', 'RENT_AND_UTILITIES_INTERNET_AND_CABLE', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'telecom'), 'parent_only'),
  ('plaid_pfc_v2', 'RENT_AND_UTILITIES_OTHER_UTILITIES', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'utilities'), 'parent_only'),
  ('plaid_pfc_v2', 'RENT_AND_UTILITIES_RENT', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'rent'), 'exact'),
  ('plaid_pfc_v2', 'RENT_AND_UTILITIES_SEWAGE_AND_WASTE_MANAGEMENT', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'sewerage-waste'), 'exact'),
  ('plaid_pfc_v2', 'RENT_AND_UTILITIES_TELEPHONE', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'phone'), 'exact'),
  ('plaid_pfc_v2', 'RENT_AND_UTILITIES_WATER', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'water'), 'exact'),
  ('plaid_pfc_v2', 'TRANSFER_IN_ACCOUNT_TRANSFER', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'transfer'), 'exact'),
  ('plaid_pfc_v2', 'TRANSFER_IN_DEPOSIT', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'transfer'), 'parent_only'),
  ('plaid_pfc_v2', 'TRANSFER_IN_INVESTMENT_AND_RETIREMENT_FUNDS', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'transfer'), 'parent_only'),
  ('plaid_pfc_v2', 'TRANSFER_IN_OTHER_TRANSFER_IN', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'transfer'), 'parent_only'),
  ('plaid_pfc_v2', 'TRANSFER_IN_SAVINGS', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'transfer'), 'parent_only'),
  ('plaid_pfc_v2', 'TRANSFER_IN_TRANSFER_IN_FROM_APPS', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'transfer'), 'exact'),
  ('plaid_pfc_v2', 'TRANSFER_IN_WIRE', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'transfer'), 'exact'),
  ('plaid_pfc_v2', 'TRANSFER_OUT_ACCOUNT_TRANSFER', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'transfer'), 'exact'),
  ('plaid_pfc_v2', 'TRANSFER_OUT_CRYPTO', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'savings-investing'), 'parent_only'),
  ('plaid_pfc_v2', 'TRANSFER_OUT_INVESTMENT_AND_RETIREMENT_FUNDS', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'savings-investing'), 'parent_only'),
  ('plaid_pfc_v2', 'TRANSFER_OUT_OTHER_TRANSFER_OUT', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'transfer'), 'parent_only'),
  ('plaid_pfc_v2', 'TRANSFER_OUT_SAVINGS', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'savings'), 'exact'),
  ('plaid_pfc_v2', 'TRANSFER_OUT_TRANSFER_OUT_FROM_APPS', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'transfer'), 'exact'),
  ('plaid_pfc_v2', 'TRANSFER_OUT_WIRE', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'transfer'), 'exact'),
  ('plaid_pfc_v2', 'TRANSFER_OUT_WITHDRAWAL', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'cash'), 'exact'),
  ('plaid_pfc_v2', 'TRANSPORTATION_BIKES_AND_SCOOTERS', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'transport'), 'parent_only'),
  ('plaid_pfc_v2', 'TRANSPORTATION_GAS', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'fuel'), 'exact'),
  ('plaid_pfc_v2', 'TRANSPORTATION_OTHER_TRANSPORTATION', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'transport'), 'parent_only'),
  ('plaid_pfc_v2', 'TRANSPORTATION_PARKING', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'parking-tolls'), 'exact'),
  ('plaid_pfc_v2', 'TRANSPORTATION_PUBLIC_TRANSIT', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'public-transport'), 'exact'),
  ('plaid_pfc_v2', 'TRANSPORTATION_TAXIS_AND_RIDE_SHARES', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'taxis'), 'exact'),
  ('plaid_pfc_v2', 'TRANSPORTATION_TOLLS', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'parking-tolls'), 'exact'),
  ('plaid_pfc_v2', 'TRAVEL_FLIGHTS', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'flights'), 'exact'),
  ('plaid_pfc_v2', 'TRAVEL_LODGING', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'accommodation'), 'exact'),
  ('plaid_pfc_v2', 'TRAVEL_OTHER_TRAVEL', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'travel'), 'parent_only'),
  ('plaid_pfc_v2', 'TRAVEL_RENTAL_CARS', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'car-hire'), 'exact'),
  ('saltedge_v6', 'auto_and_transport.car_rental', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'car-hire'), 'exact'),
  ('saltedge_v6', 'auto_and_transport.gas_and_fuel', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'fuel'), 'exact'),
  ('saltedge_v6', 'auto_and_transport.parking', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'parking-tolls'), 'exact'),
  ('saltedge_v6', 'auto_and_transport.public_transportation', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'public-transport'), 'exact'),
  ('saltedge_v6', 'auto_and_transport.service_and_parts', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'car-maintenance'), 'exact'),
  ('saltedge_v6', 'auto_and_transport.taxi', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'taxis'), 'exact'),
  ('saltedge_v6', 'bills_and_utilities.internet', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'internet'), 'exact'),
  ('saltedge_v6', 'bills_and_utilities.phone', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'phone'), 'exact'),
  ('saltedge_v6', 'bills_and_utilities.television', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'telecom'), 'parent_only'),
  ('saltedge_v6', 'bills_and_utilities.utilities', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'utilities'), 'parent_only'),
  ('saltedge_v6', 'business_services.advertising', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'services'), 'parent_only'),
  ('saltedge_v6', 'business_services.office_supplies', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'shopping'), 'parent_only'),
  ('saltedge_v6', 'business_services.shipping', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'postage-delivery'), 'exact'),
  ('saltedge_v6', 'education.books_and_supplies', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'books-news'), 'exact'),
  ('saltedge_v6', 'education.student_loan', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'student-loan'), 'exact'),
  ('saltedge_v6', 'education.tuition', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'school-fees'), 'exact'),
  ('saltedge_v6', 'entertainment.amusement', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'days-out'), 'exact'),
  ('saltedge_v6', 'entertainment.arts', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'entertainment'), 'parent_only'),
  ('saltedge_v6', 'entertainment.games', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'games'), 'exact'),
  ('saltedge_v6', 'entertainment.movies_and_music', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'streaming-music-film'), 'exact'),
  ('saltedge_v6', 'entertainment.newspapers_and_magazines', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'books-news'), 'exact'),
  ('saltedge_v6', 'fees_and_charges.loans', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'fees-interest'), 'parent_only'),
  ('saltedge_v6', 'fees_and_charges.provider_fee', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'bank-fees'), 'exact'),
  ('saltedge_v6', 'fees_and_charges.service_fee', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'laundry-repairs'), 'exact'),
  ('saltedge_v6', 'fees_and_charges.taxes', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'taxes'), 'parent_only'),
  ('saltedge_v6', 'food_and_dining.alcohol_and_bars', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'alcohol-bars'), 'exact'),
  ('saltedge_v6', 'food_and_dining.cafes_and_restaurants', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'eating-out'), 'exact'),
  ('saltedge_v6', 'food_and_dining.groceries', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'groceries'), 'exact'),
  ('saltedge_v6', 'gambling.betting', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'gambling'), 'exact'),
  ('saltedge_v6', 'gambling.lottery', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'gambling'), 'exact'),
  ('saltedge_v6', 'gifts_and_donations.charity', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'donations'), 'exact'),
  ('saltedge_v6', 'gifts_and_donations.gifts', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'gifts'), 'exact'),
  ('saltedge_v6', 'health_and_fitness.doctor', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'health-wellbeing'), 'parent_only'),
  ('saltedge_v6', 'health_and_fitness.personal_care', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'personal-care'), 'exact'),
  ('saltedge_v6', 'health_and_fitness.pharmacy', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'pharmacy'), 'exact'),
  ('saltedge_v6', 'health_and_fitness.sports', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'fitness'), 'exact'),
  ('saltedge_v6', 'health_and_fitness.wellness', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'personal-care'), 'exact'),
  ('saltedge_v6', 'home.home_improvement', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'home-garden'), 'parent_only'),
  ('saltedge_v6', 'home.home_services', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'home-garden'), 'parent_only'),
  ('saltedge_v6', 'home.home_supplies', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'home-garden'), 'parent_only'),
  ('saltedge_v6', 'home.mortgage', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'mortgage'), 'exact'),
  ('saltedge_v6', 'home.rent', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'rent'), 'exact'),
  ('saltedge_v6', 'income.bonus', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'income'), 'parent_only'),
  ('saltedge_v6', 'income.investment_income', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'income'), 'parent_only'),
  ('saltedge_v6', 'income.paycheck', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'salary'), 'exact'),
  ('saltedge_v6', 'income.pension', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'pension-income'), 'exact'),
  ('saltedge_v6', 'income.salary', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'salary'), 'exact'),
  ('saltedge_v6', 'income.social_allowance', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'benefits'), 'exact'),
  ('saltedge_v6', 'insurance.car_insurance', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'car-insurance'), 'exact'),
  ('saltedge_v6', 'insurance.health_insurance', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'health-insurance'), 'exact'),
  ('saltedge_v6', 'insurance.life_insurance', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'life-insurance'), 'exact'),
  ('saltedge_v6', 'insurance.property_insurance', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'home-insurance'), 'exact'),
  ('saltedge_v6', 'kids.allowance', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'benefits'), 'exact'),
  ('saltedge_v6', 'kids.baby_supplies', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'children'), 'exact'),
  ('saltedge_v6', 'kids.babysitter_and_daycare', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'childcare'), 'exact'),
  ('saltedge_v6', 'kids.child_support', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'children'), 'parent_only'),
  ('saltedge_v6', 'kids.kids_activities', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'children'), 'exact'),
  ('saltedge_v6', 'kids.toys', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'children'), 'exact'),
  ('saltedge_v6', 'pets.pet_food_and_supplies', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'pets'), 'exact'),
  ('saltedge_v6', 'pets.pet_grooming', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'pets'), 'exact'),
  ('saltedge_v6', 'pets.veterinary', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'pets'), 'exact'),
  ('saltedge_v6', 'shopping.clothing', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'clothing'), 'exact'),
  ('saltedge_v6', 'shopping.electronics_and_software', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'electronics'), 'exact'),
  ('saltedge_v6', 'shopping.sporting_goods', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'sports-equipment'), 'exact'),
  ('saltedge_v6', 'transfer', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'transfer'), 'parent_only'),
  ('saltedge_v6', 'travel.hotel', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'accommodation'), 'exact'),
  ('saltedge_v6', 'travel.transportation', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'flights'), 'exact'),
  ('saltedge_v6', 'travel.vacation', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'travel'), 'parent_only'),
  ('saltedge_v6', 'uncategorized', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'uncategorised'), 'exact'),
  ('mcc', '4814', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'phone'), 'exact'),
  ('mcc', '4900', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'utilities'), 'parent_only'),
  ('mcc', '6300', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'insurance'), 'parent_only'),
  ('mcc', '6513', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'housing'), 'parent_only'),
  ('mcc', '8351', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'childcare'), 'exact'),
  ('mcc', '9311', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'taxes'), 'parent_only'),
  ('mcc', '9399', null, (select c.id from public.categories c where c.space_id is null and c.slug = 'government-services'), 'exact')
on conflict (provider, provider_code, country) do update set
  category_id = excluded.category_id,
  match = excluded.match
where (category_mappings.category_id, category_mappings.match)
  is distinct from (excluded.category_id, excluded.match);

insert into public.country_profiles (code, currency_default, locale_default, timezone_default, tax_year_start) values
  ('CA', 'CAD', 'en-CA', 'America/Toronto', '{"month":1,"day":1}')
on conflict (code) do update set
  currency_default = excluded.currency_default,
  locale_default = excluded.locale_default,
  timezone_default = excluded.timezone_default,
  tax_year_start = excluded.tax_year_start
where (country_profiles.currency_default, country_profiles.locale_default, country_profiles.timezone_default, country_profiles.tax_year_start)
  is distinct from (excluded.currency_default, excluded.locale_default, excluded.timezone_default, excluded.tax_year_start);

insert into public.account_kind_labels (country_code, kind, labels) values
  ('CA', 'checking', '{"en-GB":"Chequing account"}'),
  ('CA', 'savings', '{"en-GB":"Savings account"}'),
  ('CA', 'credit_card', '{"en-GB":"Credit card"}'),
  ('CA', 'loan', '{"en-GB":"Loan"}'),
  ('CA', 'mortgage', '{"en-GB":"Mortgage"}'),
  ('CA', 'investment', '{"en-GB":"Investment account"}'),
  ('CA', 'crypto', '{"en-GB":"Crypto"}'),
  ('CA', 'ewallet', '{"en-GB":"E-wallet"}'),
  ('CA', 'cash', '{"en-GB":"Cash"}'),
  ('CA', 'property', '{"en-GB":"Property"}'),
  ('CA', 'vehicle', '{"en-GB":"Vehicle"}'),
  ('CA', 'pension', '{"en-GB":"Pension"}'),
  ('CA', 'other', '{"en-GB":"Other"}')
on conflict (country_code, kind) do update set
  labels = excluded.labels
where (account_kind_labels.labels)
  is distinct from (excluded.labels);

insert into public.account_wrappers (code, country_code, kind, net_worth_group, liquidity, tax, allowance_group, available_from, available_to, provider_subtypes, labels) values
  ('ca.rrsp', 'CA', 'pension', 'pension', 'instant', '{"in":"pre_tax","growth":"deferred","out":"taxable"}', 'ca.rrsp', null, null, '{"plaid":["rrsp"]}', '{"en-GB":"Registered Retirement Savings Plan (RRSP)"}'),
  ('ca.tfsa', 'CA', 'investment', 'investment', 'instant', '{"in":"post_tax","growth":"exempt","out":"exempt"}', 'ca.tfsa', null, null, '{"plaid":["tfsa"]}', '{"en-GB":"Tax-Free Savings Account (TFSA)"}')
on conflict (code) do update set
  country_code = excluded.country_code,
  kind = excluded.kind,
  net_worth_group = excluded.net_worth_group,
  liquidity = excluded.liquidity,
  tax = excluded.tax,
  allowance_group = excluded.allowance_group,
  available_from = excluded.available_from,
  available_to = excluded.available_to,
  provider_subtypes = excluded.provider_subtypes,
  labels = excluded.labels
where (account_wrappers.country_code, account_wrappers.kind, account_wrappers.net_worth_group, account_wrappers.liquidity, account_wrappers.tax, account_wrappers.allowance_group, account_wrappers.available_from, account_wrappers.available_to, account_wrappers.provider_subtypes, account_wrappers.labels)
  is distinct from (excluded.country_code, excluded.kind, excluded.net_worth_group, excluded.liquidity, excluded.tax, excluded.allowance_group, excluded.available_from, excluded.available_to, excluded.provider_subtypes, excluded.labels);

insert into public.tax_rules (code, country_code, kind, "group", limit_minor, currency, condition, attribution, effective_from, effective_to, source_url) values
  ('ca.rrsp', 'CA', 'allowance', 'ca.rrsp', 3381000, 'CAD', '{}', null, '2026-01-01', '2027-01-01', 'https://www.canada.ca/en/revenue-agency/services/tax/registered-plans-administrators/pspa/mp-rrsp-dpsp-tfsa-limits-ympe.html'),
  ('ca.rrsp', 'CA', 'allowance', 'ca.rrsp', 3539000, 'CAD', '{}', null, '2027-01-01', null, 'https://www.canada.ca/en/revenue-agency/services/tax/registered-plans-administrators/pspa/mp-rrsp-dpsp-tfsa-limits-ympe.html'),
  ('ca.tfsa', 'CA', 'allowance', 'ca.tfsa', 700000, 'CAD', '{}', null, '2026-01-01', '2027-01-01', 'https://www.canada.ca/en/revenue-agency/services/tax/registered-plans-administrators/pspa/mp-rrsp-dpsp-tfsa-limits-ympe.html'),
  ('ca.tfsa', 'CA', 'allowance', 'ca.tfsa', 750000, 'CAD', '{}', null, '2027-01-01', null, 'https://www.canada.ca/en/revenue-agency/services/tax/registered-plans-administrators/pspa/mp-rrsp-dpsp-tfsa-limits-ympe.html'),
  ('ca.rrsp.window', 'CA', 'attribution', 'ca.rrsp', null, null, '{}', '{"day_of_next_year":60,"weekend":"next_business_day"}', '2025-01-01', null, 'https://www.canada.ca/en/revenue-agency/services/tax/businesses/topics/completing-slips-summaries/financial-slips-summaries/rrsp-contribution-receipt-return/contribution-year.html')
on conflict (code, effective_from) do update set
  country_code = excluded.country_code,
  kind = excluded.kind,
  "group" = excluded."group",
  limit_minor = excluded.limit_minor,
  currency = excluded.currency,
  condition = excluded.condition,
  attribution = excluded.attribution,
  effective_to = excluded.effective_to,
  source_url = excluded.source_url
where (tax_rules.country_code, tax_rules.kind, tax_rules."group", tax_rules.limit_minor, tax_rules.currency, tax_rules.condition, tax_rules.attribution, tax_rules.effective_to, tax_rules.source_url)
  is distinct from (excluded.country_code, excluded.kind, excluded."group", excluded.limit_minor, excluded.currency, excluded.condition, excluded.attribution, excluded.effective_to, excluded.source_url);

insert into public.country_profiles (code, currency_default, locale_default, timezone_default, tax_year_start) values
  ('DE', 'EUR', 'de-DE', 'Europe/Berlin', '{"month":1,"day":1}')
on conflict (code) do update set
  currency_default = excluded.currency_default,
  locale_default = excluded.locale_default,
  timezone_default = excluded.timezone_default,
  tax_year_start = excluded.tax_year_start
where (country_profiles.currency_default, country_profiles.locale_default, country_profiles.timezone_default, country_profiles.tax_year_start)
  is distinct from (excluded.currency_default, excluded.locale_default, excluded.timezone_default, excluded.tax_year_start);

insert into public.account_kind_labels (country_code, kind, labels) values
  ('DE', 'checking', '{"en-GB":"Current account"}'),
  ('DE', 'savings', '{"en-GB":"Savings account"}'),
  ('DE', 'credit_card', '{"en-GB":"Credit card"}'),
  ('DE', 'loan', '{"en-GB":"Loan"}'),
  ('DE', 'mortgage', '{"en-GB":"Mortgage"}'),
  ('DE', 'investment', '{"en-GB":"Investment account"}'),
  ('DE', 'crypto', '{"en-GB":"Crypto"}'),
  ('DE', 'ewallet', '{"en-GB":"E-wallet"}'),
  ('DE', 'cash', '{"en-GB":"Cash"}'),
  ('DE', 'property', '{"en-GB":"Property"}'),
  ('DE', 'vehicle', '{"en-GB":"Vehicle"}'),
  ('DE', 'pension', '{"en-GB":"Pension"}'),
  ('DE', 'other', '{"en-GB":"Other"}')
on conflict (country_code, kind) do update set
  labels = excluded.labels
where (account_kind_labels.labels)
  is distinct from (excluded.labels);

insert into public.account_wrappers (code, country_code, kind, net_worth_group, liquidity, tax, allowance_group, available_from, available_to, provider_subtypes, labels) values
  ('de.riester', 'DE', 'pension', 'pension', 'locked', '{"in":"pre_tax","growth":"deferred","out":"taxable"}', null, null, '2027-01-01', '{}', '{"en-GB":"Riester pension"}'),
  ('de.altersvorsorgedepot', 'DE', 'pension', 'pension', 'locked', '{"in":"pre_tax","growth":"deferred","out":"taxable"}', null, '2027-01-01', null, '{}', '{"en-GB":"Altersvorsorgedepot (pension investment account)"}')
on conflict (code) do update set
  country_code = excluded.country_code,
  kind = excluded.kind,
  net_worth_group = excluded.net_worth_group,
  liquidity = excluded.liquidity,
  tax = excluded.tax,
  allowance_group = excluded.allowance_group,
  available_from = excluded.available_from,
  available_to = excluded.available_to,
  provider_subtypes = excluded.provider_subtypes,
  labels = excluded.labels
where (account_wrappers.country_code, account_wrappers.kind, account_wrappers.net_worth_group, account_wrappers.liquidity, account_wrappers.tax, account_wrappers.allowance_group, account_wrappers.available_from, account_wrappers.available_to, account_wrappers.provider_subtypes, account_wrappers.labels)
  is distinct from (excluded.country_code, excluded.kind, excluded.net_worth_group, excluded.liquidity, excluded.tax, excluded.allowance_group, excluded.available_from, excluded.available_to, excluded.provider_subtypes, excluded.labels);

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

insert into public.country_profiles (code, currency_default, locale_default, timezone_default, tax_year_start) values
  ('FR', 'EUR', 'fr-FR', 'Europe/Paris', '{"month":1,"day":1}')
on conflict (code) do update set
  currency_default = excluded.currency_default,
  locale_default = excluded.locale_default,
  timezone_default = excluded.timezone_default,
  tax_year_start = excluded.tax_year_start
where (country_profiles.currency_default, country_profiles.locale_default, country_profiles.timezone_default, country_profiles.tax_year_start)
  is distinct from (excluded.currency_default, excluded.locale_default, excluded.timezone_default, excluded.tax_year_start);

insert into public.account_kind_labels (country_code, kind, labels) values
  ('FR', 'checking', '{"en-GB":"Current account"}'),
  ('FR', 'savings', '{"en-GB":"Savings account"}'),
  ('FR', 'credit_card', '{"en-GB":"Credit card"}'),
  ('FR', 'loan', '{"en-GB":"Loan"}'),
  ('FR', 'mortgage', '{"en-GB":"Mortgage"}'),
  ('FR', 'investment', '{"en-GB":"Investment account"}'),
  ('FR', 'crypto', '{"en-GB":"Crypto"}'),
  ('FR', 'ewallet', '{"en-GB":"E-wallet"}'),
  ('FR', 'cash', '{"en-GB":"Cash"}'),
  ('FR', 'property', '{"en-GB":"Property"}'),
  ('FR', 'vehicle', '{"en-GB":"Vehicle"}'),
  ('FR', 'pension', '{"en-GB":"Pension"}'),
  ('FR', 'other', '{"en-GB":"Other"}')
on conflict (country_code, kind) do update set
  labels = excluded.labels
where (account_kind_labels.labels)
  is distinct from (excluded.labels);

insert into public.account_wrappers (code, country_code, kind, net_worth_group, liquidity, tax, allowance_group, available_from, available_to, provider_subtypes, labels) values
  ('fr.livret-a', 'FR', 'savings', 'cash', 'instant', '{"growth":"exempt"}', null, null, null, '{}', '{"en-GB":"Livret A"}'),
  ('fr.pea', 'FR', 'investment', 'investment', 'locked', '{"growth":"deferred","out":"taxable"}', null, null, null, '{}', '{"en-GB":"PEA (share savings plan)"}')
on conflict (code) do update set
  country_code = excluded.country_code,
  kind = excluded.kind,
  net_worth_group = excluded.net_worth_group,
  liquidity = excluded.liquidity,
  tax = excluded.tax,
  allowance_group = excluded.allowance_group,
  available_from = excluded.available_from,
  available_to = excluded.available_to,
  provider_subtypes = excluded.provider_subtypes,
  labels = excluded.labels
where (account_wrappers.country_code, account_wrappers.kind, account_wrappers.net_worth_group, account_wrappers.liquidity, account_wrappers.tax, account_wrappers.allowance_group, account_wrappers.available_from, account_wrappers.available_to, account_wrappers.provider_subtypes, account_wrappers.labels)
  is distinct from (excluded.country_code, excluded.kind, excluded.net_worth_group, excluded.liquidity, excluded.tax, excluded.allowance_group, excluded.available_from, excluded.available_to, excluded.provider_subtypes, excluded.labels);

insert into public.country_profiles (code, currency_default, locale_default, timezone_default, tax_year_start) values
  ('GB', 'GBP', 'en-GB', 'Europe/London', '{"month":4,"day":6}')
on conflict (code) do update set
  currency_default = excluded.currency_default,
  locale_default = excluded.locale_default,
  timezone_default = excluded.timezone_default,
  tax_year_start = excluded.tax_year_start
where (country_profiles.currency_default, country_profiles.locale_default, country_profiles.timezone_default, country_profiles.tax_year_start)
  is distinct from (excluded.currency_default, excluded.locale_default, excluded.timezone_default, excluded.tax_year_start);

insert into public.account_kind_labels (country_code, kind, labels) values
  ('GB', 'checking', '{"en-GB":"Current account"}'),
  ('GB', 'savings', '{"en-GB":"Savings account"}'),
  ('GB', 'credit_card', '{"en-GB":"Credit card"}'),
  ('GB', 'loan', '{"en-GB":"Loan"}'),
  ('GB', 'mortgage', '{"en-GB":"Mortgage"}'),
  ('GB', 'investment', '{"en-GB":"Investment account"}'),
  ('GB', 'crypto', '{"en-GB":"Crypto"}'),
  ('GB', 'ewallet', '{"en-GB":"E-wallet"}'),
  ('GB', 'cash', '{"en-GB":"Cash"}'),
  ('GB', 'property', '{"en-GB":"Property"}'),
  ('GB', 'vehicle', '{"en-GB":"Vehicle"}'),
  ('GB', 'pension', '{"en-GB":"Pension"}'),
  ('GB', 'other', '{"en-GB":"Other"}')
on conflict (country_code, kind) do update set
  labels = excluded.labels
where (account_kind_labels.labels)
  is distinct from (excluded.labels);

insert into public.account_wrappers (code, country_code, kind, net_worth_group, liquidity, tax, allowance_group, available_from, available_to, provider_subtypes, labels) values
  ('gb.isa.cash', 'GB', 'savings', 'cash', 'instant', '{"growth":"exempt"}', 'gb.isa', null, null, '{"plaid":["cash isa"]}', '{"en-GB":"Cash ISA"}'),
  ('gb.isa.stocks', 'GB', 'investment', 'investment', 'instant', '{"growth":"exempt"}', 'gb.isa', null, null, '{"plaid":["isa"]}', '{"en-GB":"Stocks and shares ISA"}'),
  ('gb.isa.lifetime', 'GB', 'investment', 'investment', 'locked', '{"growth":"exempt"}', 'gb.isa', null, null, '{}', '{"en-GB":"Lifetime ISA"}'),
  ('gb.sipp', 'GB', 'pension', 'pension', 'locked', '{"in":"pre_tax","growth":"deferred","out":"taxable"}', null, null, null, '{"plaid":["sipp"]}', '{"en-GB":"Self-invested personal pension (SIPP)"}')
on conflict (code) do update set
  country_code = excluded.country_code,
  kind = excluded.kind,
  net_worth_group = excluded.net_worth_group,
  liquidity = excluded.liquidity,
  tax = excluded.tax,
  allowance_group = excluded.allowance_group,
  available_from = excluded.available_from,
  available_to = excluded.available_to,
  provider_subtypes = excluded.provider_subtypes,
  labels = excluded.labels
where (account_wrappers.country_code, account_wrappers.kind, account_wrappers.net_worth_group, account_wrappers.liquidity, account_wrappers.tax, account_wrappers.allowance_group, account_wrappers.available_from, account_wrappers.available_to, account_wrappers.provider_subtypes, account_wrappers.labels)
  is distinct from (excluded.country_code, excluded.kind, excluded.net_worth_group, excluded.liquidity, excluded.tax, excluded.allowance_group, excluded.available_from, excluded.available_to, excluded.provider_subtypes, excluded.labels);

insert into public.tax_rules (code, country_code, kind, "group", limit_minor, currency, condition, attribution, effective_from, effective_to, source_url) values
  ('gb.isa', 'GB', 'allowance', 'gb.isa', 2000000, 'GBP', '{}', null, '2026-04-06', null, 'https://www.gov.uk/individual-savings-accounts'),
  ('gb.isa.lifetime', 'GB', 'allowance', 'gb.isa', 400000, 'GBP', '{"wrapper_codes":["gb.isa.lifetime"]}', null, '2026-04-06', null, 'https://www.gov.uk/lifetime-isa')
on conflict (code, effective_from) do update set
  country_code = excluded.country_code,
  kind = excluded.kind,
  "group" = excluded."group",
  limit_minor = excluded.limit_minor,
  currency = excluded.currency,
  condition = excluded.condition,
  attribution = excluded.attribution,
  effective_to = excluded.effective_to,
  source_url = excluded.source_url
where (tax_rules.country_code, tax_rules.kind, tax_rules."group", tax_rules.limit_minor, tax_rules.currency, tax_rules.condition, tax_rules.attribution, tax_rules.effective_to, tax_rules.source_url)
  is distinct from (excluded.country_code, excluded.kind, excluded."group", excluded.limit_minor, excluded.currency, excluded.condition, excluded.attribution, excluded.effective_to, excluded.source_url);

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

insert into public.country_profiles (code, currency_default, locale_default, timezone_default, tax_year_start) values
  ('US', 'USD', 'en-US', 'America/New_York', '{"month":1,"day":1}')
on conflict (code) do update set
  currency_default = excluded.currency_default,
  locale_default = excluded.locale_default,
  timezone_default = excluded.timezone_default,
  tax_year_start = excluded.tax_year_start
where (country_profiles.currency_default, country_profiles.locale_default, country_profiles.timezone_default, country_profiles.tax_year_start)
  is distinct from (excluded.currency_default, excluded.locale_default, excluded.timezone_default, excluded.tax_year_start);

insert into public.account_kind_labels (country_code, kind, labels) values
  ('US', 'checking', '{"en-GB":"Checking account"}'),
  ('US', 'savings', '{"en-GB":"Savings account"}'),
  ('US', 'credit_card', '{"en-GB":"Credit card"}'),
  ('US', 'loan', '{"en-GB":"Loan"}'),
  ('US', 'mortgage', '{"en-GB":"Mortgage"}'),
  ('US', 'investment', '{"en-GB":"Investment account"}'),
  ('US', 'crypto', '{"en-GB":"Crypto"}'),
  ('US', 'ewallet', '{"en-GB":"E-wallet"}'),
  ('US', 'cash', '{"en-GB":"Cash"}'),
  ('US', 'property', '{"en-GB":"Property"}'),
  ('US', 'vehicle', '{"en-GB":"Vehicle"}'),
  ('US', 'pension', '{"en-GB":"Retirement account"}'),
  ('US', 'other', '{"en-GB":"Other"}')
on conflict (country_code, kind) do update set
  labels = excluded.labels
where (account_kind_labels.labels)
  is distinct from (excluded.labels);

insert into public.account_wrappers (code, country_code, kind, net_worth_group, liquidity, tax, allowance_group, available_from, available_to, provider_subtypes, labels) values
  ('us.401k', 'US', 'pension', 'pension', 'locked', '{"in":"pre_tax","growth":"deferred","out":"taxable"}', null, null, null, '{"plaid":["401k"]}', '{"en-GB":"401(k)"}'),
  ('us.ira', 'US', 'pension', 'pension', 'locked', '{"growth":"deferred","out":"taxable"}', 'us.ira', null, null, '{"plaid":["ira"]}', '{"en-GB":"Traditional IRA"}'),
  ('us.ira.roth', 'US', 'pension', 'pension', 'locked', '{"in":"post_tax","growth":"exempt","out":"exempt"}', 'us.ira', null, null, '{"plaid":["roth"]}', '{"en-GB":"Roth IRA"}')
on conflict (code) do update set
  country_code = excluded.country_code,
  kind = excluded.kind,
  net_worth_group = excluded.net_worth_group,
  liquidity = excluded.liquidity,
  tax = excluded.tax,
  allowance_group = excluded.allowance_group,
  available_from = excluded.available_from,
  available_to = excluded.available_to,
  provider_subtypes = excluded.provider_subtypes,
  labels = excluded.labels
where (account_wrappers.country_code, account_wrappers.kind, account_wrappers.net_worth_group, account_wrappers.liquidity, account_wrappers.tax, account_wrappers.allowance_group, account_wrappers.available_from, account_wrappers.available_to, account_wrappers.provider_subtypes, account_wrappers.labels)
  is distinct from (excluded.country_code, excluded.kind, excluded.net_worth_group, excluded.liquidity, excluded.tax, excluded.allowance_group, excluded.available_from, excluded.available_to, excluded.provider_subtypes, excluded.labels);

insert into public.tax_rules (code, country_code, kind, "group", limit_minor, currency, condition, attribution, effective_from, effective_to, source_url) values
  ('us.ira.under-50', 'US', 'allowance', 'us.ira', 750000, 'USD', '{"age_lt":50}', null, '2026-01-01', null, 'https://www.irs.gov/retirement-plans/plan-participant-employee/retirement-topics-ira-contribution-limits'),
  ('us.ira.50-plus', 'US', 'allowance', 'us.ira', 860000, 'USD', '{"age_gte":50}', null, '2026-01-01', null, 'https://www.irs.gov/retirement-plans/plan-participant-employee/retirement-topics-ira-contribution-limits'),
  ('us.ira.window', 'US', 'attribution', 'us.ira', null, null, '{}', '"return_due_date_excl_extensions"', '2025-01-01', null, 'https://www.irs.gov/publications/p590a')
on conflict (code, effective_from) do update set
  country_code = excluded.country_code,
  kind = excluded.kind,
  "group" = excluded."group",
  limit_minor = excluded.limit_minor,
  currency = excluded.currency,
  condition = excluded.condition,
  attribution = excluded.attribution,
  effective_to = excluded.effective_to,
  source_url = excluded.source_url
where (tax_rules.country_code, tax_rules.kind, tax_rules."group", tax_rules.limit_minor, tax_rules.currency, tax_rules.condition, tax_rules.attribution, tax_rules.effective_to, tax_rules.source_url)
  is distinct from (excluded.country_code, excluded.kind, excluded."group", excluded.limit_minor, excluded.currency, excluded.condition, excluded.attribution, excluded.effective_to, excluded.source_url);
