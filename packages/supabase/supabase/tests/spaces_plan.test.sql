-- Context: Access · Block: B02/S2 · Band: 00–09
-- spaces.plan is the Space's entitlement set, written only by the billing service and the superadmin
-- door as nech_service on a service transaction (DZ-79, ADR 0020 D4, ADR 0009 D4; DS-72): the owner
-- and nech_jobs get 42501, a value outside the vocabulary gets 23514, nech_service succeeds.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
-- The acting roles below call pgTAP as themselves: its functions belong to supabase_admin and stay
-- executable by PUBLIC.
-- The owner may administer the runtime roles but not act as them (PostgreSQL 16+; AGENTS.md §9).
grant nech_api, nech_service, nech_jobs to postgres with set true, inherit false;

select plan(15);

insert into auth.users (id, email) values
  ('11111111-1111-4111-8111-111111111111', 'plan-owner@test.nech.localhost');

select col_default_is('public', 'spaces', 'plan', 'beta'::text, 'plan defaults to beta');
select col_not_null('public', 'spaces', 'plan', 'plan is not null');

-- Column privileges: plan is in nech_service's UPDATE list and in neither authenticated's nor
-- nech_jobs'. (service_role, owner-run tooling only, keeps Supabase's default grants in public.)
select ok(
  not has_column_privilege('authenticated', 'public.spaces', 'plan', 'UPDATE'),
  'authenticated holds no UPDATE on spaces.plan'
);
select ok(
  not has_column_privilege('nech_jobs', 'public.spaces', 'plan', 'UPDATE'),
  'nech_jobs holds no UPDATE on spaces.plan'
);
select ok(
  has_column_privilege('nech_service', 'public.spaces', 'plan', 'UPDATE'),
  'nech_service holds UPDATE on spaces.plan'
);

-- 1. The owner, through RLS: 42501.
select set_config('request.jwt.claims',
  '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);
set local role authenticated;
select throws_ok(
  $$ update public.spaces set plan = 'connected' $$,
  '42501', null, 'the owner''s update spaces set plan = ''connected'' answers 42501'
);
-- Control: the same owner may update a column the grant lists.
select lives_ok(
  $$ update public.spaces set settings = '{"sankey_basis":"accrual"}' $$,
  'control: the owner updates settings on the same row'
);
reset role;
select is(
  (select settings ->> 'sankey_basis' from public.spaces
   where owner_id = '11111111-1111-4111-8111-111111111111'),
  'accrual', 'control: the owner''s settings update landed'
);

-- 2. nech_jobs: 42501.
set local role nech_jobs;
select throws_ok(
  $$ update public.spaces set plan = 'connected'
     where owner_id = '11111111-1111-4111-8111-111111111111' $$,
  '42501', null, 'the same update as nech_jobs answers 42501'
);
reset role;

-- 3 and 4. A service transaction: nech_api switches to nech_service (SET LOCAL ROLE; here the test
-- switches directly, since the owner holds SET on both for this transaction only).
set local role nech_service;
select throws_ok(
  $$ update public.spaces set plan = 'gold'
     where owner_id = '11111111-1111-4111-8111-111111111111' $$,
  '23514', null, 'a plan outside the vocabulary answers 23514'
);
select lives_ok(
  $$ update public.spaces set plan = 'connected'
     where owner_id = '11111111-1111-4111-8111-111111111111' $$,
  'nech_service on a service transaction sets plan = connected'
);
reset role;
select is(
  (select plan from public.spaces where owner_id = '11111111-1111-4111-8111-111111111111'),
  'connected', 'and the plan reads back as connected'
);

set local role nech_service;
select lives_ok(
  $$ do $d$
     declare
       v text;
     begin
       foreach v in array array['beta', 'trial', 'core', 'connected', 'comp', 'lapsed'] loop
         update public.spaces set plan = v where owner_id = '11111111-1111-4111-8111-111111111111';
       end loop;
     end
     $d$ $$,
  'every value of the vocabulary passes the CHECK'
);
select throws_ok(
  $$ update public.spaces set plan = null
     where owner_id = '11111111-1111-4111-8111-111111111111' $$,
  '23502', null, 'plan cannot be cleared'
);
reset role;

-- nech_api on its own holds nothing: the same update without the role switch is refused.
grant usage on schema extensions to nech_api;
set local role nech_api;
select throws_ok(
  $$ update public.spaces set plan = 'connected'
     where owner_id = '11111111-1111-4111-8111-111111111111' $$,
  '42501', null, 'nech_api without SET LOCAL ROLE answers 42501'
);
reset role;

select * from finish();
rollback;
