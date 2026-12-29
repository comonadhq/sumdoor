-- Context: Ledger · Block: B19/S1 · Band: 10–17

alter table public.attachments add column inbox_item_id uuid;

comment on column public.attachments.inbox_item_id is 'the Inbox item behind a confirmed Attachment';
