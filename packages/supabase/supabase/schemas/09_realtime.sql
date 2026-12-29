-- Context: Platform (shared kernel) · Block: B02/S3 · Band: 00–09 (spine)
-- ADR 0005 D1: each Space table attaches its own trigger for private Broadcast-from-DB.

-- The topic's Space id is read from the column the trigger's first argument names (`space_id` when
-- none is given; `id` for `spaces` itself). A row whose Space id is null (a global row) is not
-- broadcast, and neither is a row whose Space no longer exists: that is the erasure cascade, after
-- which nobody may receive the Space's rows and realtime.messages must not hold them (I27). A
-- trigger argument naming a column the row lacks is a wiring error and raises. SECURITY DEFINER,
-- because none of the three runtime roles that hold a write privilege on `spaces` — authenticated,
-- sumdoor_jobs and sumdoor_service — can broadcast in its own name (measured with the function as
-- SECURITY INVOKER, each role in a fresh session): authenticated holds INSERT on realtime.messages
-- but no policy admits the row, so realtime.send() drops the message with only a warning, and
-- sumdoor_jobs and sumdoor_service hold no USAGE on schema realtime, so their write itself fails with
-- 42501. service_role and the owner postgres hold UPDATE on `spaces` too, and as the invoker their
-- broadcast lands (measured). EXECUTE is granted to no runtime role, because a trigger fires
-- without it.
create function private.broadcast_space_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  space_column text := coalesce(tg_argv[0], 'space_id');
  key_only boolean := tg_argv[1] is not distinct from 'id' or (tg_table_schema = 'public' and tg_table_name = 'attachments');
  row_data jsonb;
  space uuid;
begin
  if tg_nargs > 2 then
    raise exception 'private.broadcast_space_change: expected at most two arguments'
      using errcode = '22023';
  end if;
  if tg_argv[1] is not null and tg_argv[1] <> 'id' then
    raise exception 'private.broadcast_space_change: unsupported mode %', tg_argv[1]
      using errcode = '22023';
  end if;
  if tg_op = 'DELETE' then
    row_data := to_jsonb(old);
  else
    row_data := to_jsonb(new);
  end if;
  if not row_data ? space_column then
    raise exception 'private.broadcast_space_change: %.% has no column %', tg_table_schema, tg_table_name, space_column
      using errcode = '42703';
  end if;
  if key_only and not row_data ? 'id' then
    raise exception 'private.broadcast_space_change: %.% has no column id', tg_table_schema, tg_table_name
      using errcode = '42703';
  end if;
  space := (row_data ->> space_column)::uuid;
  if space is null or not exists (select 1 from public.spaces s where s.id = space) then
    return null;
  end if;
  if key_only then
    perform realtime.send(
      jsonb_build_object(
        'schema', tg_table_schema, 'table', tg_table_name, 'operation', tg_op,
        'record', case when tg_op <> 'DELETE' then jsonb_build_object('id', to_jsonb(new) ->> 'id') end,
        'old_record', case when tg_op <> 'INSERT' then jsonb_build_object('id', to_jsonb(old) ->> 'id') end
      ),
      tg_op, 'space:' || space::text, true
    );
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

comment on function private.broadcast_space_change() is
  'AFTER row trigger on the private topic space:<space id>. The first argument names the Space column (default space_id). The optional second argument ''id'' sends only row IDs, as public.attachments always does. Other modes and extra arguments raise 22023. Never Postgres Changes (D46).';

revoke all on function private.broadcast_space_change() from public;

-- `spaces` broadcasts its updates only: the row is created at sign-up, before any client listens,
-- and deleted only by erasure, which nobody may receive.
create trigger spaces_broadcast
  after update on public.spaces
  for each row execute function private.broadcast_space_change('id');

-- Receiving: an authenticated User reads a broadcast only on the topic of a Space they own. Realtime
-- checks this policy when a client joins a private channel; the topic is compared as text, so a
-- malformed topic is refused rather than raising. No INSERT policy: a client never broadcasts on a
-- Space topic, only the database does.
create policy space_topics_receive_own on realtime.messages
  for select to authenticated
  using (
    extension = 'broadcast'
    and topic in (select 'space:' || s.id::text from private.space_ids_for_user() s (id))
  );

-- Not Realtime: the `updated_at` trigger of private.platform_settings (06_private_platform.sql).
-- util.set_updated_at() is declared in 08_functions.sql, after 06, and 08's migration
-- (20261009100600) runs before the table exists, so neither file can hold the trigger while each
-- migration holds its schema file's statements one for one (supabase-layout.test.ts). This is the
-- first file after both.
create trigger platform_settings_set_updated_at
  before update on private.platform_settings
  for each row execute function util.set_updated_at();
