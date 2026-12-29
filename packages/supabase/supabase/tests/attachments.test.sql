-- Context: Ledger · Block: B07/S3 · Band: 10–17
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
grant usage on schema extensions to sumdoor_api;
grant sumdoor_api, sumdoor_service, sumdoor_jobs to postgres with set true, inherit false;

select plan(30);

select has_table('public', 'attachments', 'public.attachments exists');
select columns_are(
  'public', 'attachments',
  array['id', 'space_id', 'transaction_id', 'path', 'kind', 'extracted', 'line_items', 'inbox_item_id'],
  'attachments has the 8 columns of the Ledger and Inbox contracts'
);
select col_is_pk('public', 'attachments', array['id'], 'attachments primary key is (id)');
select ok(
  (select relrowsecurity and relforcerowsecurity from pg_class where oid = 'public.attachments'::regclass),
  'attachments enables and forces row level security'
);

select results_eq(
  $$ select a.attname::text collate "default", col_description('public.attachments'::regclass, a.attnum)
     from pg_attribute a
     where a.attrelid = 'public.attachments'::regclass and a.attnum > 0 and not a.attisdropped
     order by a.attnum $$,
  $$ values
    ('id', 'the Attachment id; a confirmed match names it'),
    ('space_id', 'the Space that owns the row; the RLS key'),
    ('transaction_id', 'the Transaction the file is attached to'),
    ('path', 'the Vault path of the file'),
    ('kind', 'what the file is: a receipt, an invoice or a statement'),
    ('extracted', 'the fields extraction read from the file'),
    ('line_items', 'the line items extraction read from the file'),
    ('inbox_item_id', 'the Inbox item behind a confirmed Attachment')
  $$,
  'attachments: every column comment matches its contract purpose word for word'
);

select is(
  substring(obj_description('public.attachments'::regclass, 'pg_class') from 'retention: (\{.*\})\s*$')::jsonb,
  '{"rules":[{"keep":"space_life","action":"delete","objects":"path"}],"export":true}'::jsonb,
  'attachments carries the space_life retention clause with objects = path and export = true'
);

create function pg_temp.index_leads_with(tbl regclass, expected text[]) returns boolean language sql as $$
  select exists (
    select 1
    from pg_index i
    where i.indrelid = tbl
      and i.indisvalid
      and i.indpred is null
      and (
        select array_agg(a.attname::text order by k.ord)
        from unnest(i.indkey::int2[]) with ordinality as k (attnum, ord)
        join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.attnum
        where k.ord <= cardinality(expected)
      ) = expected
  )
$$;

select ok(pg_temp.index_leads_with('public.attachments', array['space_id', 'transaction_id']),
  'attachments has a non-partial index led by (space_id, transaction_id)');

create function pg_temp.holdings(tbl regclass) returns text[] language sql as $$
  select coalesce(array_agg(r || ':' || p order by r, p), '{}')
  from unnest(array['anon','authenticated','sumdoor_api','sumdoor_service','sumdoor_jobs']) r,
       unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p
  where case when p in ('SELECT', 'INSERT', 'UPDATE', 'REFERENCES')
             then has_any_column_privilege(r, tbl, p)
             else has_table_privilege(r, tbl, p) end
$$;

select is(
  pg_temp.holdings('public.attachments'),
  array[
    'authenticated:DELETE', 'authenticated:INSERT', 'authenticated:SELECT', 'authenticated:UPDATE',
    'sumdoor_jobs:DELETE', 'sumdoor_jobs:INSERT', 'sumdoor_jobs:SELECT', 'sumdoor_jobs:UPDATE',
    'sumdoor_service:DELETE', 'sumdoor_service:INSERT', 'sumdoor_service:SELECT', 'sumdoor_service:UPDATE'
  ],
  'attachments grants SELECT, INSERT, UPDATE and DELETE to authenticated, sumdoor_service and sumdoor_jobs only'
);

insert into auth.users (id, email) values
  ('61111111-1111-4111-8111-111111111111', 'attach-a@test.sumdoor.localhost'),
  ('62222222-2222-4222-8222-222222222222', 'attach-b@test.sumdoor.localhost');

create temporary table p on commit drop as
  select case s.owner_id when '61111111-1111-4111-8111-111111111111' then 'a' else 'b' end as who,
         s.owner_id as user_id, s.id as space_id, 'space:' || s.id::text as topic,
         json_build_object('sub', s.owner_id, 'role', 'authenticated', 'aal', 'aal1')::text as claims
  from public.spaces s
  where s.owner_id in ('61111111-1111-4111-8111-111111111111', '62222222-2222-4222-8222-222222222222');
grant select on p to public;

insert into public.accounts (id, space_id, name, kind, classification, currency)
select '6a111111-1111-4111-8111-111111111111', space_id, 'A GBP', 'checking', 'asset', 'GBP' from p where who = 'a';
insert into public.accounts (id, space_id, name, kind, classification, currency)
select '6b111111-1111-4111-8111-111111111111', space_id, 'B GBP', 'checking', 'asset', 'GBP' from p where who = 'b';

insert into public.transactions (id, space_id, account_id, booked_date, amount_minor, currency, status)
select '61000000-0000-4000-8000-000000000001', space_id, '6a111111-1111-4111-8111-111111111111', '2026-10-01', -1000, 'GBP', 'posted' from p where who = 'a';
insert into public.transactions (id, space_id, account_id, booked_date, amount_minor, currency, status)
select '62000000-0000-4000-8000-000000000001', space_id, '6b111111-1111-4111-8111-111111111111', '2026-10-01', -1000, 'GBP', 'posted' from p where who = 'b';

select lives_ok(
  $$ insert into public.attachments (id, space_id, transaction_id, path, kind, extracted, line_items)
     select '63000000-0000-4000-8000-000000000001', space_id, '61000000-0000-4000-8000-000000000001',
            space_id::text || '/attachments/r1.pdf', 'receipt', '{"merchant":"Cafe"}'::jsonb, '[]'::jsonb
     from p where who = 'a' $$,
  'a valid Attachment lands in Space A'
);
select lives_ok(
  $$ insert into public.attachments (id, space_id, transaction_id, path, kind)
     select '63000000-0000-4000-8000-000000000002', space_id, '61000000-0000-4000-8000-000000000001',
            space_id::text || '/attachments/inv1.pdf', 'invoice'
     from p where who = 'a' $$,
  'an Attachment lands with extracted and line_items null'
);
select lives_ok(
  $$ insert into public.attachments (id, space_id, transaction_id, path, kind)
     select '64000000-0000-4000-8000-000000000001', space_id, '62000000-0000-4000-8000-000000000001',
            space_id::text || '/attachments/stmt1.pdf', 'statement'
     from p where who = 'b' $$,
  'a statement Attachment lands in Space B'
);
select throws_ok(
  $$ insert into public.attachments (space_id, transaction_id, path, kind)
     select space_id, null, 'a/r.pdf', 'receipt' from p where who = 'a' $$,
  '23502', null,
  'attachments refuses null transaction_id (23502)'
);
select throws_ok(
  $$ insert into public.attachments (space_id, transaction_id, path, kind)
     select space_id, '62000000-0000-4000-8000-000000000001', 'a/r.pdf', 'receipt' from p where who = 'a' $$,
  '23503', null,
  'attachments refuses a Transaction belonging to another Space (23503)'
);
select throws_ok(
  $$ insert into public.attachments (space_id, transaction_id, path, kind)
     select space_id, '61000000-0000-4000-8000-000000000001', 'a/r.pdf', 'photo' from p where who = 'a' $$,
  '23514', null,
  'attachments refuses kind outside receipt|invoice|statement (23514)'
);
select throws_ok(
  $$ insert into public.attachments (space_id, transaction_id, path, kind)
     select space_id, '61000000-0000-4000-8000-000000000001', '   ', 'receipt' from p where who = 'a' $$,
  '23514', null,
  'attachments refuses blank path (23514)'
);
select throws_ok(
  $$ delete from public.transactions where id = '61000000-0000-4000-8000-000000000001' $$,
  '23503', null,
  'deleting a Transaction with an Attachment is refused (ON DELETE NO ACTION, 23503)'
);

select set_config('request.jwt.claims', (select claims from p where who = 'a'), true);
set local role authenticated;
select is(
  (select count(*)::int from public.attachments where id in ('63000000-0000-4000-8000-000000000001', '63000000-0000-4000-8000-000000000002')),
  2,
  'space_isolation_attachments: owner reads own Attachments (positive control)'
);
select is(
  (select count(*)::int from public.attachments where id = '64000000-0000-4000-8000-000000000001'),
  0,
  'space_isolation_attachments: owner reads 0 of other Space Attachments'
);
reset role;

select set_config('request.jwt.claims', (select claims from p where who = 'b'), true);
set local role authenticated;
select is(
  (select count(*)::int from public.attachments where id = '63000000-0000-4000-8000-000000000001'),
  0,
  'space_isolation_attachments: other User reads 0 of owner Attachments'
);
select is(
  (select count(*)::int from public.attachments where id = '64000000-0000-4000-8000-000000000001'),
  1,
  'space_isolation_attachments: other User reads own Attachment (positive control)'
);
select throws_ok(
  $$ insert into public.attachments (space_id, transaction_id, path, kind)
     select space_id, '61000000-0000-4000-8000-000000000001', 'a/hijack.pdf', 'receipt' from p where who = 'a' $$,
  '42501', null,
  'space_isolation_attachments: other User cannot insert into owner Space'
);
update public.attachments set kind = 'statement' where id = '63000000-0000-4000-8000-000000000001';
delete from public.attachments where id = '63000000-0000-4000-8000-000000000001';
reset role;

select is(
  (select kind from public.attachments where id = '63000000-0000-4000-8000-000000000001'),
  'receipt',
  'space_isolation_attachments: other User update and delete left owner Attachment unchanged'
);

set local role anon;
select throws_ok('select count(*) from public.attachments', '42501', null,
  'space_isolation_attachments: anon cannot read attachments');
reset role;

select set_config('request.jwt.claims', (select claims from p where who = 'a'), true);
set local role authenticated;
select ok(
  exists (
    select 1 from realtime.messages m
    where m.topic = (select topic from p where who = 'a')
      and m.payload ->> 'table' = 'attachments'
      and m.payload ->> 'operation' = 'INSERT'
      and (m.payload -> 'record' ->> 'id') = '63000000-0000-4000-8000-000000000001'
  ),
  'attachments broadcast reaches owner topic with table, operation and key'
);
select is(
  (select count(*)::int from realtime.messages m
   where m.topic = (select topic from p where who = 'b')
     and m.payload ->> 'table' = 'attachments'),
  0,
  'attachments broadcast for Space B is invisible to Space A'
);
reset role;

select set_config('request.jwt.claims', (select claims from p where who = 'b'), true);
set local role authenticated;
select ok(
  exists (
    select 1 from realtime.messages m
    where m.topic = (select topic from p where who = 'b')
      and m.payload ->> 'table' = 'attachments'
      and m.payload ->> 'operation' = 'INSERT'
      and (m.payload -> 'record' ->> 'id') = '64000000-0000-4000-8000-000000000001'
  ),
  'attachments broadcast reaches Space B owner topic (positive control)'
);
select is(
  (select count(*)::int from realtime.messages m
   where m.topic = (select topic from p where who = 'a')
     and m.payload ->> 'table' = 'attachments'),
  0,
  'attachments broadcast for Space A is invisible to Space B'
);
reset role;

delete from auth.users where id = '61111111-1111-4111-8111-111111111111';
select is(
  (select count(*)::int from public.attachments where id in ('63000000-0000-4000-8000-000000000001', '63000000-0000-4000-8000-000000000002')),
  0,
  'Space cascade removes all attachments for Space A'
);
select is(
  (select count(*)::int from public.attachments where id = '64000000-0000-4000-8000-000000000001'),
  1,
  'Space cascade leaves Space B attachments intact (positive control)'
);

update public.attachments set extracted = '{"merchant":"Cafe"}', line_items = '[{"name":"Tea"}]'
where id = '64000000-0000-4000-8000-000000000001';
delete from public.attachments where id = '64000000-0000-4000-8000-000000000001';
select results_eq(
  $$ select event, private, payload ->> 'id' = id::text, payload - 'id'
     from realtime.messages where topic = (select topic from p where who = 'b')
       and payload ->> 'table' = 'attachments' order by event $$,
  $$ with attachment as (select '{"id":"64000000-0000-4000-8000-000000000001"}'::jsonb as key)
     select op, true, true, jsonb_build_object(
       'schema', 'public', 'table', 'attachments', 'operation', op,
       'record', case when op <> 'DELETE' then key end,
       'old_record', case when op <> 'INSERT' then key end)
     from attachment cross join (values ('DELETE'), ('INSERT'), ('UPDATE')) changes(op) order by op $$,
  '[control:RT-ATTACHMENT] Attachment changes expose only the ID in both row images'
);

select * from finish();
rollback;
