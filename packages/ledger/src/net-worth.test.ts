import { expect, test } from "bun:test";

import { decomposeNetWorth, type NetWorthAccount, type NetWorthDay } from "./net-worth";
import { EUR, JPY, PRICED_ACCOUNT, PRICED_HISTORY, rolledHistory } from "./net-worth-fixtures";

test("[control:S1-ROLL] I7: both DS-224 rolls gain 450 on the asset and 18,500 on the debt", () => {
  for (const history of [rolledHistory("forward"), rolledHistory("reverse")]) {
    const gains = history.accounts.map((account) => {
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
    [[first, { ...second, adjustmentMinor: 0 }, third], "unexplained"],
    [[first, second, { ...third, source: "provider" }], "unexplained"],
  ] as const) {
    expect(changeFor(days)).toEqual({ state: "not_available", reason });
  }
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
  const history = rolledHistory("reverse");
  expect(decomposeNetWorth({ ...history, from: "2026-09-28" })).toEqual({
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
  expect(decomposeNetWorth({ ...history, from: third.date })).toEqual(
    decomposeNetWorth({ ...history, from: third.date, accounts: [emptyAccount] }),
  );
});
