-- stack lane: c
-- Context: Enrichment · Block: B18/S1 · Band: 35–39 · Hand-written from schemas/35_merchants.sql

create table public.merchants (
  id uuid primary key default gen_random_uuid(),
  canonical_name text not null check (canonical_name ~ '\S'),
  slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  domain text,
  wikidata_id text,
  nsi_id text,
  country_codes text[] not null default '{}',
  mcc text[] not null default '{}',
  default_category_id uuid references public.categories (id) on delete no action,
  logo_path text,
  logo_source text check (logo_source in ('admin', 'logodev')),
  logo_etag text,
  takedown boolean not null default false,
  status text not null check (status in ('pending', 'approved', 'rejected', 'retired')),
  merged_into uuid references public.merchants (id) on delete no action,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint merchants_domain_check check (
    length(domain) <= 253 and domain not like 'www.%'
    and domain ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+([a-z]{2,63}|xn--[a-z0-9-]{1,58}[a-z0-9])$'
  ),
  constraint merchants_country_codes_check check (
    cardinality(country_codes) = 0 or (
      array_ndims(country_codes) = 1 and array_position(country_codes, null) is null
      and array_to_string(country_codes, '|') ~ '^[A-Z]{2}(\|[A-Z]{2})*$'
      and length(array_to_string(country_codes, '|')) = 3 * cardinality(country_codes) - 1
    )
  ),
  constraint merchants_mcc_check check (
    cardinality(mcc) = 0 or (array_ndims(mcc) = 1 and array_position(mcc, null) is null)
  ),
  constraint merchants_logo_check check (
    num_nonnulls(logo_path, logo_source, logo_etag) in (0, 3)
    and (logo_path is null or logo_path ~ '\S')
    and (logo_etag is null or logo_etag ~ '\S')
  ),
  constraint merchants_merge_check check (merged_into is null or (status = 'retired' and merged_into <> id))
);

create unique index merchants_wikidata_id_key on public.merchants (wikidata_id) where status <> 'retired';
create unique index merchants_nsi_id_key on public.merchants (nsi_id) where status <> 'retired';
create index merchants_default_category_id_idx on public.merchants (default_category_id);
create index merchants_merged_into_idx on public.merchants (merged_into);
create index merchants_canonical_name_trgm_idx on public.merchants using gin (canonical_name extensions.gin_trgm_ops);

comment on table public.merchants is
  'Global Merchant directory for Transaction resolution and review (ADR 0018). retention: {"rules":[{"keep":"global","action":"delete"}],"export":false}';
comment on column public.merchants.id is 'identifies the Merchant';
comment on column public.merchants.canonical_name is 'the public name of the Merchant';
comment on column public.merchants.slug is 'the unique path to the Merchant';
comment on column public.merchants.domain is 'the registrable domain for logos and deduplication';
comment on column public.merchants.wikidata_id is 'identifies Wikidata imports and suppresses reimport';
comment on column public.merchants.nsi_id is 'identifies NSI imports and suppresses reimport';
comment on column public.merchants.country_codes is 'the countries used for candidate selection';
comment on column public.merchants.mcc is 'the merchant category codes used for candidate selection';
comment on column public.merchants.default_category_id is 'the global Category for a suggested match';
comment on column public.merchants.logo_path is 'locates the public WebP';
comment on column public.merchants.logo_source is 'records the source of the public logo';
comment on column public.merchants.logo_etag is 'versions the public image';
comment on column public.merchants.takedown is 'suppresses all logos for this Merchant';
comment on column public.merchants.status is 'controls directory visibility and review';
comment on column public.merchants.merged_into is 'the winning Merchant after a merge';
comment on column public.merchants.created_at is 'dates the first listing in the directory';
comment on column public.merchants.updated_at is 'dates the last change to the listing';

alter table public.merchants enable row level security;
alter table public.merchants force row level security;
create policy merchants_select_approved on public.merchants
  for select to authenticated using (status = 'approved');

revoke all on table public.merchants from public, anon, sumdoor_api, sumdoor_jobs;
grant select on table public.merchants to authenticated;
grant select, insert, update on table public.merchants to sumdoor_service;

create function private.merchants_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and old.merged_into is not null then
    if new.status is distinct from old.status or new.merged_into is distinct from old.merged_into then
      raise exception 'merchants: a merged Merchant must stay retired with its winner' using errcode = '23514';
    end if;
  elsif new.merged_into is not null then
    perform 1 from public.merchants
      where id = new.merged_into and status = 'approved'
      for share;
    if not found then
      raise exception 'merchants: the winner must be an approved Merchant' using errcode = '23514';
    end if;
  end if;

  if tg_op = 'UPDATE' and old.status = 'approved' and new.status <> 'approved' then
    if exists (select 1 from public.merchants where merged_into = new.id) then
      raise exception 'merchants: cannot move a merge winner away from approved while losers reference it'
        using errcode = '23514';
    end if;
  end if;

  if new.default_category_id is not null then
    perform 1 from public.categories
      where id = new.default_category_id and space_id is null
      for share;
    if not found then
      raise exception 'merchants: the default Category must be global' using errcode = '23514';
    end if;
  end if;
  return null;
end;
$$;

comment on function private.merchants_guard() is
  'Only a retired loser may point to an approved winner. Lock the winner and global Category until commit.';
revoke all on function private.merchants_guard() from public, anon, authenticated, sumdoor_api, sumdoor_service, sumdoor_jobs;

create trigger merchants_guard
  after insert or update of status, merged_into, default_category_id on public.merchants
  for each row execute function private.merchants_guard();
create trigger merchants_set_updated_at
  before update on public.merchants
  for each row execute function util.set_updated_at();

alter table public.transactions
  add constraint transactions_merchant_id_fkey foreign key (merchant_id) references public.merchants (id) on delete no action;
create index transactions_merchant_id_idx on public.transactions (merchant_id) where merchant_id is not null;
