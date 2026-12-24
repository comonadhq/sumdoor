import { describe, expect, test } from "bun:test";

import { CATEGORY_COLOURS, type CategoryColour } from "@sumdoor/db/vocabularies";

import { categoryColour } from "./index";

const GOLDEN: readonly (readonly [slug: string, colour: CategoryColour])[] = [
  ["cash", "chart-1"],
  ["salary", "chart-2"],
  ["taxes", "chart-2"],
  ["rent", "chart-3"],
  ["0b7c9d52-5a0e-4a53-9f0e-0f7a4a6f7c11", "chart-3"],
  ["mortgage", "chart-4"],
  ["bank-fees", "chart-5"],
  ["housing", "chart-6"],
  ["council-tax", "chart-7"],
  ["groceries", "chart-7"],
  ["water", "chart-8"],
];

describe("[control:B10-S3-COLOUR] categoryColour", () => {
  test.each(GOLDEN)("%s is %s on every call", (slug, colour) => {
    expect([categoryColour(slug), categoryColour(slug)]).toEqual([colour, colour]);
  });

  test("the golden pairs reach each of the eight tokens", () => {
    expect([...new Set(GOLDEN.map(([, colour]) => colour))].sort()).toEqual([...CATEGORY_COLOURS]);
  });

  test("a thousand slugs give only the eight tokens, and each token at least once", () => {
    const colours = new Set(
      Array.from({ length: 1000 }, (_, n) => categoryColour(`category-${n}`)),
    );
    expect([...colours].sort()).toEqual([...CATEGORY_COLOURS]);
  });
});
