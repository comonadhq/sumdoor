import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const REPO = resolve(import.meta.dir, "../../../../../..");
const DRIZZLE_WRITE = /\.update\(\s*(?:\w+\.)?spaces\s*\)\s*\.set\(\s*\{[^}]*\bbaseCurrency\b/;
const SQL_WRITE =
  /\bupdate\s+(?:only\s+)?"?(?:public"?\."?)?spaces\b[^;`]*\bset\b[^;`]*\bbase_currency\b\s*=/i;
const QUERY_FILE = "packages/db/src/queries/space_base_currency.ts";

function baseCurrencyWriters(files: Iterable<readonly [path: string, source: string]>): string[] {
  return [...files]
    .filter(([, source]) => DRIZZLE_WRITE.test(source) || SQL_WRITE.test(source))
    .map(([path]) => path)
    .filter((path) => !path.startsWith("apps/api/src/services/access/"));
}

function applicationSources(): ReadonlyMap<string, string> {
  const paths = [...new Bun.Glob("{apps,packages}/*/src/**/*.{ts,tsx}").scanSync({ cwd: REPO })];
  return new Map(
    paths
      .filter((path) => !/\.(?:test|spec)\.tsx?$|\/(?:node_modules|__tests__)\//.test(path))
      .map((path) => [path, readFileSync(resolve(REPO, path), "utf8")] as const),
  );
}

describe("[control:B12-S3-ONE-WRITER] the writers of spaces.base_currency (ADR 0003 D4)", () => {
  test("outside Access only one query writes it, and only the recompute calls that query", () => {
    const sources = applicationSources();
    expect(baseCurrencyWriters(sources)).toEqual([QUERY_FILE]);
    const callers = [...sources]
      .filter(([path, source]) => path !== QUERY_FILE && source.includes("writeSpaceBaseCurrency"))
      .map(([path]) => path);
    expect(callers).toEqual(["apps/api/src/services/ledger/jobs/recompute-base.ts"]);
  });

  test("a planted write outside Access is named, and a read or a write of another column is not", () => {
    expect(
      baseCurrencyWriters([
        ["apps/api/src/services/fx/a.ts", "db.update(spaces).set({ baseCurrency })"],
        ["apps/jobs/src/b.ts", "db\n  .update(schema.spaces)\n  .set({ name, baseCurrency: to })"],
        ["packages/db/src/c.ts", "sql`update public.spaces set name = 1, base_currency = 'EUR'`"],
        ["packages/db/src/d.ts", "db.update(spaces).set({ name }); const { baseCurrency } = row;"],
        ["packages/db/src/e.ts", "sql`select base_currency from public.spaces`"],
        ["apps/api/src/services/access/profile.ts", "db.update(spaces).set({ baseCurrency })"],
      ]),
    ).toEqual(["apps/api/src/services/fx/a.ts", "apps/jobs/src/b.ts", "packages/db/src/c.ts"]);
  });
});
