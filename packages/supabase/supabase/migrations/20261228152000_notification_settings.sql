-- stack lane: b
-- Context: Notifications & Audit · Block: B16b/S1 · Band: 85–89 · Hand-written from schemas/87_notification_settings.sql
create table public.notification_settings (
  space_id uuid not null references public.spaces (id) on delete cascade,
  type text not null check (type ~ '\S'),
  channel text not null check (channel in ('email', 'push')),
  enabled boolean not null,
  primary key (space_id, type, channel)
);

comment on table public.notification_settings is
  'Sparse overrides of the Notification matrix (ADR 0019 D4). retention: {"rules":[{"keep":"space_life","action":"delete"}],"export":true}';
comment on column public.notification_settings.space_id is 'the owner Space for RLS and erasure';
comment on column public.notification_settings.type is 'selects the notice';
comment on column public.notification_settings.channel is 'selects email or push';
comment on column public.notification_settings.enabled is 'records the User''s override';

alter table public.notification_settings enable row level security;
alter table public.notification_settings force row level security;

create policy notification_settings_own on public.notification_settings
  for all to authenticated
  using (space_id in (select private.space_ids_for_user()))
  with check (space_id in (select private.space_ids_for_user()));

revoke all on table public.notification_settings from public, anon, authenticated, sumdoor_api, sumdoor_jobs, sumdoor_service;
grant select, insert, update, delete on table public.notification_settings to authenticated, sumdoor_service;
grant select on table public.notification_settings to sumdoor_jobs;
