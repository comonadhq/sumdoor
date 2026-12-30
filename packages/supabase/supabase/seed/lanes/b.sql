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

-- Context: Ledger · Block: B21/S3 · Band: 45–49
insert into public.accounts (id, space_id, name, kind, classification, currency, manual, history_complete_from)
select f.account_id, s.id, 'Statement overlap', 'checking', 'asset', s.base_currency, true, '2025-11-01'
from (values
  ('00000000-0000-4000-8000-000000000001'::uuid, '00000000-0000-4000-8b21-000000000001'::uuid),
  ('00000000-0000-4000-8000-000000000002'::uuid, '00000000-0000-4000-8b21-000000000002'::uuid)
) f(owner_id, account_id) join public.spaces s on s.owner_id = f.owner_id
on conflict do nothing;

insert into public.transactions (id, space_id, account_id, currency, amount_minor, status, booked_date,
  authorized_date, raw_description, manual, base_amount_minor, base_currency, fx_rate, fx_rate_date, fingerprint)
select ('00000000-0000-4000-8b21-' || lpad(f.n::text, 12, '0'))::uuid,
  a.space_id, a.id, a.currency, f.amount, 'posted', f.booked, f.authorized, f.memo, true,
  f.amount, a.currency, 1, f.authorized,
  encode(sha256(convert_to(concat_ws(chr(31), a.id, f.amount, a.currency, lower(f.memo)), 'UTF8')), 'hex')
from (values
  (11, 1, -100, date '2026-01-15', date '2026-01-12', 'AB'),
  (12, 1, -100, date '2026-01-18', date '2026-01-18', 'AB'),
  (13, 1, -200, date '2026-01-18', date '2026-01-18', 'AB'),
  (14, 1, -200, date '2026-01-21', date '2026-01-20', 'AB X'),
  (21, 2, -100, date '2026-01-15', date '2026-01-12', 'AB'),
  (22, 2, -100, date '2026-01-18', date '2026-01-18', 'AB')
) f(n, account_no, amount, booked, authorized, memo)
join public.accounts a on a.id = ('00000000-0000-4000-8b21-' || lpad(f.account_no::text, 12, '0'))::uuid
on conflict do nothing;

-- Context: Notifications & Audit · Block: B16b/S3 · Band: 85–89
insert into public.activities
  (id, space_id, user_id, type, band, priority, actor_kind, door, status, group_id, dedup_key, correlation_id, created_at)
select f.id, s.id, s.owner_id, f.kind, 'notify', f.priority, 'system', 'job', f.status,
  f.group_id, f.id::text, f.id::text, f.created_at
from (values
  ('00000000-0000-4000-8b16-000000000301'::uuid, 'import_completed', 3, 'unread', 'statement', '2026-10-30 09:00:00+00'::timestamptz),
  ('00000000-0000-4000-8b16-000000000302'::uuid, 'duplicate_found', 3, 'unread', 'statement', '2026-10-30 09:01:00+00'::timestamptz),
  ('00000000-0000-4000-8b16-000000000303'::uuid, 'export_completed', 2, 'read', 'export', '2026-10-27 15:00:00+00'::timestamptz)
) f(id,kind,priority,status,group_id,created_at)
join public.spaces s on s.owner_id = '00000000-0000-4000-8000-000000000001'
on conflict do nothing;
