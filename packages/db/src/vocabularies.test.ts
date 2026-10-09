// vocabularies.ts against the SQL CHECK constraints it mirrors (programme §3 rule 2): every registered
// tuple equals the values its columns' CHECKs allow, and every CHECK that lists values for a column
// in `public` or `private` has a registered tuple — so a value added on one side only is red.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type postgres from "postgres";
import { connect } from "./test/database";
import { VOCABULARY_COLUMNS, type VocabularyColumn } from "./vocabularies";

type Constraint = { schema: string; table: string; name: string; definition: string };

const LITERAL = /'((?:[^']|'')*)'::[a-z ]+(?:\[\])?/g;
// The shapes a value list takes in pg_get_constraintdef: `col = ANY (ARRAY[…])`, `col <@ ARRAY[…]`
// and `col = '…'::type`.
const LISTS = [/\b(\w+) = ANY \(ARRAY\[([^\]]*)\]\)/g, /\b(\w+) <@ ARRAY\[([^\]]*)\]/g];
const SINGLE = /\b(\w+) = ('(?:[^']|'')*'::[a-z ]+)/g;

const literals = (text: string) =>
  [...text.matchAll(LITERAL)].map((m) => (m[1] ?? "").replace(/''/g, "'"));

/** The values each column's CHECKs name, keyed `schema.table.column`. */
function checkedValues(constraints: Constraint[]): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const c of constraints) {
    for (const pattern of [...LISTS, SINGLE]) {
      for (const m of c.definition.matchAll(pattern)) {
        const key = `${c.schema}.${c.table}.${m[1]}`;
        const values = out.get(key) ?? new Set<string>();
        for (const v of literals(m[2] ?? "")) values.add(v);
        out.set(key, values);
      }
    }
  }
  return out;
}

/** Every disagreement between the registered tuples and the CHECKs; [] when they agree. */
function vocabularyDrift(
  constraints: Constraint[],
  registry: ReadonlyMap<string, readonly string[]>,
): string[] {
  const checked = checkedValues(constraints);
  const out: string[] = [];
  for (const [column, values] of [...checked].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const tuple = registry.get(column);
    if (!tuple) {
      out.push(
        `${column}: a CHECK lists [${[...values].join(", ")}] but vocabularies.ts registers no tuple`,
      );
    } else {
      for (const v of values) {
        if (!tuple.includes(v)) out.push(`${column}: the CHECK allows "${v}", the tuple does not`);
      }
    }
  }
  for (const [column, tuple] of registry) {
    const values = checked.get(column);
    if (!values) {
      out.push(`${column}: vocabularies.ts registers a tuple but no CHECK lists its values`);
      continue;
    }
    for (const v of tuple) {
      if (!values.has(v)) out.push(`${column}: the tuple has "${v}", the CHECK does not allow it`);
    }
  }
  return out;
}

let sql: postgres.Sql;
let constraints: Constraint[];

beforeAll(async () => {
  sql = await connect();
  constraints = await sql<Constraint[]>`
    select n.nspname as schema, c.relname as table, con.conname as name,
           pg_get_constraintdef(con.oid) as definition
    from pg_constraint con
    join pg_class c on c.oid = con.conrelid
    join pg_namespace n on n.oid = c.relnamespace
    where con.contype = 'c' and n.nspname in ('public', 'private')
    order by 1, 2, 3
  `;
});

afterAll(async () => {
  await sql?.end({ timeout: 5 });
});

describe("vocabularies.ts and the CHECKs agree", () => {
  test("every registered tuple equals its columns' CHECK values, and every value list is registered", () => {
    expect(vocabularyDrift(constraints, VOCABULARY_COLUMNS)).toEqual([]);
  });

  test("the v0 vocabularies are registered (positive control: the walk sees them)", () => {
    const checked = checkedValues(constraints);
    expect([...(checked.get("public.spaces.plan") ?? [])]).toEqual([
      "beta",
      "trial",
      "core",
      "connected",
      "comp",
      "lapsed",
    ]);
    for (const column of VOCABULARY_COLUMNS.keys()) expect(checked.has(column)).toBe(true);
  });
});

describe("planted controls", () => {
  const plan = (values: string[]): Constraint => ({
    schema: "public",
    table: "spaces",
    name: "spaces_plan_check",
    definition: `CHECK ((plan = ANY (ARRAY[${values.map((v) => `'${v}'::text`).join(", ")}])))`,
  });
  const registry = new Map<VocabularyColumn, readonly string[]>([
    ["public.spaces.plan", ["beta", "trial"]],
  ]);

  test("a value added to the CHECK only is red", () => {
    expect(vocabularyDrift([plan(["beta", "trial", "gold"])], registry)).toEqual([
      'public.spaces.plan: the CHECK allows "gold", the tuple does not',
    ]);
  });

  test("a value added to the tuple only is red", () => {
    expect(vocabularyDrift([plan(["beta"])], registry)).toEqual([
      'public.spaces.plan: the tuple has "trial", the CHECK does not allow it',
    ]);
  });

  test("a value list on an unregistered column is red, in each of the three shapes", () => {
    const planted: Constraint[] = [
      {
        schema: "public",
        table: "t",
        name: "a",
        definition: "CHECK ((kind = ANY (ARRAY['x'::text, 'y'::text])))",
      },
      { schema: "public", table: "t", name: "b", definition: "CHECK ((tags <@ ARRAY['p'::text]))" },
      { schema: "private", table: "u", name: "c", definition: "CHECK ((method = 'S256'::text))" },
    ];
    expect(vocabularyDrift(planted, new Map())).toEqual([
      "private.u.method: a CHECK lists [S256] but vocabularies.ts registers no tuple",
      "public.t.kind: a CHECK lists [x, y] but vocabularies.ts registers no tuple",
      "public.t.tags: a CHECK lists [p] but vocabularies.ts registers no tuple",
    ]);
  });

  test("a CHECK that compares with <> or ~ lists no values", () => {
    const planted: Constraint[] = [
      {
        schema: "public",
        table: "t",
        name: "a",
        definition: "CHECK ((base_currency <> 'XXX'::bpchar))",
      },
      {
        schema: "public",
        table: "t",
        name: "b",
        definition: "CHECK ((code ~ '^[A-Z]{3}$'::text))",
      },
    ];
    expect(vocabularyDrift(planted, new Map())).toEqual([]);
  });
});
