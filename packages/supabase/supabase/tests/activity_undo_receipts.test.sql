-- Context: Notifications & Audit · Block: B09/S6 · Band: 85–89
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
select plan(9);

select ok((select relrowsecurity and relforcerowsecurity from pg_class
  where oid = 'public.activity_undo_receipts'::regclass), 'receipts force RLS');
select results_eq(
  $$ select r || ':' || p
     from unnest(array['anon','authenticated','sumdoor_api','sumdoor_service','sumdoor_jobs']) r,
          unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p
     where has_table_privilege(r, 'public.activity_undo_receipts', p) order by 1 $$,
  $$ values ('authenticated:INSERT'), ('authenticated:SELECT'), ('sumdoor_service:SELECT') $$,
  'only the caller reserves a receipt, service read-back only'
);

insert into auth.users (id, email) values
  ('81111111-1111-4111-8111-111111111111', 'undo-a@test.sumdoor.localhost'),
  ('82222222-2222-4222-8222-222222222222', 'undo-b@test.sumdoor.localhost');
create temporary table sources on commit drop as
  select id as space_id, gen_random_uuid() as activity_id, owner_id,
    owner_id = '81111111-1111-4111-8111-111111111111' as own
  from public.spaces where owner_id in
    ('81111111-1111-4111-8111-111111111111','82222222-2222-4222-8222-222222222222');
grant select on sources to authenticated;
insert into public.activities (id, space_id, type, band, priority, actor_kind, actor_id, dedup_key, correlation_id)
  select activity_id, space_id, 'transaction_updated', 'audit', 4, 'user', owner_id, 'key', 'corr' from sources;

select set_config('request.jwt.claims', '{"sub":"81111111-1111-4111-8111-111111111111","role":"authenticated"}', true);
set local role authenticated;
select throws_ok($$insert into activity_undo_receipts select space_id, activity_id from sources where not own$$,
  '42501', null, 'cannot reserve another Space receipt');
select throws_ok($$insert into activity_undo_receipts select a.space_id, b.activity_id from sources a, sources b where a.own and not b.own$$,
  '23503', null, 'foreign key requires the same Space');
select lives_ok($$insert into activity_undo_receipts select space_id, activity_id from sources where own$$, 'own receipt');
select throws_ok($$insert into activity_undo_receipts select space_id, activity_id from sources where own$$,
  '23505', null, 'a second receipt conflicts');
select is((select count(*) from activity_undo_receipts), 1::bigint, 'owner reads receipt');
select set_config('request.jwt.claims', '{"sub":"82222222-2222-4222-8222-222222222222","role":"authenticated"}', true);
select is((select count(*) from activity_undo_receipts), 0::bigint, 'space_isolation_activity_undo_receipts');
reset role;
delete from auth.users where id = '81111111-1111-4111-8111-111111111111';
select is((select count(*) from activity_undo_receipts where activity_id in (select activity_id from sources)), 0::bigint, 'erasure cascades');
select * from finish();
rollback;
