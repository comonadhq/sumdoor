import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { SUPABASE_DIR } from "./derive-schema";
import { SCRATCH_ENTRIES } from "./schema-drift";

export const SLOW = 300_000;
export const DECLARATIVE_TEST_TIMEOUT_MS = 90_000;
export const MAX_CONCURRENT_CLI = 1;
export const LATE = "20261009120000";
export const LATE_HEADER =
  "-- stack lane: ops\n-- Context: Platform · Block: B02/S4 · Band: 00–09\n";

export interface ScratchTracker {
  readonly dirs: string[];
  readonly scratch: (prefix: string) => string;
  readonly supabaseCopy: (prefix: string) => string;
  readonly cleanup: () => void;
}

export function createScratchTracker(): ScratchTracker {
  const dirs: string[] = [];
  const scratch = (prefix: string) => {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    dirs.push(dir);
    return dir;
  };
  const supabaseCopy = (prefix: string) => {
    const copy = scratch(prefix);
    for (const entry of SCRATCH_ENTRIES) {
      cpSync(join(SUPABASE_DIR, entry), join(copy, entry), { recursive: true });
    }
    return copy;
  };
  const cleanup = () => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  };
  return { dirs, scratch, supabaseCopy, cleanup };
}

export function plant(copy: string, file: string, rewrite: (sql: string) => string): void {
  const path = join(copy, file);
  const before = existsSync(path) ? readFileSync(path, "utf8") : "";
  const after = rewrite(before);
  if (after === before) throw new Error(`planted: ${file} unchanged`);
  writeFileSync(path, after);
}

export const swap = (from: string, to: string) => (sql: string) => sql.replace(from, to);
export const drop = (from: string) => swap(from, "");

let running = 0;
const waiting: (() => void)[] = [];

export async function limited<T>(run: () => Promise<T>): Promise<T> {
  if (running >= MAX_CONCURRENT_CLI) {
    await new Promise<void>((resolve) => waiting.push(resolve));
  } else {
    running += 1;
  }
  try {
    return await run();
  } finally {
    const next = waiting.shift();
    if (next !== undefined) next();
    else running -= 1;
  }
}

export const settle = async <T>(run: () => Promise<T>): Promise<{ value?: T; error?: string }> => {
  try {
    return { value: await limited(run) };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
};

export type Plant = {
  kind: string;
  schema: string;
  migration: string;
  rewrite: (sql: string) => string;
  statement: RegExp;
};

const USERS_SPACES = "20261009100400_users_spaces.sql";
const PLATFORM = "20261009100700_private_platform.sql";
const HELPERS = "20261009100500_private_helpers.sql";
const REALTIME = "20261009100900_realtime.sql";
const CURRENCIES = "20261009100200_currencies.sql";

export const PLANTS: Plant[] = [
  {
    kind: "a column",
    schema: "03_users.sql",
    migration: USERS_SPACES,
    rewrite: swap("  email text,\n", "  email text,\n  drift_planted text,\n"),
    statement: /^ALTER TABLE "public"\."users"\s+(ADD|DROP) COLUMN "drift_planted"/,
  },
  {
    kind: "a column's type",
    schema: "04_spaces.sql",
    migration: USERS_SPACES,
    rewrite: swap("last_active_at date", "last_active_at timestamptz"),
    statement:
      /^ALTER TABLE "public"\."spaces"\s+ALTER COLUMN "last_active_at" (TYPE|DROP DEFAULT)/,
  },
  {
    kind: "a column's nullability",
    schema: "04_spaces.sql",
    migration: USERS_SPACES,
    rewrite: swap("  name text,\n  base_currency", "  name text not null,\n  base_currency"),
    statement: /^ALTER TABLE "public"\."spaces"\s+ALTER COLUMN "name" (SET|DROP) NOT NULL$/,
  },
  {
    kind: "a column default",
    schema: "04_spaces.sql",
    migration: USERS_SPACES,
    rewrite: swap("plan text not null default 'beta'", "plan text not null default 'trial'"),
    statement: /^ALTER TABLE "public"\."spaces"\s+ALTER COLUMN "plan" SET DEFAULT '(beta|trial)'/,
  },
  {
    kind: "a CHECK's values",
    schema: "04_spaces.sql",
    migration: USERS_SPACES,
    rewrite: swap("'comp', 'lapsed'))", "'comp', 'lapsed', 'gold'))"),
    statement: /^ALTER TABLE "public"\."spaces"\s+(DROP|ADD) CONSTRAINT "spaces_plan_check"/,
  },
  {
    kind: "a foreign key's delete rule",
    schema: "04_spaces.sql",
    migration: USERS_SPACES,
    rewrite: swap(
      "foreign key (owner_id) references public.users (id) on delete cascade",
      "foreign key (owner_id) references public.users (id)",
    ),
    statement: /^ALTER TABLE "public"\."spaces"\s+(DROP|ADD) CONSTRAINT "spaces_owner_id_fkey"/,
  },
  {
    kind: "a foreign key's target",
    schema: "06_private_platform.sql",
    migration: PLATFORM,
    rewrite: swap(
      "foreign key (updated_by) references public.users (id) on delete set null",
      "foreign key (updated_by) references auth.users (id) on delete set null",
    ),
    statement:
      /^ALTER TABLE "private"\."platform_settings"\s+(DROP|ADD) CONSTRAINT "platform_settings_updated_by_fkey"/,
  },
  {
    kind: "a primary key",
    schema: "06_private_platform.sql",
    migration: PLATFORM,
    rewrite: drop("  constraint platform_settings_pkey primary key (key),\n"),
    statement:
      /^ALTER TABLE "private"\."platform_settings"\s+(DROP|ADD) CONSTRAINT "platform_settings_pkey"/,
  },
  {
    kind: "a unique constraint",
    schema: "04_spaces.sql",
    migration: USERS_SPACES,
    rewrite: drop("  constraint spaces_inbox_slug_key unique (inbox_slug),\n"),
    statement: /^ALTER TABLE "public"\."spaces"\s+(DROP|ADD) CONSTRAINT "spaces_inbox_slug_key"/,
  },
  {
    kind: "an index",
    schema: "07_private_credentials.sql",
    migration: "20261009100800_private_credentials.sql",
    rewrite: drop("create index api_keys_space_id_idx on private.api_keys (space_id);\n"),
    statement:
      /^(DROP INDEX "private"\."api_keys_space_id_idx"$|CREATE INDEX api_keys_space_id_idx )/,
  },
  {
    kind: "ENABLE ROW LEVEL SECURITY",
    schema: "02_currencies.sql",
    migration: CURRENCIES,
    rewrite: drop("alter table public.countries enable row level security;\n"),
    statement: /^ALTER TABLE "public"\."countries"\s+(ENABLE|DISABLE) ROW LEVEL SECURITY$/,
  },
  {
    kind: "FORCE ROW LEVEL SECURITY",
    schema: "02_currencies.sql",
    migration: CURRENCIES,
    rewrite: drop("alter table public.currencies force row level security;\n"),
    statement: /^ALTER TABLE "public"\."currencies"\s+(NO )?FORCE ROW LEVEL SECURITY$/,
  },
  {
    kind: "a policy's USING",
    schema: "03_users.sql",
    migration: USERS_SPACES,
    rewrite: (sql) =>
      sql.replace(
        /(create policy users_select_own on public\.users\n {2}for select to authenticated\n {2}using \()[^\n]*(\);)/,
        "$1true$2",
      ),
    statement: /^(DROP|CREATE) POLICY "users_select_own" ON "public"\."users"/,
  },
  {
    kind: "the policy on realtime.messages",
    schema: "09_realtime.sql",
    migration: REALTIME,
    rewrite: swap("extension = 'broadcast'\n    and topic in", "topic in"),
    statement: /^(DROP|CREATE) POLICY "space_topics_receive_own" ON "realtime"\."messages"/,
  },
  {
    kind: "the events of the guard trigger of 06",
    schema: "06_private_platform.sql",
    migration: PLATFORM,
    rewrite: swap(
      "  before insert or update on private.platform_admin\n",
      "  before insert or update or delete on private.platform_admin\n",
    ),
    statement:
      /^(DROP TRIGGER "guard_platform_admin" ON "private"\."platform_admin"$|CREATE TRIGGER guard_platform_admin\s)/,
  },
  {
    kind: "the append-only row trigger of 06",
    schema: "06_private_platform.sql",
    migration: PLATFORM,
    rewrite: drop(
      "create trigger platform_audit_append_only\n  before update or delete on private.platform_audit\n  for each row execute function private.platform_audit_append_only();\n",
    ),
    statement:
      /^(DROP TRIGGER "platform_audit_append_only" ON "private"\."platform_audit"$|CREATE TRIGGER platform_audit_append_only\s)/,
  },
  {
    kind: "the append-only TRUNCATE trigger of 06",
    schema: "06_private_platform.sql",
    migration: PLATFORM,
    rewrite: drop(
      "create trigger platform_audit_no_truncate\n  before truncate on private.platform_audit\n  for each statement execute function private.platform_audit_append_only();\n",
    ),
    statement:
      /^(DROP TRIGGER "platform_audit_no_truncate" ON "private"\."platform_audit"$|CREATE TRIGGER platform_audit_no_truncate\s)/,
  },
  {
    kind: "the spaces_broadcast trigger",
    schema: "09_realtime.sql",
    migration: REALTIME,
    rewrite: drop(
      "create trigger spaces_broadcast\n  after update on public.spaces\n  for each row execute function private.broadcast_space_change('id');\n",
    ),
    statement:
      /^(DROP TRIGGER "spaces_broadcast" ON "public"\."spaces"$|CREATE TRIGGER spaces_broadcast\s)/,
  },
  {
    kind: "the updated_at trigger of platform_settings",
    schema: "09_realtime.sql",
    migration: REALTIME,
    rewrite: drop(
      "create trigger platform_settings_set_updated_at\n  before update on private.platform_settings\n  for each row execute function util.set_updated_at();\n",
    ),
    statement:
      /^(DROP TRIGGER "platform_settings_set_updated_at" ON "private"\."platform_settings"$|CREATE TRIGGER platform_settings_set_updated_at\s)/,
  },
  {
    kind: "the sign-up trigger on auth.users",
    schema: "04_spaces.sql",
    migration: USERS_SPACES,
    rewrite: drop(
      "create trigger handle_new_user\n  after insert on auth.users\n  for each row execute function private.handle_new_user();\n",
    ),
    statement:
      /^(DROP TRIGGER "handle_new_user" ON "auth"\."users"$|CREATE TRIGGER handle_new_user\s+AFTER INSERT ON auth\.users\s)/,
  },
  {
    kind: "a function's body",
    schema: "94_inbox_address_reservations.sql",
    migration: "20261228130000_inbox_address_reservations.sql",
    rewrite: swap("for attempt in 1..3 loop", "for attempt in 1..2 loop"),
    statement: /^CREATE OR REPLACE FUNCTION private\.allocate_inbox_slug\(\)/,
  },
  {
    kind: "a function's SECURITY DEFINER",
    schema: "05_private_helpers.sql",
    migration: HELPERS,
    rewrite: swap(
      "create function private.is_aal2()\nreturns boolean\nlanguage sql\nstable\nsecurity definer\n",
      "create function private.is_aal2()\nreturns boolean\nlanguage sql\nstable\n",
    ),
    statement: /^CREATE OR REPLACE FUNCTION private\.is_aal2\(\)/,
  },
  {
    kind: "a function's search_path",
    schema: "06_private_platform.sql",
    migration: PLATFORM,
    rewrite: swap(
      "create function private.storage_no_truncate()\nreturns trigger\nlanguage plpgsql\nset search_path = ''\n",
      "create function private.storage_no_truncate()\nreturns trigger\nlanguage plpgsql\n",
    ),
    statement: /^CREATE OR REPLACE FUNCTION private\.storage_no_truncate\(\)/,
  },
  {
    kind: "a function's volatility",
    schema: "05_private_helpers.sql",
    migration: HELPERS,
    rewrite: swap(
      "create function private.owns_space(space uuid)\nreturns boolean\nlanguage sql\nstable\n",
      "create function private.owns_space(space uuid)\nreturns boolean\nlanguage sql\nvolatile\n",
    ),
    statement: /^CREATE OR REPLACE FUNCTION private\.owns_space\s*\(/,
  },
  {
    kind: "a table grant",
    schema: "02_currencies.sql",
    migration: CURRENCIES,
    rewrite: (sql) =>
      sql.replace(
        /grant select on table public\.countries to authenticated, ((?:nech|sumdoor)_service, (?:nech|sumdoor)_jobs);/,
        "grant select on table public.countries to $1;",
      ),
    statement:
      /^(REVOKE ALL|GRANT SELECT) ON TABLE "public"\."countries" (FROM|TO) "authenticated"$/,
  },
  {
    kind: "a table grant, by column",
    schema: "04_spaces.sql",
    migration: USERS_SPACES,
    rewrite: drop(
      "grant update (name, base_currency, home_country, settings) on table public.spaces to authenticated;\n",
    ),
    statement:
      /^(REVOKE ALL|GRANT UPDATE) \("(name|base_currency|home_country|settings)"\) ON TABLE "public"\."spaces" (FROM|TO) "authenticated"$/,
  },
  {
    kind: "a function's EXECUTE grant",
    schema: "05_private_helpers.sql",
    migration: HELPERS,
    rewrite: drop("grant execute on function private.owns_space(uuid) to authenticated;\n"),
    statement:
      /^(REVOKE ALL|GRANT EXECUTE) ON FUNCTION "private"\."owns_space"\(uuid\) (FROM|TO) "authenticated"$/,
  },
  {
    kind: "a column comment, by one space inside its text",
    schema: "04_spaces.sql",
    migration: USERS_SPACES,
    rewrite: swap("'per-Space feature switches (ADR", "'per-Space feature  switches (ADR"),
    statement: /^COMMENT ON COLUMN "public"\."spaces"\."flags" IS /,
  },
  {
    kind: "a table comment",
    schema: "02_currencies.sql",
    migration: CURRENCIES,
    rewrite: swap(
      "comment on table public.countries is\n  '",
      "comment on table public.countries is\n  'Changed. ",
    ),
    statement: /^COMMENT ON TABLE "public"\."countries" IS /,
  },
  {
    kind: "a schema comment",
    schema: "01_schemas_roles.sql",
    migration: "20261201000000_rename_to_sumdoor.sql",
    rewrite: swap("'Pure helper functions with no table access,", "'Helper functions,"),
    statement: /^COMMENT ON SCHEMA "util" IS /,
  },
  {
    kind: "a function comment",
    schema: "09_realtime.sql",
    migration: "20261229000400_realtime_key_only.sql",
    rewrite: swap("Never Postgres Changes (D46).'", "Changed.'"),
    statement: /^COMMENT ON FUNCTION "private"\."broadcast_space_change"\(\) IS /,
  },
];

export const ONE_SIDE_SQL = [
  "create table public.only_one_side (id integer primary key);",
  "create view public.only_one_side_view with (security_invoker = true) as select code from public.countries;",
  "create function util.only_one_side() returns integer language sql immutable set search_path = '' as $$ select 1 $$;",
  "grant usage on schema private to anon;",
  "alter default privileges for role postgres in schema public grant select on tables to sumdoor_jobs;",
  "",
].join("\n");

export const ONE_SIDE: { kind: string; statement: RegExp }[] = [
  {
    kind: "a table on one side only",
    statement:
      /^((CREATE|DROP) TABLE "public"\."only_one_side"|GRANT [A-Z, ]+ ON TABLE "public"\."only_one_side" TO )/,
  },
  {
    kind: "a view on one side only",
    statement:
      /^((CREATE|DROP) VIEW "public"\."only_one_side_view"|GRANT [A-Z, ]+ ON TABLE "public"\."only_one_side_view" TO )/,
  },
  {
    kind: "a function on one side only",
    statement:
      /^(CREATE OR REPLACE FUNCTION util\.only_one_side\(\)|DROP FUNCTION "util"\."only_one_side"\(\)|(REVOKE ALL|GRANT EXECUTE) ON FUNCTION "util"\."only_one_side"\(\) )/,
  },
  {
    kind: "a grant on schema private made outside the prelude",
    statement: /^(REVOKE ALL|GRANT USAGE) ON SCHEMA "private" (FROM|TO) "anon"$/,
  },
  {
    kind: "a default privilege in schema public made outside the prelude",
    statement:
      /^ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" (GRANT SELECT|REVOKE ALL) ON TABLES (TO|FROM) "sumdoor_jobs"$/,
  },
];

export const MIGRATION_ONLY_SCHEMA = {
  kind: "a table in a schema only a migration creates",
  statement: /^(DROP TABLE "reporting"\."t"|DROP SCHEMA "reporting")$/,
};

export function unclaimed(statements: string[], kinds: { statement: RegExp }[]): string[] {
  return statements.filter((s) => kinds.filter((k) => k.statement.test(s)).length !== 1);
}
