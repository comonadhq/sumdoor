import { SOURCE_LOCALE } from "@sumdoor/i18n";

export interface CountryOptionRow {
  readonly code: string;
  readonly currencyDefault: string | null;
  readonly localeDefault: string | null;
  readonly timezoneDefault: string | null;
}

export interface CurrencyOptionRow {
  readonly code: string;
  readonly exponent: number;
}

export interface FormattedCountryOption extends CountryOptionRow {
  readonly displayName: string;
}

export interface FormattedCurrencyOption extends CurrencyOptionRow {
  readonly displayName: string;
}

const REGION_CODE = /^[A-Z]{2}$/;

function extractRegionFromLocale(tag: string): string | null {
  try {
    const region = new Intl.Locale(tag).maximize().region;
    if (region !== undefined && REGION_CODE.test(region)) return region;
    return null;
  } catch {
    return null;
  }
}

export function pickSuggestedCountry({
  ipCountryHeader,
  browserLocales,
  availableCodes,
}: {
  readonly ipCountryHeader: string | null | undefined;
  readonly browserLocales: readonly string[];
  readonly availableCodes: ReadonlySet<string>;
}): string | null {
  const fromHeader = ipCountryHeader?.trim().toUpperCase() ?? "";
  if (REGION_CODE.test(fromHeader) && availableCodes.has(fromHeader)) {
    return fromHeader;
  }
  for (const tag of browserLocales) {
    const region = extractRegionFromLocale(tag);
    if (region !== null && availableCodes.has(region)) {
      return region;
    }
  }
  return null;
}

export function deriveLocaleAndTimezone({
  countryCode,
  localeDefault,
  timezoneDefault,
  browserLocales,
  browserTimezone,
}: {
  readonly countryCode: string;
  readonly localeDefault: string | null;
  readonly timezoneDefault: string | null;
  readonly browserLocales: readonly string[];
  readonly browserTimezone: string | null | undefined;
}): { readonly locale: string; readonly timezone: string } {
  const targetRegion = countryCode.toUpperCase();
  let matchedBrowserLocale: string | null = null;
  for (const tag of browserLocales) {
    const region = extractRegionFromLocale(tag);
    if (region === targetRegion) {
      matchedBrowserLocale = tag;
      break;
    }
  }

  const locale = matchedBrowserLocale ?? localeDefault ?? browserLocales[0] ?? SOURCE_LOCALE;
  const tzCandidate = browserTimezone?.trim() ?? "";
  const timezone = tzCandidate !== "" ? tzCandidate : (timezoneDefault ?? "UTC");

  return { locale, timezone };
}

export function resolvePreviewLocale(candidate: string, fallback: string): string {
  const trimmed = candidate.trim();
  if (trimmed === "") return fallback;
  try {
    const canonical = Intl.getCanonicalLocales(trimmed);
    const first = canonical[0];
    if (first === undefined) return fallback;
    new Intl.NumberFormat(first);
    return first;
  } catch {
    return fallback;
  }
}

export function formatSampleNumber(locale: string, value: number): string {
  try {
    return new Intl.NumberFormat(locale, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(value);
  } catch {
    return "1,234.50";
  }
}

export function formatCountryOptions(
  countries: readonly CountryOptionRow[],
  copyLocale: string,
): FormattedCountryOption[] {
  const displayNames = new Intl.DisplayNames([copyLocale], { type: "region" });
  const collator = new Intl.Collator(copyLocale, { sensitivity: "base" });
  return countries
    .map((country) => ({
      ...country,
      displayName: displayNames.of(country.code) ?? country.code,
    }))
    .sort((a, b) => collator.compare(a.displayName, b.displayName));
}

export function formatCurrencyOptions(
  currencies: readonly CurrencyOptionRow[],
  copyLocale: string,
): FormattedCurrencyOption[] {
  const displayNames = new Intl.DisplayNames([copyLocale], { type: "currency" });
  const collator = new Intl.Collator(copyLocale, { sensitivity: "base" });
  return currencies
    .map((currency) => ({
      ...currency,
      displayName: displayNames.of(currency.code) ?? currency.code,
    }))
    .sort((a, b) => collator.compare(a.displayName, b.displayName));
}
