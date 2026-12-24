import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { gitEnv } from "./never-name";

const ROOT = resolve(import.meta.dir, "..");
const BASELINE = "tooling/market-defaults.baseline.txt";

// Source: ADR 0012 D1; docs/product/blocks/B10.md, Contracts › Reference files and the generator.
const EXEMPT = [
  "packages/supabase/supabase/seed/**",
  "packages/e2e/fixtures/**",
  "packages/i18n/locales.json",
  "packages/i18n/messages/**",
  "packages/supabase/supabase/seed.sql",
  "packages/supabase/supabase/migrations/**",
  "**/*.test.{ts,tsx,sql}",
  "**/*.spec.ts",
  "**/*.{md,mdx}",
].map((pattern) => new Bun.Glob(pattern));

const QUOTES = ["'", '"', "`"];
const DEFAULTS = [
  ["G", "BP"].join(""),
  ["G", "B"].join(""),
  ["Europe", "London"].join("/"),
  ["en-G", "B"].join(""),
];
const TAX_YEAR = ["6", "April"].join(" ");
const TAX_YEAR_START = new RegExp(`(?<!\\d)${TAX_YEAR}`);
const QUOTED = DEFAULTS.flatMap((value) => QUOTES.map((quote) => `${quote}${value}${quote}`));

const scanned = (path: string): boolean => !EXEMPT.some((glob) => glob.match(path));

const literalsIn = (source: string): string[] => [
  ...QUOTED.filter((literal) => source.includes(literal)),
  ...(TAX_YEAR_START.exec(source) ?? []),
];

function filesWithMarketLiteral(): string[] {
  return execFileSync(
    "git",
    ["ls-files", "-co", "--exclude-standard", "-z", "apps", "packages", "tooling"],
    { cwd: ROOT, encoding: "utf8", env: gitEnv(), maxBuffer: 64 * 1024 * 1024 },
  )
    .split("\0")
    .filter((path) => path !== "" && scanned(path) && existsSync(join(ROOT, path)))
    .filter((path) => literalsIn(readFileSync(join(ROOT, path), "utf8")).length > 0)
    .sort();
}

const baseline = readFileSync(join(ROOT, BASELINE), "utf8")
  .split("\n")
  .filter((line) => line !== "");

describe("[control:B10-S2-MARKET-LITERALS] market defaults", () => {
  test("only the files of the baseline hold a market literal, and each of them still does", () => {
    expect(filesWithMarketLiteral()).toEqual(baseline.map((line) => line.split(" ")[0] ?? ""));
  });

  test("the baseline names an issue for each file, and no file of the seeds or their generator", () => {
    for (const line of baseline) expect(line).toMatch(/^\S+ #\d+$/);
    expect(baseline.join("\n")).not.toMatch(
      /seed-reference|packages\/categories|services\/platform/,
    );
  });

  test.each([...QUOTED, TAX_YEAR])("planted: %s reds in code", (literal) => {
    expect(literalsIn(`const market = ${literal};`)).toContain(literal);
  });

  test("the first day of the GB tax year reds, and a later day that ends in the same digit passes", () => {
    expect(literalsIn(`starts on ${TAX_YEAR}`)).toEqual([TAX_YEAR]);
    expect(literalsIn(`due on 1${TAX_YEAR} or 2${TAX_YEAR}`)).toEqual([]);
  });

  test("this file holds no market literal of its own", () => {
    expect(literalsIn(readFileSync(import.meta.path, "utf8"))).toEqual([]);
  });

  test("a longer word that holds a literal's letters passes", () => {
    expect(literalsIn("const codes = ['GBX', 'EGB']; // 16 Apr")).toEqual([]);
  });

  test("scans code, styles and configuration, and skips the listed places", () => {
    const paths = {
      "apps/api/src/mcp/server.ts": true,
      "packages/supabase/supabase/schemas/31_markets.sql": true,
      "packages/email/src/components/layout.tsx": true,
      "packages/supabase/supabase/seed/markets/gb.sql": false,
      "packages/supabase/supabase/seed.sql": false,
      "packages/supabase/supabase/migrations/20261009100300_currencies_data.sql": false,
      "packages/i18n/locales.json": false,
      "packages/i18n/messages/en-GB/shell.json": false,
      "packages/supabase/supabase/tests/markets.test.sql": false,
      "tooling/seed-reference.test.ts": false,
      "packages/db/README.md": false,
    };
    expect(Object.fromEntries(Object.keys(paths).map((path) => [path, scanned(path)]))).toEqual(
      paths,
    );
  });
});
