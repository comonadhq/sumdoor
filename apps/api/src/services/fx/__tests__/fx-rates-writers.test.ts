import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const REPO = resolve(import.meta.dir, "../../../../../..");
const WRITE =
  /\.(?:insert|update|delete)\(\s*(?:\w+\.)?fxRates\s*\)|\b(?:insert\s+into|update|delete\s+from|merge\s+into|truncate(?:\s+table)?|copy)\s+(?:only\s+)?"?(?:public"?\."?)?fx_rates\b/i;
const ALLOWED = [
  new Bun.Glob("apps/api/src/services/*/jobs/*.ts"),
  new Bun.Glob("apps/api/src/services/platform/**/*.ts"),
];

function fxRatesWriters(files: Iterable<readonly [path: string, source: string]>): string[] {
  return [...files]
    .filter(([path, source]) => WRITE.test(source) && !ALLOWED.some((glob) => glob.match(path)))
    .map(([path]) => path);
}

function applicationSources(): ReadonlyMap<string, string> {
  const paths = [...new Bun.Glob("{apps,packages}/*/src/**/*.{ts,tsx}").scanSync({ cwd: REPO })];
  return new Map(
    paths
      .filter((path) => !/\.(?:test|spec)\.tsx?$|\/(?:node_modules|__tests__)\//.test(path))
      .map((path) => [path, readFileSync(resolve(REPO, path), "utf8")] as const),
  );
}

describe("globals-written-by-platform-or-jobs for fx_rates (context-map.md §5, DS-90)", () => {
  test("only a job body writes fx_rates in application code", () => {
    const sources = applicationSources();
    expect(WRITE.test(sources.get("apps/api/src/services/fx/jobs/daily.ts") ?? "")).toBe(true);
    expect(fxRatesWriters(sources)).toEqual([]);
  });

  test("a planted write outside a job body is named, and a read or a platform write is not", () => {
    expect(
      fxRatesWriters([
        ["apps/api/src/services/fx/load.ts", "await db\n  .insert(fxRates).values(rows)"],
        ["apps/api/src/services/ledger/fx.ts", "sql`UPDATE public.fx_rates set rate = 1`"],
        ["packages/db/src/queries/fx_rates.ts", "db.delete(schema.fxRates)"],
        ["apps/api/src/services/fx/read.ts", "db.select().from(fxRates)"],
        ["apps/api/src/services/platform/fx.ts", "db.update(fxRates)"],
        ["apps/api/src/services/fx/jobs/daily.ts", "db.insert(fxRates)"],
      ]),
    ).toEqual([
      "apps/api/src/services/fx/load.ts",
      "apps/api/src/services/ledger/fx.ts",
      "packages/db/src/queries/fx_rates.ts",
    ]);
  });
});
