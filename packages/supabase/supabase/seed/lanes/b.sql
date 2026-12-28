-- Context: Ledger · Block: B11/S3 · Band: 18–19
do $import$
declare
  owner_space uuid;
  target constant uuid := '00000000-0000-4000-8b11-000000000001';
  batch constant uuid := '00000000-0000-4000-8b11-000000000002';
begin
  select id into strict owner_space from public.spaces
    where owner_id = '00000000-0000-4000-8000-000000000001';
  insert into public.accounts (id, space_id, name, kind, classification, currency, manual, history_complete_from)
    values (target, owner_space, 'Statement account', 'checking', 'asset', 'EUR', false, '2025-11-01')
    on conflict do nothing;
  insert into public.import_batches (id, space_id, account_id, source, file_sha256, signage, row_count, status, created_at, mapping)
    values (batch, owner_space, target, 'csv',
      encode(sha256(convert_to(E'Day,Text,Amount\n2025-11-01,Studio,40.00\n2025-11-02,Tram,-2.40\n','UTF8')), 'hex'),
      'outflow_negative', 2, 'completed', '2025-11-03 12:00:00+00',
      '{"date":"Day","description":"Text","amount":"Amount","currency_code":"EUR","date_format":"ymd","decimal_separator":"point","header_line":1,"delimiter":"comma","encoding":"utf-8"}')
    on conflict do nothing;
  insert into public.transactions (id, space_id, account_id, import_batch_id, currency, booked_date, status, amount_minor, raw_description, flow_type)
    values
      ('00000000-0000-4000-8b11-000000000003', owner_space, target, batch, 'EUR', '2025-11-01', 'posted', 4000, 'Studio', 'income'),
      ('00000000-0000-4000-8b11-000000000004', owner_space, target, batch, 'EUR', '2025-11-02', 'posted', -240, 'Tram', 'uncategorised')
    on conflict do nothing;
end
$import$;

-- Context: Notifications & Audit · Block: B16b/S1 · Band: 85–89
insert into public.notification_settings (space_id, type, channel, enabled)
select s.id, 'base_currency_recomputed', f.channel, true
from (values
  ('00000000-0000-4000-8000-000000000001'::uuid, 'push'),
  ('00000000-0000-4000-8000-000000000002'::uuid, 'email')
) f(owner_id, channel) join public.spaces s on s.owner_id = f.owner_id
on conflict do nothing;

insert into public.activities
  (id, space_id, user_id, type, band, priority, actor_kind, door, status, dedup_key, correlation_id, created_at)
select f.id, s.id, s.owner_id, 'base_currency_changed', 'notify', 2, 'system', 'job', 'unread',
  f.id::text, f.id::text, '2026-10-20 12:00:00+00'
from (values
  ('00000000-0000-4000-8b16-000000000101'::uuid, '00000000-0000-4000-8000-000000000001'::uuid),
  ('00000000-0000-4000-8b16-000000000102'::uuid, '00000000-0000-4000-8000-000000000002'::uuid)
) f(id, owner_id) join public.spaces s on s.owner_id = f.owner_id
on conflict do nothing;
