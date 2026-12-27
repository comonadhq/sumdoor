-- stack lane: ops
-- Context: Access · Platform · Block: B02 · Band: 90–99 (spine) · Hand-written from schemas/93_database_privileges.sql

do $$
declare
  holders text;
begin
  execute format(
    'revoke temporary on database %I from public, anon, authenticated, sumdoor_api, sumdoor_service, sumdoor_jobs',
    current_database()
  );
  select string_agg(role_name, ', ' order by role_name) into holders
  from unnest(array['anon', 'authenticated', 'sumdoor_api', 'sumdoor_service', 'sumdoor_jobs']) as role_name
  where has_database_privilege(role_name, current_database(), 'TEMP');
  if holders is not null then
    raise exception 'TEMPORARY on database % is still held by: %', current_database(), holders
      using errcode = '42501';
  end if;
end
$$;
