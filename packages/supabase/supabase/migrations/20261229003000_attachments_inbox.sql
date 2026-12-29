-- stack lane: c
-- Context: Ledger · Block: B19/S1 · Band: 10–17 · Hand-written from schemas/17_attachments_inbox.sql

alter table public.attachments add column inbox_item_id uuid;

comment on column public.attachments.inbox_item_id is 'the Inbox item behind a confirmed Attachment';
