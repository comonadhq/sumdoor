-- stack lane: c
-- Context: Ledger · Block: B23/S2 · Band: 10–17 · Hand-written from schemas/17_accounts_wrapper.sql
alter table public.accounts add column wrapper_code text;

comment on column public.accounts.wrapper_code is
  'The Wrapper the User confirmed for grouping net worth and determining how gains are taxed.';
