-- stack lane: ops
-- Context: Access · Block: B07/S3 · Band: 90–99 · Hand-written from schemas/92_space_created.sql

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
    jsonb_build_object('inboxSlug', new.inbox_slug), new.id::text, new.id::text
  );
  return null;
end;
$$;

comment on function private.spaces_created_activity() is
  'AFTER INSERT FOR EACH ROW on public.spaces: writes the space_created audit-band Activity of space.created in the sign-up transaction, as the system because no principal is verified at sign-up, keyed and correlated by the Space id (ADR 0019 D1; DS-87).';

revoke all on function private.spaces_created_activity() from public;

create trigger spaces_created_activity
  after insert on public.spaces
  for each row execute function private.spaces_created_activity();
