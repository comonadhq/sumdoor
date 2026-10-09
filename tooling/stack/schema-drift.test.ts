// schema:drift (ADR 0003 D5; B02/S4 gate): both checks are zero on the real tree, and each turns red
// on a planted control built at runtime — a column in schemas/ only, a table in a schema only a
// migration creates, a decimal amount on a minorUnits() column, a column added in SQL only, and a
// stack whose applied migrations were since edited. Controls never touch the shared stack's
// database: check 1 works on a scratch copy of the Supabase directory, the stale-stack controls only
// read the stack's migration history, and check 2's controls use a scratch database created beside it
// and dropped afterwards. Needs the local stack and Docker.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ABSOLUTE_IMPORTS,
  DeriveError,
  deriveSchema,
  type FileFor,
  localDbUrl,
  migrationsOutOfStep,
  SUPABASE_DIR,
  withSql,
  writeDerived,
} from "./derive-schema";
import {
  comparedSchemas,
  DECLARED_SCHEMAS,
  declarativeCheck,
  MIGRATION_ONLY_SCHEMAS,
  migrationSchemas,
  PRELUDE_MIGRATIONS,
  preludeOutOfOrder,
  pullCheck,
  splitStatements,
} from "./schema-drift";

// Spelled at runtime so this file never carries the decimal-money spelling (ADR 0002 D2).
const DECIMAL_MONEY = `numeric(${10},${2})`;
const SLOW = 300_000;

const dirs: string[] = [];
const scratch = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

/** A scratch copy of the Supabase directory: config.toml, schemas/ and migrations/. */
const supabaseCopy = (prefix: string) => {
  const copy = scratch(prefix);
  for (const entry of ["config.toml", "schemas", "migrations"]) {
    cpSync(join(SUPABASE_DIR, entry), join(copy, entry), { recursive: true });
  }
  return copy;
};
const migrationFiles = (dir = SUPABASE_DIR) =>
  readdirSync(join(dir, "migrations"))
    .filter((f) => f.endsWith(".sql"))
    .sort();
const LATE = "20261009120000";

describe("check 1: schemas/ vs replayed migrations", () => {
  test(
    "the real tree: zero statements",
    async () => {
      expect(await declarativeCheck()).toEqual([]);
    },
    SLOW,
  );

  test(
    "planted: a column added to schemas/ only is red",
    async () => {
      const copy = supabaseCopy("nech-drift-declarative-");
      const file = join(copy, "schemas/03_users.sql");
      const sql = readFileSync(file, "utf8");
      const planted = sql.replace("  email text,\n", "  email text,\n  drift_planted text,\n");
      expect(planted).not.toBe(sql);
      writeFileSync(file, planted);
      const statements = await declarativeCheck({ supabaseDir: copy });
      expect(statements).toHaveLength(1);
      expect(statements[0]).toMatch(
        /ALTER TABLE "public"\."users"\s+ADD COLUMN "drift_planted" text/,
      );
    },
    SLOW,
  );

  test(
    "planted: a table in a schema only a migration creates is red",
    async () => {
      const copy = supabaseCopy("nech-drift-migration-only-");
      writeFileSync(
        join(copy, `migrations/${LATE}_reporting.sql`),
        "-- stack lane: ops\ncreate schema reporting;\ncreate table reporting.t (id integer primary key);\n",
      );
      expect(comparedSchemas(copy)).toContain("reporting");
      const statements = await declarativeCheck({ supabaseDir: copy });
      expect(statements).toContain('DROP TABLE "reporting"."t"');
      expect(statements).toContain('DROP SCHEMA "reporting"');
    },
    SLOW,
  );

  test(
    "planted: when the CLI fails, the report ends with its error and the debug folder is kept",
    async () => {
      const copy = supabaseCopy("nech-drift-failure-");
      writeFileSync(
        join(copy, `migrations/${LATE}_fails.sql`),
        "-- stack lane: ops\nselect 1 / 0;\n",
      );
      // An agent's environment, which without `--agent no` moves the CLI's error to stdout's head.
      const saved = { AI_AGENT: process.env.AI_AGENT, CLAUDECODE: process.env.CLAUDECODE };
      process.env.AI_AGENT = "1";
      process.env.CLAUDECODE = "1";
      let message = "";
      try {
        await declarativeCheck({ supabaseDir: copy });
      } catch (e) {
        message = e instanceof Error ? e.message : String(e);
      } finally {
        for (const [key, value] of Object.entries(saved)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
      const kept = /the scratch copy is kept at (\S+):/.exec(message)?.[1] ?? "";
      if (kept) dirs.push(kept);
      expect(message).toContain("division by zero (SQLSTATE 22012)");
      expect(kept).not.toBe("");
      expect(existsSync(join(kept, "supabase/.temp/pgdelta/debug"))).toBe(true);
    },
    SLOW,
  );
});

describe("check 1's scope", () => {
  test("every schema the declarative files write into is compared", () => {
    const dir = join(SUPABASE_DIR, "schemas");
    const written = new Set<string>();
    const target =
      /\b(?:table|on|function|view|type|sequence)\s+(?:if\s+(?:not\s+)?exists\s+)?"?([a-z_][a-z0-9_]*)"?\."?[a-z_]/gi;
    for (const f of readdirSync(dir).filter((name) => name.endsWith(".sql"))) {
      const text = readFileSync(join(dir, f), "utf8")
        .replace(/--[^\n]*/g, "")
        .replace(/'(?:[^']|'')*'/g, "''");
      for (const m of text.matchAll(target)) written.add((m[1] ?? "").toLowerCase());
    }
    expect(written.size).toBeGreaterThan(0);
    expect([...written].filter((s) => !DECLARED_SCHEMAS.includes(s))).toEqual([]);
    expect(DECLARED_SCHEMAS).not.toContain("storage");
  });

  test("every schema a migration writes into is compared, except storage", () => {
    const written = migrationSchemas();
    expect(written).toEqual(expect.arrayContaining(["public", "private", "storage"]));
    const compared = comparedSchemas();
    expect(compared).toEqual(expect.arrayContaining([...DECLARED_SCHEMAS]));
    expect(written.filter((s) => !compared.includes(s))).toEqual([...MIGRATION_ONLY_SCHEMAS]);
  });

  test("the prelude sorts before every migration that creates an object", () => {
    expect(preludeOutOfOrder(SUPABASE_DIR, PRELUDE_MIGRATIONS)).toEqual([]);
  });

  test("planted: a late default-privileges migration added to the prelude is refused", async () => {
    const copy = supabaseCopy("nech-drift-prelude-");
    const late = `${LATE}_late_defaults.sql`;
    writeFileSync(
      join(copy, "migrations", late),
      "-- stack lane: ops\nalter default privileges for role postgres in schema public\n  grant select on tables to nech_jobs;\n",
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
      'ALTER TABLE "public"."users"',
      '  ADD COLUMN "x" text;',
      "",
      'DROP POLICY "p" ON "realtime"."messages";',
      "",
    ].join("\n");
    expect(splitStatements(generated)).toEqual([
      'ALTER TABLE "public"."users"\n  ADD COLUMN "x" text',
      'DROP POLICY "p" ON "realtime"."messages"',
    ]);
  });
});

describe("check 2: drizzle-kit pull vs the derived schema", () => {
  test(
    "the real stack against packages/db/src/schema: zero differences",
    async () => {
      expect(await pullCheck({ url: localDbUrl() })).toEqual([]);
    },
    SLOW,
  );
});

describe("check 2: planted controls on a scratch database", () => {
  const owner = localDbUrl();
  const database = `nech_drift_probe_${process.pid}_${Date.now()}`;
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
        memo text
      )
    `);
    derivedDir = scratch("nech-drift-derived-");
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
        expect(await check()).toContain(
          "public.ledger_probe.amount_minor is numeric(10, 2), but a *_minor column is money and money is <name>_minor bigint (ADR 0003 D1)",
        );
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
        expect(await check()).toContain(
          "column public.ledger_probe.planted (text) is in SQL but not in the derived schema",
        );
      } finally {
        await alter("alter table public.ledger_probe drop column planted");
      }
      expect(await check()).toEqual([]);
    },
    SLOW,
  );
  test(
    "planted: a stack whose applied migrations differ from migrations/ is refused before the pull",
    async () => {
      const files = migrationFiles();
      const versions = files.map((f) => f.slice(0, 14));
      const [first, second] = versions;
      const firstFile = files[0] ?? "";
      await alter(`
        create schema supabase_migrations;
        create table supabase_migrations.schema_migrations (
          version text primary key, name text, statements text[]
        );
      `);
      // The first recorded with its whole text as one statement, which joins back to the file, and a
      // version that is not on disk.
      await withSql(
        url,
        (sql) => sql`
          insert into supabase_migrations.schema_migrations values
            (${first ?? ""}, ${firstFile.slice(15, -4)},
             ${[readFileSync(join(SUPABASE_DIR, "migrations", firstFile), "utf8")]}),
            ('29991231235900', 'gone', '{}')
        `,
      );
      try {
        const outOfStep = await migrationsOutOfStep(url);
        expect(outOfStep).toContain(
          `migration ${second} is not applied to the stack: run \`supabase db reset\` first`,
        );
        expect(outOfStep).toContain(
          "the stack has applied migration 29991231235900, which is not in migrations/: reset it first",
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
    expect(await migrationsOutOfStep(url, supabaseCopy("nech-drift-applied-"))).toEqual([]);
  });

  test("planted: an applied migration whose statements changed is reported", async () => {
    const copy = supabaseCopy("nech-drift-edited-");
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

  test("planted: an applied migration renamed under the same version is reported", async () => {
    const copy = supabaseCopy("nech-drift-renamed-");
    const file = migrationFiles(copy).find((f) => f.endsWith("_currencies.sql")) ?? "";
    const renamed = file.replace("_currencies.sql", "_money.sql");
    renameSync(join(copy, "migrations", file), join(copy, "migrations", renamed));
    expect(await migrationsOutOfStep(url, copy)).toEqual([
      `migration ${renamed} changed after it was applied: run \`supabase db reset\` first`,
    ]);
  });

  test("planted: schema:derive refuses a stale stack before it pulls", async () => {
    const copy = supabaseCopy("nech-drift-derive-stale-");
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
