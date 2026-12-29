-- Context: Platform · Block: B02/S3 · Band: 00–09
-- Data minimisation (D68, ADR 0009 D5): every stored field has a documented purpose, and a field
-- without one is not collected. Every column of every ordinary or partitioned table in `public` and
-- `private` carries a non-empty `comment on column`; a gap fails naming schema.table.column. A
-- partition is not checked on its own: its parent carries the purpose (comments are not inherited).
-- Planted controls prove the walk goes red: a `public` and a `private` column without a comment, one
-- whose comment is only spaces, and one whose comment was set to '' (which removes it).
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;

select plan(8);

create function pg_temp.purpose_gaps() returns setof text language sql as $$
  select n.nspname || '.' || c.relname || '.' || a.attname
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
  where n.nspname in ('public', 'private')
    and c.relkind in ('r', 'p')
    and not c.relispartition
    and coalesce(btrim(col_description(c.oid, a.attnum)), '') = ''
  order by 1
$$;

select is_empty('select * from pg_temp.purpose_gaps()',
  'every column of every public and private table states its purpose (D68)');
select cmp_ok(
  (select count(*)::int
   from pg_class c join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
   where c.relnamespace in ('public'::regnamespace, 'private'::regnamespace) and c.relkind in ('r', 'p')
     and not c.relispartition),
  '>=', 100, 'the walk covers the B02 tables: at least 100 columns'
);

select is((select count(*) from pg_attribute
  where attrelid in ('public.notification_settings'::regclass, 'public.notification_deliveries'::regclass)
    and attnum > 0 and not attisdropped and col_description(attrelid, attnum) is not null),
  21::bigint, 'all four settings and seventeen delivery columns have a purpose');

select is((select count(*) from pg_attribute
  where (attrelid in ('public.transfers'::regclass, 'public.transfer_suggestions'::regclass, 'public.rejected_transfers'::regclass)
         or (attrelid = 'public.transactions'::regclass and attname = 'transfer_id'))
    and attnum > 0 and not attisdropped and col_description(attrelid, attnum) is not null),
  31::bigint, 'the pair, review, refusal and Transaction link columns have a purpose');

select is((select count(*) from pg_attribute
  where attrelid = 'public.rollups_monthly'::regclass and attnum > 0 and not attisdropped
    and length(trim(col_description(attrelid, attnum))) > 0),
  12::bigint, 'each monthly dimension, measure and source has a purpose');

-- Planted controls.
create table public.purpose_probe (id integer primary key, note text);
comment on column public.purpose_probe.id is 'the probe id';
create table private.purpose_probe (id integer primary key, secret text, blank text, emptied text);
comment on column private.purpose_probe.id is 'the probe id';
comment on column private.purpose_probe.blank is '   ';
comment on column private.purpose_probe.emptied is 'about to be emptied';
comment on column private.purpose_probe.emptied is '';
-- A partitioned table with its purposes on the parent: neither it nor its partition is reported.
create table public.purpose_parted (id integer not null, at date not null) partition by range (at);
comment on column public.purpose_parted.id is 'the probe id';
comment on column public.purpose_parted.at is 'the probe date';
create table public.purpose_parted_2026 partition of public.purpose_parted
  for values from ('2026-01-01') to ('2027-01-01');

select set_eq('select * from pg_temp.purpose_gaps()',
  array['public.purpose_probe.note', 'private.purpose_probe.secret', 'private.purpose_probe.blank',
        'private.purpose_probe.emptied'],
  'planted: a public and a private column without a comment, a blank comment and an emptied one are named');

comment on column public.purpose_parted.at is '';
select set_eq($$ select g from pg_temp.purpose_gaps() g where g like '%parted%' $$, array['public.purpose_parted.at'],
  'planted: a partitioned table is checked on its parent');
select is_empty(
  $$ select g from pg_temp.purpose_gaps() g where g like 'public.purpose_parted_2026.%' $$,
  'a partition is not checked on its own'
);

select * from finish();
rollback;
