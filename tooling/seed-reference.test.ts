import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import type { Db } from "@sumdoor/db/queries/db";
import { deriveOwnerDatabaseUrl, openOwnerTestDb, type OwnerTestDb } from "@sumdoor/db/test/owner";
import { sql } from "drizzle-orm";
import { z } from "zod";

import {
  generate,
  type Generated,
  type Json,
  MARKETS_DIR,
  MIGRATIONS_DIR,
  newestSeedMigration,
  nextVersion,
  readReference,
  REFERENCE_DIR,
  REFERENCE_SOURCES,
  type ReferenceSource,
  seedDrift,
  type SeedIdentity,
  writeSeed,
} from "./seed-reference";

const ROOT = resolve(import.meta.dir, "..");
const IDENTITY: SeedIdentity = { slug: "zz", block: "B10/S2", band: "30–32", lane: "b" };
const NOW = new Date("2099-01-02T03:04:05Z");

const scratches: string[] = [];
function scratchRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "sumdoor-seed-reference-"));
  scratches.push(root);
  for (const path of [
    REFERENCE_DIR,
    MARKETS_DIR,
    MIGRATIONS_DIR,
    "packages/categories/fixtures",
    "packages/i18n/locales.json",
  ]) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    cpSync(join(ROOT, path), join(root, path), { recursive: true });
  }
  return root;
}
afterAll(() => {
  for (const root of scratches) rmSync(root, { recursive: true, force: true });
});

function edit(root: string, path: string, from: string, to: string): void {
  const file = join(root, path);
  const before = readFileSync(file, "utf8");
  if (!before.includes(from)) throw new Error(`planted: ${path} does not hold ${from}`);
  writeFileSync(
    file,
    before.replace(from, () => to),
  );
}

function mustGenerate(
  root: string,
  sources?: readonly ReferenceSource[],
): Extract<Generated, { ok: true }> {
  const generated = generate(readReference(root), sources);
  if (!generated.ok) throw new Error(generated.problems.join("\n"));
  return generated;
}

const committed = mustGenerate(ROOT);
const allStatements = [...committed.files.values()].flat();

const ZZ_CATEGORY = `
- key: zz-fixture
  parent: taxes
  labels: { en-GB: "ZZ fixture" }
  flow_type_default: essential_regular
`;

describe("the committed seed files", () => {
  test("[control:B10-S2-SEED-DRIFT] equal what the reference files generate, and so does the newest seed migration", () => {
    expect(seedDrift(ROOT, committed.files)).toEqual([]);
  });

  test("hold one file per profiled country and one for the rows of no single country", () => {
    expect([...committed.files.keys()]).toEqual(
      ["_global", "ca", "de", "es", "fr", "gb", "ie", "it", "nl", "us"].map((n) => `${n}.sql`),
    );
  });

  test("hold inserts only, each with its update on a changed row", () => {
    for (const statement of allStatements) {
      expect(statement).toMatch(/^insert into public\.[a-z_]+ \(/);
      expect(statement).toMatch(
        /\non conflict \([a-z_, ]+\)(?: where space_id is null)? do update/,
      );
      expect(statement.match(/;\n|;$/g)).toHaveLength(1);
    }
    expect(allStatements.join("\n")).not.toMatch(/\b(?:delete from|drop|alter|create|truncate)\b/i);
  });

  test("[control:B10-S2-VERIFIED-ONLY] name the records that generate no row", () => {
    expect(committed.skipped).toEqual(["categories.yaml: comunidad", "tax_rules.yaml: gb.jisa"]);
    expect(allStatements.join("\n")).not.toMatch(/comunidad|gb\.jisa/);
  });

  test("take an unverified wrapper and rule that have no source yet, and give them no row", () => {
    const input = readReference(ROOT);
    const added = (file: string, record: string) =>
      `${input.texts.get(file) ?? ""}\n${record}\n  verified: false\n  note: "No source read yet."\n`;
    const texts = new Map(input.texts)
      .set("account_wrappers.yaml", added("account_wrappers.yaml", "- code: ie.prsa"))
      .set("tax_rules.yaml", added("tax_rules.yaml", "- code: ie.prsa\n  kind: allowance"));
    const generated = generate({ ...input, texts });
    expect(generated).toMatchObject({ ok: true, files: committed.files });
    expect(generated.ok ? generated.skipped : []).toEqual([
      "categories.yaml: comunidad",
      "account_wrappers.yaml: ie.prsa",
      "tax_rules.yaml: gb.jisa",
      "tax_rules.yaml: ie.prsa",
    ]);
  });
});

describe("[control:B10-S2-SEED-DRIFT-RED] drift between the reference files and the generated SQL", () => {
  test("planted: a reference file changed without regenerating reds both outputs", () => {
    const root = scratchRoot();
    const newest = newestSeedMigration(readdirSync(join(root, MIGRATIONS_DIR)));
    edit(root, `${REFERENCE_DIR}/categories.yaml`, "Council tax", "Council Tax");
    expect(seedDrift(root, mustGenerate(root).files)).toEqual([
      "_global.sql: is not what the reference files generate",
      `${newest}: the newest seed migration is not what the reference files generate`,
    ]);
  });

  test("planted: a newest seed migration with the slug of a data PR is green in sync and reds on drift", () => {
    const root = scratchRoot();
    edit(root, `${REFERENCE_DIR}/categories.yaml`, "Council tax", "Council Tax");
    const { files } = mustGenerate(root);
    const migration = "20990102032000_seed_markets_ie.sql";
    expect(writeSeed(root, files, { ...IDENTITY, slug: "markets_ie" }, NOW)).toEqual({
      kind: "written",
      migration,
    });
    expect(seedDrift(root, files)).toEqual([]);
    edit(root, `${REFERENCE_DIR}/categories.yaml`, "Council Tax", "Council TAX");
    expect(seedDrift(root, mustGenerate(root).files)).toEqual([
      "_global.sql: is not what the reference files generate",
      `${migration}: the newest seed migration is not what the reference files generate`,
    ]);
  });

  test("planted: a seed file changed by hand, one missing and one nothing generates red", () => {
    const root = scratchRoot();
    edit(root, `${MARKETS_DIR}/gb.sql`, "2000000", "2000001");
    rmSync(join(root, MARKETS_DIR, "us.sql"));
    writeFileSync(join(root, MARKETS_DIR, "zz.sql"), "select 1;\n");
    expect(seedDrift(root, committed.files)).toEqual([
      "zz.sql: nothing generates it",
      "gb.sql: is not what the reference files generate",
      "us.sql: is not written",
    ]);
  });

  test("planted: a seed migration changed by hand reds", () => {
    const root = scratchRoot();
    const newest = newestSeedMigration(readdirSync(join(root, MIGRATIONS_DIR))) ?? "";
    edit(root, `${MIGRATIONS_DIR}/${newest}`, "2000000", "2000001");
    const red = [`${newest}: the newest seed migration is not what the reference files generate`];
    expect(seedDrift(root, committed.files)).toEqual(red);
    edit(root, `${MIGRATIONS_DIR}/${newest}`, "2000001", "2000000");
    expect(seedDrift(root, committed.files)).toEqual([]);
    edit(root, `${MIGRATIONS_DIR}/${newest}`, "\n\n", "\n-- edited\n\n");
    expect(seedDrift(root, committed.files)).toEqual(red);
  });

  test("planted: regenerated seed files with no new seed migration red", () => {
    const root = scratchRoot();
    edit(root, `${REFERENCE_DIR}/categories.yaml`, "Council tax", "Council Tax");
    const { files } = mustGenerate(root);
    const before = readdirSync(join(root, MIGRATIONS_DIR));
    const { migration } = { migration: "", ...writeSeed(root, files, IDENTITY, NOW) };
    expect(seedDrift(root, files)).toEqual([]);
    rmSync(join(root, MIGRATIONS_DIR, migration));
    expect(readdirSync(join(root, MIGRATIONS_DIR))).toEqual(before);
    expect(seedDrift(root, files)).toEqual([expect.stringContaining("the newest seed migration")]);
  });
});

describe("writeSeed", () => {
  test("writes one migration for changed rows, and only drops a stray seed file on the next run", () => {
    const root = scratchRoot();
    edit(root, `${REFERENCE_DIR}/categories.yaml`, "Council tax", "Council Tax");
    const { files } = mustGenerate(root);
    const migration = "20990102032000_seed_zz.sql";
    expect(writeSeed(root, files, IDENTITY, NOW)).toEqual({ kind: "written", migration });
    expect(readFileSync(join(root, MIGRATIONS_DIR, migration), "utf8").split("\n", 3)).toEqual([
      "-- stack lane: b",
      "-- Context: Enrichment · Platform · Block: B10/S2 · Band: 30–32",
      "",
    ]);
    writeFileSync(join(root, MARKETS_DIR, "zz.sql"), "select 1;\n");
    expect(writeSeed(root, files, IDENTITY, NOW)).toEqual({ kind: "unchanged", migration });
    expect(seedDrift(root, files)).toEqual([]);
  });

  test("writes nothing for changed rows when no lane, Block and band are given", () => {
    const root = scratchRoot();
    edit(root, `${REFERENCE_DIR}/categories.yaml`, "Council tax", "Council Tax");
    const seed = () => readFileSync(join(root, MARKETS_DIR, "_global.sql"), "utf8");
    const before = seed();
    expect(writeSeed(root, mustGenerate(root).files, undefined, NOW)).toEqual({
      kind: "identity_needed",
    });
    expect(seed()).toBe(before);
  });

  test("writes the rows of a reference file that is none of the five to both outputs", () => {
    const root = scratchRoot();
    writeFileSync(join(root, REFERENCE_DIR, "zz_rates.yaml"), "- { kind: zz-rate }\n");
    const other: ReferenceSource = {
      file: "zz_rates.yaml",
      read: ({ texts }) => {
        const rows = z
          .array(z.object({ kind: z.string() }))
          .parse(Bun.YAML.parse(texts.get("zz_rates.yaml") ?? ""));
        return {
          parts: [
            {
              scope: "JP",
              tables: [
                {
                  table: "account_kind_labels",
                  columns: { country_code: "text", kind: "text", labels: "jsonb" },
                  key: ["country_code", "kind"],
                  rows: rows.map(({ kind }) => ({ country_code: "JP", kind, labels: {} })),
                },
              ],
            },
          ],
          skipped: [],
          problems: [],
        };
      },
    };
    const { files } = mustGenerate(root, [...REFERENCE_SOURCES, other]);
    const { migration } = { migration: "", ...writeSeed(root, files, IDENTITY, NOW) };
    const row = "('JP', 'zz-rate', '{}')";
    expect(readFileSync(join(root, MARKETS_DIR, "jp.sql"), "utf8")).toContain(row);
    expect(readFileSync(join(root, MIGRATIONS_DIR, migration), "utf8")).toContain(row);
  });

  test("takes the first free minute of the lane's decade above every migration", () => {
    expect(nextVersion("b", NOW, [])).toBe("20990102032000");
    expect(nextVersion("ops", NOW, [])).toBe("20990102030000");
    expect(nextVersion("b", NOW, ["20990102032000_other.sql"])).toBe("20990102032100");
    expect(nextVersion("b", NOW, ["20990102032500_table.sql"])).toBe("20990102032600");
    expect(nextVersion("b", NOW, ["20990102033500_seed_x.sql"])).toBe("20990102042000");
  });
});

describe("[control:B10-S2-REFERENCE-REFUSED] what the generator refuses", () => {
  const CATEGORIES = "categories.yaml";
  const WRAPPERS = "account_wrappers.yaml";
  const PROFILES = "country_profiles.yaml";
  const RULES = "tax_rules.yaml";
  const MAP = "provider_category_map.csv";
  const COUNCIL = 'labels: { en-GB: "Council tax" }';
  const CASH_ISA = 'labels: { en-GB: "Cash ISA" }';
  const CHECKING = 'checking: { en-GB: "Checking account" }';

  const refusals: [name: string, file: string, from: string, to: string, problem: string][] = [
    [
      "a Category that states neither a default band nor that it has none",
      CATEGORIES,
      "  flow_type_default: none\n",
      "",
      "flow_type_default",
    ],
    [
      "a Category default that no outflow takes",
      CATEGORIES,
      "flow_type_default: none",
      "flow_type_default: transfer",
      "flow_type_default",
    ],
    [
      "a Category with a chosen colour",
      CATEGORIES,
      COUNCIL,
      `${COUNCIL}\n  colour: chart-1`,
      "council-tax",
    ],
    ["a Category name under no source locale", CATEGORIES, COUNCIL, "labels: {}", "under en-GB"],
    [
      "a Category name under a locale that is not listed",
      CATEGORIES,
      COUNCIL,
      'labels: { en-GB: "Council tax", xx-XX: "x" }',
      "not one of en-GB",
    ],
    ["a wrapper name under no source locale", WRAPPERS, CASH_ISA, "labels: {}", "under en-GB"],
    [
      "a wrapper name under a locale that is not listed",
      WRAPPERS,
      CASH_ISA,
      'labels: { en-GB: "Cash ISA", xx-XX: "x" }',
      "not one of en-GB",
    ],
    ["an Account kind name under no source locale", PROFILES, CHECKING, "checking: {}", "en-GB"],
    [
      "an Account kind name under a locale that is not listed",
      PROFILES,
      CHECKING,
      'checking: { en-GB: "Checking account", xx-XX: "x" }',
      "not one of en-GB",
    ],
    [
      "an Account kind that is not one of the thirteen",
      PROFILES,
      CHECKING,
      'isa: { en-GB: "ISA" }',
      "account_kinds",
    ],
    [
      "a locale that is not canonical",
      PROFILES,
      "locale_default: en-US",
      "locale_default: en-us",
      "BCP 47",
    ],
    [
      "a time zone that Intl does not know",
      PROFILES,
      "America/New_York",
      "America/Newer_York",
      "time zone",
    ],
    [
      "a date format in a profile",
      PROFILES,
      "locale_default: en-US",
      "locale_default: en-US\n    date_format: M/d/yy",
      "date_format",
    ],
    [
      "a subdivision that replaces an unknown Category",
      PROFILES,
      "council-tax: domestic-rates",
      "council-tax: zz-rates",
      "zz-rates",
    ],
    [
      "a hint that names a day",
      CATEGORIES,
      'cadence_hint: { months: ["06", "12"] }',
      'cadence_hint: { months: ["06", "12"], day: 16 }',
      "cadence_hint",
    ],
    [
      "a parent that generates no row",
      CATEGORIES,
      "parent: housing",
      "parent: comunidad",
      "unknown_parent",
    ],
    [
      "a Category key used twice",
      CATEGORIES,
      "- key: domestic-rates",
      "- key: council-tax",
      "duplicate_slug",
    ],
    [
      "an unverified record with no note",
      RULES,
      '  note: "The source states the amount and the tax year, and not that the limit is separate from the adult ISA limit."\n',
      "",
      "note",
    ],
    [
      "a pension wrapper that does not say how growth is taxed",
      WRAPPERS,
      "tax: { in: pre_tax, growth: deferred, out: taxable }",
      "tax: { in: pre_tax }",
      "tax.growth",
    ],
    [
      "an investment wrapper that does not say how growth is taxed",
      WRAPPERS,
      'tax: { growth: exempt }\n  tax_source: https://www.gov.uk/individual-savings-accounts/how-isas-work\n  allowance_group: gb.isa\n  provider_subtypes: { plaid: ["isa"] }',
      'tax: {}\n  tax_source: https://www.gov.uk/individual-savings-accounts/how-isas-work\n  allowance_group: gb.isa\n  provider_subtypes: { plaid: ["isa"] }',
      "tax.growth",
    ],
    [
      "a wrapper with no source",
      WRAPPERS,
      "  tax_source: https://www.service-public.gouv.fr/particuliers/vosdroits/F2365\n",
      "",
      "tax_source",
    ],
    [
      "a wrapper code outside its country",
      WRAPPERS,
      "code: gb.sipp\n  country: GB",
      "code: gb.sipp\n  country: US",
      "does not start with its country",
    ],
    [
      "a net worth group that is no Account kind",
      WRAPPERS,
      "net_worth_group: cash",
      "net_worth_group: isa",
      "net_worth_group",
    ],
    [
      "a rule group outside its country",
      RULES,
      "code: gb.isa\n  country: GB",
      "code: gb.isa\n  country: US",
      "does not start with its country",
    ],
    [
      "a rule group that no wrapper of the country carries",
      RULES,
      "code: ca.tfsa\n  country: CA\n  kind: allowance\n  group: ca.tfsa",
      "code: ca.fhsa\n  country: CA\n  kind: allowance\n  group: ca.fhsa",
      "allowance_group of no CA wrapper",
    ],
    [
      "a rule code outside its group",
      RULES,
      "- code: gb.isa.lifetime",
      "- code: gb.lisa",
      "neither its group nor under it",
    ],
    [
      "a rule with no source",
      RULES,
      "  source_url: https://www.irs.gov/publications/p590a\n",
      "",
      "source_url",
    ],
    [
      "a verified record with a note",
      RULES,
      "  attribution: return_due_date_excl_extensions\n",
      "  attribution: return_due_date_excl_extensions\n  note: x\n",
      "note",
    ],
    [
      "a sub-limit over a wrapper outside the group",
      RULES,
      'wrapper_codes: ["gb.isa.lifetime"]',
      'wrapper_codes: ["gb.sipp"]',
      "gb.sipp is not a wrapper of gb.isa",
    ],
    [
      "a rule condition with an unknown key",
      RULES,
      "condition: { age_lt: 50 }",
      "condition: { age_max: 50 }",
      "age_max",
    ],
    [
      "an allowance with no currency",
      RULES,
      "  currency: GBP\n",
      "",
      "an allowance states limit_minor and currency",
    ],
    [
      "a Plaid code that is not in the code list",
      MAP,
      "plaid_pfc_v2,OTHER_OTHER",
      "plaid_pfc_v2,ZZ_OTHER",
      "ZZ_OTHER is not in the plaid_pfc_v2 code list",
    ],
    [
      "a Salt Edge code that is not in the code list",
      MAP,
      "saltedge_v6,uncategorized",
      "saltedge_v6,zz.other",
      "zz.other is not in the saltedge_v6 code list",
    ],
    [
      "an exact map to a country commitment",
      MAP,
      "mcc,9311,*,taxes,parent_only",
      "mcc,9311,GB,council-tax,exact",
      "a country commitment",
    ],
    [
      "a map to a country commitment that calls itself a parent",
      MAP,
      "mcc,9311,*,taxes,parent_only",
      "mcc,9311,GB,council-tax,parent_only",
      "a country commitment",
    ],
    [
      "a code mapped twice for one market",
      MAP,
      "mcc,8351,*,childcare,exact",
      "mcc,9311,*,childcare,exact",
      "two records have this key",
    ],
    [
      "a map to a Category that is not in the tree",
      MAP,
      "mcc,8351,*,childcare",
      "mcc,8351,*,zz-care",
      "zz-care is not a Category",
    ],
  ];
  test.each(refusals)("%s", (_name, file, from, to, problem) => {
    const input = readReference(ROOT);
    const text = input.texts.get(file) ?? "";
    expect(text).toContain(from);
    const planted = { ...input, texts: new Map(input.texts).set(file, text.replace(from, to)) };
    const generated = generate(planted);
    expect(generated).toMatchObject({ ok: false });
    expect(generated.ok ? [] : generated.problems.join("\n")).toContain(problem);
  });

  test("a file that is missing or is not YAML", () => {
    const input = readReference(ROOT);
    const without = new Map(input.texts);
    without.delete(RULES);
    without.set(WRAPPERS, "- { code: ");
    const generated = generate({ ...input, texts: without });
    expect(generated.ok ? [] : generated.problems).toEqual(
      expect.arrayContaining([
        "tax_rules.yaml: is missing",
        expect.stringMatching(/^account_wrappers\.yaml: is not readable/),
      ]),
    );
  });
});

type Row = Readonly<Record<string, Json>>;
const TABLES = [
  "categories",
  "category_mappings",
  "country_profiles",
  "account_kind_labels",
  "account_wrappers",
  "tax_rules",
] as const;
type Table = (typeof TABLES)[number];

const rowSchema = z.object({
  place: z.string(),
  row: z.record(z.string(), z.json()),
});

const sorted = (rows: readonly Row[], key: readonly string[]): Row[] => {
  const name = (row: Row) => key.map((column) => String(row[column])).join("|");
  return [...rows].sort((a, b) => (name(a) < name(b) ? -1 : 1));
};

function expectedRows(table: Table): { rows: Row[]; key: readonly string[] } {
  const parts = committed.parts.flatMap(({ tables }) => tables).filter((t) => t.table === table);
  const key = parts[0]?.key ?? [];
  const unset: Row = table === "categories" ? { name: null, colour: null } : {};
  return {
    rows: sorted(
      parts.flatMap(({ rows }) => rows).map((row) => ({ ...row, ...unset })),
      key,
    ),
    key,
  };
}

async function globalRows(tx: Db, table: Table): Promise<z.infer<typeof rowSchema>[]> {
  const name = sql.identifier(table);
  const scope = table === "categories" ? sql`where t.space_id is null` : sql``;
  const rows = await tx.execute(
    sql`select t.ctid::text || ' ' || t.xmin::text as place, to_jsonb(t) as row
        from public.${name} t ${scope} order by t.ctid`,
  );
  return z.array(rowSchema).parse([...rows]);
}

const snapshot = (tx: Db) => Promise.all(TABLES.map((table) => globalRows(tx, table)));

async function load(tx: Db, statements: readonly string[]): Promise<void> {
  for (const statement of statements) await tx.execute(sql.raw(statement));
}

const DATABASE = new URL(deriveOwnerDatabaseUrl());

describe(`the seeded rows of the database at ${DATABASE.host}`, () => {
  let owner: OwnerTestDb;
  let spaceId: string;

  beforeAll(async () => {
    owner = await openOwnerTestDb();
    spaceId = (await owner.seededPersonas()).owner.spaceId;
  });
  afterAll(async () => {
    await owner?.close();
  });

  const spaceCategories = async (tx: Db): Promise<unknown[]> => [
    ...(await tx.execute(
      sql`select to_jsonb(c) as row from public.categories c where c.space_id = ${spaceId} order by c.id`,
    )),
  ];

  test.each([...TABLES])(
    "[control:B10-S2-SEED-ROWS] %s holds exactly the global rows the files generate",
    async (table) => {
      const { rows, key } = expectedRows(table);
      const actual = await owner.withRolledBackTransaction(async (tx) => {
        const slugs = new Map(
          (await globalRows(tx, "categories")).map(({ row }) => [row.id, row.slug ?? null]),
        );
        return (await globalRows(tx, table)).map(({ row }) => {
          const { id: _id, space_id: _space, ...rest } = row;
          for (const column of ["parent_id", "category_id"]) {
            if (typeof rest[column] === "string")
              rest[column] = slugs.get(rest[column]) ?? "unknown";
          }
          return rest;
        });
      });
      expect(rows.length).toBeGreaterThan(0);
      expect(sorted(actual, key)).toEqual(rows);
    },
  );

  test("[control:B10-S2-SEED-REPLAY] a load changes no row, twice, beside Space Categories with the slugs of seeded ones", async () => {
    await owner.withRolledBackTransaction(async (tx) => {
      await tx.execute(sql`insert into public.categories (space_id, parent_id, name) values
        (${spaceId}, null, 'Taxes'),
        (${spaceId}, (select id from public.categories where space_id is null and slug = 'taxes'), 'Council tax')`);
      const own = await spaceCategories(tx);
      expect(own).toEqual(
        expect.arrayContaining([
          { row: expect.objectContaining({ slug: "taxes" }) },
          { row: expect.objectContaining({ slug: "council-tax" }) },
        ]),
      );
      const before = await snapshot(tx);
      await load(tx, allStatements);
      expect(await snapshot(tx)).toEqual(before);
      await load(tx, allStatements);
      expect(await snapshot(tx)).toEqual(before);
      expect(await spaceCategories(tx)).toEqual(own);
    });
  });

  test("a load restores a changed row in place", async () => {
    await owner.withRolledBackTransaction(async (tx) => {
      const idOf = async () => [
        ...(await tx.execute(
          sql`select id, icon, parent_id is null as top from public.categories where space_id is null and slug = 'rent'`,
        )),
      ];
      const before = await idOf();
      await tx.execute(
        sql`update public.categories set icon = 'zz', parent_id = null where space_id is null and slug = 'rent'`,
      );
      await load(tx, allStatements);
      expect(await idOf()).toEqual(before);
    });
  });

  test("a new record lands as one global row beside a Space Category that holds its key", async () => {
    const root = scratchRoot();
    const file = join(root, REFERENCE_DIR, "categories.yaml");
    writeFileSync(file, readFileSync(file, "utf8") + ZZ_CATEGORY);
    const statements = [...mustGenerate(root).files.values()].flat();
    await owner.withRolledBackTransaction(async (tx) => {
      await tx.execute(
        sql`insert into public.categories (space_id, name) values (${spaceId}, 'ZZ fixture')`,
      );
      const own = await spaceCategories(tx);
      const before = await globalRows(tx, "categories");
      await load(tx, statements);
      const after = await globalRows(tx, "categories");
      const places = new Set(before.map(({ place }) => place));
      expect(after.filter(({ place }) => !places.has(place)).map(({ row }) => row.slug)).toEqual([
        "zz-fixture",
      ]);
      expect(after).toHaveLength(before.length + 1);
      expect(await spaceCategories(tx)).toEqual(own);
    });
  });
});
