-- stack lane: b
-- Context: Notifications & Audit · Block: B16b/S2 · Band: 85–89 · Hand-written from schemas/88_notification_deliveries_link_key_version.sql
alter table public.notification_deliveries
  add column link_key_version integer check (link_key_version >= 1);

comment on column public.notification_deliveries.link_key_version is 'fixes the unsubscribe link signing key version for retries';
