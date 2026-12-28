-- stack lane: b
-- Context: Ledger · Block: B11/S1 · Band: 18–19 · Hand-written from schemas/19_import_presets.sql

create table public.import_presets (
  slug text primary key,
  mapping jsonb not null,
  signage text not null,
  date_format text not null,
  decimal_separator text not null,
  target text not null default 'transactions',
  constraint import_presets_slug_check check (slug ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$'),
  constraint import_presets_signage_check check (signage in ('outflow_negative', 'outflow_positive')),
  constraint import_presets_date_format_check check (date_format in ('dmy', 'mdy', 'ymd')),
  constraint import_presets_decimal_separator_check check (decimal_separator in ('point', 'comma')),
  constraint import_presets_target_check check (target in ('transactions', 'trades'))
);

comment on table public.import_presets is
  'the bank exports Sumdoor recognises, each with the mapping of its columns onto the target fields and how it writes signs, dates and amounts; a file whose header row matches one is mapped by it and not by the model. retention: {"rules":[{"keep":"global","action":"delete"}],"export":false}';
comment on column public.import_presets.slug is
  'the key of the preset; a reference-data migration writes each of its rows by it, and an Import batch''s mapping names by it the preset its load used';
comment on column public.import_presets.mapping is
  'the exact column names of the bank export for each field the preset maps, its whole header row, the one currency of an export with no currency column and the state values of a completed row; a file whose header row equals the preset''s is mapped by the preset and not by the model';
comment on column public.import_presets.signage is
  'how the bank export signs an outflow; the parser inverts an export that writes an outflow as positive';
comment on column public.import_presets.date_format is
  'the order of day, month and year in the dates of the bank export; the parser reads each date by it';
comment on column public.import_presets.decimal_separator is
  'the decimal mark of the bank export, a comma or a point; the parser reads an amount by it';
comment on column public.import_presets.target is
  'B27/S12 selects trade presets';

alter table public.import_presets enable row level security;
alter table public.import_presets force row level security;

create policy import_presets_select_authenticated on public.import_presets
  for select to authenticated using (true);

revoke all on table public.import_presets from public, anon;
grant select on table public.import_presets to authenticated, sumdoor_service, sumdoor_jobs;
