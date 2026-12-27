import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { parseEcbHistory } from "@sumdoor/api/fx/ecb-history";

import { currencyCodesOf, renderSeed, replaceSeed } from "./seed-fx-rates";

const SEED_FILE = resolve(import.meta.dir, "../packages/supabase/supabase/seed/lanes/c.sql");
const HISTORY = [
  "Date,USD,BGN,GBP,ISK,",
  "2026-11-02,1.1216,N/A,0.8358,136.2,",
  "2026-10-30,1.1172,N/A,0.8338,136,",
  "2025-11-03,1.1514,1.9558,0.8771,N/A,",
  "2025-10-31,1.1554,1.9558,0.8816,144.8,",
  "2025-10-30,1.1602,1.9558,0.8815,144.6,",
].join("\n");
const history = parseEcbHistory(HISTORY, new Set(["GBP", "ISK", "USD"]));
const seed = renderSeed(history, "2026-12-24");

describe("tooling/seed-fx-rates.ts (B12 Contracts › Backfill)", () => {
  test("[control:B12-S1-SEED-RATES] renders each seeded day with its carried days, and none before or after the seeded months", () => {
    const days = seed.split("\n").filter((line) => line.startsWith("    (date"));
    expect(days).toHaveLength(366);
    expect(days.slice(0, 5)).toEqual([
      "    (date '2025-10-31', 'ecb', array[0.8816,144.8,1.1554]),",
      "    (date '2025-11-01', 'ecb-carry', array[0.8816,144.8,1.1554]),",
      "    (date '2025-11-02', 'ecb-carry', array[0.8816,144.8,1.1554]),",
      "    (date '2025-11-03', 'ecb', array[0.8771,null,1.1514]),",
      "    (date '2025-11-04', 'ecb-carry', array[0.8771,null,1.1514]),",
    ]);
    expect(days.slice(-2)).toEqual([
      "    (date '2026-10-30', 'ecb', array[0.8338,136,1.1172]),",
      "    (date '2026-10-31', 'ecb-carry', array[0.8338,136,1.1172])",
    ]);
  });

  test("[control:B12-S1-SEED-OWN-PART] a re-run replaces only its own part of the file", () => {
    const before = "-- Context: Ledger · Block: B12/S1 · Band: 25–29 · step 8 (seed)\n";
    const after = "\ndo $routes$\nbegin\n  perform 1;\nend\n$routes$;\n";
    const older = renderSeed(history, "2026-11-30");
    expect(older).not.toBe(seed);
    expect(replaceSeed(`${before}${older}${after}`, seed)).toBe(`${before}${seed}${after}`);
    expect(replaceSeed("", seed)).toBe(`${before}${seed}`);
    expect(replaceSeed(after, seed)).toBe(`${after}\n${seed}`);
  });

  test("refuses a history that does not reach the seeded months", () => {
    const short = parseEcbHistory("Date,USD\n2026-10-30,1.1172", new Set(["USD"]));
    expect(() => renderSeed(short, "2026-12-24")).toThrow(
      "The ECB history does not cover 2025-10-31 to 2026-10-31",
    );
  });

  test("reads the codes of the currencies migration and stops before the countries", () => {
    const codes = currencyCodesOf(
      "insert into public.currencies (code, exponent) values\n  ('GBP', 2),\n  ('XXX', 2);\ninsert into public.countries (code) values\n  ('GBR');\n",
    );
    expect([...codes]).toEqual(["GBP", "XXX"]);
  });

  test("the committed seed holds one part that the generator owns", () => {
    const rerun = replaceSeed(readFileSync(SEED_FILE, "utf8"), seed);
    expect(rerun).toContain(seed);
    expect(rerun.match(/^do \$fx_rates\$$/gm)).toHaveLength(1);
  });
});
