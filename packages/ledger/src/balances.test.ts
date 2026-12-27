import { describe, expect, test } from "bun:test";

import {
  type AccountToRoll,
  flowsFactor,
  rollAccount,
  type RolledSource,
  rollEnd,
  snapshotDate,
  snapshotKey,
  yearBefore,
} from "./balances";
import { BALANCE_ROLL_FIXTURES } from "./balances-fixtures";
import { MoneyError } from "./money";

const FLOWS = [
  { date: "2026-10-02", amountMinor: -300 },
  { date: "2026-10-03", amountMinor: 1_000 },
  { date: "2026-10-03", amountMinor: -50 },
  { date: "2026-10-05", amountMinor: -200 },
];

const account = (change: Partial<AccountToRoll> = {}): AccountToRoll => ({
  classification: "asset",
  connectionFed: false,
  historyCompleteFrom: "2026-10-01",
  currentMinor: null,
  valuations: [],
  reported: [],
  flows: FLOWS,
  ...change,
});

const valued = (date: string, amountMinor: number) => ({ date, amountMinor });

const rolled = (change: Partial<AccountToRoll>, end = "2026-10-05") => {
  const { currentMinor, days } = rollAccount(account(change), end);
  return {
    currentMinor,
    days: days.map(({ date, balanceMinor, source }) => [date.slice(5), balanceMinor, source]),
  };
};

describe("the roll of one Account", () => {
  test("I7_balance_roll_forward: an asset adds each day's flows to the balance of the day before [control:B08-S3-FORWARD]", () => {
    expect(rolled({ valuations: [valued("2026-10-01", 5_000)] })).toEqual({
      currentMinor: 5_450,
      days: [
        ["10-01", 5_000, "valuation"],
        ["10-02", 4_700, "derived"],
        ["10-03", 5_650, "derived"],
        ["10-04", 5_650, "derived"],
        ["10-05", 5_450, "derived"],
      ],
    });
  });

  test("I7_balance_roll_forward: a liability subtracts them, because what is owed is positive [control:B08-S3-LIABILITY]", () => {
    expect(
      rolled({ classification: "liability", valuations: [valued("2026-10-01", 5_000)] }),
    ).toEqual({
      currentMinor: 4_550,
      days: [
        ["10-01", 5_000, "valuation"],
        ["10-02", 5_300, "derived"],
        ["10-03", 4_350, "derived"],
        ["10-04", 4_350, "derived"],
        ["10-05", 4_550, "derived"],
      ],
    });
    expect([flowsFactor("asset"), flowsFactor("liability")]).toEqual([1, -1]);
  });

  test("I7_balance_roll_forward: the current balance derives backwards to the start of complete history and no further [control:B08-S3-REVERSE]", () => {
    expect(rolled({ currentMinor: 5_450 })).toEqual({
      currentMinor: 5_450,
      days: [
        ["10-01", 5_000, "reverse_derived"],
        ["10-02", 4_700, "reverse_derived"],
        ["10-03", 5_650, "reverse_derived"],
        ["10-04", 5_650, "reverse_derived"],
        ["10-05", 5_450, "reverse_derived"],
      ],
    });
    expect(rolled({ classification: "liability", currentMinor: 4_550 }).days[0]).toEqual([
      "10-01",
      5_000,
      "reverse_derived",
    ]);
  });

  test("I7_balance_roll_forward: a later end over unchanged flows changes no day before it", () => {
    for (const change of [{ currentMinor: 5_450 }, { valuations: [valued("2026-10-01", 5_000)] }]) {
      const first = rolled(change);
      const second = rolled(change, "2026-10-07");
      expect(second.currentMinor).toBe(first.currentMinor);
      expect(second.days.slice(0, 5)).toEqual(first.days);
      expect(second.days.slice(5).map(([, balance]) => balance)).toEqual([5_450, 5_450]);
    }
  });

  test("I7_balance_roll_forward: each Valuation restarts the roll, and the days before the earliest derive backwards [control:B08-S3-ANCHORS]", () => {
    expect(
      rolled({ valuations: [valued("2026-10-04", 9_000), valued("2026-10-03", 800)] }),
    ).toEqual({
      currentMinor: 8_800,
      days: [
        ["10-01", 150, "reverse_derived"],
        ["10-02", -150, "reverse_derived"],
        ["10-03", 800, "valuation"],
        ["10-04", 9_000, "valuation"],
        ["10-05", 8_800, "derived"],
      ],
    });
  });

  test("I7_balance_roll_forward: with no start of complete history no day stands before the earliest anchor", () => {
    expect(
      rolled({ historyCompleteFrom: null, valuations: [valued("2026-10-04", 9_000)] }).days,
    ).toEqual([
      ["10-04", 9_000, "valuation"],
      ["10-05", 8_800, "derived"],
    ]);
    expect(rolled({ historyCompleteFrom: null, currentMinor: 7 }).days).toEqual([
      ["10-05", 7, "reverse_derived"],
    ]);
  });

  test("I7_balance_roll_forward: an Account with no anchor gets no day and is never rolled from 0 [control:B08-S3-NO-ANCHOR]", () => {
    expect(rolled({})).toEqual({ currentMinor: null, days: [] });
  });

  test("I7_balance_roll_forward: a Valuation before complete history anchors nothing and leaves no current balance [control:B08-S3-EARLY-VALUATION]", () => {
    const early = [valued("2026-09-30", 5_000)];
    expect(rolled({ currentMinor: 5_000, valuations: early })).toEqual({
      currentMinor: null,
      days: [],
    });
    expect(
      rolled({ currentMinor: 5_000, valuations: [...early, valued("2026-10-04", 9_000)] }),
    ).toEqual({
      currentMinor: 8_800,
      days: [
        ["10-01", 8_350, "reverse_derived"],
        ["10-02", 8_050, "reverse_derived"],
        ["10-03", 9_000, "reverse_derived"],
        ["10-04", 9_000, "valuation"],
        ["10-05", 8_800, "derived"],
      ],
    });
  });

  test("I7_balance_roll_forward: a reported day outranks a Valuation, restarts the roll and is not given back [control:B08-S3-REPORTED]", () => {
    expect(
      rolled({
        valuations: [valued("2026-10-01", 5_000), valued("2026-10-03", 1)],
        reported: [valued("2026-10-03", 6_000)],
      }),
    ).toEqual({
      currentMinor: -199,
      days: [
        ["10-01", 5_000, "valuation"],
        ["10-02", 4_700, "derived"],
        ["10-04", 6_000, "derived"],
        ["10-05", 5_800, "derived"],
      ],
    });
  });

  test("I7_balance_roll_forward: a reported day before complete history anchors nothing [control:B08-S3-EARLY-REPORTED]", () => {
    const reported = [valued("2026-09-30", 1)];
    expect(rolled({ reported })).toEqual({ currentMinor: null, days: [] });
    expect(rolled({ reported, valuations: [valued("2026-10-04", 9_000)] })).toEqual({
      currentMinor: 8_800,
      days: [
        ["10-01", 8_350, "reverse_derived"],
        ["10-02", 8_050, "reverse_derived"],
        ["10-03", 9_000, "reverse_derived"],
        ["10-04", 9_000, "valuation"],
        ["10-05", 8_800, "derived"],
      ],
    });
  });

  test("I7_balance_roll_forward: a Valuation of 0 on a day with flows gives 0 for that day [control:B08-S3-ZERO-ANCHOR]", () => {
    expect(rolled({ valuations: [valued("2026-10-02", 100), valued("2026-10-03", 0)] })).toEqual({
      currentMinor: -200,
      days: [
        ["10-01", 400, "reverse_derived"],
        ["10-02", 100, "valuation"],
        ["10-03", 0, "valuation"],
        ["10-04", 0, "derived"],
        ["10-05", -200, "derived"],
      ],
    });
  });

  test("I7_balance_roll_forward: an Account that a Connection feeds with no Valuation ends on its provider day [control:B08-S3-CONNECTION-ONLY]", () => {
    expect(rolled({ connectionFed: true, currentMinor: 5_450 })).toEqual({
      currentMinor: 5_450,
      days: [
        ["10-01", 5_000, "reverse_derived"],
        ["10-02", 4_700, "reverse_derived"],
        ["10-03", 5_650, "reverse_derived"],
        ["10-04", 5_650, "reverse_derived"],
        ["10-05", 5_450, "provider"],
      ],
    });
  });

  test("I7_balance_roll_forward: the current balance of an Account that a Connection feeds is the provider day at the end and never changes [control:B08-S3-CONNECTION]", () => {
    const fed = rolled({
      connectionFed: true,
      currentMinor: 4_000,
      valuations: [valued("2026-10-04", 9_000)],
    });
    expect(fed.currentMinor).toBe(4_000);
    expect(fed.days.slice(3)).toEqual([
      ["10-04", 9_000, "valuation"],
      ["10-05", 4_000, "provider"],
    ]);
    expect(
      rolled({ connectionFed: true, currentMinor: 4_000, reported: [valued("2026-10-05", 3)] })
        .days,
    ).toEqual([
      ["10-01", -447, "reverse_derived"],
      ["10-02", -747, "reverse_derived"],
      ["10-03", 203, "reverse_derived"],
      ["10-04", 203, "reverse_derived"],
    ]);
  });

  test("I7_balance_roll_forward: the days run through each month end, leap years among them", () => {
    const daysFrom = (start: string, end: string) =>
      rollAccount(account({ historyCompleteFrom: start, currentMinor: 1, flows: [] }), end).days;
    const year = Array.from({ length: 366 }, (_, at) =>
      new Date(Date.UTC(2028, 0, 1 + at)).toISOString().slice(0, 10),
    );
    expect(daysFrom("2028-01-01", "2028-12-31").map(({ date }) => date)).toEqual(year);
    expect(daysFrom("2025-12-31", "2027-01-01")).toHaveLength(367);
    expect(daysFrom("1900-02-28", "1900-03-01").map(({ date }) => date)).toEqual([
      "1900-02-28",
      "1900-03-01",
    ]);
    expect(daysFrom("2000-02-28", "2000-03-01")).toHaveLength(3);
  });

  test("I7_balance_roll_forward: history that starts after the end gives no day", () => {
    expect(rolled({ historyCompleteFrom: "2026-10-06", currentMinor: 7 })).toEqual({
      currentMinor: 7,
      days: [],
    });
  });

  test("I7_balance_roll_forward: a flow after the end is not in any balance", () => {
    expect(rolled({ valuations: [valued("2026-10-01", 5_000)] }, "2026-10-04")).toMatchObject({
      currentMinor: 5_650,
      days: { length: 4 },
    });
  });

  test("I7_balance_roll_forward: a balance outside the safe integers is refused, and the refusal holds no amount", () => {
    const roll = () => rolled({ valuations: [valued("2026-10-02", Number.MAX_SAFE_INTEGER)] });
    expect(roll).toThrow(MoneyError);
    expect(roll).toThrow(/^a rolled balance is outside the safe integer range$/);
  });

  test("I7_balance_roll_forward: a liability with a flow of 0 reads 0, never -0", () => {
    const { days } = rollAccount(
      account({
        classification: "liability",
        valuations: [valued("2026-10-01", 0)],
        flows: [{ date: "2026-10-02", amountMinor: 0 }],
      }),
      "2026-10-02",
    );
    expect(days.map(({ balanceMinor }) => Object.is(balanceMinor, 0))).toEqual([true, true]);
  });

  test("I7_balance_roll_forward: the days that derive backwards from an anchor of -0 read 0, never -0 [control:B08-S3-NEGATIVE-ZERO]", () => {
    const { days } = rollAccount(
      account({ valuations: [valued("2026-10-03", -0)], flows: [] }),
      "2026-10-03",
    );
    const derived = days.filter(({ source }) => source === "reverse_derived");
    expect(derived.map(({ balanceMinor }) => Object.is(balanceMinor, -0))).toEqual([false, false]);
  });
});

describe.each(Object.values(BALANCE_ROLL_FIXTURES))(
  "the exported fixture of the $classification Account",
  ({ classification, dayBeforeHistory, opening, closing, flows, balances }) => {
    const roll = (change: Partial<AccountToRoll>) =>
      rollAccount(
        account({ classification, historyCompleteFrom: opening.date, flows, ...change }),
        closing.date,
      );
    const sourced = (source: RolledSource) =>
      balances.map(({ date, amountMinor }) => ({ date, balanceMinor: amountMinor, source }));

    test("I7_balance_roll_forward: each expected balance is that of the day before plus the factor times the flows of the day", () => {
      const factor = classification === "liability" ? -1 : 1;
      for (const [at, { date, amountMinor }] of balances.entries()) {
        const before = balances[at - 1];
        if (before === undefined) continue;
        const flowed = flows
          .filter((flow) => flow.date === date)
          .reduce((sum, flow) => sum + flow.amountMinor, 0);
        expect([date, amountMinor]).toEqual([date, before.amountMinor + factor * flowed]);
      }
      expect([balances[0], balances.at(-1)]).toEqual([opening, closing]);
    });

    test("I7_balance_roll_forward: the opening Valuation rolls forward to the expected balances [control:B08-S5-I7-FORWARD]", () => {
      const [, ...derived] = sourced("derived");
      expect(roll({ valuations: [opening] })).toEqual({
        currentMinor: closing.amountMinor,
        days: [
          { date: opening.date, balanceMinor: opening.amountMinor, source: "valuation" },
          ...derived,
        ],
      });
    });

    test("I7_balance_roll_forward: the closing balance derives backwards to the same balances and to no day before the history [control:B08-S5-I7-REVERSE]", () => {
      const { currentMinor, days } = roll({ currentMinor: closing.amountMinor });
      expect({ currentMinor, days }).toEqual({
        currentMinor: closing.amountMinor,
        days: sourced("reverse_derived"),
      });
      expect(flows.map(({ date }) => date)).toContain(dayBeforeHistory);
      expect(days.map(({ date }) => date)).not.toContain(dayBeforeHistory);
    });
  },
);

describe("the date and the key of a run", () => {
  test.each([
    ["west of UTC at 00:30 UTC", "2026-10-30", "2026-10-31", "2026-10-31"],
    ["east of UTC at 23:30 UTC", "2026-11-01", "2026-10-31", "2026-11-01"],
    ["in UTC", "2026-10-31", "2026-10-31", "2026-10-31"],
  ])(
    "[control:B08-S3-DATE] a Space %s takes the later of its two days",
    (_zone, local, utc, date) => {
      expect(snapshotDate(local, utc)).toBe(date);
    },
  );

  test("[control:B08-S3-KEY] a write's key names the task, the Space and the correlation id", () => {
    expect(snapshotKey("space-1", "request-9")).toBe("ledger.snapshot_balances:space-1:request-9");
  });

  test("[control:B08-S3-ROLL-END] a run ends on the latest day that the Space holds, and never before its own date", () => {
    expect(rollEnd("2026-10-31", [])).toBe("2026-10-31");
    expect(rollEnd("2026-10-31", ["2026-11-03", "2026-10-02"])).toBe("2026-11-03");
    expect(rollEnd("2026-11-03", ["2026-10-31"])).toBe("2026-11-03");
  });

  test.each([
    ["2026-10-31", "2025-10-31"],
    ["2028-02-29", "2027-02-28"],
  ])("the day one year before %s is %s", (date, before) => {
    expect(yearBefore(date)).toBe(before);
  });
});
