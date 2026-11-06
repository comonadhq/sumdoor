import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { catalogueEditAllowed, checkBoundaries, sharedEditAllowed, sharedLane } from "./boundaries";
import { repositorySources } from "./source";

const contract = readFileSync(
  new URL("../docs/product/domain/context-map.md", import.meta.url),
  "utf8",
);
test("[control:boundary-import] package imports cannot cross into applications", async () => {
  expect(
    (
      await checkBoundaries(
        new Map([["packages/db/src/probe.ts", 'import { x } from "@nech/api";']]),
        contract,
      )
    ).diagnostics,
  ).toEqual(["packages/db/src/probe.ts: packages-never-import-apps: @nech/api"]);
});

test("[control:boundary-classes] import graph rules refuse the guarded crossings", async () => {
  const cases = [
    ["apps/api/src/probe.ts", 'export { x } from "@nech/dashboard";', "api-never-imports-apps"],
    ["apps/dashboard/src/probe.ts", 'const x = import("postgres");', "dashboard-never-imports-db"],
    [
      "apps/dashboard/src/probe.ts",
      'import x from "../../api/src/services/ledger/write";',
      "ui-never-imports-services",
    ],
    ["apps/jobs/src/probe.ts", 'import x from "@nech/db";', "jobs-wrap-services-only"],
    ["apps/api/src/trpc/routers/ledger.ts", 'import x from "postgres";', "routers-are-thin"],
    ["packages/mcp/src/probe.ts", "const x = {inputSchema: {}};", "descriptors-from-registry-only"],
    [
      "apps/api/src/services/ledger/probe.ts",
      'const x = "select * from private.api_keys";',
      "private-schema-only-privileged",
    ],
    [
      "apps/api/src/services/ledger/probe.ts",
      'import x from "../connections/write";',
      "cross-context-via-contracts-only",
    ],
    ["packages/db/src/schema/probe.ts", "const x = Number(amount);", "money-through-minor-units"],
    ["apps/api/src/services/ledger/probe.ts", 'emit("ledger.unknown");', "events-are-catalogued"],
    [
      "apps/api/src/services/ledger/probe.ts",
      "db.insert(currencies);",
      "globals-written-by-platform-or-jobs",
    ],
    [
      "packages/ledger/src/probe.ts",
      'import {readFile} from "node:fs";',
      "pure-packages-have-no-io",
    ],
    [
      "packages/banking/src/probe.ts",
      'import type {Item} from "plaid";',
      "provider-vocabulary-stays-in-adapters",
    ],
  ];
  for (const row of cases) {
    const [path, text, id] = row;
    if (!path || !text || !id) throw new Error("invalid control row");
    const result = await checkBoundaries(new Map([[path, text]]), contract);
    expect(result.diagnostics.some((line) => line.includes(`${id}:`))).toBe(true);
  }
});

test("[control:boundary-positive] accepted imports, read contracts and external UI properties stay valid", async () => {
  const result = await checkBoundaries(
    new Map([
      ["packages/cache/src/probe.ts", "export const value = 1;"],
      ["apps/dashboard/src/probe.tsx", "const control = <Menu.Item />;"],
      ["apps/api/src/services/ledger/probe.ts", 'import x from "../connections/read-contracts";'],
      ["apps/api/src/services/connections/read-contracts.ts", "export const x = 1;"],
      ["packages/banking/src/providers/plaid/probe.ts", 'import type {Item} from "plaid";'],
    ]),
    contract,
  );
  expect(result.diagnostics).toEqual([]);
  expect(result.pending).toContain("jobs-wrap-services-only: guarded layer not built");
  expect(result.pending).toContain("descriptors-from-registry-only: guarded layer not built");
});

test("[control:shared-append] lane sections permit appends but refuse edits and foreign sections", () => {
  const before = "/* ═══ Lane A ═══ */\nconst old = 1;\n/* ═══ Lane B ═══ */\nconst foreign = 2;\n";
  expect([
    sharedEditAllowed(
      before,
      before.replace("/* ═══ Lane B", "const added = 3;\n/* ═══ Lane B"),
      "a",
    ),
    sharedEditAllowed(before, before.replace("old = 1", "old = 4"), "a"),
    sharedEditAllowed(before, before.replace("foreign = 2", "foreign = 4"), "a"),
    sharedEditAllowed(before, before.replace("old = 1", "old = 4"), "spine"),
  ]).toEqual([true, false, false, true]);
});
test("[control:shared-insertion] adding a tuple value preserves every existing line", () => {
  const before = '/* ═══ Lane A ═══ */\nconst values = [\n"one",\n];\n/* ═══ Lane B ═══ */\n';
  expect(sharedEditAllowed(before, before.replace('"one",', '"one",\n"two",'), "a")).toBe(true);
  expect(sharedEditAllowed(before, before.replace('"one",\n', ""), "a")).toBe(false);
});
test("[control:shared-catalogue] catalogue ownership follows lane files and namespace sections", async () => {
  const files = new Map([
    [
      "packages/i18n/src/namespaces.ts",
      '/* ═══ Lane A ═══ */\nexport const ledger = "ledger";\n/* ═══ Lane B ═══ */\nexport const budgets = "budgets";',
    ],
  ]);
  expect(
    await Promise.all([
      catalogueEditAllowed("packages/i18n/messages/en-GB/ui/a.json", "a", files),
      catalogueEditAllowed("packages/i18n/messages/en-GB/ui/b.json", "a", files),
      catalogueEditAllowed("packages/i18n/messages/en-GB/ledger.json", "a", files),
      catalogueEditAllowed("packages/i18n/messages/en-GB/budgets.json", "a", files),
    ]),
  ).toEqual([true, false, true, false]);
});
test("[control:boundary-alias] declared compiler paths cannot hide application imports", async () => {
  const result = await checkBoundaries(
    new Map([
      [
        "packages/db/tsconfig.json",
        '{"compilerOptions":{"paths":{"@api/*":["../../apps/api/src/*"]}}}',
      ],
      ["packages/db/src/probe.ts", 'import {x} from "@api/x";'],
      ["apps/api/src/x.ts", "export const x = 1;"],
    ]),
    contract,
  );
  expect(result.diagnostics).toEqual([
    "packages/db/src/probe.ts: packages-never-import-apps: @api/x",
  ]);
});
test("[control:boundary-authority] routes cannot read private data and Ledger cannot write market globals", async () => {
  const result = await checkBoundaries(
    new Map([
      ["apps/api/src/routes/probe.ts", 'db.execute("select * from private.api_keys");'],
      ["apps/api/src/services/ledger/probe.ts", "db.insert(countryProfiles);"],
    ]),
    contract,
  );
  expect(result.diagnostics).toEqual([
    "apps/api/src/routes/probe.ts: private-schema-only-privileged: private schema access without service authority",
    "apps/api/src/services/ledger/probe.ts: globals-written-by-platform-or-jobs: global write outside Platform or job body",
  ]);
});
test("[control:boundary-dynamic] an unclassified dynamic module cannot pass the import graph", async () => {
  expect(
    (
      await checkBoundaries(
        new Map([["packages/db/src/probe.ts", "const selected = input; await import(selected);"]]),
        contract,
      )
    ).diagnostics,
  ).toEqual(["packages/db/src/probe.ts: import graph: dynamic module source is not static"]);
});
test("[control:boundary-contracts] workspace dependencies, money types and SQL writes obey their owning contracts", async () => {
  const precision = 10;
  const scale = 2;
  const result = await checkBoundaries(
    new Map([
      ["apps/dashboard/src/probe.ts", 'import {load} from "@nech/cache";'],
      [
        "packages/db/src/schema/probe.ts",
        `const amount = numeric("amount", ${JSON.stringify({ precision, scale })});`,
      ],
      [
        "apps/api/src/services/ledger/probe.ts",
        "db.execute(sql`update public.country_profiles set x = 1`);",
      ],
    ]),
    contract,
  );
  expect(result.diagnostics).toEqual([
    "apps/dashboard/src/probe.ts: ui-never-imports-services: @nech/cache",
    "packages/db/src/schema/probe.ts: money-through-minor-units: decimal money type",
    "apps/api/src/services/ledger/probe.ts: globals-written-by-platform-or-jobs: global write outside Platform or job body",
  ]);
});
test("[control:boundary-catalogue] a new contract rule cannot disappear from the gate silently", async () => {
  const extended = contract.replace(
    "## 6. Lane reservations",
    "| `new-contract-rule` | new rule | import graph | active |\n\n## 6. Lane reservations",
  );
  expect((await checkBoundaries(new Map(), extended)).diagnostics).toEqual([
    "context-map: unimplemented boundary rule new-contract-rule",
  ]);
});

test("[control:shared-placement] canonical Session branches use the programme lane and Session crossings", () => {
  const sources = repositorySources();
  expect([
    sharedLane("alex/b07-s1-ledger", sources),
    sharedLane("alex/b09-s7-export", sources),
    sharedLane("alex/b06-s1b-primitives", sources),
    sharedLane("alex/s0-maintenance", sources),
  ]).toEqual(["a", "c", "spine", "spine"]);
});

test("[control:boundary-job-writer] canonical API job bodies write only table-authorized globals", async () => {
  for (const [path, source, allowed] of [
    [
      "apps/api/src/services/fx/jobs/daily.ts",
      'export function run(payload,ctx){return ctx.db.update(fxRates).set({rate:"1.2"});}',
      true,
    ],
    [
      "apps/api/src/services/fx/jobs/daily.ts",
      `export function run(payload,ctx){return ctx.db.execute(sql\`update public.fx_rates set rate = \${payload.rate}\`);}`,
      true,
    ],
    ["apps/api/src/services/fx/jobs/daily.ts", 'db.update(fxRates).set({rate:"1.2"});', false],
    [
      "apps/api/src/services/ledger/write.ts",
      'export function run(payload,ctx){return ctx.db.update(fxRates).set({rate:"1.2"});}',
      false,
    ],
    [
      "apps/api/src/services/enrichment/jobs/daily.ts",
      'export function run(payload,ctx){return ctx.db.update(categories).set({name:"probe"});}',
      false,
    ],
    [
      "apps/api/src/services/enrichment/jobs/daily.ts",
      `export function run(payload,ctx){return ctx.db.execute(sql\`update public.categories set name = \${payload.name}\`);}`,
      false,
    ],
    [
      "apps/api/src/services/fx/jobs/daily.ts",
      'export function run(payload,ctx){ const other={db}; return other.db.update(fxRates).set({rate:"1.2"});}',
      false,
    ],
    [
      "apps/jobs/src/daily.ts",
      'export function run(payload,ctx){return ctx.db.update(fxRates).set({rate:"1.2"});}',
      false,
    ],
  ] as const) {
    const result = await checkBoundaries(new Map([[path, source]]), contract);
    expect(result.diagnostics).toEqual(
      allowed
        ? []
        : [
            `${path}: ${path.startsWith("apps/jobs/") ? "jobs-wrap-services-only: database access in job wrapper" : "globals-written-by-platform-or-jobs: global write outside Platform or job body"}`,
          ],
    );
  }
});

test("[control:boundary-table-origin] local table lookalikes and aliases cannot gain global job authority", async () => {
  const path = "apps/api/src/services/fx/jobs/daily.ts";
  expect(
    (
      await checkBoundaries(
        new Map([
          [
            path,
            "export function run(payload,ctx){const fxRates=categories;return ctx.db.update(fxRates).set({name:payload.name});}",
          ],
        ]),
        contract,
      )
    ).diagnostics,
  ).toEqual([`${path}: globals-written-by-platform-or-jobs: unsupported table origin`]);
  expect(
    (
      await checkBoundaries(
        new Map([
          [
            path,
            'import {categories as fxRates} from "@nech/db"; export function run(payload,ctx){return ctx.db.update(fxRates).set({name:payload.name});}',
          ],
        ]),
        contract,
      )
    ).diagnostics,
  ).toEqual([
    `${path}: globals-written-by-platform-or-jobs: global write outside Platform or job body`,
  ]);
});

test("[control:boundary-category-space] only restricting current-Space Category predicates permit source writes", async () => {
  const path = "apps/api/src/services/enrichment/write.ts";
  for (const [operation, allowed] of [
    [
      "ctx.db.update(categories).set({name}).where(and(eq(categories.id,id),eq(categories.spaceId,ctx.spaceId)))",
      true,
    ],
    ["ctx.db.insert(categories).values({id,spaceId:ctx.spaceId,name})", true],
    [
      `ctx.db.execute(sql\`insert into public.categories (id,space_id,name) values (\${id},\${ctx.spaceId},\${name})\`)`,
      true,
    ],
    ["ctx.db.delete(categories).where(eq(categories.spaceId,ctx.spaceId))", true],
    [
      `ctx.db.execute(sql\`update public.categories set name = \${name} where space_id = \${ctx.spaceId} and id = \${id}\`)`,
      true,
    ],
    [`ctx.db.execute(sql\`delete from public.categories where space_id = \${ctx.spaceId}\`)`, true],
    ["ctx.db.update(categories).set({name})", false],
    ["ctx.db.update(categories).set({name}).where(eq(categories.spaceId,null))", false],
    ["ctx.db.update(categories).set({name}).where(eq(categories.spaceId,id))", false],
    [
      "ctx.db.update(categories).set({name}).where(or(eq(categories.spaceId,ctx.spaceId),eq(categories.id,id)))",
      false,
    ],
    [
      "ctx.db.update(categories).set({spaceId:id}).where(eq(categories.spaceId,ctx.spaceId))",
      false,
    ],
    [
      `ctx.db.execute(sql\`update public.categories set name = \${name} where space_id is null\`)`,
      false,
    ],
    [
      `ctx.db.execute(sql\`update public.categories set name = \${name} where space_id = \${id}\`)`,
      false,
    ],
    [
      `ctx.db.execute(sql\`update public.categories set name = \${name} where space_id = \${ctx.spaceId} or id = \${id}\`)`,
      false,
    ],
  ] as const) {
    const source = `export function rename(ctx,id,name){return ${operation};}`;
    expect((await checkBoundaries(new Map([[path, source]]), contract)).diagnostics).toEqual(
      allowed
        ? []
        : [
            `${path}: globals-written-by-platform-or-jobs: global write outside Platform or job body`,
          ],
    );
  }
  for (const source of [
    "export function rename(ctx,id,name){const other={db,spaceId:id}; return other.db.update(categories).set({name}).where(eq(categories.spaceId,ctx.spaceId));}",
    "export function rename(ctx,id,name){const eq=()=>true; return ctx.db.update(categories).set({name}).where(eq(categories.spaceId,ctx.spaceId));}",
    "export function rename(ctx,id,name){ctx.spaceId=id; return ctx.db.update(categories).set({name}).where(eq(categories.spaceId,ctx.spaceId));}",
  ])
    expect((await checkBoundaries(new Map([[path, source]]), contract)).diagnostics).toEqual([
      `${path}: globals-written-by-platform-or-jobs: global write outside Platform or job body`,
    ]);
  const jobPath = "apps/api/src/services/enrichment/jobs/daily.ts";
  expect(
    (
      await checkBoundaries(
        new Map([
          [
            jobPath,
            "export function run(payload,ctx){return ctx.db.update(categories).set({name:payload.name}).where(eq(categories.spaceId,ctx.spaceId));}",
          ],
        ]),
        contract,
      )
    ).diagnostics,
  ).toEqual([
    `${jobPath}: globals-written-by-platform-or-jobs: global write outside Platform or job body`,
  ]);
});

test("[control:boundary-discovery] API folder placement cannot hide governed query or SQL writes", async () => {
  for (const folder of ["routes", "services/ledger", "services/platform"]) {
    const path = `apps/api/src/${folder}/probe.ts`;
    for (const source of [
      "db.update(institutions).set({name});",
      `db.execute(sql\`update public.institutions set name = \${name}\`);`,
    ]) {
      const report = await checkBoundaries(new Map([[path, source]]), contract);
      expect(report.diagnostics).toEqual(
        folder === "services/platform"
          ? []
          : [
              `${path}: globals-written-by-platform-or-jobs: global write outside Platform or job body`,
            ],
      );
    }
  }
});

test("[control:boundary-unrelated] non-query calls remain separate from unsupported governed queries", async () => {
  const path = "apps/api/src/routes/probe.ts";
  expect(
    (
      await checkBoundaries(
        new Map([[path, 'createHash("sha256").update(token).digest(); credentials.delete(hash);']]),
        contract,
      )
    ).diagnostics,
  ).toEqual([]);
  expect(
    (await checkBoundaries(new Map([[path, "writer.update(tables[key]).set({name});"]]), contract))
      .diagnostics,
  ).toEqual([`${path}: globals-written-by-platform-or-jobs: unsupported table origin`]);
});

test("[control:boundary-alias-predicate] trusted table aliases preserve current-Space query classifications", async () => {
  const path = "apps/api/src/services/enrichment/write.ts";
  for (const table of ["categories", "cats"]) {
    for (const [operation, predicate, allowed] of [
      ["update", `eq(${table}.spaceId,ctx.spaceId)`, true],
      ["delete", `and(eq(${table}.spaceId,ctx.spaceId),eq(${table}.id,id))`, true],
      ["update", `eq(${table}.spaceId,id)`, false],
    ] as const) {
      const source = `import {categories as ${table}} from "@nech/db"; export function write(ctx,id,name){return ctx.db.${operation}(${table})${operation === "update" ? ".set({name})" : ""}.where(${predicate});}`;
      expect((await checkBoundaries(new Map([[path, source]]), contract)).diagnostics).toEqual(
        allowed
          ? []
          : [
              `${path}: globals-written-by-platform-or-jobs: global write outside Platform or job body`,
            ],
      );
    }
  }
});

test("[control:boundary-ancestor] unrelated ancestor calls cannot authorize an unchanged foreign writer", async () => {
  for (const [path, write] of [
    [
      "apps/api/src/services/fx/jobs/daily.ts",
      "foreignDb.update(fxRates).set({rate:payload.rate})",
    ],
    [
      "apps/api/src/services/enrichment/write.ts",
      "foreignDb.update(categories).set({name:payload.name}).where(eq(categories.spaceId,ctx.spaceId))",
    ],
  ] as const) {
    for (const body of [write, `ctx.db.execute(sql\`select \${await ${write}}\`)`]) {
      const source = `export async function write(payload,ctx){return ${body};}`;
      expect((await checkBoundaries(new Map([[path, source]]), contract)).diagnostics).toEqual([
        `${path}: globals-written-by-platform-or-jobs: global write outside Platform or job body`,
      ]);
    }
  }
});

test("[control:boundary-mutation] lexical shadows and flattened mutation targets cannot retain context authority", async () => {
  const path = "apps/api/src/services/enrichment/write.ts";
  const query = "ctx.db.update(categories).set({name}).where(eq(categories.spaceId,ctx.spaceId))";
  for (const statement of [
    "({spaceId:ctx.spaceId}=foreign);",
    "[ctx.spaceId]=foreign;",
    "[ctx]=foreign;",
    "({db:ctx.db}=foreign);",
    "delete ctx.spaceId;",
  ]) {
    expect(
      (
        await checkBoundaries(
          new Map([
            [path, `export function write(ctx,foreign,name){${statement}return ${query};}`],
          ]),
          contract,
        )
      ).diagnostics,
    ).toEqual([
      `${path}: globals-written-by-platform-or-jobs: global write outside Platform or job body`,
    ]);
  }
  expect(
    (
      await checkBoundaries(
        new Map([
          [
            path,
            `export function write(ctx,foreign,name){for(const ctx of foreign){return ${query};}}`,
          ],
        ]),
        contract,
      )
    ).diagnostics,
  ).toEqual([
    `${path}: globals-written-by-platform-or-jobs: global write outside Platform or job body`,
  ]);
  expect(
    (
      await checkBoundaries(
        new Map([
          [
            path,
            `export function write(ctx,foreign,name){for(const ctx of foreign){ctx.spaceId=name;}return ${query};}`,
          ],
        ]),
        contract,
      )
    ).diagnostics,
  ).toEqual([]);
});

test("[control:boundary-import-origin] only named trusted imports retain table and operator authority", async () => {
  const job = "apps/api/src/services/fx/jobs/daily.ts";
  const category = "apps/api/src/services/enrichment/write.ts";
  for (const declaration of [
    'import fxRates from "./fake";',
    'import fxRates from "@nech/db";',
    'import fxRates = require("./fake");',
  ]) {
    const source = `${declaration} export function run(payload,ctx){return ctx.db.update(fxRates).set({rate:payload.rate});}`;
    expect((await checkBoundaries(new Map([[job, source]]), contract)).diagnostics).toEqual([
      `${job}: globals-written-by-platform-or-jobs: unsupported table origin`,
    ]);
  }
  for (const [declaration, operator, allowed] of [
    ['import eq from "./fake";', "eq", false],
    ['import eq = require("./fake");', "eq", false],
    ['import {eq as equal} from "drizzle-orm";', "equal", true],
  ] as const) {
    const source = `${declaration} export function run(ctx,name){return ctx.db.update(categories).set({name}).where(${operator}(categories.spaceId,ctx.spaceId));}`;
    expect((await checkBoundaries(new Map([[category, source]]), contract)).diagnostics).toEqual(
      allowed
        ? []
        : [
            `${category}: globals-written-by-platform-or-jobs: global write outside Platform or job body`,
          ],
    );
  }
});

test("[control:boundary-wrappers] normalized query edges preserve permitted and foreign receiver classifications", async () => {
  const path = "apps/api/src/services/enrichment/write.ts";
  for (const [receiver, allowed] of [
    ["ctx.db", true],
    ["foreignDb", false],
  ] as const) {
    const source = `export function run(ctx,name){return (((${receiver})["update"])((categories))).set(({name})).where((eq((categories.spaceId),(ctx.spaceId))));}`;
    expect((await checkBoundaries(new Map([[path, source]]), contract)).diagnostics).toEqual(
      allowed
        ? []
        : [
            `${path}: globals-written-by-platform-or-jobs: global write outside Platform or job body`,
          ],
    );
  }
});

test("[control:boundary-unsupported-access] unsupported query access remains a discovered refusal", async () => {
  const path = "apps/api/src/services/ledger/write.ts";
  for (const source of [
    'db?.["update"](institutions).set({name});',
    "db?.update(institutions).set({name});",
    "db?.client.update(institutions).set({name});",
    "db.update?.(institutions).set({name});",
    "db?.[method](institutions).set({name});",
    "db.update!(institutions).set({name});",
  ]) {
    expect((await checkBoundaries(new Map([[path, source]]), contract)).diagnostics).toEqual([
      `${path}: globals-written-by-platform-or-jobs: unsupported table origin`,
    ]);
  }
  expect(
    (await checkBoundaries(new Map([[path, 'cache?.["update"](key);']]), contract)).diagnostics,
  ).toEqual([]);
});

test("[control:boundary-platform-categories] Platform retains global Category writes without granting job writes", async () => {
  for (const source of [
    "db.update(categories).set({name});",
    `db.execute(sql\`update public.categories set name = \${name}\`);`,
  ]) {
    expect(
      (
        await checkBoundaries(
          new Map([["apps/api/src/services/platform/write.ts", source]]),
          contract,
        )
      ).diagnostics,
    ).toEqual([]);
    const foreign = "apps/api/src/services/ledger/write.ts";
    expect((await checkBoundaries(new Map([[foreign, source]]), contract)).diagnostics).toEqual([
      `${foreign}: globals-written-by-platform-or-jobs: global write outside Platform or job body`,
    ]);
  }
  const job = "apps/api/src/services/platform/jobs/daily.ts";
  const source =
    "export function run(payload,ctx){return ctx.db.update(categories).set({name:payload.name});}";
  expect((await checkBoundaries(new Map([[job, source]]), contract)).diagnostics).toEqual([
    `${job}: globals-written-by-platform-or-jobs: global write outside Platform or job body`,
  ]);
});

test("[control:boundary-execute-members] static execute access shares immediate receiver rules", async () => {
  const job = "apps/api/src/services/fx/jobs/daily.ts";
  const sql = `sql\`update public.fx_rates set rate = \${payload.rate}\``;
  for (const [path, executor, reasons] of [
    [job, 'ctx.db["execute"]', []],
    [job, "ctx.db.execute?.", ["global write outside Platform or job body"]],
    [job, 'ctx.db?.["execute"]', ["global write outside Platform or job body"]],
    [
      job,
      "ctx.db[method]",
      ["unsupported table origin", "global write outside Platform or job body"],
    ],
    [job, 'other.db["execute"]', ["global write outside Platform or job body"]],
    [
      "apps/api/src/services/ledger/write.ts",
      'ctx.db["execute"]',
      ["global write outside Platform or job body"],
    ],
  ] as const) {
    const source = `export function run(payload,ctx){return ${executor}(${sql});}`;
    expect((await checkBoundaries(new Map([[path, source]]), contract)).diagnostics).toEqual(
      reasons.map((reason) => `${path}: globals-written-by-platform-or-jobs: ${reason}`),
    );
  }
  const path = "apps/api/src/services/enrichment/write.ts";
  const source = `export function rename(ctx,name){return ctx.db["execute"](sql\`update public.categories set name = \${name} where space_id = \${ctx.spaceId}\`);}`;
  expect((await checkBoundaries(new Map([[path, source]]), contract)).diagnostics).toEqual([]);
});

test("[control:boundary-sql-owner] tagged SQL keeps one authority owner and nested writes stay independent", async () => {
  const job = "apps/api/src/services/ledger/jobs/fx.ts";
  const foreign = "apps/api/src/services/ledger/write.ts";
  const literal = "sql`delete from fx_rates`";
  const bound = `sql\`delete from fx_rates where currency = \${payload.currency}\``;
  const nested = `ctx.db.execute(sql\`select \${other.db.execute(${literal})}\`)`;
  for (const [path, expression, allowed] of [
    [job, `ctx.db.execute(${literal})`, true],
    [job, `ctx.db.execute(${bound})`, true],
    [foreign, `ctx.db.execute(${literal})`, false],
    ["apps/api/src/services/platform/write.ts", `ctx.db.execute(${literal})`, true],
    [job, JSON.stringify("delete from fx_rates"), false],
    [job, nested, false],
  ] as const) {
    const source = `export async function run(payload,ctx){return ${expression};}`;
    expect((await checkBoundaries(new Map([[path, source]]), contract)).diagnostics).toEqual(
      allowed
        ? []
        : [
            `${path}: globals-written-by-platform-or-jobs: global write outside Platform or job body`,
          ],
    );
  }
});

test("[control:boundary-sql-identifiers] unquoted identifier case preserves Category permissions", async () => {
  const path = "apps/api/src/services/enrichment/write.ts";
  for (const [statement, allowed] of [
    [`update categories set NAME = \${name} where SPACE_ID = \${ctx.spaceId}`, true],
    [
      `UPDATE PUBLIC.CATEGORIES SET FLOW_TYPE_DEFAULT = \${name} WHERE SPACE_ID = \${ctx.spaceId}`,
      true,
    ],
    [
      `insert into categories (ID, SPACE_ID, NAME) values (\${id}, \${ctx.spaceId}, \${name})`,
      true,
    ],
    [`delete from categories where SPACE_ID = \${ctx.spaceId}`, true],
    [`update categories set NAME = \${name} where SPACE_ID = \${foreignSpace}`, false],
    [`update categories set COUNTRY = \${name} where SPACE_ID = \${ctx.spaceId}`, false],
    [`update categories set "NAME" = \${name} where SPACE_ID = \${ctx.spaceId}`, false],
  ] as const) {
    const source = `export function change(ctx,name,id,foreignSpace){return ctx.db.execute(sql\`${statement}\`);}`;
    expect((await checkBoundaries(new Map([[path, source]]), contract)).diagnostics).toEqual(
      allowed
        ? []
        : [
            `${path}: globals-written-by-platform-or-jobs: global write outside Platform or job body`,
          ],
    );
  }
});

test("[control:boundary-qualified-sql] qualification whitespace cannot hide protected SQL targets", async () => {
  const path = "apps/api/src/services/enrichment/write.ts";
  for (const dot of [".", " . ", "\n.\n"]) {
    for (const [space, allowed] of [
      ["ctx.spaceId", true],
      ["foreignSpace", false],
    ] as const) {
      const source = `export function change(ctx,name,foreignSpace){return ctx.db.execute(sql\`update public${dot}categories set name=\${name} where space_id=\${${space}}\`);}`;
      expect((await checkBoundaries(new Map([[path, source]]), contract)).diagnostics).toEqual(
        allowed
          ? []
          : [
              `${path}: globals-written-by-platform-or-jobs: global write outside Platform or job body`,
            ],
      );
    }
  }
  const unsupported = `export function change(ctx,table,name){return ctx.db.execute(sql\`update public.\${table} set name=\${name}\`);}`;
  expect((await checkBoundaries(new Map([[path, unsupported]]), contract)).diagnostics).toEqual([
    `${path}: globals-written-by-platform-or-jobs: unsupported SQL table origin`,
  ]);
  const platform = "apps/api/src/services/platform/write.ts";
  expect(
    (
      await checkBoundaries(
        new Map([[platform, 'db.execute("delete from public . categories");']]),
        contract,
      )
    ).diagnostics,
  ).toEqual([]);
  const ledger = "apps/api/src/services/ledger/write.ts";
  for (const privateRead of [
    "ctx.db.execute(sql`select * from private . api_keys`);",
    "ctx.db.execute(sql`select * from postgres . private . api_keys`);",
  ]) {
    expect((await checkBoundaries(new Map([[ledger, privateRead]]), contract)).diagnostics).toEqual(
      [
        `${ledger}: private-schema-only-privileged: private schema access without service authority`,
      ],
    );
    expect(
      (await checkBoundaries(new Map([[ledger, `asService(()=>{${privateRead}});`]]), contract))
        .diagnostics,
    ).toEqual([]);
  }
});

test("[control:boundary-production-closure] imported fixture bodies retain their context rules", async () => {
  const files = new Map([
    ["apps/dashboard/src/probe.ts", 'import {value} from "./helper.test"; console.log(value);'],
    ["apps/dashboard/src/helper.test.ts", 'import db from "postgres"; export const value=db;'],
  ]);
  expect((await checkBoundaries(files, contract)).diagnostics).toEqual([
    "apps/dashboard/src/helper.test.ts: dashboard-never-imports-db: postgres",
  ]);
  files.set("apps/dashboard/src/probe.ts", 'export const value="unrelated";');
  expect((await checkBoundaries(files, contract)).diagnostics).toEqual([]);
});

test("[control:boundary-wrapper-discovery] wrapper reads cannot disappear before static admission", async () => {
  const path = "apps/jobs/src/tasks/access/read.ts";
  const pending = [
    "ui-never-imports-services: guarded layer not built",
    "routers-are-thin: guarded layer not built",
    "descriptors-from-registry-only: guarded layer not built",
    "cross-context-via-contracts-only: guarded layer not built",
    "money-through-minor-units: guarded layer not built",
    "events-are-catalogued: guarded layer not built",
    "globals-written-by-platform-or-jobs: guarded layer not built",
    "pure-packages-have-no-io: guarded layer not built",
  ];
  for (const [expression, forbidden] of [
    ["db.select()", true],
    ["db?.select()", true],
    ['db?.["select"]()', true],
    ["db.select!()", true],
    ["makeDb()?.select!()", true],
    ["cache?.get()", false],
    ["select()", false],
  ] as const) {
    const source = `const db={select(){return "ids";}};const cache={get(){return "ids";}};function makeDb(){return db;}function select(){return "ids";} ${expression};`;
    expect(await checkBoundaries(new Map([[path, source]]), contract)).toEqual({
      diagnostics: forbidden
        ? [`${path}: jobs-wrap-services-only: database access in job wrapper`]
        : [],
      pending,
    });
  }
});

test("[control:boundary-query-discovery] unsupported receivers, targets and fluent calls remain query candidates", async () => {
  const path = "apps/api/src/services/fx/jobs/daily.ts";
  const pending = [
    "ui-never-imports-services: guarded layer not built",
    "jobs-wrap-services-only: guarded layer not built",
    "routers-are-thin: guarded layer not built",
    "descriptors-from-registry-only: guarded layer not built",
    "money-through-minor-units: guarded layer not built",
    "events-are-catalogued: guarded layer not built",
    "pure-packages-have-no-io: guarded layer not built",
  ];
  for (const [expression, forbidden] of [
    ["db.update(table)", true],
    ["db?.update(table)", true],
    ['db?.["update"](table)', true],
    ["db.update!(table)", true],
    ["db!.update(table)", true],
    ["client.update(tables?.fxRates)", true],
    ["writer.update(table)?.values({})", true],
    ["writer.update(table).values!({})", true],
    ["writer.update(table)!.values({})", true],
    ["db[key](table)", true],
    ["db[key]!(table)", true],
    ["get(table)", false],
    ["cache.get(table)?.values({})", false],
  ] as const) {
    const source = `const table={id:"ids"};const key="update";const tables={fxRates:table};const db={update(value){return value.id;}};const client=db;const writer={update(value){return {values(data){return value.id;}};}};const cache={get(value){return {values(data){return value.id;}};}};function get(value){return value.id;} ${expression};`;
    expect(await checkBoundaries(new Map([[path, source]]), contract)).toEqual({
      diagnostics: forbidden
        ? [`${path}: globals-written-by-platform-or-jobs: unsupported table origin`]
        : [],
      pending,
    });
  }
});

test("[control:boundary-query-static-mode] Category authorization retains its static scope projection", async () => {
  const path = "apps/api/src/services/enrichment/write.ts";
  const pending = [
    "ui-never-imports-services: guarded layer not built",
    "jobs-wrap-services-only: guarded layer not built",
    "routers-are-thin: guarded layer not built",
    "descriptors-from-registry-only: guarded layer not built",
    "money-through-minor-units: guarded layer not built",
    "events-are-catalogued: guarded layer not built",
    "pure-packages-have-no-io: guarded layer not built",
  ];
  for (const [expression, allowed] of [
    [
      "ctx.db.update(categories).set({name}).where(eq(categories.spaceId,ctx.spaceId))?.returning()",
      true,
    ],
    ["ctx.db.update(categories).set({name})?.where(eq(categories.spaceId,ctx.spaceId))", false],
    ["ctx.db.update(categories).set({name}).where(eq(categories.spaceId,id))", false],
  ] as const) {
    const source = `export function rename(ctx,id,name){return ${expression};}`;
    expect(await checkBoundaries(new Map([[path, source]]), contract)).toEqual({
      diagnostics: allowed
        ? []
        : [
            `${path}: globals-written-by-platform-or-jobs: global write outside Platform or job body`,
          ],
      pending,
    });
  }
});

test("[control:boundary-query-partial] unresolved intermediates retain discovery facts without inventing final components", async () => {
  const path = "apps/api/src/services/fx/jobs/daily.ts";
  const pending = [
    "ui-never-imports-services: guarded layer not built",
    "jobs-wrap-services-only: guarded layer not built",
    "routers-are-thin: guarded layer not built",
    "descriptors-from-registry-only: guarded layer not built",
    "money-through-minor-units: guarded layer not built",
    "events-are-catalogued: guarded layer not built",
    "pure-packages-have-no-io: guarded layer not built",
  ];
  for (const [expression, governed] of [
    ["db.client.update(table)", true],
    ["db[key].update(table)", true],
    ["db[key][key].update(table)", true],
    ["holder[key].db.update(table)", true],
    ["client.update(catalogue[key].fxRates)", true],
    ["client.update(fxRates[key])", false],
    ['local["db.client"][key].update(table)', false],
    ["opaqueFactory(db)[key].update(table)", false],
    ["cache[key].get(table)", false],
  ] as const) {
    const source =
      'const calls:string[]=[];const table={id:"ids"};const key="client";const leaf={update(value:typeof table){calls.push("update");return value.id;}};const layer={client:leaf,update:leaf.update};const db={client:layer};const holder={client:{db:leaf}};const catalogue={client:{fxRates:table}};const fxRates={client:table};const client=leaf;const local={"db.client":{client:leaf}};const cache={client:{get(value:typeof table){calls.push("get");return value.id;}}};function opaqueFactory(_value:typeof db){return {client:leaf};}' +
      expression +
      "; export {};";
    expect(await checkBoundaries(new Map([[path, source]]), contract)).toEqual({
      diagnostics: governed
        ? [`${path}: globals-written-by-platform-or-jobs: unsupported table origin`]
        : [],
      pending,
    });
  }
});
