// The derivation's post-processing, without a database (ADR 0003 D5, P7): the repairs that make a
// pulled file importable, the type mapping — every SQL type it has a builder for, rendered and read
// back — defaults, identity and generated columns, composite keys, the array note, the file rule,
// the drizzle-kit guard, a pull that fails, and the pins the measurements were made on. The
// end-to-end derivation against a database is in schema-drift.test.ts.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getTableColumns, is, SQL } from "drizzle-orm";
import { PgDialect, type PgTable } from "drizzle-orm/pg-core";
import {
  ABSOLUTE_IMPORTS,
  ARRAY_NOTE,
  type ColumnCatalog,
  DB_PACKAGE,
  DERIVED_SCHEMAS,
  DeriveError,
  dbUrlArgument,
  declaredTables,
  derivedBuilder,
  drizzlePull,
  errorText,
  fileForDeclared,
  importTables,
  isNechType,
  localDbUrl,
  modelOf,
  REPO_ROOT,
  recordOf,
  renderDerived,
  repairPulled,
  SUPABASE_DIR,
  type TableModel,
  writeDerived,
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

describe("--db-url, the one argument schema:derive and schema:drift take", () => {
  const LANE = "postgresql://postgres:postgres@127.0.0.1:56722/postgres";
  const refused = (args: string[]) => {
    try {
      dbUrlArgument(args, "schema:drift");
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
    return "accepted";
  };

  test("both spellings name the database; no argument names none", () => {
    expect(dbUrlArgument(["--db-url", LANE], "schema:drift")).toBe(LANE);
    expect(dbUrlArgument([`--db-url=${LANE}`], "schema:drift")).toBe(LANE);
    expect(dbUrlArgument([], "schema:drift")).toBeUndefined();
  });

  test("a flag with no value, one given twice and any other argument are refused, never ignored", () => {
    const usage = "(usage: bun run schema:drift [--db-url <url>])";
    for (const args of [["--db-url"], ["--db-url="], ["--db-url", "--verbose"], ["--db-url", ""]]) {
      expect(refused(args)).toBe(`schema:drift: --db-url needs a value ${usage}`);
    }
    expect(refused(["--db-url", LANE, `--db-url=${LANE}`])).toBe(
      `schema:drift: --db-url is given twice ${usage}`,
    );
    for (const arg of ["--dburl", "--db_url", LANE, "--verbose", "-h"]) {
      expect(refused([arg, LANE])).toBe(
        `schema:drift: unknown argument ${JSON.stringify(arg)} ${usage}`,
      );
    }
    expect(refused(["--db-url", LANE, "extra"])).toBe(
      `schema:drift: unknown argument "extra" ${usage}`,
    );
  });

  // `bun run schema:derive` in a child process, against a port nothing listens on: it must fail there,
  // not rewrite the files from the default stack, which is what an ignored argument did.
  const SCRIPT = "tooling/stack/derive-schema.ts";
  const derive = (args: string[]) => {
    const child = Bun.spawnSync([process.execPath, join(REPO_ROOT, SCRIPT), ...args], {
      cwd: REPO_ROOT,
      stdout: "pipe",
      stderr: "pipe",
    });
    return { exit: child.exitCode, out: child.stdout.toString(), err: child.stderr.toString() };
  };
  const NOWHERE = "postgresql://postgres:postgres@127.0.0.1:1/postgres";

  test("the root script `schema:derive` runs the file these tests run", () => {
    const manifest = recordOf(JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8")));
    expect(recordOf(manifest.scripts)["schema:derive"]).toBe(`bun ${SCRIPT}`);
  });

  test("schema:derive reads the database either spelling names, and writes nothing when it cannot", () => {
    // The third names the host: on macOS, where `localhost` has two addresses, the driver rejects
    // with an error whose own message is empty, for which the command printed a blank line
    // (`errorText`).
    const byName = NOWHERE.replace("127.0.0.1", "localhost");
    for (const args of [["--db-url", NOWHERE], [`--db-url=${NOWHERE}`], ["--db-url", byName]]) {
      const { exit, out, err } = derive(args);
      expect(err).toStartWith("connect ECONNREFUSED ");
      expect(out).toBe("");
      expect(exit).toBe(1);
    }
  });

  test("a failure is printed as the error's message, as its causes when it has none, else as its class", () => {
    expect(errorText(new Error("boom"))).toBe("boom");
    const refused = (address: string) =>
      Object.assign(new Error(`connect ECONNREFUSED ${address}`), { code: "ECONNREFUSED" });
    // What postgres.js rejects with on macOS when a host name has two addresses and neither listens.
    const both = Object.assign(new AggregateError([refused("::1:1"), refused("127.0.0.1:1")], ""), {
      code: "ECONNREFUSED",
    });
    expect(both.message).toBe("");
    expect(errorText(both)).toBe("connect ECONNREFUSED ::1:1; connect ECONNREFUSED 127.0.0.1:1");
    expect(errorText(new AggregateError([refused("::1:1")], "all failed"))).toBe("all failed");
    expect(errorText(Object.assign(new Error(""), { code: "ETIMEDOUT" }))).toBe("Error ETIMEDOUT");
    expect(errorText(new AggregateError([], ""))).toBe("AggregateError");
    expect(errorText(new TypeError(""))).toBe("TypeError");
    expect(errorText("thrown as a string")).toBe("thrown as a string");
  });

  test("schema:derive refuses an argument it does not know before it reads or writes anything", () => {
    for (const [args, why] of [
      [["--db-url"], "--db-url needs a value"],
      [["--dburl", NOWHERE], 'unknown argument "--dburl"'],
    ] as const) {
      const { exit, out, err } = derive([...args]);
      expect(err).toBe(`schema:derive: ${why} (usage: bun run schema:derive [--db-url <url>])\n`);
      expect(out).toBe("");
      expect(exit).toBe(1);
    }
  });
});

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
    // A decimal amount first, as Drizzle spells the type.
    const decimal = "numeric(12, 2)";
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

/** Renders one table into a scratch file and imports it back. */
async function rendered(
  model: TableModel,
  facts = new Map<string, ColumnCatalog>(),
): Promise<{ text: string; table: PgTable; model: TableModel }> {
  const text =
    renderDerived([model], facts, { fileFor: probeFile, imports: ABSOLUTE_IMPORTS }).get(
      "probe.ts",
    ) ?? "";
  const file = join(scratch(), "probe.ts");
  writeFileSync(file, text);
  const tables = await importTables(file);
  const table = tables.get(model.exportName);
  const [read] = modelOf(tables);
  if (!table || !read) throw new Error(`the rendered file does not export ${model.exportName}`);
  return { text, table, model: read };
}

// [SQL type as Drizzle spells it, the builder it derives as, the call it renders as]
const TYPES: [string, string, string][] = [
  ["uuid", "uuid", 'uuid("c0")'],
  ["text", "text", 'text("c1")'],
  ["boolean", "boolean", 'boolean("c2")'],
  ["smallint", "smallint", 'smallint("c3")'],
  ["integer", "integer", 'integer("c4")'],
  ["date", "date", 'date("c5")'],
  ["inet", "inet", 'inet("c6")'],
  ["real", "real", 'real("c7")'],
  ["double precision", "double precision", 'doublePrecision("c8")'],
  [
    "timestamp with time zone",
    "timestamp with time zone",
    'timestamp("c9", { withTimezone: true, mode: "string" })',
  ],
  ["timestamp", "timestamp", 'timestamp("c10", { mode: "string" })'],
  ["char(3)", "char(3)", 'char("c11", { length: 3 })'],
  ["varchar(12)", "varchar(12)", 'varchar("c12", { length: 12 })'],
  ["numeric(12, 4)", "numeric(12, 4)", 'numeric("c13", { precision: 12, scale: 4 })'],
  ["text[]", "text[]", 'text("c14").array()'],
  ["uuid[]", "uuid[]", 'uuid("c15").array()'],
  ["varchar(8)[]", "varchar(8)[]", 'varchar("c16", { length: 8 }).array()'],
  ["bigint", "safeInteger", 'safeInteger("c17")'],
  ["numeric(20, 10)", "fxRate", 'fxRate("c18")'],
  ["jsonb", "jsonbValue", 'jsonbValue("c19")'],
  ["bytea", "bytea", 'bytea("c20")'],
];

describe("every SQL type the derivation has a builder for", () => {
  test("renders as its builder and reads back as the same SQL type", async () => {
    const model: TableModel = {
      ...ledger,
      columns: TYPES.map(([sqlType], i) => column(`c${i}`, sqlType)),
    };
    const { text, model: read } = await rendered(model);
    for (const [, , call] of TYPES) expect(text).toContain(`: ${call},`);
    expect(read.columns.map((c) => [c.sqlType, c.builder])).toEqual(
      TYPES.map(([sqlType, builder]) => [sqlType, builder]),
    );
  });

  test("a type outside that list is refused by name, in an array too", () => {
    for (const sqlType of ["point", "money", "xml", "interval", "time", "json", "point[]"]) {
      expect(derivedBuilder("public.ledger_probe", column("c", sqlType))).toEqual({
        refused: `public.ledger_probe.c is ${sqlType}, which tooling/stack/derive-schema.ts has no builder for`,
      });
    }
  });

  // Every type of the list as an array, each column keeping the name its call in TYPES is written with.
  const scalars = TYPES.map(([sqlType, builder, call], i) => ({
    sqlType,
    builder,
    call,
    name: `c${i}`,
  })).filter(({ sqlType }) => !sqlType.endsWith("[]"));

  test("an array of a type that derives as one of Drizzle's builders is that builder with .array()", async () => {
    const own = scalars.filter(({ builder }) => !isNechType(builder));
    expect(own.length).toBe(14);
    const model: TableModel = {
      ...ledger,
      columns: own.map(({ sqlType, name }) => column(name, `${sqlType}[]`)),
    };
    const { text, model: read } = await rendered(model);
    for (const { call } of own) expect(text).toContain(`: ${call}.array(),`);
    expect(read.columns.map((c) => [c.sqlType, c.builder])).toEqual(
      own.map(({ sqlType }) => [`${sqlType}[]`, `${sqlType}[]`]),
    );
  });

  test("an array of a type a Nech column type declares is refused by name, never derived as Drizzle's own", () => {
    const nech = scalars.filter(({ builder }) => isNechType(builder)).map(({ sqlType }) => sqlType);
    expect(nech).toEqual(["bigint", "numeric(20, 10)", "jsonb", "bytea"]);
    // In one dimension and in two, by derivedBuilder and by the render, so `schema:derive` writes
    // no file for it; no tuple is registered on the column.
    for (const sqlType of nech) {
      for (const array of [`${sqlType}[]`, `${sqlType}[][]`]) {
        const refused = `public.ledger_probe.c is ${array}, and tooling/stack/derive-schema.ts derives no array of ${sqlType}: the Nech column type for it is built and tested for a single value`;
        expect(derivedBuilder("public.ledger_probe", column("c", array))).toEqual({ refused });
        expect(() =>
          renderDerived([{ ...ledger, columns: [column("c", array)] }], new Map(), {
            fileFor: probeFile,
          }),
        ).toThrow(new DeriveError([refused]));
      }
    }
    // A numeric of another precision is Drizzle's own builder, and so is its array.
    expect(derivedBuilder("public.ledger_probe", column("c", "numeric(12, 4)[]"))).toEqual({
      builder: "numeric(12, 4)[]",
    });
  });
});

describe("vocabulary typing", () => {
  const typed = (table: TableModel) =>
    renderDerived([table], new Map(), { fileFor: probeFile }).get("probe.ts") ?? "";

  test("a varchar column and an array column are typed with their tuple too", () => {
    const spaces: TableModel = {
      ...ledger,
      exportName: "spaces",
      name: "spaces",
      columns: [column("plan", "varchar(12)", { notNull: true })],
    };
    expect(typed(spaces)).toContain(
      'plan: varchar("plan", { length: 12, enum: SPACE_PLANS }).notNull(),',
    );
    const admins: TableModel = {
      ...ledger,
      exportName: "platformAdminInPrivate",
      schema: "private",
      name: "platform_admin",
      columns: [column("capabilities", "text[]", { notNull: true })],
    };
    expect(typed(admins)).toContain(
      'capabilities: text("capabilities", { enum: PLATFORM_CAPABILITIES }).array().notNull(),',
    );
  });

  test("a registered column that is not text is refused: a tuple of text values cannot type it", () => {
    // Every type the derivation has a builder for that is not text, the four the Nech types take
    // among them (bigint, numeric(20, 10), jsonb, bytea), then arrays and a two-dimensional text array.
    const TEXT = ["text", "varchar(12)", "text[]", "varchar(8)[]"];
    const others = [
      ...TYPES.map(([sqlType]) => sqlType).filter((sqlType) => !TEXT.includes(sqlType)),
      ...["integer[]", "char(3)[]", "bigint[]", "jsonb[]", "text[][]"],
    ];
    expect(others).toEqual(expect.arrayContaining(["bigint", "numeric(20, 10)", "jsonb", "bytea"]));
    for (const sqlType of others) {
      const refused = `public.spaces.plan is ${sqlType}, but vocabularies.ts types it with text values`;
      expect(derivedBuilder("public.spaces", column("plan", sqlType))).toEqual({ refused });
      // …and by the render, so `schema:derive` writes no file for it.
      const spaces = { ...ledger, exportName: "spaces", name: "spaces" };
      expect(() =>
        renderDerived([{ ...spaces, columns: [column("plan", sqlType)] }], new Map(), {
          fileFor: probeFile,
        }),
      ).toThrow(new DeriveError([refused]));
    }
    for (const sqlType of TEXT) {
      expect(derivedBuilder("public.spaces", column("plan", sqlType))).toEqual({
        builder: sqlType,
      });
    }
    // The same type on a column no tuple is registered for derives as itself.
    expect(derivedBuilder("public.spaces", column("rank", "integer"))).toEqual({
      builder: "integer",
    });
  });
});

describe("defaults, identity, generated columns and keys, from the catalog", () => {
  const facts = (entries: Record<string, Partial<ColumnCatalog>>) =>
    new Map<string, ColumnCatalog>(
      Object.entries(entries).map(([name, fact]) => [
        `public.ledger_probe.${name}`,
        { default: null, generated: null, identity: null, ...fact },
      ]),
    );

  test("identity and generated columns render as such, ahead of any default", async () => {
    const model: TableModel = {
      ...ledger,
      columns: [
        column("always_id", "integer", { notNull: true, hasDefault: true }),
        column("default_id", "integer", { notNull: true, hasDefault: true }),
        column("doubled", "integer", { hasDefault: true }),
        column("stamped", "timestamp with time zone", { notNull: true, hasDefault: true }),
      ],
    };
    const { text, model: read } = await rendered(
      model,
      facts({
        always_id: { identity: "ALWAYS", default: "nextval('x')" },
        default_id: { identity: "BY DEFAULT" },
        doubled: { generated: "(always_id * 2)", default: "(always_id * 2)" },
        stamped: { default: "now()" },
      }),
    );
    expect(text).toContain('alwaysId: integer("always_id").notNull().generatedAlwaysAsIdentity(),');
    expect(text).toContain(
      'defaultId: integer("default_id").notNull().generatedByDefaultAsIdentity(),',
    );
    expect(text).toContain('doubled: integer("doubled").generatedAlwaysAs(sql`(always_id * 2)`),');
    expect(text).toContain(".notNull().defaultNow(),");
    // Drizzle 0.45.3 counts an identity as a default and a generated column as none; the pulled side
    // of check 2 is read the same way, so the two agree (schema-drift.test.ts's scratch table).
    expect(read.columns.map((c) => [c.name, c.hasDefault])).toEqual([
      ["always_id", true],
      ["default_id", true],
      ["doubled", false],
      ["stamped", true],
    ]);
  });

  test("a default, generated or identity call is rendered only on a builder that has it", async () => {
    // Postgres prints `now()` and `gen_random_uuid()` as the default of a text, char or varchar
    // column too (measured: information_schema.columns.column_default), and drizzle-orm 0.45.3 has
    // `.defaultNow()` on its date and timestamp builders and `.defaultRandom()` on uuid only. A file
    // that calls either on another builder throws when imported; `rendered` imports each file. Each
    // of the two defaults and a generation expression is planted on every type the derivation has a
    // builder for, whether or not Postgres would admit it there.
    const withFact = (fact: Partial<ColumnCatalog>, only?: readonly string[]) => {
      const columns = TYPES.map(([sqlType], i) => ({ name: `c${i}`, sqlType })).filter(
        (c) => only === undefined || only.includes(c.sqlType),
      );
      return rendered(
        {
          ...ledger,
          columns: columns.map((c) =>
            column(c.name, c.sqlType, { notNull: true, hasDefault: true }),
          ),
        },
        facts(Object.fromEntries(columns.map((c) => [c.name, fact]))),
      );
    };
    // The default, generated or identity call each rendered column carries, by SQL type.
    const calls = (text: string) =>
      TYPES.flatMap(([sqlType], i) => {
        const body = new RegExp(`^ {2}c${i}: ([\\s\\S]*?)(?=^ {2}c\\d+: |^\\}\\);)`, "m").exec(
          text,
        )?.[1];
        if (body === undefined) return [];
        return [[sqlType, /\.(default\w*|generated\w+)\(/.exec(body)?.[1]]];
      });

    const NOW = ["date", "timestamp with time zone", "timestamp"];
    const now = await withFact({ default: "now()" });
    expect(calls(now.text)).toEqual(
      TYPES.map(([sqlType]) => [sqlType, NOW.includes(sqlType) ? "defaultNow" : "default"]),
    );
    expect(now.text).toContain('c1: text("c1").notNull().default(sql`now()`),');
    const random = await withFact({ default: "gen_random_uuid()" });
    expect(calls(random.text)).toEqual(
      TYPES.map(([sqlType]) => [sqlType, sqlType === "uuid" ? "defaultRandom" : "default"]),
    );
    expect(random.text).toContain('c1: text("c1").notNull().default(sql`gen_random_uuid()`),');
    for (const { model } of [now, random]) {
      expect(model.columns.map((c) => c.hasDefault)).toEqual(TYPES.map(() => true));
    }

    const generated = await withFact({ generated: "(1)" });
    expect(calls(generated.text)).toEqual(TYPES.map(([sqlType]) => [sqlType, "generatedAlwaysAs"]));

    // Postgres admits an identity on smallint, integer and bigint; a bigint one is refused (below).
    const INTEGERS = ["smallint", "integer"];
    const always = await withFact({ identity: "ALWAYS" }, INTEGERS);
    expect(calls(always.text)).toEqual(INTEGERS.map((t) => [t, "generatedAlwaysAsIdentity"]));
    const byDefault = await withFact({ identity: "BY DEFAULT" }, INTEGERS);
    expect(calls(byDefault.text)).toEqual(INTEGERS.map((t) => [t, "generatedByDefaultAsIdentity"]));
  });

  test("a bigint identity column is refused by name: the exact-number types have no identity builder", async () => {
    const refusedFor = (name: string, identity: string | null) => {
      try {
        renderDerived(
          [{ ...ledger, columns: [column(name, "bigint", { notNull: true, hasDefault: true })] }],
          facts({ [name]: { identity } }),
          { fileFor: probeFile },
        );
      } catch (e) {
        if (e instanceof DeriveError) return e.problems;
        throw e;
      }
      return [];
    };
    for (const [name, builder] of [
      ["row_id", "safeInteger"],
      ["amount_minor", "minorUnits"],
    ] as const) {
      for (const identity of ["ALWAYS", "BY DEFAULT"]) {
        expect(refusedFor(name, identity)).toEqual([
          `public.ledger_probe.${name} is a bigint identity column, which ${builder}() cannot declare: drizzle-orm's customType has no identity builder (measured on 0.45.3)`,
        ]);
      }
      expect(refusedFor(name, null)).toEqual([]);
    }
    // Positive control: the same column with no identity renders and imports.
    const { table } = await rendered({ ...ledger, columns: [column("row_id", "bigint")] });
    expect(Object.keys(getTableColumns(table))).toEqual(["rowId"]);
    // Why it is refused rather than rendered: the call the integer builders have is not on a custom
    // type, so the file would throw when imported. A drizzle-orm that adds it turns this red.
    const { safeInteger, minorUnits } = await import("@nech/db/types");
    for (const builder of [safeInteger("x"), minorUnits("x")]) {
      expect("generatedAlwaysAsIdentity" in builder).toBe(false);
      expect("generatedByDefaultAsIdentity" in builder).toBe(false);
    }
  });

  test("a default holding a backtick, a ${ or a backslash reaches Drizzle as Postgres printed it", async () => {
    const printed = ["'a`b $", "{c} \\d \\n'::text"].join("");
    const { table } = await rendered(
      { ...ledger, columns: [column("memo", "text", { hasDefault: true })] },
      facts({ memo: { default: printed } }),
    );
    const fallback = getTableColumns(table).memo?.default;
    if (!is(fallback, SQL)) throw new Error("the rendered default is not an sql`…` template");
    expect(new PgDialect().sqlToQuery(fallback).sql).toBe(printed);
  });

  test("a composite primary key is rendered with its name, and without one when it has none", async () => {
    const pair = (name: string | undefined): TableModel => ({
      ...ledger,
      columns: [
        column("space_id", "uuid", { notNull: true }),
        column("day", "date", { notNull: true }),
      ],
      primaryKeys: [{ name, columns: ["space_id", "day"] }],
    });
    const named = await rendered(pair("ledger_probe_pkey"));
    expect(named.text).toContain(
      'primaryKey({ name: "ledger_probe_pkey", columns: [table.spaceId, table.day] })',
    );
    expect(named.model.primaryKeys).toEqual([
      { name: "ledger_probe_pkey", columns: ["space_id", "day"] },
    ]);
    const unnamed = await rendered(pair(undefined));
    expect(unnamed.text).toContain("primaryKey({ columns: [table.spaceId, table.day] })");
    expect(unnamed.model.primaryKeys.map((pk) => pk.columns)).toEqual([["space_id", "day"]]);
  });
});

describe("the array note", () => {
  test("a file with an array column says what its element type does not promise; one without does not", () => {
    const withArray =
      renderDerived([ledger], catalog, { fileFor: probeFile }).get("probe.ts") ?? "";
    expect(withArray.split("\n").slice(3, 3 + ARRAY_NOTE.length)).toEqual(ARRAY_NOTE);
    // What a NULL element and a nested array arrive as, by element type and on the read path they
    // were measured on (round-trip.test.ts pins each, for the 14 element types an array derives with).
    expect(ARRAY_NOTE.join(" ").replaceAll(" // ", " ")).toContain(
      'Read by a core select, a NULL element arrives as the string "NULL" among strings, as NaN among numbers and as false among booleans; a nested array arrives nested, except that the read of a nested `date[]`, `timestamp[]` or `timestamptz[]` throws and a nested `numeric[]` comes back with each inner array as one comma-joined string (round-trip.test.ts).',
    );
    const without =
      renderDerived(
        [{ ...ledger, columns: ledger.columns.filter((c) => !c.sqlType.endsWith("[]")) }],
        catalog,
        { fileFor: probeFile },
      ).get("probe.ts") ?? "";
    expect(without).not.toContain("Arrays:");
    expect(without.split("\n")[3]).toBe("// Source: a test model");
    expect(withArray.split("\n")[3 + ARRAY_NOTE.length]).toBe("// Source: a test model");
  });

  test("the committed files with an array column carry it", () => {
    const schemaDir = join(DB_PACKAGE, "src/schema");
    for (const [file, arrays] of [
      ["spaces.ts", true],
      ["private.ts", true],
      ["users.ts", false],
      ["currencies.ts", false],
    ] as const) {
      const text = readFileSync(join(schemaDir, file), "utf8");
      expect([file, text.includes(ARRAY_NOTE.join("\n"))]).toEqual([file, arrays]);
      expect([file, /\.array\(\)/.test(text)]).toEqual([file, arrays]);
    }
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
    expect(at("public", "made_in_a_migration")).toEqual({
      refused:
        "public.made_in_a_migration exists in the database but no packages/supabase/supabase/schemas/*.sql file creates it",
    });
  });

  test("a `create table` is read in the forms planted here (guarded, quoted, left in public), and not from the `--` comment planted here", () => {
    const dir = scratch();
    mkdirSync(join(dir, "schemas"));
    writeFileSync(
      join(dir, "schemas/10_ledger.sql"),
      [
        "create table public.accounts (id uuid);",
        "create table if not exists public.wallets (id uuid);",
        'create table "private"."secrets" (id uuid);',
        "create table bare (id uuid);",
        "-- create table public.commented (id uuid);",
        "",
      ].join("\n"),
    );
    writeFileSync(join(dir, "schemas/11_more.sql"), "create table public.later (id uuid);\n");
    expect([...declaredTables(dir)]).toEqual([
      ["public.accounts", { file: "10_ledger.sql", order: 0 }],
      ["public.wallets", { file: "10_ledger.sql", order: 1 }],
      ["private.secrets", { file: "10_ledger.sql", order: 2 }],
      ["public.bare", { file: "10_ledger.sql", order: 3 }],
      ["public.later", { file: "11_more.sql", order: 4 }],
    ]);
    const fileFor = fileForDeclared(dir);
    expect(fileFor({ ...ledger, name: "wallets" })).toEqual({
      file: "ledger",
      source: "packages/supabase/supabase/schemas/10_ledger.sql",
    });
    expect(fileFor({ ...ledger, schema: "private", name: "secrets" })).toEqual({
      file: "private",
      source: "packages/supabase/supabase/schemas/10_ledger.sql",
    });
    expect(fileFor.order({ ...ledger, name: "later" })).toBe(4);
  });
});

describe("writing the derived files", () => {
  test("a .ts file that is no longer derived is removed; other files stay", () => {
    const dir = scratch();
    writeFileSync(join(dir, "stale.ts"), "export const stale = 1;\n");
    writeFileSync(join(dir, "notes.md"), "kept\n");
    writeDerived(
      dir,
      new Map([
        ["probe.ts", "export const probe = 1;\n"],
        ["index.ts", 'export * from "./probe";\n'],
      ]),
    );
    expect(existsSync(join(dir, "stale.ts"))).toBe(false);
    expect(readFileSync(join(dir, "notes.md"), "utf8")).toBe("kept\n");
    expect(readFileSync(join(dir, "probe.ts"), "utf8")).toBe("export const probe = 1;\n");
    expect(existsSync(join(dir, "index.ts"))).toBe(true);
  });
});

describe("the stack's address and a pull that fails", () => {
  test("the owner URL is read from config.toml's [db] port", () => {
    expect(localDbUrl()).toBe("postgresql://postgres:postgres@127.0.0.1:54822/postgres");
    const dir = scratch();
    writeFileSync(join(dir, "config.toml"), 'project_id = "x"\n[db]\nport = 56722\n');
    expect(localDbUrl(dir)).toBe("postgresql://postgres:postgres@127.0.0.1:56722/postgres");
  });

  test("a config with no [db] port, or a port that is not a number, is refused", () => {
    for (const config of ['project_id = "x"\n', "[db]\n", '[db]\nport = "54822"\n']) {
      const dir = scratch();
      writeFileSync(join(dir, "config.toml"), config);
      expect(() => localDbUrl(dir)).toThrow(`${dir}/config.toml has no [db] port`);
    }
  });

  test("drizzle-kit failing is an error with its exit code, never an empty schema", () => {
    expect(() => drizzlePull("postgresql://postgres:postgres@127.0.0.1:1/postgres")).toThrow(
      /^drizzle-kit pull failed \(exit 1\):\n/,
    );
  });

  test("a pull that exits non-zero having written a schema, or exits 0 having written none, is an error too", () => {
    // Stand-ins for drizzle-kit's entry script, run as it is run: with the output directory in the
    // environment.
    const standIn = (body: string) => {
      const file = join(scratch(), "bin.cjs");
      writeFileSync(file, body);
      return file;
    };
    const writes =
      'require("node:fs").writeFileSync(require("node:path").join(process.env.NECH_DRIZZLE_OUT, "schema.ts"), "export const partial = 1;\\n");';
    expect(() => drizzlePull("postgresql://unused", standIn(`${writes} process.exit(2);`))).toThrow(
      /^drizzle-kit pull failed \(exit 2\):/,
    );
    expect(() => drizzlePull("postgresql://unused", standIn("process.exit(0);"))).toThrow(
      /^drizzle-kit pull failed \(exit 0\):/,
    );
    // Positive control: the same stand-in exiting 0 with its file is read.
    expect(drizzlePull("postgresql://unused", standIn(writes))).toBe("export const partial = 1;\n");
  });
});

describe("@nech/db as a package", () => {
  test("its four entry points resolve, and the root exports what the other three do", async () => {
    const root = await import("@nech/db");
    const schema = await import("@nech/db/schema");
    const types = await import("@nech/db/types");
    const vocabularies = await import("@nech/db/vocabularies");
    expect(Object.keys(types).sort()).toEqual([
      "ByteaError",
      "FxRateError",
      "MinorUnitsError",
      "SafeIntegerError",
      "bytea",
      "byteaFromDriver",
      "fxRate",
      "fxRateFromDriver",
      "fxRateToDriver",
      "jsonbValue",
      "minorUnits",
      "minorUnitsFromDriver",
      "minorUnitsToDriver",
      "safeInteger",
      "safeIntegerFromDriver",
      "safeIntegerToDriver",
    ]);
    expect(Object.keys(schema)).toEqual(
      expect.arrayContaining(["currencies", "countries", "users", "spaces", "privateSchema"]),
    );
    expect(Object.keys(vocabularies)).toEqual(
      expect.arrayContaining(["SPACE_PLANS", "VOCABULARY_COLUMNS"]),
    );
    for (const part of [schema, types, vocabularies]) {
      expect(Object.keys(root)).toEqual(expect.arrayContaining(Object.keys(part)));
    }
  });
});

// The behaviour derive-schema.ts, fx-rate.ts and round-trip.test.ts record was measured on these
// versions (DS-106). A change of pin turns this red, so the measurements are made again with it:
// drizzle-kit's pull (the header of derive-schema.ts), Drizzle's nested `with:` read (fx-rate.ts)
// and postgres.js's array parser (round-trip.test.ts).
describe("the pins the measurements were made on", () => {
  const PINS: Readonly<Record<string, string>> = {
    "drizzle-orm": "0.45.3",
    "drizzle-kit": "0.31.11",
    postgres: "3.4.9",
  };

  test("the root catalog pins them exactly, and they are what is installed", () => {
    const root = recordOf(JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8")));
    const catalog = recordOf(recordOf(root.workspaces).catalog);
    for (const [name, version] of Object.entries(PINS)) {
      expect([name, catalog[name]]).toEqual([name, version]);
      const installed = recordOf(
        JSON.parse(readFileSync(join(DB_PACKAGE, "node_modules", name, "package.json"), "utf8")),
      );
      expect([name, installed.version]).toEqual([name, version]);
    }
  });

  test("the Supabase CLI the drift check was measured on is the one CI installs", () => {
    const workflow = readFileSync(join(REPO_ROOT, ".github/workflows/check.yml"), "utf8");
    const pinned =
      /supabase\/setup-cli@[0-9a-f]{40}[^\n]*\n(?:[^\n]*\n){0,3}?\s+version: (\S+)/.exec(
        workflow,
      )?.[1];
    expect(pinned).toBe("2.117.0");
    expect(existsSync(join(SUPABASE_DIR, "config.toml"))).toBe(true);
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

  // Every command that works from TypeScript towards the database.
  for (const command of ["generate", "migrate", "push", "drop", "export", "up"]) {
    test(`refuses \`drizzle-kit ${command}\` before it connects`, () => {
      const bin = join(DB_PACKAGE, "node_modules/drizzle-kit/bin.cjs");
      const out = scratch();
      const run = Bun.spawnSync([process.execPath, bin, command, "--config", "drizzle.config.ts"], {
        cwd: DB_PACKAGE,
        // A port nothing listens on: a command that got as far as connecting would fail otherwise.
        env: {
          ...process.env,
          NECH_DRIZZLE_URL: "postgresql://postgres:postgres@127.0.0.1:1/postgres",
          NECH_DRIZZLE_OUT: out,
        },
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(run.exitCode).toBe(1);
      expect(`${run.stdout}${run.stderr}`).toContain(
        `drizzle-kit ${command} is refused: SQL in packages/supabase/supabase/schemas is the schema's source`,
      );
      expect(existsSync(join(out, "schema.ts"))).toBe(false);
    });
  }

  test("a run with no URL or no output directory is refused, naming the variable", () => {
    const bin = join(DB_PACKAGE, "node_modules/drizzle-kit/bin.cjs");
    for (const missing of ["NECH_DRIZZLE_URL", "NECH_DRIZZLE_OUT"]) {
      const env: Record<string, string | undefined> = {
        ...process.env,
        NECH_DRIZZLE_URL: "postgresql://postgres:postgres@127.0.0.1:1/postgres",
        NECH_DRIZZLE_OUT: scratch(),
      };
      delete env[missing];
      const run = Bun.spawnSync([process.execPath, bin, "pull", "--config", "drizzle.config.ts"], {
        cwd: DB_PACKAGE,
        env,
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(run.exitCode).toBe(1);
      expect(`${run.stdout}${run.stderr}`).toContain(
        `${missing} is unset: run drizzle-kit through \`bun run schema:derive\``,
      );
    }
  });
});
