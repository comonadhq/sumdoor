import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { gitEnv } from "./never-name";

const ROOT = resolve(import.meta.dir, "..");
const BASELINE = "tooling/market-defaults.baseline.txt";

// Source: ADR 0012 D1; docs/product/blocks/B10.md, Contracts › Reference files and the generator.
const EXEMPT = [
  "packages/*/goldens/**",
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
] as const;
const TAX_YEAR = ["6", "April"].join(" ");
const TAX_YEAR_START = new RegExp(`(?<![1-9])${TAX_YEAR}`);
const QUOTED = DEFAULTS.flatMap((value) => QUOTES.map((quote) => `${quote}${value}${quote}`));

const scanned = (path: string): boolean => !EXEMPT.some((glob) => glob.match(path));

const literalsIn = (source: string): string[] => [
  ...QUOTED.filter((literal) => source.includes(literal)),
  ...(TAX_YEAR_START.exec(source) ?? []),
];

function violations(root: string): string[] {
  const files = execFileSync(
    "git",
    ["ls-files", "-co", "--exclude-standard", "-z", "apps", "packages", "tooling"],
    { cwd: root, encoding: "utf8", env: gitEnv(), maxBuffer: 64 * 1024 * 1024 },
  )
    .split("\0")
    .filter((path) => path !== "" && scanned(path) && existsSync(join(root, path)))
    .filter((path) => literalsIn(readFileSync(join(root, path), "utf8")).length > 0)
    .sort();
  if (readFileSync(join(root, BASELINE), "utf8") !== "") files.push(BASELINE);
  return files;
}

function planted(source: string, { path = "tooling/new.ts", baseline = "" } = {}): string[] {
  const root = mkdtempSync(join(tmpdir(), "market-defaults-"));
  try {
    execFileSync("git", ["init", "--quiet"], { cwd: root, env: gitEnv() });
    mkdirSync(join(root, "tooling"));
    writeFileSync(join(root, BASELINE), baseline);
    mkdirSync(join(root, dirname(path)), { recursive: true });
    writeFileSync(join(root, path), source);
    return violations(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe("[control:B10-S2-MARKET-LITERALS] market defaults", () => {
  test("the repository has no market literals and an empty baseline", () => {
    expect(violations(ROOT)).toEqual([]);
  });

  test("[control:S546-NEW] a literal in an untracked file fails the gate", () => {
    expect(planted(`const market = "${DEFAULTS[0]}";`)).toEqual(["tooling/new.ts"]);
  });

  test("[control:S546-DATE] a zero-padded tax year start fails the gate", () => {
    expect(planted(`const start = "0${TAX_YEAR}";`)).toEqual(["tooling/new.ts"]);
  });

  test("[control:S546-BASELINE] a stale or matching baseline line always fails the gate", () => {
    const line = "tooling/new.ts #546\n";
    expect(planted("", { baseline: line })).toEqual([BASELINE]);
    expect(planted(TAX_YEAR, { baseline: line })).toEqual(["tooling/new.ts", BASELINE]);
  });

  test("the goldens exemption applies only at the package root", () => {
    const path = "packages/import/goldens/monzo.rows.json";
    expect(scanned(path)).toBe(false);
    expect(planted(JSON.stringify([{ currency: DEFAULTS[0] }]), { path })).toEqual([]);
    expect(scanned("packages/import/goldens/monzo.csv")).toBe(false);
    expect(scanned("packages/ledger/goldens/nested/rows.json")).toBe(false);
    expect(scanned("apps/api/goldens/monzo.csv")).toBe(true);
    expect(scanned("tooling/goldens/bad.ts")).toBe(true);
    expect(scanned("packages/a/b/goldens/bad.ts")).toBe(true);
    expect(scanned("packages/import/goldens.ts")).toBe(true);
    expect(scanned("packages/import/index.ts")).toBe(true);
    expect(scanned("packages/import/src/monzo.csv")).toBe(true);
    expect(scanned("packages/import/src/goldens/parser.ts")).toBe(true);
    expect(scanned("packages/import/src/parser.ts")).toBe(true);
  });

  test.each([...DEFAULTS, TAX_YEAR])("the import parser fails the gate on '%s'", (literal) => {
    const path = "packages/import/src/parser.ts";
    expect(planted(`const market = '${literal}';`, { path })).toEqual([path]);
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
