-- Context: Access · Platform · Block: B02/S2 · Band: 00–09 (spine)
-- The RLS helpers every later policy composes (ADR 0004 D3, ADR 0009 D3–D6). Each is STABLE,
-- SECURITY DEFINER with `set search_path = ''`, so it reads `spaces` or `private.*` and `auth.*` as
-- its owner whatever the caller holds, and `(select auth.uid())` keeps Postgres' initPlan cache.
-- Every function starts executable by no runtime role (DS-73); each states its grant:
--   authenticated  every helper: the policies of later files run as this role
--   sumdoor_service   is_platform_admin, has_platform_capability, is_aal2: `superAdminProcedure` checks
--                  them inside its service transaction (ADR 0009 D6); BYPASSRLS needs no policy helper
--   sumdoor_jobs      none: it bypasses RLS and reaches `private.*` only through named functions
-- `private.platform_admin` lands in 06_private_platform.sql (B02/S3), after this file, so the two
-- helpers that read it are PL/pgSQL, whose bodies resolve their tables at the first call.

create function private.space_ids_for_user()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select s.id from public.spaces s where s.owner_id = (select auth.uid())
$$;

comment on function private.space_ids_for_user() is
  'The Spaces the calling User owns; every Space table''s policy is space_id in (select private.space_ids_for_user()) (ADR 0004 D3).';

revoke all on function private.space_ids_for_user() from public;
grant execute on function private.space_ids_for_user() to authenticated;

create function private.owns_space(space uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.spaces s where s.id = owns_space.space and s.owner_id = (select auth.uid())
  )
$$;

comment on function private.owns_space(uuid) is
  'Whether the calling User owns the given Space; false for a null or unknown id (storage, realtime and credential checks).';

revoke all on function private.owns_space(uuid) from public;
grant execute on function private.owns_space(uuid) to authenticated;

create function private.is_platform_admin()
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  return exists (
    select 1 from private.platform_admin pa where pa.user_id = (select auth.uid())
  );
end;
$$;

comment on function private.is_platform_admin() is
  'Whether the calling User has a private.platform_admin row; for read policies and superAdminProcedure, never a write policy (ADR 0009 D6).';

revoke all on function private.is_platform_admin() from public;
grant execute on function private.is_platform_admin() to authenticated, sumdoor_service;

create function private.has_platform_capability(capability text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if capability is null or capability not in ('governance', 'support') then
    raise exception 'unknown platform capability: %', coalesce(capability, 'null')
      using errcode = '22023';
  end if;
  return exists (
    select 1 from private.platform_admin pa
    where pa.user_id = (select auth.uid()) and has_platform_capability.capability = any (pa.capabilities)
  );
end;
$$;

comment on function private.has_platform_capability(text) is
  'Whether the calling Platform Admin holds the capability (governance or support); any other value raises 22023 (ADR 0009 D6).';

revoke all on function private.has_platform_capability(text) from public;
grant execute on function private.has_platform_capability(text) to authenticated, sumdoor_service;

create function private.is_aal2()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select auth.jwt() ->> 'aal'), '') = 'aal2'
$$;

comment on function private.is_aal2() is
  'Whether the caller''s JWT claims carry aal = aal2 (TOTP); the restrictive credential policies and superAdminProcedure require it (ADR 0009 D3, D6).';

revoke all on function private.is_aal2() from public;
grant execute on function private.is_aal2() to authenticated, sumdoor_service;
