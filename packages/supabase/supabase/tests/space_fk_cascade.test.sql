-- Context: Access · Platform · Block: B02/S3 · Band: 00–09
-- The cascade rule (ADR 0022 D3; DZ-81): a Space leaves with its auth user, so every foreign key from
-- a Space table to `spaces` or `users` (or `auth.users`) is ON DELETE CASCADE, and every foreign key
-- from a global table to them is ON DELETE SET NULL, so a global row outlives the User who touched
-- it. A table is global when every rule of its retention clause keeps `global`; any other table,
-- a table without a clause included, is held to the Space rule. A partitioned table is judged once,
-- on its root constraint and by its root's clause: a partition carries no clause of its own and its
-- foreign keys are clones of the root's, as purpose.test.sql and retention.test.sql skip partitions.
-- Planted controls prove both directions go red.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;

select plan(5);

create function pg_temp.is_global(rel regclass) returns boolean language sql as $$
  select coalesce(
    (select bool_and(r ->> 'keep' = 'global')
     from jsonb_array_elements(
       substring(obj_description(rel, 'pg_class') from 'retention: (\{.*\})\s*$')::jsonb -> 'rules') r),
    false)
$$;

create function pg_temp.person_fks() returns table (tbl text, fk text, target text, on_delete text)
language sql as $$
  select con.conrelid::regclass::text, con.conname::text, con.confrelid::regclass::text,
         case con.confdeltype when 'c' then 'cascade' when 'n' then 'set null' when 'd' then 'set default'
                              when 'r' then 'restrict' else 'no action' end
  from pg_constraint con
  join pg_class c on c.oid = con.conrelid
  where con.contype = 'f'
    and con.conparentid = 0
    and c.relnamespace in ('public'::regnamespace, 'private'::regnamespace)
    and con.confrelid in ('public.spaces'::regclass, 'public.users'::regclass, 'auth.users'::regclass)
$$;

create function pg_temp.fk_problems() returns setof text language sql as $$
  select f.tbl || '.' || f.fk || ' → ' || f.target || ' is ON DELETE ' || upper(f.on_delete) || '; '
         || case when pg_temp.is_global(f.tbl::regclass) then 'a global table needs SET NULL'
                 else 'a Space table needs CASCADE' end
  from pg_temp.person_fks() f
  where f.on_delete <> case when pg_temp.is_global(f.tbl::regclass) then 'set null' else 'cascade' end
$$;

select is_empty('select * from pg_temp.fk_problems()',
  'every FK from a Space table to spaces or users cascades; every FK from a global table sets null');
-- Each key with the table it points at: only `users` references auth.users, so every other row leaves
-- through `users` or `spaces`, and a key retargeted past them reds here.
select set_eq(
  $$ select tbl || '.' || fk || ' → ' || target || ':' || on_delete from pg_temp.person_fks() $$,
  array[
    'users.users_id_fkey → auth.users:cascade',
    'spaces.spaces_owner_id_fkey → users:cascade',
    'private.platform_admin.platform_admin_user_id_fkey → users:cascade',
    'private.platform_settings.platform_settings_updated_by_fkey → users:set null',
    'private.api_keys.api_keys_space_id_fkey → spaces:cascade',
    'private.api_keys.api_keys_user_id_fkey → users:cascade',
    'private.oauth_codes.oauth_codes_user_id_fkey → users:cascade',
    'private.oauth_codes.oauth_codes_space_id_fkey → spaces:cascade',
    'private.oauth_tokens.oauth_tokens_user_id_fkey → users:cascade',
    'private.oauth_tokens.oauth_tokens_space_id_fkey → spaces:cascade',
    'private.saltedge_customers.saltedge_customers_space_id_fkey → spaces:cascade',
    'rules.rules_space_id_fkey → spaces:cascade',
    'rule_runs.rule_runs_space_id_fkey → spaces:cascade',
    'categories.categories_space_id_fkey → spaces:cascade',
    'merchant_aliases.merchant_aliases_space_id_fkey → spaces:cascade',
    'merchant_submissions.merchant_submissions_space_id_fkey → spaces:cascade',
    'space_merchant_overrides.space_merchant_overrides_space_id_fkey → spaces:cascade',
    'wallets.wallets_space_id_fkey → spaces:cascade',
    'accounts.accounts_space_id_fkey → spaces:cascade',
    'private.account_identifiers.account_identifiers_space_id_fkey → spaces:cascade',
    'account_balances_daily.account_balances_daily_space_id_fkey → spaces:cascade',
    'valuations.valuations_space_id_fkey → spaces:cascade',
    'transactions.transactions_space_id_fkey → spaces:cascade',
    'recurring_series.recurring_series_space_id_fkey → spaces:cascade',
    'recurring_events.recurring_events_space_id_fkey → spaces:cascade',
    'recurring_rejections.recurring_rejections_space_id_fkey → spaces:cascade',
    'bill_occurrences.bill_occurrences_space_id_fkey → spaces:cascade',
    'duplicate_candidates.duplicate_candidates_space_id_fkey → spaces:cascade',
    'reconciliations.reconciliations_space_id_fkey → spaces:cascade',
    'transfers.transfers_space_id_fkey → spaces:cascade',
    'transfer_suggestions.transfer_suggestions_space_id_fkey → spaces:cascade',
    'rejected_transfers.rejected_transfers_space_id_fkey → spaces:cascade',
    'transaction_splits.transaction_splits_space_id_fkey → spaces:cascade',
    'tags.tags_space_id_fkey → spaces:cascade',
    'transaction_tags.transaction_tags_space_id_fkey → spaces:cascade',
    'inbox_items.inbox_items_space_id_fkey → spaces:cascade',
    'match_suggestions.match_suggestions_space_id_fkey → spaces:cascade',
    'inbox_blocklist.inbox_blocklist_space_id_fkey → spaces:cascade',
    'attachments.attachments_space_id_fkey → spaces:cascade',
    'exports.exports_space_id_fkey → spaces:cascade',
    'rollups_monthly.rollups_monthly_space_id_fkey → spaces:cascade',
    'import_batches.import_batches_space_id_fkey → spaces:cascade',
    'base_currency_runs.base_currency_runs_space_id_fkey → spaces:cascade',
    'notification_settings.notification_settings_space_id_fkey → spaces:cascade',
    'notification_deliveries.notification_deliveries_space_id_fkey → spaces:cascade',
    'activities.activities_space_id_fkey → spaces:cascade',
    'activities.activities_user_id_fkey → users:cascade'
  ],
  'the foreign keys to spaces and users are the ones the contracts name, each pointing at the table its contract names'
);

-- Planted controls.
create table public.fk_probe_space (
  space_id uuid not null references public.spaces (id),
  user_id uuid references public.users (id) on delete restrict
);
comment on table public.fk_probe_space is 'x retention: {"rules":[{"keep":"space_life","action":"delete"}],"export":true}';
create table public.fk_probe_global (updated_by uuid references public.users (id) on delete cascade);
comment on table public.fk_probe_global is 'x retention: {"rules":[{"keep":"global","action":"delete"}],"export":false}';
create table private.fk_probe_unclassified (owner uuid references auth.users (id) on delete set null);

select set_eq('select * from pg_temp.fk_problems()',
  array[
    'fk_probe_space.fk_probe_space_space_id_fkey → spaces is ON DELETE NO ACTION; a Space table needs CASCADE',
    'fk_probe_space.fk_probe_space_user_id_fkey → users is ON DELETE RESTRICT; a Space table needs CASCADE',
    'fk_probe_global.fk_probe_global_updated_by_fkey → users is ON DELETE CASCADE; a global table needs SET NULL',
    'private.fk_probe_unclassified.fk_probe_unclassified_owner_fkey → auth.users is ON DELETE SET NULL; a Space table needs CASCADE'
  ],
  'planted: a Space table that does not cascade, a global table that cascades and a table without a clause are named'
);

-- Planted partitioned tables: a global one whose foreign key sets null, and a Space one whose
-- foreign key does not cascade. Each has one partition, which carries no clause and a cloned key.
create table public.fk_probe_part_global (
  k int not null,
  updated_by uuid references public.users (id) on delete set null
) partition by list (k);
comment on table public.fk_probe_part_global is 'x retention: {"rules":[{"keep":"global","action":"delete"}],"export":false}';
create table public.fk_probe_part_global_p1 partition of public.fk_probe_part_global for values in (1);
create table public.fk_probe_part_space (
  k int not null,
  space_id uuid not null references public.spaces (id)
) partition by list (k);
comment on table public.fk_probe_part_space is 'x retention: {"rules":[{"keep":"space_life","action":"delete"}],"export":true}';
create table public.fk_probe_part_space_p1 partition of public.fk_probe_part_space for values in (1);
select set_eq(
  $$ select p from pg_temp.fk_problems() p where p like 'fk\_probe\_part\_%' $$,
  array['fk_probe_part_space.fk_probe_part_space_space_id_fkey → spaces is ON DELETE NO ACTION; a Space table needs CASCADE'],
  'planted: a partitioned table is judged once, on its root; its partitions'' cloned keys are not judged again'
);

-- End to end: the auth user's deletion empties every table that holds the Space.
insert into auth.users (id, email) values ('11111111-1111-4111-8111-111111111111', 'cascade@test.sumdoor.localhost');
delete from auth.users where id = '11111111-1111-4111-8111-111111111111';
select results_eq(
  $$ select (select count(*)::int from public.users where id = '11111111-1111-4111-8111-111111111111'),
            (select count(*)::int from public.spaces where owner_id = '11111111-1111-4111-8111-111111111111') $$,
  $$ values (0, 0) $$,
  'deleting the auth user deletes the users row and the Space'
);

select * from finish();
rollback;
