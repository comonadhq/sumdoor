-- Context: Enrichment · Block: B10/S1 · Band: 30–32
-- Global and Space-owned Categories plus Provider category mappings (ADR 0012 D1, ADR 0013 D3,
-- ADR 0009 D8). One global tree is read in place; Space rows hold Space-owned additions. Every
-- foreign key pointing at categories is ON DELETE NO ACTION so a Category in use cannot be deleted.

create table public.categories (
  id uuid not null default gen_random_uuid(),
  space_id uuid,
  parent_id uuid,
  slug text not null,
  name text,
  labels jsonb,
  icon text,
  colour text,
  flow_type_default text,
  system boolean not null default false,
  country_codes text[] not null default '{}',
  cadence_hint jsonb,
  amount_agnostic boolean not null default false,
  payee_hints text[] not null default '{}',
  constraint categories_pkey primary key (id),
  constraint categories_space_id_fkey foreign key (space_id) references public.spaces (id) on delete cascade,
  constraint categories_parent_id_fkey foreign key (parent_id) references public.categories (id) on delete no action,
  constraint categories_slug_check check (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'),
  constraint categories_global_name_check check ((space_id is null) = (name is null)),
  constraint categories_global_labels_check check ((space_id is null) = (labels is not null)),
  constraint categories_labels_object_check check (labels is null or jsonb_typeof(labels) = 'object'),
  constraint categories_name_not_blank_check check (name is null or btrim(name) <> ''),
  constraint categories_icon_not_blank_check check (icon is null or btrim(icon) <> ''),
  constraint categories_colour_check check (
    colour in ('chart-1', 'chart-2', 'chart-3', 'chart-4', 'chart-5', 'chart-6', 'chart-7', 'chart-8')
  ),
  constraint categories_flow_type_default_check check (
    flow_type_default in ('essential_regular', 'discretionary_irregular', 'fees_interest', 'loan_principal')
  ),
  constraint categories_system_global_check check (not system or space_id is null),
  constraint categories_country_codes_check check (
    cardinality(country_codes) = 0
    or (
      array_ndims(country_codes) = 1
      and array_position(country_codes, null) is null
      and array_to_string(country_codes, '|') ~ '^[A-Z]{2}(?:\|[A-Z]{2})*$'
      and length(array_to_string(country_codes, '|')) = 3 * array_length(country_codes, 1) - 1
    )
  ),
  constraint categories_payee_hints_check check (
    cardinality(payee_hints) = 0
    or (
      array_ndims(payee_hints) = 1
      and array_position(payee_hints, null) is null
    )
  )
);

create index categories_parent_id_idx on public.categories (parent_id);
create index categories_space_id_idx on public.categories (space_id) where space_id is not null;
create unique index categories_global_slug_key on public.categories (slug) where space_id is null;
create unique index categories_space_parent_name_key
  on public.categories (space_id, parent_id, lower(btrim(name))) nulls not distinct
  where space_id is not null;

comment on table public.categories is
  'Global seeded Category tree (space_id null) and Space-owned additions (space_id set); read in place by every Space (ADR 0012 D1, ADR 0013 D3). retention: {"rules":[{"keep":"global","where":{"space_id":"null"},"action":"delete"},{"keep":"space_life","where":{"space_id":"not_null"},"action":"delete"}],"export":true}';
comment on column public.categories.id is
  'the Category id; Transactions, Splits, Category mappings, Merchants, Rules and Envelopes point at it';
comment on column public.categories.space_id is
  'the Space that added the Category; null on a global row, which every Space reads and none writes';
comment on column public.categories.parent_id is
  'the Category this one sits under in the tree; null at the top level';
comment on column public.categories.slug is
  'the key of the Category, fixed when the row is created: the key its seed gives a global row, util.slugify() of the name on a Space row, or the row id where that is null; seeds name a parent and a mapping names its Category by it, and the derived colour is computed from it';
comment on column public.categories.name is
  'the name the User gave a Category of their Space; null on a global row, whose names are in labels';
comment on column public.categories.labels is
  'the display name of a global Category, keyed by copy-locale tag (ADR 0012 D1); null on a Space row, which is shown under name';
comment on column public.categories.icon is
  'the name of the lucide icon shown beside the Category';
comment on column public.categories.colour is
  'optional; the palette token chosen for the Category; when null the colour is derived from the slug, so it is the same on every surface';
comment on column public.categories.flow_type_default is
  'the Flow type an outflow in this Category takes when no override, Kind, fee signal or confirmed Recurring series decides first; never applied to an inflow (ADR 0013 D3, D4)';
comment on column public.categories.system is
  'true on the Categories that Nech''s own rules name and seed: Cash, Uncategorised, Refund, Fees & interest, Transfer';
comment on column public.categories.country_codes is
  'the countries a global Category is shown in; a row that names none is shown in every country (ADR 0012 D1)';
comment on column public.categories.cadence_hint is
  'the instalment pattern of a country commitment (Council tax: 10 monthly from April), so Recurring detection expects it only in its instalment months (ADR 0012 D1)';
comment on column public.categories.amount_agnostic is
  'true where the bill''s amount varies (utilities, telecom), so Recurring detection does not hold the series to an expected amount';
comment on column public.categories.payee_hints is
  'the seeded hints that, with cadence_hint, reach a country commitment child, which no Provider code identifies (ADR 0012 D1)';

alter table public.categories enable row level security;
alter table public.categories force row level security;

create policy categories_select_authenticated on public.categories
  for select to authenticated
  using (space_id is null or space_id in (select private.space_ids_for_user()));
create policy categories_insert_own on public.categories
  for insert to authenticated
  with check (space_id in (select private.space_ids_for_user()));
create policy categories_update_own on public.categories
  for update to authenticated
  using (space_id in (select private.space_ids_for_user()))
  with check (space_id in (select private.space_ids_for_user()));
create policy categories_delete_own on public.categories
  for delete to authenticated
  using (space_id in (select private.space_ids_for_user()));

revoke all on table public.categories from public, anon;
grant select, insert, delete on table public.categories to authenticated;
grant update (name, parent_id, icon, colour, flow_type_default) on table public.categories to authenticated;
grant select on table public.categories to nech_service, nech_jobs;

create table public.category_mappings (
  id uuid not null default gen_random_uuid(),
  provider text not null,
  provider_code text not null,
  country char(2),
  category_id uuid not null,
  match text not null,
  constraint category_mappings_pkey primary key (id),
  constraint category_mappings_provider_check check (
    provider in ('plaid_pfc_v2', 'saltedge_v6', 'mcc', 'ofx', 'monarch', 'lunchmoney', 'ynab')
  ),
  constraint category_mappings_provider_code_check check (btrim(provider_code) <> ''),
  constraint category_mappings_country_fkey foreign key (country) references public.countries (code),
  constraint category_mappings_category_id_fkey foreign key (category_id) references public.categories (id) on delete no action,
  constraint category_mappings_match_check check (match in ('exact', 'parent_only'))
);

create index category_mappings_category_id_idx on public.category_mappings (category_id);
create unique index category_mappings_provider_code_country_key
  on public.category_mappings (provider, provider_code, country) nulls not distinct;

comment on table public.category_mappings is
  'Global Provider and importer taxonomy codes mapped to global Categories; late hint to the Resolution chain (ADR 0012 D1, ADR 0008 D2). retention: {"rules":[{"keep":"global","action":"delete"}],"export":false}';
comment on column public.category_mappings.id is
  'the primary key of the mapping row; the row for every market has no country to key on';
comment on column public.category_mappings.provider is
  'the taxonomy the code belongs to: Plaid PFC v2, the Salt Edge v6 personal tree, MCC, or one of the import formats whose rows B31 adds';
comment on column public.category_mappings.provider_code is
  'the code in that taxonomy, as it arrives on a Transaction';
comment on column public.category_mappings.country is
  'the market the row applies to: null for every market, a country code only where a market differs';
comment on column public.category_mappings.category_id is
  'the Category the code maps to';
comment on column public.category_mappings.match is
  'exact when the code names the Category itself; parent_only when the code merges several commitments, so it reaches only their parent and never a country child (ADR 0012 D1)';

alter table public.category_mappings enable row level security;
alter table public.category_mappings force row level security;

create policy category_mappings_select_authenticated on public.category_mappings
  for select to authenticated using (true);

revoke all on table public.category_mappings from public, anon;
grant select on table public.category_mappings to authenticated, nech_service, nech_jobs;

create function private.categories_slug()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.space_id is not null and new.slug is null then
      if new.id is null then
        new.id := gen_random_uuid();
      end if;
      new.slug := coalesce(util.slugify(new.name), new.id::text);
    end if;
    return new;
  end if;
  if tg_op = 'UPDATE' and new.slug is distinct from old.slug then
    raise exception 'categories.slug cannot be changed after creation'
      using errcode = '23514';
  end if;
  return new;
end;
$$;

comment on function private.categories_slug() is
  'BEFORE INSERT OR UPDATE on public.categories: computes slug from util.slugify(name) or id::text on Space inserts when omitted, and refuses any change to slug after creation.';

revoke all on function private.categories_slug() from public;

create trigger categories_slug
  before insert or update on public.categories
  for each row execute function private.categories_slug();

create function private.categories_lineage()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  parent_space uuid;
  ancestor_id uuid;
  next_parent uuid;
  visited uuid[];
begin
  if tg_op = 'UPDATE' and new.space_id is distinct from old.space_id then
    if new.space_id is not null and exists (
      select 1 from public.categories child
      where child.parent_id = new.id and (child.space_id is null or child.space_id <> new.space_id)
    ) then
      raise exception 'categories: cannot move Category to another Space while children disagree'
        using errcode = '23514';
    end if;
    if new.space_id is not null and exists (
      select 1 from public.category_mappings cm
      where cm.category_id = new.id
    ) then
      raise exception 'categories: cannot move mapped global Category into a Space'
        using errcode = '23514';
    end if;
  end if;

  if new.parent_id is null then
    return new;
  end if;

  if new.parent_id = new.id then
    raise exception 'categories: a Category cannot be its own parent'
      using errcode = '23514';
  end if;

  select c.space_id, c.parent_id
    into parent_space, next_parent
  from public.categories c
  where c.id = new.parent_id
  for share;

  if not found then
    return new;
  end if;

  if new.space_id is null and parent_space is not null then
    raise exception 'categories: a global Category cannot name a Space Category as its parent'
      using errcode = '23514';
  end if;

  if new.space_id is not null and parent_space is not null and parent_space <> new.space_id then
    raise exception 'categories: a Space Category cannot name another Space''s Category as its parent'
      using errcode = '23514';
  end if;

  visited := array[new.parent_id];
  ancestor_id := next_parent;
  while ancestor_id is not null loop
    if ancestor_id = new.id then
      raise exception 'categories: a Category cannot be its own ancestor'
        using errcode = '23514';
    end if;
    if ancestor_id = any (visited) then
      exit;
    end if;
    visited := array_append(visited, ancestor_id);
    select c.parent_id
      into next_parent
    from public.categories c
    where c.id = ancestor_id
    for share;
    if not found then
      exit;
    end if;
    ancestor_id := next_parent;
  end loop;

  return new;
end;
$$;

comment on function private.categories_lineage() is
  'BEFORE INSERT OR UPDATE on public.categories: enforces global-to-global and same-Space parent lineage and prevents cycles (23514).';

revoke all on function private.categories_lineage() from public;

create trigger categories_lineage
  before insert or update of parent_id, space_id on public.categories
  for each row execute function private.categories_lineage();

create trigger categories_broadcast
  after insert or update or delete on public.categories
  for each row execute function private.broadcast_space_change();

create function private.category_mappings_lineage()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_space uuid;
begin
  select c.space_id into target_space
  from public.categories c
  where c.id = new.category_id
  for share;

  if found and target_space is not null then
    raise exception 'category_mappings: category_id must reference a global Category'
      using errcode = '23514';
  end if;

  return new;
end;
$$;

comment on function private.category_mappings_lineage() is
  'BEFORE INSERT OR UPDATE on public.category_mappings: enforces that category_id references a global Category (23514).';

revoke all on function private.category_mappings_lineage() from public;

create trigger category_mappings_lineage
  before insert or update of category_id on public.category_mappings
  for each row execute function private.category_mappings_lineage();
