// schema:drift (ADR 0003 D5; B02/S4 gate): both checks are zero on the real tree, and each turns red
// on planted controls built at runtime.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import {
  ABSOLUTE_IMPORTS,
  type ColumnModel,
  DeriveError,
  deriveSchema,
  type FileFor,
  localDbUrl,
  migrationsOutOfStep,
  REPO_ROOT,
  recordOf,
  SCHEMA_DIR,
  SUPABASE_DIR,
  type TableModel,
  withSql,
  writeDerived,
} from "./derive-schema";
import {
  committedModel,
  comparedSchemas,
  DECLARED_SCHEMAS,
  DEFAULT_DECLARATIVE_KILL_GRACE_MS,
  DEFAULT_DECLARATIVE_TIMEOUT_MS,
  declarativeCheck,
  diffModels,
  formatDeclarativeFailure,
  MAX_DECLARATIVE_TIMER_MS,
  MIGRATION_ONLY_SCHEMAS,
  migrationSchemas,
  PRELUDE_MIGRATIONS,
  preludeOutOfOrder,
  pullCheck,
  SCRATCH_ENTRIES,
  splitStatements,
  UNSEEN_SCHEMAS,
  validateDeclarativeTimings,
} from "./schema-drift";

// The Gate's planted type, as the `alter table` that plants it spells it. Drizzle's getSQLType()
// prints it back as `numeric(10, 2)`, the spelling the expected messages below carry.
const DECIMAL_MONEY = "numeric(10,2)";
const SLOW = 300_000;
// Source: formal/schema-drift-lifecycle/contract.md
const DECLARATIVE_TEST_TIMEOUT_MS = 90_000;
const MAX_CONCURRENT_CLI = 1;

const dirs: string[] = [];
const scratch = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const supabaseCopy = (prefix: string) => {
  const copy = scratch(prefix);
  for (const entry of SCRATCH_ENTRIES) {
    cpSync(join(SUPABASE_DIR, entry), join(copy, entry), { recursive: true });
  }
  return copy;
};
const migrationFiles = (dir = SUPABASE_DIR) =>
  readdirSync(join(dir, "migrations"))
    .filter((f) => f.endsWith(".sql"))
    .sort();
const LATE = "20261009120000";
const LATE_HEADER = "-- stack lane: ops\n-- Context: Platform · Block: B02/S4 · Band: 00–09\n";

/** Rewrites one file of a copy; the rewrite must change it, so a planted control never matches nothing. */
function plant(copy: string, file: string, rewrite: (sql: string) => string): void {
  const path = join(copy, file);
  const before = existsSync(path) ? readFileSync(path, "utf8") : "";
  const after = rewrite(before);
  if (after === before) throw new Error(`planted: ${file} unchanged`);
  writeFileSync(path, after);
}
const swap = (from: string, to: string) => (sql: string) => sql.replace(from, to);
const drop = (from: string) => swap(from, "");

// Serialize CLI runs so concurrent shadow stacks do not contend on one Docker host.
let running = 0;
const waiting: (() => void)[] = [];
async function limited<T>(run: () => Promise<T>): Promise<T> {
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
const settle = async <T>(run: () => Promise<T>): Promise<{ value?: T; error?: string }> => {
  try {
    return { value: await limited(run) };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
};

// ── Check 1: what it sees ──────────────────────────────────────────────────────────────────────────
// One difference per kind, written once and planted on either side: each migration holds its schema
// file's statements one for one (tooling/supabase-layout.test.ts), so the same text is in both. The
// `statement` pattern names the object the difference is on and matches the statement whichever way
// it points (schemas/ ahead of the migrations, or behind).

type Plant = {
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

const PLANTS: Plant[] = [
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
    schema: "04_spaces.sql",
    migration: USERS_SPACES,
    rewrite: swap("or attempt >= 3 then", "or attempt >= 2 then"),
    statement: /^CREATE OR REPLACE FUNCTION private\.handle_new_user\(\)/,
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
    migration: REALTIME,
    rewrite: swap("Never Postgres Changes (D46).'", "Changed.'"),
    statement: /^COMMENT ON FUNCTION "private"\."broadcast_space_change"\(\) IS /,
  },
];

// Objects on one side only, and the two kinds of grant schemas/ leaves to the prelude, made outside it.
const ONE_SIDE_SQL = [
  "create table public.only_one_side (id integer primary key);",
  "create view public.only_one_side_view with (security_invoker = true) as select code from public.countries;",
  "create function util.only_one_side() returns integer language sql immutable set search_path = '' as $$ select 1 $$;",
  "grant usage on schema private to anon;",
  "alter default privileges for role postgres in schema public grant select on tables to sumdoor_jobs;",
  "",
].join("\n");
const ONE_SIDE: { kind: string; statement: RegExp }[] = [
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
const MIGRATION_ONLY_SCHEMA = {
  kind: "a table in a schema only a migration creates",
  statement: /^(DROP TABLE "reporting"\."t"|DROP SCHEMA "reporting")$/,
};

/** Every statement matches exactly one kind's pattern, so a kind's own test fails without its plant. */
function unclaimed(statements: string[], kinds: { statement: RegExp }[]): string[] {
  return statements.filter((s) => kinds.filter((k) => k.statement.test(s)).length !== 1);
}

describe("check 1: schemas/ vs replayed migrations", () => {
  let real: { value?: string[]; error?: string };
  let schemasSide: { value?: string[]; error?: string };
  let migrationsSide: { value?: string[]; error?: string };
  let migrationsSideSchemas: string[] = [];

  beforeAll(async () => {
    const inSchemas = supabaseCopy("sumdoor-drift-schemas-side-");
    for (const p of PLANTS) plant(inSchemas, `schemas/${p.schema}`, p.rewrite);
    plant(inSchemas, "schemas/09_realtime.sql", (sql) => `${sql}\n${ONE_SIDE_SQL}`);

    const inMigrations = supabaseCopy("sumdoor-drift-migrations-side-");
    for (const p of PLANTS) plant(inMigrations, `migrations/${p.migration}`, p.rewrite);
    plant(
      inMigrations,
      `migrations/${LATE}_one_side.sql`,
      () =>
        `${LATE_HEADER}${ONE_SIDE_SQL}create schema reporting;\ncreate table reporting.t (id integer primary key);\n`,
    );
    migrationsSideSchemas = comparedSchemas(inMigrations);

    [real, schemasSide, migrationsSide] = await Promise.all([
      settle(() => declarativeCheck({ timeoutMs: DECLARATIVE_TEST_TIMEOUT_MS })),
      settle(() =>
        declarativeCheck({ supabaseDir: inSchemas, timeoutMs: DECLARATIVE_TEST_TIMEOUT_MS }),
      ),
      settle(() =>
        declarativeCheck({ supabaseDir: inMigrations, timeoutMs: DECLARATIVE_TEST_TIMEOUT_MS }),
      ),
    ]);
  }, SLOW);

  test("the real tree: zero statements", () => {
    expect(real).toEqual({ value: [] });
  });

  describe("planted in schemas/ only", () => {
    for (const p of [...PLANTS, ...ONE_SIDE]) {
      test(`${p.kind} is red`, () => {
        expect(schemasSide.error).toBeUndefined();
        expect((schemasSide.value ?? []).filter((s) => p.statement.test(s))).not.toEqual([]);
      });
    }

    test("the column added to schemas/ only comes back as the statement that adds it", () => {
      expect(
        (schemasSide.value ?? []).filter((s) =>
          /^ALTER TABLE "public"\."users"\s+ADD COLUMN "drift_planted" text$/.test(s),
        ),
      ).toHaveLength(1);
    });

    test("every statement belongs to exactly one planted kind [control:CUT-kept]", () => {
      expect(unclaimed(schemasSide.value ?? [], [...PLANTS, ...ONE_SIDE])).toEqual([]);
    });
  });

  describe("planted in a migration only", () => {
    for (const p of [...PLANTS, ...ONE_SIDE, MIGRATION_ONLY_SCHEMA]) {
      test(`${p.kind} is red`, () => {
        expect(migrationsSide.error).toBeUndefined();
        expect((migrationsSide.value ?? []).filter((s) => p.statement.test(s))).not.toEqual([]);
      });
    }

    test("the schema only a migration creates is compared, and comes back as two drops", () => {
      expect(migrationsSideSchemas).toContain("reporting");
      expect(migrationsSide.value).toContain('DROP TABLE "reporting"."t"');
      expect(migrationsSide.value).toContain('DROP SCHEMA "reporting"');
    });
  });
});

describe("check 1: the CLI as a child process", () => {
  test(
    "planted: an object kind pg-delta does not manage fails the run rather than being skipped",
    async () => {
      const copy = supabaseCopy("sumdoor-drift-unmanaged-");
      writeFileSync(
        join(copy, `migrations/${LATE}_unmanaged.sql`),
        `${LATE_HEADER}create text search configuration public.drift_probe (copy = simple);\n`,
      );
      const outcome = await settle(() => declarativeCheck({ supabaseDir: copy }));
      const kept = /the scratch copy is kept at (\S+):/.exec(outcome.error ?? "")?.[1] ?? "";
      if (kept) dirs.push(kept);
      expect(outcome.value).toBeUndefined();
      expect(outcome.error).toContain("supabase db schema declarative sync failed (exit 1)");
      expect(outcome.error).toContain("strict coverage rejected unmanaged schema objects");
      expect(outcome.error).toContain("text search configuration");
    },
    SLOW,
  );

  test(
    "planted: when the CLI fails, the report ends with its error and the debug folder is kept",
    async () => {
      const copy = supabaseCopy("sumdoor-drift-failure-");
      writeFileSync(join(copy, `migrations/${LATE}_fails.sql`), `${LATE_HEADER}select 1 / 0;\n`);
      // An agent's environment, which without `--agent no` puts the CLI's error on stdout as one
      // JSON line and leaves stderr ending at its advice on the debug folder.
      const saved = { AI_AGENT: process.env.AI_AGENT, CLAUDECODE: process.env.CLAUDECODE };
      process.env.AI_AGENT = "1";
      process.env.CLAUDECODE = "1";
      let outcome: { value?: string[]; error?: string };
      try {
        outcome = await settle(() => declarativeCheck({ supabaseDir: copy }));
      } finally {
        for (const [key, value] of Object.entries(saved)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
      const message = outcome.error ?? "";
      const kept = /the scratch copy is kept at (\S+):/.exec(message)?.[1] ?? "";
      if (kept) dirs.push(kept);
      expect(outcome.value).toBeUndefined();
      expect(message).toStartWith("supabase db schema declarative sync failed (exit 1)");
      expect(message).toContain("division by zero (SQLSTATE 22012)");
      expect(message).not.toContain('"_tag":"Error"');
      expect(message.indexOf("division by zero")).toBeGreaterThan(
        message.indexOf("Debug information saved"),
      );
      expect(kept).not.toBe("");
      expect(existsSync(join(kept, "supabase/.temp/pgdelta/debug"))).toBe(true);
    },
    SLOW,
  );

  // A stand-in CLI: a shell script that is given the real one's arguments and does as its body says.
  const standIn = (body: string) => {
    const file = join(scratch("sumdoor-drift-cli-"), "supabase");
    writeFileSync(file, `#!/bin/sh\n${body}\n`);
    chmodSync(file, 0o755);
    return file;
  };
  // The `--workdir` the script is called with, where a generated migration goes.
  const WORKDIR =
    'while [ "$#" -gt 0 ]; do [ "$1" = "--workdir" ] && dir="$2"; shift; done; out="$dir/supabase/migrations"';

  test("a CLI that is not installed is an error that says so, never zero statements", async () => {
    const missing = join(scratch("sumdoor-drift-cli-"), "supabase");
    const outcome = await settle(() => declarativeCheck({ cli: missing }));
    expect(outcome.value).toBeUndefined();
    expect(outcome.error).toStartWith(
      `schema:drift could not start the Supabase CLI (\`${missing}\`): `,
    );
  });

  test("a CLI that exits non-zero is an error carrying its exit code and its output", async () => {
    const outcome = await settle(() =>
      declarativeCheck({ cli: standIn('echo "to stdout"; echo "to stderr" >&2; exit 3') }),
    );
    const kept = /the scratch copy is kept at (\S+):/.exec(outcome.error ?? "")?.[1] ?? "";
    if (kept) dirs.push(kept);
    expect(outcome.value).toBeUndefined();
    expect(outcome.error).toStartWith("supabase db schema declarative sync failed (exit 3)");
    expect(outcome.error).toEndWith("to stdout\nto stderr");
  });

  test("a CLI that exits 0 having written nothing and said nothing is an error", async () => {
    const outcome = await settle(() => declarativeCheck({ cli: standIn("exit 0") }));
    expect(outcome.value).toBeUndefined();
    expect(outcome.error).toStartWith(
      "supabase db schema declarative sync wrote nothing and did not say why",
    );
  });

  test("a CLI that wrote a migration no statement is read in is an error, never zero", async () => {
    const outcome = await settle(() =>
      declarativeCheck({
        cli: standIn(
          `${WORKDIR}; printf 'SET local check_function_bodies = off;\\n' > "$out/20991231000000_declarative_sync.sql"; echo "No schema changes found"`,
        ),
      }),
    );
    const kept = /the scratch copy is kept at (\S+)$/.exec(outcome.error ?? "")?.[1] ?? "";
    if (kept) dirs.push(kept);
    expect(outcome.value).toBeUndefined();
    expect(outcome.error).toStartWith(
      "supabase db schema declarative sync wrote 20991231000000_declarative_sync.sql, in which schema:drift reads no statement",
    );
  });

  test("positive: a CLI that says there is no change gives zero, and one that writes a migration gives its statements", async () => {
    expect(await declarativeCheck({ cli: standIn('echo "No schema changes found" >&2') })).toEqual(
      [],
    );
    expect(
      await declarativeCheck({
        cli: standIn(
          `${WORKDIR}; printf 'SET local check_function_bodies = off;\\n\\nALTER TABLE "public"."users"\\n  ADD COLUMN "x" text;\\n\\nDROP POLICY "p" ON "realtime"."messages";\\n' > "$out/20991231000000_declarative_sync.sql"`,
        ),
      }),
    ).toEqual([
      'ALTER TABLE "public"."users"\n  ADD COLUMN "x" text',
      'DROP POLICY "p" ON "realtime"."messages"',
    ]);
  });

  test("the CLI is given the flags the header names, and the compared schemas", async () => {
    const seen = join(scratch("sumdoor-drift-cli-"), "arguments");
    await declarativeCheck({
      cli: standIn(`echo "$@" > "${seen}"; echo "No schema changes found"`),
    });
    const args = readFileSync(seen, "utf8").trim().split(" ");
    expect(args.slice(0, 4)).toEqual(["db", "schema", "declarative", "sync"]);
    expect(args).toContain("--no-apply");
    expect(args).toContain("--no-cache");
    expect(args).toContain("--strict-coverage");
    expect(args.slice(args.indexOf("--agent"), args.indexOf("--agent") + 2)).toEqual([
      "--agent",
      "no",
    ]);
    expect(args[args.indexOf("--schema") + 1]).toBe(comparedSchemas().join(","));
    expect(args).not.toContain("--apply");
    expect(args).not.toContain("--yes");
  });

  test("the CLI runs with SUPABASE_NO_KEYRING=1 even when unset or disabled by the caller", async () => {
    const seen = join(scratch("sumdoor-drift-cli-"), "env");
    const cli = standIn(
      `printf '%s|%s\\n' "\${NO_COLOR:-}" "\${SUPABASE_NO_KEYRING:-}" > "${seen}"; echo "No schema changes found"`,
    );
    const saved = process.env.SUPABASE_NO_KEYRING;
    try {
      delete process.env.SUPABASE_NO_KEYRING;
      await declarativeCheck({ cli });
      expect(readFileSync(seen, "utf8").trim()).toBe("1|1");

      process.env.SUPABASE_NO_KEYRING = "0";
      await declarativeCheck({ cli });
      expect(readFileSync(seen, "utf8").trim()).toBe("1|1");
    } finally {
      if (saved === undefined) delete process.env.SUPABASE_NO_KEYRING;
      else process.env.SUPABASE_NO_KEYRING = saved;
    }
  });

  test("every email template that config.toml names is in the scratch copy the CLI is given", async () => {
    const seen = join(scratch("sumdoor-drift-cli-"), "templates");
    const outcome = await settle(() =>
      declarativeCheck({
        cli: standIn(
          `${WORKDIR}; for p in $(sed -n 's/^content_path = "\\(.*\\)"$/\\1/p' "$dir/supabase/config.toml"); do [ -f "$dir/$p" ] || { echo "Invalid config for $p: NotFound" >&2; exit 1; }; echo "$p" >> "${seen}"; done; echo "No schema changes found"`,
        ),
      }),
    );
    const kept = /the scratch copy is kept at (\S+):/.exec(outcome.error ?? "")?.[1] ?? "";
    if (kept) dirs.push(kept);
    expect(outcome).toEqual({ value: [] });
    expect(readFileSync(seen, "utf8").trim().split("\n")).toEqual([
      "./supabase/templates/magic_link.html",
      "./supabase/templates/email_change.html",
      "./supabase/templates/reauthentication.html",
    ]);
  });

  const isProcessAlive = (pid: number): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  const waitForFile = async (path: string, timeoutMs = 5_000): Promise<boolean> => {
    const deadline = Date.now() + timeoutMs;
    while (!existsSync(path) && Date.now() < deadline) {
      await Bun.sleep(10);
    }
    return existsSync(path);
  };
  const waitForExit = async (pid: number, timeoutMs = 1_000): Promise<boolean> => {
    const deadline = Date.now() + timeoutMs;
    while (isProcessAlive(pid) && Date.now() < deadline) {
      await Bun.sleep(10);
    }
    return !isProcessAlive(pid);
  };
  const killPidFile = (file: string): void => {
    if (!existsSync(file)) return;
    const pid = Number(readFileSync(file, "utf8").trim());
    if (Number.isInteger(pid) && pid > 1) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {}
    }
  };
  const trackKeptScratch = (message: string | undefined): string => {
    const kept = /the scratch copy is kept at (\S+):/.exec(message ?? "")?.[1] ?? "";
    if (kept) dirs.push(kept);
    return kept;
  };

  test(
    "[control:DRIFT-TIMEOUT] a CLI that stalls is killed on timeout, keeps its scratch copy, reports partial output, and frees its slot",
    async () => {
      const pidFile = join(scratch("sumdoor-drift-pid-"), "pid");
      const stallingCli = standIn(
        `echo "Applying migration 01_probe.sql..." >&2; echo $$ > "${pidFile}.tmp" && mv "${pidFile}.tmp" "${pidFile}"; exec sleep 30`,
      );
      const outcome = await settle(() =>
        declarativeCheck({ cli: stallingCli, timeoutMs: 600, killGraceMs: 100 }),
      );
      const message = outcome.error ?? "";
      const kept = /the scratch copy is kept at (\S+):/.exec(message)?.[1] ?? "";
      if (kept) dirs.push(kept);
      expect(outcome.value).toBeUndefined();
      expect(message).toStartWith(
        "supabase db schema declarative sync timed out after 600ms; the scratch copy is kept at ",
      );
      expect(message).toContain("Applying migration 01_probe.sql...");
      expect(kept).not.toBe("");
      expect(existsSync(kept)).toBe(true);
      const pid = Number(readFileSync(pidFile, "utf8").trim());
      expect(Number.isInteger(pid) && pid > 0).toBe(true);
      expect(isProcessAlive(pid)).toBe(false);
      const followUp = await settle(() =>
        declarativeCheck({ cli: standIn('echo "No schema changes found"') }),
      );
      expect(followUp).toEqual({ value: [] });

      const termDiagPidFile = join(scratch("sumdoor-drift-pid-"), "pid");
      const termDiagAbort = new AbortController();
      const termDiagCli = standIn(
        `exec "${process.execPath}" -e 'import { renameSync, writeFileSync } from "node:fs"; process.on("SIGTERM", () => { process.stderr.write("sigterm-shutdown-diagnostic\\n"); process.exit(0); }); writeFileSync(process.argv[1] + ".tmp", String(process.pid)); renameSync(process.argv[1] + ".tmp", process.argv[1]); setInterval(() => {}, 1000);' "${termDiagPidFile}"`,
      );
      const termDiagPending = settle(() =>
        declarativeCheck({
          cli: termDiagCli,
          timeoutMs: 10_000,
          killGraceMs: 500,
          signal: termDiagAbort.signal,
        }),
      );
      let termDiag: { value?: string[]; error?: string };
      let termDiagKept = "";
      try {
        expect(await waitForFile(termDiagPidFile)).toBe(true);
      } finally {
        termDiagAbort.abort();
        termDiag = await termDiagPending;
        termDiagKept = trackKeptScratch(termDiag.error);
      }
      const termDiagMsg = termDiag.error ?? "";
      expect(termDiag.value).toBeUndefined();
      expect(termDiagMsg).toStartWith(
        "supabase db schema declarative sync aborted; the scratch copy is kept at ",
      );
      expect(termDiagMsg).toContain("sigterm-shutdown-diagnostic");
      expect(termDiagKept).not.toBe("");
      expect(existsSync(termDiagKept)).toBe(true);
      const termDiagPid = Number(readFileSync(termDiagPidFile, "utf8").trim());
      expect(Number.isInteger(termDiagPid) && termDiagPid > 0).toBe(true);
      expect(isProcessAlive(termDiagPid)).toBe(false);

      const graceWrapperPidFile = join(scratch("sumdoor-drift-pid-"), "grace-wrapper.pid");
      const graceChildPidFile = join(scratch("sumdoor-drift-pid-"), "grace-child.pid");
      const graceAbort = new AbortController();
      const graceWrapperCli = standIn(
        `echo $$ > "${graceWrapperPidFile}.tmp" && mv "${graceWrapperPidFile}.tmp" "${graceWrapperPidFile}"; "${process.execPath}" -e 'import { renameSync, writeFileSync } from "node:fs"; process.on("SIGTERM", () => { setTimeout(() => { process.stderr.write("wrapped-child-grace-diagnostic\\n"); process.exit(0); }, 80); }); writeFileSync(process.argv[1] + ".tmp", String(process.pid)); renameSync(process.argv[1] + ".tmp", process.argv[1]); setInterval(() => {}, 1000);' "${graceChildPidFile}"; :`,
      );
      const gracePending = settle(() =>
        declarativeCheck({
          cli: graceWrapperCli,
          timeoutMs: 10_000,
          killGraceMs: 800,
          signal: graceAbort.signal,
        }),
      );
      let graceOutcome: { value?: string[]; error?: string };
      let graceKept = "";
      try {
        try {
          expect(await waitForFile(graceChildPidFile)).toBe(true);
        } finally {
          graceAbort.abort();
          graceOutcome = await gracePending;
          graceKept = trackKeptScratch(graceOutcome.error);
        }
        const graceMsg = graceOutcome.error ?? "";
        expect(graceOutcome.value).toBeUndefined();
        expect(graceMsg).toStartWith(
          "supabase db schema declarative sync aborted; the scratch copy is kept at ",
        );
        expect(graceMsg).toContain("wrapped-child-grace-diagnostic");
        expect(graceKept).not.toBe("");
        expect(existsSync(graceKept)).toBe(true);
        const graceWrapperPid = Number(readFileSync(graceWrapperPidFile, "utf8").trim());
        const graceChildPid = Number(readFileSync(graceChildPidFile, "utf8").trim());
        expect(Number.isInteger(graceWrapperPid) && graceWrapperPid > 0).toBe(true);
        expect(
          Number.isInteger(graceChildPid) && graceChildPid > 0 && graceChildPid !== graceWrapperPid,
        ).toBe(true);
        expect(isProcessAlive(graceWrapperPid)).toBe(false);
        expect(await waitForExit(graceChildPid)).toBe(true);
      } finally {
        killPidFile(graceWrapperPidFile);
        killPidFile(graceChildPidFile);
      }

      const grandchildPidFile = join(scratch("sumdoor-drift-gpid-"), "pid");
      const grandchildCli = standIn(
        `sleep 30 & echo $! > "${grandchildPidFile}.tmp" && mv "${grandchildPidFile}.tmp" "${grandchildPidFile}"; echo "No schema changes found"; exit 0`,
      );
      try {
        const leakedPipe = await settle(() =>
          declarativeCheck({ cli: grandchildCli, timeoutMs: 600, killGraceMs: 50 }),
        );
        const leakedKept = trackKeptScratch(leakedPipe.error);
        expect(leakedPipe.value).toBeUndefined();
        expect(leakedPipe.error).toStartWith(
          "supabase db schema declarative sync timed out after 600ms; the scratch copy is kept at ",
        );
        expect(leakedPipe.error).toContain("No schema changes found");
        expect(leakedKept).not.toBe("");
        expect(existsSync(leakedKept)).toBe(true);
        expect(existsSync(grandchildPidFile)).toBe(true);
        const gpid = Number(readFileSync(grandchildPidFile, "utf8").trim());
        expect(Number.isInteger(gpid) && gpid > 0).toBe(true);
        expect(await waitForExit(gpid)).toBe(true);
      } finally {
        killPidFile(grandchildPidFile);
      }
    },
    SLOW,
  );

  test(
    "[control:DRIFT-SIGKILL] a CLI that ignores SIGTERM is killed with SIGKILL after killGraceMs",
    async () => {
      const timeoutPidFile = join(scratch("sumdoor-drift-pid-"), "pid");
      const shIgnoreTermCli = standIn(
        `trap '' TERM; echo "sh-ignoring-sigterm" >&2; echo $$ > "${timeoutPidFile}.tmp" && mv "${timeoutPidFile}.tmp" "${timeoutPidFile}"; exec sleep 30`,
      );
      const timeoutOutcome = await settle(() =>
        declarativeCheck({ cli: shIgnoreTermCli, timeoutMs: 600, killGraceMs: 100 }),
      );
      const timeoutMsg = timeoutOutcome.error ?? "";
      const timeoutKept = /the scratch copy is kept at (\S+):/.exec(timeoutMsg)?.[1] ?? "";
      if (timeoutKept) dirs.push(timeoutKept);
      expect(timeoutOutcome.value).toBeUndefined();
      expect(timeoutMsg).toStartWith(
        "supabase db schema declarative sync timed out after 600ms; the scratch copy is kept at ",
      );
      expect(timeoutMsg).toContain("sh-ignoring-sigterm");
      expect(timeoutKept).not.toBe("");
      expect(existsSync(timeoutKept)).toBe(true);
      const timeoutPid = Number(readFileSync(timeoutPidFile, "utf8").trim());
      expect(Number.isInteger(timeoutPid) && timeoutPid > 0).toBe(true);
      expect(isProcessAlive(timeoutPid)).toBe(false);

      const pidFile = join(scratch("sumdoor-drift-pid-"), "pid");
      const ignoreAbort = new AbortController();
      const ignoreTermCli = standIn(
        `exec "${process.execPath}" -e 'import { renameSync, writeFileSync } from "node:fs"; process.on("SIGTERM", () => { process.stderr.write("ignored-sigterm\\n"); }); process.stderr.write("stuck on realtime\\n"); writeFileSync(process.argv[1] + ".tmp", String(process.pid)); renameSync(process.argv[1] + ".tmp", process.argv[1]); setInterval(() => {}, 1000);' "${pidFile}"`,
      );
      const ignorePending = settle(() =>
        declarativeCheck({
          cli: ignoreTermCli,
          timeoutMs: 10_000,
          killGraceMs: 150,
          signal: ignoreAbort.signal,
        }),
      );
      let outcome: { value?: string[]; error?: string };
      let kept = "";
      try {
        expect(await waitForFile(pidFile)).toBe(true);
      } finally {
        ignoreAbort.abort();
        outcome = await ignorePending;
        kept = trackKeptScratch(outcome.error);
      }
      const message = outcome.error ?? "";
      expect(outcome.value).toBeUndefined();
      expect(message).toStartWith(
        "supabase db schema declarative sync aborted; the scratch copy is kept at ",
      );
      expect(message).toContain("stuck on realtime");
      expect(message).toContain("ignored-sigterm");
      expect(kept).not.toBe("");
      expect(existsSync(kept)).toBe(true);
      const pid = Number(readFileSync(pidFile, "utf8").trim());
      expect(Number.isInteger(pid) && pid > 0).toBe(true);
      expect(isProcessAlive(pid)).toBe(false);

      const immediatePidFile = join(scratch("sumdoor-drift-pid-"), "pid");
      const immediateAbort = new AbortController();
      const immediateCli = standIn(
        `exec "${process.execPath}" -e 'import { renameSync, writeFileSync } from "node:fs"; process.on("SIGTERM", () => { process.stderr.write("unexpected-sigterm\\n"); }); process.stderr.write("immediate-sigkill\\n"); writeFileSync(process.argv[1] + ".tmp", String(process.pid)); renameSync(process.argv[1] + ".tmp", process.argv[1]); setInterval(() => {}, 1000);' "${immediatePidFile}"`,
      );
      const immediatePending = settle(() =>
        declarativeCheck({
          cli: immediateCli,
          timeoutMs: 10_000,
          killGraceMs: 0,
          signal: immediateAbort.signal,
        }),
      );
      let immediate: { value?: string[]; error?: string };
      let immediateKept = "";
      try {
        expect(await waitForFile(immediatePidFile)).toBe(true);
      } finally {
        immediateAbort.abort();
        immediate = await immediatePending;
        immediateKept = trackKeptScratch(immediate.error);
      }
      const immediateMsg = immediate.error ?? "";
      expect(immediate.value).toBeUndefined();
      expect(immediateMsg).toStartWith(
        "supabase db schema declarative sync aborted; the scratch copy is kept at ",
      );
      expect(immediateMsg).toContain("immediate-sigkill");
      expect(immediateMsg).not.toContain("unexpected-sigterm");
      expect(immediateKept).not.toBe("");
      expect(existsSync(immediateKept)).toBe(true);
      const immediatePid = Number(readFileSync(immediatePidFile, "utf8").trim());
      expect(Number.isInteger(immediatePid) && immediatePid > 0).toBe(true);
      expect(isProcessAlive(immediatePid)).toBe(false);

      const wrapperPidFile = join(scratch("sumdoor-drift-pid-"), "wrapper.pid");
      const childPidFile = join(scratch("sumdoor-drift-pid-"), "child.pid");
      const wrapperAbort = new AbortController();
      const wrapperCli = standIn(
        `trap '' TERM; echo $$ > "${wrapperPidFile}.tmp" && mv "${wrapperPidFile}.tmp" "${wrapperPidFile}"; "${process.execPath}" -e 'import { renameSync, writeFileSync } from "node:fs"; process.on("SIGTERM", () => { process.stderr.write("wrapped-child-ignored-sigterm\\n"); }); writeFileSync(process.argv[1] + ".tmp", String(process.pid)); renameSync(process.argv[1] + ".tmp", process.argv[1]); setInterval(() => {}, 1000);' "${childPidFile}"; :`,
      );
      const wrapperPending = settle(() =>
        declarativeCheck({
          cli: wrapperCli,
          timeoutMs: 10_000,
          killGraceMs: 150,
          signal: wrapperAbort.signal,
        }),
      );
      let wrapperOutcome: { value?: string[]; error?: string };
      let wrapperKept = "";
      try {
        try {
          expect(await waitForFile(childPidFile)).toBe(true);
        } finally {
          wrapperAbort.abort();
          wrapperOutcome = await wrapperPending;
          wrapperKept = trackKeptScratch(wrapperOutcome.error);
        }
        const wrapperMsg = wrapperOutcome.error ?? "";
        expect(wrapperOutcome.value).toBeUndefined();
        expect(wrapperMsg).toStartWith(
          "supabase db schema declarative sync aborted; the scratch copy is kept at ",
        );
        expect(wrapperMsg).toContain("wrapped-child-ignored-sigterm");
        expect(wrapperKept).not.toBe("");
        expect(existsSync(wrapperKept)).toBe(true);
        const wrapperPid = Number(readFileSync(wrapperPidFile, "utf8").trim());
        const childPid = Number(readFileSync(childPidFile, "utf8").trim());
        expect(Number.isInteger(wrapperPid) && wrapperPid > 0).toBe(true);
        expect(Number.isInteger(childPid) && childPid > 0 && childPid !== wrapperPid).toBe(true);
        expect(isProcessAlive(wrapperPid)).toBe(false);
        expect(await waitForExit(childPid)).toBe(true);
      } finally {
        killPidFile(wrapperPidFile);
        killPidFile(childPidFile);
      }
    },
    SLOW,
  );

  test(
    "[control:DRIFT-ABORT] AbortSignal cancels before spawn or mid-run, and invalid timings throw RangeError before spawn",
    async () => {
      const marker = join(scratch("sumdoor-drift-abort-"), "ran");
      const markerCli = standIn(`touch "${marker}"; echo "No schema changes found"`);
      const missingDir = join(scratch("sumdoor-drift-missing-"), "absent");
      const driftDirs = () =>
        readdirSync(tmpdir())
          .filter((name) => name.startsWith("sumdoor-schema-drift-"))
          .sort();
      const driftDirsBefore = driftDirs();
      const preAborted = new AbortController();
      preAborted.abort();
      await expect(
        declarativeCheck({ supabaseDir: missingDir, cli: markerCli, signal: preAborted.signal }),
      ).rejects.toThrow("supabase db schema declarative sync aborted before start");
      await expect(
        declarativeCheck({ supabaseDir: missingDir, cli: markerCli, timeoutMs: 0 }),
      ).rejects.toThrow(RangeError);
      await expect(
        declarativeCheck({ supabaseDir: missingDir, cli: markerCli, killGraceMs: -1 }),
      ).rejects.toThrow(RangeError);
      expect(existsSync(marker)).toBe(false);
      expect(driftDirs()).toEqual(driftDirsBefore);

      for (const badTimeout of [
        0,
        -1,
        Number.NaN,
        Number.POSITIVE_INFINITY,
        MAX_DECLARATIVE_TIMER_MS + 1,
      ]) {
        expect(() =>
          validateDeclarativeTimings({ timeoutMs: badTimeout, killGraceMs: 100 }),
        ).toThrow(RangeError);
      }
      for (const badGrace of [
        -1,
        Number.NaN,
        Number.POSITIVE_INFINITY,
        MAX_DECLARATIVE_TIMER_MS + 1,
      ]) {
        expect(() => validateDeclarativeTimings({ timeoutMs: 100, killGraceMs: badGrace })).toThrow(
          RangeError,
        );
      }
      expect(
        validateDeclarativeTimings({
          timeoutMs: MAX_DECLARATIVE_TIMER_MS,
          killGraceMs: MAX_DECLARATIVE_TIMER_MS,
        }),
      ).toEqual({
        timeoutMs: MAX_DECLARATIVE_TIMER_MS,
        killGraceMs: MAX_DECLARATIVE_TIMER_MS,
      });
      expect(validateDeclarativeTimings()).toEqual({
        timeoutMs: DEFAULT_DECLARATIVE_TIMEOUT_MS,
        killGraceMs: DEFAULT_DECLARATIVE_KILL_GRACE_MS,
      });
      expect(
        formatDeclarativeFailure({ reason: "aborted", scratch: "/tmp/x", stdout: "", stderr: "" }),
      ).toBe(
        "supabase db schema declarative sync aborted; the scratch copy is kept at /tmp/x:\n(no output)",
      );

      const pidFile = join(scratch("sumdoor-drift-pid-"), "pid");
      const liveAbort = new AbortController();
      const waitCli = standIn(
        `echo "aborting mid-run" >&2; echo $$ > "${pidFile}.tmp" && mv "${pidFile}.tmp" "${pidFile}"; exec sleep 30`,
      );
      const pending = settle(() =>
        declarativeCheck({
          cli: waitCli,
          timeoutMs: 10_000,
          killGraceMs: 100,
          signal: liveAbort.signal,
        }),
      );
      let outcome: { value?: string[]; error?: string };
      let kept = "";
      try {
        expect(await waitForFile(pidFile)).toBe(true);
      } finally {
        liveAbort.abort();
        outcome = await pending;
        kept = trackKeptScratch(outcome.error);
      }
      const message = outcome.error ?? "";
      expect(outcome.value).toBeUndefined();
      expect(message).toStartWith(
        "supabase db schema declarative sync aborted; the scratch copy is kept at ",
      );
      expect(message).toContain("aborting mid-run");
      expect(kept).not.toBe("");
      expect(existsSync(kept)).toBe(true);
      const pid = Number(readFileSync(pidFile, "utf8").trim());
      expect(Number.isInteger(pid) && pid > 0).toBe(true);
      expect(isProcessAlive(pid)).toBe(false);
    },
    SLOW,
  );

  test("[control:DRIFT-SERIAL] limited() serializes concurrent CLI runs and releases its slot on error", async () => {
    expect(3 * (DECLARATIVE_TEST_TIMEOUT_MS + DEFAULT_DECLARATIVE_KILL_GRACE_MS)).toBeLessThan(
      SLOW,
    );
    let active = 0;
    let peak = 0;
    const order: string[] = [];
    const runTask = (name: string, fail: boolean) =>
      settle(async () => {
        active += 1;
        peak = Math.max(peak, active);
        order.push(`start:${name}`);
        await Bun.sleep(20);
        active -= 1;
        order.push(`end:${name}`);
        if (fail) throw new Error(`boom:${name}`);
        return name;
      });
    const [a, b, c] = await Promise.all([
      runTask("a", false),
      runTask("b", true),
      runTask("c", false),
    ]);
    expect(peak).toBe(MAX_CONCURRENT_CLI);
    expect(a).toEqual({ value: "a" });
    expect(b).toEqual({ error: "boom:b" });
    expect(c).toEqual({ value: "c" });
    expect(order).toEqual(["start:a", "end:a", "start:b", "end:b", "start:c", "end:c"]);

    const fifoOrder: string[] = [];
    let releaseFirst: (() => void) | undefined;
    let barger: Promise<{ value?: string; error?: string }> | undefined;
    const p1 = settle(async () => {
      fifoOrder.push("1");
      await new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      return "1";
    });
    const p2 = settle(async () => {
      fifoOrder.push("2");
      return "2";
    });
    const p3 = settle(async () => {
      fifoOrder.push("3");
      return "3";
    });
    const p1Done = p1.then(() => {
      barger = settle(async () => {
        fifoOrder.push("4");
        return "4";
      });
    });
    releaseFirst?.();
    await Promise.all([p1Done, p2, p3]);
    await barger;
    expect(fifoOrder).toEqual(["1", "2", "3", "4"]);

    const syncBoom = await settle(() => {
      throw new Error("sync-boom");
    });
    expect(syncBoom).toEqual({ error: "sync-boom" });
    const afterSync = await settle(async () => "recovered");
    expect(afterSync).toEqual({ value: "recovered" });
  });
});

describe("check 1's scope", () => {
  const TARGET =
    /\b(?:table|on|function|view|type|sequence)\s+(?:if\s+(?:not\s+)?exists\s+)?"?([a-z_][a-z0-9_]*)"?\."?[a-z_]/gi;

  test("DECLARED_SCHEMAS equals the schemas this test reads in schemas/, and each is given to the CLI", () => {
    const dir = join(SUPABASE_DIR, "schemas");
    const written = new Set<string>();
    for (const f of readdirSync(dir).filter((name) => name.endsWith(".sql"))) {
      const text = readFileSync(join(dir, f), "utf8")
        .replace(/--[^\n]*/g, "")
        .replace(/'(?:[^']|'')*'/g, "''");
      for (const m of text.matchAll(TARGET)) written.add((m[1] ?? "").toLowerCase());
    }
    expect([...written].sort()).toEqual([...DECLARED_SCHEMAS].sort());
    expect(comparedSchemas()).toEqual(expect.arrayContaining([...DECLARED_SCHEMAS]));
  });

  test("storage and extensions are never passed to the CLI: one is migration-only, one it cannot see", () => {
    expect(MIGRATION_ONLY_SCHEMAS).toEqual(["storage"]);
    expect(UNSEEN_SCHEMAS).toEqual(["extensions"]);
    for (const schema of [...MIGRATION_ONLY_SCHEMAS, ...UNSEEN_SCHEMAS]) {
      expect(DECLARED_SCHEMAS).not.toContain(schema);
      expect(comparedSchemas()).not.toContain(schema);
    }
    const copy = supabaseCopy("sumdoor-drift-scope-");
    writeFileSync(
      join(copy, `migrations/${LATE}_writes.sql`),
      `${LATE_HEADER}create table storage.t (id integer);\ncreate function extensions.f() returns integer language sql as $$ select 1 $$;\n`,
    );
    expect(migrationSchemas(copy)).toEqual(expect.arrayContaining(["storage", "extensions"]));
    expect(comparedSchemas(copy)).toEqual(comparedSchemas());
  });

  test("every schema `migrationSchemas` reads on the real tree is given to the CLI, except storage", () => {
    const written = migrationSchemas();
    expect(written).toEqual(expect.arrayContaining(["public", "private", "storage"]));
    const compared = comparedSchemas();
    expect(written.filter((s) => !compared.includes(s))).toEqual([...MIGRATION_ONLY_SCHEMAS]);
  });

  test("a migration's schemas are read from the statement forms planted here, and not from the comment or the string planted here", () => {
    const copy = supabaseCopy("sumdoor-drift-forms-");
    writeFileSync(
      join(copy, `migrations/${LATE}_forms.sql`),
      [
        LATE_HEADER,
        "create table s_table.t (id integer);",
        'create table if not exists "s_quoted"."t" (id integer);',
        "alter table if exists s_alter.t add column x integer;",
        "create function s_function.f() returns integer language sql as $$ select 1 $$;",
        "create view s_view.v as select 1;",
        "create type s_type.e as enum ('a');",
        "create sequence s_sequence.s;",
        "create policy p on s_policy.t using (true);",
        "create schema s_created;",
        "create schema if not exists s_created_guarded;",
        "-- create table s_comment.t (id integer);",
        "comment on table s_table.t is 'see table s_string.t';",
        "",
      ].join("\n"),
    );
    const found = migrationSchemas(copy).filter((s) => s.startsWith("s_"));
    expect(found).toEqual([
      "s_alter",
      "s_created",
      "s_created_guarded",
      "s_function",
      "s_policy",
      "s_quoted",
      "s_sequence",
      "s_table",
      "s_type",
      "s_view",
    ]);
  });

  test("on the real tree no prelude migration is out of order", () => {
    expect(preludeOutOfOrder(SUPABASE_DIR, PRELUDE_MIGRATIONS)).toEqual([]);
  });

  test("planted: a late default-privileges migration added to the prelude is refused", async () => {
    const copy = supabaseCopy("sumdoor-drift-prelude-");
    const late = `${LATE}_late_defaults.sql`;
    writeFileSync(
      join(copy, "migrations", late),
      "-- stack lane: ops\nalter default privileges for role postgres in schema public\n  grant select on tables to sumdoor_jobs;\n",
    );
    const creator = migrationFiles(copy).find((f) => f.endsWith("_currencies.sql"));
    const problems = preludeOutOfOrder(copy, [...PRELUDE_MIGRATIONS, late]);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toStartWith(`prelude migration ${late} sorts after ${creator}`);
    // Refused before the CLI runs, so this costs no shadow database.
    await expect(
      declarativeCheck({ supabaseDir: copy, prelude: [...PRELUDE_MIGRATIONS, late] }),
    ).rejects.toThrow(`prelude migration ${late} sorts after`);
  });

  test("planted: a prelude migration that is not in migrations/ is refused", async () => {
    expect(preludeOutOfOrder(SUPABASE_DIR, ["20261009100100_gone.sql"])).toEqual([
      "prelude migration 20261009100100_gone.sql is not in migrations/",
    ]);
    await expect(declarativeCheck({ prelude: ["20261009100100_gone.sql"] })).rejects.toThrow(
      "schema:drift refused the prelude:\nprelude migration 20261009100100_gone.sql is not in migrations/",
    );
  });

  test("a prelude migration is out of order after a table, function, procedure, aggregate, view, sequence, type or domain, and after none of the other statements planted here", () => {
    const late = `${LATE}_late_defaults.sql`;
    const after = (statement: string) => {
      const copy = scratch("sumdoor-drift-creates-");
      const dir = join(copy, "migrations");
      mkdirSync(dir);
      writeFileSync(join(dir, "20261009100150_earlier.sql"), `${LATE_HEADER}${statement}\n`);
      writeFileSync(
        join(dir, late),
        `${LATE_HEADER}grant usage on schema public to sumdoor_jobs;\n`,
      );
      return preludeOutOfOrder(copy, [late]).length;
    };
    for (const creates of [
      "create table public.t (id integer);",
      "create unlogged table public.t (id integer);",
      "create function public.f() returns integer language sql as $$ select 1 $$;",
      "create or replace function public.f() returns integer language sql as $$ select 1 $$;",
      "create procedure public.p() language sql as $$ select 1 $$;",
      "create aggregate public.a(integer) (sfunc = int4pl, stype = integer);",
      "create view public.v as select 1;",
      "create or replace view public.v as select 1;",
      "create materialized view public.v as select 1;",
      "create sequence public.s;",
      "create type public.e as enum ('a');",
      "create domain public.d as text;",
    ]) {
      expect([creates, after(creates)]).toEqual([creates, 1]);
    }
    for (const harmless of [
      "create schema later;",
      "create extension if not exists citext with schema extensions;",
      "create index i on public.countries (code);",
      "create policy p on public.countries for select using (true);",
      "create trigger t before update on public.users for each row execute function util.set_updated_at();",
      "comment on schema public is 'create table public.t in a string';",
      "-- create table public.t (id integer);",
      "grant select on table public.countries to sumdoor_jobs;",
    ]) {
      expect([harmless, after(harmless)]).toEqual([harmless, 0]);
    }
  });

  test("the prelude migrations hold only roles, grants and default privileges", () => {
    for (const file of PRELUDE_MIGRATIONS) {
      const text = readFileSync(join(SUPABASE_DIR, "migrations", file), "utf8").replace(
        /--[^\n]*/g,
        "",
      );
      expect(text).not.toMatch(
        /\bcreate\s+(or\s+replace\s+)?(table|function|view|policy|trigger)\b/i,
      );
    }
  });

  test("statements are split and the CLI's session settings dropped", () => {
    const generated = [
      "SET local check_function_bodies = off;",
      "",
      "set search_path to public;",
      "",
      "SET app.x = 'y';",
      "",
      'ALTER TABLE "public"."users"',
      '  ADD COLUMN "x" text;',
      "",
      'ALTER TABLE "public"."users"',
      "  ALTER COLUMN \"plan\" SET DEFAULT 'beta'::text;",
      "",
      'DROP POLICY "p" ON "realtime"."messages";',
      "",
    ].join("\n");
    expect(splitStatements(generated)).toEqual([
      'ALTER TABLE "public"."users"\n  ADD COLUMN "x" text',
      'ALTER TABLE "public"."users"\n  ALTER COLUMN "plan" SET DEFAULT \'beta\'::text',
      'DROP POLICY "p" ON "realtime"."messages"',
    ]);
    expect(splitStatements("SET local check_function_bodies = off;\n")).toEqual([]);
  });
});

// ── Check 2: the model comparison, on hand-built models ────────────────────────────────────────────

const column = (name: string, sqlType: string, extra: Partial<ColumnModel> = {}): ColumnModel => ({
  key: name.replace(/_(\w)/g, (_, c: string) => c.toUpperCase()),
  name,
  sqlType,
  builder: sqlType,
  notNull: false,
  primary: false,
  hasDefault: false,
  enumValues: undefined,
  ...extra,
});
const table = (
  name: string,
  columns: ColumnModel[],
  extra: Partial<TableModel> = {},
): TableModel => ({
  exportName: name,
  schema: "public",
  name,
  columns,
  primaryKeys: [],
  ...extra,
});

describe("check 2: each difference between two models is reported", () => {
  const sql = table("probe", [
    column("id", "uuid", { primary: true, notNull: true, hasDefault: true }),
    column("amount_minor", "bigint", { notNull: true }),
    column("memo", "text"),
  ]);
  const derived = (change: (t: TableModel) => TableModel = (t) => t) =>
    change(
      table("probe", [
        column("id", "uuid", { primary: true, notNull: true, hasDefault: true }),
        column("amount_minor", "bigint", { notNull: true, builder: "minorUnits" }),
        column("memo", "text"),
      ]),
    );
  const withColumn = (name: string, change: Partial<ColumnModel>) => (t: TableModel) => ({
    ...t,
    columns: t.columns.map((c) => (c.name === name ? { ...c, ...change } : c)),
  });

  test("positive: two equal models give nothing", () => {
    expect(diffModels([sql], [derived()])).toEqual([]);
  });

  const cases: [string, TableModel[], TableModel[], string[]][] = [
    [
      "a table in SQL only",
      [sql, table("extra", [column("id", "uuid")])],
      [derived()],
      ["table public.extra is in SQL but not in the derived schema"],
    ],
    [
      "a table in the derived schema only",
      [sql],
      [derived(), table("stale", [column("id", "uuid")])],
      ["table public.stale is in the derived schema but not in SQL"],
    ],
    [
      "a table of the same name in another schema",
      [sql],
      [derived((t) => ({ ...t, schema: "private" }))],
      [
        "table public.probe is in SQL but not in the derived schema",
        "table private.probe is in the derived schema but not in SQL",
      ],
    ],
    [
      "a column in SQL only",
      [sql],
      [derived((t) => ({ ...t, columns: t.columns.filter((c) => c.name !== "memo") }))],
      ["column public.probe.memo (text) is in SQL but not in the derived schema"],
    ],
    [
      "a column in the derived schema only",
      [sql],
      [derived((t) => ({ ...t, columns: [...t.columns, column("gone", "text")] }))],
      ["column public.probe.gone is in the derived schema but not in SQL"],
    ],
    [
      "a column's type",
      [sql],
      [derived(withColumn("memo", { sqlType: "varchar(10)", builder: "varchar(10)" }))],
      [
        "column public.probe.memo is text in SQL, which derives as text, but the derived schema has varchar(10)",
      ],
    ],
    [
      "money derived as a plain bigint builder",
      [sql],
      [derived(withColumn("amount_minor", { builder: "safeInteger" }))],
      [
        "column public.probe.amount_minor is bigint in SQL, which derives as minorUnits() (bigint), but the derived schema has safeInteger() (bigint)",
      ],
    ],
    [
      "a column's nullability",
      [sql],
      [derived(withColumn("memo", { notNull: true }))],
      ["column public.probe.memo is nullable in SQL but not null in the derived schema"],
    ],
    [
      "a column that lost NOT NULL in the derived schema",
      [sql],
      [derived(withColumn("amount_minor", { notNull: false }))],
      ["column public.probe.amount_minor is not null in SQL but nullable in the derived schema"],
    ],
    [
      "a primary key",
      [sql],
      [derived(withColumn("id", { primary: false }))],
      ["column public.probe.id is the primary key in SQL but is not in the derived schema"],
    ],
    [
      "a primary key SQL does not have",
      [sql],
      [derived(withColumn("memo", { primary: true }))],
      ["column public.probe.memo is not the primary key in SQL but is in the derived schema"],
    ],
    [
      "a default",
      [sql],
      [derived(withColumn("id", { hasDefault: false }))],
      ["column public.probe.id has a default in SQL but none in the derived schema"],
    ],
    [
      "a default SQL does not have",
      [sql],
      [derived(withColumn("memo", { hasDefault: true }))],
      ["column public.probe.memo has no default in SQL but has one in the derived schema"],
    ],
    [
      "a vocabulary on a column vocabularies.ts does not register",
      [sql],
      [derived(withColumn("memo", { enumValues: ["a", "b"] }))],
      [
        "column public.probe.memo is typed with [a, b] in the derived schema, but vocabularies.ts registers no vocabulary",
      ],
    ],
    [
      "a composite primary key",
      [{ ...sql, primaryKeys: [{ name: "probe_pkey", columns: ["id", "memo"] }] }],
      [derived()],
      ["table public.probe: the composite primary key differs from the derived schema"],
    ],
    [
      "a decimal amount on a *_minor column",
      [
        table("probe", [
          column("id", "uuid", { primary: true, notNull: true, hasDefault: true }),
          column("amount_minor", "numeric(10, 2)", { notNull: true }),
          column("memo", "text"),
        ]),
      ],
      [derived()],
      [
        "public.probe.amount_minor is numeric(10, 2), but a *_minor column is money and money is <name>_minor bigint (ADR 0003 D1)",
      ],
    ],
  ];
  for (const [name, sqlSide, derivedSide, expected] of cases) {
    test(`planted: ${name}`, () => {
      expect(diffModels(sqlSide, derivedSide)).toEqual(expected);
    });
  }

  test("planted: a registered vocabulary missing from, or changed in, the derived column", () => {
    const plan = (enumValues: readonly string[] | undefined) =>
      table("spaces", [column("plan", "text", { notNull: true, enumValues })]);
    const registered = ["beta", "trial", "core", "connected", "comp", "lapsed"];
    expect(diffModels([plan(undefined)], [plan(registered)])).toEqual([]);
    expect(diffModels([plan(undefined)], [plan(undefined)])).toEqual([
      "column public.spaces.plan is typed with no vocabulary in the derived schema, but vocabularies.ts registers [beta, trial, core, connected, comp, lapsed]",
    ]);
    expect(diffModels([plan(undefined)], [plan(registered.slice(0, 5))])).toEqual([
      "column public.spaces.plan is typed with [beta, trial, core, connected, comp] in the derived schema, but vocabularies.ts registers [beta, trial, core, connected, comp, lapsed]",
    ]);
  });
});

// ── Check 2: on the stack and on scratch databases ─────────────────────────────────────────────────

describe("check 2: drizzle-kit pull vs the derived schema", () => {
  test(
    "the real stack against packages/db/src/schema: zero differences [control:CUT-caught]",
    async () => {
      expect(await pullCheck({ url: localDbUrl() })).toEqual([]);
    },
    SLOW,
  );

  test("no derived file declares a policy, a constraint, an index or a foreign key (ADR 0009: RLS stays in SQL)", () => {
    const files = readdirSync(SCHEMA_DIR).filter((f) => f.endsWith(".ts"));
    expect(files.length).toBeGreaterThan(1);
    for (const f of files) {
      const text = readFileSync(join(SCHEMA_DIR, f), "utf8").replace(/^\/\/[^\n]*\n/gm, "");
      expect([
        f,
        text.match(/\b(pgPolicy|foreignKey|references|check|index|uniqueIndex|unique)\(/),
      ]).toEqual([f, null]);
    }
  });
});

// The derived files against the catalog itself, with no drizzle-kit between: check 2 compares a pull
// with files rendered from a pull, so a column drizzle-kit misreads would agree on both sides.
describe("the derived files against pg_attribute", () => {
  const SPELLING: [RegExp, string][] = [
    [/^character varying\((\d+)\)/, "varchar($1)"],
    [/^character\((\d+)\)/, "char($1)"],
    [/^timestamp without time zone/, "timestamp"],
    [/^numeric\((\d+),(\d+)\)/, "numeric($1, $2)"],
  ];
  /** A type as format_type() prints it, in the spelling Drizzle's getSQLType() uses. */
  const drizzleSpelling = (type: string) =>
    SPELLING.reduce((text, [from, to]) => text.replace(from, to), type);

  test("every table, column, type, NOT NULL, default and primary key of public and private", async () => {
    const catalog = await withSql(
      localDbUrl(),
      (sql) => sql<
        {
          table: string;
          name: string;
          type: string;
          not_null: boolean;
          has_default: boolean;
          primary: boolean;
        }[]
      >`
        select n.nspname || '.' || c.relname as table, a.attname as name,
               format_type(a.atttypid, a.atttypmod) as type, a.attnotnull as not_null,
               ((a.atthasdef and a.attgenerated = '') or a.attidentity <> '') as has_default,
               coalesce(a.attnum = any(pk.conkey), false) as primary
        from pg_attribute a
        join pg_class c on c.oid = a.attrelid
        join pg_namespace n on n.oid = c.relnamespace
        left join pg_constraint pk on pk.conrelid = c.oid and pk.contype = 'p'
        where n.nspname in ('public', 'private') and c.relkind in ('r', 'p')
          and a.attnum > 0 and not a.attisdropped
        order by 1, a.attnum
      `,
    );
    const fromCatalog = catalog.map((r) => [
      r.table,
      r.name,
      drizzleSpelling(r.type),
      r.not_null,
      r.has_default,
      r.primary,
    ]);
    const committed = (await committedModel(SCHEMA_DIR))
      .map((t) => ({ key: `${t.schema}.${t.name}`, t }))
      .sort((a, b) => (a.key < b.key ? -1 : 1))
      .flatMap(({ key, t }) =>
        t.columns.map((c) => [
          key,
          c.name,
          c.sqlType,
          c.notNull,
          c.hasDefault,
          c.primary || t.primaryKeys.some((pk) => pk.columns.includes(c.name)),
        ]),
      );
    expect(fromCatalog.length).toBeGreaterThan(100);
    expect(committed).toEqual(fromCatalog);
  });
});

describe("check 2: planted controls on a scratch database", () => {
  const owner = localDbUrl();
  const database = `sumdoor_drift_probe_${process.pid}_${Date.now()}`;
  const url = owner.replace(/\/postgres$/, `/${database}`);
  const fileFor: FileFor = () => ({
    file: "probe",
    source: "a schema-drift.test.ts scratch database",
  });
  let derivedDir = "";
  const check = () =>
    pullCheck({
      url,
      schemaDir: derivedDir,
      supabaseDir: null,
      fileFor,
      imports: ABSOLUTE_IMPORTS,
    });
  const alter = (statement: string) => withSql(url, (sql) => sql.unsafe(statement));

  beforeAll(async () => {
    await withSql(owner, (sql) => sql.unsafe(`create database ${database}`));
    await alter(`
      create table public.ledger_probe (
        id uuid primary key default gen_random_uuid(),
        amount_minor bigint not null,
        fx_rate numeric(20, 10),
        memo text,
        seq integer generated always as identity,
        booked_on date,
        effective_on date generated always as (coalesce(booked_on, '2026-01-01'::date)) stored
      )
    `);
    derivedDir = scratch("sumdoor-drift-derived-");
    writeDerived(
      derivedDir,
      await deriveSchema({ url, supabaseDir: null, fileFor, imports: ABSOLUTE_IMPORTS }),
    );
  }, SLOW);

  afterAll(async () => {
    await withSql(owner, (sql) => sql.unsafe(`drop database if exists ${database} with (force)`));
  });

  test(
    "positive: a fresh derivation agrees, with minorUnits() and fxRate() mapped",
    async () => {
      const text = readFileSync(join(derivedDir, "probe.ts"), "utf8");
      expect(text).toContain('amountMinor: minorUnits("amount_minor").notNull(),');
      expect(text).toContain('fxRate: fxRate("fx_rate"),');
      // An identity and a generated column come through the pull, the catalog and the comparison.
      expect(text).toContain('seq: integer("seq").notNull().generatedAlwaysAsIdentity(),');
      expect(text).toContain(
        "effectiveOn: date(\"effective_on\").generatedAlwaysAs(sql`COALESCE(booked_on, '2026-01-01'::date)`),",
      );
      expect(await check()).toEqual([]);
    },
    SLOW,
  );

  test(
    "planted: a decimal amount on a minorUnits() column is red",
    async () => {
      await alter(
        `alter table public.ledger_probe alter column amount_minor type ${DECIMAL_MONEY}`,
      );
      try {
        expect(await check()).toEqual([
          "public.ledger_probe.amount_minor is numeric(10, 2), but a *_minor column is money and money is <name>_minor bigint (ADR 0003 D1)",
        ]);
      } finally {
        await alter("alter table public.ledger_probe alter column amount_minor type bigint");
      }
      expect(await check()).toEqual([]);
    },
    SLOW,
  );

  test(
    "planted: a column added in SQL only is red",
    async () => {
      await alter("alter table public.ledger_probe add column planted text");
      try {
        expect(await check()).toEqual([
          "column public.ledger_probe.planted (text) is in SQL but not in the derived schema",
          `${derivedPath("probe.ts")} differs from a fresh derivation: run bun run schema:derive`,
        ]);
      } finally {
        await alter("alter table public.ledger_probe drop column planted");
      }
      expect(await check()).toEqual([]);
    },
    SLOW,
  );

  const derivedPath = (file: string, dir = derivedDir) => relative(REPO_ROOT, join(dir, file));
  /**
   * The differences check 2 reports for a copy of the scratch derived directory with one file
   * written by hand (or removed). A copy, because a module is imported once per path: an edit in
   * place would be compared as bytes but read back as the model it had before.
   */
  const handEdited = async (file: string, text: string | null) => {
    const dir = scratch("sumdoor-drift-hand-");
    cpSync(derivedDir, dir, { recursive: true });
    if (text === null) rmSync(join(dir, file));
    else writeFileSync(join(dir, file), text);
    const differences = await pullCheck({
      url,
      schemaDir: dir,
      supabaseDir: null,
      fileFor,
      imports: ABSOLUTE_IMPORTS,
    });
    return { dir, differences };
  };
  const stale = (dir: string, file: string) =>
    `${derivedPath(file, dir)} differs from a fresh derivation: run bun run schema:derive`;

  test(
    "planted: a policy written into a derived file by hand is red",
    async () => {
      const text = readFileSync(join(derivedDir, "probe.ts"), "utf8");
      const withPolicy = text.replace(
        /\n\}\);\n$/,
        '\n}, () => [pgPolicy("probe_select", { for: "select", using: sql`true` })]);\n',
      );
      expect(withPolicy).not.toBe(text);
      const { dir, differences } = await handEdited(
        "probe.ts",
        `import { sql } from ${JSON.stringify(ABSOLUTE_IMPORTS.orm)};\nimport { pgPolicy } from ${JSON.stringify(ABSOLUTE_IMPORTS.pgCore)};\n${withPolicy}`,
      );
      expect(differences).toEqual([stale(dir, "probe.ts")]);
    },
    SLOW,
  );

  test(
    "planted: a comment added to a derived file by hand is red (the files are compared byte for byte)",
    async () => {
      const text = readFileSync(join(derivedDir, "probe.ts"), "utf8");
      const { dir, differences } = await handEdited("probe.ts", `${text}// edited by hand\n`);
      expect(differences).toEqual([stale(dir, "probe.ts")]);
    },
    SLOW,
  );

  test(
    "planted: a NOT NULL dropped from a derived column by hand is red, in the model and in the bytes",
    async () => {
      const text = readFileSync(join(derivedDir, "probe.ts"), "utf8");
      const nullable = text.replace(
        'minorUnits("amount_minor").notNull()',
        'minorUnits("amount_minor")',
      );
      expect(nullable).not.toBe(text);
      const { dir, differences } = await handEdited("probe.ts", nullable);
      expect(differences).toEqual([
        "column public.ledger_probe.amount_minor is not null in SQL but nullable in the derived schema",
        stale(dir, "probe.ts"),
      ]);
    },
    SLOW,
  );

  test(
    "planted: money typed by hand as a plain number column is red, in the model and in the bytes",
    async () => {
      const text = readFileSync(join(derivedDir, "probe.ts"), "utf8");
      const plain = text.replace('minorUnits("amount_minor")', 'safeInteger("amount_minor")');
      expect(plain).not.toBe(text);
      const { dir, differences } = await handEdited(
        "probe.ts",
        `import { safeInteger } from ${JSON.stringify(ABSOLUTE_IMPORTS.types)};\n${plain}`,
      );
      expect(differences).toEqual([
        "column public.ledger_probe.amount_minor is bigint in SQL, which derives as minorUnits() (bigint), but the derived schema has safeInteger() (bigint)",
        stale(dir, "probe.ts"),
      ]);
    },
    SLOW,
  );

  test(
    "planted: a file that is not derived, and a derived file that is missing, are red",
    async () => {
      const extra = await handEdited("extra.ts", "export const extra = 1;\n");
      expect(extra.differences).toEqual([
        `${derivedPath("extra.ts", extra.dir)} is not a derived file: remove it, or re-derive (bun run schema:derive)`,
      ]);
      const missing = await handEdited("index.ts", null);
      expect(missing.differences).toEqual([
        `${derivedPath("index.ts", missing.dir)} is missing: run bun run schema:derive`,
      ]);
    },
    SLOW,
  );

  test(
    "planted: a column of a type the derivation has no builder for is red once, not twice",
    async () => {
      await alter("alter table public.ledger_probe add column place point");
      try {
        expect(await check()).toEqual([
          "column public.ledger_probe.place (point) is in SQL but not in the derived schema",
          "public.ledger_probe.place is point, which tooling/stack/derive-schema.ts has no builder for",
        ]);
      } finally {
        await alter("alter table public.ledger_probe drop column place");
      }
    },
    SLOW,
  );

  test(
    "planted: an empty database is red: a pull that returns no table is not zero differences",
    async () => {
      const empty = `${database}_empty`;
      await withSql(owner, (sql) => sql.unsafe(`create database ${empty}`));
      try {
        const differences = await pullCheck({
          url: owner.replace(/\/postgres$/, `/${empty}`),
          schemaDir: derivedDir,
          supabaseDir: null,
          fileFor,
          imports: ABSOLUTE_IMPORTS,
        });
        expect(differences).toEqual([
          "table public.ledger_probe is in the derived schema but not in SQL",
          `${derivedPath("index.ts")} differs from a fresh derivation: run bun run schema:derive`,
          `${derivedPath("probe.ts")} is not a derived file: remove it, or re-derive (bun run schema:derive)`,
        ]);
      } finally {
        await withSql(owner, (sql) => sql.unsafe(`drop database if exists ${empty} with (force)`));
      }
    },
    SLOW,
  );

  test(
    "planted: a database that is not there is an error, never zero differences",
    async () => {
      const outcome = await settle(() =>
        pullCheck({
          url: "postgresql://postgres:postgres@127.0.0.1:1/postgres",
          schemaDir: derivedDir,
          fileFor,
          imports: ABSOLUTE_IMPORTS,
        }),
      );
      expect(outcome.value).toBeUndefined();
      expect(outcome.error).toContain("ECONNREFUSED");
      // With the stale-stack read skipped, drizzle-kit is the first to connect, and its exit code is read.
      const pullOnly = await settle(() =>
        pullCheck({
          url: "postgresql://postgres:postgres@127.0.0.1:1/postgres",
          schemaDir: derivedDir,
          supabaseDir: null,
          fileFor,
          imports: ABSOLUTE_IMPORTS,
        }),
      );
      expect(pullOnly.value).toBeUndefined();
      expect(pullOnly.error).toStartWith("drizzle-kit pull failed (exit 1)");
    },
    SLOW,
  );

  test(
    "planted: a stack whose applied migrations differ from migrations/ is refused before the pull",
    async () => {
      const files = migrationFiles();
      const versions = files.map((f) => f.slice(0, 14));
      const [first, second, third] = versions;
      const firstFile = files[0] ?? "";
      await alter(`
        create schema supabase_migrations;
        create table supabase_migrations.schema_migrations (
          version text primary key, name text, statements text[]
        );
      `);
      // The first recorded with its whole text as one statement, which joins back to the file; the
      // second with no statements at all, as a history written by hand has it; and a version that is
      // not on disk.
      await withSql(
        url,
        (sql) => sql`
          insert into supabase_migrations.schema_migrations values
            (${first ?? ""}, ${firstFile.slice(15, -4)},
             ${[readFileSync(join(SUPABASE_DIR, "migrations", firstFile), "utf8")]}),
            (${second ?? ""}, ${(files[1] ?? "").slice(15, -4)}, null),
            ('29991231235900', 'gone', '{}')
        `,
      );
      try {
        const outOfStep = await migrationsOutOfStep(url);
        expect(outOfStep).toContain(
          `migration ${third} is not applied to the stack: run \`supabase db reset\` first`,
        );
        expect(outOfStep).toContain(
          `migration ${files[1]} changed after it was applied: run \`supabase db reset\` first`,
        );
        expect(outOfStep).toContain(
          "the stack has applied migration 29991231235900, which is not in migrations/: reset it first",
        );
        expect(outOfStep).not.toContain(
          `migration ${firstFile} changed after it was applied: run \`supabase db reset\` first`,
        );
        expect(outOfStep).toHaveLength(versions.length);
        expect(await pullCheck({ url, schemaDir: derivedDir, fileFor })).toEqual(outOfStep);
      } finally {
        await alter("drop schema supabase_migrations cascade");
      }
    },
    SLOW,
  );
});

describe("the stack against migrations/: an applied migration edited since", () => {
  const url = localDbUrl();

  test("positive: the stack and an unchanged copy of migrations/ agree", async () => {
    expect(await migrationsOutOfStep(url, supabaseCopy("sumdoor-drift-applied-"))).toEqual([]);
  });

  test("planted: an applied migration whose statements changed is reported", async () => {
    const copy = supabaseCopy("sumdoor-drift-edited-");
    const file = migrationFiles(copy).find((f) => f.endsWith("_currencies.sql")) ?? "";
    const path = join(copy, "migrations", file);
    writeFileSync(
      path,
      `${readFileSync(path, "utf8")}\ncreate table public.edited_after_apply (id int);\n`,
    );
    expect(await migrationsOutOfStep(url, copy)).toEqual([
      `migration ${file} changed after it was applied: run \`supabase db reset\` first`,
    ]);
  });

  test("planted: an applied migration whose comment changed is reported", async () => {
    const copy = supabaseCopy("sumdoor-drift-comment-");
    const file = migrationFiles(copy).find((f) => f.endsWith("_currencies.sql")) ?? "";
    const path = join(copy, "migrations", file);
    writeFileSync(
      path,
      readFileSync(path, "utf8").replace("-- stack lane: ops", "-- stack lane: a"),
    );
    expect(await migrationsOutOfStep(url, copy)).toEqual([
      `migration ${file} changed after it was applied: run \`supabase db reset\` first`,
    ]);
  });

  test("an applied migration that differs only in whitespace or a final semicolon is not reported", async () => {
    const copy = supabaseCopy("sumdoor-drift-whitespace-");
    const file = migrationFiles(copy).find((f) => f.endsWith("_currencies.sql")) ?? "";
    const path = join(copy, "migrations", file);
    writeFileSync(path, `${readFileSync(path, "utf8").replace(/\n/g, "\n\n")}\n;\n`);
    expect(await migrationsOutOfStep(url, copy)).toEqual([]);
  });

  test("planted: an applied migration renamed under the same version is reported", async () => {
    const copy = supabaseCopy("sumdoor-drift-renamed-");
    const file = migrationFiles(copy).find((f) => f.endsWith("_currencies.sql")) ?? "";
    const renamed = file.replace("_currencies.sql", "_money.sql");
    renameSync(join(copy, "migrations", file), join(copy, "migrations", renamed));
    expect(await migrationsOutOfStep(url, copy)).toEqual([
      `migration ${renamed} changed after it was applied: run \`supabase db reset\` first`,
    ]);
  });

  test("planted: schema:derive refuses a stale stack before it pulls", async () => {
    const copy = supabaseCopy("sumdoor-drift-derive-stale-");
    const file = migrationFiles(copy).find((f) => f.endsWith("_currencies.sql")) ?? "";
    const path = join(copy, "migrations", file);
    writeFileSync(path, readFileSync(path, "utf8").replace(/;\s*$/, ";\nselect 1;\n"));
    let error: unknown;
    try {
      await deriveSchema({ url, supabaseDir: copy });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(DeriveError);
    expect((error as DeriveError).problems).toEqual([
      `migration ${file} changed after it was applied: run \`supabase db reset\` first`,
    ]);
  });
});

// ── The command ────────────────────────────────────────────────────────────────────────────────────
// `bun run schema:drift` in a child process. Check 1's CLI is a stand-in first on PATH, so these
// cost no shadow database; the real CLI runs in the tests above.

describe("bun run schema:drift: what it prints and how it exits", () => {
  const SCRIPT = join(REPO_ROOT, "tooling/stack/schema-drift.ts");
  const withCli = (body: string | null) => {
    const bin = scratch("sumdoor-drift-path-");
    if (body !== null) {
      writeFileSync(join(bin, "supabase"), `#!/bin/sh\n${body}\n`);
      chmodSync(join(bin, "supabase"), 0o755);
    }
    return bin;
  };
  const run = (bin: string, args: string[] = []) => {
    const child = Bun.spawnSync([process.execPath, SCRIPT, ...args], {
      cwd: REPO_ROOT,
      env: { ...process.env, PATH: `${bin}:/usr/bin:/bin` },
      stdout: "pipe",
      stderr: "pipe",
    });
    return { exit: child.exitCode, out: child.stdout.toString(), err: child.stderr.toString() };
  };
  const NO_CHANGE = 'echo "No schema changes found"';
  const NOWHERE = "postgresql://postgres:postgres@127.0.0.1:1/postgres";

  test("the root script `schema:drift` runs the file these tests run", () => {
    const manifest = recordOf(JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8")));
    expect(recordOf(manifest.scripts)["schema:drift"]).toBe(`bun ${relative(REPO_ROOT, SCRIPT)}`);
  });

  test(
    "both checks at zero: two lines and exit 0",
    () => {
      const { exit, out } = run(withCli(NO_CHANGE));
      expect(out).toBe(
        "schema:drift 1/2 schemas/ vs replayed migrations: 0 statements\nschema:drift 2/2 drizzle-kit pull vs packages/db/src/schema: 0 differences\n",
      );
      expect(exit).toBe(0);
    },
    SLOW,
  );

  test(
    "check 1 red: its statements are printed, check 2 still reports, exit 1",
    () => {
      const bin = withCli(
        'while [ "$#" -gt 0 ]; do [ "$1" = "--workdir" ] && dir="$2"; shift; done; printf \'DROP TABLE "public"."t";\\n\' > "$dir/supabase/migrations/20991231000000_declarative_sync.sql"',
      );
      const { exit, out } = run(bin);
      expect(out).toBe(
        'schema:drift 1/2 schemas/ vs replayed migrations: 1 statements\n    DROP TABLE "public"."t"\nschema:drift 2/2 drizzle-kit pull vs packages/db/src/schema: 0 differences\n',
      );
      expect(exit).toBe(1);
    },
    SLOW,
  );

  test(
    "the stack is down: check 2 could not run and says how to start it, check 1 still reports, exit 1",
    () => {
      // By address and by name: on macOS, where `localhost` has two addresses, the driver rejects
      // with an error whose own message is empty, and the reason printed is its causes (`errorText`).
      for (const nowhere of [NOWHERE, NOWHERE.replace("127.0.0.1", "localhost")]) {
        const { exit, out } = run(withCli(NO_CHANGE), ["--db-url", nowhere]);
        expect(out).toStartWith("schema:drift 1/2 schemas/ vs replayed migrations: 0 statements\n");
        expect(out).toContain(
          "schema:drift 2/2 drizzle-kit pull vs packages/db/src/schema: could not run\n    connect ECONNREFUSED ",
        );
        expect(out).toEndWith(
          "    The stack is not running: cd packages/supabase && supabase start\n",
        );
        expect(out).not.toContain("0 differences");
        expect(exit).toBe(1);
      }
    },
    SLOW,
  );

  test(
    "`--db-url=<url>` names the same database: a stack that is down there is not read as the default stack's zero",
    () => {
      const { exit, out } = run(withCli(NO_CHANGE), [`--db-url=${NOWHERE}`]);
      expect(out).toContain(
        "schema:drift 2/2 drizzle-kit pull vs packages/db/src/schema: could not run\n",
      );
      expect(out).toContain("ECONNREFUSED 127.0.0.1:1");
      expect(out).not.toContain("0 differences");
      expect(exit).toBe(1);
    },
    SLOW,
  );

  test("a `--db-url` with no value, and an argument it does not know, exit 1 before either check runs", () => {
    for (const [args, why] of [
      [["--db-url"], "--db-url needs a value"],
      [["--dburl", NOWHERE], 'unknown argument "--dburl"'],
      [["--db-url", NOWHERE, "--verbose"], 'unknown argument "--verbose"'],
    ] as const) {
      const { exit, out, err } = run(withCli(NO_CHANGE), [...args]);
      expect(err).toBe(`schema:drift: ${why} (usage: bun run schema:drift [--db-url <url>])\n`);
      expect(out).toBe("");
      expect(exit).toBe(1);
    }
  });

  test(
    "the Supabase CLI is not installed: check 1 could not run, check 2 still reports, exit 1",
    () => {
      const { exit, out } = run(withCli(null));
      expect(out).toStartWith(
        "schema:drift 1/2 schemas/ vs replayed migrations: could not run\n    schema:drift could not start the Supabase CLI (`supabase`): ",
      );
      expect(out).toEndWith(
        "schema:drift 2/2 drizzle-kit pull vs packages/db/src/schema: 0 differences\n",
      );
      expect(out).not.toContain("0 statements");
      expect(exit).toBe(1);
    },
    SLOW,
  );

  test(
    "check 2 red: its differences are printed, check 1 still reports, exit 1",
    async () => {
      // A database with an empty migration history: check 2 reports each migration as not applied.
      const owner = localDbUrl();
      const database = `sumdoor_drift_cli_${process.pid}_${Date.now()}`;
      const url = owner.replace(/\/postgres$/, `/${database}`);
      await withSql(owner, (sql) => sql.unsafe(`create database ${database}`));
      try {
        await withSql(url, (sql) =>
          sql.unsafe(`
            create schema supabase_migrations;
            create table supabase_migrations.schema_migrations (
              version text primary key, name text, statements text[]
            );
          `),
        );
        const { exit, out } = run(withCli(NO_CHANGE), ["--db-url", url]);
        const versions = migrationFiles().map((f) => f.slice(0, 14));
        expect(out).toBe(
          [
            "schema:drift 1/2 schemas/ vs replayed migrations: 0 statements",
            `schema:drift 2/2 drizzle-kit pull vs packages/db/src/schema: ${versions.length} differences`,
            ...versions.map(
              (v) =>
                `    migration ${v} is not applied to the stack: run \`supabase db reset\` first`,
            ),
            "",
          ].join("\n"),
        );
        expect(exit).toBe(1);
      } finally {
        await withSql(owner, (sql) =>
          sql.unsafe(`drop database if exists ${database} with (force)`),
        );
      }
    },
    SLOW,
  );

  test(
    "SIGTERM shuts down cleanly and kills the CLI child even while check 2 stalls",
    async () => {
      let markConnected: (() => void) | undefined;
      const connected = new Promise<void>((resolve) => {
        markConnected = resolve;
      });
      const server = Bun.listen({
        hostname: "127.0.0.1",
        port: 0,
        socket: {
          open() {
            markConnected?.();
          },
          data() {},
        },
      });
      const pidFile = join(scratch("sumdoor-drift-sigterm-"), "cli.pid");
      const bin = withCli(
        `echo $$ > "${pidFile}.tmp" && mv "${pidFile}.tmp" "${pidFile}"; exec sleep 30`,
      );
      const child = Bun.spawn(
        [
          process.execPath,
          SCRIPT,
          "--db-url",
          `postgresql://postgres:postgres@127.0.0.1:${server.port}/postgres`,
        ],
        {
          cwd: REPO_ROOT,
          env: { ...process.env, PATH: `${bin}:/usr/bin:/bin` },
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      const outPromise = new Response(child.stdout).text();
      let cliPid: number | undefined;
      let keptScratch = "";
      try {
        const deadline = Date.now() + 5_000;
        while (!existsSync(pidFile) && Date.now() < deadline) {
          await Bun.sleep(10);
        }
        expect(existsSync(pidFile)).toBe(true);
        cliPid = Number(readFileSync(pidFile, "utf8").trim());
        expect(Number.isInteger(cliPid) && cliPid > 1).toBe(true);

        let connectTimer: ReturnType<typeof setTimeout> | undefined;
        const sawConnect = await Promise.race([
          connected.then(() => true),
          new Promise<boolean>((resolve) => {
            connectTimer = setTimeout(() => resolve(false), 5_000);
          }),
        ]);
        if (connectTimer !== undefined) clearTimeout(connectTimer);
        expect(sawConnect).toBe(true);

        child.kill("SIGTERM");
        let exitTimer: ReturnType<typeof setTimeout> | undefined;
        const exitCode = await Promise.race([
          child.exited,
          new Promise<null>((resolve) => {
            exitTimer = setTimeout(() => resolve(null), 3_000);
          }),
        ]);
        if (exitTimer !== undefined) clearTimeout(exitTimer);
        if (exitCode === null) {
          child.kill("SIGKILL");
          await child.exited;
        }
        const out = await outPromise;
        keptScratch = /the scratch copy is kept at (\S+):/.exec(out)?.[1] ?? "";
        if (keptScratch) dirs.push(keptScratch);
        expect(exitCode).toBe(143);
        expect(out).toContain(
          "schema:drift 1/2 schemas/ vs replayed migrations: could not run\n    supabase db schema declarative sync aborted",
        );
        expect(out).toContain(
          "schema:drift 2/2 drizzle-kit pull vs packages/db/src/schema: could not run\n    schema:drift aborted by SIGTERM",
        );
        let cliAlive = false;
        if (cliPid !== undefined) {
          try {
            process.kill(cliPid, 0);
            cliAlive = true;
          } catch {}
        }
        expect(cliAlive).toBe(false);
      } finally {
        if (child.exitCode === null && child.signalCode === null) {
          child.kill("SIGKILL");
          await child.exited;
        }
        if (cliPid !== undefined && cliPid > 1) {
          try {
            process.kill(cliPid, "SIGKILL");
          } catch {}
        }
        server.stop(true);
      }
    },
    SLOW,
  );
});
