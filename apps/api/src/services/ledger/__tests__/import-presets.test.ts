import { expect, test } from "bun:test";
import { join } from "node:path";

import { listTransactionPresets } from "@sumdoor/db/queries/imports";
import { currencies } from "@sumdoor/db/schema";
import { openRoleTestDb } from "@sumdoor/db/test/roles";
import { parseImport, readCsv, transactionPresetSchema } from "@sumdoor/import";
import { decimalToMinor } from "@sumdoor/ledger/money";

const goldens = join(import.meta.dir, "../../../../../../packages/import/goldens");
const openings = new Map([
  ["starling", new Map([["GBP", 150000]])],
  [
    "revolut",
    new Map([
      ["GBP", 0],
      ["EUR", 0],
      ["USD", 0],
    ]),
  ],
  [
    "wise",
    new Map([
      ["GBP", 0],
      ["EUR", 0],
      ["USD", 0],
    ]),
  ],
]);

test("[control:B11-PRESETS] every stored transaction preset reproduces its independent golden rows", async () => {
  const helper = await openRoleTestDb();
  try {
    const { owner } = await helper.seededPersonas();
    await helper.withRolledBackRole({ role: "authenticated", userId: owner.userId }, async (tx) => {
      const codes = await tx.select().from(currencies);
      const exponents = new Map(codes.map(({ code, exponent }) => [code, exponent]));
      const presets = transactionPresetSchema(exponents)
        .array()
        .parse(await listTransactionPresets(tx));
      expect(presets).toHaveLength(8);
      expect(new Set(presets.map((p) => JSON.stringify([...p.mapping.header].sort()))).size).toBe(
        8,
      );
      for (const preset of presets) {
        const { slug, mapping } = preset;
        const source = Bun.file(join(goldens, slug + ".csv"));
        const file = readCsv(await source.bytes(), presets);
        if (file.kind !== "file") throw Error(slug + " " + file.reason);
        expect(file.preset?.slug).toBe(slug);
        expect(file.header).toEqual(mapping.header);
        expect(file.header_line).toBe(1);
        expect(file.encoding).toBe("utf-8");
        expect(file.delimiter).toBe(slug === "n26" ? "semicolon" : "comma");
        const options = { loadDate: "2026-12-28", currencies: exponents };
        const result = parseImport(file, options);
        if (result.kind !== "preview") throw Error(slug + " " + result.kind);
        expect(result.choices).toEqual([]);
        expect(result.omitted).toEqual([]);
        expect(result.invalid).toEqual([]);
        expect(result.skipped).toEqual(slug === "revolut" ? [5, 6] : []);
        expect(result.rows).toEqual(await Bun.file(join(goldens, slug + ".rows.json")).json());
        const separator = file.delimiter === "semicolon" ? ";" : ",";
        for (const header of [file.header.slice(1), [...file.header, "extra"]]) {
          const changed = readCsv(new TextEncoder().encode(header.join(separator)), presets);
          expect(changed.kind === "file" && changed.preset === undefined).toBe(true);
        }
        const opening = openings.get(slug);
        if (!opening) continue;
        const balances = new Map(opening);
        const rows = new Map(result.rows.map((row) => [row.line, row]));
        expect(result.rowOrder).toBe("ascending");
        for (const { line, cells } of file.records) {
          const value = (key?: string) => cells[file.header.indexOf(key ?? "")] ?? "";
          const code = mapping.currency_code ?? value(mapping.currency);
          const prior = balances.get(code);
          const exponent = exponents.get(code);
          if (prior === undefined || exponent === undefined)
            throw Error("Missing opening or currency");
          const net = rows.get(line)?.amountMinor;
          if (result.skipped.includes(line)) expect(net).toBeUndefined();
          else
            expect(net).toBe(
              decimalToMinor(value(mapping.amount), exponent) -
                Math.abs(decimalToMinor(value(mapping.fee) || "0", exponent)),
            );
          const balance = decimalToMinor(value(mapping.balance), exponent);
          expect(prior + (net ?? 0)).toBe(balance);
          balances.set(code, balance);
        }
      }
    });
  } finally {
    await helper.close();
  }
});
