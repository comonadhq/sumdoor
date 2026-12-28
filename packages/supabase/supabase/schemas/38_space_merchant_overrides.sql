-- Context: Enrichment · Block: B18/S1 · Band: 35–39

create table public.space_merchant_overrides (
  space_id uuid not null references public.spaces (id) on delete cascade,
  merchant_id uuid not null references public.merchants (id) on delete no action,
  display_name text check (display_name ~ '\S'),
  logo_path text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (space_id, merchant_id),
  constraint space_merchant_overrides_value_check check (display_name is not null or logo_path is not null),
  constraint space_merchant_overrides_path_check check (
    logo_path ~ ('^' || space_id::text || '/merchant-logos/' || merchant_id::text ||
      '(/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})?\.webp$')
  )
);

create index space_merchant_overrides_merchant_id_idx on public.space_merchant_overrides (merchant_id);

comment on table public.space_merchant_overrides is
  'Private Merchant preferences and Vault logos for a Space. retention: {"rules":[{"keep":"space_life","action":"delete","objects":"logo_path"}],"export":true}';
comment on column public.space_merchant_overrides.space_id is 'the Space that owns the preference';
comment on column public.space_merchant_overrides.merchant_id is 'the Merchant this preference applies to';
comment on column public.space_merchant_overrides.display_name is 'the private Nice name in this Space';
comment on column public.space_merchant_overrides.logo_path is 'identifies the private WebP in the Vault';
comment on column public.space_merchant_overrides.created_at is 'dates the first private choice';
comment on column public.space_merchant_overrides.updated_at is 'dates the last change to the private choice';

alter table public.space_merchant_overrides enable row level security;
alter table public.space_merchant_overrides force row level security;
create policy space_merchant_overrides_own on public.space_merchant_overrides
  for all to authenticated using (space_id in (select private.space_ids_for_user()))
  with check (space_id in (select private.space_ids_for_user()));

revoke all on table public.space_merchant_overrides from public, anon, sumdoor_api;
grant select, insert, update, delete on table public.space_merchant_overrides to authenticated;
grant select, update, delete on table public.space_merchant_overrides to sumdoor_service;
grant select on table public.space_merchant_overrides to sumdoor_jobs;

create trigger space_merchant_overrides_set_updated_at
  before update on public.space_merchant_overrides
  for each row execute function util.set_updated_at();
