-- stack lane: ops
-- Context: Access · Block: B19 · Band: 90–99 · Hand-written from schemas/94_inbox_address_reservations.sql

create table private.inbox_address_reservations (
  slug_hash bytea not null,
  constraint inbox_address_reservations_pkey primary key (slug_hash),
  constraint inbox_address_reservations_slug_hash_length_check check (octet_length(slug_hash) = 32)
);

comment on table private.inbox_address_reservations is
  'Permanent Inbox reservations survive rotation and Space erasure (ADR 0031 D1). retention: {"rules":[{"keep":"global","action":"delete"}],"export":false}';
comment on column private.inbox_address_reservations.slug_hash is
  'SHA-256 of the random Inbox slug prevents reuse without storing the address or its owner.';

alter table private.inbox_address_reservations enable row level security;
alter table private.inbox_address_reservations force row level security;
revoke all on table private.inbox_address_reservations
  from public, anon, authenticated, sumdoor_api, sumdoor_service, sumdoor_jobs;

-- The migration transaction drains sign-ups before it reads current and retired slugs.
do $backfill$
begin
  perform set_config('lock_timeout', '5s', true);
  lock table auth.users, public.spaces in share row exclusive mode;
  alter table public.activities disable trigger activities_append_only;
  alter table public.activities disable trigger activities_broadcast;

  insert into private.inbox_address_reservations (slug_hash)
    select extensions.digest(convert_to(inbox_slug, 'UTF8'), 'sha256') from public.spaces
    union
    select extensions.digest(convert_to(payload ->> 'inboxSlug', 'UTF8'), 'sha256')
    from public.activities
    where type = 'space_created' and band = 'audit' and actor_kind = 'system'
      and payload ->> 'inboxSlug' ~ '^[0-9a-hjkmnp-tv-z]{10}$'
    union
    select extensions.digest(convert_to(slug, 'UTF8'), 'sha256')
    from realtime.messages m
    cross join lateral (values (m.payload -> 'record'), (m.payload -> 'old_record')) as versions(data)
    cross join lateral (values (case
      when m.payload ->> 'table' = 'spaces' then data ->> 'inbox_slug'
      when m.payload ->> 'table' = 'activities' and data ->> 'type' = 'space_created'
        then data #>> '{payload,inboxSlug}'
    end)) as addresses(slug)
    where m.private and m.extension = 'broadcast' and m.topic like 'space:%'
      and m.payload ->> 'schema' = 'public' and slug ~ '^[0-9a-hjkmnp-tv-z]{10}$'
    on conflict (slug_hash) do nothing;

  update realtime.messages
  set payload = payload #- '{record,inbox_slug}' #- '{old_record,inbox_slug}'
                        #- '{record,payload,inboxSlug}' #- '{old_record,payload,inboxSlug}'
  where private and extension = 'broadcast' and topic like 'space:%' and payload ->> 'schema' = 'public'
    and (payload ->> 'table' = 'spaces'
         or (payload ->> 'table' = 'activities'
             and (payload #>> '{record,type}' = 'space_created' or payload #>> '{old_record,type}' = 'space_created')));

  update public.activities set payload = '{}'::jsonb
  where type = 'space_created' and band = 'audit' and actor_kind = 'system' and payload ? 'inboxSlug';

  alter table public.activities enable trigger activities_broadcast;
  alter table public.activities enable trigger activities_append_only;
end;
$backfill$;

create function private.allocate_inbox_slug()
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  candidate text;
  candidate_hash bytea;
begin
  for attempt in 1..3 loop
    candidate := util.generate_inbox();
    if candidate is null or candidate !~ '^[0-9a-hjkmnp-tv-z]{10}$' then
      raise exception 'invalid inbox slug' using errcode = '22023';
    end if;
    candidate_hash := extensions.digest(convert_to(candidate, 'UTF8'), 'sha256');
    insert into private.inbox_address_reservations (slug_hash) values (candidate_hash)
      on conflict (slug_hash) do nothing;
    if found then
      return candidate;
    end if;
  end loop;
  raise exception 'could not allocate an unused inbox slug after 3 attempts'
    using errcode = '23505', constraint = 'inbox_address_reservations_pkey';
end;
$$;

comment on function private.allocate_inbox_slug() is
  'Reserves a fresh Inbox slug in the transaction that creates or rotates the address (ADR 0031 D2).';

revoke all on function private.allocate_inbox_slug()
  from public, anon, authenticated, sumdoor_api, sumdoor_service, sumdoor_jobs;

create function private.rotate_inbox_slug(target_space_id uuid)
returns table (inbox_slug text, rotated_at timestamptz)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  prior_rotated_at timestamptz;
  next_slug text;
  next_rotated_at timestamptz;
begin
  select s.inbox_slug_rotated_at into prior_rotated_at
  from public.spaces s where s.id = target_space_id for update;
  if not found then
    return;
  end if;

  next_slug := private.allocate_inbox_slug();
  next_rotated_at := greatest(now(), coalesce(prior_rotated_at + interval '1 microsecond', '-infinity'::timestamptz));
  update public.spaces set inbox_slug = next_slug, inbox_slug_rotated_at = next_rotated_at
  where id = target_space_id;
  return query select next_slug, next_rotated_at;
end;
$$;

comment on function private.rotate_inbox_slug(uuid) is
  'Locks the Space before it reserves and assigns a fresh Inbox slug and advances the event time (ADR 0031 D2).';

revoke all on function private.rotate_inbox_slug(uuid) from public, anon, authenticated, sumdoor_api, sumdoor_jobs;
grant execute on function private.rotate_inbox_slug(uuid) to sumdoor_service;

revoke update on table public.spaces from sumdoor_service;
grant update (
  name, base_currency, home_country, plan, flags, settings, last_active_at
) on table public.spaces to sumdoor_service;

create or replace function private.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  new_space_id uuid := gen_random_uuid();
begin
  insert into public.users (id, email) values (new.id, new.email);
  insert into public.spaces (id, owner_id, inbox_slug)
  values (new_space_id, new.id, private.allocate_inbox_slug());
  return new;
end;
$$;

create or replace function private.spaces_created_activity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.activities (
    space_id, type, band, priority, actor_kind, payload, dedup_key, correlation_id
  ) values (
    new.id, 'space_created', 'audit', 4, 'system',
    '{}'::jsonb, new.id::text, new.id::text
  );
  return null;
end;
$$;

comment on function private.spaces_created_activity() is
  'Records space.created at sign-up with an empty payload. The Space id supplies both keys. No Inbox slug or hash is retained (ADR 0031 D3).';

create or replace function private.broadcast_space_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  space_column text := coalesce(tg_argv[0], 'space_id');
  row_data jsonb;
  space uuid;
begin
  if tg_op = 'DELETE' then
    row_data := to_jsonb(old);
  else
    row_data := to_jsonb(new);
  end if;
  if not row_data ? space_column then
    raise exception 'private.broadcast_space_change: %.% has no column %', tg_table_schema, tg_table_name, space_column
      using errcode = '42703';
  end if;
  space := (row_data ->> space_column)::uuid;
  if space is null or not exists (select 1 from public.spaces s where s.id = space) then
    return null;
  end if;
  if tg_table_schema = 'public' and tg_table_name = 'spaces' then
    if tg_op <> 'DELETE' then new.inbox_slug := null; end if;
    if tg_op <> 'INSERT' then old.inbox_slug := null; end if;
  end if;
  perform realtime.broadcast_changes(
    'space:' || space::text, tg_op, tg_op, tg_table_name, tg_table_schema, new, old
  );
  return null;
end;
$$;
