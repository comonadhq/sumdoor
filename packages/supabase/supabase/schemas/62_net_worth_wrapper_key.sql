-- Context: Insights · Block: B23/S2 · Band: 60–64
alter table public.accounts add constraint accounts_wrapper_code_fkey
  foreign key (wrapper_code) references public.account_wrappers(code) on delete restrict;

create index accounts_wrapper_code_idx on public.accounts (wrapper_code);
