-- Context: Access · Platform · Block: B02 · Band: 90–99 (spine)
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
grant usage on schema extensions to sumdoor_api;
grant sumdoor_api, sumdoor_service, sumdoor_jobs to postgres with set true, inherit false;

select plan(35);

insert into auth.users (id, email) values
  ('11111111-1111-4111-8111-111111111111', 'temp-owner@test.sumdoor.localhost'),
  ('22222222-2222-4222-8222-222222222222', 'temp-other@test.sumdoor.localhost');
create temporary table actor on commit drop as
  select case s.owner_id when '11111111-1111-4111-8111-111111111111' then 'owner' else 'other' end as who,
         s.id as space_id,
         json_build_object('sub', s.owner_id, 'role', 'authenticated', 'aal', 'aal1')::text as claims
  from public.spaces s
  where s.owner_id in ('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222');
grant select on actor to public;
insert into public.accounts (id, space_id, name, kind, classification, currency) values
  ('aaaaaaaa-9300-4000-8000-000000000001', (select space_id from actor where who = 'owner'), 'Temp owner', 'checking', 'asset', 'GBP');
insert into public.transactions (id, space_id, account_id, booked_date, amount_minor, currency, status, raw_description) values
  ('aaaaaaaa-9300-4000-8000-0000000000f1', (select space_id from actor where who = 'owner'),
   'aaaaaaaa-9300-4000-8000-000000000001', '2026-06-01', -100, 'GBP', 'posted', 'QUILLFEATHER SUPERMARKET');

select is(
  has_database_privilege(role, current_database(), 'TEMPORARY'), false, role || ' holds no TEMPORARY on the database'
) from unnest(array[
  'anon', 'authenticated', 'authenticator', 'service_role', 'sumdoor_api', 'sumdoor_jobs', 'sumdoor_service'
]) as role order by role;
select is_empty(
  $$ select a.privilege_type from pg_database d cross join lateral aclexplode(d.datacl) a
     where d.datname = current_database() and a.grantee = 0 and a.privilege_type = 'TEMPORARY' $$,
  'PUBLIC holds no TEMPORARY on the database'
);
select ok(has_database_privilege('authenticated', current_database(), 'CONNECT'), 'PUBLIC keeps CONNECT');

create function pg_temp.temporary_objects_refused(role text) returns setof text language plpgsql as $$
declare
  statement text;
begin
  foreach statement in array array[
    'create domain pg_temp.text as pg_catalog.text',
    'create function pg_temp.probe() returns integer language sql as ''select 1''',
    'create temporary table probe (id integer)'
  ] loop
    perform set_config('role', role, true);
    return next extensions.throws_ok(statement, '42501', null, 'DENY ' || role || ' · ' || statement);
    reset role;
  end loop;
end;
$$;
select pg_temp.temporary_objects_refused(role)
from unnest(array['anon', 'authenticated', 'sumdoor_api', 'sumdoor_jobs', 'sumdoor_service']) as role;

select set_config('request.jwt.claims', (select claims from actor where who = 'owner'), true);
set local role authenticated;
select results_eq(
  'select private.space_ids_for_user()', $$ select space_id from actor where who = 'owner' $$,
  'ALLOW owner · space_ids_for_user gives their own Space only'
);
select results_eq(
  'select private.owns_space(space_id) from actor order by who desc', array[true, false],
  'ALLOW owner, DENY other User · owns_space'
);
select results_eq(
  $$ select private.search_transaction_ids(space_id, 'fts', 'quillfeather') from actor where who = 'owner' $$,
  $$ values ('aaaaaaaa-9300-4000-8000-0000000000f1'::uuid) $$,
  'ALLOW owner · search_transaction_ids gives the row of their own Space'
);
reset role;

do $$
begin
  execute format('grant temporary on database %I to authenticated', current_database());
end
$$;
set local role authenticated;
create function pg_temp.record_role() returns boolean language sql as
  $$ select set_config('probe.shadow_role', current_user, true) is not null $$;
reset role;
create function pg_temp.shadow_check_role(type_name text, call text) returns text language plpgsql as $$
begin
  perform set_config('probe.shadow_role', '', true);
  perform set_config('role', 'authenticated', true);
  execute format(
    'create domain pg_temp.%1$I as pg_catalog.%1$I check (pg_temp.record_role())', type_name
  );
  discard plans;
  execute call;
  execute format('drop domain pg_temp.%I', type_name);
  reset role;
  return current_setting('probe.shadow_role');
end;
$$;
select is(
  pg_temp.shadow_check_role(type_name, call), 'postgres',
  'planted: with TEMPORARY, pg_temp.' || type_name || ' that authenticated makes runs its CHECK as postgres in ' || helper
)
from (values
  ('owns_space', $$ select private.owns_space(space_id) from actor where who = 'owner' $$),
  ('space_ids_for_user', 'select private.space_ids_for_user()'),
  ('search_transaction_ids',
   $$ select private.search_transaction_ids(space_id, 'fts', 'quillfeather') from actor where who = 'owner' $$)
) as helpers (helper, call)
cross join unnest(array['uuid', 'jsonb']) as type_name
order by helper, type_name;
do $$
begin
  execute format('revoke temporary on database %I from authenticated', current_database());
end
$$;
set local role authenticated;
select throws_ok(
  format('create domain pg_temp.%1$I as pg_catalog.%1$I', type_name), '42501', null,
  'without TEMPORARY, authenticated cannot make the type that shadows ' || type_name
) from unnest(array['uuid', 'jsonb']) as type_name order by type_name;
reset role;

select * from finish();
rollback;
