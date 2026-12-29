-- Context: Enrichment · Block: B18/S1 · Band: 35–39
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
grant sumdoor_service, sumdoor_api, sumdoor_jobs to postgres with set true, inherit false;
grant usage on schema extensions to sumdoor_api;

select plan(155);

select columns_are('public', 'merchants', array[
  'id','canonical_name','slug','domain','wikidata_id','nsi_id','country_codes','mcc','default_category_id',
  'logo_path','logo_source','logo_etag','takedown','status','merged_into','created_at','updated_at'
], 'I9b_directory_admits_space_data_by_submission_or_three_spaces: no Space or person in the directory');
select columns_are('public', 'merchant_submissions', array[
  'id','space_id','kind','merchant_id','descriptor','proposed_name','domain','country','evidence',
  'dedup_hits','status','decision_note','decided_at','created_at'
], 'I9b_directory_admits_space_data_by_submission_or_three_spaces: no raw descriptor, upload path or person');
select columns_are('public', 'merchant_aliases', array[
  'id','merchant_id','kind','pattern','weight','space_id','provider','country','scope','status'
], 'I9b_directory_admits_space_data_by_submission_or_three_spaces: no person on a global alias');

create temporary table merchant_tables (name text) on commit drop;
insert into merchant_tables values ('merchants'), ('merchant_aliases'), ('merchant_submissions'), ('space_merchant_overrides');
grant select on merchant_tables to public;

select ok((select relrowsecurity and relforcerowsecurity from pg_class where oid = name::regclass),
  'I9_merchant_approval_is_platform_only: FORCE RLS on ' || name) from merchant_tables;
select is_empty(
  $$ select t.name, a.attname from merchant_tables t join pg_attribute a on a.attrelid = t.name::regclass
     where a.attnum > 0 and not a.attisdropped and coalesce(btrim(col_description(a.attrelid, a.attnum)), '') = '' $$,
  'I9b_directory_admits_space_data_by_submission_or_three_spaces: every Merchant column has a purpose');
select set_eq(
  $$ select r || ':' || t.name || ':' || p
     from merchant_tables t, unnest(array['anon','authenticated','sumdoor_api','sumdoor_jobs','sumdoor_service']) r,
          unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p
     where case when p in ('SELECT','INSERT','UPDATE','REFERENCES') then has_any_column_privilege(r,t.name,p)
                else has_table_privilege(r,t.name,p) end $$,
  array[
    'authenticated:merchants:SELECT',
    'authenticated:merchant_aliases:SELECT','authenticated:merchant_aliases:INSERT',
    'authenticated:merchant_aliases:UPDATE','authenticated:merchant_aliases:DELETE',
    'authenticated:merchant_submissions:SELECT','authenticated:merchant_submissions:INSERT',
    'authenticated:space_merchant_overrides:SELECT','authenticated:space_merchant_overrides:INSERT',
    'authenticated:space_merchant_overrides:UPDATE','authenticated:space_merchant_overrides:DELETE',
    'sumdoor_service:merchants:SELECT','sumdoor_service:merchants:INSERT','sumdoor_service:merchants:UPDATE',
    'sumdoor_service:merchant_aliases:SELECT','sumdoor_service:merchant_aliases:INSERT',
    'sumdoor_service:merchant_aliases:UPDATE','sumdoor_service:merchant_aliases:DELETE',
    'sumdoor_service:merchant_submissions:SELECT','sumdoor_service:merchant_submissions:UPDATE',
    'sumdoor_service:space_merchant_overrides:SELECT','sumdoor_service:space_merchant_overrides:UPDATE',
    'sumdoor_service:space_merchant_overrides:DELETE',
    'sumdoor_jobs:merchant_aliases:SELECT','sumdoor_jobs:space_merchant_overrides:SELECT'
  ], 'I9_merchant_approval_is_platform_only: exact grants including anon and the unswitched API login');
select set_eq(
  $$ select attname::text from pg_attribute where attrelid = 'merchant_submissions'::regclass and attnum > 0
     and has_column_privilege('authenticated', attrelid, attnum, 'insert') $$,
  array['id','space_id','kind','merchant_id','descriptor','proposed_name','domain','country','evidence','dedup_hits'],
  'I9_merchant_approval_is_platform_only: Users can supply only proposal fields');

select fk_ok('public','transactions','merchant_id','public','merchants','id',
  'I9_merchant_approval_is_platform_only: Transactions reference the directory');
select ok(
  (select confdeltype = 'a' from pg_constraint where conrelid = 'transactions'::regclass and conname = 'transactions_merchant_id_fkey')
  and exists (select 1 from pg_index where indrelid = 'transactions'::regclass and pg_get_indexdef(indexrelid,1,true) = 'merchant_id'),
  'I9_merchant_approval_is_platform_only: no cascade from a Merchant to Transactions, with a leading index');
select is_empty(
  $$ select conname from pg_constraint c join merchant_tables t on c.conrelid = t.name::regclass
     where c.contype = 'f' and not exists (
       select 1 from pg_index i where i.indrelid = c.conrelid and i.indkey[0] = c.conkey[1]) $$,
  'I9_merchant_approval_is_platform_only: every foreign key leads an index');

create temporary table people on commit drop as
  select s.owner_id, s.id as space_id, split_part(u.email, '@', 1) as who
  from public.spaces s join public.users u on u.id = s.owner_id
  where u.email in ('owner@sumdoor.localhost','other@sumdoor.localhost','admin@sumdoor.localhost');
grant select on people to public;

select ok((select prosecdef and proconfig = array['search_path=""']
  from pg_proc where oid = 'private.broadcast_merchant_takedown(uuid,uuid,boolean)'::regprocedure),
  'The broadcast function runs with its own privileges and an empty path');
select results_eq(
  $$select rolname::text collate "default" from pg_roles where rolname in ('anon','authenticated','sumdoor_api','sumdoor_jobs','sumdoor_service')
      and has_function_privilege(rolname,'private.broadcast_merchant_takedown(uuid,uuid,boolean)','execute')$$,
  $$values ('sumdoor_service'::text)$$, 'Only the service can send a Merchant refresh');
set local role anon;
select throws_ok($$select private.broadcast_merchant_takedown(gen_random_uuid(),gen_random_uuid(),true)$$,
  '42501', null, 'anon cannot send a Merchant refresh');
reset role;
set local role authenticated;
select throws_ok($$select private.broadcast_merchant_takedown(gen_random_uuid(),gen_random_uuid(),true)$$,
  '42501', null, 'authenticated cannot send a Merchant refresh');
reset role;
set local role sumdoor_api;
select throws_ok($$select private.broadcast_merchant_takedown(gen_random_uuid(),gen_random_uuid(),true)$$,
  '42501', null, 'sumdoor_api cannot send a Merchant refresh');
reset role;
set local role sumdoor_jobs;
select throws_ok($$select private.broadcast_merchant_takedown(gen_random_uuid(),gen_random_uuid(),true)$$,
  '42501', null, 'sumdoor_jobs cannot send a Merchant refresh');
reset role;
set local role sumdoor_service;
select lives_ok($$select private.broadcast_merchant_takedown(space_id,'b1800000-0000-4000-8000-000000000001',lifted)
  from people cross join (values (true),(false)) action(lifted) where who = 'owner'$$,
  'The service can announce both a takedown and a lift');
reset role;
select results_eq(
  $$select topic, private, payload - 'id' from realtime.messages where event = 'merchant.taken_down'
    and payload->>'merchantId' = 'b1800000-0000-4000-8000-000000000001' order by payload->>'lifted'$$,
  $$select 'space:' || space_id::text, true, jsonb_build_object('merchantId','b1800000-0000-4000-8000-000000000001','lifted',lifted)
    from people cross join (values (false),(true)) action(lifted) where who = 'owner' order by lifted$$,
  'Only the chosen private topic receives the Merchant ID and lift flag');

set local role anon;
select throws_ok(format('select * from public.%I', name), '42501', null,
  'I9_merchant_approval_is_platform_only: anon cannot read ' || name) from merchant_tables;
reset role;

set local role sumdoor_jobs;
select throws_ok('select * from merchants', '42501', null, 'I9_merchant_approval_is_platform_only: jobs cannot read the directory');
select throws_ok('select * from merchant_submissions', '42501', null, 'I9_merchant_approval_is_platform_only: jobs cannot read proposals');
select is((select count(*) from merchant_aliases where id::text like 'b1810000-%'), 4::bigint,
  'I9_merchant_approval_is_platform_only: jobs can read aliases');
select is((select count(*) from space_merchant_overrides where merchant_id = 'b1800000-0000-4000-8000-000000000001'), 2::bigint,
  'I9_merchant_approval_is_platform_only: jobs can read both preferences');
select throws_ok(statement, '42501', null, 'I9_merchant_approval_is_platform_only: jobs cannot ' || action)
from (values
  ('insert a Merchant', $$insert into merchants (canonical_name,slug,status) values ('Cafe','cafe','approved')$$),
  ('approve', $$update merchants set status = 'approved'$$),
  ('delete a Merchant', 'delete from merchants'),
  ('insert a global alias', $$insert into merchant_aliases (merchant_id,kind,pattern,weight,scope)
    values ('b1800000-0000-4000-8000-000000000001','exact','CAFE',1,'global')$$),
  ('update global aliases', 'update merchant_aliases set weight = 2 where space_id is null'),
  ('delete global aliases', 'delete from merchant_aliases where space_id is null')
) refused(action,statement);
reset role;

select set_config('request.jwt.claims', json_build_object('sub',owner_id,'role','authenticated','aal','aal2')::text, true)
from people where who = 'admin';
set local role authenticated;
select throws_ok($$update merchants set status = 'approved'$$, '42501', null,
  'I9_merchant_approval_is_platform_only: an AAL2 Platform Admin still needs the governance Door');
select is_empty('select * from merchant_aliases where space_id is not null or status <> ''active''',
  'I9b_directory_admits_space_data_by_submission_or_three_spaces: the admin JWT sees no private or rejected aliases');
select is_empty('select * from space_merchant_overrides',
  'I9b_directory_admits_space_data_by_submission_or_three_spaces: the admin JWT sees no private preferences');
reset role;

select set_config('request.jwt.claims', json_build_object('sub',owner_id,'role','authenticated')::text, true)
from people where who = 'owner';
set local role authenticated;
select results_eq($$select status from merchants where id::text like 'b1800000-%'$$, $$values ('approved'::text)$$,
  'I9_merchant_approval_is_platform_only: pending, rejected and retired rows are invisible');
select is((select array_agg(pattern order by id) from merchant_aliases where id::text like 'b1810000-%'), array['BLUE TIT CAFE','Morning cafe'],
  'I9b_directory_admits_space_data_by_submission_or_three_spaces: only active global and own aliases');
select results_eq($$select space_id from merchant_submissions where id::text like 'b1820000-%'$$,
  $$select space_id from people where who = 'owner'$$,
  'I9b_directory_admits_space_data_by_submission_or_three_spaces: only own proposals');
select results_eq($$select display_name from space_merchant_overrides where merchant_id = 'b1800000-0000-4000-8000-000000000001'$$,
  $$values ('Morning cafe'::text)$$, 'I9b_directory_admits_space_data_by_submission_or_three_spaces: only own preference');

select throws_ok(statement, '42501', null, 'I9_merchant_approval_is_platform_only: owner cannot ' || action)
from (values
  ('insert a Merchant', $$insert into merchants (canonical_name,slug,status) values ('Cafe','cafe','approved')$$),
  ('approve', $$update merchants set status = 'approved'$$),
  ('delete a Merchant', 'delete from merchants'),
  ('insert a global alias', $$insert into merchant_aliases (merchant_id,kind,pattern,weight,scope)
    values ('b1800000-0000-4000-8000-000000000001','exact','CAFE',1,'global')$$),
  ('update a matched global alias', $$merge into merchant_aliases a using
    (values ('b1810000-0000-4000-8000-000000000001'::uuid)) source(id)
    on a.id = source.id when matched then update set weight = 9$$),
  ('delete a matched global alias', $$merge into merchant_aliases a using
    (values ('b1810000-0000-4000-8000-000000000001'::uuid)) source(id)
    on a.id = source.id when matched then delete$$),
  ('promote a private alias', $$update merchant_aliases set space_id = null, scope = 'global' where pattern = 'Morning cafe'$$),
  ('move an alias', $$update merchant_aliases set space_id = (select space_id from people where who = 'other') where pattern = 'Morning cafe'$$),
  ('insert a foreign alias', $$insert into merchant_aliases (merchant_id,kind,pattern,weight,scope,space_id,provider)
    select 'b1800000-0000-4000-8000-000000000001','prefix','CAFE',1,'space',space_id,'csv' from people where who = 'other'$$),
  ('submit for another Space', $$insert into merchant_submissions (space_id,kind,descriptor,proposed_name)
    select space_id,'new','CAFE','Cafe' from people where who = 'other'$$),
  ('submit a decision', $$insert into merchant_submissions (space_id,kind,descriptor,proposed_name,status)
    select space_id,'new','CAFE','Cafe','open' from people where who = 'owner'$$),
  ('decide a proposal', $$update merchant_submissions set status = 'rejected', descriptor = null, decided_at = now()$$),
  ('insert a foreign preference', $$insert into space_merchant_overrides (space_id,merchant_id,display_name)
    select space_id,'b1800000-0000-4000-8000-000000000001','Cafe' from people where who = 'other'$$),
  ('move a preference', $$update space_merchant_overrides set space_id = (select space_id from people where who = 'other')$$)
) refused(action,statement);

select is_empty(statement, 'I9_merchant_approval_is_platform_only: RLS filters ' || action)
from (values
  ('global alias updates', 'update merchant_aliases set weight = 9 where space_id is null returning id'),
  ('global alias deletes', 'delete from merchant_aliases where space_id is null returning id'),
  ('foreign alias updates', $$update merchant_aliases set weight = 9 where pattern = 'Corner cafe' returning id$$),
  ('foreign alias deletes', $$delete from merchant_aliases where pattern = 'Corner cafe' returning id$$),
  ('foreign preference updates', $$update space_merchant_overrides set display_name = 'X' where display_name = 'Corner cafe' returning space_id$$),
  ('foreign preference deletes', $$delete from space_merchant_overrides where display_name = 'Corner cafe' returning space_id$$)
) hidden(action,statement);

select throws_ok(format('update merchant_aliases set %s where pattern = %L', change, 'Morning cafe'),
  '23514', null, 'I9b_directory_admits_space_data_by_submission_or_three_spaces: Space alias refuses ' || change)
from (values ($$kind = 'regex'$$), ($$status = 'rejected'$$), ('provider = null'), ($$scope = 'global'$$)) changes(change);
select throws_ok($$update space_merchant_overrides set display_name = null, logo_path = null$$, '23514', null,
  'I9b_directory_admits_space_data_by_submission_or_three_spaces: an override needs a private value');
select throws_ok($$update space_merchant_overrides set logo_path =
  (select space_id from people where who = 'other') || '/merchant-logos/' || merchant_id || '.webp'$$, '23514', null,
  'I9b_directory_admits_space_data_by_submission_or_three_spaces: another Space cannot supply the logo');
select throws_ok($$update space_merchant_overrides set logo_path =
  space_id || '/merchant-logos/b1800000-0000-4000-8000-000000000002.webp'$$, '23514', null,
  'I9b_directory_admits_space_data_by_submission_or_three_spaces: another Merchant cannot supply the logo');
select lives_ok($$update space_merchant_overrides set logo_path =
  space_id || '/merchant-logos/' || merchant_id || '/' || gen_random_uuid() || '.webp'$$,
  'the owner can replace a private logo with a new version');
select throws_ok($$update space_merchant_overrides set logo_path =
  (select space_id from people where who = 'other') || '/merchant-logos/' || merchant_id || '/' || gen_random_uuid() || '.webp'$$,
  '23514', null, 'another Space cannot supply a versioned logo');
select throws_ok($$update space_merchant_overrides set logo_path =
  space_id || '/merchant-logos/' || gen_random_uuid() || '/' || gen_random_uuid() || '.webp'$$,
  '23514', null, 'another Merchant cannot supply a versioned logo');
select throws_ok($$update space_merchant_overrides set logo_path =
  space_id || '/merchant-logos/' || merchant_id || '/../' || gen_random_uuid() || '.webp'$$,
  '23514', null, 'a versioned logo has one filename under its Merchant');
select throws_ok($$insert into space_merchant_overrides (space_id,merchant_id,display_name)
  select space_id,merchant_id,'Duplicate' from space_merchant_overrides$$, '23505', null,
  'I9b_directory_admits_space_data_by_submission_or_three_spaces: one preference per Merchant and Space');

insert into merchant_aliases (merchant_id,kind,pattern,weight,scope,space_id,provider)
select 'b1800000-0000-4000-8000-000000000001','prefix','CAFE',1,'space',space_id,'manual' from people where who = 'owner';
update merchant_aliases set weight = 2 where pattern = 'CAFE';
select is((select weight from merchant_aliases where pattern = 'CAFE'), 2,
  'I9_merchant_approval_is_platform_only: owner creates and changes an alias');
delete from merchant_aliases where pattern = 'CAFE';
select is_empty($$select * from merchant_aliases where pattern = 'CAFE'$$,
  'I9_merchant_approval_is_platform_only: owner removes that alias');
delete from space_merchant_overrides where display_name = 'Morning cafe';
insert into space_merchant_overrides (space_id,merchant_id,logo_path)
select space_id,'b1800000-0000-4000-8000-000000000001',space_id || '/merchant-logos/b1800000-0000-4000-8000-000000000001.webp'
from people where who = 'owner';
update space_merchant_overrides set display_name = 'Breakfast';
select is((select display_name from space_merchant_overrides where logo_path is not null),'Breakfast',
  'I9b_directory_admits_space_data_by_submission_or_three_spaces: owner replaces the preference with a private logo and name');

select throws_ok(format($$insert into merchant_submissions (space_id,kind,proposed_name,descriptor,evidence)
  select space_id,%L,%L,%L,%L from people where who = 'owner'$$, kind, proposed, descriptor, evidence),
  '23514', null, 'I9_merchant_approval_is_platform_only: proposal refuses ' || reason)
from (values
  ('correction','Cafe','CAFE',null,'missing correction target'),
  ('new','Cafe',null,null,'missing descriptor'),
  ('new','','CAFE',null,'empty name'),
  ('new','   ','CAFE',null,'blank name [control:B18-NAME]'),
  ('new',repeat('x',81),'CAFE',null,'long name'),
  ('new','Cafe','CAFE',repeat('x',501),'long evidence')
) invalid(kind,proposed,descriptor,evidence,reason);

select throws_ok(format($$insert into merchant_submissions (space_id,kind,descriptor,proposed_name,domain)
  select space_id,'new','CAFE','Cafe',%L from people where who = 'owner'$$, host), '23514', null,
  'I9_merchant_approval_is_platform_only: proposal refuses domain ' || host || ' [control:B18-PROPOSAL-DOMAIN]')
from unnest(array['https://EVIL.COM/phish?x=1','example.a','www.example.com','Example.com']) host;
select throws_ok($$insert into merchant_submissions (space_id,kind,descriptor,proposed_name,merchant_id)
  select space_id,'new','CAFE','Cafe','b1800000-0000-4000-8000-000000000001' from people where who = 'owner'$$,
  '23514', null, 'I9_merchant_approval_is_platform_only: a new proposal cannot name a Merchant before approval [control:B18-TARGET]');
select lives_ok($$insert into merchant_submissions (space_id,kind,descriptor,proposed_name,merchant_id,domain)
  select space_id,'correction','CAFE','Cafe','b1800000-0000-4000-8000-000000000001','example.xn--p1ai'
  from people where who = 'owner'$$,
  'I9_merchant_approval_is_platform_only: a correction names an existing Merchant and accepts a punycode TLD');

insert into merchant_submissions (space_id,kind,descriptor,proposed_name,evidence)
select space_id,'new','PROPOSAL',repeat('x',80),repeat('y',500) from people where who = 'owner';
select is((select status from merchant_submissions where descriptor = 'PROPOSAL' and merchant_id is null and domain is null), 'open',
  'I9_merchant_approval_is_platform_only: owner submits at both bounds with an open status');
insert into merchant_submissions (space_id,kind,descriptor,proposed_name)
select space_id,'new','DECLINE','Cafe' from people where who = 'owner';
reset role;

select set_config('request.jwt.claims', json_build_object('sub',owner_id,'role','authenticated')::text, true)
from people where who = 'other';
set local role authenticated;
select is((select array_agg(pattern order by id) from merchant_aliases where id::text like 'b1810000-%'), array['BLUE TIT CAFE','Corner cafe'],
  'I9b_directory_admits_space_data_by_submission_or_three_spaces: other User sees the global alias and only their correction');
select results_eq($$select space_id from merchant_submissions$$, $$select space_id from people where who = 'other'$$,
  'I9b_directory_admits_space_data_by_submission_or_three_spaces: other User sees only their proposal');
select results_eq('select display_name from space_merchant_overrides', $$values ('Corner cafe'::text)$$,
  'I9b_directory_admits_space_data_by_submission_or_three_spaces: other User keeps their private name');
reset role;

set local role sumdoor_service;
select is((select array_agg(status order by id) from merchants where id::text like 'b1800000-%'),
  array['approved','pending','rejected','retired'], 'I9_merchant_approval_is_platform_only: service sees every state');
select is((select array_agg(weight order by id) from merchant_aliases where id::text like 'b1810000-%' and space_id is null),
  array[1,1], 'I9_merchant_approval_is_platform_only: both global aliases survive unchanged');
insert into merchant_aliases (id, merchant_id, kind, pattern, weight, scope)
  values ('b1840000-0000-4000-8000-000000000001','b1800000-0000-4000-8000-000000000001','regex','^BLUE ',1,'global');
update merchant_aliases set status = 'rejected' where id = 'b1840000-0000-4000-8000-000000000001';
select results_eq(
  $$delete from merchant_aliases where id = 'b1840000-0000-4000-8000-000000000001' returning status$$,
  $$values ('rejected'::text)$$,
  'I9_merchant_approval_is_platform_only: service creates, rejects and removes a global regex alias');
select throws_ok($$update merchant_aliases set scope = 'space' where space_id is null$$,'23514',null,
  'I9b_directory_admits_space_data_by_submission_or_three_spaces: a Space alias must have a Space');
select throws_ok($$update merchant_aliases set space_id = (select space_id from people where who = 'owner')
  where scope = 'global'$$,'23514',null,
  'I9b_directory_admits_space_data_by_submission_or_three_spaces: a global alias cannot identify a Space');

select throws_ok(format($$update merchant_submissions set %s where descriptor = 'PROPOSAL'$$, change),
  '23514',null, 'I9_merchant_approval_is_platform_only: decision refuses ' || reason)
from (values
  ($$status = 'approved', descriptor = null, evidence = null, decided_at = now()$$, 'approval without a Merchant'),
  ($$status = 'rejected', descriptor = null, evidence = null$$, 'missing decision time'),
  ($$status = 'rejected', descriptor = null, decided_at = now()$$, 'retained evidence'),
  ($$status = 'rejected', evidence = null, decided_at = now()$$, 'retained descriptor'),
  ($$status = 'rejected', descriptor = null, evidence = null, decided_at = now(), decision_note = repeat('x',501)$$, 'long note'),
  ('decided_at = now()', 'decision time while open')
) invalid(change,reason);
select throws_ok($$update merchant_submissions set status = 'rejected', descriptor = null, decided_at = now(),
  merchant_id = 'b1800000-0000-4000-8000-000000000001' where descriptor = 'DECLINE'$$, '23514', null,
  'I9_merchant_approval_is_platform_only: a rejected new proposal cannot retain a Merchant');
update merchant_submissions set status = 'approved', merchant_id = 'b1800000-0000-4000-8000-000000000001',
  descriptor = null, evidence = null, decided_at = now(), decision_note = repeat('x',500) where descriptor = 'PROPOSAL';
select is((select count(*) from merchant_submissions where status = 'approved' and proposed_name = repeat('x',80)
  and merchant_id = 'b1800000-0000-4000-8000-000000000001'
  and descriptor is null and evidence is null and decided_at is not null),1::bigint,
  'I9_merchant_approval_is_platform_only: decision clears descriptor and evidence');

insert into merchants (id,canonical_name,slug,status,wikidata_id,nsi_id) values
  ('b1830000-0000-4000-8000-000000000001','One','test-one','approved','Q901','nsi-test'),
  ('b1830000-0000-4000-8000-000000000002','Two','test-two','approved',null,null),
  ('b1830000-0000-4000-8000-000000000003','Three','test-three','approved',null,null);
select throws_ok($$update merchants set wikidata_id = 'Q901' where slug = 'test-two'$$, '23505',null,
  'I9_merchant_approval_is_platform_only: active Wikidata IDs are unique');
select throws_ok($$update merchants set nsi_id = 'nsi-test' where slug = 'test-two'$$, '23505',null,
  'I9_merchant_approval_is_platform_only: active NSI IDs are unique');
select throws_ok(format($$update merchants set %s where slug = 'test-one'$$, change), '23514',null,
  'I9_merchant_approval_is_platform_only: directory refuses ' || reason)
from (values
  ($$domain = 'www.example.com'$$,'www prefix'),
  ($$domain = 'Example.com'$$,'upper case'),
  ($$domain = 'example.com/a'$$,'URL path'),
  ($$domain = 'example.a'$$,'one-letter TLD [control:B18-DOMAIN]'),
  ($$domain = 'example.a1'$$,'digit in a plain TLD'),
  ($$domain = 'example.a-b'$$,'hyphen in a plain TLD'),
  ($$logo_source = 'admin'$$,'incomplete logo'),
  ($$logo_source = 'admin', logo_path = '', logo_etag = 'v1'$$,'empty logo path [control:B18-LOGO]'),
  ($$logo_source = 'admin', logo_path = '  ', logo_etag = 'v1'$$,'blank logo path'),
  ($$logo_source = 'admin', logo_path = 'cafe.webp', logo_etag = ''$$,'empty logo version'),
  ($$logo_source = 'admin', logo_path = 'cafe.webp', logo_etag = '  '$$,'blank logo version'),
  ($$mcc = array['5812',null]$$,'null MCC'),
  ($$country_codes = array[['GB'],['DE']]$$,'nested countries'),
  ($$status = 'retired', merged_into = id$$,'self merge'),
  ($$merged_into = 'b1830000-0000-4000-8000-000000000002'$$,'active loser')
) invalid(change,reason);
select lives_ok(format($$update merchants set domain = %L, logo_source = 'admin', logo_path = 'cafe.webp', logo_etag = 'v1'
  where slug = 'test-one'$$, host), 'I9_merchant_approval_is_platform_only: directory accepts a complete logo and ' || host)
from unnest(array['example.co.uk','example.xn--p1ai']) host;
select throws_ok(format($$update merchants set status = 'retired', merged_into = %L where slug = 'test-one'$$, id),
  '23514', null, 'I9_merchant_approval_is_platform_only: cannot merge into a ' || status || ' Merchant')
from merchants where id::text like 'b1800000-%' and status <> 'approved';
select throws_ok($$update merchants set status = 'retired', merged_into =
  case slug when 'test-one' then 'b1830000-0000-4000-8000-000000000002'::uuid else 'b1830000-0000-4000-8000-000000000001' end
  where slug in ('test-one','test-two')$$, '23514', null, 'I9_merchant_approval_is_platform_only: one statement cannot create a cycle');
select throws_ok($$update merchants set status = 'retired', merged_into = case slug
    when 'test-one' then 'b1830000-0000-4000-8000-000000000002'::uuid
    when 'test-two' then 'b1830000-0000-4000-8000-000000000003'::uuid
    when 'test-three' then 'b1830000-0000-4000-8000-000000000001'::uuid end
  where slug in ('test-one','test-two','test-three')$$, '23514', null,
  'I9_merchant_approval_is_platform_only: one statement cannot create a three-way cycle');
update merchants set status = 'retired', merged_into = 'b1830000-0000-4000-8000-000000000002' where slug = 'test-one';
select throws_ok($$update merchants set status = 'approved', merged_into = null where slug = 'test-one'$$, '23514',null,
  'I9_merchant_approval_is_platform_only: a merged Merchant cannot return');
select throws_ok($$update merchants set merged_into = null where slug = 'test-one'$$, '23514',null,
  'I9_merchant_approval_is_platform_only: cannot clear the winner before changing status');
select throws_ok($$update merchants set status = 'retired', merged_into = 'b1830000-0000-4000-8000-000000000001'
  where slug = 'test-two'$$, '23514',null, 'I9_merchant_approval_is_platform_only: cannot close a cycle through a retired loser');
update merchants set wikidata_id = 'Q901', nsi_id = 'nsi-test' where slug = 'test-two';
select is((select count(*) from merchants where wikidata_id = 'Q901' and nsi_id = 'nsi-test'),2::bigint,
  'I9_merchant_approval_is_platform_only: retired rows allow both IDs to be reused');
select throws_ok($$update merchants set status = 'retired', merged_into = 'b1830000-0000-4000-8000-000000000003'
  where slug = 'test-two'$$, '23514', null,
  'I9_merchant_approval_is_platform_only: a winner cannot become a loser in a merge chain [control:B18-WINNER]');

with winners as (
  insert into merchants (canonical_name,slug,status)
  select name, 'winner-' || name, 'approved' from unnest(array['pending','rejected','retired','batch']) name
  returning canonical_name, id
)
insert into merchants (canonical_name,slug,status,merged_into)
select canonical_name, 'loser-' || canonical_name, 'retired', id from winners;
select throws_ok(format('update merchants set status = %L where slug = %L', status, 'winner-' || status),
  '23514', null, 'I9_merchant_approval_is_platform_only: a winner cannot become ' || status)
from unnest(array['pending','rejected','retired']) status;
select throws_ok($$update merchants set status = 'retired' where slug in ('winner-batch','test-three')$$,
  '23514', null, 'I9_merchant_approval_is_platform_only: a batch cannot retire a winner');
reset role;

select results_eq(
  $$select rolname::text collate "default" from pg_roles
    where rolname in ('anon','authenticated','sumdoor_api','sumdoor_jobs','sumdoor_service')
      and has_function_privilege(rolname,'private.assignment_merge_winners(uuid)','execute')$$,
  $$values ('authenticated'::text)$$, 'Only the User role can look up assignment merges');
insert into public.activities (id, space_id, type, band, priority, actor_kind, actor_id, undo, dedup_key, correlation_id)
select 'b1890000-0000-4000-8000-000000000001', space_id, 'merchant_assigned', 'audit', 4, 'user', owner_id,
  '{"alias":{"before":"b1830000-0000-4000-8000-000000000001"},"rows":[]}', 'alias', 'assignment'
from people where who = 'owner';
with created as (
  insert into public.rules (space_id, name, priority, effective_from, conditions, actions)
  select space_id, 'Orchard', 0, current_date, '{"all":[{"field":"currency","values":["EUR"]}]}',
    '{"displayName":"Fruit"}' from people where who = 'owner'
  returning id, space_id
)
insert into public.rule_runs (id, space_id, rule_id, mutation_id, request_hash, preview_revision, target_ids, status, undo)
select 'b1890000-0000-4000-8000-000000000003', space_id, id, gen_random_uuid(), 'request', 'revision',
  array[gen_random_uuid()], 'completed',
  '{"rows":[{"before":{"merchantId":"b1830000-0000-4000-8000-000000000001"}}]}' from created;
insert into public.activities (id, space_id, type, band, priority, actor_kind, payload, dedup_key, correlation_id)
select 'b1890000-0000-4000-8000-000000000002', space_id, 'rule_applied', 'audit', 4, 'system',
  '{"ruleRunId":"b1890000-0000-4000-8000-000000000003"}', 'rule', 'application' from people where who = 'owner';
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub',owner_id,'role','authenticated')::text, true)
from people where who = 'other';
select is_empty($$select * from private.assignment_merge_winners('b1890000-0000-4000-8000-000000000001')$$,
  'Another Space cannot read the assignment');
select is_empty($$select * from private.assignment_merge_winners('b1890000-0000-4000-8000-000000000002')$$,
  'Another Space cannot read the Rule run');
select set_config('request.jwt.claims', json_build_object('sub',owner_id,'role','authenticated')::text, true)
from people where who = 'owner';
select results_eq($$select * from private.assignment_merge_winners('b1890000-0000-4000-8000-000000000001')$$,
  $$values ('b1830000-0000-4000-8000-000000000001'::uuid, 'b1830000-0000-4000-8000-000000000002'::uuid)$$,
  'The owner gets only the merge in the assignment alias');
select results_eq($$select * from private.assignment_merge_winners('b1890000-0000-4000-8000-000000000002')$$,
  $$values ('b1830000-0000-4000-8000-000000000001'::uuid, 'b1830000-0000-4000-8000-000000000002'::uuid)$$,
  'The owner gets the merge for the original Merchant in the Rule run');
select is_empty($$select * from merchants where slug = 'test-one'$$,
  'The retired Merchant stays hidden');
reset role;

insert into categories (space_id,name) select space_id,'Private cafe' from people where who = 'owner';
select throws_ok($$update merchants set default_category_id =
  (select id from categories where name = 'Private cafe') where slug = 'test-two'$$, '23514', null,
  'I9b_directory_admits_space_data_by_submission_or_three_spaces: a private Category cannot enter the directory');

select throws_ok(format('update public.transactions set %s where id = (select id from transactions limit 1)', change),
  '23514',null,'I9_merchant_approval_is_platform_only: invalid Transaction evidence ' || change)
from (values
  ($$merchant_source = 'unknown'$$),
  ($$merchant_source = 'descriptor', merchant_confidence = -1$$),
  ($$merchant_source = 'descriptor', merchant_confidence = 101$$)
) bad(change);
select throws_ok($$update public.transactions set merchant_id = 'b1800000-0000-4000-8000-000000000001',
  merchant_source = null, merchant_confidence = null where id = (select id from transactions limit 1)$$, '23514', null,
  'I9_merchant_approval_is_platform_only: a Merchant ID requires a source [control:B18-ID-SOURCE]');
select throws_ok($$update public.transactions set merchant_confidence = 99, merchant_source = null, merchant_id = null
  where id = (select id from transactions limit 1)$$, '23514', null,
  'I9_merchant_approval_is_platform_only: confidence requires a source [control:B18-CONFIDENCE-SOURCE]');
select results_eq($$update public.transactions set merchant_id = null, merchant_source = 'descriptor', merchant_confidence = 50
  where id = (select id from transactions limit 1) returning merchant_id, merchant_source, merchant_confidence$$,
  $$values (null::uuid, 'descriptor'::text, 50::smallint)$$,
  'I9_merchant_approval_is_platform_only: a descriptor can have confidence without a Merchant');
select results_eq($$update public.transactions set merchant_id = 'b1800000-0000-4000-8000-000000000001',
  merchant_source = 'user', merchant_confidence = null where id = (select id from transactions limit 1)
  returning merchant_id, merchant_source, merchant_confidence$$,
  $$values ('b1800000-0000-4000-8000-000000000001'::uuid, 'user'::text, null::smallint)$$,
  'I9_merchant_approval_is_platform_only: a User can select a Merchant without confidence');
select throws_ok($$update public.transactions set merchant_id = 'b1890000-0000-4000-8000-000000000000', merchant_source = 'user'
  where id = (select id from transactions limit 1)$$,'23503',null,
  'I9_merchant_approval_is_platform_only: the Transaction must reference an existing Merchant');

delete from auth.users where id = (select owner_id from people where who = 'owner');
select results_eq(
  $$ select (select count(*) from merchants where id::text like 'b1800000-%'),
            (select count(*) from merchant_aliases where id::text like 'b1810000-%' and space_id is null),
            (select count(*) from merchant_aliases where space_id = p.space_id),
            (select count(*) from merchant_submissions where space_id = p.space_id),
            (select count(*) from space_merchant_overrides where space_id = p.space_id)
     from people p where who in ('owner','other') order by who desc $$,
  $$ values (4::bigint,2::bigint,0::bigint,0::bigint,0::bigint),(4,2,1,1,1) $$,
  'I9b_directory_admits_space_data_by_submission_or_three_spaces: erasure preserves global rows and the other Space');

select * from finish();
rollback;
