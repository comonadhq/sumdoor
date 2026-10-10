// vocabularies.ts against the SQL CHECK constraints it mirrors (programme §3 rule 2): every registered
// tuple equals the values its columns' CHECKs allow, in the CHECK's order, and every CHECK that lists
// values for a column in `public` or `private` has a registered tuple — so a value added on one side
// only is red. The file itself: one block-comment section per lane, in the order programme §3 rule 5
// gives them, and a column registered once.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

type Checked = { values: Set<string>; lists: string[][] };

/**
 * What each column's CHECKs name, keyed `schema.table.column`: every value, and each list as written
 * (`= ANY (ARRAY[…])`, `<@ ARRAY[…]`), whose order a tuple follows. A single `col = '…'` adds its
 * value and no order of its own: it may be the whole vocabulary (`code_challenge_method = 'S256'`) or
 * one arm of a rule about another column (`client_metadata_url is null or registration_kind = 'cimd'`).
 */
function checkedValues(constraints: Constraint[]): Map<string, Checked> {
  const out = new Map<string, Checked>();
  const at = (key: string) => {
    const entry = out.get(key) ?? { values: new Set<string>(), lists: [] };
    out.set(key, entry);
    return entry;
  };
  for (const c of constraints) {
    for (const pattern of LISTS) {
      for (const m of c.definition.matchAll(pattern)) {
        const entry = at(`${c.schema}.${c.table}.${m[1]}`);
        const list = literals(m[2] ?? "");
        entry.lists.push(list);
        for (const v of list) entry.values.add(v);
      }
    }
    for (const m of c.definition.matchAll(SINGLE)) {
      const entry = at(`${c.schema}.${c.table}.${m[1]}`);
      for (const v of literals(m[2] ?? "")) entry.values.add(v);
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
  for (const [column, { values }] of [...checked].sort(([a], [b]) => (a < b ? -1 : 1))) {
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
    const entry = checked.get(column);
    if (!entry) {
      out.push(`${column}: vocabularies.ts registers a tuple but no CHECK lists its values`);
      continue;
    }
    for (const v of tuple) {
      if (!entry.values.has(v)) {
        out.push(`${column}: the tuple has "${v}", the CHECK does not allow it`);
      }
    }
    for (const list of entry.lists) {
      const inTupleOrder = tuple.filter((v) => list.includes(v));
      if (inTupleOrder.length === list.length && inTupleOrder.join("\n") !== list.join("\n")) {
        out.push(
          `${column}: the tuple's order [${inTupleOrder.join(", ")}] is not the CHECK's [${list.join(", ")}]`,
        );
      }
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
    expect([...(checked.get("public.spaces.plan")?.values ?? [])]).toEqual([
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

  test("the same values in another order are red", () => {
    expect(vocabularyDrift([plan(["trial", "beta"])], registry)).toEqual([
      "public.spaces.plan: the tuple's order [beta, trial] is not the CHECK's [trial, beta]",
    ]);
    expect(vocabularyDrift([plan(["beta", "trial"])], registry)).toEqual([]);
  });

  test("a single-value comparison on a listed column adds no order of its own", () => {
    // oauth_clients: `registration_kind in (…)` beside `… or registration_kind = 'cimd'`, whose
    // constraint sorts first by name.
    const planted: Constraint[] = [
      {
        schema: "private",
        table: "c",
        name: "a_rule_about_another_column",
        definition: "CHECK (((url IS NULL) OR (kind = 'cimd'::text)))",
      },
      {
        schema: "private",
        table: "c",
        name: "kind_check",
        definition: "CHECK ((kind = ANY (ARRAY['dcr'::text, 'cimd'::text, 'static'::text])))",
      },
    ];
    expect(
      vocabularyDrift(planted, new Map([["private.c.kind", ["dcr", "cimd", "static"]]])),
    ).toEqual([]);
    expect(
      vocabularyDrift(planted, new Map([["private.c.kind", ["cimd", "dcr", "static"]]])),
    ).toEqual([
      "private.c.kind: the tuple's order [cimd, dcr, static] is not the CHECK's [dcr, cimd, static]",
    ]);
  });

  test("a tuple registered on a column with no value-listing CHECK is red", () => {
    expect(vocabularyDrift([], registry)).toEqual([
      "public.spaces.plan: vocabularies.ts registers a tuple but no CHECK lists its values",
    ]);
  });

  test("a value holding a quote, and one typed as an array literal, are read whole", () => {
    const planted: Constraint[] = [
      {
        schema: "public",
        table: "t",
        name: "a",
        definition: "CHECK ((kind = ANY (ARRAY['it''s'::text, 'two words'::character varying])))",
      },
    ];
    expect(vocabularyDrift(planted, new Map([["public.t.kind", ["it's", "two words"]]]))).toEqual(
      [],
    );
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

describe("vocabularies.ts as a file", () => {
  const source = readFileSync(join(import.meta.dir, "vocabularies.ts"), "utf8");

  test("it holds one block-comment section per lane, the spine first (programme §3 rule 5)", () => {
    const sections = [...source.matchAll(/^\/\* ═══ (.+?) ═+ \*\/$/gm)].map((m) => m[1]);
    expect(sections).toEqual([
      "Spine (stack lane ops) — Access · Platform; B01–B06, B34 and spine PRs",
      "Lane A — ledger & rhythm",
      "Lane B — connections & budgets",
      "Lane C — FX, merchants, inbox & agentic",
    ]);
  });

  test("planted: a column registered by two tuples is refused when the module loads", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nech-vocabularies-"));
    try {
      // Both copies are written before either is imported: bun reads a directory's entries once.
      const clean = join(dir, "clean.ts");
      const twice = join(dir, "twice.ts");
      writeFileSync(clean, source);
      writeFileSync(
        twice,
        `${source}\nexport const TWICE = vocabulary(["beta"], "public.spaces.plan");\n`,
      );
      // Positive control: the copy loads as long as nothing is registered twice.
      expect(Object.keys(await import(clean))).toContain("SPACE_PLANS");
      let message = "";
      try {
        await import(twice);
      } catch (e) {
        message = e instanceof Error ? e.message : String(e);
      }
      expect(message).toBe("vocabularies: public.spaces.plan is registered twice");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
