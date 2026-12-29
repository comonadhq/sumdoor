-- stack lane: c
-- Context: Enrichment · Block: B18/S9 · Band: 35–39 · Hand-written from schemas/39_rule_merchant_locks.sql

create function private.lock_rule_merchants(merchant_ids uuid[])
returns boolean
language sql
security definer
set search_path = ''
as $$
  select count(*) = cardinality(merchant_ids)
  from (
    select id from public.merchants
    where id = any(merchant_ids) and status = 'approved' and merged_into is null
    order by id for share
  ) approved;
$$;

comment on function private.lock_rule_merchants(uuid[]) is
  'Hold approved Merchants until the Rule write commits so a merge sees every affected Space.';
revoke all on function private.lock_rule_merchants(uuid[])
  from public, anon, sumdoor_api, sumdoor_jobs, sumdoor_service;
grant execute on function private.lock_rule_merchants(uuid[]) to authenticated;
