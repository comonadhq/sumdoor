-- stack lane: c
-- Context: Enrichment · Block: B18/S1 · Band: 35–39 · Hand-written from schemas/36_merchant_aliases.sql

create table public.merchant_aliases (
  id uuid primary key default gen_random_uuid(),
  merchant_id uuid not null references public.merchants (id) on delete no action,
  kind text not null check (kind in ('exact', 'normalized', 'regex', 'prefix', 'provider_entity')),
  pattern text not null check (pattern ~ '\S'),
  weight integer not null,
  space_id uuid references public.spaces (id) on delete cascade,
  provider text check (provider in ('saltedge', 'plaid', 'csv', 'manual')),
  country char(2) references public.countries (code),
  scope text not null check (scope in ('global', 'space')),
  status text not null default 'active' check (status in ('active', 'rejected')),
  constraint merchant_aliases_scope_space_check check ((scope = 'global') = (space_id is null)),
  constraint merchant_aliases_space_check check (
    scope = 'global' or (kind <> 'regex' and status = 'active' and provider is not null)
  )
);

create index merchant_aliases_space_id_idx on public.merchant_aliases (space_id) where space_id is not null;
create index merchant_aliases_merchant_id_idx on public.merchant_aliases (merchant_id);
create index merchant_aliases_country_idx on public.merchant_aliases (country);

comment on table public.merchant_aliases is
  'Global matching rules and private corrections for a Space. retention: {"rules":[{"keep":"global","where":{"space_id":"null"},"action":"delete"},{"keep":"space_life","where":{"space_id":"not_null"},"action":"delete"}],"export":true}';
comment on column public.merchant_aliases.id is 'identifies the alias';
comment on column public.merchant_aliases.merchant_id is 'the Merchant the alias matches';
comment on column public.merchant_aliases.kind is 'selects how to match the pattern';
comment on column public.merchant_aliases.pattern is 'the descriptor pattern or Provider entity ID to match';
comment on column public.merchant_aliases.weight is 'ranks matches';
comment on column public.merchant_aliases.space_id is 'the Space that owns the alias, null for global aliases';
comment on column public.merchant_aliases.provider is 'narrows the match to the source Provider';
comment on column public.merchant_aliases.country is 'narrows the match to the Transaction country or the Space home country';
comment on column public.merchant_aliases.scope is 'distinguishes global aliases from private Space aliases';
comment on column public.merchant_aliases.status is 'marks an active alias or a rejected global proposal';

alter table public.merchant_aliases enable row level security;
alter table public.merchant_aliases force row level security;
create policy merchant_aliases_select on public.merchant_aliases
  for select to authenticated
  using ((space_id is null and status = 'active') or space_id in (select private.space_ids_for_user()));
create policy merchant_aliases_insert_own on public.merchant_aliases
  for insert to authenticated with check (space_id in (select private.space_ids_for_user()));
create policy merchant_aliases_update_own on public.merchant_aliases
  for update to authenticated using (space_id in (select private.space_ids_for_user()))
  with check (space_id in (select private.space_ids_for_user()));
create policy merchant_aliases_delete_own on public.merchant_aliases
  for delete to authenticated using (space_id in (select private.space_ids_for_user()));

revoke all on table public.merchant_aliases from public, anon, sumdoor_api;
grant select, insert, update, delete on table public.merchant_aliases to authenticated, sumdoor_service;
grant select on table public.merchant_aliases to sumdoor_jobs;
