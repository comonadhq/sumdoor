import { expect, test } from "bun:test";

import { BALANCE_ROLL_FIXTURES } from "./balances-fixtures";
import { MoneyError } from "./money";
import {
  decomposeNetWorth,
  type NetWorthAccount,
  type NetWorthDay,
  type NetWorthRange,
} from "./net-worth";
import { EUR, JPY, PRICED_ACCOUNT, PRICED_HISTORY, rolledHistory } from "./net-worth-fixtures";

test("[control:S1-ROLL] I7: both DS-224 rolls gain 450 on the asset and 18,500 on the debt", () => {
  for (const direction of ["forward", "reverse"] as const) {
    const history = rolledHistory(direction);
    const gains = history.accounts.map((account) => {
      expect(account.days[0]?.source).toBe(
        direction === "forward" ? "valuation" : "reverse_derived",
      );
      const change = decomposeNetWorth({ ...history, accounts: [account] });
      return change.state === "ready" ? change.deltaMinor : change.reason;
    });
    expect(gains).toEqual([450, 18_500]);
    expect(decomposeNetWorth(history)).toEqual({
      state: "ready",
      currency: "EUR",
      openingMinor: 82_500,
      closingMinor: 101_450,
      deltaMinor: 18_950,
      flowsMinor: 18_950,
      marketMinor: 0,
      fxMinor: 0,
      adjustmentsMinor: 0,
    });
  }
});

const [first, second, third] = PRICED_ACCOUNT.days;

test("[control:S1-TIES] half-even ties use each rounded position in FX, flow, market and adjustment order", () => {
  expect(decomposeNetWorth({ ...PRICED_HISTORY, asOf: second.date })).toEqual({
    state: "ready",
    currency: "EUR",
    openingMinor: 1,
    closingMinor: 4,
    deltaMinor: 3,
    flowsMinor: 2,
    marketMinor: 0,
    fxMinor: -1,
    adjustmentsMinor: 2,
  });
  expect(decomposeNetWorth({ ...PRICED_HISTORY, from: second.date })).toEqual({
    state: "ready",
    currency: "EUR",
    openingMinor: 4,
    closingMinor: 8,
    deltaMinor: 4,
    flowsMinor: -2,
    marketMinor: 2,
    fxMinor: 6,
    adjustmentsMinor: -2,
  });
});

test("[control:S1-BASE] a switch reprices the entire range from Account currency", () => {
  expect(decomposeNetWorth(PRICED_HISTORY)).toEqual({
    state: "ready",
    currency: "EUR",
    openingMinor: 1,
    closingMinor: 8,
    deltaMinor: 7,
    flowsMinor: 0,
    marketMinor: 2,
    fxMinor: 5,
    adjustmentsMinor: 0,
  });
  expect(decomposeNetWorth({ ...PRICED_HISTORY, base: JPY })).toEqual({
    state: "ready",
    currency: "JPY",
    openingMinor: 1,
    closingMinor: 5,
    deltaMinor: 4,
    flowsMinor: 0,
    marketMinor: 4,
    fxMinor: 0,
    adjustmentsMinor: 0,
  });
  expect(decomposeNetWorth({ ...PRICED_HISTORY, base: { code: "USD", exponent: 2 } })).toEqual({
    state: "not_available",
    reason: "missing_rate",
  });
});

function changeFor(days: readonly NetWorthDay[]) {
  return decomposeNetWorth({ ...PRICED_HISTORY, accounts: [{ ...PRICED_ACCOUNT, days }] });
}

test("[control:S1-GAPS] a gap anywhere blocks the range, including when both ends have a balance", () => {
  for (const [days, reason] of [
    [[first, third], "no_balance"],
    [[first, second, second, third], "ambiguous_balance"],
    [[first, { ...second, marketMinor: null }, third], "missing_price"],
    [[first, { ...second, rate: null }, third], "missing_rate"],
    [[{ ...first, rate: null }, second, third], "missing_rate"],
    [[first, second, { ...third, rate: null }], "missing_rate"],
    [[first, { ...second, rate: third.rate }, third], "missing_rate"],
    [[first, second, { ...third, rate: { ...third.rate, baseCurrency: "USD" } }], "missing_rate"],
    [[first, { ...second, adjustmentMinor: 0 }, third], "unexplained"],
    [[first, second, { ...third, source: "provider" }], "unexplained"],
  ] as const) {
    expect(changeFor(days)).toEqual({ state: "not_available", reason });
  }
  expect(decomposeNetWorth({ ...PRICED_HISTORY, from: third.date, asOf: first.date })).toEqual({
    state: "not_available",
    reason: "invalid_range",
  });
  expect(decomposeNetWorth({ ...PRICED_HISTORY, accounts: [] })).toEqual({
    state: "not_available",
    reason: "no_balance",
  });
  expect(decomposeNetWorth({ ...PRICED_HISTORY, base: null })).toEqual({
    state: "not_available",
    reason: "onboarding_incomplete",
  });
});

const emptyAccount: NetWorthAccount = {
  classification: "asset",
  currency: EUR,
  flows: [],
  historyCompleteFrom: first.date,
  days: PRICED_ACCOUNT.days.map(({ date }) => ({ date, source: "derived", balanceMinor: 0 })),
};

function changeOnSecondDay(day: NetWorthDay) {
  return decomposeNetWorth({
    ...PRICED_HISTORY,
    asOf: second.date,
    accounts: [
      { ...emptyAccount, days: [{ date: first.date, source: "derived", balanceMinor: 0 }, day] },
    ],
  });
}

test.each(["provider", "derived", "reverse_derived"] as const)(
  "[control:S1-ROLLED] a stray adjustment cannot explain a %s balance",
  (source) => {
    const day = { date: second.date, source, balanceMinor: 500 };
    Reflect.set(day, "adjustmentMinor", 500);
    expect(changeOnSecondDay(day)).toEqual({ state: "not_available", reason: "unexplained" });
  },
);

test("[control:S1-ANCHOR] a Valuation cannot also supply an explicit adjustment", () => {
  const day = { date: second.date, source: "valuation", balanceMinor: 500 } as const;
  Reflect.set(day, "adjustmentMinor", 999);
  expect(changeOnSecondDay(day)).toEqual({ state: "not_available", reason: "unexplained" });
});

test("[control:S1-AMOUNT] even a flat balance needs an explicit adjustment amount", () => {
  const day = {
    date: second.date,
    source: "adjustment",
    balanceMinor: 0,
    adjustmentMinor: 0,
  } as const;
  expect(changeOnSecondDay(day)).toMatchObject({ state: "ready", adjustmentsMinor: 0 });
  Reflect.deleteProperty(day, "adjustmentMinor");
  expect(() => changeOnSecondDay(day)).toThrow("adjustmentMinor must be a safe integer");
});

const invalidDates = ["", "2026-02-30"];

test.each(invalidDates)(
  "[control:S1-RATE-DATE] a rate dated '%s' cannot price a balance",
  (rateDate) => {
    const rate = { baseCurrency: "EUR", rate: "1.0", rateDate };
    expect(changeFor([{ ...first, rate }, second, third])).toEqual({
      state: "not_available",
      reason: "missing_rate",
    });
  },
);

test.each(invalidDates)(
  "[control:S1-HISTORY] history cannot start on '%s'",
  (historyCompleteFrom) => {
    expect(
      decomposeNetWorth({
        ...PRICED_HISTORY,
        accounts: [{ ...PRICED_ACCOUNT, historyCompleteFrom }],
      }),
    ).toEqual({ state: "not_available", reason: "invalid_range" });
  },
);

test.each(invalidDates)(
  "[control:S1-CLOSURE] a closing date of '%s' cannot remove an Account",
  (closedOn) => {
    expect(
      decomposeNetWorth({
        ...PRICED_HISTORY,
        accounts: [emptyAccount, { ...PRICED_ACCOUNT, closedOn }],
      }),
    ).toEqual({ state: "not_available", reason: "invalid_range" });
  },
);

test("[control:S1-FLOW-DATE] a flow with a timestamp cannot become a Valuation adjustment", () => {
  const flows = [{ date: `${third.date}T12:00:00Z`, amountMinor: -2 }];
  expect(
    decomposeNetWorth({
      ...PRICED_HISTORY,
      from: second.date,
      accounts: [{ ...PRICED_ACCOUNT, flows }],
    }),
  ).toEqual({ state: "not_available", reason: "invalid_range" });
});

const invalidCodes = ["XXX", "eur", "E1R"];

test.each(invalidCodes)(
  "[control:S1-BASE-CODE] reject Base currency '%s' before pricing",
  (code) => {
    expect(decomposeNetWorth({ ...PRICED_HISTORY, base: { code, exponent: 0 } })).toEqual({
      state: "not_available",
      reason: "invalid_currency",
    });
  },
);

test.each(invalidCodes)(
  "[control:S1-ACCOUNT-CODE] reject Account currency '%s' even with rates",
  (code) => {
    const account = { ...PRICED_ACCOUNT, currency: { code, exponent: 0 } };
    expect(decomposeNetWorth({ ...PRICED_HISTORY, accounts: [account] })).toEqual({
      state: "not_available",
      reason: "invalid_currency",
    });
  },
);

test.each(invalidCodes)(
  "[control:S1-RATE-CODE] reject a supplied rate in '%s' even on a same-currency day",
  (baseCurrency) => {
    const rate = { ...second.rate, baseCurrency };
    expect(
      changeOnSecondDay({ date: second.date, source: "derived", balanceMinor: 0, rate }),
    ).toEqual({
      state: "not_available",
      reason: "missing_rate",
    });
  },
);

test("[control:S1-CURRENCY] matching unknown codes cannot establish a currency", () => {
  const currency = { code: "XXX", exponent: 0 };
  expect(
    decomposeNetWorth({
      ...PRICED_HISTORY,
      base: currency,
      accounts: [{ ...emptyAccount, currency }],
    }),
  ).toEqual({ state: "not_available", reason: "invalid_currency" });
});

test("[control:S1-SCALE] the Base currency and an Account must agree on the exponent", () => {
  const account = {
    ...emptyAccount,
    currency: { code: "EUR", exponent: 0 },
    days: emptyAccount.days.map((day) => ({ ...day, balanceMinor: 100 })),
  };
  expect(decomposeNetWorth({ ...PRICED_HISTORY, accounts: [account] })).toEqual({
    state: "not_available",
    reason: "invalid_currency",
  });
});

const usdDebt = {
  ...emptyAccount,
  classification: "liability",
  currency: { code: "USD", exponent: 2 },
  days: [
    {
      date: first.date,
      source: "provider",
      balanceMinor: 100_000,
      rate: { baseCurrency: "EUR", rateDate: first.date, rate: "1.00" },
    },
    {
      date: second.date,
      source: "derived",
      balanceMinor: 100_000,
      rate: { baseCurrency: "EUR", rateDate: second.date, rate: "0.80" },
    },
  ],
} satisfies NetWorthAccount;

test("[control:S1-EXPONENT] two USD Accounts must agree on the exponent", () => {
  const other = { ...usdDebt, currency: { code: "USD", exponent: 0 } };
  expect(
    decomposeNetWorth({ ...PRICED_HISTORY, asOf: second.date, accounts: [usdDebt, other] }),
  ).toEqual({ state: "not_available", reason: "invalid_currency" });
});

test("[control:S1-DEBT-FX] a weaker dollar reduces the EUR value of a USD liability", () => {
  expect(decomposeNetWorth({ ...PRICED_HISTORY, asOf: second.date, accounts: [usdDebt] })).toEqual({
    state: "ready",
    currency: "EUR",
    openingMinor: -100_000,
    closingMinor: -80_000,
    deltaMinor: 20_000,
    flowsMinor: 0,
    marketMinor: 0,
    fxMinor: 20_000,
    adjustmentsMinor: 0,
  });
});

test("[control:S1-ZERO] a true 0 remains a figure and a day before history has no figure", () => {
  expect(decomposeNetWorth({ ...PRICED_HISTORY, accounts: [emptyAccount] })).toEqual({
    state: "ready",
    currency: "EUR",
    openingMinor: 0,
    closingMinor: 0,
    deltaMinor: 0,
    flowsMinor: 0,
    marketMinor: 0,
    fxMinor: 0,
    adjustmentsMinor: 0,
  });
  expect(decomposeNetWorth({ ...PRICED_HISTORY, base: JPY, accounts: [emptyAccount] })).toEqual({
    state: "not_available",
    reason: "missing_rate",
  });
  const history = rolledHistory("reverse");
  expect(
    decomposeNetWorth({ ...history, from: BALANCE_ROLL_FIXTURES.asset.dayBeforeHistory }),
  ).toEqual({
    state: "not_available",
    reason: "history_shallow",
  });
  for (const historyCompleteFrom of [null, second.date]) {
    expect(
      decomposeNetWorth({
        ...PRICED_HISTORY,
        accounts: [emptyAccount, { ...PRICED_ACCOUNT, historyCompleteFrom }],
      }),
    ).toEqual({
      state: "not_available",
      reason: "history_shallow",
    });
  }
});

test("[control:S1-CLOSE] a closed Account leaves the comparison without a gain or loss", () => {
  const history = {
    ...PRICED_HISTORY,
    accounts: [emptyAccount, { ...PRICED_ACCOUNT, closedOn: second.date, days: [first, second] }],
  };
  expect(decomposeNetWorth({ ...history, asOf: second.date })).toMatchObject({
    state: "ready",
    deltaMinor: 3,
  });
  expect(decomposeNetWorth(history)).toEqual({
    state: "not_available",
    reason: "coverage_changed",
  });
  expect(decomposeNetWorth({ ...history, from: third.date })).toMatchObject({
    state: "ready",
    openingMinor: 0,
    closingMinor: 0,
    deltaMinor: 0,
  });
});

function comparable(history: NetWorthRange, from: string, asOf: string) {
  const change = decomposeNetWorth({ ...history, from, asOf });
  if (change.state !== "ready") throw new Error(change.reason);
  expect(change.deltaMinor).toBe(change.closingMinor - change.openingMinor);
  expect(change.flowsMinor + change.marketMinor + change.fxMinor + change.adjustmentsMinor).toBe(
    change.deltaMinor,
  );
  return change;
}

test("[control:S1-RANGES] every split including an empty interval preserves each component", () => {
  for (const history of [rolledHistory("forward"), rolledHistory("reverse"), PRICED_HISTORY]) {
    const dates = history.accounts.flatMap((account) => account.days.map((day) => day.date));
    const ordered = [...new Set(dates)].sort();
    for (const [i, from] of ordered.entries()) {
      for (const [j, middle] of ordered.entries()) {
        if (j < i) continue;
        for (const asOf of ordered.slice(j)) {
          const whole = comparable(history, from, asOf);
          const left = comparable(history, from, middle);
          const right = comparable(history, middle, asOf);
          expect(left.closingMinor).toBe(right.openingMinor);
          expect(whole.openingMinor).toBe(left.openingMinor);
          expect(whole.closingMinor).toBe(right.closingMinor);
          for (const key of [
            "flowsMinor",
            "marketMinor",
            "fxMinor",
            "adjustmentsMinor",
            "deltaMinor",
          ] as const) {
            expect(left[key] + right[key]).toBe(whole[key]);
          }
        }
      }
    }
  }
});

test("[control:S1-REPLAY] replay preserves the input and reproduces identical JSON", () => {
  const history = rolledHistory("reverse");
  const before = structuredClone(history);
  const result = JSON.stringify(decomposeNetWorth(history));
  expect(JSON.stringify(decomposeNetWorth(history))).toBe(result);
  expect(history).toEqual(before);
  const accounts = [...history.accounts].reverse().map((account) => ({
    ...account,
    days: [...account.days].reverse(),
    flows: [...account.flows].reverse(),
  }));
  expect(JSON.stringify(decomposeNetWorth({ ...history, accounts }))).toBe(result);
});

test("[control:S1-DEBT] a payment reduces debt at the carried rate and an anchor explains the rest", () => {
  const liability: NetWorthAccount = {
    ...PRICED_ACCOUNT,
    classification: "liability",
    flows: [{ date: third.date, amountMinor: 2 }],
    days: [second, { ...third, rate: second.rate, marketMinor: 0, balanceMinor: 1 }],
  };
  expect(
    decomposeNetWorth({ ...PRICED_HISTORY, from: second.date, accounts: [liability] }),
  ).toEqual({
    state: "ready",
    currency: "EUR",
    openingMinor: -4,
    closingMinor: 0,
    deltaMinor: 4,
    flowsMinor: 2,
    marketMinor: 0,
    fxMinor: 0,
    adjustmentsMinor: 2,
  });
});

test("[control:S1-SAFE] exact sums can cancel, but no unsafe total or component can leave Ledger", () => {
  const max = Number.MAX_SAFE_INTEGER;
  const asset: NetWorthAccount = {
    ...emptyAccount,
    days: emptyAccount.days.map((day) => ({ ...day, balanceMinor: max })),
  };
  const debt: NetWorthAccount = { ...asset, classification: "liability" };
  const report = (...accounts: NetWorthAccount[]) =>
    decomposeNetWorth({ ...PRICED_HISTORY, accounts });
  expect(report(asset, asset, debt)).toMatchObject({
    state: "ready",
    openingMinor: max,
    closingMinor: max,
  });
  expect(() => report(asset, asset)).toThrow(MoneyError);
  const offset = {
    ...emptyAccount,
    flows: [{ date: second.date, amountMinor: max }],
    days: emptyAccount.days.map(({ date, balanceMinor }) => ({
      date,
      balanceMinor,
      source: "valuation" as const,
    })),
  };
  expect(() => report(offset, offset)).toThrow(MoneyError);
  expect(() => report({ ...asset, flows: [{ date: second.date, amountMinor: 0.5 }] })).toThrow(
    MoneyError,
  );
});
