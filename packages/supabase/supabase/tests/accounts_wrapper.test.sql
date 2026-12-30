-- Context: Ledger · Block: B23/S2 · Band: 10–17
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
grant sumdoor_service, sumdoor_jobs to postgres with set true, inherit false;

select plan(20);
select col_is_null('public', 'accounts', 'wrapper_code', 'Wrapper is optional');
select col_hasnt_default('public', 'accounts', 'wrapper_code', 'no automatic Wrapper');
select ok((select relrowsecurity and relforcerowsecurity from pg_class where oid = 'public.accounts'::regclass),
  'Account isolation is forced');
select ok((select confdeltype = 'r' from pg_constraint where conrelid = 'public.accounts'::regclass
  and confrelid = 'public.account_wrappers'::regclass), 'deletion of a referenced Wrapper is restricted');
select has_index('public', 'accounts', 'accounts_wrapper_code_idx', array['wrapper_code'], 'Wrapper lookup index');

select table_privs_are('public', 'accounts', r, array['SELECT','INSERT','UPDATE','DELETE'], r || ' retains Account grants')
from unnest(array['authenticated','sumdoor_service','sumdoor_jobs']) r;
select table_privs_are('public', 'account_wrappers', r, array['SELECT'], r || ' can only read the catalogue')
from unnest(array['authenticated','sumdoor_service','sumdoor_jobs']) r;
select ok(not exists (
  select 1 from pg_class c, lateral aclexplode(c.relacl) a
  where c.oid in ('public.accounts'::regclass, 'public.account_wrappers'::regclass)
    and a.grantee in (0, 'anon'::regrole::oid, 'sumdoor_api'::regrole::oid)
), 'no public, anon or direct API grants');

insert into auth.users (id, email) values
  ('33111111-1111-4111-8111-111111111111', 'wrapper-owner@test.sumdoor.localhost'),
  ('33222222-2222-4222-8222-222222222222', 'wrapper-other@test.sumdoor.localhost');

set local role authenticated;
set local request.jwt.claims = '{"sub":"33111111-1111-4111-8111-111111111111","role":"authenticated"}';
insert into public.accounts (id, space_id, name, kind, classification, currency)
  select '33333333-3333-4333-8333-333333333333', id, 'Savings', 'savings', 'asset', 'GBP' from public.spaces;
select is((select wrapper_code from public.accounts), null::text, 'the owner can omit the Wrapper');
select throws_ok($$update public.accounts set wrapper_code = 'absent'$$, '23503', null, 'unknown code refused');
update public.accounts set wrapper_code = 'gb.isa.cash';
select is((select wrapper_code from public.accounts where kind = 'savings'), 'gb.isa.cash', 'owner reads the Wrapper with the original kind');
select throws_ok($$delete from public.account_wrappers where code = 'gb.isa.cash'$$, '42501', null, 'catalogue is read only');

set local request.jwt.claims = '{"sub":"33222222-2222-4222-8222-222222222222","role":"authenticated"}';
select is_empty($$select wrapper_code from public.accounts$$, 'another Space cannot read the Wrapper');
select is_empty($$update public.accounts set wrapper_code = null returning id$$, 'another Space cannot clear the Wrapper');
reset role;
select throws_ok($$delete from public.account_wrappers where code = 'gb.isa.cash'$$, '23503', null, 'catalogue deletion cannot cascade');
set local role sumdoor_jobs;
select is((select wrapper_code from public.accounts where id = '33333333-3333-4333-8333-333333333333'),
  'gb.isa.cash', 'job still reads the reference');
reset role;
select * from finish();
rollback;
