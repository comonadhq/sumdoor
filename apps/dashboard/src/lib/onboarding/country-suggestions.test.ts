import { describe, expect, test } from "bun:test";

import {
  deriveLocaleAndTimezone,
  formatCountryOptions,
  formatCurrencyOptions,
  formatSampleNumber,
  pickSuggestedCountry,
  resolvePreviewLocale,
} from "./country-suggestions";

describe("onboarding country suggestion and formatting [control:onboarding-country]", () => {
  test("prefers valid x-vercel-ip-country header (including XK), ignores unknown values, and falls back to browser locale", () => {
    const available = new Set(["GB", "DE", "US", "XK"]);
    expect(
      pickSuggestedCountry({
        ipCountryHeader: "XK",
        browserLocales: ["en-GB"],
        availableCodes: available,
      }),
    ).toBe("XK");

    expect(
      pickSuggestedCountry({
        ipCountryHeader: "ZZ",
        browserLocales: ["de-DE"],
        availableCodes: available,
      }),
    ).toBe("DE");

    expect(
      pickSuggestedCountry({
        ipCountryHeader: "ZZ",
        browserLocales: [],
        availableCodes: available,
      }),
    ).toBeNull();
  });

  test("derives locale matching the chosen country region before localeDefault and browser first locale", () => {
    expect(
      deriveLocaleAndTimezone({
        countryCode: "DE",
        localeDefault: "de-DE",
        timezoneDefault: "Europe/Berlin",
        browserLocales: ["en-GB", "de-DE"],
        browserTimezone: "Europe/London",
      }),
    ).toEqual({ locale: "de-DE", timezone: "Europe/London" });

    expect(
      deriveLocaleAndTimezone({
        countryCode: "FR",
        localeDefault: "fr-FR",
        timezoneDefault: "Europe/Paris",
        browserLocales: ["en-GB"],
        browserTimezone: "",
      }),
    ).toEqual({ locale: "fr-FR", timezone: "Europe/Paris" });
  });

  test("names and collates countries and currencies via Intl.DisplayNames and Intl.Collator", () => {
    const countries = formatCountryOptions(
      [
        { code: "GB", currencyDefault: "GBP", localeDefault: "en-GB", timezoneDefault: null },
        { code: "DE", currencyDefault: "EUR", localeDefault: "de-DE", timezoneDefault: null },
      ],
      "en-GB",
    );
    expect(countries.map((c) => c.code)).toEqual(["DE", "GB"]);
    expect(countries[0]?.displayName).toBe("Germany");
    expect(countries[1]?.displayName).toBe("United Kingdom");

    const currencies = formatCurrencyOptions(
      [
        { code: "USD", exponent: 2 },
        { code: "GBP", exponent: 2 },
      ],
      "en-GB",
    );
    expect(currencies.map((c) => c.code)).toEqual(["GBP", "USD"]);
    expect(currencies[0]?.displayName).toBe("British Pound");
  });

  test("validates editable preview locale and formats currency-neutral numbers without throwing", () => {
    expect(resolvePreviewLocale("de-de", "en-GB")).toBe("de-DE");
    expect(resolvePreviewLocale("en-", "en-GB")).toBe("en-GB");
    expect(resolvePreviewLocale("e", "en-GB")).toBe("en-GB");
    expect(resolvePreviewLocale("", "en-GB")).toBe("en-GB");
    expect(formatSampleNumber("de-DE", 1234.5)).toBe("1.234,50");
    expect(formatSampleNumber("en-GB", 1234.5)).toBe("1,234.50");
  });
});
