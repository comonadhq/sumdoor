-- stack lane: b
-- Context: Notifications & Audit · Block: B16b/S1 · Band: 85–89 · Hand-written from schemas/88_notification_deliveries.sql
create table public.notification_deliveries (
  id uuid primary key default gen_random_uuid(),
  space_id uuid not null references public.spaces (id) on delete cascade,
  activity_id uuid,
  channel text not null check (channel in ('email', 'push')),
  combine_key text check (combine_key ~ '\S'),
  combined_into_id uuid,
  status text not null check (status in ('pending', 'held', 'sending', 'combined', 'sent', 'skipped', 'failed')),
  reason text check (reason in ('quiet_hours', 'combine_wait', 'setting_off', 'paused', 'cap', 'resolved',
    'suppressed', 'no_device', 'push_gone', 'idempotency_conflict', 'stale', 'provider_4xx', 'provider_5xx')),
  detail text not null default 'minimal' check (detail in ('minimal', 'full')),
  scheduled_for timestamptz not null default now(),
  attempts integer not null default 0 check (attempts >= 0),
  first_attempt_at timestamptz,
  provider_message_id text,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  unique (activity_id, channel),
  foreign key (space_id, activity_id) references public.activities (space_id, id) on delete set null (activity_id),
  unique (space_id, channel, id),
  foreign key (space_id, channel, combined_into_id)
    references public.notification_deliveries (space_id, channel, id) on delete set null (combined_into_id),
  check (combined_into_id is null or (status = 'combined' and combined_into_id <> id)),
  check (status not in ('pending', 'held', 'sending') or activity_id is not null),
  check ((status in ('pending', 'held', 'sending')) = (finished_at is null))
);

create unique index notification_deliveries_open_idx on public.notification_deliveries (space_id, channel, combine_key)
  where combine_key is not null and status in ('pending', 'held');
create index notification_deliveries_due_idx on public.notification_deliveries (scheduled_for)
  where status in ('pending', 'held');

comment on table public.notification_deliveries is
  'Outbox for notification delivery and retries (ADR 0019 D5). retention: {"rules":[{"keep":"P90D","from":"finished_at","where":{"status":["combined","sent","skipped","failed"]},"action":"delete"}],"export":false}';
comment on column public.notification_deliveries.id is 'identifies the delivery for retries';
comment on column public.notification_deliveries.space_id is 'the owner Space for RLS and erasure';
comment on column public.notification_deliveries.activity_id is 'identifies the source notice until it expires';
comment on column public.notification_deliveries.channel is 'selects the transport';
comment on column public.notification_deliveries.combine_key is 'identifies an open group';
comment on column public.notification_deliveries.combined_into_id is 'points to the leader in the same Space and channel';
comment on column public.notification_deliveries.status is 'records progress';
comment on column public.notification_deliveries.reason is 'explains a hold or outcome';
comment on column public.notification_deliveries.detail is 'fixes the email detail level for retries';
comment on column public.notification_deliveries.scheduled_for is 'sets the release time';
comment on column public.notification_deliveries.attempts is 'counts tries';
comment on column public.notification_deliveries.first_attempt_at is 'starts the retry window';
comment on column public.notification_deliveries.provider_message_id is 'links delivery events';
comment on column public.notification_deliveries.sent_at is 'records acceptance';
comment on column public.notification_deliveries.created_at is 'records enqueue time';
comment on column public.notification_deliveries.finished_at is 'starts terminal retention';

alter table public.notification_deliveries enable row level security;
alter table public.notification_deliveries force row level security;

revoke all on table public.notification_deliveries from public, anon, authenticated, sumdoor_api, sumdoor_jobs, sumdoor_service;
grant select on table public.notification_deliveries to sumdoor_jobs;
grant select, insert, update on table public.notification_deliveries to sumdoor_service;

create function private.enqueue_deliveries(
  p_space_id uuid, p_activity_id uuid, p_channel text, p_combine_key text,
  p_status text, p_reason text, p_scheduled_for timestamptz, p_detail text
) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  caller name := coalesce(nullif(current_setting('role', true), 'none'), session_user);
  leader uuid;
begin
  if (caller not in ('sumdoor_service', 'sumdoor_jobs', 'postgres') and not exists (
    select 1 from private.space_ids_for_user() s where s = p_space_id
  )) or not exists (
    select 1 from public.activities a join public.spaces s on (s.id = a.space_id and s.owner_id = a.user_id)
    where a.space_id = p_space_id and a.id = p_activity_id and a.band = 'notify'
  ) then
    raise exception 'Notice is not accessible' using errcode = '42501';
  end if;
  if p_status is null or p_status not in ('pending', 'held') then
    raise exception 'Expected an open delivery' using errcode = '23514';
  end if;

  loop
    insert into public.notification_deliveries
      (space_id, activity_id, channel, combine_key, status, reason, scheduled_for, detail)
    values (p_space_id, p_activity_id, p_channel, p_combine_key, p_status, p_reason, p_scheduled_for, p_detail)
    on conflict (space_id, channel, combine_key)
      where combine_key is not null and status in ('pending', 'held') do nothing;
    if found then return; end if;

    -- A claim can freeze the group between the conflict and this lock. Elect again if it did.
    select d.id into leader from public.notification_deliveries d
      where d.space_id = p_space_id and d.channel = p_channel and d.combine_key = p_combine_key
        and d.status in ('pending', 'held') for update;
    exit when found;
  end loop;

  insert into public.notification_deliveries
    (space_id, activity_id, channel, combine_key, combined_into_id, status, scheduled_for, detail, finished_at)
  values (p_space_id, p_activity_id, p_channel, p_combine_key, leader, 'combined', p_scheduled_for, p_detail, now());
end;
$$;

revoke all on function private.enqueue_deliveries(uuid, uuid, text, text, text, text, timestamptz, text) from public;
grant execute on function private.enqueue_deliveries(uuid, uuid, text, text, text, text, timestamptz, text)
  to authenticated, sumdoor_service, sumdoor_jobs;

create function private.user_email(space_id uuid) returns text
language sql stable security definer set search_path = ''
as $$
  select u.email from public.spaces s join public.users u on (u.id = s.owner_id) where s.id = $1
$$;

revoke all on function private.user_email(uuid) from public;
grant execute on function private.user_email(uuid) to sumdoor_service;
