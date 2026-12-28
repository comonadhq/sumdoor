-- stack lane: a
-- Context: Notifications & Audit · Block: B09/S6 · Band: 85–89 · Hand-written from schemas/86_activity_undo_receipts.sql
create table public.activity_undo_receipts (
  space_id uuid not null,
  activity_id uuid not null,
  primary key (space_id, activity_id),
  foreign key (space_id, activity_id) references public.activities (space_id, id) on delete cascade
);

comment on table public.activity_undo_receipts is
  'One receipt per Activity whose inverse committed, independent of audit delivery. retention: {"rules":[{"keep":"space_life","action":"delete"}],"export":true}';
comment on column public.activity_undo_receipts.space_id is 'the receipt''s RLS owner';
comment on column public.activity_undo_receipts.activity_id is 'the Activity whose database inverse committed';

alter table public.activity_undo_receipts enable row level security;
alter table public.activity_undo_receipts force row level security;

create policy activity_undo_receipts_select_own on public.activity_undo_receipts
  for select to authenticated
  using (space_id in (select private.space_ids_for_user()));
create policy activity_undo_receipts_insert_own on public.activity_undo_receipts
  for insert to authenticated
  with check (space_id in (select private.space_ids_for_user()));

revoke all on table public.activity_undo_receipts from public, anon, authenticated, sumdoor_api, sumdoor_jobs, sumdoor_service;
grant select, insert on table public.activity_undo_receipts to authenticated;
grant select on table public.activity_undo_receipts to sumdoor_service;
