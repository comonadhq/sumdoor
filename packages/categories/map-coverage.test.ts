import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const MAP_FILE = join(
  import.meta.dir,
  "../supabase/supabase/seed/reference/provider_category_map.csv",
);
const EVERY_MARKET = "*";

function fixtureCodes(file: string): readonly string[] {
  return readFileSync(join(import.meta.dir, "fixtures", file), "utf8")
    .split("\n")
    .filter((line) => line !== "" && !line.startsWith("#"));
}

function codesWithoutRow(
  provider: string,
  codes: readonly string[],
  csv: string,
): readonly string[] {
  const mapped = new Set(
    csv.split("\n").flatMap((line) => {
      const [rowProvider, code, country] = line.split(",");
      return rowProvider === provider && country === EVERY_MARKET ? [code] : [];
    }),
  );
  return codes.filter((code) => !mapped.has(code));
}

describe("[control:B10-S5-MAP-COVERAGE] each Provider code has a map row for every market", () => {
  const csv = readFileSync(MAP_FILE, "utf8");
  const plaid = fixtureCodes("plaid-pfc-v2-detailed.txt");
  const saltedge = fixtureCodes("saltedge-v6-personal.txt");

  test("the 127 detailed codes of Plaid PFC v2", () => {
    expect(plaid).toHaveLength(127);
    expect(codesWithoutRow("plaid_pfc_v2", plaid, csv)).toEqual([]);
  });

  test("the personal codes of Salt Edge v6", () => {
    expect(saltedge.length).toBeGreaterThan(0);
    expect(codesWithoutRow("saltedge_v6", saltedge, csv)).toEqual([]);
  });

  test("a code with no row, with a row of the other Provider or with a row of one market is named", () => {
    const planted = [
      "provider,provider_code,country,category,match",
      "plaid_pfc_v2,MAPPED,*,taxes,exact",
      "saltedge_v6,OTHER_PROVIDER,*,taxes,exact",
      "plaid_pfc_v2,ONE_MARKET,GB,taxes,exact",
    ].join("\n");
    expect(
      codesWithoutRow(
        "plaid_pfc_v2",
        ["MAPPED", "OTHER_PROVIDER", "ONE_MARKET", "PLANTED"],
        planted,
      ),
    ).toEqual(["OTHER_PROVIDER", "ONE_MARKET", "PLANTED"]);
  });
});
