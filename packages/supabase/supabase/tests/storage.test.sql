-- Context: Inbox & Documents · Platform · Block: B02/S3 · Band: 00–09
-- The buckets of <ts>_storage.sql: `vault` is private and keyed on the first path segment, the
-- Space id, so one User never reads or creates another Space's objects; `media` and `pr-screenshots`
-- are public and no policy admits a writer to either, so no role that honours RLS writes them: the
-- Storage API's secret key and CI's S3 keys act as service_role, which bypasses RLS and holds
-- Supabase's own grant. The three roles Sumdoor creates — sumdoor_api, sumdoor_service and sumdoor_jobs — hold
-- no USAGE on schema `storage` and no grant on its tables (DS-109). Object rows are written directly
-- here by postgres, as the Storage API writes them. TRUNCATE, which Supabase grants to anon and
-- authenticated on storage.objects and which ignores RLS, is refused by the objects_no_truncate
-- trigger to each role that holds it and that this file's owner session can act as: anon,
-- authenticated, service_role and the owner postgres. supabase_storage_admin and supabase_admin
-- pass the privilege check too, and postgres cannot SET ROLE to either, so no assertion here acts
-- as them. Every count and listing is limited to this file's own Spaces and object names, so
-- objects already on the stack change nothing.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;
-- The acting roles below call pgTAP as themselves: its functions belong to supabase_admin and stay
-- executable by PUBLIC; sumdoor_api needs only USAGE on extensions, for this transaction only.
grant usage on schema extensions to sumdoor_api;
-- The owner may administer the runtime roles but not act as them (PostgreSQL 16+; AGENTS.md §9).
grant sumdoor_api, sumdoor_service, sumdoor_jobs to postgres with set true, inherit false;

select plan(40);

insert into auth.users (id, email) values
  ('11111111-1111-4111-8111-111111111111', 'storage-owner@test.sumdoor.localhost'),
  ('22222222-2222-4222-8222-222222222222', 'storage-other@test.sumdoor.localhost');
create temporary table persona on commit drop as
  select case s.owner_id when '11111111-1111-4111-8111-111111111111' then 'owner' else 'other' end as who,
         s.id::text as space
  from public.spaces s
  where s.owner_id in ('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222');
grant select on persona to public;

-- ── Buckets and policies ──────────────────────────────────────────────────────────────────────────
select results_eq(
  $$ select id, public, file_size_limit, allowed_mime_types from storage.buckets
     where id in ('vault', 'media', 'pr-screenshots') order by id $$,
  $$ values ('media'::text, true, 1048576::bigint, array['image/png', 'image/jpeg', 'image/webp']),
            ('pr-screenshots'::text, true, 307200::bigint, array['image/png']),
            ('vault'::text, false, null::bigint, null::text[]) $$,
  'vault is private; media (PNG, JPEG, WebP ≤ 1 MB) and pr-screenshots (PNG ≤ 300 KiB) are public'
);
select is(
  (select array_agg(polname::text || ':' || polcmd::text order by polname) from pg_policy
   where polrelid = 'storage.objects'::regclass),
  array['vault_insert_own_space:a', 'vault_select_own_space:r'],
  'storage.objects carries only vault''s own-Space SELECT and INSERT policies'
);

-- Objects as the Storage API would write them: one per Space in vault, one at a path whose first
-- segment is not a Space id, one logo in media, and one media object whose path starts with the
-- owner's Space id, which the vault policies must not reach.
insert into storage.objects (bucket_id, name)
select 'vault', space || '/receipts/' || who || '.pdf' from persona
union all select 'vault', 'not-a-space/storage-test-stray.pdf'
union all select 'media', 'merchant-logos/storage-test-existing.webp'
union all select 'media', space || '/storage-test-own-prefix.webp' from persona where who = 'owner';

-- ── vault ─────────────────────────────────────────────────────────────────────────────────────────
select set_config('request.jwt.claims',
  '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);
set local role authenticated;
select is(
  (select array_agg(name) from storage.objects where bucket_id = 'vault'),
  (select array_agg(space || '/receipts/owner.pdf') from persona where who = 'owner'),
  'the owner lists exactly their own Space''s vault objects'
);
select is(
  (select count(*)::int from storage.objects
   where bucket_id = 'vault' and name = (select space || '/receipts/other.pdf' from persona where who = 'other')),
  0, 'a cross-Space read is refused: the other Space''s object is absent'
);
select lives_ok($$ select count(*) from storage.objects $$,
  'a path whose first segment is not a Space id raises nothing for a reader');
select is((select count(*)::int from storage.objects where bucket_id = 'media'), 0,
  'media objects are not listed through SQL, one under the owner''s own Space id included; the public URL serves them');
select lives_ok(
  $$ insert into storage.objects (bucket_id, name)
     select 'vault', space || '/uploads/new.pdf' from persona where who = 'owner' $$,
  'the owner creates an object under their own Space''s uploads/ prefix (a signed upload URL)'
);
select throws_ok(
  $$ insert into storage.objects (bucket_id, name)
     select 'vault', space || '/attachments/planted.pdf' from persona where who = 'owner' $$,
  '42501', null, 'the owner cannot create an object under attachments/ in their own Space (T32)'
);
select throws_ok(
  $$ insert into storage.objects (bucket_id, name)
     select 'vault', space || '/exports/planted.zip' from persona where who = 'owner' $$,
  '42501', null, 'the owner cannot create an object under exports/ in their own Space (T32)'
);
select throws_ok(
  $$ insert into storage.objects (bucket_id, name)
     select 'vault', space || '/merchant-logos/planted.webp' from persona where who = 'owner' $$,
  '42501', null, 'the owner cannot create an object under merchant-logos/ in their own Space (T32)'
);
select throws_ok(
  $$ insert into storage.objects (bucket_id, name)
     select 'vault', space || '/imports/planted.csv' from persona where who = 'owner' $$,
  '42501', null, 'the owner cannot create an object under imports/ in their own Space (T32)'
);
select throws_ok(
  $$ insert into storage.objects (bucket_id, name)
     select 'vault', space || '/uploads' from persona where who = 'owner' $$,
  '42501', null, 'a file directly under the Space prefix named uploads is refused (T32)'
);
select throws_ok(
  $$ insert into storage.objects (bucket_id, name)
     select 'vault', space || '/uploads/../exports/planted.zip' from persona where who = 'owner' $$,
  '42501', null, 'a dot-dot traversal segment out of uploads/ is refused (T32)'
);
select throws_ok(
  $$ insert into storage.objects (bucket_id, name)
     select 'vault', space || '/uploads/' from persona where who = 'owner' $$,
  '42501', null, 'an empty filename under uploads/ is refused (T32)'
);
select throws_ok(
  $$ insert into storage.objects (bucket_id, name)
     select 'vault', space || '/uploads/planted.pdf' from persona where who = 'other' $$,
  '42501', null, 'the owner cannot create an object under another Space'
);
select throws_ok(
  $$ insert into storage.objects (bucket_id, name) values ('vault', 'loose.pdf') $$,
  '42501', null, 'a vault object outside any Space prefix is refused'
);
select throws_ok(
  $$ insert into storage.objects (bucket_id, name)
     select 'media', space || '/storage-test-by-owner.webp' from persona where who = 'owner' $$,
  '42501', null, 'the own-Space rule is vault''s alone: the owner cannot create a media object under their Space id'
);
select lives_ok(
  $$ update storage.objects set user_metadata = '{"x":1}'
     where name = (select space || '/receipts/owner.pdf' from persona where who = 'owner') $$,
  'an overwrite through SQL runs but matches nothing (no UPDATE policy)'
);
select set_config('storage.allow_delete_query', 'true', true);
select lives_ok(
  $$ delete from storage.objects
     where name = (select space || '/receipts/owner.pdf' from persona where who = 'owner') $$,
  'a delete through SQL runs but matches nothing (no DELETE policy)'
);
reset role;
select is(
  (select user_metadata is null from storage.objects
   where name = (select space || '/receipts/owner.pdf' from persona where who = 'owner')),
  true, 'read-back: the owner''s object is still there and unchanged; overwrite and delete go through a door'
);

select set_config('request.jwt.claims',
  '{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated"}', true);
set local role authenticated;
select is(
  (select array_agg(name order by name) from storage.objects where bucket_id = 'vault'),
  (select array_agg(space || '/receipts/other.pdf') from persona where who = 'other'),
  'the other User lists only their own Space''s object, not the owner''s upload'
);
reset role;
set local role anon;
select is((select count(*)::int from storage.objects), 0, 'anon reads no object');
reset role;

-- ── TRUNCATE: granted by Supabase, refused by the trigger ─────────────────────────────────────────
select set_config('request.jwt.claims',
  '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);
set local role authenticated;
select throws_ok(
  $$ truncate storage.objects $$, '42501',
  'TRUNCATE on storage.objects is refused: objects are removed through the Storage API or a service door',
  'the owner cannot TRUNCATE storage.objects, which would empty every Space''s vault past RLS'
);
reset role;
set local role anon;
select throws_ok(
  $$ truncate storage.objects $$, '42501',
  'TRUNCATE on storage.objects is refused: objects are removed through the Storage API or a service door',
  'anon cannot TRUNCATE storage.objects'
);
reset role;
set local role service_role;
select throws_ok(
  $$ truncate storage.objects $$, '42501',
  'TRUNCATE on storage.objects is refused: objects are removed through the Storage API or a service door',
  'service_role cannot TRUNCATE storage.objects, though it bypasses RLS and holds the privilege'
);
reset role;
select throws_ok(
  $$ truncate storage.objects $$, '42501',
  'TRUNCATE on storage.objects is refused: objects are removed through the Storage API or a service door',
  'the owner postgres cannot TRUNCATE storage.objects either'
);
select is_empty(
  $$ select r from unnest(array['anon', 'authenticated', 'sumdoor_api', 'sumdoor_service', 'sumdoor_jobs']) r
     where has_function_privilege(r, 'private.storage_no_truncate()', 'EXECUTE') $$,
  'storage_no_truncate: EXECUTE to no runtime role (DS-73); the trigger fires without it'
);

-- ── media: no policy admits a writer, and no role Sumdoor creates holds a grant in storage ─────────
select set_config('request.jwt.claims',
  '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);
set local role authenticated;
select throws_ok(
  $$ insert into storage.objects (bucket_id, name) values ('media', 'merchant-logos/storage-test-by-user.webp') $$,
  '42501', null, 'a User cannot write media'
);
reset role;
set local role anon;
select throws_ok(
  $$ insert into storage.objects (bucket_id, name) values ('media', 'merchant-logos/storage-test-by-anon.webp') $$,
  '42501', null, 'anon cannot write media'
);
reset role;
set local role sumdoor_jobs;
select throws_ok(
  $$ insert into storage.objects (bucket_id, name) values ('media', 'merchant-logos/storage-test-by-job.webp') $$,
  '42501', null, 'sumdoor_jobs cannot write media'
);
reset role;
set local role sumdoor_api;
select throws_ok(
  $$ insert into storage.objects (bucket_id, name) values ('media', 'merchant-logos/storage-test-by-api.webp') $$,
  '42501', null, 'sumdoor_api without its role switch cannot write media'
);
reset role;
-- sumdoor_service bypasses RLS, so only the missing grant stops it: a service rung writes no object row
-- by SQL, replaces none and lists none (the Storage API does all three, with the secret key).
set local role sumdoor_service;
select throws_ok(
  $$ insert into storage.objects (bucket_id, name) values ('media', 'merchant-logos/storage-test-by-service.webp') $$,
  '42501', 'permission denied for schema storage', 'sumdoor_service cannot write media by SQL'
);
select throws_ok(
  $$ update storage.objects set user_metadata = '{"etag":"v2"}' where name = 'merchant-logos/storage-test-existing.webp' $$,
  '42501', 'permission denied for schema storage', 'sumdoor_service cannot replace a media object by SQL'
);
select throws_ok(
  $$ select count(*) from storage.objects where bucket_id = 'vault' $$,
  '42501', 'permission denied for schema storage', 'sumdoor_service cannot list vault objects by SQL'
);
reset role;
select results_eq(
  $$ select name, user_metadata is null from storage.objects
     where bucket_id = 'media' and name like 'merchant-logos/storage-test-%' order by name $$,
  $$ values ('merchant-logos/storage-test-existing.webp'::text, true) $$,
  'read-back: none of the five refused media writes landed, and the existing object is unchanged'
);

-- ── pr-screenshots: no policy admits a writer ─────────────────────────────────────────────────
select set_config('request.jwt.claims',
  '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}', true);
set local role authenticated;
select throws_ok(
  $$ insert into storage.objects (bucket_id, name) values ('pr-screenshots', '1/abc/flow__light__1440.png') $$,
  '42501', null, 'a User cannot write pr-screenshots'
);
reset role;
set local role anon;
select throws_ok(
  $$ insert into storage.objects (bucket_id, name) values ('pr-screenshots', '1/abc/flow__light__1440.png') $$,
  '42501', null, 'anon cannot write pr-screenshots'
);
reset role;
set local role sumdoor_jobs;
select throws_ok(
  $$ insert into storage.objects (bucket_id, name) values ('pr-screenshots', '1/abc/flow__light__1440.png') $$,
  '42501', null, 'sumdoor_jobs cannot write pr-screenshots'
);
reset role;
-- The three roles Sumdoor creates, read from the catalog: no USAGE or CREATE on schema `storage`, and
-- no table privilege on any of its tables, table-wide or through a column grant.
select is_empty(
  $$ select r from unnest(array['sumdoor_api', 'sumdoor_service', 'sumdoor_jobs']) r
     where has_schema_privilege(r, 'storage', 'USAGE') or has_schema_privilege(r, 'storage', 'CREATE') $$,
  'sumdoor_api, sumdoor_service and sumdoor_jobs hold no privilege on schema storage'
);
select is_empty(
  $$ select r || ' on storage.' || c.relname
     from unnest(array['sumdoor_api', 'sumdoor_service', 'sumdoor_jobs']) r, pg_class c
     where c.relnamespace = 'storage'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f')
       and (has_table_privilege(r, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
            or has_any_column_privilege(r, c.oid, 'SELECT,INSERT,UPDATE,REFERENCES')) $$,
  'sumdoor_api, sumdoor_service and sumdoor_jobs hold no privilege on any storage table, objects and buckets included'
);

select * from finish();
rollback;
