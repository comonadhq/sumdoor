// The derivation's post-processing, without a database (ADR 0003 D5, P7): the repairs that make a
// pulled file importable, the type mapping, the file rule and the drizzle-kit guard. The end-to-end
// derivation against a database is in schema-drift.test.ts.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ABSOLUTE_IMPORTS,
  type ColumnCatalog,
  DB_PACKAGE,
  DERIVED_SCHEMAS,
  DeriveError,
  declaredTables,
  derivedBuilder,
  fileForDeclared,
  importTables,
  modelOf,
  renderDerived,
  repairPulled,
  type TableModel,
} from "./derive-schema";

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), "nech-derive-test-"));
  dirs.push(dir);
  return dir;
};

// The shape drizzle-kit 0.31.11 pulls for a `private` table with a bytea column, policy included.
const PULLED = [
  'import { pgTable, pgPolicy, uuid, text, pgSchema } from "drizzle-orm/pg-core"',
  'import { sql } from "drizzle-orm"',
  "",
  'export const private = pgSchema("private");',
  "",
  'export const secretsInPrivate = private.table("secrets", {',
  "\tid: uuid().primaryKey().notNull(),",
  "\t// TODO: failed to parse database type 'bytea'",
  '\ttokenEnc: unknown("token_enc").notNull(),',
  "\tnote: text(),",
  "}, (table) => [",
  '\tpgPolicy("secrets_require_aal2", { as: "restrictive", for: "all", to: ["authenticated"], using: sql`private.is_aal2()` }),',
  "]);",
  "",
].join("\n");

describe("repairPulled", () => {
  test("a pulled `private` schema and an untyped bytea column import and read back", async () => {
    const file = join(scratch(), "pulled.ts");
    writeFileSync(file, repairPulled(PULLED));
    const [table] = modelOf(await importTables(file));
    expect(table?.schema).toBe("private");
    expect(table?.name).toBe("secrets");
    expect(table?.exportName).toBe("secretsInPrivate");
    expect(table?.columns.map((c) => [c.name, c.sqlType, c.builder, c.notNull])).toEqual([
      ["id", "uuid", "uuid", true],
      ["token_enc", "bytea", "bytea", true],
      ["note", "text", "text", false],
    ]);
  });

  test("an untyped column it does not recognise is refused, never guessed", () => {
    expect(() => repairPulled(PULLED.replace(/\t\/\/ TODO[^\n]*\n/, ""))).toThrow(/untyped column/);
  });
});

const column = (
  name: string,
  sqlType: string,
  extra: Partial<TableModel["columns"][number]> = {},
) => ({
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

const ledger: TableModel = {
  exportName: "ledgerProbe",
  schema: "public",
  name: "ledger_probe",
  primaryKeys: [],
  columns: [
    column("id", "uuid", { primary: true, notNull: true, hasDefault: true }),
    column("amount_minor", "bigint", { notNull: true }),
    column("fx_rate", "numeric(20, 10)"),
    column("meta", "jsonb", { notNull: true, hasDefault: true }),
    column("tags", "text[]", { notNull: true, hasDefault: true }),
    column("booked_on", "date"),
  ],
};
const catalog = new Map<string, ColumnCatalog>([
  ["public.ledger_probe.id", { default: "gen_random_uuid()", generated: null, identity: null }],
  ["public.ledger_probe.meta", { default: "'{}'::jsonb", generated: null, identity: null }],
  ["public.ledger_probe.tags", { default: "'{}'::text[]", generated: null, identity: null }],
]);
const probeFile = () => ({ file: "probe", source: "a test model" });

describe("renderDerived", () => {
  test("maps money to minorUnits() and fxRate(), jsonb to jsonbValue(), and takes defaults from the catalog", () => {
    const text = renderDerived([ledger], catalog, { fileFor: probeFile }).get("probe.ts") ?? "";
    expect(text).toContain('id: uuid("id").primaryKey().defaultRandom(),');
    expect(text).toContain('amountMinor: minorUnits("amount_minor").notNull(),');
    expect(text).toContain('fxRate: fxRate("fx_rate"),');
    expect(text).toContain("meta: jsonbValue(\"meta\").notNull().default(sql`'{}'::jsonb`),");
    expect(text).toContain("tags: text(\"tags\").array().notNull().default(sql`'{}'::text[]`),");
    expect(text).toContain('import { fxRate, jsonbValue, minorUnits } from "../types";');
    expect(text).not.toContain("pgPolicy");
  });

  test("maps a bigint not named *_minor to safeInteger(), and refuses a type it has no builder for", () => {
    const counts: TableModel = { ...ledger, columns: [column("row_count", "bigint")] };
    const text = renderDerived([counts], new Map(), { fileFor: probeFile }).get("probe.ts") ?? "";
    expect(text).toContain('rowCount: safeInteger("row_count"),');
    expect(text).toContain('import { safeInteger } from "../types";');
    let problems: string[] = [];
    try {
      renderDerived([{ ...ledger, columns: [column("location", "point")] }], new Map(), {
        fileFor: probeFile,
      });
    } catch (e) {
      if (e instanceof DeriveError) problems = e.problems;
    }
    expect(problems).toEqual([
      "public.ledger_probe.location is point, which tooling/stack/derive-schema.ts has no builder for",
    ]);
  });

  test("refuses a *_minor column of any type but bigint: money is <name>_minor bigint", () => {
    // Spelled at runtime so this file never carries the decimal-money spelling (ADR 0002 D2).
    const decimal = `numeric(${12}, ${2})`;
    for (const sqlType of [decimal, "double precision", "integer", "numeric(20, 10)", "real"]) {
      expect(derivedBuilder("public.ledger_probe", column("amount_minor", sqlType))).toEqual({
        refused: `public.ledger_probe.amount_minor is ${sqlType}, but a *_minor column is money and money is <name>_minor bigint (ADR 0003 D1)`,
      });
    }
    expect(derivedBuilder("public.ledger_probe", column("amount_minor", "bigint"))).toEqual({
      builder: "minorUnits",
    });
    // Not money: a float or a rate on any other column derives as before.
    expect(derivedBuilder("public.ledger_probe", column("ratio", "double precision"))).toEqual({
      builder: "double precision",
    });
    expect(derivedBuilder("public.ledger_probe", column("weight", "real"))).toEqual({
      builder: "real",
    });
    expect(derivedBuilder("public.ledger_probe", column("fx_rate", "numeric(20, 10)"))).toEqual({
      builder: "fxRate",
    });
  });

  test("reads a derived file back with minorUnits() and safeInteger() told apart", async () => {
    const both: TableModel = {
      ...ledger,
      columns: [column("amount_minor", "bigint"), column("row_count", "bigint")],
    };
    const text =
      renderDerived([both], new Map(), { fileFor: probeFile, imports: ABSOLUTE_IMPORTS }).get(
        "probe.ts",
      ) ?? "";
    const file = join(scratch(), "probe.ts");
    writeFileSync(file, text);
    const [table] = modelOf(await importTables(file));
    expect(table?.columns.map((c) => [c.name, c.sqlType, c.builder])).toEqual([
      ["amount_minor", "bigint", "minorUnits"],
      ["row_count", "bigint", "safeInteger"],
    ]);
  });

  test("types a column vocabularies.ts registers with its tuple", () => {
    const spaces: TableModel = {
      exportName: "spaces",
      schema: "public",
      name: "spaces",
      primaryKeys: [],
      columns: [column("plan", "text", { notNull: true })],
    };
    const text = renderDerived([spaces], new Map(), { fileFor: probeFile }).get("probe.ts") ?? "";
    expect(text).toContain('plan: text("plan", { enum: SPACE_PLANS }).notNull(),');
    expect(text).toContain('import { SPACE_PLANS } from "../vocabularies";');
  });
});

describe("the file rule", () => {
  test("each v0 table comes from the schemas/ file that creates it, in statement order", () => {
    const declared = declaredTables();
    expect(declared.get("public.currencies")?.file).toBe("02_currencies.sql");
    expect(declared.get("public.countries")?.file).toBe("02_currencies.sql");
    expect(declared.get("private.api_keys")?.file).toBe("07_private_credentials.sql");
    const fileFor = fileForDeclared();
    const at = (schema: string, name: string) => fileFor({ ...ledger, schema, name });
    expect(at("public", "countries")).toEqual({
      file: "currencies",
      source: "packages/supabase/supabase/schemas/02_currencies.sql",
    });
    expect(at("private", "platform_audit")).toMatchObject({ file: "private" });
    expect(at("public", "made_in_a_migration")).toHaveProperty("refused");
  });
});

describe("packages/db/drizzle.config.ts", () => {
  test("pulls exactly the derived schemas", async () => {
    process.env.NECH_DRIZZLE_URL ??= "postgresql://unused";
    process.env.NECH_DRIZZLE_OUT ??= "/unused";
    const config = (await import(join(DB_PACKAGE, "drizzle.config.ts"))).default as {
      schemaFilter: string[];
    };
    expect(config.schemaFilter).toEqual([...DERIVED_SCHEMAS]);
  });

  test("refuses `drizzle-kit generate` before it connects", () => {
    const bin = join(DB_PACKAGE, "node_modules/drizzle-kit/bin.cjs");
    const run = Bun.spawnSync(
      [process.execPath, bin, "generate", "--config", "drizzle.config.ts"],
      {
        cwd: DB_PACKAGE,
        env: {
          ...process.env,
          NECH_DRIZZLE_URL: "postgresql://unused",
          NECH_DRIZZLE_OUT: scratch(),
        },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    expect(run.exitCode).not.toBe(0);
    expect(`${run.stdout}${run.stderr}`).toContain("drizzle-kit generate is refused");
  });
});
