import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { normaliseDescriptor } from "../index";

test("[control:B18-NAMES] synthetic CSV keeps raw text, display spelling and matching keys", () => {
  const csv = readFileSync(new URL("../../goldens/descriptors.csv", import.meta.url), "utf8");
  const rows = csv.trim().split(/\r?\n/).slice(1);
  expect(rows).toHaveLength(30);
  for (const row of rows) {
    const [rawDescriptor, tidyDescriptor, normalized] = row.split(",");
    if (!rawDescriptor || !tidyDescriptor || !normalized) throw new Error(row);
    expect(normaliseDescriptor(rawDescriptor)).toEqual({
      rawDescriptor,
      tidyDescriptor,
      normalized,
    });
  }
});

test("space and case folding leave the original code points alone", () => {
  const rawDescriptor = " \tSQ  *Cafe\u0301\u00a0Vert\n#1234  ";
  expect(normaliseDescriptor(rawDescriptor)).toEqual({
    rawDescriptor,
    tidyDescriptor: "Café Vert",
    normalized: "cafe vert",
  });
});
