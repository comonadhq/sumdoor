-- stack lane: c
-- Context: Ledger · Block: B18/S1 · Band: 10–17 · Hand-written from schemas/17_transactions_merchants.sql

alter table public.transactions
  add column merchant_id uuid,
  add column merchant_source text,
  add column merchant_confidence smallint,
  add constraint transactions_merchant_source_check check (
    merchant_source in ('exact', 'normalized', 'regex', 'prefix', 'provider_entity', 'trigram', 'model', 'descriptor', 'user')
  ),
  add constraint transactions_merchant_id_source_check check (merchant_id is null or merchant_source is not null),
  add constraint transactions_merchant_confidence_check check (
    merchant_confidence is null or (merchant_source is not null and merchant_confidence between 0 and 100)
  );

comment on column public.transactions.merchant_id is 'the canonical Merchant';
comment on column public.transactions.merchant_source is 'the step that supplied the result';
comment on column public.transactions.merchant_confidence is 'the confidence of that step, from 0 to 100';
