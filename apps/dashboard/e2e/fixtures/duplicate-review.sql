with account as (
  insert into public.accounts (space_id, name, kind, classification, currency, manual, history_complete_from)
  values ('SPACE_ID', 'Everyday', 'checking', 'asset', 'EUR', true, '2026-10-01')
  returning id, space_id, currency
), examples as (
  select gen_random_uuid() as left_id, gen_random_uuid() as right_id, example.*
  from (values
    (-360, date '2026-10-03', 'Harbour tram', 'Return ticket', 'Tram'),
    (-1825, date '2026-10-09', 'Orchard Press', 'Cookbook', 'Book'),
    (-895, date '2026-10-12', 'Birch Café', 'Lunch', 'Café')
  ) example(amount, day, description, first_note, second_note)
), purchases as (
  insert into public.transactions (id, space_id, account_id, currency, amount_minor, booked_date,
    raw_description, status, manual, notes, locked_fields)
  select purchase.id, account.space_id, account.id, account.currency, amount, day,
    description, 'posted', true, purchase.note, array['notes']
  from account cross join examples cross join lateral (values
    (least(left_id, right_id), first_note), (greatest(left_id, right_id), second_note)
  ) purchase(id, note)
  returning id, space_id, booked_date
)
insert into public.duplicate_candidates (space_id, a_id, b_id, tier, score, evidence, created_at)
select a.space_id, a.id, b.id, 4, 1, '{"sameAmount":true,"daysApart":0,"descriptorSimilarity":1}',
  a.booked_date::timestamp at time zone 'UTC'
from purchases a join purchases b on a.booked_date = b.booked_date and a.id < b.id;
