-- Context: Access · Block: B07/S3 · Band: 90–99

create function private.spaces_created_activity()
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

revoke all on function private.spaces_created_activity() from public;

create trigger spaces_created_activity
  after insert on public.spaces
  for each row execute function private.spaces_created_activity();
