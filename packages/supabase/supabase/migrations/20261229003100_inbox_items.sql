-- stack lane: c
-- Context: Inbox & Documents · Block: B19/S1 · Band: 65–69 · Hand-written from schemas/65_inbox_items.sql

create table public.inbox_items (
  id uuid primary key default gen_random_uuid(),
  space_id uuid not null references public.spaces (id) on delete cascade,
  source text not null check (source in ('email', 'upload', 'chat', 'mcp')),
  message_id text,
  sender text,
  subject text,
  auth_verdict jsonb,
  received_at timestamptz not null default now(),
  file_paths text[] not null,
  type text check (type in ('receipt', 'invoice', 'statement', 'other')),
  extracted jsonb,
  line_items jsonb check (jsonb_typeof(line_items) = 'array'),
  amount_minor bigint,
  currency char(3) references public.currencies (code),
  date date,
  due_date date,
  merchant_guess text,
  product_names text,
  status text not null default 'processing'
    check (status in ('processing', 'archived', 'pending', 'suggested', 'matched', 'no_match')),
  unique (space_id, id),
  constraint inbox_items_paths_check check (
    cardinality(file_paths) > 0 and array_ndims(file_paths) = 1 and array_lower(file_paths, 1) = 1
  ),
  constraint inbox_items_classification_check check (
    (type is not null or status = 'processing') and (type <> 'other' or status = 'archived')
  ),
  constraint inbox_items_total_check check ((amount_minor is null) = (currency is null))
);

create unique index inbox_items_original_key on public.inbox_items (space_id, (file_paths[1]));
create index inbox_items_message_idx on public.inbox_items (message_id);
create index inbox_items_currency_idx on public.inbox_items (currency);
create index inbox_items_fts_idx on public.inbox_items
  using gin (util.generate_inbox_fts(merchant_guess, product_names));

comment on table public.inbox_items is
  'One document per original in a Space. retention: {"rules":[{"where":{"type":["other"]},"keep":"P30D","from":"received_at","objects":"file_paths","action":"delete"},{"where":{"type":["receipt","invoice","statement"],"status":["no_match","archived"]},"keep":"P12M","from":"received_at","objects":"file_paths","action":"delete"},{"where":{"status":["processing","pending","suggested","matched"]},"keep":"space_life","objects":"file_paths","action":"delete"}],"export":true}';
comment on column public.inbox_items.id is 'the Inbox item id for matching and replay';
comment on column public.inbox_items.space_id is 'the Space that owns the row; the RLS key';
comment on column public.inbox_items.source is 'the channel through which the document arrived';
comment on column public.inbox_items.message_id is 'the email message that carried this file';
comment on column public.inbox_items.sender is 'the sender for mail filtering';
comment on column public.inbox_items.subject is 'the subject that identifies the mail';
comment on column public.inbox_items.auth_verdict is 'the SPF and DKIM results for the email';
comment on column public.inbox_items.received_at is 'the arrival time for retention and the pending sweep';
comment on column public.inbox_items.file_paths is 'the private original followed by any derivatives';
comment on column public.inbox_items.type is 'the document type after classification';
comment on column public.inbox_items.extracted is 'the validated fields from the document';
comment on column public.inbox_items.line_items is 'the purchases listed in the document';
comment on column public.inbox_items.amount_minor is 'the document total in minor units';
comment on column public.inbox_items.currency is 'the currency of the document total';
comment on column public.inbox_items.date is 'the document date for matching';
comment on column public.inbox_items.due_date is 'the invoice due date for the calendar';
comment on column public.inbox_items.merchant_guess is 'the Merchant hint from Enrichment';
comment on column public.inbox_items.product_names is 'the names from the line items for search';
comment on column public.inbox_items.status is 'the current step in document processing and matching';

create function private.prepare_inbox_item()
returns trigger language plpgsql set search_path = '' as $$
declare
  path text;
begin
  if tg_op = 'UPDATE' and (new.space_id, new.id, new.file_paths[1])
    is distinct from (old.space_id, old.id, old.file_paths[1]) then
    raise exception 'Inbox identity cannot change' using errcode = '23514';
  end if;
  if new.file_paths is not null then
    foreach path in array new.file_paths loop
      if path is null or path !~ '\S' then
        raise exception 'Inbox paths must be nonblank' using errcode = '23514';
      end if;
    end loop;
  end if;
  if jsonb_typeof(new.line_items) = 'array' then
    select string_agg(product ->> 'name', ' ' order by position) into new.product_names
      from jsonb_array_elements(new.line_items) with ordinality as lines(product, position);
  else
    new.product_names := null;
  end if;
  return new;
end;
$$;
revoke all on function private.prepare_inbox_item() from public, anon, authenticated, sumdoor_service, sumdoor_jobs;

create trigger inbox_items_prepare before insert or update on public.inbox_items
  for each row execute function private.prepare_inbox_item();

alter table public.attachments add constraint attachments_inbox_item_fkey
  foreign key (space_id, inbox_item_id) references public.inbox_items (space_id, id);
create index attachments_space_inbox_idx on public.attachments (space_id, inbox_item_id);
create unique index attachments_one_inbox_link on public.attachments (space_id, inbox_item_id)
  where inbox_item_id is not null;

create policy attachments_manual_insert on public.attachments as restrictive
  for insert to authenticated with check (inbox_item_id is null);
create policy attachments_manual_update on public.attachments as restrictive
  for update to authenticated using (inbox_item_id is null) with check (inbox_item_id is null);
create policy attachments_manual_delete on public.attachments as restrictive
  for delete to authenticated using (inbox_item_id is null);

alter table public.inbox_items enable row level security;
alter table public.inbox_items force row level security;
create policy inbox_items_select_own on public.inbox_items
  for select to authenticated using (space_id in (select private.space_ids_for_user()));

revoke all on table public.inbox_items from public, anon, authenticated;
grant select on table public.inbox_items to authenticated;
grant select, insert, update, delete on table public.inbox_items to sumdoor_service, sumdoor_jobs;

-- Source: DS-88. The second argument opts a trigger into key-only delivery.
create or replace function private.broadcast_space_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  space_column text := coalesce(tg_argv[0], 'space_id');
  row_data jsonb;
  space uuid;
begin
  if tg_op = 'DELETE' then
    row_data := to_jsonb(old);
  else
    row_data := to_jsonb(new);
  end if;
  if not row_data ? space_column then
    raise exception 'private.broadcast_space_change: %.% has no column %', tg_table_schema, tg_table_name, space_column
      using errcode = '42703';
  end if;
  space := (row_data ->> space_column)::uuid;
  if space is null or not exists (select 1 from public.spaces s where s.id = space) then
    return null;
  end if;
  if tg_argv[1] = 'id' then
    perform realtime.send(jsonb_build_object(
      'schema', tg_table_schema, 'table', tg_table_name, 'operation', tg_op,
      'record', case when tg_op <> 'DELETE' then jsonb_build_object('id', new.id) end,
      'old_record', case when tg_op <> 'INSERT' then jsonb_build_object('id', old.id) end
    ), tg_op, 'space:' || space::text, true);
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

create trigger inbox_items_broadcast after insert or update or delete on public.inbox_items
  for each row execute function private.broadcast_space_change('space_id', 'id');
create or replace trigger attachments_broadcast after insert or update or delete on public.attachments
  for each row execute function private.broadcast_space_change('space_id', 'id');
