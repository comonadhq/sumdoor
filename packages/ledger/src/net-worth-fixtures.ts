import { rollAccount } from "./balances";
import { BALANCE_ROLL_FIXTURES } from "./balances-fixtures";
import type { NetWorthAccount, NetWorthRange } from "./net-worth";

export const EUR = { code: "EUR", exponent: 2 };

export function rolledHistory(direction: "forward" | "reverse") {
  const { asset, liability } = BALANCE_ROLL_FIXTURES;
  const accounts = [asset, liability].map(({ classification, opening, closing, flows }) => {
    const account = {
      classification,
      historyCompleteFrom: opening.date,
      flows,
      currency: EUR,
    };
    const { days } = rollAccount(
      {
        ...account,
        connectionFed: false,
        currentMinor: direction === "reverse" ? closing.amountMinor : null,
        valuations: direction === "forward" ? [opening] : [],
        reported: [],
      },
      closing.date,
    );
    return { ...account, days };
  });
  return { accounts, base: EUR, from: asset.opening.date, asOf: asset.closing.date };
}

export const JPY = { code: "JPY", exponent: 0 };

const start = "2026-10-28";
const middle = "2026-10-29";
const end = "2026-10-30";

export const PRICED_ACCOUNT = {
  classification: "asset",
  currency: JPY,
  historyCompleteFrom: start,
  flows: [
    { date: middle, amountMinor: 2 },
    { date: end, amountMinor: -2 },
  ],
  days: [
    {
      date: start,
      balanceMinor: 1,
      source: "valuation",
      rate: { baseCurrency: "EUR", rate: "0.01", rateDate: start },
    },
    {
      date: middle,
      balanceMinor: 7,
      source: "adjustment",
      rate: { baseCurrency: "EUR", rate: "0.005", rateDate: middle },
      marketMinor: 2,
      adjustmentMinor: 2,
    },
    {
      date: end,
      balanceMinor: 5,
      source: "valuation",
      rate: { baseCurrency: "EUR", rate: "0.015", rateDate: end },
      marketMinor: 2,
    },
  ],
} as const satisfies NetWorthAccount;

export const PRICED_HISTORY = {
  accounts: [PRICED_ACCOUNT],
  base: EUR,
  from: start,
  asOf: end,
} satisfies NetWorthRange;
