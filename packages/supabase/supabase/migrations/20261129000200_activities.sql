-- stack lane: ops
-- Context: Notifications & Audit · Block: B07/S3 · Band: 85–89 · Hand-written from schemas/85_activities.sql

create table public.activities (
  id uuid not null default gen_random_uuid(),
  space_id uuid not null,
  type text not null,
  band text not null,
  priority smallint not null,
  actor_kind text not null,
  actor_id uuid,
  door text,
  payload jsonb not null default '{}'::jsonb,
  undo jsonb,
  status text,
  group_id text,
  dedup_key text not null,
  correlation_id text not null,
  user_id uuid,
  created_at timestamptz not null default now(),
  constraint activities_pkey primary key (id),
  constraint activities_space_id_id_key unique (space_id, id),
  constraint activities_space_id_fkey foreign key (space_id) references public.spaces (id) on delete cascade,
  constraint activities_user_id_fkey foreign key (user_id) references public.users (id) on delete cascade,
  constraint activities_type_not_blank_check check (type ~ '\S'),
  constraint activities_band_check check (band in ('notify', 'audit')),
  constraint activities_actor_kind_check check (actor_kind in ('user', 'agent', 'platform', 'system')),
  constraint activities_actor_pair_check check (
    (actor_kind in ('user', 'agent') and actor_id is not null)
    or (actor_kind in ('platform', 'system') and actor_id is null)
  ),
  constraint activities_door_check check (door in ('trpc', 'rest', 'mcp', 'cli', 'job', 'chat', 'email')),
  constraint activities_band_status_check check (
    (band = 'notify' and status is not null and status in ('unread', 'read'))
    or (band = 'audit' and status is null)
  ),
  constraint activities_band_user_id_check check (
    (band = 'notify' and user_id is not null)
    or (band = 'audit' and user_id is null)
  ),
  constraint activities_band_priority_check check (
    (band = 'notify' and priority between 1 and 3)
    or (band = 'audit' and priority between 4 and 10)
  ),
  constraint activities_group_id_not_blank_check check (group_id is null or group_id ~ '\S'),
  constraint activities_dedup_key_not_blank_check check (dedup_key ~ '\S'),
  constraint activities_correlation_id_not_blank_check check (correlation_id ~ '\S')
);

create unique index activities_notify_dedup_idx on public.activities (space_id, type, dedup_key) where band = 'notify';
create unique index activities_audit_dedup_idx on public.activities (space_id, type, dedup_key, correlation_id) where band = 'audit';
create index activities_space_created_at_idx on public.activities (space_id, created_at desc);
create index activities_user_id_idx on public.activities (user_id);

comment on table public.activities is
  'User-facing notify-band notices and append-only audit-band history with undo payloads (ADR 0019 D1; ADR 0009 D6; DZ-76). retention: {"rules":[{"keep":"P90D","from":"created_at","where":{"band":["notify"]},"action":"delete"},{"keep":"space_life","where":{"band":["audit"]},"action":"delete"}],"export":true}';
comment on column public.activities.id is
  'the Activity id; deliveries and undo reference it';
comment on column public.activities.space_id is
  'the Space that owns the row; the RLS key';
comment on column public.activities.type is
  'the activity type from the registry, as the Activity column of domain/events.md gives it for the event';
comment on column public.activities.band is
  'notify for a notice the User sees, audit for history with undo';
comment on column public.activities.priority is
  'the rank of the Activity: 1 to 3 on the notify band, 4 to 10 on the audit band';
comment on column public.activities.actor_kind is
  'who caused it: the User, an agent, a Platform Admin shown as Nech, or the system';
comment on column public.activities.actor_id is
  'the User who acted, or for whom an agent acted; null for a Platform Admin action and for the system, so no employee is named on a row a User can read';
comment on column public.activities.door is
  'the way the change came in, as the event''s envelope gives it; null when it gives none';
comment on column public.activities.payload is
  'ids and the values a consumer or the notice text needs; never a provider token or personal data';
comment on column public.activities.undo is
  'the inverse of the change, which the producing context executes to undo it; null when the change cannot be reversed';
comment on column public.activities.status is
  'unread or read, on the notify band';
comment on column public.activities.group_id is
  'the combine group: Activities that share it are shown as one';
comment on column public.activities.dedup_key is
  'the idempotency key of the event; a redelivery with the same key writes nothing';
comment on column public.activities.correlation_id is
  'the id of the request, tool call or run that produced the Activity; it joins the Activities of one command to each other and to their log lines, and tells a redelivery from a repeated command';
comment on column public.activities.user_id is
  'the User the notice is for; null on the audit band';
comment on column public.activities.created_at is
  'when the Activity was recorded; the 90 days of the notify band run from it';

alter table public.activities enable row level security;
alter table public.activities force row level security;

create policy activities_select_own on public.activities
  for select to authenticated
  using (space_id in (select private.space_ids_for_user()));
create policy activities_insert_own on public.activities
  for insert to authenticated
  with check (
    space_id in (select private.space_ids_for_user())
    and actor_kind in ('user', 'agent')
    and exists (
      select 1 from public.spaces s
      where s.id = activities.space_id
        and s.owner_id = activities.actor_id
        and (activities.user_id is null or s.owner_id = activities.user_id)
    )
  );
create policy activities_update_notify_own on public.activities
  for update to authenticated
  using (space_id in (select private.space_ids_for_user()) and band = 'notify')
  with check (space_id in (select private.space_ids_for_user()) and band = 'notify');

revoke all on table public.activities from public, anon;
grant select, insert on table public.activities to authenticated;
grant update (status) on table public.activities to authenticated;
grant select, insert on table public.activities to nech_service, nech_jobs;

create function private.activities_append_only()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_level = 'STATEMENT' then
    raise exception 'public.activities: TRUNCATE is forbidden'
      using errcode = '42501';
  end if;

  if tg_op = 'UPDATE' then
    if old.band = 'audit' then
      raise exception 'public.activities: audit-band rows are append-only and cannot be updated'
        using errcode = '42501';
    end if;
    if new.band is distinct from old.band
       or new.payload is distinct from old.payload
       or new.undo is distinct from old.undo
       or to_jsonb(new) - array['status'] <> to_jsonb(old) - array['status']
    then
      raise exception 'public.activities: only status may be updated on notify-band rows'
        using errcode = '42501';
    end if;
    return new;
  end if;

  if tg_op = 'DELETE' then
    if old.band = 'audit' then
      if exists (select 1 from public.spaces s where s.id = old.space_id) then
        raise exception 'public.activities: audit-band rows cannot be deleted while their Space exists'
          using errcode = '42501';
      end if;
    end if;
    return old;
  end if;

  raise exception 'public.activities: unsupported trigger operation %', tg_op
    using errcode = '42501';
end;
$$;

comment on function private.activities_append_only() is
  'BEFORE UPDATE OR DELETE FOR EACH ROW and BEFORE TRUNCATE FOR EACH STATEMENT on public.activities: enforces append-only audit band (delete allowed only once its Space no longer exists), status-only updates on notify band, and forbids TRUNCATE for every role (42501).';

revoke all on function private.activities_append_only() from public;

create trigger activities_append_only
  before update or delete on public.activities
  for each row execute function private.activities_append_only();

create trigger activities_no_truncate
  before truncate on public.activities
  for each statement execute function private.activities_append_only();

create trigger activities_broadcast
  after insert or update or delete on public.activities
  for each row execute function private.broadcast_space_change();
