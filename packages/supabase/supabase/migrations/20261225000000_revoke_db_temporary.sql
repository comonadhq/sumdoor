-- stack lane: ops
-- Context: Access · Platform · Block: B02 · Band: 90–99 (spine) · Hand-written from schemas/93_database_privileges.sql

do $$
begin
  execute format(
    'revoke temporary on database %I from public, anon, authenticated, sumdoor_api, sumdoor_service, sumdoor_jobs',
    current_database()
  );
  if has_database_privilege('authenticated', current_database(), 'TEMPORARY') then
    raise exception 'authenticated still holds TEMPORARY on database %', current_database()
      using errcode = '42501';
  end if;
end
$$;
