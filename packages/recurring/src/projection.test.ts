import { expect, test } from "bun:test";

import { previousDueDate } from "./cadence";
import {
  amountMatches,
  type CalendarSeries,
  detect,
  type HistoryRow,
  isSlotOccupied,
  matchDates,
  type MigrationHint,
  nextAfterMembers,
  nextDueDate,
  type Occurrence,
  openOccurrences,
  paymentStatus,
  projectBills,
  type ProjectionInput,
  reserveMargin,
  type ScheduleRow,
  seriesSchedule,
  slotMargin,
  stepSeriesDate,
} from "./index";

const spaceId = "home";
const range = { spaceId, from: "2026-04-01", to: "2026-04-30", asOf: "2026-04-01" };
const payer = {
  accountId: "payer",
  cashCoverage: true,
  currency: "EUR",
  balanceMinor: 500n,
  historyCompleteFrom: "2025-01-01",
} satisfies ProjectionInput["accounts"][number];
const schedule: ScheduleRow = {
  spaceId,
  targetAccountId: "loan",
  payingAccountId: "payer",
  cadence: "monthly",
  dueDate: "2026-04-10",
  amountMinor: 500n,
  currency: "EUR",
  source: "loan_payment",
  importance: "essential",
};
const history: HistoryRow[] = ["01", "02", "03"].map((month) => ({
  id: month,
  spaceId,
  accountId: "payer",
  leg: "debit",
  targetAccountId: "loan",
  currency: "EUR",
  bookedDate: "2026-" + month + "-10",
  authorizedDate: null,
  amountMinor: -500n,
  merchantId: null,
  nameKey: null,
  synthetic: false,
  status: "posted",
}));
const hint: MigrationHint = {
  spaceId,
  targetAccountId: "loan",
  cadence: "monthly",
  currency: "EUR",
  source: "PaymentPlan",
};

function monthly(hints: MigrationHint[] = []) {
  const [series] = detect({ history, hints, asOf: range.asOf });
  if (!series) throw new Error("Missing monthly history");
  return {
    ...series,
    id: "series",
    targetAccountId: "loan",
    importance: "essential" as const,
    day: 10,
  };
}

test("[control:B20-ONCE] history, corroboration and repeated schedules yield the same debit", () => {
  const read = (hints: MigrationHint[], schedules: ScheduleRow[]) =>
    projectBills({
      ...range,
      series: [monthly(hints)],
      occurrences: [],
      schedules,
      accounts: [payer],
    });
  const original = read([], []);
  expect(original.rows).toMatchObject([
    { dueDate: "2026-04-10", amountMinor: 500n, projectedBalanceMinor: 0n, mayNotBeCovered: false },
  ]);
  expect(original.committed).toEqual([{ currency: "EUR", amountMinor: 500n }]);
  expect(read([hint], [])).toEqual(original);
  expect(read([], [schedule])).toEqual(original);
  expect(read([hint], [schedule, { ...schedule, source: "card_due" }, schedule])).toEqual(original);
});

const bill: Occurrence = {
  id: "bill",
  spaceId,
  seriesId: "series",
  source: "series",
  inboxItemId: null,
  expectedDate: schedule.dueDate,
  targetAccountId: "loan",
  cadence: "monthly",
  expectedMinor: 500n,
  overrideAmountMinor: 501n,
  currency: "EUR",
  transactionId: null,
  paymentDate: null,
  status: "expected",
};
const input: ProjectionInput = {
  ...range,
  accounts: [payer],
  series: [monthly()],
  occurrences: [bill],
  schedules: [schedule],
};

const september = { spaceId, asOf: "2026-09-11", from: "2026-09-01", to: "2026-09-30" };
const septemberBill = {
  ...bill,
  expectedDate: "2026-09-10",
  expectedMinor: 50_000n,
  overrideAmountMinor: null,
};
const septemberSchedule = {
  ...schedule,
  dueDate: septemberBill.expectedDate,
  amountMinor: 50_000n,
};
const payment = { id: "sep", effectiveDate: "2026-09-10", amountMinor: -50_000n, currency: "EUR" };

function backfilled(targetAccountId: string | null, effectiveDate = payment.effectiveDate) {
  const series = {
    ...monthly(),
    targetAccountId,
    nextExpected: "2026-10-10",
    expectedMinor: 50_000n,
  };
  return {
    ...september,
    accounts: [{ ...payer, balanceMinor: 40_000n }],
    series: [series],
    occurrences: [{ ...septemberBill, targetAccountId }],
    memberPayments: [
      {
        seriesId: series.id,
        targetAccountId,
        cadence: series.cadence,
        dayWindow: 4,
        tolerancePct: 2,
        payments: [{ ...payment, effectiveDate }],
      },
    ],
  };
}

test.each(["with", "without"])(
  "[control:B20-MEMBER-LOAN] a stored loan paid through history keeps the balance %s a schedule",
  (feed) => {
    const loan = { ...backfilled("loan"), schedules: feed === "with" ? [septemberSchedule] : [] };
    expect(projectBills(loan)).toMatchObject({
      rows: [
        {
          occurrenceId: "bill",
          dueDate: "2026-09-10",
          status: "paid",
          transactionId: "sep",
          cashMinor: null,
          committedMinor: null,
          projectedBalanceMinor: 40_000n,
          mayNotBeCovered: false,
        },
      ],
      overdue: [],
      committed: [],
    });
    expect(projectBills({ ...loan, from: september.asOf })).toMatchObject({
      rows: [],
      overdue: [],
      committed: [],
    });
  },
);

test("[control:B20-MEMBER-RENT] a payment against edited rent leaves only next month's rent due", () => {
  const rent = {
    ...backfilled(null),
    accounts: [{ ...payer, balanceMinor: 60_000n }],
    occurrences: [
      { ...septemberBill, targetAccountId: null, cadence: null, overrideAmountMinor: 55_000n },
    ],
    to: "2026-10-31",
  };
  expect(projectBills(rent)).toMatchObject({
    rows: [
      {
        occurrenceId: "bill",
        status: "paid_different",
        transactionId: "sep",
        amountMinor: 55_000n,
        cashMinor: null,
        committedMinor: null,
      },
      { dueDate: "2026-10-10", projectedBalanceMinor: 10_000n, mayNotBeCovered: false },
    ],
    overdue: [],
    committed: [{ currency: "EUR", amountMinor: 50_000n }],
  });
});

test("[control:B20-MEMBER-STATE] only open bills take a historical payment within the date window", () => {
  const read = (status: Occurrence["status"], transactionId: string | null, date: string) =>
    projectBills({
      ...backfilled("loan", date),
      schedules: [septemberSchedule],
      occurrences: [
        { ...septemberBill, status, transactionId, paymentDate: transactionId ? date : null },
      ],
    }).rows[0];
  for (const status of ["skipped", "paid", "paid_different", "late"] as const) {
    expect(read(status, null, "2026-09-11")).toMatchObject({
      status,
      transactionId: null,
      cashMinor: null,
    });
  }
  expect(read("paid", "original", "2026-09-11")).toMatchObject({
    status: "paid",
    transactionId: "original",
    cashMinor: null,
  });
  expect(read("expected", "original", "2026-09-11")?.transactionId).toBe("original");
  expect(read("missed", null, "2026-09-09")).toMatchObject({
    status: "paid",
    transactionId: "sep",
    cashMinor: null,
  });
  expect(read("overdue", null, "2026-09-11")).toMatchObject({
    status: "late",
    transactionId: "sep",
    cashMinor: null,
  });
  for (const date of ["2026-09-05", "2026-09-12"]) {
    expect(read("expected", null, date)).toMatchObject({
      status: "overdue",
      transactionId: null,
      cashMinor: -50_000n,
    });
  }
});

test("[control:B20-MEMBER-KEY] a target and cadence can match without a series ID but cannot reuse a payment", () => {
  const loan = backfilled("loan");
  const due: Occurrence = { ...septemberBill, seriesId: null, source: "loan_payment" };
  const other: Occurrence = { ...due, id: "other", cadence: "quarterly" };
  const read = (second: Occurrence) =>
    projectBills({ ...loan, occurrences: [due, second] }).rows.map((row) => [
      row.occurrenceId,
      row.transactionId,
    ]);
  expect(read(other)).toEqual([
    ["bill", "sep"],
    ["other", null],
  ]);
  expect(
    read({ ...other, status: "paid", transactionId: "sep", paymentDate: payment.effectiveDate }),
  ).toEqual([
    ["bill", null],
    ["other", "sep"],
  ]);
});

test("[control:B20-MEMBER-SERIES] a stored date still belongs to its series after a cadence change", () => {
  const result = projectBills({
    ...backfilled("loan"),
    occurrences: [{ ...septemberBill, cadence: "quarterly" }],
  });
  expect(result.rows).toMatchObject([
    { occurrenceId: "bill", status: "paid", transactionId: "sep" },
  ]);
});

const november = { spaceId, asOf: "2026-11-01", from: "2026-11-01", to: "2026-11-30" };
const nextPayment = {
  ...monthly(),
  name: "Monthly payment",
  expectedMinor: 50_000n,
  nextExpected: "2026-11-10",
};

const detachedBill = { ...septemberBill, targetAccountId: null, cadence: null };
const targetBill: Occurrence = {
  ...septemberBill,
  id: "target",
  source: "loan_payment",
  seriesId: null,
  expectedMinor: 15_000n,
};
const septemberLoan = { ...september, accounts: [payer], series: [nextPayment] };

test.each([
  ["skipped", 50_000n],
  ["overdue", 65_000n],
] as const)(
  "[control:B20-DETACHED-DATE] both ID orders keep the %s target bill and the overdue series",
  (status, amountMinor) => {
    const low = "00000000-0000-4000-8000-000000000001";
    const high = "00000000-0000-4000-8000-000000000002";
    for (const [active, other] of [
      [low, high],
      [high, low],
    ] as const) {
      const result = projectBills({
        ...septemberLoan,
        occurrences: [
          { ...detachedBill, id: active, status: "overdue" },
          { ...targetBill, id: other, status },
        ],
      });
      expect(result.committed).toEqual([{ currency: "EUR", amountMinor }]);
      expect(result.rows).toHaveLength(2);
      expect(result.rows).toMatchObject([
        {
          occurrenceId: active,
          seriesId: nextPayment.id,
          status: "overdue",
          committedMinor: 50_000n,
        },
        { occurrenceId: other, seriesId: null, status, payingAccountId: null, importance: "other" },
      ]);
      expect(result.rows[1]?.name).toBeUndefined();
    }
  },
);

test("[control:B20-DETACHED-ONLY] the series and schedule count the stored bill once after the target bill leaves", () => {
  const result = projectBills({
    ...septemberLoan,
    asOf: septemberBill.expectedDate,
    series: [{ ...nextPayment, nextExpected: septemberBill.expectedDate }],
    occurrences: [detachedBill],
    schedules: [septemberSchedule],
  });
  expect(result.rows).toHaveLength(1);
  expect(result.rows).toMatchObject([
    { occurrenceId: detachedBill.id, seriesId: nextPayment.id, status: "expected" },
  ]);
  expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 50_000n }]);
});

test("[control:B20-DETACHED-SCHEDULE] each schedule keeps its own bill and payer on a shared date", () => {
  const other = {
    ...septemberSchedule,
    amountMinor: 15_000n,
    payingAccountId: "other",
    name: "Other loan",
  };
  const result = projectBills({
    ...septemberLoan,
    occurrences: [
      { ...detachedBill, status: "overdue" },
      { ...targetBill, status: "skipped" },
    ],
    schedules: [septemberSchedule, other],
  });
  expect(result.rows).toHaveLength(2);
  expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 50_000n }]);
  expect(result.rows).toMatchObject([
    {
      occurrenceId: detachedBill.id,
      seriesId: nextPayment.id,
      status: "overdue",
      payingAccountId: "payer",
    },
    {
      occurrenceId: targetBill.id,
      seriesId: null,
      status: "skipped",
      payingAccountId: "other",
      name: other.name,
    },
  ]);
});

test("[control:B20-DETACHED-MEMBER] a member payment settles the series bill on the shared date", () => {
  const result = projectBills({
    ...backfilled("loan"),
    occurrences: [detachedBill, targetBill],
  });
  expect(result.rows).toMatchObject([
    { occurrenceId: detachedBill.id, status: "paid", transactionId: payment.id },
    { occurrenceId: targetBill.id, seriesId: null, status: "overdue", transactionId: null },
  ]);
  expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 15_000n }]);
});

test.each([
  { source: "loan_payment", importance: "essential" },
  { source: "card_due", importance: "essential" },
  { source: "loan_payment", importance: "transfer" },
  { source: "card_due", importance: "transfer" },
] as const)(
  "[control:B20-TARGET-PAYER] overdue $source carries $importance into November",
  ({ source, importance }) => {
    const result = projectBills({
      ...november,
      accounts: [{ ...payer, balanceMinor: 80_000n }],
      series: [{ ...nextPayment, importance }],
      occurrences: [
        {
          ...septemberBill,
          source,
          seriesId: null,
          expectedMinor: 45_000n,
          overrideAmountMinor: 50_000n,
        },
      ],
    });
    expect(result).toMatchObject({
      overdue: [
        {
          source,
          occurrenceId: "bill",
          dueDate: "2026-09-10",
          status: "overdue",
          payingAccountId: "payer",
          importance,
          name: nextPayment.name,
          direction: "outflow",
          amountMinor: 50_000n,
          projectedBalanceMinor: 30_000n,
        },
      ],
      rows: [{ dueDate: "2026-11-10", projectedBalanceMinor: -20_000n, mayNotBeCovered: true }],
      committed: importance === "transfer" ? [] : [{ currency: "EUR", amountMinor: 100_000n }],
      coverage: { state: "ready", reasons: [] },
    });
  },
);

test("[control:B20-TARGET-KEY] only a unique eligible target, cadence and currency supply a payer", () => {
  const occurrence: Occurrence = { ...septemberBill, seriesId: null, source: "card_due" };
  const other = {
    ...nextPayment,
    id: "other",
    primaryAccountId: "other",
    importance: "transfer" as const,
    nextExpected: null,
  };
  const read = (series: CalendarSeries[], row = occurrence) =>
    projectBills({
      ...november,
      series,
      accounts: [payer],
      occurrences: [row],
    }).overdue[0];
  const unrelated = [
    { ...other, currency: "USD" },
    { ...other, id: "quarter", cadence: "quarterly" as const },
    { ...other, id: "away", spaceId: "foreign" },
    { ...other, id: "card", targetAccountId: "card" },
  ];
  expect(read([nextPayment, ...unrelated])).toMatchObject({
    payingAccountId: "payer",
    importance: "essential",
  });
  expect(read(unrelated)).toMatchObject({ payingAccountId: null, importance: "other" });
  expect(read([nextPayment, other])).toMatchObject({ payingAccountId: null, importance: "other" });
  expect(read([other, nextPayment])).toEqual(read([nextPayment, other]));
  expect(read([nextPayment], { ...occurrence, currency: null, expectedMinor: null })).toMatchObject(
    {
      payingAccountId: null,
      currency: null,
      amountMinor: null,
    },
  );
});

test("[control:B20-CASH] a prior overdue override is due until paid or skipped", () => {
  const date = "2026-04-11";
  const due = projectBills({ ...input, asOf: date, from: date });
  expect(due.rows).toEqual([]);
  expect(due.overdue).toMatchObject([
    { status: "overdue", amountMinor: 501n, projectedBalanceMinor: -1n, mayNotBeCovered: true },
  ]);
  expect(due.committed).toEqual([{ currency: "EUR", amountMinor: 501n }]);
  for (const status of [
    "paid",
    "late",
    "paid_different",
    "skipped",
    "missed",
    "overdue",
  ] as const) {
    const outstanding = status === "missed" || status === "overdue";
    const transactionId = outstanding || status === "skipped" ? null : "posted";
    const row = { ...bill, status, transactionId, paymentDate: transactionId ? range.asOf : null };
    const result = projectBills({ ...input, occurrences: [row, row] });
    expect(result.rows).toMatchObject([
      {
        status,
        transactionId,
        cashMinor: outstanding ? -501n : null,
        projectedBalanceMinor: outstanding ? -1n : 500n,
      },
    ]);
    expect(result.committed).toEqual(outstanding ? [{ currency: "EUR", amountMinor: 501n }] : []);
  }
});

test("[control:B20-ORDER] separate targets, Merchant streams, invoices and manual bills survive permutations", () => {
  const series = [
    monthly(),
    ...["small", "large"].map((id) => ({ ...monthly(), id, targetAccountId: null })),
  ];
  const schedules = [
    schedule,
    { ...schedule, targetAccountId: "card" },
    { ...schedule, spaceId: "foreign", targetAccountId: "different" },
  ];
  const occurrences: Occurrence[] = [
    bill,
    ...["one", "two"].flatMap((id) => {
      const manual: Occurrence = {
        ...bill,
        id,
        source: "manual",
        seriesId: null,
        targetAccountId: null,
        cadence: null,
        overrideAmountMinor: null,
      };
      return [manual, { ...manual, id: "file" + id, source: "invoice" as const, inboxItemId: id }];
    }),
  ];
  const expected = projectBills({ ...input, series, schedules, occurrences });
  expect(expected.rows).toHaveLength(8);
  expect(expected.committed).toEqual([{ currency: "EUR", amountMinor: 4001n }]);
  for (let i = 0; i < occurrences.length; i++) {
    const rotated = [...occurrences.slice(i), ...occurrences.slice(0, i)];
    expect(
      projectBills({
        ...input,
        series: [...series.reverse(), ...series],
        schedules: schedules.reverse(),
        occurrences: [...rotated, ...rotated],
      }),
    ).toEqual(expected);
  }
});

test("[control:B20-PAYER] only income on this payer funds subsequent bills, Transfers never add spend", () => {
  const salary = {
    ...monthly(),
    id: "salary",
    targetAccountId: null,
    importance: "income" as const,
    direction: "inflow" as const,
    nextExpected: "2026-04-11",
    expectedMinor: 200n,
  };
  const other = {
    ...salary,
    id: "second",
    primaryAccountId: "second",
    currency: "GBP",
    nextExpected: "2026-04-05",
    expectedMinor: 99999999999999999n,
  };
  const transfer: ScheduleRow = {
    ...schedule,
    targetAccountId: "savings",
    dueDate: "2026-04-13",
    amountMinor: 199n,
    importance: "transfer",
  };
  const result = projectBills({
    ...input,
    accounts: [payer, { ...payer, accountId: "second", currency: "GBP" }],
    series: [salary, monthly(), other],
    schedules: [transfer],
  });
  expect(result.rows.map((r) => [r.projectedBalanceMinor, r.mayNotBeCovered])).toEqual([
    [100000000000000499n, false],
    [-1n, true],
    [199n, false],
    [0n, false],
  ]);
  expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 501n }]);
  expect(result.income).toEqual([
    { currency: "EUR", amountMinor: 200n },
    { currency: "GBP", amountMinor: 99999999999999999n },
  ]);
  expect(result.rows.at(-1)).toMatchObject({ cashMinor: -199n, committedMinor: null });
  expect(
    projectBills({ ...input, accounts: [{ ...payer, currency: "GBP" }] }).rows[0]
      ?.projectedBalanceMinor,
  ).toBeNull();
});

test("[control:B20-GAPS] unknown balances and invoice amounts stay unavailable, shallow history precedes empty", () => {
  const unknown: Occurrence = {
    ...bill,
    source: "invoice",
    seriesId: null,
    targetAccountId: null,
    cadence: null,
    inboxItemId: "file",
    currency: null,
    expectedMinor: null,
    overrideAmountMinor: null,
  };
  const result = projectBills({
    ...input,
    accounts: [{ ...payer, balanceMinor: null, historyCompleteFrom: null }],
    occurrences: [unknown],
  });
  expect(result.rows.find((r) => r.source === "invoice")).toMatchObject({
    amountMinor: null,
    cashMinor: null,
    projectedBalanceMinor: null,
    mayNotBeCovered: null,
  });
  expect(result.rows.find((r) => r.source === "series")).toMatchObject({
    projectedBalanceMinor: null,
    mayNotBeCovered: null,
  });
  expect(result.coverage).toMatchObject({
    state: "partial",
    reasons: expect.arrayContaining(["no_balance", "history_shallow", "unknown_amount"]),
  });
  const empty = { ...range, series: [], occurrences: [] };
  for (const [historyCompleteFrom, state] of [
    ["2026-02-01", "partial"],
    ["2026-01-31", "empty"],
  ] as const) {
    expect(
      projectBills({ ...empty, accounts: [{ ...payer, historyCompleteFrom }] }).coverage.state,
    ).toBe(state);
  }
});

test("[control:B20-DATES] month-end anchors and Category months survive the requested range", () => {
  const series = { ...monthly(), nextExpected: "2027-12-31", day: 31 };
  const dates = (cadenceHint?: HistoryRow["cadenceHint"]) =>
    projectBills({
      ...range,
      from: "2028-01-01",
      to: "2028-04-30",
      series: [{ ...series, cadenceHint }],
      occurrences: [],
      accounts: [payer],
    }).rows.map((r) => r.dueDate);
  expect(dates()).toEqual(["2028-01-31", "2028-02-29", "2028-03-31", "2028-04-30"]);
  expect(dates({ months: ["01", "04", "12"] })).toEqual(["2028-01-31", "2028-04-30"]);
});

test.each([
  ["2026-09-16", "2026-09-10"],
  ["2026-10-08", "2026-10-10"],
  ["2026-10-10", "2026-10-10"],
  ["2026-10-11", "2026-10-10"],
])("[control:B20-CYCLE] a series payment on %s belongs to %s", (effectiveDate, dueDate) => {
  const payment = { id: "rent", effectiveDate, amountMinor: -50_000n, currency: "EUR" };
  expect(matchDates(["2026-09-10", "2026-10-10"], [payment], 4, "member")).toEqual([
    { payment, dueDate },
  ]);
});

const closeDates = ["2026-09-10", "2026-10-08", "2026-10-10"];
test.each([
  { dates: closeDates, effectiveDate: "2026-10-07", dueDate: "2026-10-08" },
  { dates: closeDates, effectiveDate: "2026-10-08", dueDate: "2026-10-08" },
  { dates: closeDates, effectiveDate: "2026-10-09", dueDate: "2026-10-08" },
  { dates: closeDates, effectiveDate: "2026-10-10", dueDate: "2026-10-10" },
  {
    dates: ["2026-09-10", "2026-10-10", "2026-10-12"],
    effectiveDate: "2026-10-10",
    dueDate: "2026-10-10",
  },
])(
  "[control:B20-NEAREST] a payment on $effectiveDate matches $dueDate in $dates",
  ({ dates, effectiveDate, dueDate }) => {
    const payment = { id: "rent", effectiveDate, amountMinor: -50_000n, currency: "EUR" };
    expect(matchDates(dates, [payment], 4, "member")).toEqual([{ payment, dueDate }]);
  },
);

test.each([
  { expectedMinor: null, currency: "EUR", paidIn: "USD", matches: false, status: "paid_different" },
  { expectedMinor: null, currency: "EUR", paidIn: "EUR", matches: true, status: "paid" },
  { expectedMinor: null, currency: null, paidIn: "USD", matches: true, status: "paid" },
  {
    expectedMinor: 50_000n,
    currency: null,
    paidIn: "EUR",
    matches: false,
    status: "paid_different",
  },
])(
  "[control:B20-PAYMENT-CURRENCY] an on-time $paidIn payment is $status",
  ({ expectedMinor, currency, paidIn, matches, status }) => {
    const due = { expectedMinor, currency, dueDate: "2026-09-10", tolerancePct: 0 };
    const payment = { amountMinor: -50_000n, currency: paidIn, effectiveDate: due.dueDate };
    expect({
      matches: amountMatches(due, payment),
      status: paymentStatus(due, payment),
      afterDue: paymentStatus(due, { ...payment, effectiveDate: "2026-09-11" }),
    }).toEqual({ matches, status, afterDue: "late" });
  },
);

test("[control:B20-TOLERANCE] compare the absolute payment with the edited amount, late takes precedence", () => {
  const classify = (amountMinor: bigint, effectiveDate = "2026-04-10") =>
    paymentStatus(
      { expectedMinor: 500n, currency: "EUR", dueDate: schedule.dueDate, tolerancePct: 2 },
      { amountMinor, effectiveDate, currency: "EUR" },
    );
  expect(classify(-510n)).toBe("paid");
  expect(classify(-489n)).toBe("paid_different");
  expect(classify(-511n, "2026-04-11")).toBe("late");
});

test("[control:B20-SCHEDULE] a matching feed cannot reopen a stored target after its series leaves the calendar", () => {
  const stored = {
    ...bill,
    transactionId: "posted",
    paymentDate: range.asOf,
    status: "paid" as const,
  };
  const result = projectBills({ ...input, series: [], occurrences: [stored] });
  expect(result.rows).toMatchObject([
    { transactionId: "posted", cashMinor: null, payingAccountId: "payer" },
  ]);
  expect(result.committed).toEqual([]);
  expect(projectBills({ ...input, series: [], schedules: [] }).rows).toEqual([]);
});

test("[control:B20-RATES] missing FX does not convert or hide the original currency", () => {
  const withoutRate = projectBills({ ...input, missingRates: new Set(["EUR"]) });
  expect(withoutRate.coverage).toEqual({ state: "partial", reasons: ["missing_rate"] });
  expect(withoutRate.committed).toEqual([{ currency: "EUR", amountMinor: 501n }]);
  const zero = projectBills({ ...input, occurrences: [{ ...bill, overrideAmountMinor: 0n }] });
  expect(zero.committed).toEqual([{ currency: "EUR", amountMinor: 0n }]);
  expect(zero.rows[0]?.projectedBalanceMinor).toBe(500n);
});

test("[control:B20-PERIODS] biweekly, twice-monthly, quarterly and annual dates retain their anchors", () => {
  const dates = (cadence: CalendarSeries["cadence"], day: number) =>
    projectBills({
      ...input,
      series: [{ ...monthly(), cadence, day, nextExpected: "2026-04-15" }],
      schedules: [],
      occurrences: [],
      to: "2026-07-15",
    }).rows.map((row) => row.dueDate);
  expect(dates("quarterly", 15)).toEqual(["2026-04-15", "2026-07-15"]);
  expect(dates("annual", 15)).toEqual(["2026-04-15"]);
  expect(dates("semi_monthly", 31)).toEqual([
    "2026-04-15",
    "2026-04-30",
    "2026-05-15",
    "2026-05-31",
    "2026-06-15",
    "2026-06-30",
    "2026-07-15",
  ]);
  expect(dates("biweekly", 1).slice(0, 3)).toEqual(["2026-04-15", "2026-04-29", "2026-05-13"]);
  expect(dates("weekly", 8).slice(0, 3)).toEqual(["2026-04-15", "2026-04-22", "2026-04-29"]);
  expect(dates("irregular", 1)).toEqual(["2026-04-15"]);
});

test.each([
  { day: 1, prior: ["06-01", "07-01", "08-01"], posted: "09-30", next: "11-01" },
  { day: 31, prior: ["06-30", "07-31", "08-31"], posted: "11-01", next: "11-30" },
])(
  "[control:B20-GAP-MONTH] after a missed September payment, $posted settles October and leaves $next due",
  ({ day, prior, posted, next }) => {
    const dates = [...prior, posted].map((date) => "2026-" + date);
    expect(
      nextAfterMembers({ cadence: "monthly", day, dayWindow: 4, nextExpected: null }, dates),
    ).toBe("2026-" + next);
  },
);

test("[control:B20-GAP-WINDOW] after a multi-year gap, only a payment within the window keeps its scheduled date", () => {
  const next = (posted: string) =>
    nextAfterMembers({ cadence: "monthly", day: 1, dayWindow: 4, nextExpected: null }, [
      "2020-01-01",
      posted,
    ]);
  expect(next("2026-09-27")).toBe("2026-11-01");
  expect(next("2026-09-26")).toBe("2026-10-01");
});

test("[control:B20-GAP-WEEK] a weekly payment outside the window starts the next week from the new date", () => {
  expect(
    nextAfterMembers({ cadence: "weekly", day: 3, dayWindow: 2, nextExpected: null }, [
      "2026-08-03",
      "2026-09-10",
    ]),
  ).toBe("2026-09-17");
});

test("[control:B20-GAP-PROGRESS] each cadence advances from month end or stops when there is no next date", () => {
  const next = (cadence: CalendarSeries["cadence"], day = 31) =>
    nextDueDate({ cadence, day, nextExpected: "2026-02-15" }, "2026-01-31");
  expect(next("weekly")).toBe("2026-02-07");
  expect(next("biweekly")).toBe("2026-02-14");
  expect(next("semi_monthly")).toBe("2026-02-15");
  expect(next("monthly")).toBe("2026-02-28");
  expect(next("quarterly")).toBe("2026-04-30");
  expect(next("annual")).toBe("2027-01-31");
  expect(next("irregular")).toBeNull();
  expect(next("monthly", 0)).toBeNull();
  expect(
    nextDueDate(
      { cadence: "irregular", day: 31, nextExpected: null, cadenceHint: { months: ["01", "07"] } },
      "2026-01-31",
    ),
  ).toBe("2026-07-31");
});

test("[control:B20-GAP-END] the last calendar day has no next week or fortnight", () => {
  for (const cadence of ["weekly", "biweekly"] as const)
    expect(nextDueDate({ cadence, day: 31, nextExpected: null }, "9999-12-31")).toBeNull();
});

test("[control:B20-ANCHOR-PAIR] a twice-monthly bill starting on the first anchor retains both dates", () => {
  const result = projectBills({
    ...input,
    series: [
      {
        ...monthly(),
        cadence: "semi_monthly",
        day: 15,
        days: [15, 31],
        nextExpected: "2026-04-15",
      },
    ],
    schedules: [],
    occurrences: [],
    to: "2026-05-31",
  });
  expect(result.rows.map((r) => r.dueDate)).toEqual([
    "2026-04-15",
    "2026-04-30",
    "2026-05-15",
    "2026-05-31",
  ]);
});

test("[control:B20-CARD-GAP] a known non-current payer needs no cash balance but a missing payer does", () => {
  const card = {
    ...payer,
    accountId: "card",
    cashCoverage: false,
    balanceMinor: null,
    historyCompleteFrom: null,
  } satisfies ProjectionInput["accounts"][number];
  const series = [{ ...monthly(), primaryAccountId: card.accountId }];
  const project = (accounts: ProjectionInput["accounts"]) =>
    projectBills({ ...range, accounts, series, occurrences: [] });
  expect(project([card]).coverage).toEqual({ state: "partial", reasons: ["history_shallow"] });
  expect(project([{ ...card, historyCompleteFrom: payer.historyCompleteFrom }]).coverage).toEqual({
    state: "ready",
    reasons: [],
  });
  const result = project([payer, card]);
  expect(result.coverage).toEqual({ state: "ready", reasons: [] });
  expect(result.rows).toMatchObject([{ projectedBalanceMinor: null, mayNotBeCovered: null }]);
  expect(project([payer]).coverage).toEqual({ state: "partial", reasons: ["no_balance"] });
});

const october = {
  spaceId,
  asOf: "2026-10-01",
  from: "2026-10-01",
  to: "2026-10-31",
  accounts: [{ ...payer, balanceMinor: 80_000n }],
  series: [{ ...nextPayment, nextExpected: "2026-10-10" }],
  occurrences: [],
  schedules: [
    {
      ...septemberSchedule,
      payingAccountId: "other",
      name: "Schedule",
      importance: "transfer" as const,
    },
  ],
};

test("[control:B20-SCHEDULE-COPIES] two October loans keep the same balance with zero to three copies of a schedule", () => {
  const due = { ...septemberSchedule, dueDate: "2026-10-10" };
  const series = [...october.series, { ...nextPayment, id: "second", nextExpected: due.dueDate }];
  const original = projectBills({ ...october, series, schedules: [] });
  expect(original.committed).toEqual([{ currency: "EUR", amountMinor: 100_000n }]);
  expect(original.rows.map((row) => row.projectedBalanceMinor)).toEqual([30_000n, -20_000n]);
  for (const count of [1, 2, 3]) {
    const schedules = Array.from({ length: count }, () => ({ ...due }));
    expect(projectBills({ ...october, series, schedules })).toEqual(original);
    expect(
      projectBills({ ...october, series: [...series].reverse(), schedules: schedules.reverse() }),
    ).toEqual(original);
  }
});

test.each([
  { source: "loan_payment", importance: "essential" },
  { source: "card_due", importance: "essential" },
  { source: "loan_payment", importance: "transfer" },
  { source: "card_due", importance: "transfer" },
] as const)(
  "[control:B20-FEED-PAYER] an earlier $source uses the $importance series",
  ({ source, importance }) => {
    const feed = {
      ...septemberSchedule,
      source,
      payingAccountId: "other",
      name: "Schedule",
      importance: importance === "transfer" ? "essential" : "transfer",
    } satisfies ScheduleRow;
    const read = (schedules: ScheduleRow[]) =>
      projectBills({
        ...october,
        series: october.series.map((s) => ({ ...s, importance })),
        schedules,
      });
    const result = read([feed]);
    expect(result).toMatchObject({
      overdue: [
        {
          source,
          seriesId: "series",
          name: nextPayment.name,
          payingAccountId: "payer",
          importance,
          dueDate: "2026-09-10",
          status: "overdue",
          projectedBalanceMinor: 30_000n,
          committedMinor: importance === "transfer" ? null : 50_000n,
        },
      ],
      rows: [{ dueDate: "2026-10-10", projectedBalanceMinor: -20_000n, mayNotBeCovered: true }],
      committed: importance === "transfer" ? [] : [{ currency: "EUR", amountMinor: 100_000n }],
    });
    const alternative = { ...feed, amountMinor: 60_000n };
    expect(read([alternative, feed, feed])).toEqual(read([feed, alternative]));
  },
);

test("[control:B20-FEED-DECISION] stored decisions and history apply once on the supplied date", () => {
  const stored = {
    ...septemberBill,
    seriesId: null,
    source: "loan_payment" as const,
    overrideAmountMinor: 55_000n,
  };
  for (const row of [
    stored,
    { ...septemberBill, targetAccountId: null, cadence: null, overrideAmountMinor: 55_000n },
  ]) {
    expect(projectBills({ ...october, occurrences: [row] })).toMatchObject({
      overdue: [
        {
          occurrenceId: "bill",
          seriesId: "series",
          payingAccountId: "payer",
          importance: "essential",
          cashMinor: -55_000n,
        },
      ],
      rows: [{ projectedBalanceMinor: -25_000n }],
      committed: [{ currency: "EUR", amountMinor: 105_000n }],
    });
  }
  const withHistory = { ...backfilled("loan"), schedules: october.schedules };
  expect(projectBills({ ...withHistory, occurrences: [] }).rows).toMatchObject([
    { status: "paid", payingAccountId: "payer", transactionId: "sep", cashMinor: null },
  ]);
  expect(
    projectBills({ ...withHistory, occurrences: [{ ...stored, status: "skipped" }] }).rows,
  ).toMatchObject([
    { status: "skipped", payingAccountId: "payer", transactionId: null, cashMinor: null },
  ]);
});

test("[control:B20-FEED-KEY] a schedule keeps its details without a unique match", () => {
  const read = (series: CalendarSeries[]) => projectBills({ ...october, series }).overdue;
  for (const series of [[], [nextPayment, { ...nextPayment, id: "second" }]]) {
    expect(read(series)).toMatchObject([
      {
        seriesId: null,
        payingAccountId: "other",
        name: "Schedule",
        importance: "transfer",
        direction: "outflow",
      },
    ]);
  }
  expect(read([{ ...monthly(), nextExpected: null }])).toMatchObject([
    { seriesId: "series", name: "Schedule", payingAccountId: "payer" },
  ]);
});

const beforePayment = { from: "2026-09-09", asOf: "2026-09-09", to: "2026-10-31" };
const lateRent = {
  ...septemberBill,
  targetAccountId: null,
  cadence: null,
  status: "late" as const,
  transactionId: "later",
  paymentDate: "2026-09-11",
};

test.each([
  { expectedDate: "2026-09-10", status: "expected" },
  { expectedDate: "2026-09-08", status: "overdue" },
])(
  "[control:B20-ASOF-RENT] rent due on $expectedDate stays $status until payment",
  ({ expectedDate, status }) => {
    const result = projectBills({
      ...backfilled(null, "2026-09-08"),
      ...beforePayment,
      accounts: october.accounts,
      occurrences: [{ ...lateRent, expectedDate }],
    });
    expect([...result.overdue, ...result.rows]).toMatchObject([
      {
        status,
        dueDate: expectedDate,
        transactionId: null,
        cashMinor: -50_000n,
        committedMinor: 50_000n,
        projectedBalanceMinor: 30_000n,
      },
      { dueDate: "2026-10-10", projectedBalanceMinor: -20_000n, mayNotBeCovered: true },
    ]);
    expect(result.overdue).toHaveLength(status === "overdue" ? 1 : 0);
    expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 100_000n }]);
  },
);

test.each(["2026-09-11", null])(
  "[control:B20-ASOF-EDIT] edited rent stays due without a payment in the balance (%s)",
  (paymentDate) => {
    const result = projectBills({
      ...backfilled(null),
      ...beforePayment,
      occurrences: [
        { ...lateRent, paymentDate, status: "paid_different", overrideAmountMinor: 55_000n },
      ],
    });
    expect(result.rows[0]).toMatchObject({
      status: "expected",
      transactionId: null,
      cashMinor: -55_000n,
      committedMinor: 55_000n,
    });
  },
);

test.each(["2026-09-08", "2026-09-10"])(
  "[control:B20-ASOF-INVOICE] the invoice due on %s still takes cash before payment",
  (expectedDate) => {
    const result = projectBills({
      ...october,
      ...beforePayment,
      series: [],
      schedules: [],
      occurrences: [
        {
          ...lateRent,
          source: "invoice",
          seriesId: null,
          inboxItemId: "invoice",
          expectedDate,
          paymentAccountId: payer.accountId,
        },
      ],
    });
    expect([...result.overdue, ...result.rows]).toMatchObject([
      {
        status: expectedDate < beforePayment.asOf ? "overdue" : "expected",
        transactionId: null,
        cashMinor: -50_000n,
        projectedBalanceMinor: 30_000n,
      },
    ]);
    expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 50_000n }]);
  },
);

test.each([
  { status: "paid", paymentDate: "2026-09-08", asOf: "2026-09-09" },
  { status: "paid", paymentDate: "2026-09-10", asOf: "2026-09-10" },
  { status: "late", paymentDate: "2026-09-11", asOf: "2026-09-11" },
] as const)(
  "[control:B20-ASOF-SETTLED] the $paymentDate payment is in the $asOf balance",
  ({ status, paymentDate, asOf }) => {
    expect(
      projectBills({
        ...backfilled(null),
        asOf,
        occurrences: [{ ...lateRent, status, paymentDate }],
      }).rows,
    ).toMatchObject([
      { status, transactionId: lateRent.transactionId, cashMinor: null, committedMinor: null },
    ]);
  },
);

const intervening: Occurrence = {
  ...septemberBill,
  source: "invoice",
  seriesId: null,
  inboxItemId: "invoice",
  targetAccountId: null,
  cadence: null,
  expectedDate: "2026-09-15",
  expectedMinor: 40_000n,
};
const unknownInvoice = { ...intervening, expectedMinor: null, currency: null };
const octoberFromSeptember = { ...october, asOf: "2026-09-01", schedules: [] };

test.each([
  { reason: "unknown_amount", invoice: unknownInvoice },
  { reason: "no_payer", invoice: intervening },
  { reason: "no_balance", invoice: { ...intervening, paymentAccountId: "other" } },
])("[control:B20-INTERVENING] October retains the September gap $reason", ({ reason, invoice }) => {
  const input = {
    ...octoberFromSeptember,
    occurrences: [invoice],
    accounts: [...october.accounts, { ...payer, accountId: "other", balanceMinor: null }],
  };
  const month = projectBills(input);
  const full = projectBills({ ...input, from: input.asOf });
  expect(month.coverage).toEqual({ state: "partial", reasons: [reason] });
  expect(month.coverage).toEqual(full.coverage);
  expect(month.rows).toEqual(full.rows.slice(1));
  expect(month.rows).toMatchObject([
    { dueDate: "2026-10-10", projectedBalanceMinor: 30_000n, mayNotBeCovered: false },
  ]);
  expect(month.overdue).toEqual([]);
  expect(month.committed).toEqual([{ currency: "EUR", amountMinor: 50_000n }]);
});

test.each([
  { status: "skipped", invoice: unknownInvoice, balance: 30_000n },
  {
    status: "paid",
    invoice: { ...intervening, transactionId: "paid", paymentDate: "2026-09-01" },
    balance: 30_000n,
  },
  { status: "expected", invoice: intervening, balance: -10_000n },
] as const)(
  "[control:B20-INTERVENING-CASH] September $status affects only cash still due",
  ({ status, invoice, balance }) => {
    const result = projectBills({
      ...octoberFromSeptember,
      occurrences: [{ ...invoice, status, paymentAccountId: payer.accountId }],
    });
    expect(result.coverage).toEqual({ state: "ready", reasons: [] });
    expect(result.rows).toMatchObject([
      { dueDate: "2026-10-10", projectedBalanceMinor: balance, mayNotBeCovered: balance < 0n },
    ]);
    expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 50_000n }]);
    expect(result.overdue).toEqual([]);
  },
);

test.each([
  { accountId: "payer", cashCoverage: true, balance: 70_000n, reasons: [] },
  { accountId: "other", cashCoverage: true, balance: 30_000n, reasons: ["no_balance"] },
  { accountId: "other", cashCoverage: false, balance: 30_000n, reasons: [] },
])(
  "[control:B20-INTERVENING-INCOME] September income on $accountId with cash coverage $cashCoverage",
  ({ accountId, cashCoverage, balance, reasons }) => {
    const income: CalendarSeries = {
      ...nextPayment,
      id: "salary",
      targetAccountId: null,
      primaryAccountId: accountId,
      cadence: "annual",
      nextExpected: "2026-09-15",
      day: 15,
      expectedMinor: 40_000n,
      direction: "inflow",
      importance: "income",
    };
    const input = {
      ...octoberFromSeptember,
      accounts: [
        ...october.accounts,
        { ...payer, accountId: "other", cashCoverage, balanceMinor: null },
      ],
      series: [...october.series, income],
    };
    const month = projectBills(input);
    const full = projectBills({ ...input, from: input.asOf });
    expect(month.coverage).toEqual({
      state: reasons.length ? "partial" : "ready",
      reasons: [...reasons],
    });
    expect(month.coverage).toEqual(full.coverage);
    expect(month.rows).toEqual(full.rows.slice(1));
    expect(month.rows).toMatchObject([{ projectedBalanceMinor: balance }]);
    expect(month.income).toEqual([]);
  },
);

test.each([
  { from: "2026-09-01", to: "2026-09-30", invoice: unknownInvoice, reason: "unknown_amount" },
  { from: "2026-10-01", to: "2026-10-31", invoice: unknownInvoice, reason: "unknown_amount" },
  {
    from: "2026-09-01",
    to: "2026-09-30",
    invoice: { ...intervening, currency: "USD" },
    reason: "currency_mismatch",
  },
])(
  "[control:B20-INVOICE-CURRENCY] reopening a future payment gives only $reason from $from",
  ({ from, to, invoice, reason }) => {
    const result = projectBills({
      spaceId,
      from,
      to,
      asOf: "2026-09-01",
      accounts: [payer],
      series: [],
      occurrences: [
        {
          ...invoice,
          status: "paid",
          transactionId: "payment",
          paymentDate: "2026-09-15",
          paymentAccountId: payer.accountId,
        },
      ],
    });
    expect(result.coverage).toEqual({ state: "partial", reasons: [reason] });
  },
);

test.each([
  ["weekly", 2, "2026-09-17"],
  ["biweekly", 5, "2026-09-24"],
  ["semi_monthly", 5, "2026-09-25"],
  ["monthly", 10, "2026-10-10"],
  ["irregular", 10, "2026-10-10"],
  ["quarterly", 30, "2026-12-10"],
  ["annual", 60, "2027-09-10"],
] as const)("[control:B20-SLOTS] %s keeps the next cycle distinct", (cadence, margin, next) => {
  const first = "2026-09-10";
  const series = {
    ...monthly(),
    nextExpected: first,
    cadence,
    days: [10, 25] as const,
    dayWindow: 2,
    cadenceHint: cadence === "irregular" ? { months: ["09", "10"] as const } : null,
  };
  expect(slotMargin(cadence, 2)).toBe(margin);
  expect(slotMargin(cadence, margin + 1)).toBe(margin + 1);
  expect(isSlotOccupied([0], margin, cadence, 2)).toBe(true);
  expect(isSlotOccupied([0], -margin - 1, cadence, 2)).toBe(false);
  expect(seriesSchedule(series, [first, first], next)).toEqual([first, next]);
});

test("[control:B20-SLOT-RESERVE] a cutoff reserves the wider of the slot and two payment windows", () => {
  expect(reserveMargin("monthly", 4)).toBe(10);
  expect(reserveMargin("monthly", 5)).toBe(10);
  expect(reserveMargin("monthly", 6)).toBe(12);
  expect(reserveMargin("weekly", 3)).toBe(6);
});

test.each([15, 18])(
  "[control:B20-SLOTS-MONTHLY] October 10 replaces the calculated day %i",
  (day) => {
    const series = { ...monthly(), day, dayWindow: 4, nextExpected: "2026-12-" + day };
    const stored = ["2026-11-10", "2026-10-10", "2026-09-10"];
    expect(seriesSchedule(series, stored, "2026-12-01")).toEqual([
      "2026-09-10",
      "2026-10-10",
      "2026-11-10",
      "2026-12-" + day,
    ]);
  },
);

test("[control:B20-SLOTS-EXTRA] a separate September 22 bill leaves September 10 due", () => {
  const series = { ...monthly(), dayWindow: 4, nextExpected: "2026-09-10" };
  expect(seriesSchedule(series, ["2026-09-22"], "2026-09-30")).toEqual([
    "2026-09-10",
    "2026-09-22",
  ]);
});

test.each(["series", "loan_payment"] as const)(
  "[control:B20-STORED-PROJECTION] the %s override replaces a shifted date only for its own series",
  (source) => {
    const series = { ...monthly(), nextExpected: "2026-04-15", day: 15, dayWindow: 4 };
    const other = { ...series, id: "other", targetAccountId: "second" };
    const stored = { ...bill, source, seriesId: source === "series" ? series.id : null };
    const result = projectBills({
      ...range,
      accounts: [payer],
      series: [series, other],
      occurrences: [stored],
    });
    expect(result.rows).toMatchObject([
      { occurrenceId: bill.id, dueDate: "2026-04-10", amountMinor: 501n },
      { seriesId: other.id, dueDate: "2026-04-15", amountMinor: 500n },
    ]);
  },
);

test.each(["skipped", "paid", "paid_different", "late"] as const)(
  "[control:B20-CLOSED-HISTORY] a bill marked %s keeps its date during payment backfill",
  (status) => {
    const series = { ...monthly(), targetAccountId: null, nextExpected: "2026-12-10" };
    const rent = { ...septemberBill, targetAccountId: null, cadence: null };
    const result = projectBills({
      ...november,
      asOf: "2026-11-16",
      series: [series],
      accounts: [{ ...payer, balanceMinor: 80_000n }],
      occurrences: [
        { ...rent, id: "closed", expectedDate: "2026-10-08", status },
        { ...rent, id: "open", expectedDate: "2026-10-10", status: "overdue" },
      ],
      memberPayments: [
        {
          seriesId: series.id,
          targetAccountId: null,
          cadence: series.cadence,
          dayWindow: 4,
          tolerancePct: 2,
          payments: [
            { ...payment, id: "oct", effectiveDate: "2026-10-08" },
            { ...payment, id: "nov", effectiveDate: "2026-11-10" },
          ],
        },
      ],
    });
    expect(result).toMatchObject({
      overdue: [
        {
          occurrenceId: "open",
          dueDate: "2026-10-10",
          status: "overdue",
          transactionId: null,
          cashMinor: -50_000n,
          projectedBalanceMinor: 30_000n,
        },
      ],
      committed: [{ currency: "EUR", amountMinor: 50_000n }],
    });
  },
);

test.each([
  ["weekly", ["2026-09-21", "2026-09-28"], "2026-10-06", "2026-10-05", 2],
  ["biweekly", ["2026-09-01", "2026-09-15"], "2026-10-01", "2026-09-29", 3],
  ["biweekly", ["2026-09-01", "2026-09-15"], "2026-10-01", "2026-09-30", 3],
] as const)(
  "[control:B20-SHIFTED-WEEK] %s payments match the next date %j %s on %s",
  (cadence, stored, nextExpected, effectiveDate, dayWindow) => {
    const series = { ...monthly(), cadence, dayWindow, nextExpected };
    const dates = seriesSchedule(series, stored, effectiveDate);
    expect(dates).toEqual([...stored, nextExpected]);
    const paid = { ...payment, effectiveDate };
    expect(matchDates(dates, [paid], dayWindow, "member")).toEqual([
      { payment: paid, dueDate: nextExpected },
    ]);
  },
);

test.each(["loan_payment", "card_due"] as const)(
  "[control:B20-SHIFTED-FEED] a shifted %s uses the series date before and after payment",
  (source) => {
    const dueDate = "2026-10-12";
    const feed = { ...septemberSchedule, source, dueDate: "2026-10-10" };
    const read = {
      ...october,
      asOf: "2026-10-05",
      series: [{ ...nextPayment, nextExpected: dueDate, day: 12 }],
      schedules: [feed],
    };
    expect(projectBills(read)).toMatchObject({
      rows: [{ dueDate, projectedBalanceMinor: 30_000n, mayNotBeCovered: false }],
      committed: [{ currency: "EUR", amountMinor: 50_000n }],
    });
    const paid = {
      ...septemberBill,
      expectedDate: dueDate,
      transactionId: "oct",
      paymentDate: dueDate,
      status: "paid" as const,
    };
    expect(
      projectBills({
        ...read,
        asOf: "2026-10-15",
        series: [nextPayment],
        occurrences: [{ ...paid, targetAccountId: null, cadence: null }],
      }),
    ).toMatchObject({
      rows: [{ dueDate, status: "paid", cashMinor: null, mayNotBeCovered: false }],
      overdue: [],
      committed: [],
    });
  },
);

test.each(["loan_payment", "card_due"] as const)(
  "[control:B20-SHIFTED-TARGET] a stored %s skip wins without a series and beyond the requested end",
  (source) => {
    const stored = {
      ...septemberBill,
      source,
      seriesId: null,
      expectedDate: "2026-10-12",
      status: "skipped" as const,
    };
    const feed = { ...septemberSchedule, source, dueDate: "2026-10-10" };
    const read = { ...october, series: [], occurrences: [stored], schedules: [feed] };
    expect(projectBills(read)).toMatchObject({
      rows: [{ dueDate: stored.expectedDate, status: "skipped", mayNotBeCovered: false }],
      committed: [],
    });
    expect(projectBills({ ...read, to: feed.dueDate }).rows).toEqual([]);
    for (const other of [
      { currency: "USD" },
      { targetAccountId: "second" },
      { cadence: "annual" as const },
      { spaceId: "other" },
    ]) {
      expect(projectBills({ ...read, occurrences: [{ ...stored, ...other }] }).committed).toEqual([
        { currency: "EUR", amountMinor: 50_000n },
      ]);
    }
  },
);

test.each(["2026-10-12", null])(
  "[control:B20-REOPENED-DATE] a reopened date reserves its match before the linked payment (%s)",
  (paymentDate) => {
    const result = projectBills({
      ...backfilled(null, "2026-10-08"),
      ...november,
      asOf: "2026-10-11",
      series: [{ ...nextPayment, targetAccountId: null, nextExpected: "2026-12-10" }],
      occurrences: [
        { ...lateRent, expectedDate: "2026-10-08", paymentDate },
        {
          ...septemberBill,
          id: "open",
          targetAccountId: null,
          cadence: null,
          expectedDate: "2026-10-10",
          status: "overdue",
        },
      ],
    });
    expect(result).toMatchObject({
      overdue: [
        { dueDate: "2026-10-08", status: "overdue", transactionId: null },
        { dueDate: "2026-10-10", status: "overdue", transactionId: null },
      ],
      committed: [{ currency: "EUR", amountMinor: 100_000n }],
    });
  },
);

test.each([
  ["weekly", ["2026-09-21", "2026-09-28", "2026-10-07"], "2026-10-15", "2026-10-13", 2],
  ["biweekly", ["2026-09-01", "2026-09-15", "2026-10-02"], "2026-10-19", "2026-10-16", 3],
] as const)(
  "[control:B20-DRIFT] consecutive late %s payments preserve the next date",
  (cadence, stored, nextExpected, effectiveDate, dayWindow) => {
    const series = { ...monthly(), cadence, dayWindow, nextExpected };
    const dates = seriesSchedule(series, [...stored].reverse(), effectiveDate);
    expect(dates).toEqual([...stored, nextExpected]);
    const paid = { ...payment, effectiveDate };
    expect(matchDates(dates, [paid], dayWindow, "candidate")).toEqual([
      { payment: paid, dueDate: nextExpected },
    ]);
  },
);

test("[control:B20-DRIFT-GAP] a missing week between stored dates stays payable", () => {
  const series = {
    ...monthly(),
    cadence: "weekly" as const,
    dayWindow: 2,
    nextExpected: "2026-09-28",
  };
  const stored = ["2026-09-21", "2026-09-07"];
  const expected = ["2026-09-07", "2026-09-14", "2026-09-21", "2026-09-28", "2026-10-05"];
  expect(seriesSchedule(series, stored, "2026-10-03")).toEqual(expected);
  expect(seriesSchedule({ ...series, nextExpected: null }, stored, "2026-10-03")).toEqual(expected);
});

test.each([
  [
    "2026-08-28",
    28,
    "2026-10-02",
    "2026-09-28",
    "2026-11-28",
    ["2026-08-28", "2026-10-02", "2026-11-28"],
  ],
  ["2026-10-02", 2, "2026-09-28", "2026-10-02", "2026-11-02", ["2026-09-28", "2026-11-02"]],
] as const)(
  "[control:B20-MONTH-STEP] the series starting on %s advances past the occupied month",
  (nextExpected, day, expectedDate, occupied, to, expected) => {
    const series = { ...monthly(), nextExpected, day, dayWindow: 4 };
    expect(stepSeriesDate(series, occupied, [expectedDate])).toBe(to);
    expect(seriesSchedule(series, [expectedDate], to)).toEqual([...expected]);
    const result = projectBills({
      ...input,
      from: "2026-08-01",
      asOf: "2026-08-01",
      to,
      series: [series],
      schedules: [],
      occurrences: [{ ...bill, expectedDate, status: "skipped" }],
    });
    expect(result.rows.map((row) => row.dueDate)).toEqual([...expected]);
  },
);

for (const source of ["loan_payment", "card_due"] as const) {
  test.each([
    ["2026-10-10", "2026-10-12", 12, "2026-10-05", "2026-10-01", "2026-10-10", "2026-10-11"],
    ["2026-09-28", "2026-10-02", 2, "2026-09-25", "2026-09-01", "2026-09-30", "2026-10-01"],
  ] as const)(
    `[control:B20-SCHEDULE-CUTOFF] the ${source} on %s belongs only to the range containing %s`,
    (scheduled, dueDate, day, asOf, start, cutoff, after) => {
      const read = (from: string, to: string) =>
        projectBills({
          ...october,
          from,
          to,
          asOf,
          series: [{ ...nextPayment, nextExpected: dueDate, day, dayWindow: 4 }],
          schedules: [{ ...septemberSchedule, source, dueDate: scheduled }],
        });
      expect(read(start, cutoff)).toMatchObject({
        rows: [],
        committed: [],
        overdue: [],
        coverage: { state: "empty", reasons: [] },
      });
      const whole = read(start, october.to);
      expect(whole).toMatchObject({
        rows: [{ dueDate, projectedBalanceMinor: 30_000n }],
        committed: [{ currency: "EUR", amountMinor: 50_000n }],
      });
      expect(read(after, october.to)).toEqual(whole);
    },
  );
}

test.each(["skipped", "expected"] as const)(
  "[control:B20-RESERVED] an October bill marked %s keeps September overdue across the range cutoff",
  (status) => {
    const overdue = {
      ...septemberBill,
      expectedDate: "2026-09-27",
      targetAccountId: null,
      cadence: null,
      status: "overdue" as const,
    };
    const future = { ...overdue, id: "oct", expectedDate: "2026-10-01", status };
    const read = (to: string) =>
      projectBills({
        ...backfilled(null, september.to),
        asOf: september.to,
        to,
        series: [{ ...nextPayment, targetAccountId: null, dayWindow: 4 }],
        occurrences: [overdue, future],
      });
    const bill = {
      dueDate: "2026-09-27",
      status: "overdue",
      transactionId: null,
      committedMinor: 50_000n,
    };
    const committed = [{ currency: "EUR", amountMinor: 50_000n }];
    expect(read(october.to)).toMatchObject({
      rows: [bill, { dueDate: "2026-10-01", status: status === "skipped" ? "skipped" : "paid" }],
      committed,
    });
    expect(read(september.to)).toMatchObject({
      rows: [bill],
      overdue: [],
      committed,
      coverage: { state: "ready", reasons: [] },
    });
  },
);

test.each(["loan_payment", "card_due"] as const)(
  "[control:B20-TARGET-CURRENCY-MEMBER] a nearer USD %s cannot take a EUR payment",
  (source) => {
    const result = projectBills({
      ...backfilled("loan"),
      schedules: [{ ...septemberSchedule, source, dueDate: "2026-09-12" }],
      occurrences: [{ ...septemberBill, seriesId: null, source, currency: "USD" }],
    });
    expect(result.rows).toMatchObject([
      { currency: "USD", transactionId: null, status: "overdue" },
      { currency: "EUR", transactionId: payment.id, status: "paid" },
    ]);
  },
);

test.each([
  ["biweekly", "2026-10-15", 3, "2026-10-10", "2026-11-12", "2026-10-29"],
  ["weekly", "2026-10-07", 2, "2026-10-05", "2026-10-21", "2026-10-14"],
] as const)(
  "[control:B20-OCCUPIED-ANCHOR] a later decision keeps the %s cycle from %s",
  (cadence, nextExpected, dayWindow, skip, future, due) => {
    const series = { ...monthly(), cadence, nextExpected, dayWindow };
    expect(seriesSchedule(series, [skip, future], due)).toEqual([skip, due, future]);
  },
);

test.each([
  ["quarterly", "2026-09-28", 28, 7, "2026-10-02", "2026-12-28"],
  ["annual", "2026-09-28", 28, 14, "2026-10-02", "2027-09-28"],
  ["biweekly", "2026-10-01", 1, 3, "2026-10-06", "2026-10-15"],
  ["weekly", "2026-09-30", 30, 2, "2026-10-02", "2026-10-07"],
] as const)(
  "[control:B20-SKIP-STEP] a shifted skip keeps the next %s payment on its original date",
  (cadence, nextExpected, day, dayWindow, skip, due) => {
    const series = { ...monthly(), cadence, nextExpected, day, dayWindow };
    expect(stepSeriesDate(series, nextExpected, [skip])).toBe(due);
    expect(seriesSchedule(series, [skip], due)).toEqual([skip, due]);
  },
);

test.each([
  ["biweekly", "2026-10-01", 1, 3, ["2026-10-01", "2026-10-20"], "2026-10-29"],
  ["biweekly", "2026-10-01", 1, 3, ["2026-10-01", "2026-10-10"], "2026-10-29"],
  ["biweekly", "2026-10-01", 1, 3, ["2026-10-20"], "2026-10-29"],
  ["quarterly", "2026-09-28", 28, 7, ["2026-09-28", "2027-01-02"], "2027-03-28"],
  ["annual", "2026-09-28", 28, 14, ["2026-09-28", "2027-10-02"], "2028-09-28"],
] as const)(
  "[control:B20-LATER-SKIP] the %s cycle from %s keeps its third date (case %#)",
  (cadence, nextExpected, day, dayWindow, skips, due) => {
    const series = { ...monthly(), cadence, nextExpected, day, dayWindow };
    expect(seriesSchedule(series, skips, due)).toEqual([nextExpected, skips[1] ?? skips[0], due]);
  },
);

test.each(["series", "loan_payment"] as const)(
  "[control:B20-LOOKAHEAD] the October schedule funds the September %s override once",
  (source) => {
    const read = (from: string, to: string) =>
      projectBills({
        ...september,
        asOf: "2026-09-25",
        from,
        to,
        accounts: [{ ...payer, balanceMinor: 40_000n }],
        series: [],
        occurrences: [
          {
            ...septemberBill,
            seriesId: source === "series" ? "muted" : null,
            source,
            expectedDate: "2026-09-28",
            overrideAmountMinor: 55_000n,
          },
        ],
        schedules: [{ ...septemberSchedule, dueDate: "2026-10-02" }],
      });
    const first = read(september.from, september.to);
    expect(first).toMatchObject({
      rows: [
        {
          dueDate: "2026-09-28",
          payingAccountId: "payer",
          importance: "essential",
          projectedBalanceMinor: -15_000n,
          mayNotBeCovered: true,
        },
      ],
      committed: [{ currency: "EUR", amountMinor: 55_000n }],
      coverage: { state: "ready", reasons: [] },
    });
    expect(read(october.from, october.to)).toMatchObject({ rows: [], committed: [] });
    expect(read(september.from, october.to)).toEqual(first);
  },
);

test.each(["schedule", "skip"] as const)(
  "[control:B20-LOOKAHEAD-RESERVE] the October %s reserves the nearer payment across both September cutoffs",
  (source) => {
    const series = {
      ...nextPayment,
      nextExpected: "2026-10-07",
      cadence: "weekly",
      dayWindow: 2,
    } satisfies CalendarSeries;
    const overdue = {
      ...septemberBill,
      expectedDate: "2026-09-28",
      cadence: series.cadence,
      status: "overdue",
    } satisfies Occurrence;
    const read = (to: string, occurrences: Occurrence[], schedules: ScheduleRow[]) =>
      projectBills({
        ...september,
        to,
        asOf: september.to,
        accounts: [payer],
        series: [series],
        occurrences,
        schedules,
        memberPayments: [
          {
            seriesId: series.id,
            targetAccountId: series.targetAccountId,
            cadence: series.cadence,
            dayWindow: series.dayWindow,
            tolerancePct: 2,
            payments: [{ ...payment, effectiveDate: september.to }],
          },
        ],
      });
    expect(read(september.to, [overdue], []).rows).toMatchObject([
      { status: "late", transactionId: payment.id },
    ]);
    const skipped = {
      ...overdue,
      id: "october",
      expectedDate: october.from,
      status: "skipped",
    } satisfies Occurrence;
    const next = { ...septemberSchedule, cadence: series.cadence, dueDate: october.from };
    const project = (to: string) =>
      source === "schedule" ? read(to, [overdue], [next]) : read(to, [overdue, skipped], []);
    const full = project(september.to);
    expect(full).toMatchObject({
      rows: [
        {
          dueDate: overdue.expectedDate,
          status: "overdue",
          transactionId: null,
          committedMinor: 50_000n,
        },
      ],
      overdue: [],
      committed: [{ currency: "EUR", amountMinor: 50_000n }],
    });
    expect(project(overdue.expectedDate)).toEqual(full);
  },
);

test("[control:B20-LOOKAHEAD-EMPTY] an October schedule without a payer adds no September gap", () => {
  const base = { ...september, series: [], accounts: [payer], occurrences: [] };
  const later = { ...schedule, currency: "USD", dueDate: "2026-10-05", payingAccountId: "unknown" };
  expect(projectBills({ ...base, schedules: [later] })).toEqual(projectBills(base));
});

for (const source of ["loan_payment", "card_due"] as const) {
  test.each(["skipped", "expected"] as const)(
    `[control:B20-SAME-DATE-CURRENCY] a USD ${source} marked %s stays separate from the EUR bill`,
    (status) => {
      const paid = status === "expected";
      const dueDate = septemberBill.expectedDate;
      const result = projectBills({
        ...backfilled("loan"),
        asOf: dueDate,
        series: [{ ...nextPayment, nextExpected: paid ? "2026-10-10" : dueDate }],
        occurrences: [{ ...septemberBill, seriesId: null, source, currency: "USD", status }],
        schedules: paid ? [septemberSchedule] : [],
      });
      expect(result).toMatchObject({
        rows: [
          {
            dueDate,
            currency: "EUR",
            seriesId: "series",
            status: paid ? "paid" : "expected",
            transactionId: paid ? payment.id : null,
          },
          {
            dueDate,
            currency: "USD",
            status,
            seriesId: null,
            payingAccountId: null,
            transactionId: null,
          },
        ],
        committed: [{ currency: paid ? "USD" : "EUR", amountMinor: 50_000n }],
      });
    },
  );
}

test("[control:B20-SAME-DATE-CURRENCY-ID] a stored series ID cannot supply a payer in another currency", () => {
  const usd = { ...septemberBill, currency: "USD" };
  const loan = { ...nextPayment, nextExpected: usd.expectedDate };
  const feed = { ...septemberSchedule, currency: "USD", payingAccountId: "usd" };
  expect(openOccurrences([usd])(loan)).toEqual([]);
  expect(
    projectBills({
      ...backfilled("loan"),
      asOf: usd.expectedDate,
      series: [loan],
      schedules: [feed],
      occurrences: [usd],
    }).rows,
  ).toMatchObject([
    { currency: "EUR", payingAccountId: "payer", seriesId: loan.id, status: "expected" },
    {
      currency: "USD",
      payingAccountId: "usd",
      seriesId: null,
      status: "expected",
      transactionId: null,
    },
  ]);
});

test.each([
  ["weekly", 2, "2026-09-26", "2026-10-01", "2026-10-08"],
  ["biweekly", 3, "2026-09-22", "2026-10-01", "2026-10-15"],
  ["quarterly", 7, "2026-04-02", "2026-06-28", "2026-09-28"],
  ["annual", 14, "2024-10-02", "2025-09-28", "2026-09-28"],
] as const)(
  "[control:B20-RESTORE-CYCLE] a shifted %s bill keeps the original dates before the next bill",
  (cadence, dayWindow, stored, due, nextExpected) => {
    const series = { ...monthly(), cadence, day: 28, dayWindow, nextExpected };
    expect(seriesSchedule(series, [stored], nextExpected)).toEqual([stored, due, nextExpected]);
  },
);

test.each([
  ["monthly", ["2026-04-30", "2026-03-31", "2026-02-28", "2026-01-31"]],
  ["semi_monthly", ["2026-03-15", "2026-02-28", "2026-02-15", "2026-01-31"]],
  ["semi_monthly", ["2024-03-15", "2024-02-29", "2024-02-15", "2024-01-31"]],
  ["annual", ["2024-02-29", "2023-02-28", "2022-02-28", "2021-02-28", "2020-02-29"]],
] as const)(
  "[control:B20-RESTORE-CYCLE-ANCHOR] %s keeps the anchor through short months",
  (cadence, chain) => {
    const rule = {
      cadence,
      day: cadence === "annual" ? 29 : 31,
      days: [15, 31] as const,
      nextExpected: chain[0],
    };
    let current: string = chain[0];
    for (const date of chain.slice(1)) {
      expect(previousDueDate(rule, current)).toBe(date);
      current = date;
    }
  },
);

test.each([
  ["monthly", "2026-01-01"],
  ["irregular", "2026-01-01"],
  ["weekly", "2026-01-28"],
  ["biweekly", "2026-01-21"],
  ["semi_monthly", "2026-01-31"],
] as const)("[control:B20-RESTORE-CYCLE-HINT] %s skips February and March", (cadence, previous) => {
  const rule = {
    cadence,
    day: 1,
    nextExpected: "2026-04-01",
    days: [1, 31] as const,
    cadenceHint: { every: "month", count: 10, starts: "04" } as const,
  };
  expect(previousDueDate(rule, rule.nextExpected)).toBe(previous);
});

test("[control:B20-RESTORE-CYCLE-BOUND] a reverse step needs an earlier calendar date", () => {
  const rule = { day: 1, nextExpected: null };
  expect(previousDueDate({ ...rule, cadence: "irregular" }, "2026-04-01")).toBeNull();
  for (const cadence of [
    "weekly",
    "biweekly",
    "monthly",
    "semi_monthly",
    "quarterly",
    "annual",
  ] as const)
    expect(previousDueDate({ ...rule, cadence }, "0001-01-01")).toBeNull();
  expect(
    previousDueDate(
      {
        ...rule,
        cadence: "annual",
        cadenceHint: { months: ["01", "02"] },
      },
      "2026-03-01",
    ),
  ).toBe("2025-02-01");
});

test.each([
  ["weekly", 2, "2026-09-30", "2026-10-01"],
  ["biweekly", 3, "2026-10-01", "2026-10-04"],
  ["semi_monthly", 3, "2026-10-01", "2026-10-04"],
] as const)(
  "[control:B20-SHARED-RESERVE] the nearest %s schedule keeps the payment when two series share a target",
  (cadence, dayWindow, effectiveDate, dueDate) => {
    const due = "2026-09-28";
    const series = { ...nextPayment, nextExpected: null, cadence, dayWindow };
    const other = { ...series, id: "second", expectedMinor: 15_000n, dayWindow: 1 };
    const member = {
      seriesId: series.id,
      targetAccountId: series.targetAccountId,
      cadence,
      dayWindow,
      tolerancePct: 2,
      payments: [{ ...payment, effectiveDate }],
    };
    const overdue = {
      ...septemberBill,
      expectedDate: due,
      cadence,
      status: "overdue",
    } satisfies Occurrence;
    const muted = { ...overdue, id: "later", seriesId: "muted", expectedDate: "2026-10-03" };
    const read = (to: string, occurrences: Occurrence[]) =>
      projectBills({
        ...september,
        asOf: effectiveDate,
        to,
        accounts: [payer],
        series: [series, other],
        occurrences,
        memberPayments: [member],
        schedules: [{ ...septemberSchedule, cadence, dueDate }],
      }).rows.find((row) => row.dueDate === due);
    for (const to of [effectiveDate, due]) {
      const own = { ...muted, seriesId: series.id };
      expect(read(to, dayWindow === 3 ? [overdue, own] : [overdue])).toMatchObject({
        status: "overdue",
        transactionId: null,
        committedMinor: 50_000n,
      });
      if (dayWindow === 3) {
        const alone = read(to, [overdue]);
        expect(alone).toMatchObject({ status: "late", transactionId: payment.id });
        expect(read(to, [overdue, muted])).toEqual(alone);
        expect(read(to, [muted, overdue])).toEqual(alone);
      }
    }
  },
);

test("[control:B20-SHARED-RESERVE-MERCHANT] the next weekly Merchant bill keeps a nearer payment across cutoffs", () => {
  const due = "2026-09-28";
  const cadence = "weekly";
  const series = {
    ...nextPayment,
    targetAccountId: null,
    nextExpected: october.from,
    cadence,
    dayWindow: 2,
  } satisfies CalendarSeries;
  for (const to of [due, "2026-10-05"]) {
    const result = projectBills({
      ...september,
      to,
      asOf: september.to,
      series: [series],
      accounts: [payer],
      occurrences: [
        { ...septemberBill, targetAccountId: null, expectedDate: due, cadence, status: "overdue" },
      ],
      memberPayments: [
        {
          seriesId: series.id,
          targetAccountId: null,
          cadence,
          dayWindow: 2,
          tolerancePct: 2,
          payments: [{ ...payment, effectiveDate: september.to }],
        },
      ],
    });
    expect(result.rows[0], to).toMatchObject({
      dueDate: due,
      status: "overdue",
      transactionId: null,
      committedMinor: 50_000n,
    });
  }
});

test.each([
  ["monthly", 4, "2026-09-28", "2026-10-08", "2026-10-12"],
  ["biweekly", 3, "2026-09-30", "2026-10-04", "2026-10-07"],
] as const)(
  "[control:B20-NEAREST-LOOKAHEAD] a closer %s date beyond the payment window keeps the schedule",
  (cadence, dayWindow, expectedDate, dueDate, nextExpected) => {
    const series = { ...nextPayment, cadence, dayWindow, nextExpected, day: 12 };
    const other = { ...series, id: "second", nextExpected: "2026-10-15", day: 15 };
    for (const to of [october.to, september.to]) {
      const result = projectBills({
        ...september,
        to,
        asOf: "2026-09-25",
        accounts: [payer],
        series: [series, other],
        occurrences: [
          { ...septemberBill, source: "loan_payment", seriesId: null, cadence, expectedDate },
        ],
        schedules: [{ ...septemberSchedule, cadence, dueDate }],
      });
      expect(result.rows[0], to).toMatchObject({
        dueDate: expectedDate,
        payingAccountId: null,
        importance: "other",
        projectedBalanceMinor: null,
        mayNotBeCovered: null,
      });
    }
  },
);

test.each([
  ["weekly", 2, "2026-10-03", "2026-10-05", "2026-10-02"],
  ["weekly", 2, "2026-10-04", "2026-10-06", "2026-10-02"],
  ["biweekly", 3, "2026-10-06", "2026-10-11", "2026-10-03"],
] as const)(
  "[control:B20-NEAREST-LOOKAHEAD-WINDOW] the %s schedule with a %i day window on %s leaves the September payment in place",
  (cadence, dayWindow, dueDate, nextExpected, effectiveDate) => {
    const series = { ...nextPayment, cadence, dayWindow, nextExpected };
    for (const to of [october.to, september.to]) {
      const result = projectBills({
        ...september,
        asOf: effectiveDate,
        to,
        series: [series],
        accounts: [payer],
        occurrences: [{ ...septemberBill, expectedDate: september.to, cadence, status: "overdue" }],
        schedules: [{ ...septemberSchedule, cadence, dueDate }],
        memberPayments: [
          {
            seriesId: series.id,
            targetAccountId: series.targetAccountId,
            cadence,
            dayWindow,
            tolerancePct: 2,
            payments: [{ ...payment, effectiveDate }],
          },
        ],
      });
      expect(result.rows[0], to).toMatchObject({
        dueDate: september.to,
        status: "late",
        transactionId: payment.id,
      });
      if (to === september.to) expect(result.rows).toHaveLength(1);
      else expect(result.rows[1]?.dueDate).toBe(nextExpected);
    }
  },
);

test("[control:B20-SIBLING-OWNER] a September payment leaves the other monthly loan overdue", () => {
  const first = backfilled("loan");
  const second = {
    ...nextPayment,
    id: "second",
    day: 12,
    nextExpected: "2026-09-12",
    expectedMinor: 15_000n,
  };
  const result = projectBills({
    ...first,
    asOf: "2026-09-13",
    accounts: [{ ...payer, balanceMinor: 10_000n }],
    series: [...first.series, second],
    occurrences: [
      {
        ...septemberBill,
        seriesId: second.id,
        expectedDate: second.nextExpected,
        expectedMinor: second.expectedMinor,
      },
    ],
  });
  expect(result.rows).toMatchObject([
    {
      dueDate: "2026-09-12",
      seriesId: second.id,
      status: "overdue",
      transactionId: null,
      committedMinor: 15_000n,
      projectedBalanceMinor: -5_000n,
      mayNotBeCovered: true,
    },
  ]);
  expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 15_000n }]);
});

function weeklyLoans(nextExpected: string) {
  const cadence = "weekly";
  const first = {
    ...nextPayment,
    cadence,
    dayWindow: 2,
    nextExpected: "2026-10-07",
  } satisfies CalendarSeries;
  const second = { ...first, id: "second", nextExpected, expectedMinor: 15_000n };
  return {
    ...september,
    asOf: september.to,
    series: [first, second],
    memberPayments: [
      {
        seriesId: first.id,
        targetAccountId: first.targetAccountId,
        cadence,
        dayWindow: 2,
        tolerancePct: 2,
        payments: [{ ...payment, effectiveDate: september.to }],
      },
    ],
  } satisfies Partial<ProjectionInput>;
}

test("[control:B20-SIBLING-LATE] the later weekly loan leaves a late payment with its own series", () => {
  const loans = {
    ...weeklyLoans("2026-09-29"),
    accounts: [{ ...payer, balanceMinor: 40_000n }],
    occurrences: [
      { ...septemberBill, cadence: "weekly", expectedDate: "2026-09-28", status: "overdue" },
    ],
  } satisfies ProjectionInput;
  const result = projectBills(loans);
  expect(result.rows).toMatchObject([
    {
      dueDate: "2026-09-28",
      seriesId: "series",
      status: "late",
      transactionId: payment.id,
      committedMinor: null,
    },
    {
      dueDate: "2026-09-29",
      seriesId: "second",
      status: "overdue",
      transactionId: null,
      committedMinor: 15_000n,
      projectedBalanceMinor: 25_000n,
      mayNotBeCovered: false,
    },
  ]);
  expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 15_000n }]);
  for (const to of [september.to, "2026-09-28"]) {
    const scheduled = projectBills({
      ...loans,
      to,
      schedules: [{ ...septemberSchedule, cadence: "weekly", dueDate: october.from }],
    });
    expect(scheduled.rows[0], to).toMatchObject({
      dueDate: "2026-09-28",
      seriesId: "series",
      status: "overdue",
      transactionId: null,
      committedMinor: 50_000n,
    });
  }
});

test("[control:B20-SIBLING-SCHEDULE] a schedule keeps the next weekly debit reserved", () => {
  const loans = weeklyLoans(october.from);
  const [member] = loans.memberPayments;
  if (!member) throw new Error("Missing weekly payment");
  for (const seriesId of [member.seriesId, "second"]) {
    const result = projectBills({
      ...loans,
      to: october.to,
      accounts: [{ ...payer, balanceMinor: 10_000n }],
      occurrences: [],
      schedules: [{ ...septemberSchedule, cadence: "weekly", dueDate: october.from }],
      memberPayments: [{ ...member, seriesId }],
    });
    expect(result.rows[0], seriesId).toMatchObject({
      dueDate: october.from,
      seriesId: "second",
      status: "expected",
      transactionId: null,
      committedMinor: 15_000n,
      projectedBalanceMinor: -5_000n,
      mayNotBeCovered: true,
    });
  }
});

test.each([
  ["backward", "2026-10-12", "2026-10-30"],
  ["stored", "2026-10-12", "2026-10-30"],
  ["projected", "2026-10-14", "2026-10-22"],
] as const)(
  "[control:B20-MUTED-SLOT] the %s match reserves the same payment at both cutoffs",
  (match, dueDate, nextExpected) => {
    const asOf = "2026-10-03";
    const loan = backfilled("loan", asOf);
    const overdue = {
      ...septemberBill,
      expectedDate: september.to,
      status: "overdue",
    } satisfies Occurrence;
    const muted = {
      ...overdue,
      id: "skip",
      seriesId: "muted",
      expectedDate: "2026-10-05",
      status: "skipped",
    } satisfies Occurrence;
    const occurrences = [overdue, muted];
    if (match === "stored") occurrences.push({ ...muted, id: "later", expectedDate: "2026-10-18" });
    for (const to of [october.to, september.to]) {
      const read = (occurrences: Occurrence[]) =>
        projectBills({
          ...loan,
          asOf,
          to,
          occurrences,
          series: [
            { ...nextPayment, nextExpected, dayWindow: 4, day: Number(nextExpected.slice(-2)) },
          ],
          schedules: [{ ...septemberSchedule, dueDate }],
        });
      const alone = read([overdue]);
      expect(alone.rows[0]).toMatchObject({ status: "late", transactionId: payment.id });
      expect(read(occurrences)).toEqual(alone);
      expect(read([...occurrences].reverse())).toEqual(alone);
      const expectedDate = match === "stored" ? "2026-10-18" : muted.expectedDate;
      const result =
        match === "projected"
          ? alone
          : read([overdue, { ...muted, expectedDate, seriesId: overdue.seriesId }]);
      expect(result.rows[0], to).toMatchObject(
        match === "backward"
          ? {
              dueDate: september.to,
              status: "overdue",
              transactionId: null,
              committedMinor: 50_000n,
              projectedBalanceMinor: -10_000n,
              mayNotBeCovered: true,
            }
          : {
              dueDate: september.to,
              status: "late",
              transactionId: payment.id,
              committedMinor: null,
              projectedBalanceMinor: 40_000n,
              mayNotBeCovered: false,
            },
      );
      if (to === september.to) expect(result.rows).toHaveLength(1);
      else
        expect(result.rows[1]).toMatchObject(
          match === "projected"
            ? { dueDate: nextExpected, status: "expected" }
            : {
                dueDate: expectedDate,
                status: "skipped",
              },
        );
    }
  },
);

const largeLoan = { ...nextPayment, nextExpected: "2026-09-10", dayWindow: 4 };
const smallLoan = {
  ...largeLoan,
  id: "second",
  day: 12,
  expectedMinor: 15_000n,
  nextExpected: "2026-09-12",
};

test.each(["open", "paid"])(
  "[control:B20-OWNER-SLOT] the September 12 schedule stays separate when the first loan is %s",
  (state) => {
    const paid = state === "paid";
    const result = projectBills({
      ...september,
      accounts: [payer],
      series: [largeLoan, { ...smallLoan, nextExpected: "2026-10-12" }],
      occurrences: paid
        ? [
            {
              ...septemberBill,
              status: "paid",
              transactionId: payment.id,
              paymentDate: payment.effectiveDate,
            },
          ]
        : [],
      schedules: [{ ...schedule, dueDate: "2026-09-12", amountMinor: 15_000n }],
    });
    expect(result.rows).toMatchObject([
      { dueDate: "2026-09-10", amountMinor: 50_000n, status: paid ? "paid" : "overdue" },
      { dueDate: "2026-09-12", amountMinor: 15_000n, status: "expected" },
    ]);
    expect(result.committed).toEqual([{ currency: "EUR", amountMinor: paid ? 15_000n : 65_000n }]);
  },
);

test.each(["2026-09-29", "2026-09-30"])(
  "[control:B20-OWNER-WEEK] the October schedule competes with September 28 for the payment on %s",
  (effectiveDate) => {
    const loans = weeklyLoans("2026-09-29");
    const later = effectiveDate === september.to;
    const result = projectBills({
      ...loans,
      to: later ? "2026-10-05" : september.to,
      accounts: [{ ...payer, balanceMinor: 40_000n }],
      occurrences: [
        { ...septemberBill, cadence: "weekly", expectedDate: "2026-09-28", status: "overdue" },
      ],
      schedules: [{ ...septemberSchedule, cadence: "weekly", dueDate: "2026-10-01" }],
      memberPayments: loans.memberPayments.map((member) => ({
        ...member,
        payments: [{ ...payment, effectiveDate }],
      })),
    });
    expect(result.rows.find((row) => row.transactionId === payment.id)).toMatchObject(
      later ? { dueDate: "2026-10-01", status: "paid" } : { dueDate: "2026-09-28", status: "late" },
    );
    expect(result.committed).toEqual([{ currency: "EUR", amountMinor: later ? 65_000n : 15_000n }]);
  },
);

test.each([
  {
    paid: largeLoan,
    other: smallLoan,
    effectiveDate: "2026-09-13",
    dueDate: "2026-09-14",
    status: "late",
  },
  {
    paid: smallLoan,
    other: largeLoan,
    effectiveDate: "2026-09-10",
    dueDate: "2026-09-11",
    status: "paid",
  },
])(
  "[control:B20-OWNER-SHIFT] the schedule on $dueDate keeps the stored date of its own loan",
  ({ paid, other, effectiveDate, dueDate, status }) => {
    const result = projectBills({
      ...september,
      asOf: "2026-09-15",
      accounts: [{ ...payer, balanceMinor: 40_000n }],
      series: [
        { ...paid, nextExpected: paid.id === largeLoan.id ? "2026-10-10" : "2026-10-12" },
        other,
      ],
      occurrences: [
        {
          ...septemberBill,
          seriesId: paid.id,
          expectedDate: paid.nextExpected,
          expectedMinor: paid.expectedMinor,
          status: "overdue",
        },
      ],
      memberPayments: [
        {
          seriesId: paid.id,
          targetAccountId: paid.targetAccountId,
          cadence: paid.cadence,
          dayWindow: paid.dayWindow,
          tolerancePct: 2,
          payments: [{ ...payment, effectiveDate, amountMinor: -paid.expectedMinor }],
        },
      ],
      schedules: [{ ...schedule, dueDate, amountMinor: paid.expectedMinor }],
    });
    expect(result.rows.find((row) => row.seriesId === paid.id)).toMatchObject({
      dueDate: paid.nextExpected,
      status,
      transactionId: payment.id,
      mayNotBeCovered: false,
    });
    expect(result.committed).toEqual([{ currency: "EUR", amountMinor: other.expectedMinor }]);
  },
);

function tiedLoans(status: "skipped" | "paid") {
  const stored = {
    ...septemberBill,
    source: "loan_payment",
    seriesId: null,
    expectedDate: "2026-09-15",
    status,
    transactionId: status === "paid" ? "manual" : null,
    paymentDate: status === "paid" ? "2026-09-15" : null,
  } satisfies Occurrence;
  return {
    ...september,
    asOf: september.to,
    accounts: [payer],
    series: [
      { ...largeLoan, nextExpected: "2026-10-10" },
      {
        ...largeLoan,
        id: "second",
        day: 20,
        nextExpected: "2026-10-20",
        memberTransactionIds: ["second-payment"],
      },
    ],
    occurrences: [
      stored,
      {
        ...stored,
        id: "second-bill",
        expectedDate: "2026-09-20",
        status: "paid",
        transactionId: "second-payment",
        paymentDate: "2026-09-20",
      },
    ],
    schedules: [{ ...septemberSchedule, dueDate: "2026-09-14" }],
  } satisfies ProjectionInput;
}

test("[control:B20-MULTI-TIE-STORED] a shifted loan schedule keeps the skip between two due dates", () => {
  const result = projectBills(tiedLoans("skipped"));
  expect(result.committed).toEqual([]);
  expect(result.rows).toMatchObject([
    { dueDate: "2026-09-15", status: "skipped", cashMinor: null },
    { dueDate: "2026-09-20", status: "paid", transactionId: "second-payment" },
  ]);
});

test("[control:B20-MULTI-TIE-STORED-PAID] a manual payment between two loan dates covers the shifted schedule", () => {
  const result = projectBills(tiedLoans("paid"));
  expect(result.committed).toEqual([]);
  expect(result.rows).toMatchObject([
    { dueDate: "2026-09-15", status: "paid", transactionId: "manual", cashMinor: null },
    { dueDate: "2026-09-20", status: "paid", transactionId: "second-payment" },
  ]);
});

test("[control:B20-MULTI-TIE-AMOUNT] a skip between equal loans leaves a smaller loan due", () => {
  const loans = tiedLoans("skipped");
  const result = projectBills({
    ...loans,
    series: [...loans.series, { ...smallLoan, id: "third", day: 15, nextExpected: "2026-10-15" }],
    schedules: [{ ...septemberSchedule, dueDate: "2026-09-13", amountMinor: 15_000n }],
  });
  expect(result.rows).toMatchObject([
    { dueDate: "2026-09-13", committedMinor: 15_000n },
    { dueDate: "2026-09-15", status: "skipped" },
    { dueDate: "2026-09-20", status: "paid" },
  ]);
  expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 15_000n }]);
});

test("[control:B20-TIE-UNKNOWN-AMOUNT] a skip without an amount leaves the more distant loan due", () => {
  const loans = tiedLoans("skipped");
  const result = projectBills({
    ...loans,
    series: [...loans.series, { ...smallLoan, id: "third", day: 25, nextExpected: "2026-10-25" }],
    occurrences: loans.occurrences.map((row) =>
      row.status === "skipped" ? { ...row, expectedMinor: null } : row,
    ),
    schedules: [{ ...septemberSchedule, dueDate: "2026-09-25", amountMinor: 15_000n }],
  });
  expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 15_000n }]);
  expect(result.rows.at(-1)).toMatchObject({ dueDate: "2026-09-25", committedMinor: 15_000n });
});

test("[control:B20-TIE-PAYMENT] a schedule between two loans leaves a third loan its late payment", () => {
  const loans = tiedLoans("skipped");
  const third = { ...smallLoan, id: "third", nextExpected: "2026-10-12" };
  const result = projectBills({
    ...loans,
    series: [...loans.series, third],
    occurrences: [],
    schedules: [
      { ...septemberSchedule, dueDate: "2026-09-15" },
      { ...septemberSchedule, dueDate: "2026-09-12", amountMinor: 15_000n },
    ],
    memberPayments: [
      {
        seriesId: third.id,
        targetAccountId: third.targetAccountId,
        cadence: third.cadence,
        dayWindow: third.dayWindow,
        tolerancePct: 2,
        payments: [{ ...payment, effectiveDate: "2026-09-15", amountMinor: -15_000n }],
      },
    ],
  });
  expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 50_000n }]);
  expect(result.rows[0]).toMatchObject({
    dueDate: "2026-09-12",
    status: "late",
    transactionId: payment.id,
  });
});

test.each([false, true])(
  "[control:B20-TIE-ONE-PAYMENT] one payment covers one loan with schedules in reverse order %s",
  (reverse) => {
    const loans = tiedLoans("paid");
    const schedules = ["2026-09-11", "2026-09-19"].map((dueDate) => ({
      ...septemberSchedule,
      dueDate,
    }));
    if (reverse) schedules.reverse();
    const result = projectBills({
      ...loans,
      series: [
        { ...largeLoan, day: 11, nextExpected: "2026-10-11" },
        { ...largeLoan, id: "second", day: 19, nextExpected: "2026-10-19" },
      ],
      occurrences: loans.occurrences.slice(0, 1),
      schedules,
    });
    expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 50_000n }]);
    expect(result.rows).toMatchObject([
      { dueDate: "2026-09-15", status: "paid", transactionId: "manual" },
      { dueDate: "2026-09-19", committedMinor: 50_000n },
    ]);
    expect(schedules[0]?.dueDate).toBe(reverse ? "2026-09-19" : "2026-09-11");
  },
);

test("[control:B20-PEER-ID] a separate occurrence on the loan date keeps its own amount and payer", () => {
  const result = projectBills({
    ...september,
    accounts: [payer],
    series: [largeLoan],
    peerOwnedOccurrenceIds: new Set([septemberBill.id]),
    occurrences: [
      {
        ...septemberBill,
        source: "loan_payment",
        seriesId: null,
        expectedMinor: 15_000n,
        status: "overdue",
      },
    ],
  });
  expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 65_000n }]);
  expect(result.rows.find((row) => row.occurrenceId === septemberBill.id)).toMatchObject({
    seriesId: null,
    source: "loan_payment",
    payingAccountId: null,
  });
});

test("[control:B20-PEER-COPIES] a repeated schedule keeps its peer bill in either order", () => {
  const due = { ...septemberSchedule, amountMinor: 15_000n };
  const read = (owners: (string | undefined)[]) =>
    projectBills({
      ...september,
      accounts: [payer],
      series: [largeLoan],
      occurrences: [{ ...targetBill, status: "skipped" }],
      peerOwners: new Map([[targetBill.id, "pair:a"]]),
      schedules: owners.map(() => ({ ...due })),
      peerScheduleOwners: new Map(
        owners.flatMap((id, index) => (id === undefined ? [] : [[index, id] as const])),
      ),
    });
  const original = read(["pair:a"]);
  expect(original.rows).toHaveLength(2);
  expect(original.committed).toEqual([{ currency: "EUR", amountMinor: 50_000n }]);
  for (const owners of [
    ["pair:a", undefined],
    ["pair:a", "pair:b"],
    ["pair:b", undefined, "pair:a"],
  ]) {
    expect(read(owners)).toEqual(original);
    expect(read(owners.reverse())).toEqual(original);
  }
});

test("[control:B20-SCHEDULE-FIELDS] a change in any schedule field keeps the separate peer debit", () => {
  const variants: ScheduleRow[] = [
    { ...schedule, targetAccountId: "other" },
    { ...schedule, cadence: "weekly" },
    { ...schedule, dueDate: "2026-04-11" },
    { ...schedule, source: "card_due" },
    { ...schedule, payingAccountId: "other" },
    { ...schedule, currency: "USD" },
    { ...schedule, amountMinor: 501n },
    { ...schedule, importance: "transfer" },
    { ...schedule, name: "Other" },
  ];
  const schedules = [schedule, ...variants];
  const result = projectBills({
    ...range,
    accounts: [payer],
    occurrences: [],
    series: [],
    schedules,
    peerScheduleOwners: new Map(schedules.map((_, index) => [index, String(index)])),
  });
  expect(result.rows).toHaveLength(10);
  expect(result.committed).toEqual([
    { currency: "EUR", amountMinor: 4_001n },
    { currency: "USD", amountMinor: 500n },
  ]);
});

test.each([false, true])(
  "[control:B20-SINGLE-USE-COPIES] a stored skip covers one amount with an October series %s",
  (active) => {
    const dueDate = "2026-09-16";
    const small = { ...septemberSchedule, dueDate, amountMinor: 15_000n };
    const large = { ...small, amountMinor: 25_000n };
    const read = (schedules: ScheduleRow[]) =>
      projectBills({
        ...september,
        accounts: [payer],
        series: active ? [{ ...largeLoan, day: 1, nextExpected: "2026-10-01" }] : [],
        occurrences: [{ ...targetBill, expectedDate: dueDate, status: "skipped" }],
        schedules,
      });
    const original = read([small, large]);
    expect(original.rows).toHaveLength(2);
    expect(original.committed).toEqual([{ currency: "EUR", amountMinor: 25_000n }]);
    expect(read([large, small, { ...small }, { ...large }])).toEqual(original);
    expect(read([small, { ...small }, large, { ...large }])).toEqual(original);
  },
);

test.each([
  { smaller: "14", larger: "18", siblings: true },
  { smaller: "18", larger: "14", siblings: true },
  { smaller: "14", larger: "18", siblings: false },
  { smaller: "18", larger: "14", siblings: false },
  { smaller: "16", larger: "16", siblings: false },
  { smaller: "16", larger: "16", siblings: true },
])(
  "[control:B20-SINGLE-USE-AMOUNT] the skip covers only the matching amount on $smaller beside $larger with siblings $siblings",
  ({ smaller, larger, siblings }) => {
    const small = { ...septemberSchedule, dueDate: "2026-09-" + smaller, amountMinor: 15_000n };
    const large = { ...septemberSchedule, dueDate: "2026-09-" + larger, amountMinor: 25_000n };
    const read = (schedules: ScheduleRow[]) =>
      projectBills({
        ...september,
        accounts: [payer],
        series: siblings
          ? [
              { ...largeLoan, day: 1, nextExpected: "2026-10-01" },
              { ...largeLoan, id: "second", day: 30, nextExpected: "2026-10-30" },
            ]
          : [],
        occurrences: [
          {
            ...septemberBill,
            source: "loan_payment",
            seriesId: null,
            expectedDate: "2026-09-16",
            expectedMinor: 15_000n,
            status: "skipped",
          },
        ],
        schedules,
      });
    const result = read([small, large]);
    expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 25_000n }]);
    expect(result.rows).toHaveLength(2);
    expect(result.rows.find((row) => row.committedMinor !== null)).toMatchObject({
      dueDate: large.dueDate,
      committedMinor: 25_000n,
    });
    expect(read([large, small, large, small])).toEqual(result);
  },
);

test.each([false, true])(
  "[control:B20-SINGLE-USE-EXACT] the exact schedule keeps the shared skip in reverse order %s",
  (reverse) => {
    const loans = tiedLoans("skipped");
    const schedules = ["2026-09-11", "2026-09-15"].map((dueDate) => ({
      ...septemberSchedule,
      dueDate,
    }));
    const result = projectBills({
      ...loans,
      series: [
        { ...largeLoan, day: 11, nextExpected: "2026-10-11" },
        { ...largeLoan, id: "second", day: 19, nextExpected: "2026-10-19" },
      ],
      occurrences: loans.occurrences.slice(0, 1),
      schedules: reverse ? schedules.reverse() : schedules,
    });
    expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 50_000n }]);
    expect(result.rows).toMatchObject([
      { dueDate: "2026-09-11", committedMinor: 50_000n },
      { dueDate: "2026-09-15", status: "skipped" },
    ]);
  },
);

test.each(["2026-09-10", "2026-09-12"])(
  "[control:B20-MUTED-SERIES] an unrelated series skip on %s leaves the active loan and schedule together",
  (expectedDate) => {
    const result = projectBills({
      ...september,
      accounts: [payer],
      series: [largeLoan],
      occurrences: [
        {
          ...septemberBill,
          seriesId: "muted",
          expectedDate,
          expectedMinor: 15_000n,
          status: "skipped",
        },
      ],
      schedules: [{ ...septemberSchedule, dueDate: expectedDate }],
    });
    expect(result.rows).toMatchObject([
      { seriesId: largeLoan.id, dueDate: "2026-09-10", committedMinor: 50_000n },
    ]);
  },
);

test("[control:B20-LOAN-ORDER] same-day balances and warnings are independent of input order", () => {
  const first = { ...largeLoan, id: "a", nextExpected: "2026-10-10" };
  const second = { ...first, id: "b", expectedMinor: 15_000n };
  const a = { ...septemberBill, id: "z", seriesId: first.id };
  const b = { ...septemberBill, id: "y", seriesId: second.id, expectedMinor: second.expectedMinor };
  const read = (series: CalendarSeries[], occurrences: Occurrence[]) =>
    projectBills({
      ...september,
      accounts: [{ ...payer, balanceMinor: 50_000n }],
      series,
      occurrences,
    });
  const result = read([first, second], [a, b]);
  expect(result.rows).toMatchObject([
    { seriesId: first.id, projectedBalanceMinor: 0n, mayNotBeCovered: false },
    { seriesId: second.id, projectedBalanceMinor: -15_000n, mayNotBeCovered: true },
  ]);
  expect(read([second, first], [b, a])).toEqual(result);
});

test.each([
  { variable: true, count: 1, total: 65_000n },
  { variable: false, count: 1, total: 100_000n },
  { variable: false, count: 2, total: 100_000n },
])(
  "[control:B20-TIED-SCHEDULE] $count schedules share two loan dates with a variable loan $variable",
  ({ variable, count, total }) => {
    const peer = {
      ...largeLoan,
      id: "a",
      amountAgnostic: variable,
      expectedMinor: total - 50_000n,
    };
    const result = projectBills({
      ...september,
      accounts: [payer],
      series: [peer, largeLoan],
      occurrences: [],
      schedules: Array.from({ length: count }, () => septemberSchedule),
    });
    expect(result.committed).toEqual([{ currency: "EUR", amountMinor: total }]);
    expect(result.rows.map((row) => row.seriesId)).toEqual([peer.id, largeLoan.id]);
  },
);

test("[control:B20-SINGLE-LOAN-SKIP] one unrelated October loan leaves the second September schedule due", () => {
  const result = projectBills({
    ...september,
    accounts: [payer],
    series: [{ ...largeLoan, day: 1, nextExpected: "2026-10-01" }],
    occurrences: [
      {
        ...septemberBill,
        source: "loan_payment",
        seriesId: null,
        expectedDate: "2026-09-16",
        expectedMinor: 15_000n,
        status: "skipped",
      },
    ],
    schedules: [
      { ...septemberSchedule, dueDate: "2026-09-14", amountMinor: 15_000n },
      { ...septemberSchedule, dueDate: "2026-09-18", amountMinor: 25_000n },
    ],
  });
  expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 25_000n }]);
  expect(result.rows).toMatchObject([
    { dueDate: "2026-09-16", status: "skipped" },
    { dueDate: "2026-09-18", committedMinor: 25_000n },
  ]);
});

test.each([
  { state: "open", amountMinor: 65_000n },
  { state: "paid", amountMinor: 15_000n },
  { state: "next month", amountMinor: 50_000n },
  { state: "shifted", amountMinor: 65_000n },
])(
  "[control:B20-INDEPENDENT-SLOT] a third loan's skip leaves the series schedule separate when $state",
  ({ state, amountMinor }) => {
    const next = state === "next month";
    const nextExpected = next ? "2026-10-10" : septemberBill.expectedDate;
    const series = [
      { ...largeLoan, nextExpected },
      { ...smallLoan, day: 10, nextExpected },
    ];
    const occurrences: Occurrence[] = [
      { ...targetBill, status: "skipped", expectedMinor: 25_000n },
    ];
    if (state === "paid")
      occurrences.push({
        ...detachedBill,
        status: "paid",
        transactionId: payment.id,
        paymentDate: payment.effectiveDate,
      });
    const schedules = [septemberSchedule];
    if (!next)
      schedules.push({
        ...septemberSchedule,
        amountMinor: 25_000n,
        dueDate: state === "shifted" ? "2026-09-09" : nextExpected,
      });
    const result = projectBills({ ...septemberLoan, series, occurrences, schedules });
    expect(result.committed).toEqual([{ currency: "EUR", amountMinor }]);
    expect(result.rows).toHaveLength(next ? 2 : 3);
    expect(result.rows.find((row) => row.occurrenceId === targetBill.id)).toMatchObject({
      status: "skipped",
      amountMinor: 25_000n,
    });
    expect(
      projectBills({
        ...septemberLoan,
        series: series.reverse(),
        occurrences: occurrences.reverse(),
        schedules: schedules.reverse(),
      }),
    ).toEqual(result);
  },
);

test.each(["2026-09-10", "2026-09-09"])(
  "[control:B20-INDEPENDENT-SLOT-OVERDUE] a skip beside the overdue loan leaves the schedule on %s with its series",
  (dueDate) => {
    const result = projectBills({
      ...septemberLoan,
      series: [{ ...largeLoan, day: 25, nextExpected: "2026-09-25" }],
      occurrences: [
        { ...detachedBill, status: "overdue" },
        { ...targetBill, status: "skipped" },
      ],
      schedules: [
        { ...septemberSchedule, dueDate },
        { ...septemberSchedule, amountMinor: 15_000n },
      ],
    });
    expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 100_000n }]);
    expect(result.rows).toMatchObject([
      { occurrenceId: detachedBill.id, status: "overdue" },
      { occurrenceId: targetBill.id, status: "skipped" },
      { seriesId: largeLoan.id, dueDate: "2026-09-25" },
    ]);
  },
);

test.each([
  { variable: false, ownAmount: 50_000n, otherAmount: 50_000n },
  { variable: true, ownAmount: 12_000n, otherAmount: 15_000n },
  { variable: true, ownAmount: 15_000n, otherAmount: 15_000n },
])(
  "[control:B20-SCOPED-PAYER] a shared date keeps the second payer for $ownAmount and $otherAmount",
  ({ variable, ownAmount, otherAmount }) => {
    const other = variable ? "second" : "another";
    const accounts = [
      { ...payer, balanceMinor: 100_000n },
      { ...payer, accountId: other, balanceMinor: 10_000n },
    ];
    const series = [{ ...largeLoan, nextExpected: "2026-10-10", amountAgnostic: variable }];
    const occurrences: Occurrence[] = [
      { ...detachedBill, status: "overdue" },
      { ...targetBill, expectedMinor: otherAmount },
    ];
    const own = { ...septemberSchedule, amountMinor: ownAmount, name: "Loan 1" };
    const second = {
      ...septemberSchedule,
      amountMinor: otherAmount,
      payingAccountId: other,
      name: "Loan 2",
    };
    const read = (schedules: ScheduleRow[]) =>
      projectBills({ ...september, series, occurrences, schedules, accounts });
    const result = read([own, second]);
    expect(read([second, own])).toEqual(result);
    expect(result.coverage).toEqual({ state: "ready", reasons: [] });
    expect(result.rows).toMatchObject([
      {
        occurrenceId: detachedBill.id,
        payingAccountId: payer.accountId,
        projectedBalanceMinor: 50_000n,
        mayNotBeCovered: false,
      },
      {
        occurrenceId: targetBill.id,
        payingAccountId: other,
        name: second.name,
        projectedBalanceMinor: variable ? -5_000n : -40_000n,
        mayNotBeCovered: true,
      },
    ]);
  },
);

test("[control:B20-TIED-SKIP] a third loan's skip leaves each equal loan with one debit", () => {
  const series = [largeLoan, { ...largeLoan, id: "second", primaryAccountId: "second" }];
  const accounts = ["payer", "second", "third"].map((accountId) => ({
    ...payer,
    accountId,
    balanceMinor: 50_000n,
  }));
  const schedules = [
    septemberSchedule,
    { ...septemberSchedule, payingAccountId: "second" },
    { ...septemberSchedule, payingAccountId: "third", amountMinor: 25_000n },
  ];
  const occurrences: Occurrence[] = [{ ...targetBill, status: "skipped", expectedMinor: 25_000n }];
  const read = () => projectBills({ ...september, accounts, series, occurrences, schedules });
  const result = read();
  expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 100_000n }]);
  expect(result.rows).toHaveLength(3);
  for (const loan of series) {
    expect(result.rows.find((row) => row.seriesId === loan.id)).toMatchObject({
      payingAccountId: loan.primaryAccountId,
      projectedBalanceMinor: 0n,
      mayNotBeCovered: false,
    });
  }
  expect(result.rows.find((row) => row.occurrenceId === targetBill.id)?.status).toBe("skipped");
  schedules.reverse();
  expect(read()).toEqual(result);
  series.reverse();
  accounts.reverse();
  expect(read()).toEqual(result);
});

const midmonthLoan = { ...smallLoan, day: 15, nextExpected: "2026-09-15" };

test.each(["2026-09-09", "2026-09-10"])(
  "[control:B20-OTHER-AMOUNT] a skip on %s leaves both monthly loans due",
  (expectedDate) => {
    const schedules = [
      septemberSchedule,
      { ...septemberSchedule, dueDate: expectedDate, amountMinor: 25_000n },
    ];
    if (expectedDate === septemberBill.expectedDate)
      schedules.push({
        ...septemberSchedule,
        dueDate: midmonthLoan.nextExpected,
        amountMinor: 15_000n,
      });
    const result = projectBills({
      ...septemberLoan,
      series: [largeLoan, midmonthLoan],
      occurrences: [{ ...targetBill, expectedDate, expectedMinor: 25_000n, status: "skipped" }],
      schedules,
    });
    expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 65_000n }]);
    expect(result.rows).toHaveLength(3);
    expect(result.rows.find((row) => row.occurrenceId === targetBill.id)).toMatchObject({
      dueDate: expectedDate,
      status: "skipped",
      amountMinor: 25_000n,
    });
  },
);

test.each([25_000n, 50_000n])(
  "[control:B20-SEPARATE-DECISIONS] a paid series bill and a target bill for %s keep both decisions in either ID order",
  (expectedMinor) => {
    const targetId = "00000000-0000-4000-8000-000000000002";
    const status = expectedMinor === 25_000n ? "skipped" : "expected";
    const read = (id: string) =>
      projectBills({
        ...septemberLoan,
        asOf: "2026-09-10",
        series: [largeLoan, midmonthLoan],
        schedules: [],
        occurrences: [
          {
            ...detachedBill,
            id,
            status: "paid",
            transactionId: payment.id,
            paymentDate: payment.effectiveDate,
          },
          { ...targetBill, id: targetId, status, expectedMinor },
        ],
      });
    const result = read("00000000-0000-4000-8000-000000000001");
    const reversed = read("00000000-0000-4000-8000-000000000003");
    expect([result.rows.length, reversed.rows.length]).toEqual([3, 3]);
    for (const { rows } of [result, reversed]) {
      expect(rows.find((row) => row.seriesId === largeLoan.id)).toMatchObject({
        status: "paid",
        transactionId: payment.id,
      });
      expect(rows.find((row) => row.occurrenceId === targetId)).toMatchObject({
        status,
        amountMinor: expectedMinor,
      });
    }
    expect(reversed.committed).toEqual(result.committed);
  },
);

test("[control:B20-OTHER-MEMBER] a payment on a series leaves an unrelated target amount open", () => {
  const result = projectBills({
    ...backfilled("loan"),
    series: [{ ...largeLoan, nextExpected: "2026-10-10" }, midmonthLoan],
    occurrences: [{ ...targetBill, expectedMinor: 25_000n }],
  });
  expect(result.rows.find((row) => row.occurrenceId === targetBill.id)).toMatchObject({
    transactionId: null,
    committedMinor: 25_000n,
  });
});

test.each([
  { primary: "11", other: "09", variable: false },
  { primary: "09", other: "10", variable: false },
  { primary: "11", other: "09", variable: true },
])(
  "[control:B20-SHIFTED-PAYER] the series payer keeps the bill on shifts $primary and $other with a variable amount $variable",
  ({ primary, other, variable }) => {
    const otherAmount = variable ? 15_000n : 50_000n;
    const accounts = [
      { ...payer, balanceMinor: 50_000n },
      { ...payer, accountId: "other", balanceMinor: otherAmount },
    ];
    const series = [{ ...largeLoan, nextExpected: "2026-10-10", amountAgnostic: variable }];
    const occurrences: Occurrence[] = [
      { ...detachedBill, status: "overdue" },
      { ...targetBill, expectedMinor: otherAmount },
    ];
    const due = { ...septemberSchedule, amountMinor: variable ? 12_000n : 50_000n };
    const schedules = [
      { ...due, dueDate: "2026-09-" + primary },
      { ...due, dueDate: "2026-09-" + other, payingAccountId: "other" },
    ];
    const read = () => projectBills({ ...september, series, occurrences, schedules, accounts });
    const result = read();
    const covered = { projectedBalanceMinor: 0n, mayNotBeCovered: false };
    expect(result.rows).toMatchObject([
      { ...covered, occurrenceId: detachedBill.id, payingAccountId: payer.accountId },
      { ...covered, occurrenceId: targetBill.id, payingAccountId: "other" },
    ]);
    schedules.reverse();
    occurrences.reverse();
    expect(read()).toEqual(result);
  },
);

test.each([
  { status: "skipped", day: "10" },
  { status: "skipped", day: "11" },
  { status: "paid", day: "10" },
  { status: "paid", day: "11" },
] as const)(
  "[control:B20-SIBLING-FALLBACK] the third schedule uses the $status bill after both payers claim day $day",
  ({ status, day }) => {
    const accounts = ["payer", "second", "third"].map((accountId) => ({
      ...payer,
      accountId,
      balanceMinor: 50_000n,
    }));
    const series = [largeLoan, { ...largeLoan, id: "second", primaryAccountId: "second" }];
    const stored = { ...targetBill, status, expectedDate: september.asOf, expectedMinor: 50_000n };
    const occurrences = [
      status === "paid"
        ? { ...stored, transactionId: payment.id, paymentDate: september.asOf }
        : stored,
    ];
    const first = { ...septemberSchedule, dueDate: "2026-09-" + day };
    const second = { ...first, payingAccountId: "second" };
    const third = { ...septemberSchedule, payingAccountId: "third" };
    const read = (schedules: ScheduleRow[]) =>
      projectBills({ ...september, series, occurrences, schedules, accounts });
    const result = read([first, second, third]);
    expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 100_000n }]);
    expect(result.rows).toHaveLength(3);
    expect(result.rows[2]).toMatchObject({ occurrenceId: stored.id, status, cashMinor: null });
    for (const schedules of [
      [first, second, third],
      [second, third, first],
      [third, first, second],
    ]) {
      expect(read(schedules)).toEqual(result);
      series.reverse();
      expect(read(schedules.reverse())).toEqual(result);
    }
  },
);

test.each([
  { status: "skipped", dueDate: "2026-09-10" },
  { status: "skipped", dueDate: "2026-09-11" },
  { status: "paid", dueDate: "2026-09-10" },
  { status: "paid", dueDate: "2026-09-11" },
] as const)(
  "[control:B20-SLOT-OWNERSHIP] the $status smaller bill on $dueDate leaves the third loan due",
  ({ status, dueDate }) => {
    const series = [largeLoan, { ...largeLoan, id: "second", primaryAccountId: "second" }];
    const accounts = ["payer", "second", "third"].map((accountId) => ({
      ...payer,
      accountId,
      balanceMinor: accountId === "third" ? 0n : 50_000n,
    }));
    const stored = {
      ...targetBill,
      expectedDate: dueDate,
      expectedMinor: 25_000n,
      status,
      ...(status === "paid" && { transactionId: payment.id, paymentDate: dueDate }),
    };
    const loans = [septemberSchedule, { ...septemberSchedule, payingAccountId: "second" }];
    const extra = { ...septemberSchedule, dueDate, payingAccountId: "third" };
    const small = { ...septemberSchedule, dueDate, amountMinor: 25_000n };
    const read = (schedules: ScheduleRow[], occurrence: Occurrence) =>
      projectBills({ ...september, series, accounts, schedules, occurrences: [occurrence] });
    for (const schedules of [
      [...loans, extra],
      [...loans, extra, small],
    ]) {
      const result = read(schedules, stored);
      expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 150_000n }]);
      expect(result.rows).toHaveLength(4);
      expect(result.rows.find((row) => row.occurrenceId === stored.id)).toMatchObject({
        status,
        amountMinor: 25_000n,
        cashMinor: null,
      });
      expect(result.rows.find((row) => row.payingAccountId === "third")).toMatchObject({
        amountMinor: 50_000n,
        dueDate,
        projectedBalanceMinor: -50_000n,
        mayNotBeCovered: true,
      });
      series.reverse();
      expect(read(schedules.reverse(), stored)).toEqual(result);
    }
    const groupBill = { ...stored, expectedMinor: 50_000n };
    const result = read([...loans, small], groupBill);
    expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 125_000n }]);
    expect(result.rows.find((row) => row.amountMinor === 25_000n)?.committedMinor).toBe(25_000n);
  },
);

test.each([
  { cadence: "monthly", window: 14, otherWindow: 14, next: "2026-09-10", shifted: "2026-09-22" },
  { cadence: "weekly", window: 4, otherWindow: 4, next: "2026-09-10", shifted: "2026-09-13" },
  { cadence: "monthly", window: 14, otherWindow: 2, next: "2026-09-10", shifted: "2026-09-22" },
  { cadence: "monthly", window: 14, otherWindow: 2, next: "2026-09-15", shifted: "2026-09-22" },
  { cadence: "monthly", window: 14, otherWindow: 14, next: "2026-10-10", shifted: "2026-09-28" },
] as const)(
  "[control:B20-SIBLING-WINDOW] $cadence loans from $next use their own windows of $window and $otherWindow days",
  ({ cadence, window, otherWindow, next, shifted }) => {
    const day = Number(next.slice(-2));
    const first = { ...largeLoan, cadence, day, nextExpected: next, dayWindow: window };
    const series = [
      first,
      { ...first, id: "second", primaryAccountId: "second", dayWindow: otherWindow },
    ];
    const accounts = ["payer", "second"].map((accountId) => ({
      ...payer,
      accountId,
      balanceMinor: 50_000n,
    }));
    const occurrences =
      day === 15 ? series.map(({ id }) => ({ ...detachedBill, seriesId: id })) : [];
    const schedule = { ...septemberSchedule, cadence, dueDate: shifted };
    const schedules = [schedule, { ...schedule, payingAccountId: "second" }];
    const to = cadence === "weekly" ? "2026-09-16" : september.to;
    const end = next > to ? next : to;
    const read = (feed: ScheduleRow[], cutoff = end) =>
      projectBills({ ...september, to: cutoff, series, occurrences, schedules: feed, accounts });
    const original = read([]);
    expect(original.committed).toEqual([{ currency: "EUR", amountMinor: 100_000n }]);
    expect(original.rows).toHaveLength(2);
    for (const row of original.rows)
      expect(row).toMatchObject({ projectedBalanceMinor: 0n, mayNotBeCovered: false });
    expect(read([schedule])).toEqual(original);
    const result = read(schedules);
    if (otherWindow === window) expect(result).toEqual(original);
    else {
      expect(result.rows).toHaveLength(3);
      expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 150_000n }]);
      expect(result.rows.find((row) => row.source === "loan_payment")).toMatchObject({
        dueDate: shifted,
        payingAccountId: "second",
        mayNotBeCovered: true,
      });
    }
    series.reverse();
    schedules.reverse();
    expect(read(schedules)).toEqual(result);
    if (next > september.to) expect(read(schedules, september.to)).toEqual(read([], september.to));
  },
);

test.each(["name", "amount"])(
  "[control:B20-SIBLING-MIDPOINT] schedules with a distinct %s use both dates of the same payer",
  (field) => {
    const firstLoan = { ...largeLoan, membershipTolerancePct: 25 };
    const series = [firstLoan, { ...firstLoan, id: "second", day: 12, nextExpected: "2026-09-12" }];
    const first = { ...septemberSchedule, dueDate: september.asOf, name: "Car loan" };
    const schedules = [
      first,
      field === "name" ? { ...first, name: "Home loan" } : { ...first, amountMinor: 50_100n },
    ];
    const accounts = [{ ...payer, balanceMinor: 100_000n }];
    const read = () => projectBills({ ...september, series, schedules, occurrences: [], accounts });
    const result = read();
    expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 100_000n }]);
    expect(result.rows).toMatchObject([
      { seriesId: largeLoan.id, dueDate: "2026-09-10", projectedBalanceMinor: 50_000n },
      {
        seriesId: "second",
        dueDate: "2026-09-12",
        projectedBalanceMinor: 0n,
        mayNotBeCovered: false,
      },
    ]);
    schedules.reverse();
    series.reverse();
    expect(read()).toEqual(result);
  },
);

test.each([
  { reverse: false, variable: true },
  { reverse: true, variable: true },
  { reverse: false, variable: false },
  { reverse: true, variable: false },
])(
  "[control:B20-PAYER-PRIORITY] both loan payers precede a closer third schedule with variable $variable and reversed IDs $reverse",
  ({ reverse, variable }) => {
    const accounts = ["payer", "other", "third"].map((accountId) => ({
      ...payer,
      accountId,
      balanceMinor: 60_000n,
    }));
    const low = "00000000-0000-4000-8000-000000000001";
    const high = "00000000-0000-4000-8000-000000000002";
    const amount = variable ? 30_000n : 49_000n;
    const first = { ...largeLoan, id: reverse ? high : low };
    const second = {
      ...largeLoan,
      id: reverse ? low : high,
      primaryAccountId: "other",
      expectedMinor: amount,
      amountAgnostic: variable,
      membershipTolerancePct: 25,
    };
    const series = [first, second];
    const shifted = { ...septemberSchedule, dueDate: "2026-09-11" };
    const schedules = [
      shifted,
      { ...shifted, payingAccountId: "other" },
      { ...septemberSchedule, payingAccountId: "third" },
    ];
    const read = () => projectBills({ ...september, series, occurrences: [], schedules, accounts });
    const result = read();
    expect(result.rows).toHaveLength(3);
    expect(result.rows).toEqual(
      expect.arrayContaining(
        [
          { seriesId: first.id, payingAccountId: "payer", projectedBalanceMinor: 10_000n },
          {
            seriesId: second.id,
            payingAccountId: "other",
            projectedBalanceMinor: 60_000n - amount,
          },
          { seriesId: null, payingAccountId: "third", projectedBalanceMinor: 10_000n },
        ].map((row) => expect.objectContaining({ ...row, mayNotBeCovered: false })),
      ),
    );
    schedules.reverse();
    series.reverse();
    expect(read()).toEqual(result);
  },
);

test.each([
  { secondDay: 10, stored: false },
  { secondDay: 10, stored: true },
  { secondDay: 12, stored: false },
  { secondDay: 13, stored: false },
])(
  "[control:B20-SIBLING-PAYERS] shifted schedules keep their payers with day $secondDay and a stored bill $stored",
  ({ secondDay, stored }) => {
    const accounts = ["payer", "second", "third"].map((accountId) => ({
      ...payer,
      accountId,
      balanceMinor: accountId === "third" ? 0n : 50_000n,
    }));
    const series = [
      largeLoan,
      {
        ...largeLoan,
        id: "second",
        primaryAccountId: "second",
        day: secondDay,
        nextExpected: "2026-09-" + secondDay,
      },
    ];
    const occurrences = stored ? [{ ...targetBill, expectedMinor: 50_000n }] : [];
    const shifted = { ...septemberSchedule, dueDate: "2026-09-11" };
    const schedules = [shifted, { ...shifted, payingAccountId: "second" }];
    schedules.push({ ...septemberSchedule, payingAccountId: "third" });
    const read = () => projectBills({ ...september, series, occurrences, schedules, accounts });
    const result = read();
    expect(result.rows).toHaveLength(schedules.length);
    for (const loan of series) {
      expect(result.rows.find((row) => row.seriesId === loan.id)).toMatchObject({
        payingAccountId: loan.primaryAccountId,
        projectedBalanceMinor: 0n,
        mayNotBeCovered: false,
      });
    }
    expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 150_000n }]);
    expect(result.rows.find((row) => row.payingAccountId === "third")).toMatchObject({
      occurrenceId: stored ? targetBill.id : null,
      projectedBalanceMinor: -50_000n,
      mayNotBeCovered: true,
    });
    schedules.reverse();
    series.reverse();
    expect(read()).toEqual(result);
  },
);

test.each([12, 13])(
  "[control:B20-CLAIMED-DATE] a skip on the 10th leaves both extra payers due beside day %i",
  (day) => {
    const series = [
      largeLoan,
      {
        ...largeLoan,
        id: "second",
        primaryAccountId: "second",
        day,
        nextExpected: "2026-09-" + day,
      },
    ];
    const accounts = ["payer", "second", "third", "fourth"].map((accountId) => ({
      ...payer,
      accountId,
      balanceMinor: accountId === "payer" || accountId === "second" ? 50_000n : 0n,
    }));
    const occurrences: Occurrence[] = [{ ...septemberBill, status: "skipped" }];
    const shifted = { ...septemberSchedule, dueDate: september.asOf };
    const schedules = [shifted, { ...shifted, payingAccountId: "second" }];
    const read = () => projectBills({ ...september, series, occurrences, schedules, accounts });
    for (const payingAccountId of ["third", "fourth"]) {
      schedules.push({ ...septemberSchedule, payingAccountId });
      const result = read();
      expect(result.committed).toEqual([
        { currency: "EUR", amountMinor: payingAccountId === "third" ? 100_000n : 150_000n },
      ]);
      expect(result.rows).toHaveLength(schedules.length);
      expect(result.rows.find((row) => row.seriesId === largeLoan.id)?.status).toBe("skipped");
      expect(result.rows.find((row) => row.payingAccountId === payingAccountId)).toMatchObject({
        seriesId: null,
        amountMinor: 50_000n,
        mayNotBeCovered: true,
      });
      schedules.reverse();
      series.reverse();
      expect(read()).toEqual(result);
    }
  },
);

test.each([
  { status: "paid", siblings: false },
  { status: "skipped", siblings: false },
  { status: "skipped", siblings: true },
] as const)(
  "[control:B20-SHIFTED-AMOUNT] the $status amount takes its own schedule with siblings $siblings",
  ({ status, siblings }) => {
    const stored = {
      ...targetBill,
      expectedMinor: 25_000n,
      status,
      transactionId: status === "paid" ? payment.id : null,
      paymentDate: status === "paid" ? payment.effectiveDate : null,
    };
    const amountMinor = siblings ? 30_000n : 50_000n;
    const schedules = [
      { ...septemberSchedule, dueDate: "2026-09-12", amountMinor: 25_000n },
      { ...septemberSchedule, dueDate: "2026-09-11", amountMinor },
    ];
    const read = () =>
      projectBills({
        ...september,
        asOf: "2026-09-13",
        schedules,
        occurrences: [stored],
        series: siblings ? [largeLoan, midmonthLoan] : [],
        accounts: [{ ...payer, balanceMinor: 40_000n }],
      });
    const result = read();
    expect(result.committed).toEqual([
      { currency: "EUR", amountMinor: siblings ? 95_000n : 50_000n },
    ]);
    expect(result.rows.find((row) => row.occurrenceId === stored.id)).toMatchObject({
      status,
      cashMinor: null,
    });
    expect(result.rows.find((row) => row.dueDate === "2026-09-11")).toMatchObject({
      status: "overdue",
      committedMinor: amountMinor,
      projectedBalanceMinor: siblings ? -40_000n : -10_000n,
      mayNotBeCovered: true,
    });
    schedules.reverse();
    expect(read()).toEqual(result);
  },
);

test("[control:B20-SHIFTED-TOLERANCE] a shared skip takes the exact amount before a nearer amount within tolerance", () => {
  const loan = {
    ...largeLoan,
    nextExpected: "2026-10-10",
    expectedMinor: 25_000n,
    membershipTolerancePct: 2,
  };
  const result = projectBills({
    ...september,
    accounts: [payer],
    series: [loan, { ...loan, id: "second" }],
    occurrences: [{ ...targetBill, status: "skipped", expectedMinor: 25_000n }],
    schedules: [
      { ...septemberSchedule, dueDate: "2026-09-12", amountMinor: 25_000n },
      { ...septemberSchedule, dueDate: "2026-09-11", amountMinor: 25_100n },
    ],
  });
  expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 25_100n }]);
});

test.each([
  { source: "series", reopened: true },
  { source: "loan_payment", reopened: true },
  { source: "series", reopened: false },
  { source: "loan_payment", reopened: false },
] as const)(
  "[control:B20-HISTORICAL-PAYER] a $source bill uses the linked payer only when reopened $reopened",
  ({ source, reopened }) => {
    const rent = source === "series";
    const stored = {
      ...(rent ? detachedBill : targetBill),
      source,
      expectedMinor: 50_000n,
      status: "paid" as const,
      transactionId: payment.id,
      paymentDate: payment.effectiveDate,
      paymentAccountId: "original",
    };
    const result = projectBills({
      ...september,
      asOf: reopened ? "2026-09-09" : payment.effectiveDate,
      series: rent ? [{ ...nextPayment, targetAccountId: null }] : [],
      occurrences: [stored],
      schedules: rent ? [] : [septemberSchedule],
      accounts: [
        { ...payer, accountId: "original", balanceMinor: 30_000n },
        { ...payer, balanceMinor: 80_000n },
      ],
    });
    expect(result.rows).toMatchObject([
      {
        payingAccountId: reopened ? "original" : payer.accountId,
        transactionId: reopened ? null : payment.id,
        cashMinor: reopened ? -50_000n : null,
        projectedBalanceMinor: reopened ? -20_000n : 80_000n,
        mayNotBeCovered: reopened,
      },
    ]);
  },
);

test.each([
  { status: "skipped", samePayer: false },
  { status: "paid", samePayer: false },
  { status: "skipped", samePayer: true },
] as const)(
  "[control:B20-SHARED-ONCE] a shared $status bill takes only one extra schedule with the same payer $samePayer",
  ({ status, samePayer }) => {
    const second = samePayer ? largeLoan : smallLoan;
    const series = [
      largeLoan,
      { ...second, id: "second", primaryAccountId: "second", expectedMinor: 50_000n },
    ];
    const accounts = ["payer", "second", "third", "fourth"].map((accountId) => ({
      ...payer,
      accountId,
      balanceMinor: accountId === "payer" || accountId === "second" ? 50_000n : 0n,
    }));
    const expectedDate = samePayer ? septemberSchedule.dueDate : september.asOf;
    const stored = {
      ...targetBill,
      expectedDate,
      expectedMinor: 50_000n,
      status,
      ...(status === "paid" && { transactionId: payment.id, paymentDate: expectedDate }),
    };
    const shifted = { ...septemberSchedule, dueDate: september.asOf };
    const schedules = [
      shifted,
      { ...shifted, payingAccountId: "second" },
      { ...septemberSchedule, payingAccountId: "third" },
      samePayer
        ? { ...shifted, payingAccountId: "third" }
        : { ...septemberSchedule, payingAccountId: "fourth" },
    ];
    const read = () =>
      projectBills({ ...september, series, accounts, schedules, occurrences: [stored] });
    const result = read();
    expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 150_000n }]);
    expect(result.rows).toHaveLength(4);
    expect(result.rows.find((row) => row.occurrenceId === stored.id)).toMatchObject({
      status,
      cashMinor: null,
    });
    expect(result.rows.find((row) => row.mayNotBeCovered)).toMatchObject({
      dueDate: samePayer ? september.asOf : septemberSchedule.dueDate,
      projectedBalanceMinor: -50_000n,
    });
    series.reverse();
    schedules.reverse();
    expect(read()).toEqual(result);
  },
);

test("[control:B20-PAID-ONCE] without a series the next day's equal payment stays due", () => {
  const first = { ...septemberSchedule, amountMinor: 25_000n };
  const schedules = [first, { ...first, dueDate: september.asOf }];
  const stored: Occurrence = {
    ...targetBill,
    expectedMinor: first.amountMinor,
    status: "paid",
    transactionId: payment.id,
    paymentDate: first.dueDate,
  };
  const read = () =>
    projectBills({ ...september, accounts: [payer], series: [], schedules, occurrences: [stored] });
  const result = read();
  expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 25_000n }]);
  expect(result.rows).toMatchObject([
    { status: "paid", cashMinor: null },
    { dueDate: september.asOf, committedMinor: 25_000n },
  ]);
  schedules.reverse();
  expect(read()).toEqual(result);
});

test.each(["same payer", "three payers", "new payer"])(
  "[control:B20-AVAILABLE-LOAN] a shift with %s uses the remaining loan in either order",
  (scenario) => {
    const same = scenario === "same payer";
    const three = scenario === "three payers";
    const series = [
      largeLoan,
      {
        ...largeLoan,
        id: "second",
        primaryAccountId: same ? "payer" : "second",
        day: same ? 13 : 12,
        nextExpected: same ? "2026-09-13" : "2026-09-12",
      },
    ];
    if (three)
      series.push({
        ...largeLoan,
        id: "third",
        primaryAccountId: "third",
        day: 14,
        nextExpected: "2026-09-14",
      });
    const accounts = ["payer", "second", "third"].map((accountId) => ({
      ...payer,
      accountId,
      balanceMinor: same && accountId === "payer" ? 100_000n : 50_000n,
    }));
    const schedules = [septemberSchedule];
    if (three)
      schedules.push({ ...septemberSchedule, payingAccountId: "second", dueDate: "2026-09-12" });
    schedules.push({
      ...septemberSchedule,
      payingAccountId: same ? "payer" : "third",
      dueDate: same || three ? september.asOf : septemberSchedule.dueDate,
    });
    const read = (feed: ScheduleRow[]) =>
      projectBills({ ...september, series, accounts, occurrences: [], schedules: feed });
    const result = read(schedules);
    expect(result.committed).toEqual([
      { currency: "EUR", amountMinor: three ? 150_000n : 100_000n },
    ]);
    expect(result.rows).toHaveLength(three ? 3 : 2);
    for (const row of result.rows) expect(row.mayNotBeCovered).toBe(false);
    expect(result.rows).toEqual(read([]).rows);
    series.reverse();
    expect(read(schedules)).toEqual(result);
    expect(read(schedules.reverse())).toEqual(result);
    series.reverse();
    expect(read(schedules)).toEqual(result);
  },
);

const lowLoanId = "00000000-0000-4000-8000-000000000001";
const midLoanId = "00000000-0000-4000-8000-000000000002";
const highLoanId = "00000000-0000-4000-8000-000000000003";

test.each([
  { shift: true, reverse: false },
  { shift: true, reverse: true },
  { shift: false, reverse: false },
  { shift: false, reverse: true },
])(
  "[control:B20-LOAN-ASSIGNMENT] both loans count once with a date shift $shift and reversed IDs $reverse",
  ({ shift, reverse }) => {
    const first = {
      ...largeLoan,
      membershipTolerancePct: 25,
      id: reverse ? highLoanId : lowLoanId,
      dayWindow: shift ? 14 : 2,
    };
    const second = {
      ...first,
      id: reverse ? lowLoanId : highLoanId,
      expectedMinor: shift ? 50_000n : 60_000n,
      dayWindow: 2,
    };
    const series = [first, second];
    const schedules = shift
      ? [septemberSchedule, { ...septemberSchedule, dueDate: "2026-09-22" }]
      : [55_000n, 65_000n].map((amountMinor) => ({ ...septemberSchedule, amountMinor }));
    const accounts = [{ ...payer, balanceMinor: shift ? 100_000n : 120_000n }];
    const read = (feed: ScheduleRow[]) =>
      projectBills({ ...september, series, accounts, schedules: feed, occurrences: [] });
    const result = read(schedules);
    expect(result.committed).toEqual([
      { currency: "EUR", amountMinor: shift ? 100_000n : 110_000n },
    ]);
    expect(result.rows).toHaveLength(2);
    expect(result.rows).toEqual(read([]).rows);
    for (const row of result.rows) expect(row.mayNotBeCovered).toBe(false);
    series.reverse();
    expect(read(schedules.reverse())).toEqual(result);
  },
);

test.each([
  [lowLoanId, midLoanId, highLoanId],
  [lowLoanId, highLoanId, midLoanId],
  [midLoanId, lowLoanId, highLoanId],
  [midLoanId, highLoanId, lowLoanId],
  [highLoanId, lowLoanId, midLoanId],
  [highLoanId, midLoanId, lowLoanId],
] as const)(
  "[control:B20-LOAN-CHAIN] the last schedule moves two earlier matches for IDs %s %s %s",
  (first, second, third) => {
    const loan = { ...largeLoan, membershipTolerancePct: 25 };
    const series = [
      { ...loan, id: first },
      { ...loan, id: second, expectedMinor: 64_000n },
      { ...loan, id: third, expectedMinor: 80_000n },
    ];
    const schedules = [
      septemberSchedule,
      { ...septemberSchedule, dueDate: "2026-09-11", amountMinor: 64_000n },
      { ...septemberSchedule, dueDate: "2026-09-12", amountMinor: 40_000n },
    ];
    const accounts = [{ ...payer, balanceMinor: 194_000n }];
    const read = (feed: ScheduleRow[]) =>
      projectBills({ ...september, series, accounts, schedules: feed, occurrences: [] });
    const result = read(schedules);
    expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 194_000n }]);
    expect(result.rows).toHaveLength(3);
    expect(result.rows).toEqual(read([]).rows);
    for (const row of result.rows) expect(row.mayNotBeCovered).toBe(false);
    series.reverse();
    expect(read(schedules.reverse())).toEqual(result);
  },
);

test.each([50_000n, 55_000n])(
  "[control:B20-LOAN-COST] amount and distance select the extra debit beside %s",
  (amountMinor) => {
    const first = { ...largeLoan, membershipTolerancePct: 25 };
    const series = [
      first,
      { ...first, id: "second", primaryAccountId: "second", expectedMinor: 60_000n },
    ];
    const accounts = ["payer", "second", "third"].map((accountId) => ({
      ...payer,
      accountId,
      balanceMinor: 105_000n,
    }));
    const schedules = [
      { ...septemberSchedule, amountMinor },
      { ...septemberSchedule, dueDate: september.asOf },
      {
        ...septemberSchedule,
        payingAccountId: "third",
        dueDate: "2026-09-12",
        amountMinor: 60_000n,
      },
    ];
    const read = () => projectBills({ ...september, series, accounts, schedules, occurrences: [] });
    const result = read();
    expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 110_000n + amountMinor }]);
    expect(result.rows.find((row) => row.seriesId === null)).toMatchObject({
      amountMinor,
      payingAccountId: payer.accountId,
      dueDate: amountMinor === 50_000n ? september.asOf : septemberSchedule.dueDate,
    });
    series.reverse();
    schedules.reverse();
    expect(read()).toEqual(result);
  },
);

test.each([
  { status: "skipped", expectedMinor: 50_000n },
  { status: "paid", expectedMinor: 50_000n },
  { status: "expected", expectedMinor: 50_000n },
  { status: "skipped", expectedMinor: 25_000n },
] as const)(
  "[control:B20-DISTANT-BILL] the $status bill for $expectedMinor keeps its own date outside both loan windows",
  ({ status, expectedMinor }) => {
    const dueDate = "2026-09-25";
    const amountAgnostic = expectedMinor === 25_000n;
    const first = { ...largeLoan, dayWindow: 2, amountAgnostic };
    const second = {
      ...first,
      id: "second",
      primaryAccountId: "B",
      day: 12,
      nextExpected: "2026-09-12",
    };
    const transactionId = status === "paid" ? "paid" : null;
    const overrideAmountMinor = status === "expected" ? 40_000n : null;
    const result = projectBills({
      ...september,
      asOf: dueDate,
      accounts: [payer, { ...payer, accountId: "B" }, { ...payer, accountId: "C" }],
      series: [first, second],
      occurrences: [
        {
          ...targetBill,
          expectedDate: dueDate,
          expectedMinor,
          overrideAmountMinor,
          status,
          transactionId,
          paymentDate: transactionId ? dueDate : null,
        },
      ],
      schedules: [
        septemberSchedule,
        { ...septemberSchedule, payingAccountId: "B", dueDate: second.nextExpected },
        { ...septemberSchedule, payingAccountId: "C", dueDate, amountMinor: expectedMinor },
      ],
    });
    expect(result.rows).toHaveLength(3);
    expect(result.rows[2]).toMatchObject({
      occurrenceId: targetBill.id,
      dueDate,
      status,
      transactionId,
      amountMinor: overrideAmountMinor ?? expectedMinor,
    });
    expect(result.committed).toEqual([
      { currency: "EUR", amountMinor: status === "expected" ? 140_000n : 100_000n },
    ]);
    expect(result.coverage.state).toBe("ready");
  },
);

test("[control:B20-SHIFTED-MEMBER] the second loan keeps its early payment when the first schedule moves closer", () => {
  const dueDate = "2026-09-14";
  const second = {
    ...largeLoan,
    id: "second",
    primaryAccountId: "B",
    day: 14,
    nextExpected: dueDate,
  };
  const read = (schedules: ScheduleRow[]) =>
    projectBills({
      ...september,
      asOf: "2026-09-15",
      accounts: [
        { ...payer, balanceMinor: 50_000n },
        { ...payer, accountId: "B", balanceMinor: 0n },
      ],
      series: [largeLoan, second],
      occurrences: [{ ...septemberBill, seriesId: second.id, expectedDate: dueDate }],
      memberPayments: [
        {
          seriesId: second.id,
          targetAccountId: second.targetAccountId,
          cadence: second.cadence,
          dayWindow: second.dayWindow,
          tolerancePct: 2,
          payments: [{ ...payment, effectiveDate: september.asOf }],
        },
      ],
      schedules,
    });
  const result = read([
    { ...septemberSchedule, dueDate: "2026-09-13" },
    { ...septemberSchedule, payingAccountId: "B", dueDate },
  ]);
  expect(result.rows[1]).toMatchObject({
    seriesId: second.id,
    dueDate,
    payingAccountId: "B",
    transactionId: payment.id,
    status: "paid",
    mayNotBeCovered: false,
  });
  expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 50_000n }]);
  expect(result).toEqual(read([]));
});

test.each([
  { active: false, first: "paid", second: "paid" },
  { active: false, first: "skipped", second: "skipped" },
  { active: false, first: "paid", second: "skipped" },
  { active: true, first: "paid", second: "paid" },
  { active: true, first: "skipped", second: "skipped" },
  { active: true, first: "paid", second: "skipped" },
] as const)(
  "[control:B20-TARGET-ASSIGNMENT] the $first and $second bills cover both schedules with an October series $active",
  ({ active, first, second }) => {
    const amountMinor = active ? 25_000n : 50_000n;
    const bills = [
      { expectedDate: active ? "2026-09-15" : "2026-09-10", status: first },
      { expectedDate: active ? "2026-09-20" : "2026-09-15", status: second },
    ];
    const occurrences = bills.map(({ expectedDate, status }) => ({
      ...targetBill,
      id: expectedDate,
      expectedDate,
      expectedMinor: amountMinor,
      status,
      transactionId: status === "paid" ? expectedDate : null,
      paymentDate: status === "paid" ? expectedDate : null,
    }));
    const schedules = (active ? ["2026-09-15", "2026-09-06"] : ["2026-09-10", "2026-09-01"]).map(
      (dueDate) => ({ ...septemberSchedule, dueDate, amountMinor }),
    );
    const read = () =>
      projectBills({
        ...september,
        asOf: september.to,
        accounts: [payer],
        series: active ? [{ ...largeLoan, day: 1, nextExpected: "2026-10-01" }] : [],
        occurrences,
        schedules,
      });
    const result = read();
    expect(result.rows).toHaveLength(2);
    expect(result.rows).toMatchObject(
      bills.map(({ expectedDate, status }) => ({ dueDate: expectedDate, status, cashMinor: null })),
    );
    expect(result.committed).toEqual([]);
    schedules.reverse();
    expect(read()).toEqual(result);
  },
);

test.each([false, true])(
  "[control:B20-TARGET-EXACT] the exact amount takes the skip before a nearer date with an October series %s",
  (active) => {
    const result = projectBills({
      ...september,
      asOf: september.to,
      accounts: [payer],
      series: active ? [{ ...largeLoan, day: 1, nextExpected: "2026-10-01" }] : [],
      occurrences: [
        { ...targetBill, expectedDate: "2026-09-15", status: "skipped", expectedMinor: 25_000n },
      ],
      schedules: [
        { ...septemberSchedule, dueDate: "2026-09-15" },
        { ...septemberSchedule, dueDate: "2026-09-17", amountMinor: 25_000n },
      ],
    });
    expect(result.rows).toHaveLength(2);
    expect(result.rows.find((row) => row.status === "overdue")).toMatchObject({
      dueDate: "2026-09-15",
      committedMinor: 50_000n,
    });
    expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 50_000n }]);
  },
);

test.each(["AB", "B", "A", "ABC"])(
  "[control:B20-HISTORY-SLOT] September schedules for %s keep the historical payment with its payer",
  (payers) => {
    const schedules = [...payers].map((payingAccountId) => ({
      ...septemberSchedule,
      payingAccountId,
    }));
    for (const reverse of [false, true]) {
      const first = {
        ...largeLoan,
        id: reverse ? highLoanId : lowLoanId,
        primaryAccountId: "A",
        nextExpected: "2026-10-10",
        memberTransactionIds: [payment.id],
      };
      const second = {
        ...largeLoan,
        id: reverse ? lowLoanId : highLoanId,
        primaryAccountId: "B",
        day: 15,
        nextExpected: "2026-09-15",
      };
      const read = () =>
        projectBills({
          ...september,
          accounts: ["A", "B", "C"].map((accountId) => ({
            ...payer,
            accountId,
            balanceMinor: accountId === "B" ? 50_000n : 0n,
          })),
          series: [first, second],
          occurrences: [],
          schedules,
          memberPayments: [
            {
              seriesId: first.id,
              targetAccountId: first.targetAccountId,
              cadence: first.cadence,
              dayWindow: first.dayWindow,
              tolerancePct: 2,
              payments: [payment],
            },
          ],
        });
      const result = read();
      expect(result.rows).toHaveLength(payers === "B" ? 1 : payers === "ABC" ? 3 : 2);
      expect(result.rows.find((row) => row.payingAccountId === "B")).toMatchObject({
        dueDate: second.nextExpected,
        seriesId: second.id,
        status: "expected",
        committedMinor: 50_000n,
        mayNotBeCovered: false,
      });
      if (payers.includes("A"))
        expect(result.rows.find((row) => row.payingAccountId === "A")).toMatchObject({
          dueDate: septemberSchedule.dueDate,
          seriesId: first.id,
          status: "paid",
          transactionId: payment.id,
          mayNotBeCovered: false,
        });
      if (payers.includes("C"))
        expect(result.rows.find((row) => row.payingAccountId === "C")).toMatchObject({
          dueDate: septemberSchedule.dueDate,
          seriesId: null,
          transactionId: null,
          status: "overdue",
          committedMinor: 50_000n,
          mayNotBeCovered: true,
        });
      expect(result.committed).toEqual([
        { currency: "EUR", amountMinor: payers.includes("C") ? 100_000n : 50_000n },
      ]);
      schedules.reverse();
      expect(read()).toEqual(result);
    }
  },
);

function loanMember(series: CalendarSeries, effectiveDate: string, id = payment.id) {
  return {
    seriesId: series.id,
    targetAccountId: series.targetAccountId,
    cadence: series.cadence,
    dayWindow: series.dayWindow ?? 4,
    tolerancePct: 2,
    payments: [{ ...payment, effectiveDate, id }],
  };
}

test.each([
  { day: 11, dayWindow: 4, skipped: "2026-09-06", paid: "2026-09-04" },
  { day: 25, dayWindow: 10, skipped: "2026-09-13", paid: "2026-09-09" },
])(
  "[control:B20-SHARED-SKIP] the skip on $skipped leaves the payment on $paid with the first loan",
  ({ day, dayWindow, skipped, paid }) => {
    const first = { ...largeLoan, day: 1, nextExpected: september.from, dayWindow };
    const second = {
      ...first,
      id: "second",
      primaryAccountId: "B",
      day,
      nextExpected: "2026-09-" + day,
    };
    const result = projectBills({
      ...september,
      asOf: "2026-09-15",
      accounts: [
        { ...payer, balanceMinor: 0n },
        { ...payer, accountId: "B", balanceMinor: 50_000n },
        { ...payer, accountId: "C", balanceMinor: 0n },
      ],
      series: [first, second],
      occurrences: [
        { ...septemberBill, expectedDate: first.nextExpected },
        { ...targetBill, expectedDate: skipped, expectedMinor: 50_000n, status: "skipped" },
      ],
      schedules: [{ ...septemberSchedule, payingAccountId: "C", dueDate: skipped }],
      memberPayments: [loanMember(first, paid)],
    });
    expect(result.rows).toMatchObject([
      {
        dueDate: first.nextExpected,
        seriesId: first.id,
        status: "late",
        transactionId: payment.id,
        mayNotBeCovered: false,
      },
      { dueDate: skipped, status: "skipped", transactionId: null },
      {
        dueDate: second.nextExpected,
        seriesId: second.id,
        committedMinor: 50_000n,
        mayNotBeCovered: false,
      },
    ]);
    expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 50_000n }]);
  },
);

test.each(["2026-09-12", "2026-09-13"])(
  "[control:B20-EXTRA-DATE] the extra schedule on %s leaves both loan payments in place",
  (dueDate) => {
    const first = { ...largeLoan, nextExpected: "2026-10-10" };
    const second = {
      ...largeLoan,
      id: "second",
      primaryAccountId: "B",
      day: 14,
      nextExpected: "2026-09-14",
    };
    const schedules = [
      septemberSchedule,
      { ...septemberSchedule, payingAccountId: "B", dueDate: second.nextExpected },
      { ...septemberSchedule, payingAccountId: "C", dueDate },
    ];
    const read = () =>
      projectBills({
        ...september,
        asOf: "2026-09-15",
        accounts: [payer.accountId, "B", "C"].map((accountId) => ({
          ...payer,
          accountId,
          balanceMinor: 0n,
        })),
        series: [first, second],
        occurrences: [{ ...septemberBill, seriesId: second.id, expectedDate: second.nextExpected }],
        schedules,
        memberPayments: [
          loanMember(first, payment.effectiveDate),
          loanMember(second, september.asOf, "early"),
        ],
      });
    const result = read();
    expect(result.rows).toMatchObject([
      { seriesId: first.id, status: "paid", transactionId: payment.id },
      {
        dueDate,
        payingAccountId: "C",
        seriesId: null,
        transactionId: null,
        status: "overdue",
        mayNotBeCovered: true,
      },
      {
        dueDate: second.nextExpected,
        payingAccountId: "B",
        seriesId: second.id,
        status: "paid",
        transactionId: "early",
        mayNotBeCovered: false,
      },
    ]);
    expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 50_000n }]);
    schedules.reverse();
    expect(read()).toEqual(result);
  },
);

test.each([
  { status: "expected", extra: 45_000n, tied: false },
  { status: "skipped", extra: 45_000n, tied: false },
  { status: "expected", extra: 10_000n, tied: false },
  { status: "skipped", extra: 10_000n, tied: false },
  { status: "expected", extra: 10_000n, tied: true },
  { status: "skipped", extra: 10_000n, tied: true },
  { status: "paid", extra: 10_000n, tied: true },
] as const)(
  "[control:B20-SERIES-PRIORITY] the $status bill keeps its date beside $extra with tied loans $tied",
  ({ status, extra, tied }) => {
    const first = { ...largeLoan, membershipTolerancePct: 25 };
    const second = {
      ...first,
      id: "second",
      primaryAccountId: "B",
      day: 15,
      nextExpected: "2026-09-15",
    };
    const series = [first, second];
    const schedules = [
      septemberSchedule,
      { ...septemberSchedule, amountMinor: extra },
      { ...septemberSchedule, payingAccountId: "B", dueDate: second.nextExpected },
    ];
    if (tied) {
      for (const id of ["C", "D"]) {
        series.push({ ...second, id, primaryAccountId: id, expectedMinor: extra });
        schedules.push({
          ...septemberSchedule,
          payingAccountId: id,
          dueDate: second.nextExpected,
          amountMinor: extra,
        });
      }
    }
    const reopened = status === "paid";
    const read = () =>
      projectBills({
        ...september,
        accounts: series.map(({ primaryAccountId }) => ({
          ...payer,
          accountId: primaryAccountId,
          balanceMinor: 50_000n,
        })),
        series,
        schedules,
        occurrences: [
          {
            ...septemberBill,
            status,
            ...(reopened && {
              paymentAccountId: "B",
              paymentDate: "2026-09-12",
              transactionId: "later",
            }),
          },
        ],
        memberPayments: [loanMember(first, payment.effectiveDate)],
      });
    const result = read();
    const skipped = status === "skipped";
    expect(result.rows.find((row) => row.occurrenceId === septemberBill.id)).toMatchObject({
      seriesId: first.id,
      dueDate: first.nextExpected,
      status: reopened ? "overdue" : skipped ? "skipped" : "paid",
      payingAccountId: reopened ? "B" : first.primaryAccountId,
      transactionId: status === "expected" ? payment.id : null,
      amountMinor: 50_000n,
    });
    expect(
      result.rows.find(
        (row) => row.amountMinor === extra && row.payingAccountId === first.primaryAccountId,
      ),
    ).toMatchObject({
      seriesId: null,
      payingAccountId: first.primaryAccountId,
      dueDate: first.nextExpected,
      amountMinor: extra,
      status: "overdue",
      transactionId: null,
    });
    expect(result.committed).toEqual([
      { currency: "EUR", amountMinor: (reopened ? 100_000n : 50_000n) + (tied ? 3n : 1n) * extra },
    ]);
    schedules.reverse();
    expect(read()).toEqual(result);
  },
);

test.each([
  { payers: "AB", schedulePayer: "C", reverse: false },
  { payers: "AB", schedulePayer: "C", reverse: true },
  { payers: "BA", schedulePayer: "C", reverse: false },
  { payers: "BA", schedulePayer: "C", reverse: true },
  { payers: "AA", schedulePayer: "C", reverse: false },
  { payers: "AA", schedulePayer: "C", reverse: true },
  { payers: "AB", schedulePayer: "B", reverse: false },
  { payers: "AB", schedulePayer: "B", reverse: true },
])(
  "[control:B20-HISTORY-EVIDENCE] $schedulePayer keeps the September result for $payers with reversed IDs $reverse",
  ({ payers, schedulePayer, reverse }) => {
    const first = {
      ...largeLoan,
      id: reverse ? highLoanId : lowLoanId,
      primaryAccountId: payers === "BA" ? "B" : "A",
      nextExpected: "2026-10-10",
      memberTransactionIds: [payment.id],
    };
    const second = {
      ...largeLoan,
      id: reverse ? lowLoanId : highLoanId,
      primaryAccountId: payers === "AB" ? "B" : "A",
      nextExpected: first.nextExpected,
    };
    const series = [first, second];
    const read = () =>
      projectBills({
        ...september,
        asOf: "2026-09-15",
        accounts: ["A", "B", "C"].map((accountId) => ({ ...payer, accountId, balanceMinor: 0n })),
        series,
        occurrences: [],
        schedules: [{ ...septemberSchedule, payingAccountId: schedulePayer }],
        memberPayments: [
          loanMember(first, payment.effectiveDate),
          loanMember(second, "2026-08-10", "august"),
        ],
      });
    const result = read();
    const paid = schedulePayer === "C";
    expect(result.rows).toMatchObject([
      {
        dueDate: payment.effectiveDate,
        payingAccountId: schedulePayer,
        seriesId: paid ? first.id : null,
        transactionId: paid ? payment.id : null,
        status: paid ? "paid" : "overdue",
        mayNotBeCovered: !paid,
      },
    ]);
    expect(result.committed).toEqual(paid ? [] : [{ currency: "EUR", amountMinor: 50_000n }]);
    series.reverse();
    expect(read()).toEqual(result);
  },
);

test.each(
  [false, true].flatMap((reverse) => [
    { reverse, scenario: "late", dueDate: "2026-09-11", earlyDate: "2026-09-06" },
    { reverse, scenario: "paired", dueDate: "2026-09-06", earlyDate: "2026-09-06" },
    { reverse, scenario: "nearest", dueDate: "2026-09-10", earlyDate: "2026-09-09" },
  ]),
)(
  "[control:B20-HISTORY-DUE] $scenario payment against the schedule date with reversed IDs $reverse",
  ({ reverse, scenario, dueDate, earlyDate }) => {
    const loan = { ...largeLoan, nextExpected: "2026-10-10", primaryAccountId: "A" };
    const first = { ...loan, id: reverse ? highLoanId : lowLoanId };
    const paired = scenario === "paired";
    const second = {
      ...loan,
      id: reverse ? lowLoanId : highLoanId,
      primaryAccountId: paired ? "B" : "A",
    };
    const lateDate = "2026-09-14";
    const schedules = [{ ...septemberSchedule, payingAccountId: "C", dueDate }];
    if (paired) schedules.push({ ...septemberSchedule, payingAccountId: "D", dueDate: lateDate });
    const read = () =>
      projectBills({
        ...september,
        asOf: "2026-09-15",
        accounts: ["C", "D"].map((accountId) => ({ ...payer, accountId, balanceMinor: 0n })),
        series: [first, second],
        occurrences: [],
        schedules,
        memberPayments: [
          loanMember(first, lateDate, "later"),
          loanMember(second, earlyDate, "earlier"),
        ],
      });
    const result = read();
    const later = { seriesId: first.id, transactionId: "later", mayNotBeCovered: false };
    const earlier = { seriesId: second.id, transactionId: "earlier", mayNotBeCovered: false };
    expect(result.rows).toMatchObject(
      scenario === "late"
        ? [{ ...later, dueDate, status: "late" }]
        : [
            { ...earlier, dueDate, status: "paid" },
            ...(paired ? [{ ...later, dueDate: lateDate, status: "paid" }] : []),
          ],
    );
    expect(result.committed).toEqual([]);
    schedules.reverse();
    expect(read()).toEqual(result);
  },
);

test.each([
  { tie: "amount", paid: { expectedMinor: 52_000n }, unpaid: { expectedMinor: 48_000n } },
  { tie: "day", paid: { day: 11 }, unpaid: { day: 9 } },
  { tie: "margin", paid: { dayWindow: 12 }, unpaid: { dayWindow: 10 } },
  { tie: "distance", paid: { day: 12 }, unpaid: { day: 10 } },
])("[control:B20-HISTORY-RANK] payment evidence precedes $tie", ({ paid, unpaid }) => {
  const loan = { ...largeLoan, nextExpected: "2026-10-10", primaryAccountId: "A" };
  const first = { ...loan, ...paid, id: highLoanId };
  const second = { ...loan, ...unpaid, id: lowLoanId };
  const result = projectBills({
    ...september,
    accounts: [{ ...payer, accountId: "C" }],
    series: [first, second],
    occurrences: [],
    schedules: [{ ...septemberSchedule, payingAccountId: "C" }],
    memberPayments: [loanMember(first, payment.effectiveDate)],
  });
  expect(result.rows).toMatchObject([
    { seriesId: first.id, transactionId: payment.id, status: "paid" },
  ]);
  expect(result.committed).toEqual([]);
});

test.each(["expected", "paid"] as const)(
  "[control:B20-HISTORY-RESERVED] the stored bill marked %s keeps its payment",
  (status) => {
    const loan = { ...largeLoan, nextExpected: "2026-10-10", primaryAccountId: "A", dayWindow: 10 };
    const first = { ...loan, id: lowLoanId };
    const second = { ...loan, id: highLoanId };
    const result = projectBills({
      ...september,
      asOf: "2026-09-22",
      accounts: ["A", "C"].map((accountId) => ({ ...payer, accountId })),
      series: [first, second],
      occurrences: [
        {
          ...septemberBill,
          seriesId: first.id,
          expectedDate: "2026-09-21",
          status,
          ...(status === "paid" && { transactionId: "stored", paymentDate: "2026-09-16" }),
        },
      ],
      schedules: [{ ...septemberSchedule, payingAccountId: "C" }],
      memberPayments: [
        loanMember(first, "2026-09-16", "stored"),
        loanMember(second, "2026-09-02", "early"),
      ],
    });
    expect(result.rows).toMatchObject([
      { seriesId: second.id, transactionId: "early", status: "paid" },
      { seriesId: first.id, transactionId: "stored", status: "paid" },
    ]);
    expect(result.committed).toEqual([]);
  },
);

test.each([
  { own: true, reverse: false },
  { own: true, reverse: true },
  { own: false, reverse: false },
  { own: false, reverse: true },
])(
  "[control:B20-SHARED-PAYER] the skip follows the payer first and amount second with own payer $own and reversed IDs $reverse",
  ({ own, reverse }) => {
    const smaller = reverse ? highLoanId : lowLoanId;
    const larger = reverse ? lowLoanId : highLoanId;
    const primaryAccountId = own ? smaller : midLoanId;
    const loan = { ...largeLoan, dayWindow: 10, nextExpected: "2026-10-10", primaryAccountId };
    const first = { ...loan, id: "first" };
    const second = { ...loan, id: "second" };
    const schedules = [
      { ...septemberSchedule, payingAccountId: smaller, amountMinor: 45_000n },
      { ...septemberSchedule, payingAccountId: larger, amountMinor: 52_000n },
    ];
    const read = () =>
      projectBills({
        ...september,
        accounts: [lowLoanId, midLoanId, highLoanId].map((accountId) => ({ ...payer, accountId })),
        series: [first, second],
        occurrences: [{ ...targetBill, expectedMinor: 50_000n, status: "skipped" }],
        memberPayments: [
          loanMember(first, "2026-09-04", "early"),
          loanMember(second, "2026-09-07", "later"),
        ],
        schedules,
      });
    const result = read();
    const amountMinor = own ? 52_000n : 45_000n;
    expect(result.rows).toHaveLength(2);
    expect(result.rows.find((row) => row.occurrenceId === targetBill.id)).toMatchObject({
      status: "skipped",
      payingAccountId: own ? smaller : larger,
      amountMinor: 50_000n,
    });
    expect(result.rows.find((row) => row.occurrenceId === null)).toMatchObject({
      status: "overdue",
      payingAccountId: own ? larger : smaller,
      transactionId: null,
      amountMinor,
    });
    expect(result.committed).toEqual([{ currency: "EUR", amountMinor }]);
    schedules.reverse();
    expect(read()).toEqual(result);
  },
);

test("[control:B20-OWNED-GAP] a loan distinguishes amounts one minor unit apart above the safe integer range", () => {
  const expectedMinor = 100_000_000_000_000_000n;
  const gap = 10_000_000_000_000_000n;
  const extra = expectedMinor - gap - 1n;
  const schedules = [
    { ...septemberSchedule, payingAccountId: "A", amountMinor: extra },
    { ...septemberSchedule, payingAccountId: "B", amountMinor: expectedMinor + gap },
  ];
  const result = projectBills({
    ...september,
    series: [
      { ...largeLoan, expectedMinor },
      { ...largeLoan, id: "other", nextExpected: "2026-10-10" },
    ],
    accounts: [payer, { ...payer, accountId: "A" }, { ...payer, accountId: "B" }],
    occurrences: [],
    schedules,
  });
  expect(result.rows.find((row) => row.seriesId === null)).toMatchObject({
    payingAccountId: "A",
    amountMinor: extra,
  });
  expect(result.committed).toEqual([{ currency: "EUR", amountMinor: expectedMinor + extra }]);
});

test.each(
  [false, true].flatMap((reverse) => [
    { day: 10, skipped: "2026-09-09", reverse },
    { day: 11, skipped: "2026-09-10", reverse },
  ]),
)(
  "[control:B20-SHIFTED-SKIP] a skip on $skipped reserves both payments with reversed IDs $reverse",
  ({ day, skipped, reverse }) => {
    const loan = { ...largeLoan, day, dayWindow: 10, nextExpected: "2026-10-" + day };
    const second = { ...loan, id: "second" };
    const dueDate = "2026-09-" + day;
    const result = projectBills({
      ...september,
      asOf: "2026-09-15",
      accounts: [payer, { ...payer, accountId: "external" }],
      series: [loan, second],
      occurrences: [
        { ...targetBill, expectedMinor: 50_000n, expectedDate: skipped, status: "skipped" },
      ],
      schedules: [
        { ...septemberSchedule, amountMinor: 45_000n },
        { ...septemberSchedule, dueDate, payingAccountId: "external", amountMinor: 52_000n },
      ],
      memberPayments: [
        loanMember(loan, "2026-09-04", reverse ? highLoanId : lowLoanId),
        loanMember(second, "2026-09-07", reverse ? lowLoanId : highLoanId),
      ],
    });
    expect(result.rows).toMatchObject([
      { dueDate: skipped, status: "skipped", payingAccountId: payer.accountId },
      {
        dueDate,
        status: "overdue",
        transactionId: null,
        payingAccountId: "external",
        amountMinor: 52_000n,
      },
    ]);
    expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 52_000n }]);
  },
);

test.each([
  { loans: 2, extra: "2026-09-01", total: 100_000n },
  { loans: 3, extra: "2026-09-15", total: 150_000n },
])(
  "[control:B20-CYCLE-DISTANCE] the schedule on $extra keeps the September 10 debit among $loans loans",
  ({ loans, extra, total }) => {
    const first = { ...largeLoan, day: 19, nextExpected: "2026-09-19" };
    const history = { ...largeLoan, id: "past", nextExpected: "2026-10-10" };
    const middle = { ...largeLoan, id: "middle", day: 15, nextExpected: "2026-09-15" };
    const stored: Occurrence = {
      ...septemberBill,
      expectedDate: september.from,
      status: "paid",
      transactionId: "stored",
      paymentDate: september.from,
    };
    for (const schedules of [
      [septemberSchedule],
      [septemberSchedule, { ...septemberSchedule, dueDate: extra }],
    ]) {
      const result = projectBills({
        ...september,
        asOf: "2026-09-20",
        accounts: [payer],
        schedules,
        series: loans === 2 ? [first, history] : [middle, history, first],
        occurrences: loans === 2 ? [stored] : [],
      });
      expect(
        result.rows.filter((row) => row.status === "overdue").map((row) => row.dueDate),
      ).toEqual(
        loans === 2 ? ["2026-09-10", "2026-09-19"] : ["2026-09-10", "2026-09-15", "2026-09-19"],
      );
      expect(result.committed).toEqual([{ currency: "EUR", amountMinor: total }]);
    }
  },
);

test("[control:B20-OPEN-DATE] an exact open date comes before a payment on an earlier loan", () => {
  const past = { ...largeLoan, nextExpected: "2026-10-10", dayWindow: 6 };
  const current = { ...largeLoan, id: "current", day: 15, nextExpected: "2026-09-15" };
  const result = projectBills({
    ...september,
    asOf: "2026-09-20",
    accounts: [payer],
    series: [past, current],
    occurrences: [],
    memberPayments: [loanMember(past, "2026-09-10")],
    schedules: [{ ...septemberSchedule, dueDate: current.nextExpected }],
  });
  expect(result.rows).toMatchObject([
    { seriesId: current.id, dueDate: current.nextExpected, status: "overdue", transactionId: null },
  ]);
  expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 50_000n }]);
});

test.each(
  [false, true].flatMap((reverse) => [
    { variant: "shared skip", reverse, expectedMinor: 50_000n, larger: 55_000n },
    { variant: "skip without series", reverse, expectedMinor: 50_000n, larger: 55_000n },
    { variant: "shared series", reverse, expectedMinor: 50_000n, larger: 55_000n },
    { variant: "unknown amount", reverse, expectedMinor: null, larger: 52_000n },
    { variant: "different digit counts", reverse, expectedMinor: 100_000n, larger: 105_000n },
  ]),
)(
  "[control:B20-AMOUNT-ORDER] $variant keeps the same amounts with reversed payer IDs $reverse",
  ({ variant, reverse, expectedMinor, larger }) => {
    const smaller = reverse ? highLoanId : lowLoanId;
    const other = reverse ? lowLoanId : highLoanId;
    const open = variant === "shared series";
    const past = { ...largeLoan, nextExpected: "2026-10-10" };
    const series = open
      ? [largeLoan, { ...smallLoan, nextExpected: "2026-10-12" }]
      : variant === "skip without series" || variant === "different digit counts"
        ? []
        : [past, { ...past, id: "second" }];
    const schedules = [
      {
        ...septemberSchedule,
        payingAccountId: smaller,
        amountMinor: (expectedMinor ?? 50_000n) - 5_000n,
      },
      { ...septemberSchedule, payingAccountId: other, amountMinor: larger },
    ];
    const result = projectBills({
      ...september,
      asOf: "2026-09-15",
      accounts: [payer, { ...payer, accountId: smaller }, { ...payer, accountId: other }],
      series,
      occurrences: open ? [] : [{ ...targetBill, status: "skipped", expectedMinor }],
      schedules,
    });
    expect(result.rows.find((row) => row.payingAccountId === other)).toMatchObject({
      amountMinor: larger,
      status: "overdue",
    });
    expect(
      result.rows.find((row) => row.payingAccountId === (open ? payer.accountId : smaller)),
    ).toMatchObject({ amountMinor: expectedMinor, status: open ? "overdue" : "skipped" });
    expect(result.committed).toEqual([{ currency: "EUR", amountMinor: open ? 105_000n : larger }]);
  },
);

test("[control:B20-AMOUNT-DIGITS] equal historical gaps use the lower loan amount", () => {
  const past = { ...largeLoan, nextExpected: "2026-10-10" };
  const higher = { ...past, id: lowLoanId, expectedMinor: 105_000n };
  const lower = { ...past, id: highLoanId, expectedMinor: 95_000n };
  const result = projectBills({
    ...september,
    accounts: [payer],
    series: [higher, lower],
    occurrences: [],
    memberPayments: [higher, lower].map((loan) => ({
      ...loanMember(loan, "2026-09-10"),
      payments: [{ ...payment, id: loan.id, amountMinor: -loan.expectedMinor }],
    })),
    schedules: [{ ...septemberSchedule, amountMinor: 100_000n }],
  });
  expect(result.rows).toMatchObject([
    { seriesId: lower.id, transactionId: lower.id, amountMinor: 100_000n },
  ]);
});

test.each(["skipped", "expected"] as const)(
  "[control:B20-EXTERNAL-PAYER] an external schedule keeps September 10 when the bill on September 19 is %s",
  (status) => {
    const past = { ...largeLoan, nextExpected: "2026-10-10" };
    const later = { ...largeLoan, id: "later", day: 19, nextExpected: "2026-10-19" };
    const paid = status === "expected";
    const result = projectBills({
      ...september,
      asOf: "2026-09-20",
      accounts: [payer, { ...payer, accountId: "external" }],
      series: [past, later, { ...later, id: "third" }],
      occurrences: [{ ...targetBill, expectedDate: "2026-09-19", expectedMinor: 45_000n, status }],
      schedules: [{ ...septemberSchedule, payingAccountId: "external" }],
      memberPayments: paid ? [loanMember(past, "2026-09-10")] : [],
    });
    expect(result.rows).toMatchObject([
      {
        dueDate: "2026-09-10",
        seriesId: paid ? past.id : null,
        amountMinor: 50_000n,
        status: paid ? "paid" : "overdue",
        transactionId: paid ? payment.id : null,
      },
      {
        dueDate: "2026-09-19",
        status: paid ? "overdue" : "skipped",
        amountMinor: 45_000n,
        transactionId: null,
      },
    ]);
    expect(result.committed).toEqual([{ currency: "EUR", amountMinor: paid ? 45_000n : 50_000n }]);
  },
);

test.each(
  [false, true].flatMap((reverseSeries) =>
    [false, true].flatMap((reversePayers) =>
      ["2026-09-10", "2026-09-09"].map((early) => ({ reverseSeries, reversePayers, early })),
    ),
  ),
)(
  "[control:B20-PAYMENT-TIE] payment on $early versus September 12 with reversed series $reverseSeries and payers $reversePayers",
  ({ reverseSeries, reversePayers, early }) => {
    const past = { ...largeLoan, day: 11, nextExpected: "2026-10-11" };
    const first = {
      ...past,
      id: reverseSeries ? highLoanId : lowLoanId,
      primaryAccountId: reversePayers ? highLoanId : lowLoanId,
    };
    const second = {
      ...past,
      id: reverseSeries ? lowLoanId : highLoanId,
      primaryAccountId: reversePayers ? lowLoanId : highLoanId,
    };
    const dueDate = "2026-09-11";
    const read = (occurrences: Occurrence[]) =>
      projectBills({
        ...september,
        asOf: "2026-09-15",
        accounts: [lowLoanId, midLoanId, highLoanId].map((accountId) => ({ ...payer, accountId })),
        series: [first, second],
        occurrences,
        schedules: [{ ...septemberSchedule, payingAccountId: midLoanId, dueDate }],
        memberPayments: [
          loanMember(first, early, "early"),
          loanMember(second, "2026-09-12", "late"),
        ],
      });
    const tie = early === "2026-09-10";
    const expected = {
      dueDate,
      seriesId: tie ? first.id : second.id,
      status: tie ? "paid" : "late",
      transactionId: tie ? "early" : "late",
    };
    const scheduled = read([]);
    const stored = read([{ ...targetBill, expectedMinor: 50_000n, expectedDate: dueDate }]);
    expect(scheduled.rows).toMatchObject([expected]);
    expect(stored.rows).toMatchObject([expected]);
    expect([scheduled.committed, stored.committed]).toEqual([[], []]);
  },
);

test.each(
  (["expected", "skipped", "paid"] as const).flatMap((status) =>
    [false, true].flatMap((open) => [false, true].map((mixed) => ({ status, open, mixed }))),
  ),
)(
  "[control:B20-PAYER-DATE] the $status bill keeps its payer with an open earlier loan $open and mixed payers $mixed",
  ({ status, open, mixed }) => {
    const dueDate = "2026-09-19";
    const first = { ...largeLoan, nextExpected: open ? "2026-09-10" : "2026-10-10" };
    const later = { ...largeLoan, id: "later", day: 19, nextExpected: "2026-10-19" };
    const result = projectBills({
      ...september,
      asOf: "2026-09-20",
      accounts: [payer, { ...payer, accountId: "other" }],
      series: [
        first,
        later,
        { ...later, id: "third", primaryAccountId: mixed ? "other" : payer.accountId },
      ],
      occurrences: [
        {
          ...targetBill,
          expectedDate: dueDate,
          expectedMinor: 50_000n,
          status,
          ...(status === "paid" && { transactionId: "paid", paymentDate: dueDate }),
        },
      ],
      schedules: [{ ...septemberSchedule, dueDate }],
    });
    const total = (open ? 50_000n : 0n) + (status === "expected" ? 50_000n : 0n);
    expect(result.committed).toEqual(total ? [{ currency: "EUR", amountMinor: total }] : []);
    expect(result.coverage.state).toBe("ready");
    expect(result.rows).toMatchObject([
      ...(open ? [{ seriesId: first.id, dueDate: "2026-09-10", status: "overdue" }] : []),
      {
        dueDate,
        occurrenceId: targetBill.id,
        payingAccountId: payer.accountId,
        status: status === "expected" ? "overdue" : status,
      },
    ]);
  },
);

test("[control:B20-PAID-DATES] an unpaid loan leaves both September payments on their dates", () => {
  const first = { ...largeLoan, day: 9, dayWindow: 2, nextExpected: "2026-10-09" };
  const second = { ...first, id: "second", day: 4, dayWindow: 6, nextExpected: "2026-10-04" };
  const unpaid = { ...largeLoan, id: "third", dayWindow: 0, nextExpected: "2026-10-10" };
  for (const series of [
    [first, second],
    [first, second, unpaid],
  ]) {
    const result = projectBills({
      ...september,
      series,
      accounts: [payer],
      occurrences: [],
      schedules: [septemberSchedule, { ...septemberSchedule, dueDate: "2026-09-07" }],
      memberPayments: [
        loanMember(first, "2026-09-09", "ninth"),
        loanMember(second, "2026-09-04", "fourth"),
      ],
    });
    expect(result.rows).toMatchObject([
      { dueDate: "2026-09-07", transactionId: "fourth", status: "paid" },
      { dueDate: "2026-09-10", transactionId: "ninth", status: "paid" },
    ]);
    expect(result.committed).toEqual([]);
  }
});

test("[control:B20-PAID-DISTANCE] an extra loan leaves the earlier schedule late and the later one overdue", () => {
  const paid = {
    ...largeLoan,
    id: "paid",
    primaryAccountId: "other",
    nextExpected: "2026-10-10",
    dayWindow: 10,
    membershipTolerancePct: 25,
  };
  const smaller = {
    ...largeLoan,
    expectedMinor: 45_000n,
    nextExpected: "2026-10-10",
    dayWindow: 6,
  };
  const extra = { ...paid, id: "extra", day: 12, nextExpected: "2026-10-12" };
  for (const series of [
    [paid, smaller],
    [extra, paid, smaller],
  ]) {
    const result = projectBills({
      ...september,
      asOf: "2026-09-20",
      series,
      accounts: [payer, { ...payer, accountId: "other" }],
      occurrences: [],
      schedules: ["2026-09-09", "2026-09-19"].map((dueDate) => ({
        ...septemberSchedule,
        amountMinor: 45_000n,
        dueDate,
      })),
      memberPayments: [loanMember(paid, "2026-09-12")],
    });
    expect(result.rows).toMatchObject([
      { dueDate: "2026-09-09", transactionId: payment.id, status: "late" },
      { dueDate: "2026-09-19", transactionId: null, status: "overdue" },
    ]);
    expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 45_000n }]);
  }
});

test("[control:B20-OPEN-DISTANCE] a nearby open loan keeps its schedule beside two older loans", () => {
  const paid = { ...largeLoan, day: 1, dayWindow: 10, nextExpected: "2026-10-01" };
  const current = { ...largeLoan, id: "open", day: 11, nextExpected: "2026-09-11" };
  const unpaid = { ...largeLoan, id: "extra", nextExpected: "2026-10-10" };
  const result = projectBills({
    ...september,
    asOf: "2026-09-20",
    accounts: [payer],
    occurrences: [],
    series: [paid, current, unpaid],
    schedules: [septemberSchedule],
    memberPayments: [loanMember(paid, "2026-09-01")],
  });
  expect(result.rows).toMatchObject([
    { dueDate: "2026-09-11", seriesId: current.id, transactionId: null, status: "overdue" },
  ]);
  expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 50_000n }]);
});

const eleventhLoan = { ...largeLoan, day: 11, dayWindow: 5, nextExpected: "2026-10-11" };
const sharedSeptemberBill = { ...targetBill, expectedDate: "2026-09-11", expectedMinor: 50_000n };

test.each([false, true])(
  "[control:B20-SHARED-RETRY] the second loan pays its own bill with a first payment %s",
  (joint) => {
    const first = eleventhLoan;
    const second = { ...first, id: "other", primaryAccountId: "other" };
    const result = projectBills({
      ...september,
      asOf: "2026-09-20",
      series: [first, second],
      accounts: [payer, { ...payer, accountId: "other" }],
      occurrences: [
        sharedSeptemberBill,
        { ...detachedBill, seriesId: second.id, expectedDate: "2026-09-13" },
      ],
      memberPayments: [
        ...(joint ? [loanMember(first, "2026-09-10", "first")] : []),
        loanMember(second, "2026-09-12", "second"),
      ],
    });
    expect(result.rows).toMatchObject([
      {
        occurrenceId: sharedSeptemberBill.id,
        status: joint ? "paid" : "late",
        transactionId: joint ? "first" : "second",
      },
      {
        occurrenceId: detachedBill.id,
        status: joint ? "paid" : "overdue",
        transactionId: joint ? "second" : null,
      },
    ]);
    expect(result.committed).toEqual(joint ? [] : [{ currency: "EUR", amountMinor: 50_000n }]);
  },
);

test.each(
  [false, true].flatMap((reverse) => ["payer", "amount", "both"].map((tie) => ({ reverse, tie }))),
)(
  "[control:B20-SHARED-CHOICE] a shared payment follows $tie with reversed loan IDs $reverse",
  ({ reverse, tie }) => {
    const first = { ...eleventhLoan, id: reverse ? highLoanId : lowLoanId };
    const second = { ...first, id: reverse ? lowLoanId : highLoanId, primaryAccountId: "other" };
    const dueDate = sharedSeptemberBill.expectedDate;
    const paid = (loan: CalendarSeries, amountMinor: bigint) => ({
      ...loanMember(loan, payment.effectiveDate),
      tolerancePct: 10,
      payments: [{ ...payment, id: loan.id, amountMinor }],
    });
    const result = projectBills({
      ...september,
      asOf: "2026-09-20",
      accounts: [payer, { ...payer, accountId: "other" }],
      series: [first, second],
      occurrences: [sharedSeptemberBill],
      schedules:
        tie === "amount"
          ? []
          : [{ ...septemberSchedule, dueDate, payingAccountId: second.primaryAccountId }],
      memberPayments: [
        paid(first, tie === "payer" ? -50_000n : -46_000n),
        paid(second, tie === "payer" ? -46_000n : -50_000n),
      ],
    });
    expect(result.rows).toMatchObject([
      {
        occurrenceId: sharedSeptemberBill.id,
        seriesId: second.id,
        transactionId: second.id,
        status: "paid",
      },
    ]);
    expect(result.committed).toEqual([]);
  },
);

test("[control:B20-ONE-PAYMENT] two copies of a payment beside a skip leave the next debit due", () => {
  const loan = { ...largeLoan, nextExpected: "2026-10-10", dayWindow: 10 };
  const read = (payments: (typeof payment)[]) =>
    projectBills({
      ...september,
      asOf: "2026-09-20",
      series: [loan],
      accounts: [payer],
      memberPayments: [{ ...loanMember(loan, payment.effectiveDate), payments }],
      occurrences: [
        { ...detachedBill, id: "skipped", status: "skipped", expectedDate: "2026-09-09" },
        { ...detachedBill, id: "open", expectedDate: "2026-09-15" },
      ],
    });
  const single = read([payment]);
  expect(single.rows).toMatchObject([
    { occurrenceId: "skipped", status: "skipped", transactionId: null },
    { occurrenceId: "open", status: "overdue", transactionId: null },
  ]);
  expect(single.committed).toEqual([{ currency: "EUR", amountMinor: 50_000n }]);
  expect(read([payment, { ...payment }])).toEqual(single);
});

test("[control:B20-PAID-PAYER] both payments count when one schedule has a different payer", () => {
  const first = { ...largeLoan, day: 14, dayWindow: 2, nextExpected: "2026-10-14" };
  const second = { ...first, id: "second", day: 12, dayWindow: 0, nextExpected: "2026-10-12" };
  const third = { ...second, id: "third" };
  const paid = { ...targetBill, expectedMinor: 50_000n, status: "paid" } as const;
  const result = projectBills({
    ...september,
    asOf: "2026-09-20",
    accounts: [payer, { ...payer, accountId: "other" }],
    series: [first, second, third],
    occurrences: [
      {
        ...paid,
        id: "own",
        seriesId: second.id,
        source: "series",
        expectedDate: "2026-09-02",
        transactionId: "early",
        paymentDate: "2026-09-02",
      },
      { ...paid, expectedDate: "2026-09-12", transactionId: "shared", paymentDate: "2026-09-12" },
    ],
    memberPayments: [loanMember(first, "2026-09-13")],
    schedules: [
      septemberSchedule,
      { ...septemberSchedule, dueDate: "2026-09-11", payingAccountId: "other" },
    ],
  });
  expect(result.committed).toEqual([]);
  expect(result.rows).toMatchObject([
    { status: "paid", transactionId: "early" },
    { dueDate: "2026-09-11", status: "late", transactionId: payment.id },
    { status: "paid", transactionId: "shared" },
  ]);
});

test("[control:B20-PAID-PATH] an unpaid loan leaves both payments available across schedules", () => {
  const first = { ...eleventhLoan, dayWindow: 9 };
  const second = { ...first, id: "second", day: 1, nextExpected: "2026-10-01" };
  const extra = { ...first, id: "extra", day: 12, dayWindow: 0, nextExpected: "2026-10-12" };
  const read = (series: CalendarSeries[]) =>
    projectBills({
      ...september,
      asOf: "2026-09-20",
      accounts: [payer],
      series,
      occurrences: [],
      schedules: [septemberSchedule, { ...septemberSchedule, dueDate: "2026-09-12" }],
      memberPayments: [
        loanMember(first, "2026-09-11", "eleventh"),
        loanMember(second, september.from, "first"),
      ],
    });
  const paid = read([first, second]);
  expect(paid.rows).toMatchObject([
    { dueDate: "2026-09-10", status: "paid", transactionId: "first" },
    { dueDate: "2026-09-12", status: "paid", transactionId: "eleventh" },
  ]);
  expect(paid.committed).toEqual([]);
  expect(read([first, second, extra])).toEqual(paid);
});

test("[control:B20-PAID-CYCLE] a payment on its own date leaves three September debits due", () => {
  const paid = { ...largeLoan, id: "paid", day: 1, dayWindow: 10, nextExpected: "2026-10-01" };
  const result = projectBills({
    ...september,
    asOf: "2026-09-20",
    accounts: [payer],
    series: [
      { ...largeLoan, id: "middle", day: 15, nextExpected: "2026-09-15" },
      { ...largeLoan, id: "past", nextExpected: "2026-10-10" },
      { ...largeLoan, day: 19, nextExpected: "2026-09-19" },
      paid,
    ],
    occurrences: [],
    schedules: [septemberSchedule, { ...septemberSchedule, dueDate: september.from }],
    memberPayments: [loanMember(paid, september.from)],
  });
  expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 150_000n }]);
  expect(result.rows).toMatchObject([
    { dueDate: september.from, status: "paid", transactionId: payment.id },
    { dueDate: "2026-09-10", status: "overdue" },
    { dueDate: "2026-09-15", status: "overdue" },
    { dueDate: "2026-09-19", status: "overdue" },
  ]);
});

test.each([false, true])(
  "[control:B20-OWNER-PAYER] a target bill keeps its loan details with reversed IDs %s",
  (reverse) => {
    const first = {
      ...largeLoan,
      id: reverse ? highLoanId : lowLoanId,
      day: 5,
      dayWindow: 6,
      nextExpected: "2026-10-05",
    };
    const second = {
      ...first,
      id: reverse ? lowLoanId : highLoanId,
      day: 16,
      nextExpected: "2026-10-16",
      name: "Second loan",
    };
    const expectedDate = "2026-09-13";
    const target = { ...targetBill, expectedDate, expectedMinor: 50_000n };
    const read = (occurrences: Occurrence[], schedules: ScheduleRow[]) =>
      projectBills({
        ...september,
        asOf: "2026-09-20",
        accounts: [payer],
        series: [first, second],
        occurrences,
        schedules,
      });
    const result = read(
      [{ ...detachedBill, seriesId: first.id, expectedDate, status: "skipped" }, target],
      [{ ...septemberSchedule, dueDate: "2026-09-12" }],
    );
    expect(result.coverage).toEqual({ state: "ready", reasons: [] });
    const expected = {
      occurrenceId: target.id,
      payingAccountId: payer.accountId,
      importance: second.importance,
      direction: second.direction,
      name: second.name,
      status: "overdue",
      projectedBalanceMinor: -49_500n,
    };
    expect(result.rows).toMatchObject([
      { status: "skipped", projectedBalanceMinor: 500n },
      expected,
    ]);
    expect(read([target], []).rows).toMatchObject([expected]);
    expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 50_000n }]);
  },
);

const otherEleventhLoan = { ...eleventhLoan, id: "other", primaryAccountId: "other" };
const sharedDate = sharedSeptemberBill.expectedDate;
const siblingAccounts = [payer, { ...payer, accountId: otherEleventhLoan.primaryAccountId }];

test.each(["skipped", "paid", "reopened"] as const)(
  "[control:B20-HELD-DATE] the second payment keeps the %s date after the first loan takes the shared bill",
  (state) => {
    const first = { ...eleventhLoan, memberTransactionIds: ["first"] };
    const second = otherEleventhLoan;
    const own = { ...detachedBill, seriesId: second.id, expectedDate: "2026-09-12" };
    const held: Occurrence =
      state === "skipped"
        ? { ...own, status: "skipped" }
        : {
            ...own,
            status: "paid",
            transactionId: "held",
            paymentDate: state === "paid" ? own.expectedDate : "2026-09-25",
          };
    const read = (linked: boolean, schedules: ScheduleRow[]) =>
      projectBills({
        ...september,
        asOf: "2026-09-20",
        accounts: siblingAccounts,
        series: [first, second],
        schedules,
        occurrences: [
          linked
            ? {
                ...sharedSeptemberBill,
                status: "paid",
                transactionId: "first",
                paymentDate: sharedDate,
              }
            : sharedSeptemberBill,
          held,
          { ...own, id: "later", expectedDate: "2026-09-15" },
        ],
        memberPayments: [
          loanMember(first, sharedDate, "first"),
          loanMember(second, sharedDate, "second"),
        ],
      });
    const shared = { ...septemberSchedule, dueDate: sharedDate };
    const middle = {
      ...septemberSchedule,
      dueDate: own.expectedDate,
      payingAccountId: second.primaryAccountId,
    };
    for (const schedules of [[shared], [shared, middle]]) {
      const expected = read(true, schedules);
      expect(expected.rows).toMatchObject([
        { transactionId: "first", status: "paid" },
        {
          transactionId: state === "paid" ? "held" : null,
          status: state === "reopened" ? "overdue" : state,
        },
        { transactionId: null, status: "overdue" },
      ]);
      expect(expected.committed).toEqual([
        { currency: "EUR", amountMinor: state === "reopened" ? 100_000n : 50_000n },
      ]);
      const actual = read(false, schedules);
      expect(actual.rows.slice(1)).toEqual(expected.rows.slice(1));
      expect(actual.committed).toEqual(expected.committed);
      expect(actual.rows[0]?.transactionId).toBe("first");
    }
  },
);

test.each(["monthly", "twice", "third"] as const)(
  "[control:B20-REMATCH] payments follow due dates after a shared bill settles with %s",
  (scenario) => {
    const monthly = scenario === "monthly";
    const rule = monthly ? {} : { cadence: "semi_monthly" as const, days: [11, 13] as const };
    const first = { ...eleventhLoan, ...rule, memberTransactionIds: ["first"] };
    const second = { ...otherEleventhLoan, ...rule };
    const third = { ...second, id: "third" };
    const shared = {
      ...sharedSeptemberBill,
      ...(monthly ? {} : { cadence: "semi_monthly" as const }),
    };
    const own = { ...detachedBill, seriesId: second.id };
    const firstDate = monthly ? sharedDate : "2026-09-10";
    const early = loanMember(second, "2026-09-12", "early");
    const read = (linked: boolean) =>
      projectBills({
        ...september,
        asOf: "2026-09-20",
        accounts: siblingAccounts,
        series: scenario === "third" ? [first, second, third] : [first, second],
        occurrences: [
          linked
            ? { ...shared, status: "paid", transactionId: "first", paymentDate: firstDate }
            : shared,
          { ...(monthly ? own : shared), id: "next", expectedDate: "2026-09-13" },
          ...(monthly ? [{ ...own, id: "later", expectedDate: "2026-09-18" }] : []),
        ],
        memberPayments: [
          loanMember(first, firstDate, "first"),
          monthly
            ? {
                ...early,
                payments: [
                  ...early.payments,
                  { ...payment, id: "later", effectiveDate: "2026-09-14" },
                ],
              }
            : early,
          ...(scenario === "third" ? [loanMember(third, "2026-09-15", "third")] : []),
        ],
      });
    const expected = read(true);
    expect(expected.rows.map((row) => row.transactionId)).toEqual(
      monthly ? ["first", "early", "later"] : ["first", "early"],
    );
    const actual = read(false);
    expect(actual.rows.slice(1)).toEqual(expected.rows.slice(1));
    expect(actual.rows.map((row) => row.status)).toEqual(
      monthly ? ["paid", "paid", "paid"] : ["paid", "paid"],
    );
    expect(actual.committed).toEqual([]);
  },
);

test.each([false, true])(
  "[control:B20-MERGED-ID] one canonical payment settles the matching loan with reversed IDs %s",
  (reverse) => {
    const smaller = {
      ...largeLoan,
      id: reverse ? highLoanId : lowLoanId,
      day: 9,
      dayWindow: 5,
      expectedMinor: 40_000n,
      membershipTolerancePct: 25,
      nextExpected: "2026-10-09",
      memberTransactionIds: [payment.id],
    };
    const exact = {
      ...largeLoan,
      id: reverse ? lowLoanId : highLoanId,
      dayWindow: 5,
      nextExpected: "2026-10-10",
      memberTransactionIds: [payment.id],
    };
    const result = projectBills({
      ...september,
      asOf: "2026-09-20",
      accounts: [payer],
      series: [smaller, exact],
      occurrences: [
        {
          ...detachedBill,
          id: "small",
          seriesId: smaller.id,
          expectedDate: "2026-09-09",
          expectedMinor: 40_000n,
        },
        { ...detachedBill, seriesId: exact.id },
      ],
      memberPayments: [
        { ...loanMember(smaller, payment.effectiveDate), tolerancePct: 25 },
        loanMember(exact, payment.effectiveDate),
      ],
    });
    expect(result.committed).toEqual([{ currency: "EUR", amountMinor: 40_000n }]);
    expect(result.rows).toMatchObject([
      { seriesId: smaller.id, status: "overdue", transactionId: null },
      { seriesId: exact.id, status: "paid", transactionId: payment.id },
    ]);
  },
);
