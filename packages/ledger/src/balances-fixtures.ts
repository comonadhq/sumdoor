import type { AccountClassification } from "./accounts";
import type { DayAmount } from "./balances";

export type BalanceRollFixture = {
  readonly classification: AccountClassification;
  readonly dayBeforeHistory: string;
  readonly opening: DayAmount;
  readonly closing: DayAmount;
  readonly flows: readonly DayAmount[];
  readonly balances: readonly DayAmount[];
};

const DAY_BEFORE_HISTORY = "2026-09-28";

const ASSET_OPENING = { date: "2026-09-29", amountMinor: 125_000 };
const ASSET_CLOSING = { date: "2026-10-04", amountMinor: 125_450 };

const LIABILITY_OPENING = { date: "2026-09-29", amountMinor: 42_500 };
const LIABILITY_CLOSING = { date: "2026-10-04", amountMinor: 24_000 };

/**
 * One asset and one liability Account with their flows and the Daily balance of each day (I7).
 * History is complete from `opening`. The roll gives `balances` forward from `opening` and backwards from `closing`.
 * A liability is positive when it is owed. One flow is on the day before the history, and that day has no balance.
 */
export const BALANCE_ROLL_FIXTURES = {
  asset: {
    classification: "asset",
    dayBeforeHistory: DAY_BEFORE_HISTORY,
    opening: ASSET_OPENING,
    closing: ASSET_CLOSING,
    flows: [
      { date: DAY_BEFORE_HISTORY, amountMinor: -900 },
      { date: "2026-09-29", amountMinor: 250 },
      { date: "2026-09-30", amountMinor: -300 },
      { date: "2026-10-01", amountMinor: 1_000 },
      { date: "2026-10-01", amountMinor: -50 },
      { date: "2026-10-03", amountMinor: -200 },
    ],
    balances: [
      ASSET_OPENING,
      { date: "2026-09-30", amountMinor: 124_700 },
      { date: "2026-10-01", amountMinor: 125_650 },
      { date: "2026-10-02", amountMinor: 125_650 },
      { date: "2026-10-03", amountMinor: 125_450 },
      ASSET_CLOSING,
    ],
  },
  liability: {
    classification: "liability",
    dayBeforeHistory: DAY_BEFORE_HISTORY,
    opening: LIABILITY_OPENING,
    closing: LIABILITY_CLOSING,
    flows: [
      { date: DAY_BEFORE_HISTORY, amountMinor: -900 },
      { date: "2026-09-29", amountMinor: -2_500 },
      { date: "2026-09-30", amountMinor: -1_250 },
      { date: "2026-10-01", amountMinor: 20_000 },
      { date: "2026-10-01", amountMinor: -400 },
      { date: "2026-10-03", amountMinor: 150 },
    ],
    balances: [
      LIABILITY_OPENING,
      { date: "2026-09-30", amountMinor: 43_750 },
      { date: "2026-10-01", amountMinor: 24_150 },
      { date: "2026-10-02", amountMinor: 24_150 },
      { date: "2026-10-03", amountMinor: 24_000 },
      LIABILITY_CLOSING,
    ],
  },
} as const satisfies { readonly [Class in AccountClassification]: BalanceRollFixture };
