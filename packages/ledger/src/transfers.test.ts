import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { dayGap, pairKey } from "./candidates";
import { MoneyError } from "./money/errors";
import {
  AUTO_LINK_THRESHOLD,
  classifyTransferKind,
  deriveFxSpreadMinor,
  FX_TOLERANCE_PERCENT,
  planCashWithdrawal,
  scoreTransferCandidates,
  scoreTransfers,
  TRANSFER_FLOORS_MINOR,
  TRANSFER_WINDOWS,
  transferDecision,
  type TransferFee,
  transferFloorMinor,
  type TransferLeg,
  type TransferPair,
} from "./transfers";

const debit: TransferLeg = {
  id: "a",
  spaceId: "space",
  accountId: "current",
  accountKind: "checking",
  institutionId: "one",
  currency: "GBP",
  exponent: 2,
  amountMinor: -10000,
  effectiveDate: "2024-02-28",
  synthetic: false,
  status: "posted",
  originalAmountMinor: -10000,
  originalCurrency: "GBP",
};
const credit: TransferLeg = {
  ...debit,
  id: "b",
  accountId: "savings",
  accountKind: "savings",
  amountMinor: 10000,
  originalAmountMinor: 10000,
};
const fee: TransferFee = {
  ...debit,
  method: "fee",
  id: "fee",
  providerTxnId: "provider",
  manual: false,
  flowType: "fees_interest",
  transferId: null,
  amountMinor: -50,
};
const base = { code: "GBP", exponent: 2 };
const rateDate = debit.effectiveDate;
const conversion: TransferPair = {
  a: { ...debit, mode: "transfer" },
  b: {
    ...credit,
    currency: "EUR",
    amountMinor: 12250,
    originalCurrency: "EUR",
    originalAmountMinor: 12250,
    effectiveDate: "2024-03-06",
  },
  fx: {
    base,
    rates: new Map([
      ["EUR", { rate: "0.8", rateDate }],
      ["USD", { rate: "0.75", rateDate }],
    ]),
  },
  fees: [
    { ...fee, accountId: "usd", currency: "USD", amountMinor: -102, effectiveDate: "2024-03-04" },
  ],
};

function reverse({ a, b, ...rest }: TransferPair): TransferPair {
  return { ...rest, a: b, b: a, fees: rest.fees?.slice().reverse() };
}

function verdict(pair: TransferPair) {
  const [result] = scoreTransferCandidates([pair]);
  if (!result) throw new Error("missing verdict");
  expect(scoreTransferCandidates([reverse(pair)])).toEqual([result]);
  return result;
}

describe("[control:P8-PAIR] I2 transfer legs and typed windows", () => {
  test("a proposal contains only the true signal codes that pair storage accepts", () => {
    const result = verdict({
      a: { ...debit, mode: "transfer", hasTransferAccountName: true },
      b: { ...credit, pfc: "TRANSFER_IN_ACCOUNT_TRANSFER", ownIdentifierMatch: "iban" },
    });
    if (result.status !== "auto") throw new Error(result.status);
    expect(result.evidence).toEqual({
      same_institution: true,
      exact_amount: true,
      provider_transfer: true,
      own_account: true,
      account_name: true,
    });
    expect(result.score).toBe("1.0000");
  });

  test("all seven Kind rules, including the loan and ATM exceptions", () => {
    const card = { ...credit, accountKind: "credit_card" };
    const atm = { ...debit, transactionCode: "atm" };
    expect(classifyTransferKind(debit, card)).toBe("cc_payment");
    expect(classifyTransferKind(card, credit)).toBe("cash_advance");
    expect(classifyTransferKind(card, { ...card, id: "c" })).toBe("balance_transfer");
    for (const accountKind of ["loan", "mortgage"]) {
      expect(classifyTransferKind(card, { ...credit, accountKind })).toBe("loan_payment");
    }
    expect(classifyTransferKind(atm, { ...credit, accountKind: "cash" })).toBe("cash_withdrawal");
    expect(classifyTransferKind(atm, null)).toBe("standard");
    expect(classifyTransferKind(debit, credit)).toBe("transfer");
  });

  test("a credit card ATM debit to cash is a cash advance", () => {
    const card = { ...debit, accountKind: "credit_card", transactionCode: "atm" };
    expect(classifyTransferKind(card, { ...credit, accountKind: "cash" })).toBe("cash_advance");
  });

  test("an ATM debit can have a real cash leg in another currency", () => {
    const a = { ...debit, method: "card_atm" };
    const b = { ...conversion.b, accountKind: "cash" };
    expect(classifyTransferKind(a, b)).toBe("cash_withdrawal");
    expect(verdict({ ...conversion, a, b })).toMatchObject({
      kind: "cash_withdrawal",
      status: "auto",
      evidence: { within_fx_tolerance: true },
    });
  });

  test.each([{ mode: "fee" }, { method: "fee" }, { kind: "refund" }])(
    "the cash plan ignores ATM rows with %o",
    (change) => {
      const atm = { ...debit, transactionCode: "atm", ...change };
      expect(planCashWithdrawal(atm, [], "cash-id")).toEqual({ action: "none" });
    },
  );

  test("the cash plan only considers manual Accounts in the same Space and currency", () => {
    const atm = { ...debit, method: "card_atm" };
    const cash = {
      id: "cash",
      kind: "cash",
      spaceId: debit.spaceId,
      currency: "GBP",
      manual: true,
    };
    const ignored = [
      { ...cash, spaceId: "other" },
      { ...cash, manual: false },
      { ...cash, currency: "EUR" },
    ];
    expect(planCashWithdrawal(atm, ignored, "cash-id")).toEqual({
      action: "unallocated",
      kind: "standard",
      flowType: "discretionary_irregular",
      categoryId: "cash-id",
      sankeyNode: "cash_unallocated",
    });
    expect(planCashWithdrawal(atm, [cash], "cash-id")).toEqual({
      action: "match",
      accountId: "cash",
      kind: "cash_withdrawal",
    });
    expect(planCashWithdrawal(atm, [{ ...cash, id: "travel" }, cash], "cash-id")).toEqual({
      action: "choose",
      accountIds: ["cash", "travel"],
    });
    expect(() => planCashWithdrawal(atm, [], "")).toThrow("missing system Cash category");
  });

  test("both legs must be visible, unpaired, real and of opposite signs", () => {
    expect(verdict({ a: debit, b: credit }).status).toBe("suggested");
    const changes: Partial<TransferLeg>[] = [
      { id: debit.id },
      { accountId: debit.accountId },
      { spaceId: "other" },
      { transferId: "paired" },
      { amountMinor: null },
      { amountMinor: 0 },
      { amountMinor: -10000 },
      { synthetic: true },
      { held: true },
      { status: "excluded" },
      { status: "needs_review" },
      { supersededById: "posted" },
      { removedAt: "today" },
      { mergedIntoId: "canonical" },
      { method: "fee" },
      { mode: "fee" },
    ];
    for (const change of changes) {
      expect(verdict({ a: debit, b: { ...credit, ...change } })).toMatchObject({
        status: "refused",
        reason: "ineligible",
      });
    }
  });

  test.each(["2024-02-30", "2024-2-29", "2024-03-00", "2024-03-01-extra"])(
    "dayGap rejects the invalid date %s",
    (effectiveDate) => {
      expect(
        dayGap({ ...debit, effectiveDate }, { ...credit, effectiveDate: "2024-03-01" }),
      ).toBeNaN();
    },
  );

  test("a Transfer cannot use a date that rolls into the next month", () => {
    const a = { ...debit, effectiveDate: "2024-02-30" };
    const b = { ...credit, effectiveDate: "2024-03-01" };
    expect(verdict({ a, b })).toMatchObject({ status: "refused", reason: "window" });
  });

  test("a fee dated 2024-02-30 cannot explain a difference or reduce an FX spread", () => {
    const fees = [{ ...fee, effectiveDate: "2024-02-30" }];
    for (const pair of [
      { a: debit, b: { ...credit, amountMinor: 9950 }, fees },
      { ...conversion, fees },
    ]) {
      expect(verdict(pair)).toMatchObject({ status: "refused", reason: "invalid_fee" });
      expect(deriveFxSpreadMinor(pair)).toBeNull();
    }
  });

  test("inclusive day limits span leap day and missing Institution IDs do not prove equality", () => {
    for (const [institutionId, international, last, outside] of [
      ["one", false, "2024-02-29", "2024-03-01"],
      ["two", false, "2024-03-02", "2024-03-03"],
      [null, false, "2024-03-02", "2024-03-03"],
      ["one", true, "2024-03-06", "2024-03-07"],
    ] as const) {
      const a = { ...debit, institutionId: institutionId ? "one" : null };
      const b = { ...credit, institutionId };
      expect(verdict({ a, b: { ...b, effectiveDate: last }, international }).status).toBe(
        "suggested",
      );
      expect(verdict({ a, b: { ...b, effectiveDate: outside }, international })).toMatchObject({
        reason: "window",
      });
    }
    expect(verdict(conversion).status).toBe("auto");
    expect(
      verdict({ ...conversion, b: { ...conversion.b, effectiveDate: "2024-03-07" } }),
    ).toMatchObject({ reason: "window" });
  });

  test("domestic evidence requires no inferred Institution from an empty ID or a name", () => {
    for (const institutionId of [null, "", "   "]) {
      const a = { ...debit, institutionId, hasTransferAccountName: true };
      const b = { ...credit, institutionId, effectiveDate: "2024-03-02" };
      expect(verdict({ a, b })).toMatchObject({
        status: "suggested",
        evidence: { domestic: true, account_name: true },
      });
    }
  });

  test("a seeded floor requires a valid currency exponent", () => {
    expect(() => transferFloorMinor({ code: "GBP", exponent: -1 })).toThrow(MoneyError);
  });

  test("amounts in the same currency must use the same exponent", () => {
    expect(verdict({ a: debit, b: { ...credit, exponent: 3 } })).toMatchObject({
      status: "refused",
      reason: "amount",
    });
  });

  test("unknown currency or exponent cannot establish an amount match", () => {
    for (const change of [
      { currency: "XXX" },
      { currency: "" },
      { exponent: -1 },
      { exponent: 19 },
    ]) {
      expect(verdict({ a: { ...debit, ...change }, b: { ...credit, ...change } })).toMatchObject({
        status: "refused",
      });
    }
  });

  test("I17_loan_interest_once keeps lender interest out of a loan payment", () => {
    const b = { ...credit, accountKind: "loan" };
    expect(verdict({ a: { ...debit, mode: "transfer" }, b })).toMatchObject({
      kind: "loan_payment",
      status: "auto",
      feeTxnIds: [],
    });
    for (const interest of [{ method: "interest" }, { kind: "loan_interest" }]) {
      expect(verdict({ a: { ...debit, ...interest }, b })).toMatchObject({
        status: "refused",
        reason: "ineligible",
      });
    }
  });

  test("the floor is absolute, in minor units, with a one-major-unit fallback", () => {
    expect(transferFloorMinor({ code: "KWD", exponent: 3 })).toBe(1000n);
    expect(transferFloorMinor({ code: "VND", exponent: 0 })).toBe(1n);
    const a = { ...debit, currency: "JPY", exponent: 0 };
    const b = { ...credit, currency: "JPY", exponent: 0 };
    for (const sign of [-1, 1]) {
      expect(verdict({ a, b: { ...b, amountMinor: 10000 + sign * 100 } }).status).toBe("suggested");
      expect(verdict({ a, b: { ...b, amountMinor: 10000 + sign * 101 } })).toMatchObject({
        reason: "amount",
      });
    }
  });

  test.each([
    [
      "equal amounts and an unrelated USD fee",
      10000,
      { ...fee, currency: "USD", accountId: "usd" },
    ],
    ["equal amounts and a GBP fee", 10000, fee],
    ["a floor match and an unrelated GBP fee", 9999, { ...fee, accountId: "other" }],
    ["a floor match and an incorrect fee amount", 9999, fee],
    ["a fee in a different currency", 9950, { ...fee, currency: "USD" }],
    ["a fee on a third Account", 9950, { ...fee, accountId: "other" }],
    ["a blank Provider reference", 9950, { ...fee, providerTxnId: "   " }],
  ] as const)("refuses %s", (_, amountMinor, charge) => {
    expect(verdict({ a: debit, b: { ...credit, amountMinor }, fees: [charge] })).toMatchObject({
      status: "refused",
      reason: "invalid_fee",
    });
  });

  test("a fee must be an unpaired Provider charge with the Account exponent", () => {
    const b = { ...credit, amountMinor: 9950 };
    for (const change of [
      { manual: true },
      { transferId: "paired" },
      { flowType: "transfer" },
      { exponent: 0 },
    ]) {
      expect(verdict({ a: debit, b, fees: [{ ...fee, ...change }] })).toMatchObject({
        status: "refused",
        reason: "invalid_fee",
      });
    }
    expect(
      verdict({ a: debit, b: { ...b, effectiveDate: "2024-03-01" }, fees: [fee, fee] }),
    ).toMatchObject({ status: "refused", reason: "window" });
  });

  test("fees from either Account can explain the difference together", () => {
    const second = { ...fee, accountId: credit.accountId, id: "second", providerTxnId: "other" };
    expect(
      verdict({ a: debit, b: { ...credit, amountMinor: 9900 }, fees: [second, fee] }),
    ).toMatchObject({
      feeTxnIds: ["fee", "second"],
      evidence: { fee_explained: true },
    });
  });

  test("the linked SEPA and SWIFT debits explain the entire difference", () => {
    for (const [currency, charge] of [
      ["EUR", 50],
      ["USD", 2500],
    ] as const) {
      const pair = {
        a: { ...debit, currency },
        b: { ...credit, currency, amountMinor: 10000 - charge },
        fees: [{ ...fee, currency, amountMinor: -charge }],
      };
      expect(verdict(pair)).toMatchObject({
        feeTxnIds: ["fee"],
        evidence: { fee_explained: true },
      });
    }
    const bankFee = { ...fee, method: null, mode: "fee", amountMinor: -2500 };
    expect(
      verdict({ a: debit, b: { ...credit, amountMinor: 7500 }, fees: [bankFee] }),
    ).toMatchObject({
      evidence: { fee_explained: true },
    });
    for (const fees of [
      [fee, fee],
      [{ ...bankFee, mode: "normal" }],
      [{ ...fee, synthetic: true }],
      [{ ...fee, id: "a" }],
      [{ ...fee, providerTxnId: null }],
      [{ ...fee, spaceId: "other" }],
      [{ ...fee, amountMinor: null }],
    ]) {
      expect(verdict({ a: debit, b: credit, fees })).toMatchObject({ reason: "invalid_fee" });
    }
  });
});

describe("[control:P8-SPREAD] I2_transfer_legs_and_derived_spread", () => {
  test("I2_transfer_legs_and_derived_spread on day seven gives 10150 − 9902 = 248 pence", () => {
    const effectiveDate = "2026-01-05";
    const revolut = {
      a: {
        ...debit,
        effectiveDate,
        amountMinor: -10150,
        originalAmountMinor: -10150,
        mode: "transfer",
      },
      b: {
        ...credit,
        effectiveDate: "2026-01-12",
        currency: "EUR",
        originalCurrency: "EUR",
        amountMinor: 11650,
        originalAmountMinor: 11650,
      },
      fx: { base, rates: new Map([["EUR", { rate: "0.8500000000", rateDate: effectiveDate }]]) },
    };
    expect(verdict(revolut)).toEqual({
      status: "auto",
      kind: "transfer",
      score: "0.9000",
      outflowId: "a",
      inflowId: "b",
      evidence: { cross_currency: true, within_fx_tolerance: true, provider_transfer: true },
      fxRateDate: effectiveDate,
      fxSpreadMinor: 248,
      fxSpreadCurrency: "GBP",
      feeTxnIds: [],
    });
    expect(deriveFxSpreadMinor(reverse(revolut))).toBe(248);
  });

  test("multiple fees reduce the spread once each and never relax the gross tolerance", () => {
    const charges = [...(conversion.fees ?? []), { ...fee, id: "extra", providerTxnId: "second" }];
    expect(verdict({ ...conversion, fees: charges })).toMatchObject({
      feeTxnIds: ["extra", "fee"],
      fxSpreadMinor: 74,
    });
    const b = { ...conversion.b, amountMinor: 12000 };
    expect(verdict({ ...conversion, b, fees: charges })).toMatchObject({
      status: "refused",
      reason: "amount",
    });
  });

  test("the third-currency fee belongs to a separate Account", () => {
    for (const charge of conversion.fees ?? []) {
      expect([conversion.a.accountId, conversion.b.accountId]).not.toContain(charge.accountId);
    }
  });

  test("at one date, 10000 minus 9800 minus 76 (76.5 ties to even) is 124", () => {
    expect(deriveFxSpreadMinor(reverse(conversion))).toBe(124);
    expect(verdict(conversion)).toMatchObject({
      fxSpreadMinor: 124,
      fxRateDate: rateDate,
      fxSpreadCurrency: "GBP",
      feeTxnIds: ["fee"],
    });
    const fx = {
      base: { code: "CAD", exponent: 2 },
      rates: new Map([
        ["GBP", { rate: "1.5", rateDate }],
        ["EUR", { rate: "1.2", rateDate }],
        ["USD", { rate: "1", rateDate }],
      ]),
    };
    expect(deriveFxSpreadMinor({ ...conversion, fx })).toBe(198);
  });

  test.each([
    { originalAmountMinor: NaN },
    { originalAmountMinor: 0 },
    { originalAmountMinor: 10.5 },
    { originalAmountMinor: Number.MAX_SAFE_INTEGER + 1 },
    { originalCurrency: "   " },
    { originalCurrency: "XXX" },
    { originalCurrency: "gbp" },
  ])("an invalid original on either leg leaves no spread %o", (change) => {
    for (const leg of ["a", "b"] as const) {
      const pair = { ...conversion, [leg]: { ...conversion[leg], ...change } };
      expect(deriveFxSpreadMinor(pair)).toBeNull();
      expect(verdict(pair)).toMatchObject({ status: "auto", fxSpreadMinor: null });
    }
  });

  test("I10_missing_rate_blocks an invalid or absent rate for either leg or a linked fee", () => {
    const rates = new Map([["EUR", { rate: "0.8000000000", rateDate }]]);
    for (const fx of [
      { base, rates },
      { base: { code: "USD", exponent: 2 }, rates },
      ...["0", "-1", "0.80000000001", "10000000000", "bad"].map((rate) => ({
        base,
        rates: new Map([
          ["EUR", { rate, rateDate }],
          ["USD", { rate: "0.75", rateDate }],
        ]),
      })),
    ]) {
      expect(verdict({ ...conversion, fx })).toMatchObject({
        status: "refused",
        reason: "missing_rate",
      });
      expect(deriveFxSpreadMinor({ ...conversion, fx })).toBeNull();
    }
  });

  test("missing leg, original, fee rate or outflow rate never produces a cost", () => {
    const missing = [
      { ...conversion, a: { ...conversion.a, amountMinor: null } },
      { ...conversion, b: { ...conversion.b, originalCurrency: null } },
      { ...conversion, a: { ...conversion.a, originalAmountMinor: null } },
      { ...conversion, fx: { base, rates: new Map([["EUR", { rate: "0.8", rateDate }]]) } },
      {
        ...conversion,
        fx: {
          base,
          rates: new Map([["EUR", { rate: "0.8", rateDate: conversion.b.effectiveDate }]]),
        },
      },
    ];
    for (const pair of missing) expect(deriveFxSpreadMinor(pair)).toBeNull();
    expect(verdict({ ...conversion, fx: undefined })).toMatchObject({
      status: "refused",
      reason: "missing_rate",
    });
    expect(
      verdict({ ...conversion, b: { ...conversion.b, originalCurrency: null } }),
    ).toMatchObject({
      status: "auto",
      fxSpreadMinor: null,
      fxSpreadCurrency: null,
    });
  });

  test.each([
    { removedAt: "today" },
    { mergedIntoId: "canonical" },
    { supersededById: "replacement" },
    { status: "needs_review" },
    { status: "excluded" },
    { held: true },
    { amountMinor: -10000.5 },
    { amountMinor: -Infinity },
  ] as const)("spread ignores hidden or invalid legs %o", (change) => {
    expect(deriveFxSpreadMinor({ ...conversion, a: { ...conversion.a, ...change } })).toBeNull();
    const incoming =
      change.amountMinor === undefined ? change : { amountMinor: -change.amountMinor };
    expect(deriveFxSpreadMinor({ ...conversion, b: { ...conversion.b, ...incoming } })).toBeNull();
  });

  test("I2_transfer_legs_and_derived_spread rejects two synthetic legs even on a rebuild", () => {
    const pair = {
      ...conversion,
      a: { ...conversion.a, synthetic: true },
      b: { ...conversion.b, synthetic: true },
    };
    expect(verdict(pair)).toMatchObject({ status: "refused", reason: "ineligible" });
    expect(deriveFxSpreadMinor(pair)).toBeNull();
  });

  test("a confirmed synthetic mirror still has a spread", () => {
    const a = { ...conversion.a, transferId: "link" };
    const b = { ...conversion.b, transferId: "link", synthetic: true };
    expect(deriveFxSpreadMinor({ ...conversion, a, b })).toBe(124);
  });

  test("an overflow in one conversion leaves the rest of the batch intact", () => {
    const overflow = {
      a: { ...debit, id: "c", currency: "USD", amountMinor: -Number.MAX_SAFE_INTEGER },
      b: { ...credit, id: "d" },
      fx: { base, rates: new Map([["USD", { rate: "1.1", rateDate }]]) },
    };
    expect(scoreTransferCandidates([overflow, conversion])).toMatchObject([
      { status: "auto", fxSpreadMinor: 124 },
      { status: "refused", aId: "c", bId: "d" },
    ]);
    expect(deriveFxSpreadMinor(overflow)).toBeNull();
  });

  test("fees cannot push the spread outside the safe integer range", () => {
    const fees = [
      { ...fee, amountMinor: -Number.MAX_SAFE_INTEGER },
      { ...fee, id: "second", amountMinor: -250 },
    ];
    const pair = { ...conversion, fees };
    expect(deriveFxSpreadMinor(pair)).toBeNull();
    expect(verdict(pair)).toMatchObject({ status: "auto", fxSpreadMinor: null });
  });

  test("the larger of 3% and the base floor applies without rounding the ratio", () => {
    for (const [out, within, beyond] of [
      [10000, 9700, 9699],
      [1500, 1400, 1399],
      [10001, 10301, 10302],
    ] as const) {
      const pair = {
        a: { ...conversion.a, amountMinor: -out },
        b: { ...conversion.b, amountMinor: within },
        fx: { base, rates: new Map([["EUR", { rate: "1", rateDate }]]) },
      };
      expect(verdict(pair).status).toBe("auto");
      expect(verdict({ ...pair, b: { ...pair.b, amountMinor: beyond } })).toMatchObject({
        reason: "amount",
      });
    }
  });
});

describe("[control:P8-UNIQUE] bidirectional selection", () => {
  const a = { ...debit, mode: "transfer" };
  const b = credit;
  test("a unique pair must reach 0.9000 without rounding a score up", () => {
    expect(transferDecision("0.8999", true)).toEqual({
      status: "suggested",
      reason: "below_threshold",
    });
    expect(transferDecision("0.9000", true)).toEqual({ status: "auto" });
    expect(transferDecision("0.9000", false)).toEqual({ status: "suggested", reason: "ambiguous" });
    expect(() => transferDecision("1.0001", true)).toThrow(RangeError);
  });

  test("name alone stays open, 0.89 stays open, 0.90 can link", () => {
    expect(verdict({ a: { ...debit, hasTransferAccountName: true }, b })).toMatchObject({
      score: "0.8100",
      status: "suggested",
    });
    expect(verdict({ a, b: { ...b, amountMinor: 9999 } })).toMatchObject({
      score: "0.8900",
      status: "suggested",
      reason: "below_threshold",
    });
    expect(verdict({ a, b })).toMatchObject({ score: "0.9000", status: "auto" });
    for (const ownIdentifierMatch of ["iban", "last_four", "sort_code"] as const) {
      expect(verdict({ a: { ...debit, ownIdentifierMatch }, b })).toMatchObject({
        score: "0.9000",
        status: "auto",
      });
    }
  });

  test("directional Provider hints add weight once per leg and only after both gates", () => {
    const wrong = {
      a: { ...debit, pfc: "TRANSFER_IN_OTHER" },
      b: { ...b, pfc: "TRANSFER_OUT_OTHER" },
    };
    expect(verdict(wrong)).toMatchObject({ status: "suggested", score: "0.8000" });
    const hinted = {
      ...a,
      pfc: "TRANSFER_OUT_OTHER",
      transactionCode: "transfer",
      hasTransferAccountName: true,
    };
    expect(verdict({ a: hinted, b, international: true })).toMatchObject({
      score: "0.9000",
      evidence: { international: true, provider_transfer: true, account_name: true },
    });
    expect(verdict({ a: hinted, b: { ...b, effectiveDate: "2024-03-01" } })).toMatchObject({
      status: "refused",
      reason: "window",
    });
    expect(verdict({ a: hinted, b: { ...b, amountMinor: 10101 } })).toMatchObject({
      status: "refused",
      reason: "amount",
    });
  });

  test("a name cannot break a tie at the automatic link threshold", () => {
    const named = { ...b, id: "c", hasTransferAccountName: true };
    expect(
      scoreTransferCandidates([
        { a, b },
        { a, b: named },
      ]),
    ).toMatchObject([
      { score: "0.9000", status: "suggested", reason: "ambiguous" },
      { score: "0.9000", status: "suggested", reason: "ambiguous" },
    ]);
  });

  test("a name cannot lift a floor match to the automatic link threshold", () => {
    expect(
      verdict({ a, b: { ...b, amountMinor: 9999, hasTransferAccountName: true } }),
    ).toMatchObject({
      score: "0.8900",
      status: "suggested",
      reason: "below_threshold",
    });
  });

  test("conflicting snapshots of the same pair cannot pick a winner by input order", () => {
    const pairs = [
      { a, b },
      { a: debit, b },
    ];
    expect(scoreTransferCandidates(pairs)).toEqual(
      scoreTransferCandidates(pairs.slice().reverse()),
    );
    expect(scoreTransferCandidates(pairs)).toMatchObject([
      { status: "refused", reason: "conflicting_pair" },
    ]);
  });

  test("the same pair refuses changes to a leg, a rate or the international flag", () => {
    const rates = new Map(conversion.fx?.rates);
    rates.set("EUR", { rate: "0.8000000001", rateDate });
    for (const other of [
      { ...conversion, a: { ...conversion.a, accountId: "other" } },
      { ...conversion, fx: { base, rates } },
      { ...conversion, international: true },
    ]) {
      const result = scoreTransferCandidates([conversion, other]);
      expect(result).toEqual([
        { status: "refused", reason: "conflicting_pair", aId: "a", bId: "b" },
      ]);
      expect(scoreTransferCandidates([reverse(other), reverse(conversion)])).toEqual(result);
    }
    const reordered = new Map([...(conversion.fx?.rates ?? [])].reverse());
    expect(
      scoreTransferCandidates([
        conversion,
        reverse({ ...conversion, fx: { base, rates: reordered } }),
      ]),
    ).toEqual([verdict(conversion)]);
  });

  test("a tie on either leg blocks both, a lower score loses, and a refusal survives reversal", () => {
    const c = { ...b, id: "c" };
    const d = { ...a, id: "d" };
    for (const competitor of [
      { a, b: c },
      { a: d, b },
    ]) {
      const pairs = [{ a, b }, competitor];
      const results = scoreTransferCandidates(pairs);
      expect(results).toMatchObject([
        { status: "suggested", reason: "ambiguous" },
        { status: "suggested", reason: "ambiguous" },
      ]);
      expect(scoreTransferCandidates(pairs.slice().reverse().map(reverse))).toEqual(results);
    }
    const pairs = [
      { a, b },
      { a, b: { ...c, amountMinor: 9999 } },
    ];
    expect(scoreTransferCandidates(pairs).map((r) => r.status)).toEqual(["auto", "suggested"]);
    expect(
      scoreTransferCandidates([
        { a, b },
        { a: b, b: a },
      ]),
    ).toEqual([verdict({ a, b })]);
    const rejected = new Set([pairKey(b.id, a.id)]);
    expect(scoreTransferCandidates([{ a: b, b: a }], rejected)).toEqual([
      { status: "refused", reason: "rejected", aId: "a", bId: "b" },
    ]);
  });
});

describe("Transfer detection across both candidate sets", () => {
  const input = { spaceId: debit.spaceId, cashAccounts: [], cashCategoryId: "cash-id" };
  const first = {
    a: { ...debit, mode: "transfer" },
    b: { ...credit, amountMinor: 9950 },
    fees: [fee],
  };
  const second = { ...first, a: { ...first.a, id: "c" }, b: { ...first.b, id: "d" } };

  const atm = { ...debit, transactionCode: "atm" };
  const cash = {
    id: "cash",
    kind: "cash",
    manual: true,
    currency: debit.currency,
    spaceId: debit.spaceId,
  };
  const real = { ...credit, accountId: cash.id, accountKind: cash.kind };
  const withdrawal = { ...input, pairs: [], unmatchedOutflows: [atm] };

  test("an ATM payment to a loan has the same Kind with or without cash Accounts", () => {
    for (const accountKind of ["loan", "mortgage"]) {
      const loan = { ...credit, accountKind };
      const pair = { a: atm, b: loan };
      expect(classifyTransferKind(atm, loan)).toBe("loan_payment");
      const verdicts = scoreTransferCandidates([pair]);
      expect(verdicts).toMatchObject([{ status: "auto", kind: "loan_payment" }]);
      for (const cashAccounts of [[], [cash], [cash, { ...cash, id: "travel" }]]) {
        expect(scoreTransfers({ ...withdrawal, pairs: [pair], cashAccounts })).toEqual({
          verdicts,
          withdrawals: [],
        });
      }
    }
  });

  const euros = { ...cash, id: "euros", currency: "EUR" };
  const euroPair = {
    ...conversion,
    a: atm,
    b: { ...conversion.b, accountId: euros.id, accountKind: "cash" },
  };

  const cardAtm = { ...debit, accountKind: "credit_card", method: "card_atm" };
  test.each([
    ["absent", []],
    ["non-manual", [{ ...cash, manual: false }]],
  ] as const)(
    "a card ATM withdrawal stays unallocated when the cash Account is %s",
    (_, cashAccounts) => {
      expect(
        scoreTransfers({ ...input, pairs: [{ a: cardAtm, b: real }], cashAccounts }),
      ).toMatchObject({
        verdicts: [{ status: "refused", reason: "no_cash_account" }],
        withdrawals: [{ action: "unallocated", outflowId: cardAtm.id }],
      });
    },
  );

  test.each([
    [cash, { a: cardAtm, b: real }],
    [euros, { ...euroPair, a: cardAtm }],
  ] as const)(
    "a card ATM withdrawal needs a choice in the cash leg currency for %o",
    (account, pair) => {
      const cashAccounts = [{ ...account, id: "travel" }, account];
      const result = scoreTransfers({ ...input, pairs: [pair], cashAccounts });
      expect(result).toMatchObject({
        verdicts: [{ status: "suggested", reason: "ambiguous", kind: "cash_advance" }],
        withdrawals: [
          { action: "choose", outflowId: cardAtm.id, accountIds: [account.id, "travel"] },
        ],
      });
      expect(
        scoreTransfers({ ...input, pairs: [reverse(pair)], cashAccounts: cashAccounts.reverse() }),
      ).toEqual(result);
    },
  );

  test("a unique EUR cash leg links even with two GBP cash Accounts", () => {
    const cashAccounts = [cash, { ...cash, id: "local" }, euros];
    const result = scoreTransfers({ ...input, pairs: [euroPair], cashAccounts });
    expect(result).toMatchObject({
      verdicts: [{ status: "auto", kind: "cash_withdrawal" }],
      withdrawals: [],
    });
    expect(result.verdicts).toEqual(scoreTransferCandidates([euroPair]));
  });

  test("an ambiguous EUR cash leg offers both EUR Accounts for a GBP debit", () => {
    const cashAccounts = [cash, { ...euros, id: "travel" }, euros];
    const result = scoreTransfers({ ...input, pairs: [euroPair], cashAccounts });
    expect(result).toMatchObject({
      verdicts: [{ status: "suggested", reason: "ambiguous", kind: "cash_withdrawal" }],
      withdrawals: [{ action: "choose", outflowId: atm.id, accountIds: ["euros", "travel"] }],
    });
    expect(
      scoreTransfers({
        ...input,
        pairs: [reverse(euroPair)],
        cashAccounts: cashAccounts.reverse(),
      }),
    ).toEqual(result);
  });

  test.each([
    ["b-gbp", "c-eur"],
    ["c-gbp", "b-eur"],
  ] as const)("ATM choices survive a rejected GBP mirror with legs %s and %s", (gbpId, eurId) => {
    const pairs = [
      { a: atm, b: { ...real, id: gbpId } },
      { ...euroPair, b: { ...euroPair.b, id: eurId } },
    ];
    const cashAccounts = [cash, euros, { ...euros, id: "travel" }];
    const batch = { ...input, pairs, cashAccounts, rejected: new Set([pairKey(atm.id, gbpId)]) };
    const result = scoreTransfers(batch);
    expect(result.withdrawals).toEqual([
      { action: "choose", outflowId: atm.id, accountIds: ["euros", "travel"] },
    ]);
    expect(scoreTransfers({ ...batch, pairs: pairs.slice().reverse().map(reverse) })).toEqual(
      result,
    );
  });

  test("ATM choices combine all open cash legs across currencies once", () => {
    const cashAccounts = [euros, { ...cash, id: "local" }, { ...euros, id: "travel" }, cash];
    const pairs = [
      { a: atm, b: { ...real, id: "gbp" } },
      euroPair,
      { ...euroPair, b: { ...euroPair.b, id: "eur", accountId: "travel" } },
    ];
    const result = scoreTransfers({ ...input, pairs, cashAccounts });
    expect(result.withdrawals).toEqual([
      { action: "choose", outflowId: atm.id, accountIds: ["cash", "euros", "local", "travel"] },
    ]);
    expect(
      scoreTransfers({
        ...input,
        pairs: pairs.reverse().map(reverse),
        cashAccounts: cashAccounts.reverse(),
      }),
    ).toEqual(result);
  });

  test("ATM choices take priority over an open pair without a choice", () => {
    const cashAccounts = [cash, euros, { ...euros, id: "travel" }];
    const pairs = [{ a: atm, b: { ...real, id: "gbp" } }, euroPair];
    const result = scoreTransfers({ ...input, pairs, cashAccounts });
    expect(result.withdrawals).toEqual([
      { action: "choose", outflowId: atm.id, accountIds: ["euros", "travel"] },
    ]);
    expect(scoreTransfers({ ...input, pairs: pairs.reverse().map(reverse), cashAccounts })).toEqual(
      result,
    );
  });

  const checking = { ...credit, id: "checking-in", accountKind: "checking" };
  const rejectedChecking = {
    ...input,
    pairs: [{ a: atm, b: checking }],
    rejected: new Set([pairKey(atm.id, checking.id)]),
  };

  test("a rejected checking pair keeps an unallocated withdrawal", () => {
    expect(scoreTransfers(rejectedChecking)).toMatchObject({
      verdicts: [{ status: "refused", reason: "rejected" }],
      withdrawals: [{ action: "unallocated", outflowId: atm.id }],
    });
  });

  test("a rejected checking pair keeps a mirror on the cash Account", () => {
    expect(scoreTransfers({ ...rejectedChecking, cashAccounts: [cash] }).withdrawals).toEqual([
      { action: "mirror", outflowId: atm.id, accountId: cash.id, kind: "cash_withdrawal" },
    ]);
  });

  test("a rejected checking pair keeps the choice for an ambiguous cash leg", () => {
    const pairs = [...rejectedChecking.pairs, { a: atm, b: real }];
    const batch = { ...rejectedChecking, pairs, cashAccounts: [cash, { ...cash, id: "travel" }] };
    const result = scoreTransfers(batch);
    expect(result).toMatchObject({
      verdicts: [
        { status: "suggested", reason: "ambiguous" },
        { status: "refused", reason: "rejected" },
      ],
      withdrawals: [{ action: "choose", outflowId: atm.id, accountIds: ["cash", "travel"] }],
    });
    expect(scoreTransfers({ ...batch, pairs: pairs.slice().reverse().map(reverse) })).toEqual(
      result,
    );
  });

  test("ATM with no cash Account uses the system Category and one with no leg needs a mirror", () => {
    expect(scoreTransfers(withdrawal).withdrawals).toEqual([
      {
        outflowId: "a",
        action: "unallocated",
        kind: "standard",
        categoryId: "cash-id",
        flowType: "discretionary_irregular",
        sankeyNode: "cash_unallocated",
      },
    ]);
    expect(() => scoreTransfers({ ...withdrawal, cashCategoryId: "" })).toThrow(
      "missing system Cash category",
    );
    const one = { ...withdrawal, cashAccounts: [cash] };
    expect(scoreTransfers(one).withdrawals).toEqual([
      { outflowId: "a", action: "mirror", accountId: "cash", kind: "cash_withdrawal" },
    ]);
    const linked = [{ outflowId: atm.id, inflowId: "other", feeTxnIds: [] }];
    expect(scoreTransfers({ ...one, linked }).withdrawals).toEqual([]);
  });

  test("one eligible Account prefers the real cash leg and several require a choice", () => {
    const pair = { a: atm, b: real };
    const one = { ...input, pairs: [pair], cashAccounts: [cash] };
    expect(scoreTransfers(one)).toMatchObject({
      verdicts: [{ status: "auto", kind: "cash_withdrawal", evidence: { atm: true } }],
      withdrawals: [],
    });
    const rejected = new Set([pairKey(real.id, atm.id)]);
    expect(scoreTransfers({ ...one, rejected })).toMatchObject({
      verdicts: [{ status: "refused", reason: "rejected" }],
      withdrawals: [],
    });
    const cashAccounts = [{ ...cash, id: "travel" }, cash];
    const result = scoreTransfers({ ...one, cashAccounts });
    expect(result).toMatchObject({
      verdicts: [{ status: "suggested", reason: "ambiguous" }],
      withdrawals: [{ action: "choose", outflowId: "a", accountIds: ["cash", "travel"] }],
    });
    expect(
      scoreTransfers({ ...one, pairs: [reverse(pair)], cashAccounts: cashAccounts.reverse() }),
    ).toEqual(result);
    expect(scoreTransfers({ ...one, cashAccounts: [{ ...cash, manual: false }] })).toMatchObject({
      verdicts: [{ status: "refused", reason: "no_cash_account" }],
      withdrawals: [{ action: "unallocated" }],
    });
  });

  test("foreign legs cannot generate a pair or a withdrawal for this Space", () => {
    const pairs = [{ a: { ...atm, spaceId: "other" }, b: { ...real, spaceId: "other" } }];
    const cashAccounts = [{ ...cash, spaceId: "other" }];
    expect(scoreTransfers({ ...input, pairs, cashAccounts })).toMatchObject({
      verdicts: [{ status: "refused", reason: "ineligible" }],
      withdrawals: [],
    });
  });

  const losingAtm = { ...atm, id: "atm-lose" };
  const winningDebit: TransferLeg = {
    ...debit,
    id: "tx-win",
    method: "transfer",
    ownIdentifierMatch: "iban",
  };
  const cashIn = { ...real, id: "cash-in-1" };
  const competition = [
    { a: losingAtm, b: cashIn },
    { a: winningDebit, b: cashIn },
  ];

  const sharedFee = { ...fee, id: "fee-1" };
  const winner = { a: winningDebit, b: { ...first.b, id: "tx-win-in" }, fees: [sharedFee] };
  const feeCompetition = [
    { a: losingAtm, b: { ...cashIn, id: "cash-in", amountMinor: 9950 }, fees: [sharedFee] },
    winner,
  ];

  test("a claimed fee leaves the losing ATM debit with a mirror", () => {
    const batch = { ...input, pairs: feeCompetition, cashAccounts: [cash] };
    const result = scoreTransfers(batch);
    expect(result).toMatchObject({
      verdicts: [
        {
          status: "suggested",
          reason: "ambiguous",
          outflowId: losingAtm.id,
          feeTxnIds: [sharedFee.id],
        },
        { status: "auto", outflowId: winningDebit.id, feeTxnIds: [sharedFee.id] },
      ],
      withdrawals: [{ action: "mirror", outflowId: losingAtm.id, accountId: cash.id }],
    });
    expect(
      scoreTransfers({ ...batch, pairs: feeCompetition.slice().reverse().map(reverse) }),
    ).toEqual(result);
  });

  test("a claimed fee keeps the debit unallocated without a cash Account", () => {
    expect(scoreTransfers({ ...input, pairs: feeCompetition })).toMatchObject({
      verdicts: [{ status: "refused", reason: "no_cash_account" }, { status: "auto" }],
      withdrawals: [{ action: "unallocated", outflowId: losingAtm.id }],
    });
  });

  test("a claimed fee keeps a GBP debit unallocated when only EUR cash is available", () => {
    const pairs = [{ ...euroPair, a: losingAtm, fees: [sharedFee] }, winner];
    expect(scoreTransfers({ ...input, pairs, cashAccounts: [euros] })).toMatchObject({
      verdicts: [{ status: "suggested", reason: "ambiguous" }, { status: "auto" }],
      withdrawals: [{ action: "unallocated", outflowId: losingAtm.id }],
    });
  });

  test("a claimed cash inflow leaves the losing ATM debit with a mirror", () => {
    const batch = { ...input, pairs: competition, cashAccounts: [cash] };
    const result = scoreTransfers(batch);
    expect(result).toMatchObject({
      verdicts: [
        { status: "suggested", reason: "ambiguous", outflowId: losingAtm.id, score: "0.9000" },
        { status: "auto", outflowId: winningDebit.id, inflowId: cashIn.id, score: "1.0000" },
      ],
      withdrawals: [{ action: "mirror", outflowId: losingAtm.id, accountId: cash.id }],
    });
    expect(scoreTransfers({ ...batch, pairs: competition.slice().reverse().map(reverse) })).toEqual(
      result,
    );
  });

  test("a claimed cash inflow leaves the debit unallocated without a cash Account", () => {
    expect(scoreTransfers({ ...input, pairs: competition })).toMatchObject({
      verdicts: [{ status: "refused", reason: "no_cash_account" }, { status: "auto" }],
      withdrawals: [{ action: "unallocated", outflowId: losingAtm.id }],
    });
  });

  test("a claimed cash inflow in EUR keeps the GBP choice for the unmatched ATM debit", () => {
    const pairs = [
      { ...euroPair, a: losingAtm, fees: [] },
      { ...euroPair, a: winningDebit, fees: [] },
    ];
    const cashAccounts = [cash, { ...cash, id: "local" }, euros];
    expect(scoreTransfers({ ...input, pairs, cashAccounts })).toMatchObject({
      verdicts: [{ status: "suggested", reason: "ambiguous" }, { status: "auto" }],
      withdrawals: [{ action: "choose", outflowId: losingAtm.id, accountIds: ["cash", "local"] }],
    });
  });

  test("conflicting ATM snapshots cannot pick a cash Account by arrival order", () => {
    const pairs = [
      { a: atm, b: real },
      { a: { ...atm, currency: "EUR" }, b: { ...real, id: "other", currency: "EUR" } },
    ];
    const batch = { ...input, pairs, cashAccounts: [cash] };
    const result = scoreTransfers(batch);
    expect(scoreTransfers({ ...batch, pairs: pairs.slice().reverse().map(reverse) })).toEqual(
      result,
    );
    expect(result).toMatchObject({
      verdicts: [{ status: "refused" }, { status: "refused" }],
      withdrawals: [],
    });
  });

  test.each([{ method: "transfer" }, { amountMinor: 10000 }, { accountId: "different" }])(
    "conflicting leg snapshots refuse both pairs when one row changes by %o",
    (change) => {
      const original = { ...debit, method: "card_atm" };
      const changed = { ...original, ...change };
      const other =
        changed.amountMinor !== null && changed.amountMinor > 0
          ? { ...debit, id: "c", accountId: "third" }
          : { ...credit, id: "c" };
      const pairs = [
        { a: original, b: real },
        { a: changed, b: other },
      ];
      const batch = { ...input, pairs, cashAccounts: [cash] };
      const result = scoreTransfers(batch);
      expect(result).toMatchObject({
        verdicts: [
          { status: "refused", reason: "conflicting_pair" },
          { status: "refused", reason: "conflicting_pair" },
        ],
        withdrawals: [],
      });
      expect(scoreTransferCandidates(pairs)).toEqual(result.verdicts);
      expect(scoreTransfers({ ...batch, pairs: pairs.slice().reverse().map(reverse) })).toEqual(
        result,
      );
    },
  );

  test("conflicting leg snapshots include unmatched outflows", () => {
    const original = { ...debit, method: "card_atm" };
    const pairs = [{ a: { ...original, method: "transfer" }, b: credit }];
    expect(scoreTransfers({ ...input, pairs, unmatchedOutflows: [original] })).toMatchObject({
      verdicts: [{ status: "refused", reason: "conflicting_pair" }],
      withdrawals: [],
    });
  });

  function expectSnapshotConflict(pairs: readonly TransferPair[]) {
    const result = scoreTransfers({ ...input, pairs });
    expect(result.verdicts).toMatchObject([
      { status: "refused", reason: "conflicting_pair" },
      { status: "refused", reason: "conflicting_pair" },
    ]);
    expect(scoreTransferCandidates(pairs)).toEqual(result.verdicts);
    expect(scoreTransfers({ ...input, pairs: pairs.slice().reverse().map(reverse) })).toEqual(
      result,
    );
  }

  test("fee snapshots with different amounts refuse both pairs and all their variants", () => {
    const left = { ...first, fees: [sharedFee] };
    const right = {
      ...second,
      b: { ...second.b, amountMinor: 9800 },
      fees: [{ ...sharedFee, amountMinor: -200 }],
    };
    expectSnapshotConflict([left, right]);
    expectSnapshotConflict([{ ...left, fees: [] }, right, left]);
  });

  const feeLeg = { ...debit, id: sharedFee.id, amountMinor: sharedFee.amountMinor, method: "fee" };
  test.each([
    { amountMinor: -200 },
    { method: "transfer" },
    { mode: "transfer" },
    { spaceId: "other" },
    { accountId: "other" },
    { currency: "EUR" },
    { exponent: 0 },
    { effectiveDate: "2024-02-29" },
    { status: "pending" },
    { synthetic: true },
    { removedAt: "today" },
    { mergedIntoId: "canonical" },
    { held: true },
    { supersededById: "posted" },
    { transferId: "paired" },
  ] as const)("fee snapshots conflict with a leg that differs by %o", (change) => {
    expectSnapshotConflict([
      { a: { ...feeLeg, ...change }, b: credit },
      { ...second, fees: [sharedFee] },
    ]);
  });

  test("fee snapshots ignore fields specific to one role", () => {
    const pairs = [
      { a: feeLeg, b: credit },
      { ...second, fees: [sharedFee] },
    ];
    expect(scoreTransferCandidates(pairs)).toMatchObject([
      { status: "refused", reason: "ineligible" },
      { status: "auto", feeTxnIds: [sharedFee.id] },
    ]);
  });

  test("fee snapshots also protect a leg that another pair lists as its own fee", () => {
    const leg = { ...first.a, id: sharedFee.id };
    expectSnapshotConflict([
      { a: leg, b: credit },
      { a: leg, b: second.b, fees: [sharedFee] },
    ]);
  });

  test("fee snapshots also check unmatched ATM debits", () => {
    const unmatchedOutflows = [{ ...atm, id: sharedFee.id }];
    const result = scoreTransfers({ ...input, pairs: [winner], unmatchedOutflows });
    expect(result).toMatchObject({
      verdicts: [{ status: "refused", reason: "conflicting_pair" }],
      withdrawals: [],
    });
  });

  test("one fee cannot fund two links or compete with a remembered link", () => {
    const pairs = [first, second];
    const result = scoreTransfers({ ...input, pairs });
    expect(result.verdicts).toMatchObject([
      { status: "suggested", reason: "ambiguous" },
      { status: "suggested", reason: "ambiguous" },
    ]);
    expect(scoreTransfers({ ...input, pairs: pairs.slice().reverse().map(reverse) })).toEqual(
      result,
    );
    const linked = [{ outflowId: "a", inflowId: "z", feeTxnIds: ["fee"] }];
    expect(scoreTransfers({ ...input, pairs, linked }).verdicts).toMatchObject([
      { status: "refused", reason: "ineligible" },
      { status: "refused", reason: "invalid_fee" },
    ]);
    const rejected = new Set([pairKey("d", "c")]);
    expect(scoreTransfers({ ...input, pairs, rejected }).verdicts).toMatchObject([
      { status: "auto", feeTxnIds: ["fee"] },
      { status: "refused", reason: "rejected" },
    ]);
  });

  test.each([
    ["manual", [{ ...fee, id: "manual", manual: true }]],
    ["wrong amount", [fee]],
    ["linked", [{ ...fee, id: "linked", transferId: "used" }]],
    ["absent", []],
  ] as const)("fee variants keep the valid charge when the other is %s", (_, fees) => {
    const pair = { a: first.a, b: { ...credit, amountMinor: 9800 } };
    const valid = { ...pair, fees: [{ ...fee, id: "valid", amountMinor: -200 }] };
    const refused = { ...pair, fees };
    const expected = [verdict(valid)];
    expect(expected).toMatchObject([{ status: "auto", feeTxnIds: ["valid"] }]);
    expect(scoreTransferCandidates([valid, refused])).toEqual(expected);
    expect(scoreTransferCandidates([reverse(refused), reverse(valid)])).toEqual(expected);
  });

  test("fee variants check snapshots even when one charge is invalid", () => {
    const changed = { ...first, fees: [{ ...fee, manual: true }] };
    const result = scoreTransferCandidates([first, changed]);
    expect(result).toMatchObject([{ status: "refused", reason: "conflicting_pair" }]);
    expect(scoreTransferCandidates([reverse(changed), reverse(first)])).toEqual(result);
  });

  test("fee variants give one refusal reason in either order", () => {
    const amount = { ...conversion, b: { ...conversion.b, amountMinor: 10000 }, fees: [] };
    const missingRate = { ...amount, fees: [{ ...fee, currency: "CHF" }] };
    expect(verdict(amount)).toMatchObject({ reason: "amount" });
    expect(verdict(missingRate)).toMatchObject({ reason: "missing_rate" });
    const result = scoreTransferCandidates([amount, missingRate]);
    expect(result).toEqual([verdict(amount)]);
    expect(scoreTransferCandidates([reverse(missingRate), reverse(amount)])).toEqual(result);
  });

  test("fee variants retain the best score against a competing leg and reserve the fee", () => {
    const floor = { ...first, fees: [] };
    const rival = { a: first.a, b: { ...credit, id: "other" } };
    expect(verdict(floor)).toMatchObject({ score: "0.8900" });
    const pairs = [floor, first, rival, second];
    const result = scoreTransferCandidates(pairs);
    const tied = { status: "suggested", reason: "ambiguous", score: "0.9000" };
    expect(result).toMatchObject([
      { ...tied, feeTxnIds: [], evidence: { fee_explained: true } },
      { ...tied, inflowId: rival.b.id },
      { ...tied, feeTxnIds: [fee.id] },
    ]);
    for (const order of [pairs.slice().reverse(), [rival, first, second, floor]]) {
      expect(scoreTransferCandidates(order.map(reverse))).toEqual(result);
    }
  });

  test("fee variants keep the fee signal when both scores reach 1.0000", () => {
    const paid = { ...first, a: winningDebit, b: { ...first.b, mode: "transfer" } };
    const floor = { ...paid, fees: [] };
    const result = scoreTransferCandidates([paid, floor]);
    expect(result).toMatchObject([
      {
        status: "suggested",
        reason: "ambiguous",
        score: "1.0000",
        feeTxnIds: [],
        evidence: { fee_explained: true },
      },
    ]);
    expect(scoreTransferCandidates([reverse(floor), reverse(paid)])).toEqual(result);
  });

  test("competing SEPA fees keep one suggestion and block both fees on stronger pairs", () => {
    const a = { ...first.a, currency: "EUR" };
    const b = { ...first.b, currency: "EUR" };
    const one = { ...fee, currency: "EUR", id: "fee-1", providerTxnId: "sepa-1" };
    const two = { ...one, id: "fee-2", providerTxnId: "sepa-2" };
    const left = { a, b, fees: [one] };
    const right = { a, b, fees: [two] };
    const ambiguous = { status: "suggested", reason: "ambiguous" };
    expect(scoreTransferCandidates([left, right])).toMatchObject([
      { ...ambiguous, feeTxnIds: [], evidence: { fee_explained: true } },
    ]);
    const stronger = (id: string, charge: TransferFee) => ({
      a: { ...a, id },
      b: { ...b, id: id + "-in", mode: "transfer" },
      fees: [charge],
    });
    const third = stronger("c", one);
    const fourth = stronger("d", two);
    const pairs = [left, right, third, fourth];
    const result = scoreTransfers({ ...input, pairs });
    expect(result.verdicts).toMatchObject([
      { ...ambiguous, feeTxnIds: [] },
      { ...ambiguous, score: "1.0000" },
      { ...ambiguous, score: "1.0000" },
    ]);
    for (const order of [pairs.slice().reverse(), [third, right, fourth, left, right]]) {
      expect(scoreTransfers({ ...input, pairs: order.map(reverse) })).toEqual(result);
    }
  });

  test("competing FX fees leave the spread open in either order", () => {
    const other = { ...conversion, fees: [{ ...fee, id: "other" }] };
    const result = scoreTransferCandidates([conversion, other]);
    expect(result).toMatchObject([
      {
        status: "suggested",
        reason: "ambiguous",
        feeTxnIds: [],
        fxSpreadMinor: null,
        fxSpreadCurrency: null,
      },
    ]);
    expect(scoreTransferCandidates([reverse(other), reverse(conversion)])).toEqual(result);
  });
});

function golden(name: string): unknown {
  return JSON.parse(readFileSync(join(import.meta.dir, "../goldens/transfers", name), "utf8"));
}
const bank = z.enum([
  "monzo",
  "barclays",
  "amex-uk",
  "chase",
  "n26",
  "starling",
  "wise",
  "revolut",
]);
const sourceRows = z.array(
  z.object({ line: z.int(), amountMinor: z.int(), currency: z.string(), bookedDate: z.iso.date() }),
);
function history(source: z.infer<typeof bank>) {
  const file = join(import.meta.dir, "../../import/goldens", source + ".rows.json");
  return sourceRows.parse(JSON.parse(readFileSync(file, "utf8")));
}
const histories = new Map(bank.options.map((source) => [source, history(source)]));
const override = z.strictObject({
  amountMinor: z.int().optional(),
  currency: z.string().optional(),
  effectiveDate: z.iso.date().optional(),
  accountKind: z.string().optional(),
  mode: z.string().optional(),
  method: z.string().optional(),
  transactionCode: z.string().optional(),
  pfc: z.string().optional(),
  hasTransferAccountName: z.boolean().optional(),
  ownIdentifierMatch: z.enum(["sort_code", "iban", "last_four"]).optional(),
  kind: z.string().optional(),
});
const example = z.strictObject({
  name: z.string(),
  bank,
  line: z.int(),
  outflow: override,
  inflow: override,
  rate: z.string().optional(),
  feeMinor: z.int().optional(),
  international: z.boolean().optional(),
  tie: z.enum(["inflow", "outflow"]).optional(),
  rejected: z.boolean().optional(),
  expected: z.enum(["auto", "suggested", "refused"]),
  kind: z
    .enum([
      "transfer",
      "cc_payment",
      "cash_advance",
      "balance_transfer",
      "loan_payment",
      "cash_withdrawal",
    ])
    .nullable(),
  spreadMinor: z.int().optional(),
});
const corpus = z
  .strictObject({ monzoSavingsLines: z.array(z.int()), cases: z.array(example) })
  .parse(golden("goldens.json"));

function scoreExample(c: z.infer<typeof example>) {
  const source = histories.get(c.bank)?.find((row) => row.line === c.line);
  if (!source) throw new Error(c.name);
  function leg(
    template: TransferLeg,
    changes: z.infer<typeof override>,
    amount: number,
    date: string,
    code: string,
  ) {
    const currency = changes.currency ?? code;
    const amountMinor = changes.amountMinor ?? amount;
    return {
      ...template,
      effectiveDate: date,
      ...changes,
      amountMinor,
      currency,
      originalAmountMinor: amountMinor,
      originalCurrency: currency,
      exponent: currency === "JPY" ? 0 : 2,
    };
  }
  const amount = Math.abs(source.amountMinor);
  const a = leg(debit, c.outflow, -amount, source.bookedDate, source.currency);
  const b = leg(credit, c.inflow, amount, source.bookedDate, source.currency);
  const fx = c.rate
    ? {
        base: { code: a.currency, exponent: a.exponent },
        rates: new Map([[b.currency, { rate: c.rate, rateDate: a.effectiveDate }]]),
      }
    : undefined;
  const fees = c.feeMinor
    ? [{ ...fee, currency: a.currency, amountMinor: -c.feeMinor, effectiveDate: a.effectiveDate }]
    : [];
  const pairs: TransferPair[] = [{ a, b, fx, fees, international: c.international }];
  if (c.tie === "inflow") pairs.push({ a, b: { ...b, id: "c" } });
  if (c.tie === "outflow") pairs.push({ a: { ...a, id: "c" }, b });
  const batch = {
    spaceId: a.spaceId,
    pairs,
    rejected: new Set(c.rejected ? [pairKey(b.id, a.id)] : []),
    cashCategoryId: "cash-id",
    cashAccounts:
      b.accountKind === "cash"
        ? [
            {
              id: b.accountId,
              kind: b.accountKind,
              spaceId: b.spaceId,
              manual: true,
              currency: b.currency,
            },
          ]
        : [],
  };
  const result = scoreTransfers(batch);
  expect(scoreTransfers({ ...batch, pairs: pairs.slice().reverse().map(reverse) })).toEqual(result);
  const proposals = result.verdicts;
  expect(scoreTransferCandidates(pairs, batch.rejected)).toEqual(proposals);
  expect(proposals).toHaveLength(pairs.length);
  for (const proposal of proposals) {
    expect(proposal.status === "refused" ? null : proposal.kind).toBe(c.kind);
    if (proposal.status !== "refused") expect(proposal.fxSpreadMinor).toBe(c.spreadMinor ?? null);
  }
  return proposals.map((proposal) => ({
    name: c.name,
    expected: c.expected,
    actual: proposal.status,
  }));
}

test("[control:P8-GOLDENS] precision and recall count only unique auto links as positive", () => {
  const thresholds = z
    .strictObject({
      windows: z.record(z.string(), z.int()),
      floorsMinor: z.record(z.string(), z.int()),
      fxTolerancePercent: z.int(),
      autoLink: z.number(),
      minPrecision: z.number().positive().max(1),
      minRecall: z.number().positive().max(1),
    })
    .parse(golden("thresholds.json"));
  expect(thresholds.windows).toEqual(TRANSFER_WINDOWS);
  expect(thresholds.floorsMinor).toEqual(TRANSFER_FLOORS_MINOR);
  expect(FX_TOLERANCE_PERCENT).toBe(thresholds.fxTolerancePercent);
  expect(AUTO_LINK_THRESHOLD).toBe(thresholds.autoLink.toFixed(4));
  const results = corpus.cases.flatMap(scoreExample);
  const linked = results.filter((r) => r.actual === "auto");
  const correct = linked.filter((r) => r.expected === "auto").length;
  const positives = results.filter((r) => r.expected === "auto").length;
  expect({ total: results.length, correct, linked: linked.length, positives }).toEqual({
    total: 29,
    correct: 15,
    linked: 15,
    positives: 15,
  });
  expect(correct / linked.length).toBeGreaterThanOrEqual(thresholds.minPrecision);
  expect(correct / positives).toBeGreaterThanOrEqual(thresholds.minRecall);
  expect(results.filter((r) => r.actual !== r.expected)).toEqual([]);
});

test("T10 Monzo savings labels pair with a generated opposite leg in both directions", () => {
  const moves = new Set(corpus.monzoSavingsLines);
  const rows = histories.get("monzo")?.filter((row) => moves.has(row.line)) ?? [];
  expect(rows.length).toBe(812);
  const pairs = rows.map((row) => ({
    a: {
      ...debit,
      id: "current-" + row.line,
      effectiveDate: row.bookedDate,
      currency: row.currency,
      amountMinor: row.amountMinor,
      method: "transfer",
    },
    b: {
      ...credit,
      id: "savings-" + row.line,
      effectiveDate: row.bookedDate,
      currency: row.currency,
      amountMinor: -row.amountMinor,
    },
  }));
  const results = scoreTransferCandidates(pairs);
  expect(scoreTransferCandidates(pairs.slice().reverse().map(reverse))).toEqual(results);
  expect(results.filter((r) => r.status === "auto" && r.kind === "transfer")).toHaveLength(
    rows.length,
  );
});
