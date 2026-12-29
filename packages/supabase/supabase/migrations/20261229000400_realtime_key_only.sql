-- stack lane: ops
-- Context: Platform (shared kernel) · Block: B19/S1 · Band: 00–09 (spine)

create or replace function private.broadcast_space_change()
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
