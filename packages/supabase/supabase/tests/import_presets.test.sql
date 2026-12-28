-- Context: Ledger · Block: B11/S1 · Band: 18–19
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
grant sumdoor_service, sumdoor_jobs to postgres with set true, inherit false;

select plan(26);
select ok((select relrowsecurity and relforcerowsecurity from pg_class
  where oid = 'public.import_presets'::regclass), 'RLS is enabled and forced');
select results_eq(
  $$ select attname::text collate "default", col_description(attrelid, attnum)
     from pg_attribute where attrelid = 'public.import_presets'::regclass
       and attnum > 0 and not attisdropped order by attnum $$,
  $$ values
    ('slug', 'the key of the preset; a reference-data migration writes each of its rows by it, and an Import batch''s mapping names by it the preset its load used'),
    ('mapping', 'the exact column names of the bank export for each field the preset maps, its whole header row, the one currency of an export with no currency column and the state values of a completed row; a file whose header row equals the preset''s is mapped by the preset and not by the model'),
    ('signage', 'how the bank export signs an outflow; the parser inverts an export that writes an outflow as positive'),
    ('date_format', 'the order of day, month and year in the dates of the bank export; the parser reads each date by it'),
    ('decimal_separator', 'the decimal mark of the bank export, a comma or a point; the parser reads an amount by it'),
    ('target', 'B27/S12 selects trade presets') $$,
  'the six columns state their exact purposes'
);
select is((select array_agg(slug order by slug) from import_presets where target = 'transactions'),
  array['amex-uk','barclays','chase','monzo','n26','revolut','starling','wise'], 'the eight presets');
select is_empty($$
  select array(select btrim(cell) from jsonb_array_elements_text(mapping->'header') cell order by 1)
  from import_presets where target = 'transactions' group by 1 having count(*) > 1
$$, 'no repeated header set');

set local role anon;
select throws_ok($$select * from import_presets$$, '42501', null, 'anon cannot read');
reset role;
select ok(not has_table_privilege('sumdoor_api', 'public.import_presets', 'select'), 'the API login cannot read');

set local role authenticated;
select is((select count(*)::int from import_presets where target = 'transactions'), 8, 'authenticated reads presets');
select throws_ok($$insert into import_presets select * from import_presets$$, '42501', null, 'authenticated cannot insert');
select throws_ok($$update import_presets set mapping = '{}'$$, '42501', null, 'authenticated cannot update');
select throws_ok($$delete from import_presets$$, '42501', null, 'authenticated cannot delete');
reset role;

set local role sumdoor_service;
select is((select count(*)::int from import_presets where target = 'transactions'), 8, 'sumdoor_service reads presets');
select throws_ok($$insert into import_presets select * from import_presets$$, '42501', null, 'sumdoor_service cannot insert');
select throws_ok($$update import_presets set mapping = '{}'$$, '42501', null, 'sumdoor_service cannot update');
select throws_ok($$delete from import_presets$$, '42501', null, 'sumdoor_service cannot delete');
reset role;

set local role sumdoor_jobs;
select is((select count(*)::int from import_presets where target = 'transactions'), 8, 'sumdoor_jobs reads presets');
select throws_ok($$insert into import_presets select * from import_presets$$, '42501', null, 'sumdoor_jobs cannot insert');
select throws_ok($$update import_presets set mapping = '{}'$$, '42501', null, 'sumdoor_jobs cannot update');
select throws_ok($$delete from import_presets$$, '42501', null, 'sumdoor_jobs cannot delete');
reset role;

insert into import_presets (slug, mapping, signage, date_format, decimal_separator)
values ('probe-1', '{}', 'outflow_positive', 'dmy', 'comma');
select is((select target from import_presets where slug = 'probe-1'), 'transactions', 'default target');
select throws_ok($$insert into import_presets select * from import_presets where slug = 'probe-1'$$,
  '23505', null, 'duplicate slug');
select throws_ok($$update import_presets set slug = 'bad--slug' where slug = 'probe-1'$$, '23514', null, 'bad slug');
select throws_ok($$update import_presets set target = 'other'$$, '23514', null, 'bad target');
select throws_ok($$update import_presets set signage = 'other'$$, '23514', null, 'bad signage');
select throws_ok($$update import_presets set date_format = 'other'$$, '23514', null, 'bad date order');
select throws_ok($$update import_presets set decimal_separator = 'other'$$, '23514', null, 'bad decimal mark');
select throws_ok($$insert into import_presets (slug, mapping, signage, decimal_separator)
  values ('no-date', '{}', 'outflow_negative', 'point')$$, '23502', null, 'date format is required');
select * from finish();
rollback;
