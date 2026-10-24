export type Currency = "GBP" | "EUR" | "USD" | "CAD" | "AUD" | "CHF" | "JPY";

const EXPONENT: Record<Currency, number> = {
  GBP: 2,
  EUR: 2,
  USD: 2,
  CAD: 2,
  AUD: 2,
  CHF: 2,
  JPY: 0,
};

export const USERS_LOCALE = "en-GB";

function formatter(currency: Currency, locale: string, sign: "exceptZero" | "never") {
  const exponent = EXPONENT[currency];
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency,
    currencyDisplay: "symbol",
    signDisplay: sign,
    minimumFractionDigits: exponent,
    maximumFractionDigits: exponent,
  });
}

function major(amountMinor: number, currency: Currency): number {
  return amountMinor / 10 ** EXPONENT[currency];
}

export function formatAmount(amountMinor: number, currency: Currency, locale = USERS_LOCALE) {
  return formatter(currency, locale, "exceptZero").format(major(amountMinor, currency));
}

export function spokenAmount(amountMinor: number, currency: Currency, locale = USERS_LOCALE) {
  const figure = formatter(currency, locale, "never").format(major(amountMinor, currency));
  if (amountMinor < 0) return `minus ${figure}`;
  if (amountMinor > 0) return `plus ${figure}`;
  return figure;
}

export function unitsRun(amountMinor: number, currency: Currency, locale = USERS_LOCALE) {
  const parts = formatter(currency, locale, "exceptZero").formatToParts(
    major(amountMinor, currency),
  );
  return parts.reduce(
    (width, part) => (part.type === "integer" ? 0 : width + part.value.length),
    0,
  );
}

export function columnPads(
  rows: readonly { amountMinor: number; currency: Currency }[],
  locale = USERS_LOCALE,
): number[] {
  const runs = rows.map((row) => unitsRun(row.amountMinor, row.currency, locale));
  const longest = Math.max(0, ...runs);
  return runs.map((run) => longest - run);
}
