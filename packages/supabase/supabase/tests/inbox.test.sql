-- Context: Inbox & Documents · Block: B19/S1 · Band: 65–69
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
grant usage on schema extensions to sumdoor_api;
grant sumdoor_api, sumdoor_service, sumdoor_jobs to postgres with set true, inherit false;
select no_plan();

select ok(nullif(btrim(obj_description('private.prepare_inbox_item()'::regprocedure, 'pg_proc')), '') is not null,
  'the Inbox preparation trigger documents its purpose');

insert into auth.users (id, email) values
  ('b1900000-1111-4000-8000-000000000001', 'inbox-a@test.sumdoor.localhost'),
  ('b1900000-1111-4000-8000-000000000002', 'inbox-b@test.sumdoor.localhost');

create temp table people on commit drop as
  select right(owner_id::text, 1)::int as who, id as space_id, gen_random_uuid() as account_id,
    gen_random_uuid() as txn, gen_random_uuid() as doc, 'space:' || id as topic,
    json_build_object('sub', owner_id, 'role', 'authenticated')::text as claims
  from public.spaces where owner_id in
    ('b1900000-1111-4000-8000-000000000001', 'b1900000-1111-4000-8000-000000000002');
grant select on people to public;
insert into public.accounts (space_id, id, name, kind, classification, currency)
  select space_id, account_id, 'Inbox', 'checking', 'asset', 'EUR' from people;
insert into public.transactions (id, space_id, account_id, booked_date, amount_minor, currency, status)
  select txn, space_id, account_id, '2026-12-29', -350, 'EUR', 'posted' from people;

select ok(relrowsecurity and relforcerowsecurity, '[control:INBOX-RLS] forced RLS on ' || relname)
  from pg_class where oid in ('inbox_items'::regclass, 'match_suggestions'::regclass, 'inbox_blocklist'::regclass);

select is_empty($$
  select t,r,p from unnest(array['inbox_items','match_suggestions','inbox_blocklist']) t,
    unnest(array['anon','sumdoor_api','authenticated','sumdoor_jobs','sumdoor_service']) r,
    unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','TRIGGER','REFERENCES']) p
  where (case when p in ('SELECT','INSERT','UPDATE','REFERENCES') then has_any_column_privilege(r,t,p)
         else has_table_privilege(r,t,p) end)
    <> (p in ('SELECT','INSERT','UPDATE','DELETE') and (r in ('sumdoor_jobs','sumdoor_service')
       or (r = 'authenticated' and (t = 'inbox_blocklist' or p = 'SELECT'))))
$$, 'ADR 0009 D4 grants only the owner blocklist writes and trusted document writes');

set local role sumdoor_service;
select lives_ok($$
  insert into public.inbox_items (id, space_id, source, message_id, file_paths, merchant_guess, line_items)
    select doc, space_id, 'email', 'bundle', array['original'], 'Café', '[{"name":"Brioche"},{"name":"Tea"}]'
    from people returning id
$$, '[control:INBOX-IDENTITY] two Spaces can store the same original');
insert into public.inbox_items (space_id, source, message_id, file_paths)
  select space_id, 'email', 'bundle', array['second'] from people where who = 1;
select is((select count(*) from inbox_items where space_id = (select space_id from people where who = 1)
  and message_id = 'bundle'), 2::bigint, 'one message can contain two documents');
select throws_ok($$insert into inbox_items (space_id, source, file_paths)
  select space_id, 'chat', array['original','preview'] from people where who = 1$$,
  '23505', null, 'the first path alone identifies the original within its Space');
select throws_ok($$update inbox_items set file_paths[1] = 'replacement' where id in (select doc from people)$$,
  '23514', null, 'the original path cannot change');
select throws_ok(format('insert into inbox_items(space_id,source,file_paths) select space_id,''mcp'',%L::text[] from people where who=1', paths),
  '23514', null, 'refuses invalid paths ' || paths)
from unnest(array['{}','[0:1]={a,b}','{{a,b}}','{a,NULL}','{a,""}','{"  ",b}',E'{a,"\t"}']) paths;
select throws_ok($$update inbox_items set amount_minor=350 where id in (select doc from people)$$,
  '23514', null, 'a total requires currency');
select throws_ok($$update inbox_items set currency='EUR' where id in (select doc from people)$$,
  '23514', null, 'currency requires a total');
select throws_ok($$update inbox_items set amount_minor=350, currency='ZZZ' where id in (select doc from people)$$,
  '23503', null, 'currency must exist');
select throws_ok($$insert into inbox_items (space_id, source, file_paths, amount_minor, currency)
  select space_id, 'upload', array['unknown-currency'], 1500, 'XXX' from people where who=1$$,
  '23514', null, 'a document total cannot use the no-currency code XXX');
select is((select product_names from inbox_items where id = (select doc from people where who=1)),
  'Brioche Tea', 'the trigger collects product names in purchase order');
update inbox_items set file_paths[2] = 'preview', line_items = '[{"name":"Crème"}]', product_names = 'ignored'
  where id in (select doc from people);
select ok((select product_names = 'Crème'
  and util.generate_inbox_fts(merchant_guess,product_names) @@ to_tsquery('simple','cafe & creme & !brioche')
  from inbox_items where id = (select doc from people where who=1)),
  'FTS follows changed products and the Merchant hint');
select ok(exists (select from pg_indexes where tablename='inbox_items' and indexdef like
  '%USING gin (util.generate_inbox_fts(merchant_guess, product_names))%'), 'GIN indexes the search expression');

reset role;
create function pg_temp.suggest(owner int, item int, target int) returns void language sql as $$
  insert into match_suggestions(space_id,inbox_item_id,transaction_id,name_score,amount_score,date_score,
    currency_score,confidence,match_type,evidence)
    select a.space_id, b.doc, c.txn, 0, 1000, 900, 1000, 700, 'suggested', '{}'
    from people a, people b, people c where a.who=owner and b.who=item and c.who=target
$$;
grant execute on function pg_temp.suggest(int,int,int) to sumdoor_service;
set local role sumdoor_service;
select throws_ok('select pg_temp.suggest(1,2,1)', '23503', null, 'foreign Inbox item refused');
select throws_ok('select pg_temp.suggest(1,1,2)', '23503', null, 'foreign Transaction refused');
select pg_temp.suggest(1,1,1);
select throws_ok(format('update %I set %I = %L::jsonb where space_id = (select space_id from people where who=1)',
    relation, field, value),
  '23514', null, field || ' refuses ' || value)
  from (values ('inbox_items','auth_verdict'), ('inbox_items','extracted'), ('match_suggestions','evidence')) fields(relation, field)
  cross join unnest(array['123','"str"','[]','null']) value;
select lives_ok($$update inbox_items set auth_verdict = '{}', extracted = '{}' where id in (select doc from people)$$,
  'authentication and extraction accept objects');
select lives_ok($$update inbox_items set auth_verdict = null, extracted = null where id in (select doc from people)$$,
  'authentication and extraction can be absent');
select throws_ok('select pg_temp.suggest(1,1,1)', '23505', null, 'only one open suggestion per Transaction');
select throws_ok(format('update match_suggestions set %I = %s where transaction_id in (select txn from people)', score, bad),
  '23514', null, score || ' rejects ' || bad)
  from unnest(array['name_score','amount_score','date_score','currency_score','confidence']) score,
    unnest(array[-1,1001]) bad;
select throws_ok($$update match_suggestions set status='confirmed' where transaction_id in (select txn from people)$$,
  '23514', null, 'a decision requires its time');
select throws_ok($$update match_suggestions set decided_at=now() where transaction_id in (select txn from people)$$,
  '23514', null, 'open suggestions have no decision time');
update match_suggestions set status='declined', decided_at=now() where transaction_id in (select txn from people);
select lives_ok('select pg_temp.suggest(1,1,1)', 'a new suggestion can follow a decision');

select throws_ok($$insert into attachments(space_id,transaction_id,inbox_item_id,path,kind)
  select space_id,txn,(select doc from people where who=2),'original','receipt' from people where who=1$$,
  '23503', null, 'Ledger rejects a foreign document');
insert into attachments(space_id,transaction_id,inbox_item_id,path,kind)
  select space_id,txn,doc,'original','receipt' from people where who=1;
select throws_ok($$insert into attachments(space_id,transaction_id,inbox_item_id,path,kind)
  select space_id,txn,doc,'original','receipt' from people where who=1$$,
  '23505', null, 'only one live link per document');
select throws_ok($$delete from inbox_items where id=(select doc from people where who=1)$$,
  '23503', null, 'a linked original survives a premature deletion');
reset role;

create function pg_temp.retention(rel regclass) returns jsonb language sql as $$
  select substring(obj_description(rel,'pg_class') from 'retention: (\{.*\})\s*$')::jsonb
$$;
select is(pg_temp.retention('inbox_items'),
  '{"rules":[{"where":{"type":["other"]},"keep":"P30D","from":"received_at","objects":"file_paths","action":"delete"},{"where":{"type":["receipt","invoice","statement"],"status":["no_match","archived"]},"keep":"P12M","from":"received_at","objects":"file_paths","action":"delete"},{"where":{"status":["processing","pending","suggested","matched"]},"keep":"space_life","objects":"file_paths","action":"delete"}],"export":true}'::jsonb,
  '[control:INBOX-RETENTION] ADR 0022 D2 deletes all document objects before the row');
select is(pg_temp.retention('match_suggestions'),
  '{"rules":[{"where":{"status":["declined","expired"]},"keep":"P90D","from":"decided_at","action":"delete"},{"where":{"status":["open","confirmed"]},"keep":"space_life","action":"delete"}],"export":true}'::jsonb,
  'only expired and declined suggestions age out');
select is(pg_temp.retention('inbox_blocklist'),
  '{"rules":[{"keep":"space_life","action":"delete"}],"export":true}'::jsonb,
  'blocks last for the Space and enter the export');

create temp table pairs as
  select kind, state, case when kind is null then state = 'processing' when kind = 'other' then state = 'archived' else true end valid,
    format('insert into inbox_items(space_id,source,file_paths,type,status) select space_id,''upload'',array[%L],%L,%L from people where who=1',
      coalesce(kind,'unknown') || '-' || state,kind,state) as stmt
  from unnest(array[null,'receipt','invoice','statement','other']) kind,
       unnest(array['processing','archived','pending','suggested','matched','no_match']) state;
select throws_ok(stmt,'23514',null,'rejects ' || coalesce(kind,'unknown') || ' ' || state) from pairs where not valid;
select lives_ok(stmt, 'accepts ' || coalesce(kind,'unknown') || ' ' || state) from pairs where valid;
select is_empty($$
  select kind,state from pairs where valid and 1 <> (
    select count(*) from jsonb_array_elements(pg_temp.retention('inbox_items')->'rules') r
    where (not (r->'where' ? 'type') or r->'where'->'type' ? kind)
      and (not (r->'where' ? 'status') or r->'where'->'status' ? state))
$$, 'exactly one rule applies to every valid pair, including unclassified processing');

set local role sumdoor_jobs;
select lives_ok($$insert into inbox_items(space_id,source,file_paths) select space_id,'upload',array['job'] from people returning id$$,
  'jobs can insert and read back in both Spaces');
update inbox_items set type='receipt', status='pending' where file_paths[1]='job' and space_id in (select space_id from people);
select is((select count(*) from inbox_items where file_paths[1]='job' and status='pending'
  and space_id in (select space_id from people)),2::bigint,'jobs process both Spaces');
delete from inbox_items where file_paths[1]='job' and space_id in (select space_id from people);
reset role;

select set_config('request.jwt.claims', (select claims from people where who=1),true);
set local role authenticated;
select is((select count(*) from inbox_items where id in (select doc from people)),1::bigint,'owner sees only their document');
select is((select count(*) from match_suggestions where transaction_id in (select txn from people)),2::bigint,'owner reads suggestion history');
select throws_ok($$insert into inbox_items(space_id,source,file_paths) select space_id,'email',array['forged'] from people where who=1$$,
  '42501',null,'owner cannot assert email provenance');
select throws_ok($$update inbox_items set extracted='{}', file_paths=array['forged']$$,'42501',null,'owner cannot overwrite extraction or trusted paths');
select throws_ok($$update match_suggestions set confidence=1000$$,'42501',null,'owner cannot set scores');
select throws_ok($$insert into attachments(space_id,transaction_id,path,kind,inbox_item_id)
  select space_id,txn,'forged','receipt',doc from people where who=1$$,'42501',null,'owner cannot forge an Inbox link');
select is_empty($$delete from attachments where inbox_item_id in (select doc from people) returning id$$,
  'owner cannot directly unlink');
select lives_ok($$insert into inbox_blocklist(space_id,sender_pattern) select space_id,'offers' from people where who=1 returning id$$,
  'owner can block a sender');
select throws_ok($$insert into inbox_blocklist(space_id,sender_pattern) select space_id,'offers' from people where who=1$$,
  '23505',null,'a sender block is unique in a Space');
select throws_ok($$insert into inbox_blocklist(space_id,sender_pattern) select space_id,' ' from people where who=1$$,
  '23514',null,'blank pattern refused');
select throws_ok(format('insert into inbox_blocklist(space_id,sender_pattern) select space_id,%L from people where who=1', pattern),
  '23514', null, 'refuses a noncanonical sender pattern: ' || pattern)
  from unnest(array['Offers@Example.Test', ' offers@example.test ', E'\toffers@example.test', E'\t']) pattern;
select throws_ok($$insert into inbox_blocklist(space_id,sender_pattern) select space_id,'foreign' from people where who=2$$,
  '42501',null,'owner cannot block mail in another Space');
select ok(exists(select from realtime.messages m join people p on m.topic=p.topic where p.who=1 and m.private
  and m.payload->>'table'='inbox_items' and m.payload->>'operation'='UPDATE'
  and m.payload->'record'=jsonb_build_object('id',p.doc) and m.payload->'old_record'=jsonb_build_object('id',p.doc)),
  '[control:INBOX-BROADCAST] the owner gets only the document keys on the private topic');
select is_empty($$select from realtime.messages m join people p on m.topic=p.topic where p.who=2$$,
  'foreign Broadcast is invisible');
select is_empty($$select from realtime.messages m join people p on m.topic=p.topic
  where m.payload->>'table' in ('inbox_items','match_suggestions','inbox_blocklist','attachments')
  and (not m.private or m.payload->'record' not in ('null'::jsonb, jsonb_build_object('id',m.payload->'record'->'id'))
       or m.payload->'old_record' not in ('null'::jsonb, jsonb_build_object('id',m.payload->'old_record'->'id')))$$,
  'no document, score, sender or attachment fields in Broadcast');
reset role;

select set_config('request.jwt.claims', (select claims from people where who=2),true);
set local role authenticated;
select is_empty($$select from inbox_items where id=(select doc from people where who=1)$$,'other User cannot see the original');
select is_empty($$select from match_suggestions where transaction_id in (select txn from people)$$,'other User cannot see suggestions');
select is_empty($$select from inbox_blocklist where sender_pattern='offers'$$,'other User cannot see blocks');
select lives_ok($$insert into inbox_blocklist(space_id,sender_pattern) select space_id,'offers' from people where who=2$$,
  'other User can block the same sender');
select ok(exists(select from realtime.messages m join people p on m.topic=p.topic where p.who=2
  and m.payload->'record'=jsonb_build_object('id',p.doc)), 'other User receives their own document key');
select is_empty($$select from realtime.messages m join people p on m.topic=p.topic where p.who=1$$,
  'owner Broadcast is invisible to other User');
reset role;

set local role anon;
select throws_ok('select * from ' || t,'42501',null,'anon cannot read ' || t)
  from unnest(array['inbox_items','match_suggestions','inbox_blocklist']) t;
reset role;
set local role sumdoor_api;
select throws_ok('select * from ' || t,'42501',null,'API before role switch cannot read ' || t)
  from unnest(array['inbox_items','match_suggestions','inbox_blocklist']) t;
reset role;

delete from auth.users where id='b1900000-1111-4000-8000-000000000001';
select is_empty($$select from inbox_items where space_id=(select space_id from people where who=1)$$,
  'erasure takes the linked document with its Space');
select * from finish();
rollback;
