-- stack lane: a
-- Context: Insights · Block: B15/S2 · Band: 60–64 · Hand-written from schemas/60_rollups.sql

create table public.rollups_monthly (
  space_id uuid not null references public.spaces (id) on delete cascade,
  month date not null check (extract(day from month) = 1),
  basis text not null check (basis in ('accrual', 'cash')),
  currency char(3) not null references public.currencies (code) check (currency <> 'XXX'),
  category_id uuid,
  flow_type text not null check (flow_type in (
    'income', 'essential_regular', 'discretionary_irregular', 'fees_interest',
    'savings_investment', 'loan_principal', 'refund', 'transfer', 'uncategorised'
  )),
  merchant_id uuid,
  income_minor bigint not null,
  expense_minor bigint not null,
  count integer not null check (count >= 0),
  source_revision text not null,
  import_batch_id uuid,
  constraint rollups_monthly_dimensions_key unique nulls not distinct
    (space_id, month, basis, currency, category_id, flow_type, merchant_id),
  constraint rollups_monthly_import_batch_fkey foreign key (space_id, import_batch_id)
    references public.import_batches (space_id, id) on delete set null (import_batch_id)
);

comment on table public.rollups_monthly is
  'Signed monthly contributions for reports (I15, ADR 0013 D7). retention: {"rules":[{"keep":"space_life","action":"delete"}],"export":true}';
comment on column public.rollups_monthly.space_id is 'The Space that owns the monthly figures and controls access.';
comment on column public.rollups_monthly.month is 'The first day of the calendar month to replace.';
comment on column public.rollups_monthly.basis is 'The accrual or cash basis used to assign the contributions to this month.';
comment on column public.rollups_monthly.currency is 'The Base currency of the figures.';
comment on column public.rollups_monthly.category_id is 'Group contributions by the assigned Category when known.';
comment on column public.rollups_monthly.flow_type is 'Group contributions by Flow type for the report bands.';
comment on column public.rollups_monthly.merchant_id is 'Group contributions by Merchant when known.';
comment on column public.rollups_monthly.income_minor is 'Exact signed monthly income in minor units for period netting.';
comment on column public.rollups_monthly.expense_minor is 'Exact signed monthly expense in minor units for period netting.';
comment on column public.rollups_monthly.count is 'Number of contributions in the group.';
comment on column public.rollups_monthly.source_revision is 'Detect changes to ordered source facts, links, locks and coverage before reuse.';
comment on column public.rollups_monthly.import_batch_id is 'Identify the Import that requested the rebuild while the batch exists.';

alter table public.rollups_monthly enable row level security;
alter table public.rollups_monthly force row level security;
create policy rollups_monthly_select_own on public.rollups_monthly
  for select to authenticated
  using (space_id in (select private.space_ids_for_user()));

revoke all on table public.rollups_monthly from public, anon;
grant select on table public.rollups_monthly to authenticated;
grant select, insert, update, delete on table public.rollups_monthly to sumdoor_jobs, sumdoor_service;
