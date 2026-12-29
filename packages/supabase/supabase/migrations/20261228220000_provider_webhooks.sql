-- stack lane: ops
-- Context: Connections · Block: B13/S4 · Band: 20–24 · Hand-written from schemas/22_provider_webhooks.sql
create table private.provider_webhooks (
  provider text not null check (provider in ('saltedge', 'plaid', 'resend')),
  event_type text not null,
  subject_ref text,
  payload jsonb not null,
  received_at timestamptz not null default now(),
  idempotency_key text primary key
);

comment on table private.provider_webhooks is
  'Verified callbacks for processing and replay. retention: {"rules":[{"keep":"P90D","from":"received_at","action":"delete"}],"export":false}';
comment on column private.provider_webhooks.provider is
  'who sent the callback; it picks the verifier and the processor';
comment on column private.provider_webhooks.event_type is
  'the type of the callback as its sender names it; the sender''s adapter reads it to give the signal that processing acts on';
comment on column private.provider_webhooks.subject_ref is
  'the reference the sender gives what the callback is about — the Provider reference of a Connection, or the Inbox slug of an inbound email — by which processing finds its Connection or Inbox and erasure finds the rows of a Space; null for a callback about neither';
comment on column private.provider_webhooks.payload is
  'the body as received and verified, stored as parsed JSON, kept for processing and replay';
comment on column private.provider_webhooks.received_at is
  'when the callback arrived; its retention counts from it';
comment on column private.provider_webhooks.idempotency_key is
  'makes a repeated callback a no-op; the key by which processing and replay address the row';

alter table private.provider_webhooks enable row level security;
alter table private.provider_webhooks force row level security;

revoke all on table private.provider_webhooks from public, anon, authenticated, sumdoor_api, sumdoor_jobs, sumdoor_service;
grant select, insert on table private.provider_webhooks to sumdoor_service;
