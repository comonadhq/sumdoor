import { describe, expect, test } from "bun:test";

import { CATEGORY_COLOURS, type CategoryColour } from "@sumdoor/db/vocabularies";

import { categoryColour } from "./index";

const GOLDEN: readonly (readonly [slug: string, colour: CategoryColour])[] = [
  ["taxes", "chart-1"],
  ["water", "chart-1"],
  ["council-tax", "chart-2"],
  ["0b7c9d52-5a0e-4a53-9f0e-0f7a4a6f7c11", "chart-2"],
  ["salary", "chart-3"],
  ["bank-fees", "chart-4"],
  ["income", "chart-5"],
  ["cash", "chart-6"],
  ["groceries", "chart-6"],
  ["mortgage", "chart-6"],
  ["rent", "chart-6"],
  ["medical-care", "chart-7"],
  ["housing", "chart-8"],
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

  test("the 676 slugs of two letters reach each of the eight tokens, each at least 60 times", () => {
    const letters = [..."abcdefghijklmnopqrstuvwxyz"];
    const colours = letters.flatMap((first) =>
      letters.map((second) => categoryColour(`${first}${second}`)),
    );
    const scarce = CATEGORY_COLOURS.filter(
      (token) => colours.filter((colour) => colour === token).length < 60,
    );
    expect(colours).toHaveLength(676);
    expect(scarce).toEqual([]);
  });
});
