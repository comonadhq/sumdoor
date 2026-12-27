import { expect, test } from "bun:test";

// Source: ADR 0012 D5, R13 Finding 10. Bun 1.4.5 exposes ICU but no CLDR version.
const LOCALES = [
  ["en-GB", "GBP", "-£1,234.56", "08/10/2026"],
  ["de-DE", "EUR", "-1.234,56 €", "08.10.26"],
  ["fr-FR", "EUR", "-1 234,56 €", "08/10/2026"],
  ["nl-NL", "EUR", "€ -1.234,56", "08-10-2026"],
  ["es-ES", "EUR", "-1234,56 €", "8/10/26"],
  ["it-IT", "EUR", "-1234,56 €", "08/10/26"],
  ["en-US", "USD", "-$1,234.56", "10/8/26"],
  ["en-CA", "CAD", "-$1,234.56", "2026-10-08"],
  ["fr-CA", "CAD", "-1 234,56 $", "2026-10-08"],
] as const;

test("R13 formatting data on the pinned runtime", () => {
  expect(process.versions.icu).toBe("78.3");
  expect(process.versions.cldr).toBeUndefined();
});

for (const [locale, currency, amount, date] of LOCALES) {
  test(`${locale} formats currency and a short calendar date in UTC`, () => {
    const money = new Intl.NumberFormat(locale, { style: "currency", currency });
    const day = new Intl.DateTimeFormat(locale, { dateStyle: "short", timeZone: "UTC" });
    expect(money.format(-1234.56).replace(/[\u00a0\u202f]/gu, " ")).toBe(amount);
    expect(day.format(Date.UTC(2026, 9, 8))).toBe(date);
  });
}
