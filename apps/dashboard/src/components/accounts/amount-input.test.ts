import { describe, expect, test } from "bun:test";

import { amountExample, minorFromInput } from "./amount-input";

describe("minorFromInput", () => {
  test.each([
    ["1234.5", "en-GB", 2, 123_450],
    [" 1,234.56 ", "en-GB", 2, 123_456],
    ["-20", "en-GB", 2, -2_000],
    ["\u221220.01", "en-GB", 2, -2_001],
    ["0", "en-GB", 2, 0],
    ["1.234,56", "de-DE", 2, 123_456],
    ["1\u202f234,56", "fr-FR", 2, 123_456],
    ["12,34,567", "en-IN", 2, 123_456_700],
    ["1500", "ja-JP", 0, 1_500],
    ["1.234", "en-GB", 3, 1_234],
  ])("reads %p in %s with exponent %i as %i", (text, locale, exponent, minor) => {
    expect(minorFromInput(text, locale, exponent)).toBe(minor);
  });

  test.each(["ar-EG", "fa-IR", "hi-IN", "mr-IN", "de-CH", "fr-FR", "en-GB"])(
    "reads the example that the form shows in %s",
    (locale) => {
      expect(minorFromInput(amountExample(locale, 2), locale, 2)).toBe(123_450);
      expect(minorFromInput(amountExample(locale, 3), locale, 3)).toBe(1_234_500);
    },
  );

  test.each([
    ["", "en-GB", 2],
    ["1,5", "en-GB", 2],
    ["1.5", "de-DE", 2],
    ["1.234", "en-GB", 2],
    ["1.5", "ja-JP", 0],
    ["ten", "en-GB", 2],
    ["1.2.3", "en-GB", 2],
    ["99999999999999999", "en-GB", 2],
  ])("refuses %p in %s with exponent %i", (text, locale, exponent) => {
    expect(minorFromInput(text, locale, exponent)).toBeNull();
  });
});
