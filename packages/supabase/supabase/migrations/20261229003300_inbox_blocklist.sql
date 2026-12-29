-- stack lane: c
-- Context: Inbox & Documents · Block: B19/S1 · Band: 65–69 · Hand-written from schemas/67_inbox_blocklist.sql

create table public.inbox_blocklist (
  id uuid primary key default gen_random_uuid(),
  space_id uuid not null references public.spaces (id) on delete cascade,
  sender_pattern text not null check (sender_pattern = lower(btrim(sender_pattern)) and sender_pattern <> '')
    check (sender_pattern !~ '^\s|\s$'),
  reason text,
  unique (space_id, id),
  unique (space_id, sender_pattern)
);

comment on table public.inbox_blocklist is
  'Senders the owner blocks. retention: {"rules":[{"keep":"space_life","action":"delete"}],"export":true}';
comment on column public.inbox_blocklist.id is 'the sender block id';
comment on column public.inbox_blocklist.space_id is 'the Space that owns the row; the RLS key';
comment on column public.inbox_blocklist.sender_pattern is 'the mail the owner refuses';
comment on column public.inbox_blocklist.reason is 'the reason the owner blocked this sender';

alter table public.inbox_blocklist enable row level security;
alter table public.inbox_blocklist force row level security;
create policy inbox_blocklist_own on public.inbox_blocklist
  for all to authenticated
  using (space_id in (select private.space_ids_for_user()))
  with check (space_id in (select private.space_ids_for_user()));

revoke all on table public.inbox_blocklist from public, anon;
grant select, insert, update, delete on table public.inbox_blocklist to authenticated, sumdoor_service, sumdoor_jobs;

create trigger inbox_blocklist_broadcast after insert or update or delete on public.inbox_blocklist
  for each row execute function private.broadcast_space_change('space_id', 'id');
