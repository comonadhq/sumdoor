-- Context: Access · Block: B19 · Band: 90–99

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
