-- Context: Platform · Block: B02/S3 · Band: 00–09 (spine)
-- The staff plane (ADR 0009 D3, D6; D18, D34): who may use the superadmin door, the append-only
-- trail of every write it makes, and the keyed platform facts it and the erasure saga write. Each
-- table is ENABLE + FORCE RLS with no policy, so no role that honours RLS reaches a row, and the
-- grants decide the rest: `private`'s default privileges give `sumdoor_service` DML on every table
-- (DS-72), narrowed below where a table must be narrower; `anon`, `authenticated`, `sumdoor_api` and
-- `sumdoor_jobs` hold nothing (the missing grant is the control). The `updated_at` trigger of
-- `platform_settings` is attached in 09_realtime.sql: `util.set_updated_at()` is declared in
-- 08_functions.sql, after this file, and 08's migration runs before this file's. The file ends with
-- the TRUNCATE guard that 20261009110000_storage.sql attaches to storage.objects.

-- ── private.platform_admin ─────────────────────────────────────────────────────────────────────────

create table private.platform_admin (
  user_id uuid not null,
  capabilities text[] not null,
  granted_at timestamptz not null default now(),
  granted_by uuid,
  constraint platform_admin_pkey primary key (user_id),
  constraint platform_admin_user_id_fkey foreign key (user_id) references public.users (id) on delete cascade,
  constraint platform_admin_capabilities_check check (
    cardinality(capabilities) > 0 and capabilities <@ array['governance', 'support']::text[]
  ),
  constraint platform_admin_not_self_granted check (granted_by <> user_id)
);

comment on table private.platform_admin is
  'Who may use the superadmin door, and with which capabilities; the owner is the only row in V1 (D18). Never a flag on users, never self-granted, and never a way into another User''s Space (ADR 0009 D6). retention: {"rules":[{"keep":"space_life","action":"delete"}],"export":false}';
comment on column private.platform_admin.user_id is
  'the User who is a Platform Admin; the row goes with the User';
comment on column private.platform_admin.capabilities is
  'the superadmin capabilities the Platform Admin holds, a non-empty subset of governance and support; superAdminProcedure(capability) refuses a door whose capability is missing (ADR 0009 D6)';
comment on column private.platform_admin.granted_at is
  'when the capabilities were last granted; stamped by private.guard_platform_admin() when a Platform Admin grants them';
comment on column private.platform_admin.granted_by is
  'the Platform Admin who granted the row, stamped from the acting admin and never the row''s own User; null for the first Platform Admin, which the table owner''s bootstrap writes (seed locally, tooling/auth/mint-user.ts on hosted, B04); no foreign key, so it outlives the granter';

alter table private.platform_admin enable row level security;
alter table private.platform_admin force row level security;

-- Grants. Of the runtime roles only sumdoor_service holds anything: the superadmin door
-- (`superadmin.admins.*`, B31) writes the table on a service transaction, and anon, authenticated,
-- sumdoor_api and sumdoor_jobs hold nothing. The only other grantee in the table's ACL is its owner,
-- postgres, which is how the owner-run bootstrap writes the first row; service_role holds no USAGE on
-- `private`. Default privileges already give sumdoor_service this DML; the block states it.
revoke all on table private.platform_admin from public, anon, authenticated, sumdoor_jobs;
grant select, insert, update, delete on table private.platform_admin to sumdoor_service;

-- Never self-granted. When the transaction names an acting User — `app.audit_actor_id`, which
-- superAdminProcedure sets, or else the JWT subject — that User must already hold governance and may
-- not write their own row, and the guard stamps the grant with them. An INSERT or UPDATE that names
-- no acting User is the bootstrap of the first Platform Admin and passes as written, `granted_by`
-- null or a check-guarded other User, only when the session's role is the table's owner or a member
-- of it, as a role with the SUPERUSER attribute is (seed locally; tooling/auth/mint-user.ts on an
-- owner connection on hosted, B04/S2b). sumdoor_service, the only runtime role that holds INSERT or
-- UPDATE here, is neither, so a service transaction that sets neither `app.audit_actor_id` nor a
-- JWT subject is refused: it cannot mint or widen a Platform Admin (DS-110).
-- The guard fires on INSERT and UPDATE only. A DELETE revokes and grants nothing, and it is not
-- guarded here: sumdoor_service holds DELETE, and the row also goes by cascade when its User is erased,
-- where a row trigger would fire as well. Who may revoke is for `superadmin.admins.*` (B31).
-- The function is SECURITY DEFINER, so `current_user` is its owner whoever writes; the caller is the
-- role the session took with SET [LOCAL] ROLE, which the `role` setting keeps inside the function,
-- or `session_user` when that setting is `none`.
-- SECURITY DEFINER because sumdoor_service has no USAGE on schema auth; EXECUTE is granted to no runtime
-- role, because a trigger fires without it.
create function private.guard_platform_admin()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := coalesce(nullif(current_setting('app.audit_actor_id', true), '')::uuid, (select auth.uid()));
  caller name := coalesce(nullif(current_setting('role', true), 'none'), session_user);
begin
  if actor is null then
    if not pg_catalog.pg_has_role(
      caller, (select c.relowner from pg_catalog.pg_class c where c.oid = tg_relid), 'MEMBER'
    ) then
      raise exception 'private.platform_admin: a write that names no acting User is refused outside the owner''s bootstrap'
        using errcode = '42501';
    end if;
    return new;
  end if;
  if actor = new.user_id then
    raise exception 'private.platform_admin: a Platform Admin cannot grant themselves'
      using errcode = '42501';
  end if;
  if not exists (
    select 1 from private.platform_admin pa
    where pa.user_id = actor and 'governance' = any (pa.capabilities)
  ) then
    raise exception 'private.platform_admin: only a Platform Admin holding governance grants capabilities'
      using errcode = '42501';
  end if;
  new.granted_by := actor;
  new.granted_at := now();
  return new;
end;
$$;

comment on function private.guard_platform_admin() is
  'BEFORE INSERT OR UPDATE on private.platform_admin: when the transaction names an acting User, refuses a self-grant and a grant by anyone but a governance Platform Admin, and stamps granted_by and granted_at with the acting admin; an INSERT or UPDATE that names no acting User passes as written only when the session''s role is the table''s owner or a member of it, the bootstrap of the first Platform Admin, and is refused for sumdoor_service; a DELETE is not guarded (ADR 0009 D6; DS-110).';

revoke all on function private.guard_platform_admin() from public;

create trigger guard_platform_admin
  before insert or update on private.platform_admin
  for each row execute function private.guard_platform_admin();

-- ── private.platform_audit ─────────────────────────────────────────────────────────────────────────

create table private.platform_audit (
  id uuid not null default gen_random_uuid(),
  admin_id uuid,
  capability text,
  door text not null,
  target_kind text not null,
  target_id text not null,
  space_id uuid,
  before jsonb,
  after jsonb,
  request_id text not null,
  at timestamptz not null default now(),
  constraint platform_audit_pkey primary key (id),
  constraint platform_audit_actor_check check (
    (admin_id is null and capability is null)
    or (admin_id is not null and capability is not null and capability in ('governance', 'support'))
  ),
  constraint platform_audit_door_check check (door <> ''),
  constraint platform_audit_target_kind_check check (target_kind <> ''),
  constraint platform_audit_target_id_check check (target_id <> ''),
  constraint platform_audit_request_id_check check (request_id <> '')
);

create index platform_audit_space_id_idx on private.platform_audit (space_id) where space_id is not null;
create index platform_audit_at_idx on private.platform_audit (at);

comment on table private.platform_audit is
  'Append-only trail of every superadmin and system write: who, under which capability, through which door, on what, before and after (ADR 0009 D6). Written only by private.record_platform_operation(); changed only by the app.privacy_op writers — private.redact_platform_audit(space_id) at erasure and the 6-year retention purge (DZ-81). No foreign keys, so a row outlives its admin and its Space. retention: {"rules":[{"keep":"P6Y","from":"at","action":"delete"}],"export":false}';
comment on column private.platform_audit.id is
  'the audit row id';
comment on column private.platform_audit.admin_id is
  'the Platform Admin who wrote, from the transaction''s app.audit_actor_id; null for a system write (the erasure saga, the owner-run bootstrap); no foreign key, so the trail outlives the admin';
comment on column private.platform_audit.capability is
  'the superadmin capability the door required (governance or support); null exactly when the write is a system write';
comment on column private.platform_audit.door is
  'the door that wrote, by its procedure name, so a row reads back to its code path';
comment on column private.platform_audit.target_kind is
  'what kind of thing was written: the table or entity name';
comment on column private.platform_audit.target_id is
  'the id or key of the thing written';
comment on column private.platform_audit.space_id is
  'the Space the write reached, when it reached one; nulled by private.redact_platform_audit at that Space''s erasure (DZ-81)';
comment on column private.platform_audit.before is
  'the written fields before the write: ids, statuses and public fields, never a Space''s descriptor or evidence (ADR 0009 D7); nulled at the Space''s erasure';
comment on column private.platform_audit.after is
  'the written fields after the write, under the same rule as before; nulled at the Space''s erasure';
comment on column private.platform_audit.request_id is
  'the request the write ran under, so the audit row joins its logs';
comment on column private.platform_audit.at is
  'when the write was recorded (the transaction time); the 6-year retention runs from it';

alter table private.platform_audit enable row level security;
alter table private.platform_audit force row level security;

-- Grants. sumdoor_service reads the trail (the superadmin audit page) and writes it only through
-- private.record_platform_operation(), so the default DML is narrowed to SELECT: no runtime role can
-- INSERT, UPDATE, DELETE or TRUNCATE a row in its own name.
revoke all on table private.platform_audit from public, anon, authenticated, sumdoor_jobs, sumdoor_service;
grant select on table private.platform_audit to sumdoor_service;

-- Append-only. No runtime role holds UPDATE, DELETE or TRUNCATE, so only a function owned by the
-- table's owner can change a row, and this trigger admits exactly two such writers, each named by
-- the transaction-local GUC `app.privacy_op` it sets as it starts with set_config(…, true) and clears
-- before it returns (DZ-81; ADR 0009 D3):
--   redact_platform_audit  private.redact_platform_audit(space_id) (B31): an UPDATE that nulls
--                          space_id, before and after and changes nothing else.
--   retention_apply        private.retention_apply(…) (B31), the daily sweep: a DELETE of a row
--                          older than the table's clause, P6Y from `at`.
-- Anything else — another column, a younger row, an unset or unknown value, TRUNCATE — is refused,
-- the table owner included. platform.test.sql asserts that no other function mentions the GUC.
create function private.platform_audit_append_only()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  op text := coalesce(current_setting('app.privacy_op', true), '');
begin
  if tg_level = 'ROW' then
    if tg_op = 'UPDATE' and op = 'redact_platform_audit' then
      if new.space_id is null and new.before is null and new.after is null
         and to_jsonb(new) - array['space_id', 'before', 'after'] = to_jsonb(old) - array['space_id', 'before', 'after']
      then
        return new;
      end if;
    elsif tg_op = 'DELETE' and op = 'retention_apply' then
      if old.at < now() - interval '6 years' then
        return old;
      end if;
    end if;
  end if;
  raise exception 'private.platform_audit is append-only: % refused outside its app.privacy_op writers', tg_op
    using errcode = '42501';
end;
$$;

comment on function private.platform_audit_append_only() is
  'Refuses UPDATE, DELETE and TRUNCATE on private.platform_audit except a redaction under app.privacy_op = redact_platform_audit and a delete of a row older than 6 years under app.privacy_op = retention_apply (DZ-81).';

revoke all on function private.platform_audit_append_only() from public;

create trigger platform_audit_append_only
  before update or delete on private.platform_audit
  for each row execute function private.platform_audit_append_only();

create trigger platform_audit_no_truncate
  before truncate on private.platform_audit
  for each statement execute function private.platform_audit_append_only();

-- The single writer, teed by auditedWrite in superAdminProcedure (B05). The acting admin comes from
-- the transaction's `app.audit_actor_id`, never from an argument, and must hold the capability the
-- door names; a write with no capability is a system write (the erasure saga, the owner-run
-- bootstrap) and must carry no actor. The row's id is generated here and the insert returns nothing
-- (AGENTS.md §9). Of the runtime roles only sumdoor_service executes it: every caller is a service rung
-- (DS-72).
create function private.record_platform_operation(
  capability text,
  door text,
  target_kind text,
  target_id text,
  space_id uuid,
  before jsonb,
  after jsonb,
  request_id text
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  actor uuid := nullif(current_setting('app.audit_actor_id', true), '')::uuid;
  audit_id uuid := gen_random_uuid();
begin
  if record_platform_operation.capability is null then
    if actor is not null then
      raise exception 'record_platform_operation: a Platform Admin''s write names its capability'
        using errcode = '22023';
    end if;
  elsif record_platform_operation.capability not in ('governance', 'support') then
    raise exception 'record_platform_operation: unknown platform capability: %', record_platform_operation.capability
      using errcode = '22023';
  elsif actor is null or not exists (
    select 1 from private.platform_admin pa
    where pa.user_id = actor and record_platform_operation.capability = any (pa.capabilities)
  ) then
    raise exception 'record_platform_operation: the acting User does not hold %', record_platform_operation.capability
      using errcode = '42501';
  end if;

  insert into private.platform_audit (
    id, admin_id, capability, door, target_kind, target_id, space_id, before, after, request_id
  ) values (
    audit_id, actor, record_platform_operation.capability, record_platform_operation.door,
    record_platform_operation.target_kind, record_platform_operation.target_id,
    record_platform_operation.space_id, record_platform_operation.before,
    record_platform_operation.after, record_platform_operation.request_id
  );
  return audit_id;
end;
$$;

comment on function private.record_platform_operation(text, text, text, text, uuid, jsonb, jsonb, text) is
  'The single writer of private.platform_audit: records one superadmin write by the transaction''s app.audit_actor_id under a capability it holds, or one system write with no actor; returns the audit row id (ADR 0009 D6).';

revoke all on function private.record_platform_operation(text, text, text, text, uuid, jsonb, jsonb, text) from public;
grant execute on function private.record_platform_operation(text, text, text, text, uuid, jsonb, jsonb, text) to sumdoor_service;

-- ── private.platform_settings ──────────────────────────────────────────────────────────────────────

create table private.platform_settings (
  key text not null,
  value jsonb not null,
  updated_by uuid,
  updated_at timestamptz not null default now(),
  constraint platform_settings_pkey primary key (key),
  constraint platform_settings_key_check check (key ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$'),
  constraint platform_settings_updated_by_fkey foreign key (updated_by) references public.users (id) on delete set null
);

comment on table private.platform_settings is
  'Keyed, non-secret platform facts: the Salt Edge Test-clock dates, the written Test extension (DZ-82), the Test-access record <provider>.test_access (DZ-84) and the Test Connection counter (ADR 0008 D3). Written only through superAdminProcedure and the erasure saga''s system write; authenticated and sumdoor_jobs hold no grant and read it only through private.provider_access(provider) (B13/S2). retention: {"rules":[{"keep":"global","action":"delete"}],"export":false}';
comment on column private.platform_settings.key is
  'the fact''s name, <namespace>.<name>, such as saltedge.test_granted_at or <provider>.test_access';
comment on column private.platform_settings.value is
  'the fact itself as JSON: a date, a counter or a small record such as {until, confirmation_ref}; never a secret';
comment on column private.platform_settings.updated_by is
  'the Platform Admin who last wrote the fact; null for a system write, or once that User is gone';
comment on column private.platform_settings.updated_at is
  'when the fact last changed; kept by util.set_updated_at()';

alter table private.platform_settings enable row level security;
alter table private.platform_settings force row level security;

-- Grants. Of the runtime roles only sumdoor_service holds anything: superAdminProcedure
-- (superadmin.settings.*, B16) and the erasure saga read and write the table on a service
-- transaction; authenticated and sumdoor_jobs read it only through private.provider_access (B13/S2).
-- Default privileges already give sumdoor_service this DML; the block states it.
revoke all on table private.platform_settings from public, anon, authenticated, sumdoor_jobs;
grant select, insert, update, delete on table private.platform_settings to sumdoor_service;

-- ── private.storage_no_truncate() ──────────────────────────────────────────────────────────────────

-- Refuses TRUNCATE on storage.objects whichever role runs it: storage.test.sql holds it for anon,
-- authenticated, service_role and postgres, the roles that hold TRUNCATE there and that the test's
-- owner session can act as. Two more roles pass the privilege check, supabase_storage_admin (the
-- table's owner) and supabase_admin (through its SUPERUSER attribute); postgres cannot SET ROLE to
-- either, and logged in as each on the local stack the trigger refuses them the same way
-- (measured). supabase_storage_admin granted TRUNCATE to anon and authenticated, a revoke by
-- postgres changes nothing, and TRUNCATE ignores RLS, so a session acting as anon or authenticated
-- could otherwise empty every Space's Vault in one statement. The trigger is attached by
-- <ts>_storage.sql (20261009110000), beside the buckets, because schemas/ holds no storage DDL.
-- EXECUTE is granted to no runtime role (DS-73): a trigger fires without it.
create function private.storage_no_truncate()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'TRUNCATE on storage.% is refused: objects are removed through the Storage API or a service door', tg_table_name
    using errcode = '42501';
end;
$$;

comment on function private.storage_no_truncate() is
  'Refuses TRUNCATE on storage.objects: Supabase grants TRUNCATE to anon and authenticated there, postgres cannot revoke it, and TRUNCATE ignores RLS.';

revoke all on function private.storage_no_truncate() from public;
