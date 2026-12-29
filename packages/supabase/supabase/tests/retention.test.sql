-- Context: Platform · Block: B02/S3 · Band: 00–09
-- Retention is data (DZ-81, ADR 0022 D1): every ordinary or partitioned table in `public` and
-- `private` has a comment that ends `retention: <json>`, read here with ::jsonb and validated key by
-- key; a problem fails naming the table. Then each B02 table's clause is compared with S3's list
-- (step 1d), and planted tables prove each check goes red.
--   clause  {"rules": [rule, …], "export": true|false, "export_omit"?: [column, …]}
--   rule    keep      space_life | global | P<n>D | P<n>M | P<n>Y            required
--           from      a timestamptz, timestamp or date column              with a duration only
--           where     {column: "null" | "not_null" | [values]}               optional
--           action    "delete" | {"null": [nullable column, …]}            required
--           objects   a column holding a Vault path or path array           optional
--           keep_latest_per  a column                                       optional
begin;
create extension if not exists pgtap with schema extensions;
set search_path = extensions, public;

select plan(26);

create function pg_temp.clause(rel regclass) returns jsonb language sql as $$
  select substring(obj_description(rel, 'pg_class') from 'retention: (\{.*\})\s*$')::jsonb
$$;

create function pg_temp.retention_problems() returns setof text language plpgsql as $$
declare
  t record;
  label text;
  raw text;
  clause jsonb;
  rule jsonb;
  i integer;
  k text;
  v jsonb;
  col text;
  col_type text;
  col_not_null boolean;
  has_duration boolean;
begin
  for t in
    select c.oid, n.nspname || '.' || c.relname as name
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname in ('public', 'private') and c.relkind in ('r', 'p') and not c.relispartition
    order by 2
  loop
    label := t.name || ': ';
    raw := substring(obj_description(t.oid, 'pg_class') from 'retention: (\{.*\})\s*$');
    if raw is null then
      return next label || 'no retention clause at the end of the table comment';
      continue;
    end if;
    begin
      clause := raw::jsonb;
    exception when others then
      return next label || 'the retention clause is not JSON';
      continue;
    end;
    if jsonb_typeof(clause) <> 'object' then
      return next label || 'the retention clause is not an object';
      continue;
    end if;
    for k in select jsonb_object_keys(clause) loop
      if k not in ('rules', 'export', 'export_omit') then
        return next label || 'unknown key ' || k;
      end if;
    end loop;
    if jsonb_typeof(clause -> 'export') is distinct from 'boolean' then
      return next label || 'export must be true or false';
    end if;
    if clause ? 'export_omit' then
      if jsonb_typeof(clause -> 'export_omit') <> 'array' then
        return next label || 'export_omit must be an array of columns';
      else
        for col in select jsonb_array_elements_text(clause -> 'export_omit') loop
          if not exists (select 1 from pg_attribute a where a.attrelid = t.oid and a.attname = col
                         and a.attnum > 0 and not a.attisdropped) then
            return next label || 'export_omit names no column: ' || col;
          end if;
        end loop;
      end if;
    end if;
    if jsonb_typeof(clause -> 'rules') is distinct from 'array' or jsonb_array_length(clause -> 'rules') = 0 then
      return next label || 'rules must be a non-empty array';
      continue;
    end if;

    i := 0;
    for rule in select jsonb_array_elements(clause -> 'rules') loop
      i := i + 1;
      label := t.name || ': rule ' || i || ': ';
      if jsonb_typeof(rule) <> 'object' then
        return next label || 'not an object';
        continue;
      end if;
      for k in select jsonb_object_keys(rule) loop
        if k not in ('keep', 'from', 'where', 'action', 'objects', 'keep_latest_per') then
          return next label || 'unknown key ' || k;
        end if;
      end loop;

      if coalesce(rule ->> 'keep', '') !~ '^(space_life|global|P[1-9][0-9]*[DMY])$' then
        return next label || 'keep must be space_life, global or P<n>D, P<n>M or P<n>Y';
      end if;
      has_duration := coalesce(rule ->> 'keep', '') ~ '^P';
      if has_duration then
        select format_type(a.atttypid, a.atttypmod) into col_type
        from pg_attribute a
        where a.attrelid = t.oid and a.attname = rule ->> 'from' and a.attnum > 0 and not a.attisdropped;
        if rule ->> 'from' is null then
          return next label || 'a duration needs from';
        elsif col_type is null or col_type not in ('timestamp with time zone', 'timestamp without time zone', 'date') then
          return next label || 'from names no timestamp column: ' || (rule ->> 'from');
        end if;
      elsif rule ? 'from' then
        return next label || 'from goes only with a duration';
      end if;

      if rule ? 'where' then
        if jsonb_typeof(rule -> 'where') <> 'object' then
          return next label || 'where must be an object';
        else
          for k, v in select * from jsonb_each(rule -> 'where') loop
            if not exists (select 1 from pg_attribute a where a.attrelid = t.oid and a.attname = k
                           and a.attnum > 0 and not a.attisdropped) then
              return next label || 'where names no column: ' || k;
            end if;
            if not (v in ('"null"'::jsonb, '"not_null"'::jsonb) or jsonb_typeof(v) = 'array') then
              return next label || 'where.' || k || ' must be "null", "not_null" or an array of values';
            end if;
          end loop;
        end if;
      end if;

      if rule -> 'action' = '"delete"'::jsonb then
        null;
      elsif jsonb_typeof(rule -> 'action') = 'object'
            and (select array_agg(x) from jsonb_object_keys(rule -> 'action') x) = array['null']
            and jsonb_typeof(rule -> 'action' -> 'null') = 'array'
            and jsonb_array_length(rule -> 'action' -> 'null') > 0 then
        -- (not #> '{action,null}': an unquoted null in an array literal is a NULL element)
        for col in select jsonb_array_elements_text(rule -> 'action' -> 'null') loop
          col_not_null := null;
          select a.attnotnull into col_not_null
          from pg_attribute a
          where a.attrelid = t.oid and a.attname = col and a.attnum > 0 and not a.attisdropped;
          if col_not_null is null then
            return next label || 'action nulls no column: ' || col;
          elsif col_not_null then
            return next label || 'action nulls a NOT NULL column: ' || col;
          end if;
        end loop;
      else
        return next label || 'action must be "delete" or {"null": [columns]}';
      end if;

      foreach k in array array['objects', 'keep_latest_per'] loop
        if rule ? k and not exists (select 1 from pg_attribute a where a.attrelid = t.oid
                                    and a.attname = rule ->> k and a.attnum > 0 and not a.attisdropped) then
          return next label || k || ' names no column: ' || coalesce(rule ->> k, 'null');
        end if;
      end loop;
    end loop;
  end loop;
end;
$$;

select is_empty('select * from pg_temp.retention_problems()',
  'every public and private table ends its comment with a valid retention clause (DZ-81, ADR 0022 D1)');
select cmp_ok(
  (select count(*)::int from pg_class c
   where c.relnamespace in ('public'::regnamespace, 'private'::regnamespace) and c.relkind in ('r', 'p')
     and not c.relispartition),
  '>=', 13, 'the walk covers the 13 B02 tables'
);

-- Step 1d: each B02 table's clause is the one S3's list sets.
select is(pg_temp.clause('public.currencies'), '{"rules":[{"keep":"global","action":"delete"}],"export":false}',
  'currencies: global');
select is(pg_temp.clause('public.countries'), '{"rules":[{"keep":"global","action":"delete"}],"export":false}',
  'countries: global');
select is(pg_temp.clause('public.users'), '{"rules":[{"keep":"space_life","action":"delete"}],"export":true}',
  'users: space_life, exported');
select is(pg_temp.clause('public.spaces'), '{"rules":[{"keep":"space_life","action":"delete"}],"export":true}',
  'spaces: space_life, exported');
select is(pg_temp.clause('private.platform_admin'),
  '{"rules":[{"keep":"space_life","action":"delete"}],"export":false}', 'platform_admin: space_life');
select is(pg_temp.clause('private.platform_audit'),
  '{"rules":[{"keep":"P6Y","from":"at","action":"delete"}],"export":false}', 'platform_audit: P6Y from at');
select is(pg_temp.clause('private.platform_settings'),
  '{"rules":[{"keep":"global","action":"delete"}],"export":false}', 'platform_settings: global');
select is(pg_temp.clause('private.api_keys'),
  '{"rules":[{"keep":"P90D","from":"revoked_at","where":{"revoked_at":"not_null"},"action":"delete"},
             {"keep":"P90D","from":"expires_at","where":{"revoked_at":"null","expires_at":"not_null"},"action":"delete"},
             {"keep":"space_life","where":{"revoked_at":"null","expires_at":"null"},"action":"delete"}],
    "export":false}',
  'api_keys: P90D from revoked_at, else P90D from expires_at, else space_life');
select is(pg_temp.clause('private.oauth_clients'),
  '{"rules":[{"keep":"global","action":"delete"}],"export":false}', 'oauth_clients: global');
select is(pg_temp.clause('private.oauth_codes'),
  '{"rules":[{"keep":"P1D","from":"expires_at","action":"delete"}],"export":false}', 'oauth_codes: P1D from expires_at');
select is(pg_temp.clause('private.oauth_tokens'),
  '{"rules":[{"keep":"P30D","from":"revoked_at","where":{"revoked_at":"not_null"},"action":"delete"},
             {"keep":"P30D","from":"refresh_expires_at","where":{"revoked_at":"null"},"action":"delete"}],
    "export":false}',
  'oauth_tokens: P30D from revoked_at, else from refresh_expires_at');
select is(pg_temp.clause('private.provider_credentials'),
  '{"rules":[{"keep":"space_life","action":"delete"}],"export":false}', 'provider_credentials: space_life');
select is(pg_temp.clause('private.saltedge_customers'),
  '{"rules":[{"keep":"space_life","action":"delete"}],"export":true}',
  'saltedge_customers: space_life, in the GDPR export (ADR 0009 D5)');

select is(pg_temp.clause('public.merchants'),
  '{"rules":[{"keep":"global","action":"delete"}],"export":false}', 'merchants: global');
select is(pg_temp.clause('public.merchant_aliases'),
  '{"rules":[{"keep":"global","where":{"space_id":"null"},"action":"delete"},
             {"keep":"space_life","where":{"space_id":"not_null"},"action":"delete"}],"export":true}',
  'merchant_aliases: global aliases survive erasure, Space aliases leave with their Space');
select is(pg_temp.clause('public.merchant_submissions'),
  '{"rules":[{"keep":"space_life","action":"delete"}],"export":true}', 'merchant_submissions: Space lifetime');
select is(pg_temp.clause('public.space_merchant_overrides'),
  '{"rules":[{"keep":"space_life","action":"delete","objects":"logo_path"}],"export":true}',
  'space_merchant_overrides: remove the private Vault object before erasure');

select is(pg_temp.clause(rel), '{"rules":[{"keep":"space_life","action":"delete"}],"export":true}'::jsonb,
  rel::text || ' belongs in the Space export and leaves with the Space')
from unnest(array['public.rollups_monthly', 'public.transfers', 'public.transfer_suggestions', 'public.rejected_transfers']::regclass[]) rel;

select is(pg_temp.clause('public.notification_settings'),
  '{"rules":[{"keep":"space_life","action":"delete"}],"export":true}', 'export sparse settings for the life of the Space');
select is(pg_temp.clause('public.notification_deliveries'),
  '{"rules":[{"keep":"P90D","from":"finished_at","where":{"status":["combined","sent","skipped","failed"]},"action":"delete"}],"export":false}',
  'only terminal deliveries expire, 90 days from their finish');

-- Planted controls: each refused, named by table.
create table public.retention_probe_none (id integer);
create table private.retention_probe_words (id integer);
comment on table private.retention_probe_words is 'kept for a while';
create table public.retention_probe_trailing (id integer);
comment on table public.retention_probe_trailing is
  'x retention: {"rules":[{"keep":"global","action":"delete"}],"export":false} and then words';
create table public.retention_probe_json (id integer);
comment on table public.retention_probe_json is 'x retention: {"rules": [}';
create table public.retention_probe_shape (id integer, at timestamptz, note text not null);
comment on table public.retention_probe_shape is
  'x retention: {"rules":[{"keep":"forever","action":"delete"},{"keep":"P30D","action":"delete"},{"keep":"P30D","from":"nope","action":"delete"},{"keep":"global","from":"at","action":"delete"},{"keep":"P30D","from":"note","where":{"missing":"null","note":"maybe"},"action":"archive"},{"keep":"P1Y","from":"at","action":{"null":["note","gone"]},"objects":"gone","ttl":1}],"export_omit":["gone"]}';
create table public.retention_probe_empty (id integer);
comment on table public.retention_probe_empty is 'x retention: {"rules":[],"export":true}';
create table public.retention_probe_kinds (id integer);
comment on table public.retention_probe_kinds is
  'x retention: {"rules":["delete",{"keep":"global","where":"all","action":"delete","keep_latest_per":"gone"}],"export":true,"export_omit":"id","ttl":1}';
-- A clause that uses every key ADR 0022 D1 allows, legally: it must raise no problem, so the
-- validator refuses nothing a later table may write.
create table public.retention_probe_full (id integer, at date, kind text, path text, note text);
comment on table public.retention_probe_full is
  'x retention: {"rules":[{"keep":"P12M","from":"at","where":{"kind":["a","b"],"note":"null","path":"not_null"},"action":{"null":["path","note"]},"objects":"path","keep_latest_per":"kind"},{"keep":"P7D","from":"at","action":"delete"},{"keep":"space_life","action":"delete"}],"export":true,"export_omit":["note"]}';

select set_eq('select * from pg_temp.retention_problems()',
  array[
    'public.retention_probe_none: no retention clause at the end of the table comment',
    'private.retention_probe_words: no retention clause at the end of the table comment',
    'public.retention_probe_trailing: no retention clause at the end of the table comment',
    'public.retention_probe_json: the retention clause is not JSON',
    'public.retention_probe_empty: rules must be a non-empty array',
    'public.retention_probe_kinds: unknown key ttl',
    'public.retention_probe_kinds: export_omit must be an array of columns',
    'public.retention_probe_kinds: rule 1: not an object',
    'public.retention_probe_kinds: rule 2: where must be an object',
    'public.retention_probe_kinds: rule 2: keep_latest_per names no column: gone',
    'public.retention_probe_shape: export must be true or false',
    'public.retention_probe_shape: export_omit names no column: gone',
    'public.retention_probe_shape: rule 1: keep must be space_life, global or P<n>D, P<n>M or P<n>Y',
    'public.retention_probe_shape: rule 2: a duration needs from',
    'public.retention_probe_shape: rule 3: from names no timestamp column: nope',
    'public.retention_probe_shape: rule 4: from goes only with a duration',
    'public.retention_probe_shape: rule 5: from names no timestamp column: note',
    'public.retention_probe_shape: rule 5: where names no column: missing',
    'public.retention_probe_shape: rule 5: where.note must be "null", "not_null" or an array of values',
    'public.retention_probe_shape: rule 5: action must be "delete" or {"null": [columns]}',
    'public.retention_probe_shape: rule 6: unknown key ttl',
    'public.retention_probe_shape: rule 6: action nulls a NOT NULL column: note',
    'public.retention_probe_shape: rule 6: action nulls no column: gone',
    'public.retention_probe_shape: rule 6: objects names no column: gone'
  ],
  'planted: a table without a clause, a clause that is not last, malformed JSON and every malformed key are named; a clause using every allowed key raises nothing'
);

select * from finish();
rollback;
