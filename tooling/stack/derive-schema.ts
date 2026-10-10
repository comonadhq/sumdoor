// Derives packages/db/src/schema/*.ts from the SQL (ADR 0003 D5). SQL is the schema's source; the
// Drizzle files are an output, written only by this script and never edited by hand.
//
//   bun run schema:derive                  rewrite packages/db/src/schema from the local stack
//   bun run schema:derive --db-url <url>   from another database (a lane stack); `--db-url=<url>` too
//
// Any other argument, and a `--db-url` with no value, exits 1 before anything is read or written: an
// argument that was ignored would rewrite the files from the default stack (`dbUrlArgument`).
//
// How: `drizzle-kit pull` of the stack's `public` and `private` schemas into a temporary directory;
// the pulled file is repaired just enough to import (drizzle-kit names the `private` schema with a
// reserved word and leaves `bytea` untyped) and read back through Drizzle's own table metadata; then
// every file is rendered afresh from that model, so no pulled text reaches the output. The model
// takes its tables, columns, SQL types, NOT NULL and primary keys from the pull, and
// schema-drift.test.ts holds the committed files to pg_attribute and pg_constraint with no
// drizzle-kit between; none of what follows reaches a derived file. Measured on drizzle-kit 0.31.11
// against this tree: only the first policy `pg_policies` returns for a table
// keeps its USING and WITH CHECK, and every later policy of that table comes back with neither,
// which replayed would be USING (true) (AGENTS.md §9); `'{}'::text[]` is rendered as `[""]`; the
// `users → auth.users` foreign key becomes a self-reference; and the tables come in an order the SQL
// does not declare. drizzle-kit reads the policies with no ORDER BY, so which policy loses its
// expressions, and the order of the tables, follow the catalog's row order: four pulls of an
// unchanged database were byte for byte the same, and after a `supabase db reset` four more differed
// from them (the UPDATE policies of `users` and `spaces` came back bare before it, their SELECT
// policies after it). The derived files therefore carry what Drizzle needs to type and build queries —
// tables, columns, types, nullability, primary keys and defaults — and no policy, constraint, index
// or foreign key, which live in SQL only. Column types map as follows: `<name>_minor bigint` →
// minorUnits(), any other `bigint` → safeInteger() (the same exact-number guards under a name that is
// not money, so a bigint is never read as a silently rounding number), `numeric(20,10)` → fxRate(),
// `jsonb` → jsonbValue(), `bytea` → bytea(). A `*_minor` column of any other type is refused, because
// money is `<name>_minor bigint` (ADR 0003 D1), and so is a type with no builder here. Defaults,
// identity and generated columns are read from the catalog, not from drizzle-kit's rendering. A
// default of `now()` renders as `.defaultNow()` on a date or timestamp column and one of
// `gen_random_uuid()` as `.defaultRandom()` on a uuid column, the builders that have the call; on any
// other column either renders as `.default(sql`…`)`, like every other default. A
// `bigint` identity column is refused by name: minorUnits() and safeInteger() are custom types, which
// Drizzle 0.45.3 gives no identity builder, so a file that called one would throw on import, and
// Drizzle's own `bigint()` would read past 2^53 as a rounded number. An array of a type that derives
// as one of Drizzle's own builders derives as that builder with `.array()`. An array of `bigint`,
// `numeric(20,10)`, `jsonb` or `bytea` is refused by name: the Nech column type for each is built and
// tested for a single value, and Drizzle's own `numeric(…).array()`, which a `numeric(20,10)[]`
// would otherwise derive as, hands Postgres a rate's 11th decimal to round where fxRate() throws
// (measured on drizzle-orm 0.45.3). A file that holds an array column says in its header what
// that type does not promise: `<type>[]` fixes neither dimensions nor NOT NULL elements, so wherever
// no CHECK refuses it a row can hold a NULL element or a nested array. Read by a core select, a NULL
// element reaches the element's reader as the text NULL: it arrives as the string "NULL" where the
// element is read as a string, as NaN where it is read as a number and as false in a `boolean[]`.
// A nested array reaches the element's reader as its inner arrays, one at a time, and what arrives
// follows what that reader does with a value that is not a string: ten of the 14 element types an
// array derives with hand it back, so the value arrives nested; the read of a nested `date[]`,
// `timestamp[]` or `timestamptz[]` throws; and a nested `numeric(p, s)[]` comes back with each
// inner array as one comma-joined string. packages/db's round-trip.test.ts pins both, for each of
// the 14 (measured on postgres 3.4.9 and drizzle-orm 0.45.3; neither's array parser has a case for
// an unquoted NULL). One file per declarative SQL file that creates a `public` table
// (`02_currencies.sql` → currencies.ts); every `private` table goes to private.ts. Output is
// formatted by the repo's Biome. A stack whose applied migrations differ from migrations/ — a
// version, a file name or a statement — is refused before the pull, so a stale stack never writes
// stale files (`migrationsOutOfStep`).
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { minorUnitsFromDriver, safeIntegerFromDriver } from "@nech/db/types";
import * as vocabularies from "@nech/db/vocabularies";
import { getTableColumns, is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import postgres from "postgres";

export const REPO_ROOT = resolve(import.meta.dir, "../..");
export const DB_PACKAGE = join(REPO_ROOT, "packages/db");
export const SCHEMA_DIR = join(DB_PACKAGE, "src/schema");
export const TYPES_INDEX = join(DB_PACKAGE, "src/types/index.ts");
export const VOCABULARIES_FILE = join(DB_PACKAGE, "src/vocabularies.ts");
export const SUPABASE_DIR = join(REPO_ROOT, "packages/supabase/supabase");
/** The schemas the derived files cover; packages/db/drizzle.config.ts's `schemaFilter` (tested). */
export const DERIVED_SCHEMAS: readonly string[] = ["public", "private"];

const DRIZZLE_KIT_BIN = join(dirname(Bun.resolveSync("drizzle-kit", DB_PACKAGE)), "bin.cjs");
const BIOME_BIN = join(REPO_ROOT, "node_modules/@biomejs/biome/bin/biome");

/** Where the rendered files import Drizzle, Nech's column types and the vocabularies from. */
export type ImportPaths = { pgCore: string; orm: string; types: string; vocabularies: string };
export const PACKAGE_IMPORTS: ImportPaths = {
  pgCore: "drizzle-orm/pg-core",
  orm: "drizzle-orm",
  types: "../types",
  vocabularies: "../vocabularies",
};
/** The same modules by absolute path, for files rendered outside packages/db (tests, the drift check). */
export const ABSOLUTE_IMPORTS: ImportPaths = {
  pgCore: Bun.resolveSync("drizzle-orm/pg-core", DB_PACKAGE),
  orm: Bun.resolveSync("drizzle-orm", DB_PACKAGE),
  types: TYPES_INDEX,
  vocabularies: VOCABULARIES_FILE,
};

export class DeriveError extends Error {
  constructor(readonly problems: string[]) {
    super(`schema:derive refused:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
    this.name = "DeriveError";
  }
}

// ── The local stack ─────────────────────────────────────────────────────────────────────────────

/** A parsed JSON or TOML value as a record of its keys; `{}` for anything that is not an object. */
export function recordOf(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value));
}

/** The owner URL of the stack a Supabase directory's config.toml describes (its `[db] port`). */
export function localDbUrl(supabaseDir = SUPABASE_DIR): string {
  const config = recordOf(Bun.TOML.parse(readFileSync(join(supabaseDir, "config.toml"), "utf8")));
  const port = recordOf(config.db).port;
  if (typeof port !== "number") throw new Error(`${supabaseDir}/config.toml has no [db] port`);
  return `postgresql://postgres:postgres@127.0.0.1:${port}/postgres`;
}

/** Runs `fn` with a one-connection client; quiet about notices. */
export async function withSql<T>(url: string, fn: (sql: postgres.Sql) => Promise<T>): Promise<T> {
  const sql = postgres(url, { max: 1, onnotice: () => {}, connect_timeout: 5 });
  try {
    return await fn(sql);
  } finally {
    await sql.end({ timeout: 5 });
  }
}

// ── drizzle-kit pull ────────────────────────────────────────────────────────────────────────────

/**
 * `drizzle-kit pull` into a temporary directory; returns the pulled schema.ts. A run that exits
 * non-zero, or that leaves no schema.ts, is an error either way, never an empty schema. `bin` is
 * drizzle-kit's entry script, which a test replaces with a stand-in.
 */
export function drizzlePull(url: string, bin = DRIZZLE_KIT_BIN): string {
  const out = mkdtempSync(join(tmpdir(), "nech-drizzle-pull-"));
  try {
    const run = Bun.spawnSync([process.execPath, bin, "pull", "--config", "drizzle.config.ts"], {
      cwd: DB_PACKAGE,
      env: { ...process.env, NECH_DRIZZLE_URL: url, NECH_DRIZZLE_OUT: out },
      stdout: "pipe",
      stderr: "pipe",
    });
    const file = join(out, "schema.ts");
    if (run.exitCode !== 0 || !existsSync(file)) {
      const output = `${run.stdout.toString()}${run.stderr.toString()}`.trim().split("\n");
      throw new Error(
        `drizzle-kit pull failed (exit ${run.exitCode}):\n${output.slice(-15).join("\n")}`,
      );
    }
    return readFileSync(file, "utf8");
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

const SCHEMA_CONST = /^export const (\w+) = pgSchema\("([^"]+)"\);$/gm;
const UNPARSED_TYPE =
  /^(\s*)\/\/ TODO: failed to parse database type '([^']+)'\n\s*(\w+): unknown\(/gm;

/**
 * Makes a pulled schema.ts importable, changing nothing it describes: Drizzle imports by absolute path,
 * each `pgSchema` constant renamed (drizzle-kit names it after the schema, and `private` is a reserved
 * word), and every column drizzle-kit could not type given a placeholder carrying its SQL type.
 */
export function repairPulled(text: string, imports: ImportPaths = ABSOLUTE_IMPORTS): string {
  let out = text
    .replace(/from "drizzle-orm\/pg-core"/g, `from ${JSON.stringify(imports.pgCore)}`)
    .replace(/from "drizzle-orm"/g, `from ${JSON.stringify(imports.orm)}`);
  for (const [line, ident, schema] of [...out.matchAll(SCHEMA_CONST)]) {
    const alias = `__schema_${ident}`;
    out = out
      .replace(line, `export const ${alias} = pgSchema(${JSON.stringify(schema)});`)
      .replace(
        new RegExp(`\\b${ident}\\.(table|enum|view|materializedView|sequence)\\(`, "g"),
        `${alias}.$1(`,
      );
  }
  let placeholders = false;
  out = out.replace(UNPARSED_TYPE, (_match, indent: string, type: string, key: string) => {
    placeholders = true;
    return `${indent}${key}: __pulledType(${JSON.stringify(type)})(`;
  });
  if (/\bunknown\(/.test(out)) {
    throw new Error("drizzle-kit pull left an untyped column this repair does not recognise");
  }
  if (placeholders) {
    out = [
      `import { customType as __customType } from ${JSON.stringify(imports.pgCore)};`,
      out,
      "function __pulledType(dataType) {",
      "  return __customType({ dataType: () => dataType });",
      "}",
      "",
    ].join("\n");
  }
  return out;
}

/** Every Drizzle table a module exports, by export name. */
export async function importTables(file: string): Promise<Map<string, PgTable>> {
  const mod = (await import(file)) as Record<string, unknown>;
  const tables = new Map<string, PgTable>();
  for (const [name, value] of Object.entries(mod)) {
    if (is(value, PgTable)) tables.set(name, value);
  }
  return tables;
}

/** Repairs and imports a pulled schema.ts. */
export async function loadPulled(text: string): Promise<Map<string, PgTable>> {
  const dir = mkdtempSync(join(tmpdir(), "nech-drizzle-pulled-"));
  try {
    const file = join(dir, "pulled.ts");
    writeFileSync(file, repairPulled(text));
    return await importTables(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── The model both sides are compared in ─────────────────────────────────────────────────────────

export interface ColumnModel {
  key: string;
  name: string;
  /** Drizzle's SQL spelling: `bigint`, `numeric(20, 10)`, `timestamp with time zone`, `text[]`. */
  sqlType: string;
  /** The builder a derived file uses: a Nech type (`minorUnits`), or the SQL type for Drizzle's own. */
  builder: string;
  notNull: boolean;
  primary: boolean;
  hasDefault: boolean;
  /** The text values a derived column is typed with (a vocabularies.ts tuple); none on the SQL side. */
  enumValues: readonly string[] | undefined;
}

export interface TableModel {
  exportName: string;
  schema: string;
  name: string;
  columns: ColumnModel[];
  primaryKeys: { name: string | undefined; columns: string[] }[];
}

/** Nech's column types (packages/db/src/types): builder → the SQL type it declares. */
export const NECH_TYPES: Readonly<Record<string, string>> = {
  minorUnits: "bigint",
  safeInteger: "bigint",
  fxRate: "numeric(20, 10)",
  jsonbValue: "jsonb",
  bytea: "bytea",
};

export const isNechType = (builder: string) => Object.hasOwn(NECH_TYPES, builder);

/**
 * The Nech type for an SQL type only one of them declares. The two `bigint` types are told apart by
 * column name in SQL (`derivedBuilder`) and by driver function in a derived file (`nechTypeOf`).
 */
const NECH_TYPE_FOR_SQL = new Map(
  Object.entries(NECH_TYPES)
    .filter(([, sqlType]) => sqlType !== "bigint")
    .map(([builder, sqlType]) => [sqlType, builder]),
);

/** The SQL types the Nech column types declare: an array of one is refused (`derivedBuilder`). */
const NECH_SQL_TYPES: ReadonlySet<string> = new Set(Object.values(NECH_TYPES));

/**
 * The Nech type a custom column was built with. minorUnits() and safeInteger() both declare `bigint`,
 * so they are told apart by the driver function each passes to Drizzle, unwrapped for this purpose.
 */
function nechTypeOf(column: { getSQLType(): string; mapFrom?: unknown }): string {
  if (column.mapFrom === minorUnitsFromDriver) return "minorUnits";
  if (column.mapFrom === safeIntegerFromDriver) return "safeInteger";
  const sqlType = column.getSQLType();
  return NECH_TYPE_FOR_SQL.get(sqlType) ?? `custom ${sqlType}`;
}

export const tableKey = (t: { schema: string; name: string }) => `${t.schema}.${t.name}`;

const VOCABULARY_NAMES = new Map<unknown, string>(
  Object.entries(vocabularies)
    .filter(([, value]) => Array.isArray(value))
    .map(([name, value]) => [value, name]),
);

/** The vocabularies.ts tuple a `schema.table.column` is registered with, and its export name. */
export function vocabularyFor(
  column: string,
): { name: string; values: readonly string[] } | undefined {
  const values = vocabularies.VOCABULARY_COLUMNS.get(column as vocabularies.VocabularyColumn);
  if (!values) return undefined;
  const name = VOCABULARY_NAMES.get(values);
  if (!name) throw new Error(`vocabularies.ts: the tuple registered for ${column} is not exported`);
  return { name, values };
}

export function modelOf(tables: Map<string, PgTable>): TableModel[] {
  const out: TableModel[] = [];
  for (const [exportName, table] of tables) {
    const config = getTableConfig(table);
    const columns: ColumnModel[] = Object.entries(getTableColumns(table)).map(([key, column]) => {
      const sqlType = column.getSQLType();
      const custom = column.columnType === "PgCustomColumn";
      const base = (column as { baseColumn?: { enumValues?: readonly string[] } }).baseColumn;
      return {
        key,
        name: column.name,
        sqlType,
        builder: custom ? nechTypeOf(column as typeof column & { mapFrom?: unknown }) : sqlType,
        notNull: column.notNull,
        primary: column.primary,
        hasDefault: column.hasDefault,
        enumValues: column.enumValues ?? base?.enumValues,
      };
    });
    out.push({
      exportName,
      schema: config.schema ?? "public",
      name: config.name,
      columns,
      primaryKeys: config.primaryKeys.map((pk) => ({
        name: pk.name,
        columns: pk.columns.map((c) => c.name),
      })),
    });
  }
  return out;
}

/** The builder a pulled SQL column derives as, or why it cannot be derived. */
export function derivedBuilder(
  table: string,
  column: ColumnModel,
): { builder: string } | { refused: string } {
  const at = `${table}.${column.name}`;
  if (column.name.endsWith("_minor") && column.sqlType !== "bigint") {
    return {
      refused: `${at} is ${column.sqlType}, but a *_minor column is money and money is <name>_minor bigint (ADR 0003 D1)`,
    };
  }
  // Ahead of the Nech types: a tuple registered on a bigint, numeric(20,10), jsonb or bytea column is
  // refused like one on any other type TEXT_TYPE does not match.
  if (vocabularyFor(at) && !TEXT_TYPE.test(column.sqlType)) {
    return {
      refused: `${at} is ${column.sqlType}, but vocabularies.ts types it with text values`,
    };
  }
  // An array, of any number of dimensions, of a type a Nech column type declares. Left to
  // `builderCall`, three of the four would be refused as having no builder and `numeric(20, 10)[]`
  // would derive as Drizzle's own `numeric(…).array()`, past the guard fxRate() is there for.
  const element = column.sqlType.replace(/(\[\])+$/, "");
  if (element !== column.sqlType && NECH_SQL_TYPES.has(element)) {
    return {
      refused: `${at} is ${column.sqlType}, and tooling/stack/derive-schema.ts derives no array of ${element}: the Nech column type for it is built and tested for a single value`,
    };
  }
  if (column.sqlType === "bigint") {
    return { builder: column.name.endsWith("_minor") ? "minorUnits" : "safeInteger" };
  }
  const nech = NECH_TYPE_FOR_SQL.get(column.sqlType);
  if (nech) return { builder: nech };
  if (builderCall(column.sqlType, column.name) === null) {
    return {
      refused: `${at} is ${column.sqlType}, which tooling/stack/derive-schema.ts has no builder for`,
    };
  }
  return { builder: column.sqlType };
}

// ── Rendering ───────────────────────────────────────────────────────────────────────────────────

type Call = { code: string; pgCore: string[] };

const q = (text: string) => JSON.stringify(text);
const TEXT_TYPE = /^(text|varchar\(\d+\))(\[\])?$/;

/**
 * The builder call for a Drizzle SQL type, or null when there is none here; `vocabulary` names the
 * vocabularies.ts tuple a text column's values are typed with.
 */
function builderCall(sqlType: string, name: string, vocabulary?: string): Call | null {
  const array = /^(.*)\[\]$/.exec(sqlType);
  if (array?.[1]) {
    const base = builderCall(array[1], name, vocabulary);
    return base && { ...base, code: `${base.code}.array()` };
  }
  const plain = (fn: string): Call => ({ code: `${fn}(${q(name)})`, pgCore: [fn] });
  const withOptions = (fn: string, options: string): Call => ({
    code: `${fn}(${q(name)}, ${options})`,
    pgCore: [fn],
  });
  const varchar = /^varchar\((\d+)\)$/.exec(sqlType);
  if (vocabulary && (sqlType === "text" || varchar)) {
    return varchar
      ? withOptions("varchar", `{ length: ${varchar[1]}, enum: ${vocabulary} }`)
      : withOptions("text", `{ enum: ${vocabulary} }`);
  }
  switch (sqlType) {
    case "uuid":
    case "text":
    case "boolean":
    case "smallint":
    case "integer":
    case "date":
    case "inet":
    case "real":
      return plain(sqlType);
    case "double precision":
      return plain("doublePrecision");
    case "timestamp with time zone":
      return withOptions("timestamp", `{ withTimezone: true, mode: "string" }`);
    case "timestamp":
      return withOptions("timestamp", `{ mode: "string" }`);
  }
  const sized = /^(char|varchar)\((\d+)\)$/.exec(sqlType);
  if (sized?.[1]) return withOptions(sized[1], `{ length: ${sized[2]} }`);
  const numeric = /^numeric\((\d+), (\d+)\)$/.exec(sqlType);
  if (numeric) {
    return withOptions("numeric", `{ precision: ${numeric[1]}, scale: ${numeric[2]} }`);
  }
  return null;
}

export interface ColumnCatalog {
  default: string | null;
  generated: string | null;
  identity: string | null;
}

/** Defaults, generation expressions and identity, as Postgres prints them. */
export async function readColumnCatalog(
  url: string,
  schemas: readonly string[] = DERIVED_SCHEMAS,
): Promise<Map<string, ColumnCatalog>> {
  const rows = await withSql(
    url,
    (sql) => sql<
      {
        table_schema: string;
        table_name: string;
        column_name: string;
        column_default: string | null;
        is_generated: string;
        generation_expression: string | null;
        is_identity: string;
        identity_generation: string | null;
      }[]
    >`
      select table_schema, table_name, column_name, column_default, is_generated,
             generation_expression, is_identity, identity_generation
      from information_schema.columns
      where table_schema = any(${schemas as string[]})
    `,
  );
  const out = new Map<string, ColumnCatalog>();
  for (const r of rows) {
    out.set(`${r.table_schema}.${r.table_name}.${r.column_name}`, {
      default: r.column_default,
      generated: r.is_generated === "ALWAYS" ? r.generation_expression : null,
      identity: r.is_identity === "YES" ? r.identity_generation : null,
    });
  }
  return out;
}

const sqlTemplate = (expr: string) =>
  `sql\`${expr.replace(/\\/g, "\\\\").replace(/`/g, "\\`").replace(/\$\{/g, "\\${")}\``;

/** Where each table's file goes, and which SQL files that file is derived from. */
export type FileFor = (table: TableModel) => { file: string; source: string } | { refused: string };

/** The `create table` statements in schemas/*.sql, in file and statement order. */
export function declaredTables(
  supabaseDir = SUPABASE_DIR,
): Map<string, { file: string; order: number }> {
  const out = new Map<string, { file: string; order: number }>();
  const dir = join(supabaseDir, "schemas");
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  for (const file of files) {
    const text = readFileSync(join(dir, file), "utf8").replace(/--[^\n]*/g, "");
    const create =
      /create\s+table\s+(?:if\s+not\s+exists\s+)?(?:"?([a-z_][a-z0-9_]*)"?\.)?"?([a-z_][a-z0-9_]*)"?/gi;
    for (const m of text.matchAll(create)) {
      out.set(`${(m[1] ?? "public").toLowerCase()}.${(m[2] ?? "").toLowerCase()}`, {
        file,
        order: out.size,
      });
    }
  }
  return out;
}

/** The repository's rule: `NN_<name>.sql` → `<name>.ts`; every `private` table → private.ts. */
export function fileForDeclared(supabaseDir = SUPABASE_DIR): FileFor & {
  order: (t: TableModel) => number;
} {
  const declared = declaredTables(supabaseDir);
  const fileFor = (t: TableModel) => {
    const decl = declared.get(tableKey(t));
    if (!decl) {
      return {
        refused: `${tableKey(t)} exists in the database but no packages/supabase/supabase/schemas/*.sql file creates it`,
      };
    }
    const file =
      t.schema === "public" ? decl.file.replace(/^\d+_/, "").replace(/\.sql$/, "") : t.schema;
    return { file, source: `packages/supabase/supabase/schemas/${decl.file}` };
  };
  return Object.assign(fileFor, {
    order: (t: TableModel) => declared.get(tableKey(t))?.order ?? Number.MAX_SAFE_INTEGER,
  });
}

const schemaConst = (schema: string) => `${schema}Schema`;

/**
 * Of the SQL types `builderCall` renders, the ones whose Drizzle builder has `.defaultNow()`; of the
 * same types only `uuid`'s has `.defaultRandom()` (measured on drizzle-orm 0.45.3). Postgres prints
 * `now()` and `gen_random_uuid()` as the default of a `text` or `varchar(n)` column too, and there the
 * call does not exist.
 */
const HAS_DEFAULT_NOW: ReadonlySet<string> = new Set([
  "date",
  "timestamp",
  "timestamp with time zone",
]);

function renderTable(t: TableModel, catalog: Map<string, ColumnCatalog>, problems: string[]) {
  const pgCore = new Set<string>();
  const types = new Set<string>();
  const vocab = new Set<string>();
  let usesSql = false;
  const lines: string[] = [];
  for (const column of t.columns) {
    const derived = derivedBuilder(tableKey(t), column);
    if ("refused" in derived) {
      problems.push(derived.refused);
      continue;
    }
    const facts = catalog.get(`${tableKey(t)}.${column.name}`);
    let code: string;
    if (isNechType(derived.builder)) {
      if (facts?.identity) {
        // Only a bigint can be both: Postgres admits an identity on smallint, integer and bigint.
        problems.push(
          `${tableKey(t)}.${column.name} is a bigint identity column, which ${derived.builder}() cannot declare: drizzle-orm's customType has no identity builder (measured on 0.45.3)`,
        );
        continue;
      }
      types.add(derived.builder);
      code = `${derived.builder}(${q(column.name)})`;
    } else {
      const vocabulary = vocabularyFor(`${tableKey(t)}.${column.name}`)?.name;
      const call = builderCall(column.sqlType, column.name, vocabulary);
      if (!call) continue; // derivedBuilder already refused it
      for (const fn of call.pgCore) pgCore.add(fn);
      if (vocabulary) vocab.add(vocabulary);
      code = call.code;
    }
    if (column.primary) code += ".primaryKey()";
    else if (column.notNull) code += ".notNull()";
    if (facts?.identity === "ALWAYS") code += ".generatedAlwaysAsIdentity()";
    else if (facts?.identity === "BY DEFAULT") code += ".generatedByDefaultAsIdentity()";
    else if (facts?.generated) {
      code += `.generatedAlwaysAs(${sqlTemplate(facts.generated)})`;
      usesSql = true;
    } else if (facts?.default === "now()" && HAS_DEFAULT_NOW.has(column.sqlType)) {
      code += ".defaultNow()";
    } else if (facts?.default === "gen_random_uuid()" && column.sqlType === "uuid") {
      code += ".defaultRandom()";
    } else if (facts?.default) {
      code += `.default(${sqlTemplate(facts.default)})`;
      usesSql = true;
    }
    lines.push(`  ${column.key}: ${code},`);
  }
  const keyOf = new Map(t.columns.map((c) => [c.name, c.key]));
  const extras = t.primaryKeys.map((pk) => {
    pgCore.add("primaryKey");
    const columns = pk.columns.map((c) => `table.${keyOf.get(c)}`).join(", ");
    return pk.name
      ? `primaryKey({ name: ${q(pk.name)}, columns: [${columns}] })`
      : `primaryKey({ columns: [${columns}] })`;
  });
  if (t.schema === "public") pgCore.add("pgTable");
  const opener =
    t.schema === "public"
      ? `pgTable(${q(t.name)}, {`
      : `${schemaConst(t.schema)}.table(${q(t.name)}, {`;
  const close = extras.length > 0 ? `}, (table) => [${extras.join(", ")}]);` : "});";
  const code = [`export const ${t.exportName} = ${opener}`, ...lines, close].join("\n");
  return { code, pgCore, types, vocab, usesSql };
}

/** What a derived file says of its array columns: the element type is not all that SQL admits. */
export const ARRAY_NOTE = [
  "// Arrays: the element types below are not all SQL admits. `<type>[]` fixes neither dimensions nor",
  "// NOT NULL elements, so wherever no CHECK in the source refuses it a row can hold a NULL element or",
  '// a nested array. Read by a core select, a NULL element arrives as the string "NULL" among strings,',
  "// as NaN among numbers and as false among booleans; a nested array arrives nested, except that the",
  "// read of a nested `date[]`, `timestamp[]` or `timestamptz[]` throws and a nested `numeric[]` comes",
  "// back with each inner array as one comma-joined string (round-trip.test.ts).",
];

const HEADER = (sources: string[], arrays: boolean) =>
  [
    "// Derived by `bun run schema:derive` (tooling/stack/derive-schema.ts) — never edit by hand: change",
    "// the SQL and re-derive (ADR 0003 D5); `bun run schema:drift` fails while the two disagree. Types and",
    "// queries only: policies, constraints, indexes and foreign keys live in SQL.",
    ...(arrays ? ARRAY_NOTE : []),
    ...sources.map((source) => `// Source: ${source}`),
  ].join("\n");

/** Biome-formats `text` as the file at `virtualPath` would be. */
export function biomeFormat(text: string, virtualPath: string): string {
  const run = Bun.spawnSync(
    [process.execPath, BIOME_BIN, "format", `--stdin-file-path=${virtualPath}`],
    { cwd: REPO_ROOT, stdin: new TextEncoder().encode(text), stdout: "pipe", stderr: "pipe" },
  );
  if (run.exitCode !== 0) {
    throw new Error(`biome format ${virtualPath} failed:\n${run.stderr.toString()}`);
  }
  return run.stdout.toString();
}

export interface RenderOptions {
  fileFor: FileFor;
  order?: (t: TableModel) => number;
  imports?: ImportPaths;
}

/** Every derived file's text, keyed by file name (`currencies.ts`, `index.ts`); throws DeriveError. */
export function renderDerived(
  tables: TableModel[],
  catalog: Map<string, ColumnCatalog>,
  options: RenderOptions,
): Map<string, string> {
  const imports = options.imports ?? PACKAGE_IMPORTS;
  const order = options.order ?? (() => 0);
  const problems: string[] = [];
  const groups = new Map<string, { sources: Set<string>; tables: TableModel[] }>();
  for (const t of tables) {
    const target = options.fileFor(t);
    if ("refused" in target) {
      problems.push(target.refused);
      continue;
    }
    const group = groups.get(target.file) ?? { sources: new Set(), tables: [] };
    group.sources.add(target.source);
    group.tables.push(t);
    groups.set(target.file, group);
  }
  const files = new Map<string, string>();
  for (const [file, group] of [...groups].sort(([a], [b]) => (a < b ? -1 : 1))) {
    group.tables.sort((a, b) => order(a) - order(b) || (tableKey(a) < tableKey(b) ? -1 : 1));
    const pgCore = new Set<string>();
    const types = new Set<string>();
    const vocab = new Set<string>();
    let usesSql = false;
    const bodies: string[] = [];
    const schemas = new Set<string>();
    for (const t of group.tables) {
      const r = renderTable(t, catalog, problems);
      for (const fn of r.pgCore) pgCore.add(fn);
      for (const fn of r.types) types.add(fn);
      for (const name of r.vocab) vocab.add(name);
      usesSql ||= r.usesSql;
      if (t.schema !== "public") schemas.add(t.schema);
      bodies.push(r.code);
    }
    if (schemas.size > 0) pgCore.add("pgSchema");
    const sorted = (s: Set<string>) => [...s].sort().join(", ");
    const arrays = group.tables.some((t) => t.columns.some((c) => c.sqlType.endsWith("[]")));
    const lines = [HEADER([...group.sources].sort(), arrays), ""];
    if (usesSql) lines.push(`import { sql } from ${q(imports.orm)};`);
    lines.push(`import { ${sorted(pgCore)} } from ${q(imports.pgCore)};`);
    if (types.size > 0) lines.push(`import { ${sorted(types)} } from ${q(imports.types)};`);
    if (vocab.size > 0) lines.push(`import { ${sorted(vocab)} } from ${q(imports.vocabularies)};`);
    lines.push("");
    for (const schema of [...schemas].sort()) {
      lines.push(`export const ${schemaConst(schema)} = pgSchema(${q(schema)});`, "");
    }
    lines.push(bodies.join("\n\n"), "");
    const name = `${file}.ts`;
    files.set(name, biomeFormat(lines.join("\n"), `packages/db/src/schema/${name}`));
  }
  if (problems.length > 0) throw new DeriveError([...new Set(problems)]);
  const index = [
    "// Derived by `bun run schema:derive`: every derived schema file (ADR 0003 D5).",
    ...[...files.keys()].map((f) => `export * from "./${f.replace(/\.ts$/, "")}";`),
    "",
  ].join("\n");
  files.set("index.ts", biomeFormat(index, "packages/db/src/schema/index.ts"));
  return files;
}

export interface DeriveOptions {
  url: string;
  /** The Supabase directory whose migrations the stack must have applied; null skips the check. */
  supabaseDir?: string | null;
  fileFor?: FileFor;
  order?: (t: TableModel) => number;
  imports?: ImportPaths;
}

// ── The stack against migrations/ ────────────────────────────────────────────────────────────────

/**
 * A migration's text as `supabase_migrations.schema_migrations.statements` is compared with it: no
 * whitespace and no final semicolon. Measured on CLI 2.117: the CLI stores each statement verbatim
 * with its comments, a trailing comment included as a last statement, and drops only the separating
 * semicolons and surrounding whitespace, so the statements joined with `;` give back the file.
 */
const migrationBody = (text: string) => text.replace(/\s+/g, "").replace(/;+$/, "");

/**
 * Why the stack is not what migrations/ builds, or [] when it is: a migration on disk the stack has
 * not applied, a version it applied that is not on disk, or an applied migration whose file has since
 * been renamed or edited. Each means `supabase db reset` before the stack can be read as the SQL.
 */
export async function migrationsOutOfStep(
  url: string,
  supabaseDir = SUPABASE_DIR,
): Promise<string[]> {
  const dir = join(supabaseDir, "migrations");
  const onDisk = new Map<string, string>();
  for (const f of readdirSync(dir).sort()) {
    const version = /^(\d{14})_.*\.sql$/.exec(f)?.[1];
    if (version) onDisk.set(version, f);
  }
  const applied = await withSql(
    url,
    (sql) =>
      sql<{ version: string; name: string | null; statements: string[] | null }[]>`
      select version, name, statements from supabase_migrations.schema_migrations order by version
    `,
  );
  const appliedVersions = new Set(applied.map((r) => r.version));
  const out: string[] = [];
  for (const [version] of onDisk) {
    if (!appliedVersions.has(version)) {
      out.push(`migration ${version} is not applied to the stack: run \`supabase db reset\` first`);
    }
  }
  for (const row of applied) {
    const file = onDisk.get(row.version);
    if (file === undefined) {
      out.push(
        `the stack has applied migration ${row.version}, which is not in migrations/: reset it first`,
      );
      continue;
    }
    const renamed = file !== `${row.version}_${row.name}.sql`;
    const edited =
      row.statements === null ||
      migrationBody(row.statements.join(";")) !==
        migrationBody(readFileSync(join(dir, file), "utf8"));
    if (renamed || edited) {
      out.push(`migration ${file} changed after it was applied: run \`supabase db reset\` first`);
    }
  }
  return out;
}

/** The pulled model of a database, as the drift check compares it. */
export async function pullModel(url: string): Promise<TableModel[]> {
  return modelOf(await loadPulled(drizzlePull(url)));
}

/** Pull, model and render: the derived files for a database; refuses a stale stack first. */
export async function deriveSchema(options: DeriveOptions): Promise<Map<string, string>> {
  const supabaseDir = options.supabaseDir === undefined ? SUPABASE_DIR : options.supabaseDir;
  if (supabaseDir !== null) {
    const outOfStep = await migrationsOutOfStep(options.url, supabaseDir);
    if (outOfStep.length > 0) throw new DeriveError(outOfStep);
  }
  const tables = await pullModel(options.url);
  const catalog = await readColumnCatalog(options.url);
  const declared = options.fileFor ? null : fileForDeclared(supabaseDir ?? SUPABASE_DIR);
  return renderDerived(tables, catalog, {
    fileFor: options.fileFor ?? (declared as FileFor),
    order: options.order ?? declared?.order,
    imports: options.imports,
  });
}

/** Writes `files` into `dir`, removing any other .ts file there. */
export function writeDerived(dir: string, files: Map<string, string>): void {
  mkdirSync(dir, { recursive: true });
  for (const f of readdirSync(dir)) {
    if (f.endsWith(".ts") && !files.has(f)) rmSync(join(dir, f));
  }
  for (const [f, text] of files) writeFileSync(join(dir, f), text);
}

/**
 * The database `schema:derive` and `schema:drift` were told to read: `--db-url <url>` or
 * `--db-url=<url>`; undefined when no argument is given, which means the local stack. Anything else
 * throws — a `--db-url` with no value, one given twice, any other argument — because an argument
 * that is ignored leaves the command reading the default stack while the caller named another.
 */
export function dbUrlArgument(args: readonly string[], command: string): string | undefined {
  const refuse = (why: string) =>
    new Error(`${command}: ${why} (usage: bun run ${command} [--db-url <url>])`);
  let url: string | undefined;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? "";
    let value: string | undefined;
    if (arg === "--db-url") {
      i += 1;
      value = args[i];
    } else if (arg.startsWith("--db-url=")) {
      value = arg.slice("--db-url=".length);
    } else {
      throw refuse(`unknown argument ${JSON.stringify(arg)}`);
    }
    if (!value || value.startsWith("-")) throw refuse("--db-url needs a value");
    if (url !== undefined) throw refuse("--db-url is given twice");
    url = value;
  }
  return url;
}

/**
 * What an error says, for the line a command prints when it fails. A host name with more than one
 * address, each refusing the connection (`localhost`: ::1 and 127.0.0.1), is rejected on macOS with
 * an AggregateError whose own message is empty: its causes are then the message. On Linux the same
 * refusal arrived as a plain Error with its message (both measured on postgres 3.4.9 under bun
 * 1.4.2, arm64). An error with no message and no cause is named by its class, and by its code when
 * it has one; a thrown value that is not an Error is printed as a string.
 */
export function errorText(e: unknown): string {
  if (!(e instanceof Error)) return String(e);
  if (e.message !== "") return e.message;
  if (e instanceof AggregateError && e.errors.length > 0) return e.errors.map(errorText).join("; ");
  return "code" in e && typeof e.code === "string" ? `${e.name} ${e.code}` : e.name;
}

if (import.meta.main) {
  try {
    const url = dbUrlArgument(process.argv.slice(2), "schema:derive") ?? localDbUrl();
    const files = await deriveSchema({ url });
    writeDerived(SCHEMA_DIR, files);
    for (const f of files.keys())
      console.log(`schema:derive: ${relative(REPO_ROOT, join(SCHEMA_DIR, f))}`);
  } catch (e) {
    console.error(errorText(e));
    process.exit(1);
  }
}
