import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";

import {
  fingerprint,
  FingerprintError,
  type FingerprintErrorCode,
  normaliseFingerprintDescription,
} from "./fingerprint";

const ACCOUNT_A = "11111111-1111-4111-8111-111111111111";
const ACCOUNT_B = "22222222-2222-4222-8222-222222222222";
const HEX64 = /^[0-9a-f]{64}$/;

function referenceSha256(
  accountId: string,
  amountMinor: number,
  currency: string,
  normalisedDescription: string,
): string {
  const payload = [
    accountId.toLowerCase(),
    amountMinor === 0 ? "0" : String(amountMinor),
    currency.toUpperCase(),
    normalisedDescription,
  ].join("\u001f");
  return createHash("sha256").update(payload, "utf8").digest("hex");
}

function expectFingerprintError(
  fn: () => unknown,
  code: FingerprintErrorCode,
  forbiddenSubstrings: readonly string[],
): void {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(FingerprintError);
  if (caught instanceof FingerprintError) {
    expect(caught.code).toBe(code);
    for (const secret of forbiddenSubstrings) {
      expect(caught.message).not.toContain(secret);
    }
  }
}

describe("[control:B07-S4-FINGERPRINT] normaliseFingerprintDescription and fingerprint", () => {
  test("is deterministic, returns 64 lower-case hex characters, and matches SHA-256 over U+001F-joined parts", () => {
    const first = fingerprint({
      accountId: ACCOUNT_A,
      amountMinor: -1250,
      currency: "GBP",
      description: "TESCO STORES 1234",
    });
    const second = fingerprint({
      accountId: ACCOUNT_A,
      amountMinor: -1250,
      currency: "GBP",
      description: "TESCO STORES 1234",
    });

    expect(first).not.toBeNull();
    expect(first).toBe(second);
    expect(first).toMatch(HEX64);
    expect(first).toBe(referenceSha256(ACCOUNT_A, -1250, "GBP", "tesco stores 1234"));
  });

  test("treats case, whitespace, control characters, and Unicode NFKC equivalents as the same value", () => {
    const canonical = fingerprint({
      accountId: ACCOUNT_A,
      amountMinor: -4200,
      currency: "EUR",
      description: "café file 123",
    });

    expect(
      fingerprint({
        accountId: ACCOUNT_A.toUpperCase(),
        amountMinor: -4200,
        currency: "eur",
        description: "  CAF\u0045\u0301\t\n\r\u0000\u001f\u007f\u0085\u00a0\uFB01LE   123  ",
      }),
    ).toBe(canonical);

    expect(normaliseFingerprintDescription("  ＴＥＳＴ\u0007\u000b\u3000STORE  ")).toBe(
      "test store",
    );
  });

  test("distinguishes PENDING prefix, digits, Account, sign, and currency", () => {
    const base = fingerprint({
      accountId: ACCOUNT_A,
      amountMinor: -1500,
      currency: "GBP",
      description: "TESCO STORES 1234",
    });

    const withPending = fingerprint({
      accountId: ACCOUNT_A,
      amountMinor: -1500,
      currency: "GBP",
      description: "PENDING TESCO STORES 1234",
    });
    const otherDigit = fingerprint({
      accountId: ACCOUNT_A,
      amountMinor: -1500,
      currency: "GBP",
      description: "TESCO STORES 1235",
    });
    const otherAccount = fingerprint({
      accountId: ACCOUNT_B,
      amountMinor: -1500,
      currency: "GBP",
      description: "TESCO STORES 1234",
    });
    const otherSign = fingerprint({
      accountId: ACCOUNT_A,
      amountMinor: 1500,
      currency: "GBP",
      description: "TESCO STORES 1234",
    });
    const otherCurrency = fingerprint({
      accountId: ACCOUNT_A,
      amountMinor: -1500,
      currency: "EUR",
      description: "TESCO STORES 1234",
    });

    expect(withPending).not.toBe(base);
    expect(otherDigit).not.toBe(base);
    expect(otherAccount).not.toBe(base);
    expect(otherSign).not.toBe(base);
    expect(otherCurrency).not.toBe(base);
  });

  test("returns null for empty, whitespace-only, control-only, null, or undefined descriptions", () => {
    for (const description of [
      "",
      "   ",
      "\t\n\r\u00a0",
      "\u0000\u001f\u007f\u009f",
      null,
      undefined,
    ]) {
      expect(
        fingerprint({
          accountId: ACCOUNT_A,
          amountMinor: -100,
          currency: "USD",
          description,
        }),
      ).toBeNull();
    }
  });

  test("[control:B08-S5-FINGERPRINT-NULL] gives null for a null amount, and still refuses its other malformed parts", () => {
    const unknown = { accountId: ACCOUNT_A, amountMinor: null, currency: "GBP" };
    for (const description of ["TESCO STORES 1234", "", null]) {
      expect(fingerprint({ ...unknown, description })).toBeNull();
    }
    expectFingerprintError(
      () => fingerprint({ ...unknown, accountId: "not-a-uuid", description: "shop" }),
      "invalid_account_id",
      ["not-a-uuid"],
    );
    expectFingerprintError(
      () => fingerprint({ ...unknown, currency: "GB", description: "shop" }),
      "invalid_currency",
      ["shop"],
    );
    expectFingerprintError(
      () => Reflect.apply(fingerprint, undefined, [{ ...unknown, amountMinor: undefined }]),
      "invalid_amount_minor",
      ["undefined"],
    );
  });

  test("matches node:crypto SHA-256 across padding boundaries, multi-byte UTF-8, zero, and safe-integer limits", () => {
    const paddingBoundaries: readonly {
      readonly description: string;
      readonly expectedBytes: number;
    }[] = [
      { description: "x".repeat(9), expectedBytes: 55 },
      { description: "x".repeat(10), expectedBytes: 56 },
      { description: "x".repeat(17), expectedBytes: 63 },
      { description: "x".repeat(18), expectedBytes: 64 },
      { description: "x".repeat(73), expectedBytes: 119 },
      { description: "x".repeat(74), expectedBytes: 120 },
    ];
    for (const boundary of paddingBoundaries) {
      const payload = [ACCOUNT_A, "-999", "JPY", boundary.description].join("\u001f");
      expect(Buffer.byteLength(payload, "utf8")).toBe(boundary.expectedBytes);
      expect(
        fingerprint({
          accountId: ACCOUNT_A,
          amountMinor: -999,
          currency: "JPY",
          description: boundary.description,
        }),
      ).toBe(referenceSha256(ACCOUNT_A, -999, "JPY", boundary.description));
    }

    const cases: readonly { readonly amountMinor: number; readonly description: string }[] = [
      { amountMinor: 0, description: "a" },
      { amountMinor: -0, description: "a" },
      { amountMinor: Number.MAX_SAFE_INTEGER, description: "x".repeat(5) },
      { amountMinor: Number.MIN_SAFE_INTEGER, description: "x".repeat(64) },
      { amountMinor: -550, description: "МОСКВА 東京 🍜 café" },
    ];

    for (const entry of cases) {
      const normalised = normaliseFingerprintDescription(entry.description);
      expect(
        fingerprint({
          accountId: ACCOUNT_A,
          amountMinor: entry.amountMinor,
          currency: "JPY",
          description: entry.description,
        }),
      ).toBe(referenceSha256(ACCOUNT_A, entry.amountMinor, "JPY", normalised));
    }

    expect(
      fingerprint({ accountId: ACCOUNT_A, amountMinor: -0, currency: "GBP", description: "zero" }),
    ).toBe(
      fingerprint({ accountId: ACCOUNT_A, amountMinor: 0, currency: "GBP", description: "zero" }),
    );
  });

  test("refuses malformed accountId, non-safe-integer amountMinor, and invalid currency without leaking amounts", () => {
    expectFingerprintError(
      () =>
        fingerprint({
          accountId: "not-a-uuid",
          amountMinor: -100,
          currency: "GBP",
          description: "shop",
        }),
      "invalid_account_id",
      ["not-a-uuid", "-100"],
    );

    for (const badAmount of [12.5, Number.NaN, Number.POSITIVE_INFINITY, 9_007_199_254_740_992]) {
      expectFingerprintError(
        () =>
          fingerprint({
            accountId: ACCOUNT_A,
            amountMinor: badAmount,
            currency: "GBP",
            description: "shop",
          }),
        "invalid_amount_minor",
        [String(badAmount)],
      );
    }

    for (const badCurrency of ["GB", "GBPP", "123", ""]) {
      expectFingerprintError(
        () =>
          fingerprint({
            accountId: ACCOUNT_A,
            amountMinor: -100,
            currency: badCurrency,
            description: "shop",
          }),
        "invalid_currency",
        ["-100"],
      );
    }

    expectFingerprintError(
      () =>
        Reflect.apply(fingerprint, undefined, [
          { accountId: 12345, amountMinor: -100, currency: "GBP", description: "shop" },
        ]),
      "invalid_account_id",
      ["12345", "-100"],
    );

    expectFingerprintError(
      () =>
        Reflect.apply(fingerprint, undefined, [
          { accountId: ACCOUNT_A, amountMinor: -100, currency: Number.NaN, description: "shop" },
        ]),
      "invalid_currency",
      ["-100", "NaN"],
    );

    expectFingerprintError(
      () =>
        Reflect.apply(fingerprint, undefined, [
          { accountId: ACCOUNT_A, amountMinor: -100, currency: "GBP", description: 42 },
        ]),
      "invalid_description",
      ["-100", "42"],
    );

    expectFingerprintError(
      () => Reflect.apply(normaliseFingerprintDescription, undefined, [42]),
      "invalid_description",
      ["42"],
    );

    for (const badInput of [null, undefined, "bad", 42]) {
      expectFingerprintError(
        () => Reflect.apply(fingerprint, undefined, [badInput]),
        "invalid_input",
        ["bad", "42"],
      );
    }
  });
});
