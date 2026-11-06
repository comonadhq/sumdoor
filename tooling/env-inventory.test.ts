import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { checkEnvironment } from "./env-inventory";
import { resolveImport } from "./source";

const inventory = readFileSync(new URL("../docs/DEPLOYMENT.md", import.meta.url), "utf8");
test("[control:env-vercel] dashboard database reads fail even when an inventory row exists", async () => {
  const inventoried = inventory.replace(
    "| `NEXT_PUBLIC_SUPABASE_URL` |",
    "| `DATABASE_URL` | Yes (D) | Yes | No | Vercel | planted control | B03 |\n| `NEXT_PUBLIC_SUPABASE_URL` |",
  );
  const result = await checkEnvironment(
    new Map([
      ["docs/DEPLOYMENT.md", inventoried],
      ["apps/dashboard/src/probe.ts", "const value = process.env.DATABASE_URL;"],
    ]),
  );
  expect(result.diagnostics).toContain(
    "apps/dashboard/src/probe.ts: dashboard: forbidden environment name DATABASE_URL",
  );
});
test("[control:env-runtime] Trigger configuration refuses sender keys and platform-owned dispatch keys", async () => {
  const result = await checkEnvironment(
    new Map([
      ["docs/DEPLOYMENT.md", inventory],
      [
        "apps/jobs/trigger.config.ts",
        'export default {env: {RESEND_API_KEY: "sentinel", TRIGGER_SECRET_KEY: "sentinel"}};',
      ],
    ]),
  );
  expect(result.diagnostics).toEqual([
    "apps/jobs/trigger.config.ts: jobs: forbidden environment name RESEND_API_KEY",
    "apps/jobs/trigger.config.ts: jobs: forbidden environment name TRIGGER_SECRET_KEY",
  ]);
});
test("[control:env-graph] imported package reads and injected environment records use the caller runtime", async () => {
  const result = await checkEnvironment(
    new Map([
      ["docs/DEPLOYMENT.md", inventory],
      ["apps/dashboard/src/probe.ts", 'import {load} from "@nech/cache";'],
      [
        "packages/cache/src/index.ts",
        "export function load(env: Record<string,string>) { return env.DATABASE_URL; }",
      ],
      ["apps/api/src/probe.ts", "const {UNKNOWN_ENV} = Bun.env;"],
    ]),
  );
  expect(result.diagnostics).toEqual([
    "apps/api/src/probe.ts: api: unlisted environment name UNKNOWN_ENV",
    "packages/cache/src/index.ts: dashboard: forbidden environment name DATABASE_URL",
  ]);
});
test("[control:env-config] parsed configuration sources cannot hide undeclared names", async () => {
  const result = await checkEnvironment(
    new Map([
      ["docs/DEPLOYMENT.md", inventory],
      ["apps/api/fly.toml", '[env]\nUNLISTED_CONFIG = "sentinel"'],
      ["apps/api/Dockerfile", "ARG UNLISTED_BUILD"],
      ["turbo.json", '{"globalEnv":["UNLISTED_GLOBAL"]}'],
      [".github/workflows/probe.yml", "env:\n  UNLISTED_CI: sentinel"],
      [
        "packages/supabase/supabase/config.toml",
        '[studio]\nopenai_api_key = "env(OPENAI_API_KEY)"',
      ],
    ]),
  );
  expect(result.diagnostics).toEqual([
    "apps/api/fly.toml: api: unlisted environment name UNLISTED_CONFIG",
    "apps/api/Dockerfile: api: unlisted environment name UNLISTED_BUILD",
    ".github/workflows/probe.yml: ci: unlisted environment name UNLISTED_CI",
    "turbo.json: local: unlisted environment name UNLISTED_GLOBAL",
    "packages/supabase/supabase/config.toml: local: forbidden environment name OPENAI_API_KEY",
  ]);
});
test("[control:env-positive] declared reads pass and future rows stay visibly pending", async () => {
  const result = await checkEnvironment(
    new Map([
      ["docs/DEPLOYMENT.md", inventory],
      ["apps/api/src/probe.ts", "const p = process.env.PORT;"],
    ]),
  );
  expect(result.diagnostics).toEqual([]);
  expect(
    result.pending.some((line) => line.startsWith("jobs: unreached planned row DATABASE_URL")),
  ).toBe(true);
});
test("[control:env-alias] copied environment objects retain their runtime restrictions", async () => {
  const result = await checkEnvironment(
    new Map([
      ["docs/DEPLOYMENT.md", inventory],
      [
        "apps/dashboard/src/probe.ts",
        "const original = process.env; const copied = original; copied.DATABASE_URL;",
      ],
    ]),
  );
  expect(result.diagnostics).toEqual([
    "apps/dashboard/src/probe.ts: dashboard: forbidden environment name DATABASE_URL",
  ]);
});
test("[control:env-reverse] removing the last read leaves a current inventory row unused", async () => {
  const result = await checkEnvironment(
    new Map([
      ["docs/DEPLOYMENT.md", inventory],
      ["apps/api/src/probe.ts", "export const value = 1;"],
      ["docs/product/blocks/B01.md", "- [x] complete"],
    ]),
  );
  expect(result.diagnostics).toEqual(["DEPLOYMENT.md: api: unused environment row PORT"]);
});
test("[control:env-dynamic] unknown environment keys fail and lowercase direct reads need inventory rows", async () => {
  const result = await checkEnvironment(
    new Map([
      ["docs/DEPLOYMENT.md", inventory],
      [
        "apps/dashboard/src/probe.ts",
        "const x = process.env[selected]; const y = process.env.lowercase;",
      ],
    ]),
  );
  expect(result.diagnostics).toEqual([
    "apps/dashboard/src/probe.ts: dashboard: unlisted environment name <dynamic>",
    "apps/dashboard/src/probe.ts: dashboard: unlisted environment name lowercase",
  ]);
});
test("[control:env-global] global environment access keeps Vercel restrictions", async () => {
  expect(
    (
      await checkEnvironment(
        new Map([
          ["docs/DEPLOYMENT.md", inventory],
          ["apps/dashboard/src/probe.ts", "globalThis.process.env.DATABASE_URL;"],
        ]),
      )
    ).diagnostics,
  ).toEqual(["apps/dashboard/src/probe.ts: dashboard: forbidden environment name DATABASE_URL"]);
});
test("[control:env-inventory-refusals] runtime Forbidden rows override a planted inventory row", async () => {
  const inventoried = inventory.replace(
    "| `NEXT_PUBLIC_SUPABASE_URL` |",
    "| `POSTGRES_URL` | Yes (D) | Yes | No | Vercel | planted control | B03 |\n| `NEXT_PUBLIC_SUPABASE_URL` |",
  );
  expect(
    (
      await checkEnvironment(
        new Map([
          ["docs/DEPLOYMENT.md", inventoried],
          ["apps/dashboard/src/probe.ts", "process.env.POSTGRES_URL;"],
        ]),
      )
    ).diagnostics,
  ).toEqual(["apps/dashboard/src/probe.ts: dashboard: forbidden environment name POSTGRES_URL"]);
});
test("[control:env-docker-bindings] Docker instructions retain all bindings and quoted values", async () => {
  for (const text of [
    "ENV PORT=3502 OPENAI_API_KEY=sentinel",
    "ENV PORT=3502 \\\n# continuation comment\n OPENAI_API_KEY=sentinel",
    "env PORT=3502 OPENAI_API_KEY='sentinel value'",
  ])
    expect(
      (
        await checkEnvironment(
          new Map([
            ["docs/DEPLOYMENT.md", inventory],
            ["apps/api/Dockerfile", text],
          ]),
        )
      ).diagnostics,
    ).toEqual(["apps/api/Dockerfile: api: forbidden environment name OPENAI_API_KEY"]);
  for (const text of [
    'ENV NODE_ENV="OPENAI_API_KEY=sentinel value" PORT=3502',
    "ENV NODE_ENV legacy value OPENAI_API_KEY=not-a-binding",
    "RUN <<'EOF'\nENV OPENAI_API_KEY=not-an-instruction\nEOF\nENV PORT=3502",
  ])
    expect(
      (
        await checkEnvironment(
          new Map([
            ["docs/DEPLOYMENT.md", inventory],
            ["apps/api/Dockerfile", text],
          ]),
        )
      ).diagnostics,
    ).toEqual([]);
});

test("[control:env-copied-binding] copied destructuring keeps runtime refusals and static permitted reads", async () => {
  for (const [runtime, name, expected] of [
    [
      "dashboard",
      "DATABASE_URL",
      ["apps/dashboard/src/probe.ts: dashboard: forbidden environment name DATABASE_URL"],
    ],
    [
      "jobs",
      "RESEND_API_KEY",
      ["apps/jobs/src/probe.ts: jobs: forbidden environment name RESEND_API_KEY"],
    ],
    ["dashboard", "NEXT_PUBLIC_SUPABASE_URL", []],
  ] as const) {
    const source = `const original = process.env; const copied = original; const {${name}: value} = copied;`;
    expect(
      (
        await checkEnvironment(
          new Map([
            ["docs/DEPLOYMENT.md", inventory],
            [`apps/${runtime}/src/probe.ts`, source],
          ]),
        )
      ).diagnostics,
    ).toEqual(expected);
  }
});

test("[control:env-wrapper] transparent receivers preserve environment classifications", async () => {
  for (const receiver of [
    "process.env",
    "(process.env)",
    "((process.env) satisfies unknown)",
    "(copied)",
  ]) {
    for (const [name, expected] of [
      [
        "DATABASE_URL",
        ["apps/dashboard/src/probe.ts: dashboard: forbidden environment name DATABASE_URL"],
      ],
      ["NEXT_PUBLIC_SUPABASE_URL", []],
    ] as const) {
      const report = await checkEnvironment(
        new Map([
          ["docs/DEPLOYMENT.md", inventory],
          [
            "apps/dashboard/src/probe.ts",
            `const copied=process.env; const value=${receiver}.${name};`,
          ],
        ]),
      );
      expect(report.diagnostics).toEqual(expected);
    }
  }
});

test("[control:env-unsupported-access] unsupported environment access produces a strict diagnostic", async () => {
  const path = "apps/dashboard/src/probe.ts";
  for (const source of [
    "process.env?.DATABASE_URL;",
    'process.env?.["DATABASE_URL"];',
    "process?.env.DATABASE_URL;",
    "globalThis.Bun?.env.DATABASE_URL;",
    "const copied = process.env; copied?.DATABASE_URL;",
    "const copied = process?.env; const next = copied; next.DATABASE_URL;",
    "process.env![selected];",
  ]) {
    expect(
      (
        await checkEnvironment(
          new Map([
            ["docs/DEPLOYMENT.md", inventory],
            [path, source],
          ]),
        )
      ).diagnostics,
    ).toEqual([`${path}: dashboard: unlisted environment name <dynamic>`]);
  }
  expect(
    (
      await checkEnvironment(
        new Map([
          ["docs/DEPLOYMENT.md", inventory],
          [path, "const copied = process.env; copied.NEXT_PUBLIC_SUPABASE_URL;"],
        ]),
      )
    ).diagnostics,
  ).toEqual([]);
});

test("[control:env-receiver-read-composition] copied receiver provenance composes with member selection", async () => {
  const path = "apps/dashboard/src/probe.ts";
  for (const [receiver, supported] of [
    ["process.env", true],
    ["process?.env", false],
    ["process.env!", false],
    ["globalThis.Bun?.env", false],
  ] as const) {
    for (const [read, staticRead] of [
      [".NEXT_PUBLIC_SUPABASE_URL", true],
      ['["NEXT_PUBLIC_SUPABASE_URL"]', true],
      ["[selected]", false],
      ["?.NEXT_PUBLIC_SUPABASE_URL", false],
    ] as const) {
      const source = `export function read(selected:string){const original=${receiver}; const copied=original; return copied${read};}`;
      const result = await checkEnvironment(
        new Map([
          ["docs/DEPLOYMENT.md", inventory],
          [path, source],
        ]),
      );
      expect(result.diagnostics).toEqual(
        supported && staticRead ? [] : [`${path}: dashboard: unlisted environment name <dynamic>`],
      );
    }
  }
  const unrelated =
    "export function read(selected:string){const copied:Record<string,string>={key:'value'};return copied[selected];}";
  expect(
    (
      await checkEnvironment(
        new Map([
          ["docs/DEPLOYMENT.md", inventory],
          [path, unrelated],
        ]),
      )
    ).diagnostics,
  ).toEqual([]);
});

test("[control:env-binding-contexts] declaration contexts preserve governed destructuring reads", async () => {
  const path = "apps/dashboard/src/probe.ts";
  const forbidden = `${path}: dashboard: forbidden environment name DATABASE_URL`;
  const dynamic = `${path}: dashboard: unlisted environment name <dynamic>`;
  for (const receiver of ["process.env", "copied"]) {
    for (const [pattern, expected] of [
      ["{DATABASE_URL:value}", [forbidden]],
      ["{NEXT_PUBLIC_SUPABASE_URL:value}", []],
      ["{[selected]:value}", [dynamic]],
      ["{...value}", [dynamic]],
    ] as const) {
      for (const body of [
        `const ${pattern}=${receiver}; return value;`,
        `function read(${pattern}=${receiver}){return value;} return read;`,
        `const holder:{nested?:Record<string,string|undefined>}={}; const {nested:${pattern}=${receiver}}=holder; return value;`,
      ]) {
        const source = `const copied=process.env; export function outer(selected:string){${body}}`;
        expect(
          (
            await checkEnvironment(
              new Map([
                ["docs/DEPLOYMENT.md", inventory],
                [path, source],
              ]),
            )
          ).diagnostics,
        ).toEqual(expected);
      }
    }
  }
  const assignment = "let value:string|undefined; ({DATABASE_URL:value}=process.env);";
  expect(
    (
      await checkEnvironment(
        new Map([
          ["docs/DEPLOYMENT.md", inventory],
          [path, assignment],
        ]),
      )
    ).diagnostics,
  ).toEqual([dynamic]);
  const unrelated =
    "const record={DATABASE_URL:'synthetic'}; export function read({DATABASE_URL:value}=record){return value;}";
  expect(
    (
      await checkEnvironment(
        new Map([
          ["docs/DEPLOYMENT.md", inventory],
          [path, unrelated],
        ]),
      )
    ).diagnostics,
  ).toEqual([]);
});

test("[control:env-runtime-imports] runtime suffix resolution preserves caller restrictions", async () => {
  for (const [specifier, target] of [
    [".js", ".ts"],
    [".jsx", ".tsx"],
    [".mjs", ".mts"],
    [".cjs", ".cts"],
  ] as const) {
    const helper = `packages/cache/src/helper${target}`;
    const files = new Map([
      ["docs/DEPLOYMENT.md", inventory],
      [
        "apps/api/src/probe.ts",
        `import {value} from "../../../packages/cache/src/helper${specifier}";console.log(value);`,
      ],
      [helper, "export const value=process.env.OPENAI_API_KEY;"],
    ]);
    expect((await checkEnvironment(files)).diagnostics).toEqual([
      `${helper}: api: forbidden environment name OPENAI_API_KEY`,
    ]);
  }
  const entry = "apps/api/src/probe.ts";
  const stem = "packages/cache/src/helper";
  const priority = new Map([
    ["docs/DEPLOYMENT.md", inventory],
    [entry, 'import {value} from "../../../packages/cache/src/helper";console.log(value);'],
    [`${stem}.ts`, "export const value=process.env.PORT;"],
    [`${stem}.tsx`, "export const value=process.env.OPENAI_API_KEY;"],
  ]);
  expect((await checkEnvironment(priority)).diagnostics).toEqual([
    `${stem}.tsx: api: forbidden environment name OPENAI_API_KEY`,
  ]);
  priority.set(
    entry,
    'import {value} from "../../../packages/cache/src/helper.js";console.log(value);',
  );
  priority.set(`${stem}.js`, "export const value=process.env.PORT;");
  expect((await checkEnvironment(priority)).diagnostics).toEqual([]);
  priority.set(
    entry,
    'import type {Value} from "../../../packages/cache/src/helper.js";export type Result=Value;',
  );
  priority.delete(`${stem}.js`);
  priority.set(
    `${stem}.ts`,
    "export type Value={readonly value:string};export const value=process.env.OPENAI_API_KEY;",
  );
  expect((await checkEnvironment(priority)).diagnostics).toEqual([]);
  priority.set(`${stem}.ts`, "export const value=process.env.PORT;");
  priority.set(entry, 'import {value} from "@nech/cache";console.log(value);');
  priority.set("packages/cache/package.json", '{"exports":{".":"./src/helper.ts"}}');
  expect((await checkEnvironment(priority)).diagnostics).toEqual([]);
  const frontend = new Map([
    ["docs/DEPLOYMENT.md", inventory],
    [
      "apps/dashboard/src/probe.ts",
      'import {value} from "../../../packages/cache/src/helper";console.log(value);',
    ],
    [`${stem}.ts`, "export const value=process.env.NEXT_PUBLIC_SUPABASE_URL;"],
    [`${stem}.jsx`, "export const value=process.env.DATABASE_URL;"],
  ]);
  expect((await checkEnvironment(frontend)).diagnostics).toEqual([]);
  frontend.delete(`${stem}.ts`);
  expect((await checkEnvironment(frontend)).diagnostics).toEqual([
    `${stem}.jsx: dashboard: forbidden environment name DATABASE_URL`,
  ]);
  const bundled = new Map([
    ["docs/DEPLOYMENT.md", inventory],
    [
      "apps/jobs/src/probe.ts",
      'import {value} from "../../../packages/cache/src/helper";console.log(value);',
    ],
    [`${stem}.ts`, "export const value=process.env.RESEND_API_KEY;"],
    [`${stem}.jsx`, 'export const value="synthetic";'],
  ]);
  expect((await checkEnvironment(bundled)).diagnostics).toEqual([
    "apps/jobs/src/probe.ts: import graph: ambiguous module resolution",
  ]);
});

test("[control:env-alias-priority] alias specificity precedes declaration order and target lookup", async () => {
  const entry = "apps/api/src/probe.ts";
  const specific = "packages/cache/src/specific.ts";
  const broad = ["@probe/*", ["../../packages/cache/src/general/*"]] as const;
  const exact = ["@probe/secret", ["../../packages/cache/src/specific.ts"]] as const;
  for (const [paths, forbidden] of [
    [Object.fromEntries([broad, exact]), true],
    [Object.fromEntries([exact, broad]), true],
    [Object.fromEntries([broad, ["@probe/se*", ["../../packages/cache/src/specific.ts"]]]), true],
    [
      {
        "@probe/secret": [
          "../../packages/cache/src/missing.ts",
          "../../packages/cache/src/specific.ts",
        ],
      },
      true,
    ],
    [Object.fromEntries([broad, ["@probe/*ret", ["../../packages/cache/src/specific.ts"]]]), true],
    [Object.fromEntries([["@probe/*ret", ["../../packages/cache/src/specific.ts"]], broad]), true],
    [
      {
        "@probe/secret": [
          "../../packages/cache/src/general/secret.ts",
          "../../packages/cache/src/specific.ts",
        ],
      },
      false,
    ],
    [
      Object.fromEntries([broad, ["@probe/secret*ret", ["../../packages/cache/src/specific.ts"]]]),
      false,
    ],
    [
      Object.fromEntries([broad, ["@probe/secret*", ["../../packages/cache/src/specific.ts"]]]),
      true,
    ],
    [Object.fromEntries([broad]), false],
  ] as const) {
    const files = new Map([
      ["docs/DEPLOYMENT.md", inventory],
      [entry, 'import {value} from "@probe/secret"; console.log(value);'],
      ["apps/api/tsconfig.json", JSON.stringify({ compilerOptions: { paths } })],
      ["packages/cache/src/general/secret.ts", "export const value=process.env.PORT;"],
      [specific, "export const value=process.env.OPENAI_API_KEY;"],
    ]);
    expect((await checkEnvironment(files)).diagnostics).toEqual(
      forbidden ? [`${specific}: api: forbidden environment name OPENAI_API_KEY`] : [],
    );
  }
});

test("[control:env-alias-runtime] missing alias targets retain witnessed runtime fallback", async () => {
  const entry = "apps/api/src/probe.ts";
  const generic = "packages/cache/src/general/secret.ts";
  const files = new Map([
    ["docs/DEPLOYMENT.md", inventory],
    [entry, 'import {value} from "@probe/secret"; console.log(value);'],
    [
      "apps/api/tsconfig.json",
      JSON.stringify({
        compilerOptions: {
          paths: {
            "@probe/*": ["../../packages/cache/src/general/*"],
            "@probe/secret": ["../../packages/cache/src/missing.ts"],
          },
        },
      }),
    ],
    [generic, "export const value=process.env.PORT;"],
  ]);
  expect(resolveImport(entry, "@probe/secret", files, "bun")).toEqual({
    kind: "path",
    path: generic,
  });
  expect(resolveImport(entry, "@probe/secret", files, "next")).toEqual({
    kind: "path",
    path: "@probe/secret",
  });
  files.set(
    "apps/api/tsconfig.json",
    JSON.stringify({
      compilerOptions: {
        paths: {
          "@probe/*": ["../../packages/cache/src/general/*"],
          "@probe/se*": ["../../packages/cache/src/missing.ts"],
        },
      },
    }),
  );
  for (const runtime of ["bun", "next"] as const) {
    expect(resolveImport(entry, "@probe/secret", files, runtime)).toEqual({
      kind: "path",
      path: "@probe/secret",
    });
  }
  const jobs = new Map(files);
  jobs.delete(entry);
  jobs.delete("apps/api/tsconfig.json");
  jobs.set("apps/jobs/src/probe.ts", 'import {value} from "@probe/secret"; console.log(value);');
  jobs.set(
    "apps/jobs/tsconfig.json",
    JSON.stringify({
      compilerOptions: {
        paths: {
          "@probe/*": ["../../packages/cache/src/general/*"],
          "@probe/secret": ["../../packages/cache/src/general/secret.ts"],
        },
      },
    }),
  );
  jobs.set(generic, 'export const value="synthetic";');
  expect((await checkEnvironment(jobs)).diagnostics).toEqual([]);
  jobs.set("packages/cache/src/specific.ts", 'export const value="specific";');
  jobs.set(
    "apps/jobs/tsconfig.json",
    JSON.stringify({
      compilerOptions: {
        paths: {
          "@probe/*": ["../../packages/cache/src/general/*"],
          "@probe/secret": ["../../packages/cache/src/specific.ts"],
        },
      },
    }),
  );
  expect((await checkEnvironment(jobs)).diagnostics).toEqual([
    "apps/jobs/src/probe.ts: import graph: ambiguous module resolution",
  ]);
});

test("[control:env-production-closure] runtime imports retain governed reads across test and fixture names", async () => {
  const entry = "apps/api/src/probe.ts";
  for (const target of [
    "helper.test.ts",
    "__fixtures__/helper.ts",
    "__tests__/helper.ts",
    "e2e/helper.ts",
    "helper.spec.ts",
  ]) {
    const path = `apps/api/src/${target}`;
    const files = new Map([
      ["docs/DEPLOYMENT.md", inventory],
      [entry, `import {value} from './${target}'; console.log(value);`],
      [path, "export const value=process.env.OPENAI_API_KEY;"],
    ]);
    expect((await checkEnvironment(files)).diagnostics).toEqual([
      `${path}: api: forbidden environment name OPENAI_API_KEY`,
    ]);
    files.set(path, "export const value=process.env.PORT;");
    expect((await checkEnvironment(files)).diagnostics).toEqual([]);
    files.set(path, "export const value=process.env.OPENAI_API_KEY; export type Token=string;");
    files.set(entry, `import type {Token} from './${target}'; export type Result=Token;`);
    expect((await checkEnvironment(files)).diagnostics).toEqual([]);
    files.set(entry, "export const marker='unrelated';");
    expect((await checkEnvironment(files)).diagnostics).toEqual([]);
  }
  expect(
    (
      await checkEnvironment(
        new Map([
          ["docs/DEPLOYMENT.md", inventory],
          [entry, "export const value=process.env.PORT;"],
          ["apps/api/src/unrelated.test.ts", "export const broken = ;"],
        ]),
      )
    ).diagnostics,
  ).toEqual([]);
});

test("[control:env-closure-composition] re-exports and cycles retain runtime origin and binding isolation", async () => {
  const files = new Map([
    ["docs/DEPLOYMENT.md", inventory],
    ["apps/api/src/probe.ts", 'import {value} from "@nech/cache"; console.log(value);'],
    ["apps/dashboard/src/probe.ts", 'import {value} from "@nech/cache"; console.log(value);'],
    ["packages/cache/src/index.ts", 'export {value} from "./helper.test";'],
    [
      "packages/cache/src/helper.test.ts",
      'export const value=process.env.DATABASE_URL; export {marker} from "./__fixtures__/cycle";',
    ],
    [
      "packages/cache/src/__fixtures__/cycle.ts",
      'export const marker="cycle"; export {value} from "../index";',
    ],
    ["apps/api/src/unrelated.test.ts", 'const process={env:{DATABASE_URL:"unrelated"}};'],
  ]);
  expect((await checkEnvironment(files)).diagnostics).toEqual([
    "packages/cache/src/helper.test.ts: dashboard: forbidden environment name DATABASE_URL",
  ]);
});

test("[control:env-selected-syntax] selected malformed source remains a strict error", async () => {
  let failure: unknown;
  try {
    await checkEnvironment(
      new Map([
        ["docs/DEPLOYMENT.md", inventory],
        ["apps/api/src/probe.ts", 'import "./broken.test";'],
        ["apps/api/src/broken.test.ts", "export const broken = ;"],
      ]),
    );
  } catch (error) {
    failure = error;
  }
  expect(failure).toBeInstanceOf(Error);
  expect(failure instanceof Error ? failure.message : "no failure").toBe(
    "source analysis: TypeScript syntax errors",
  );
});

test("[control:env-static-key-spelling] recognized environment receivers preserve complete static keys", async () => {
  const emptyInventory =
    "### 5.1 API\n\n### 5.2 Vercel\n\n### 5.3 Jobs\n\n### 5.4 CI\n\n### 5.5 Local\n\n### 5.6 Refusals\n";
  for (const [source, diagnostics] of [
    [
      "const value=process.env.DATABASE_URL$;",
      ["apps/dashboard/src/probe.ts: dashboard: forbidden environment name DATABASE_URL$"],
    ],
    [
      'const value=process.env["DATABASE_URLé"];',
      ["apps/dashboard/src/probe.ts: dashboard: forbidden environment name DATABASE_URLé"],
    ],
    [
      'const value=Bun.env["DATABASE_URL.part"];',
      ["apps/dashboard/src/probe.ts: dashboard: forbidden environment name DATABASE_URL.part"],
    ],
    [
      "const copied=process.env;const value=copied.DATABASE_URL$;",
      ["apps/dashboard/src/probe.ts: dashboard: forbidden environment name DATABASE_URL$"],
    ],
    [
      'function sample(){const process={"env.DATABASE_URL":"value"};return process["env.DATABASE_URL"]}',
      [],
    ],
    ["const value=process.env.CI;", []],
  ] as const) {
    const result = await checkEnvironment(
      new Map([
        ["docs/DEPLOYMENT.md", emptyInventory],
        ["apps/dashboard/src/probe.ts", source],
      ]),
    );
    expect(result).toEqual({ diagnostics: [...diagnostics], pending: [] });
  }
});
