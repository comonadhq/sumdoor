-- Context: Platform · Block: B10/S1 · Band: 30–32
-- Global multi-market reference tables (`country_profiles`, `account_kind_labels`,
-- `account_wrappers`, `tax_rules`) and `util.tax_year(char(2), date)` (ADR 0012 D1, D7, D8; DZ-77,
-- DZ-80). Written only by generated seed migrations; runtime roles hold SELECT only.

create table public.country_profiles (
  code char(2) not null,
  currency_default char(3) not null,
  locale_default text not null,
  timezone_default text not null,
  tax_year_start jsonb not null,
  constraint country_profiles_pkey primary key (code),
  constraint country_profiles_code_fkey foreign key (code) references public.countries (code),
  constraint country_profiles_currency_default_fkey foreign key (currency_default) references public.currencies (code),
  constraint country_profiles_currency_default_check check (currency_default <> 'XXX'),
  constraint country_profiles_locale_default_check check (btrim(locale_default) <> ''),
  constraint country_profiles_timezone_default_check check (btrim(timezone_default) <> ''),
  constraint country_profiles_tax_year_start_check check (
    jsonb_typeof(tax_year_start) = 'object'
    and tax_year_start ?& array['month', 'day']
    and (tax_year_start - array['month', 'day']) = '{}'::jsonb
    and jsonb_typeof(tax_year_start -> 'month') = 'number'
    and jsonb_typeof(tax_year_start -> 'day') = 'number'
    and (tax_year_start ->> 'month') ~ '^(?:[1-9]|1[0-2])$'
    and (tax_year_start ->> 'day') ~ '^(?:[1-9]|[12][0-9]|3[01])$'
  )
);

comment on table public.country_profiles is
  'Per-market onboarding defaults and tax-year start boundaries; global, written only by generated seed migrations (ADR 0012 D1, D8; DZ-77). retention: {"rules":[{"keep":"global","action":"delete"}],"export":false}';
comment on column public.country_profiles.code is
  'the country the profile describes';
comment on column public.country_profiles.currency_default is
  'the currency onboarding prefills as the Base currency for this country, and the tax currency its cost basis is computed in (DZ-77, DZ-80)';
comment on column public.country_profiles.locale_default is
  'the BCP 47 tag formatting falls back to when the browser offers no locale of this country; a tag, never a format (ADR 0012 D5)';
comment on column public.country_profiles.timezone_default is
  'the time zone profile.options returns as this country''s default (DZ-77)';
comment on column public.country_profiles.tax_year_start is
  'the month and day the country''s tax year starts on, read by util.tax_year (ADR 0012 D8)';

alter table public.country_profiles enable row level security;
alter table public.country_profiles force row level security;

create policy country_profiles_select_authenticated on public.country_profiles
  for select to authenticated using (true);

revoke all on table public.country_profiles from public, anon;
grant select on table public.country_profiles to authenticated, nech_service, nech_jobs;

create function util.tax_year(country char(2), on_date date)
returns text
language plpgsql
stable
strict
set search_path = ''
as $$
declare
  start_month integer;
  start_day integer;
  d_year integer;
  d_month integer;
  d_day integer;
  ty_start integer;
begin
  select (cp.tax_year_start ->> 'month')::integer,
         (cp.tax_year_start ->> 'day')::integer
    into start_month, start_day
  from public.country_profiles cp
  where cp.code = country;

  if not found then
    return null;
  end if;

  d_year := extract(year from on_date)::integer;
  if start_month = 1 and start_day = 1 then
    return to_char(d_year, 'FM0000');
  end if;

  d_month := extract(month from on_date)::integer;
  d_day := extract(day from on_date)::integer;
  if (d_month, d_day) < (start_month, start_day) then
    ty_start := d_year - 1;
  else
    ty_start := d_year;
  end if;

  return to_char(ty_start, 'FM0000') || '-' || to_char((ty_start + 1) % 100, 'FM00');
end;
$$;

comment on function util.tax_year(char(2), date) is
  'Tax-year key for a country and date from public.country_profiles.tax_year_start: YYYY for a 1 January start, else YYYY-YY; null when the country has no profile (ADR 0012 D8).';

grant execute on function util.tax_year(char(2), date) to authenticated, nech_service, nech_jobs;

create table public.account_kind_labels (
  country_code char(2) not null,
  kind text not null,
  labels jsonb not null,
  constraint account_kind_labels_pkey primary key (country_code, kind),
  constraint account_kind_labels_country_code_fkey foreign key (country_code) references public.countries (code),
  constraint account_kind_labels_kind_check check (btrim(kind) <> ''),
  constraint account_kind_labels_labels_object_check check (jsonb_typeof(labels) = 'object')
);

comment on table public.account_kind_labels is
  'Per-market display names for accounts.kind keyed by copy-locale tag; global, written only by generated seed migrations (ADR 0012 D1, ADR 0023 D8). retention: {"rules":[{"keep":"global","action":"delete"}],"export":false}';
comment on column public.account_kind_labels.country_code is
  'the market the display names are for';
comment on column public.account_kind_labels.kind is
  'the accounts.kind value being named';
comment on column public.account_kind_labels.labels is
  'the display name of that Account kind in this market, keyed by copy-locale tag (ADR 0012 D1)';

alter table public.account_kind_labels enable row level security;
alter table public.account_kind_labels force row level security;

create policy account_kind_labels_select_authenticated on public.account_kind_labels
  for select to authenticated using (true);

revoke all on table public.account_kind_labels from public, anon;
grant select on table public.account_kind_labels to authenticated, nech_service, nech_jobs;

create table public.account_wrappers (
  code text not null,
  country_code char(2) not null,
  kind text not null,
  net_worth_group text not null,
  liquidity text not null,
  tax jsonb not null,
  allowance_group text,
  available_from date,
  available_to date,
  provider_subtypes jsonb not null default '{}',
  labels jsonb not null,
  constraint account_wrappers_pkey primary key (code),
  constraint account_wrappers_code_check check (btrim(code) <> ''),
  constraint account_wrappers_country_code_fkey foreign key (country_code) references public.countries (code),
  constraint account_wrappers_kind_check check (btrim(kind) <> ''),
  constraint account_wrappers_net_worth_group_check check (btrim(net_worth_group) <> ''),
  constraint account_wrappers_liquidity_check check (liquidity in ('instant', 'notice', 'locked')),
  constraint account_wrappers_tax_object_check check (jsonb_typeof(tax) = 'object'),
  constraint account_wrappers_allowance_group_check check (allowance_group is null or btrim(allowance_group) <> ''),
  constraint account_wrappers_available_dates_check check (
    available_from is null or available_to is null or available_to > available_from
  ),
  constraint account_wrappers_provider_subtypes_object_check check (jsonb_typeof(provider_subtypes) = 'object'),
  constraint account_wrappers_labels_object_check check (jsonb_typeof(labels) = 'object')
);

comment on table public.account_wrappers is
  'Global tax-advantaged and market-specific Account wrappers (ISA, 401k, Livret A, RRSP) beside accounts.kind (ADR 0012 D7, DZ-80). retention: {"rules":[{"keep":"global","action":"delete"}],"export":false}';
comment on column public.account_wrappers.code is
  'the key of the wrapper (gb.isa.cash); accounts.wrapper_code points at it';
comment on column public.account_wrappers.country_code is
  'the country whose tax rules define the wrapper';
comment on column public.account_wrappers.kind is
  'the accounts.kind an Account in this wrapper has; the wrapper sits beside the kind and never replaces it (ADR 0012 D7)';
comment on column public.account_wrappers.net_worth_group is
  'the group net worth files the Account under, ahead of its kind';
comment on column public.account_wrappers.liquidity is
  'whether the money is accessible at once, on notice or locked; net worth splits accessible from locked by it';
comment on column public.account_wrappers.tax is
  'how tax treats money going in, growing and coming out; growth (exempt, deferred or taxable) decides whether Disposals in the Account are reported (ADR 0021 D2)';
comment on column public.account_wrappers.allowance_group is
  'the allowance group the contributions to this wrapper count toward (gb.isa), as tax_rules.group names it; null where Nech tracks no allowance for the wrapper';
comment on column public.account_wrappers.available_from is
  'the first date the wrapper can be opened on, where it has one (the DE Altersvorsorgedepot from 1 January 2027)';
comment on column public.account_wrappers.available_to is
  'the date from which a wrapper closed to new contracts is no longer offered; its row stays (ADR 0012 D7)';
comment on column public.account_wrappers.provider_subtypes is
  'the Provider account subtypes that suggest this wrapper ({plaid: ["cash isa"]}); a suggestion only, set when the User confirms';
comment on column public.account_wrappers.labels is
  'the display name of the wrapper, keyed by copy-locale tag (ADR 0012 D1)';

alter table public.account_wrappers enable row level security;
alter table public.account_wrappers force row level security;

create policy account_wrappers_select_authenticated on public.account_wrappers
  for select to authenticated using (true);

revoke all on table public.account_wrappers from public, anon;
grant select on table public.account_wrappers to authenticated, nech_service, nech_jobs;

create table public.tax_rules (
  code text not null,
  country_code char(2) not null,
  kind text not null,
  "group" text not null,
  limit_minor bigint,
  currency char(3),
  condition jsonb not null default '{}',
  attribution jsonb,
  effective_from date not null,
  effective_to date,
  source_url text not null,
  constraint tax_rules_pkey primary key (code, effective_from),
  constraint tax_rules_code_check check (btrim(code) <> ''),
  constraint tax_rules_country_code_fkey foreign key (country_code) references public.countries (code),
  constraint tax_rules_kind_check check (kind in ('allowance', 'attribution')),
  constraint tax_rules_group_check check (btrim("group") <> ''),
  constraint tax_rules_currency_fkey foreign key (currency) references public.currencies (code),
  constraint tax_rules_currency_check check (currency <> 'XXX'),
  constraint tax_rules_kind_fields_check check (
    (
      kind = 'allowance'
      and limit_minor is not null
      and limit_minor > 0
      and currency is not null
      and attribution is null
    )
    or (
      kind = 'attribution'
      and limit_minor is null
      and currency is null
      and attribution is not null
    )
  ),
  constraint tax_rules_condition_object_check check (jsonb_typeof(condition) = 'object'),
  constraint tax_rules_effective_dates_check check (effective_to is null or effective_to > effective_from),
  constraint tax_rules_source_url_check check (btrim(source_url) <> '')
);

comment on table public.tax_rules is
  'Effective-dated statutory contribution allowances and prior-year attribution windows per market; global, written only by generated seed migrations (ADR 0012 D8). retention: {"rules":[{"keep":"global","action":"delete"}],"export":false}';
comment on column public.tax_rules.code is
  'the key of the rule (gb.isa.cash.under-65): the generated seed recognises the rule''s dated rows by it, so a corrected condition or source keeps its row';
comment on column public.tax_rules.country_code is
  'the country whose rule this is';
comment on column public.tax_rules.kind is
  'allowance (a contribution limit) or attribution (the window in which a contribution may still count for the previous tax year)';
comment on column public.tax_rules."group" is
  'the allowance group the rule applies to (gb.isa): the value account_wrappers.allowance_group carries on the wrappers it counts';
comment on column public.tax_rules.limit_minor is
  'the allowance, in minor units of currency (ADR 0003 D1); null on an attribution rule, which states none';
comment on column public.tax_rules.currency is
  'the currency of limit_minor; null with it';
comment on column public.tax_rules.condition is
  'who and what the rule counts: an age bound ({age_lt: 65}), the flow kinds that count toward the allowance, and the wrappers a sub-limit is confined to ({wrapper_codes: ["gb.isa.cash"]}); {} when it counts everything in the group';
comment on column public.tax_rules.attribution is
  'how long after a tax year ends a contribution may still count for it: return_due_date_excl_extensions, or {day_of_next_year, weekend}; null on an allowance rule';
comment on column public.tax_rules.effective_from is
  'the first date the rule applies on: it governs a tax year whose first day falls on or after it';
comment on column public.tax_rules.effective_to is
  'the first date the rule no longer applies on; null while it is in force';
comment on column public.tax_rules.source_url is
  'the public source the rule was taken from';

alter table public.tax_rules enable row level security;
alter table public.tax_rules force row level security;

create policy tax_rules_select_authenticated on public.tax_rules
  for select to authenticated using (true);

revoke all on table public.tax_rules from public, anon;
grant select on table public.tax_rules to authenticated, nech_service, nech_jobs;
