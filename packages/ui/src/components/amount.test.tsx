import { expect, test } from "bun:test";

import { renderToStaticMarkup } from "react-dom/server";

import { Amount, formatAmount } from "./amount";

const signedLabel = ({ amount, sign }: { amount: string; sign: "minus" | "plus" | "unsigned" }) =>
  `${sign} ${amount}`;

test("[control:ui-money] exact minor digits survive exponents and locale formatting", () => {
  for (const [amountMinor, code, exponent, locale, text] of [
    [12345, "GBP", 2, "en-GB", "+£123.45"],
    [-12345, "USD", 2, "en-GB", "-US$123.45"],
    [12345, "EUR", 2, "de-DE", "+123,45 €"],
    [12345, "JPY", 0, "en-GB", "+JP¥12,345"],
    [12345, "KWD", 3, "en-GB", "+KWD 12.345"],
    [0, "GBP", 2, "en-GB", "£0.00"],
    [1, "GBP", 2, "en-GB", "+£0.01"],
    [1, "GBP", 18, "en-GB", "+£0.000000000000000001"],
    [-9007199254740991, "KWD", 3, "en-GB", "-KWD 9,007,199,254,740.991"],
    [-1, "GBP", 2, "en-GB", "-£0.01"],
    [9007199254740991, "GBP", 2, "en-GB", "+£90,071,992,547,409.91"],
  ] as const) {
    expect(formatAmount({ amountMinor, currency: { code, exponent }, locale }).text).toBe(text);
  }
  const markup = renderToStaticMarkup(
    <Amount
      amountMinor={-12345}
      currency={{ code: "USD", exponent: 2 }}
      locale="en-GB"
      signedLabel={signedLabel}
    />,
  );
  expect(markup).toContain('aria-hidden="true">-US$123.45');
  expect(markup).toContain('select-none">minus US$123.45');
  expect(
    formatAmount({
      amountMinor: -12345,
      currency: { code: "GBP", exponent: 2 },
      locale: "en-GB",
      sign: "never",
    }),
  ).toEqual({ text: "£123.45", unsigned: "£123.45", trailingDigits: 3 });
  expect(
    formatAmount({
      amountMinor: 12345,
      currency: { code: "JPY", exponent: 0 },
      locale: "en-GB",
      sign: "never",
    }),
  ).toEqual({ text: "JP¥12,345", unsigned: "JP¥12,345", trailingDigits: 0 });
  const alignedJpy = renderToStaticMarkup(
    <Amount
      amountMinor={12345}
      currency={{ code: "JPY", exponent: 0 }}
      locale="en-GB"
      signedLabel={signedLabel}
      trailingDigits={3}
    />,
  );
  expect(alignedJpy).toContain("padding-inline-end:3ch");
  for (const exponent of [-1, 19, 1.5]) {
    expect(() =>
      formatAmount({ amountMinor: 100, currency: { code: "GBP", exponent }, locale: "en-GB" }),
    ).toThrow("exponent");
  }
});

test("[control:ui-mask] a masked amount discloses no digits or sign to either reader", () => {
  const markup = renderToStaticMarkup(
    <Amount
      amountMinor={-98765}
      currency={{ code: "GBP", exponent: 2 }}
      locale="en-GB"
      signedLabel={signedLabel}
      mask
      maskedLabel="Amount hidden"
    />,
  );
  expect(markup).toContain('aria-hidden="true">••••');
  expect(markup).toContain('select-none">Amount hidden');
  expect(markup).not.toContain("987");
  expect(markup).not.toContain("minus");
  expect(() =>
    formatAmount({ amountMinor: 0.5, currency: { code: "GBP", exponent: 2 }, locale: "en-GB" }),
  ).toThrow("safe integer");
});
