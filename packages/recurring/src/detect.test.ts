import { expect, test } from "bun:test";

import { amountMargin } from "./amounts";
import { detect, type HistoryRow, type MigrationHint, type SeriesEvent } from "./index";

function payment(id: string, bookedDate: string, amountMinor = -100n): HistoryRow {
  return {
    id,
    bookedDate,
    authorizedDate: null,
    amountMinor,
    spaceId: "s1",
    accountId: "a1",
    currency: "EUR",
    merchantId: "m1",
    nameKey: null,
    status: "posted",
    synthetic: false,
    leg: "unpaired",
    targetAccountId: null,
  };
}

test("[control:I8-REPLAY] effective dates and IDs determine the order even on replay", () => {
  const a = { ...payment("a", "2026-04-19"), authorizedDate: "2026-04-01" };
  const b = payment("b", "2026-04-08");
  const history = [b, a];
  const input = { asOf: "2026-04-08", history };
  const result = detect(input);
  expect(result).toMatchObject([
    {
      spaceId: "s1",
      currency: "EUR",
      direction: "outflow",
      identity: { kind: "merchant", merchantId: "m1" },
      memberIds: ["a", "b"],
      gaps: [7],
      cadence: "weekly",
      status: "early_detection",
      primaryAccountId: "a1",
      lastSeen: "2026-04-08",
      corroborated: false,
    },
  ]);
  expect(detect({ ...input, history: [a, b, b, a] })).toEqual(result);
  expect(history).toEqual([b, a]);
});

const asOf = "2026-04-30";
const weekly = [payment("a", "2026-04-16"), payment("b", "2026-04-23"), payment("c", "2026-04-30")];

test("[control:I8-EVIDENCE] count only posted canonical evidence through asOf", () => {
  const row = payment("ignored", "2026-04-16");
  const noise: HistoryRow[] = [
    { ...row, status: "pending" },
    { ...row, status: "needs_review" },
    { ...row, status: "excluded" },
    { ...row, held: true },
    { ...row, removedAt: "2026-04-16" },
    { ...row, mergedIntoId: "a" },
    { ...row, supersededById: "b" },
    { ...row, synthetic: true },
    { ...row, amountMinor: null },
    { ...row, amountMinor: 0n },
    { ...row, bookedDate: null },
    { ...row, bookedDate: "2026-02-29" },
    { ...row, bookedDate: "2026-05-01" },
    { ...row, merchantId: null, nameKey: "   " },
  ];
  const history = [...noise.map((r, i) => ({ ...r, id: String(i) })), ...weekly];
  expect(detect({ asOf, history })).toMatchObject([{ memberIds: ["a", "b", "c"], gaps: [7, 7] }]);
  expect(detect({ asOf, history: [row, row] })).toEqual([]);
  expect(detect({ asOf: "invalid", history: weekly })).toEqual([]);
});

test("[control:I8-GROUP] Space, currency, sign and normalised name separate equal amounts", () => {
  const history = weekly.flatMap((row) => [
    row,
    { ...row, spaceId: "s2" },
    { ...row, id: "f" + row.id, currency: "CHF" },
    { ...row, id: "i" + row.id, amountMinor: 100n },
    {
      ...row,
      id: "n" + row.id,
      merchantId: null,
      nameKey: row.id === "a" ? "  MÉRCHANT   1 " : "merchant 1",
    },
  ]);
  const result = detect({ asOf, history });
  expect(result).toMatchObject([
    { spaceId: "s1", memberIds: ["a", "b", "c"] },
    { spaceId: "s2", memberIds: ["a", "b", "c"] },
    { currency: "CHF", memberIds: ["fa", "fb", "fc"] },
    { direction: "inflow", memberIds: ["ia", "ib", "ic"] },
    { identity: { kind: "name", nameKey: "merchant 1" }, memberIds: ["na", "nb", "nc"] },
  ]);
  expect(detect({ asOf, history: [...history].reverse() })).toEqual(result);
});

function debit(row: HistoryRow, targetAccountId: string): HistoryRow {
  return { ...row, leg: "debit", targetAccountId, merchantId: null };
}

const monthly = [
  payment("a", "2026-02-28"),
  payment("b", "2026-03-31"),
  payment("c", "2026-04-30"),
];

test("[control:I8-TARGET] a Transfer contributes only its debit and follows its target across payers", () => {
  const history = monthly.flatMap(
    (row) =>
      [
        debit({ ...row, accountId: row.id === "c" ? "new" : "old" }, "loan"),
        { ...debit(row, "card"), id: "card-" + row.id, merchantId: "m1" },
        { ...row, leg: "credit", targetAccountId: null, id: "credit-" + row.id, amountMinor: 100n },
      ] satisfies HistoryRow[],
  );
  const result = detect({ asOf, history });
  expect(result).toMatchObject([
    {
      identity: { kind: "target", targetAccountId: "loan" },
      primaryAccountId: "new",
      memberIds: ["a", "b", "c"],
    },
    {
      identity: { kind: "target", targetAccountId: "card" },
      memberIds: ["card-a", "card-b", "card-c"],
    },
  ]);
  expect(detect({ asOf, history: [...history, ...history].reverse() })).toEqual(result);
});

test.each([
  ["a1", "a1"],
  [" a1", "a1 "],
])(
  "[control:I8-SELF] a debit from %s to the same Account %s gives no series",
  (accountId, target) => {
    const history = monthly.map((row) => debit({ ...row, accountId }, target));
    expect(detect({ asOf, history })).toEqual([]);
  },
);

test.each(["id", "spaceId", "accountId"])("[control:I8-REQUIRED] ignore a blank %s", (field) => {
  const invalid = weekly.map((row) => ({ ...row, [field]: "   " }));
  expect(detect({ asOf, history: [payment("valid", "2026-04-09"), ...invalid] })).toEqual([]);
});

test("[control:I8-NAME] a blank Merchant ID leaves the normalised name available", () => {
  const history = weekly.map((row) => ({ ...row, merchantId: "   ", nameKey: "  MÉRCHANT   1 " }));
  expect(detect({ asOf, history })).toMatchObject([
    { identity: { kind: "name", nameKey: "merchant 1" }, memberIds: ["a", "b", "c"] },
  ]);
});

test("[control:I8-DESTINATION] a blank target cannot identify a Transfer", () => {
  const history = monthly.map((row) => debit(row, "   "));
  expect(detect({ asOf, history })).toEqual([]);
});

test("[control:I8-TRIM] trim IDs before grouping, replay and the Space detection check", () => {
  const history = weekly.map((row) => ({
    ...row,
    id: ` ${row.id} `,
    spaceId: " s1 ",
    accountId: " a1 ",
    merchantId: " m1 ",
  }));
  const result = detect({ asOf, history: weekly });
  expect(detect({ asOf, history })).toEqual(result);
  expect(detect({ asOf, history: [...weekly, ...history] })).toEqual(result);
  expect(detect({ asOf, history, detection: new Map([["s1", "off"]]) })).toEqual([]);
});

test("[control:I8-TRIM-TARGET] a padded target ID identifies the same Account", () => {
  const history = monthly.map((row) => debit(row, row.id === "b" ? "loan" : " loan "));
  expect(detect({ asOf, history })).toMatchObject([
    { identity: { kind: "target", targetAccountId: "loan" }, memberIds: ["a", "b", "c"] },
  ]);
});

test.each([125n, 75n])("[control:I8-AMOUNT] a move to %s stays within 25 percent", (amount) => {
  const history = [payment("a", "2026-04-01"), payment("b", "2026-04-08", -amount)];
  expect(detect({ asOf, history })).toMatchObject([{ memberIds: ["a", "b"] }]);
});

test("[control:I8-SPLIT] split at one minor unit over 25 percent before computing gaps", () => {
  const large = 10000000000000000n;
  const history = [
    payment("a", "2026-04-01", -large),
    payment("b", "2026-04-02", -12500000000000001n),
    payment("c", "2026-04-08", -large),
    payment("d", "2026-04-16", -12500000000000001n),
  ];
  expect(detect({ asOf, history })).toMatchObject([
    { memberIds: ["a", "c"], gaps: [7] },
    { memberIds: ["b", "d"], gaps: [14] },
  ]);
});

function dated(...dates: string[]) {
  return dates.map((date, i) => payment(String(i), date));
}

test.each([
  ["2025-01-06", "weekly"],
  ["2025-01-10", "weekly"],
  ["2025-01-11", "irregular"],
  ["2025-01-12", "biweekly"],
  ["2025-01-18", "biweekly"],
  ["2025-01-19", "irregular"],
  ["2025-01-27", "irregular"],
  ["2025-01-28", "monthly"],
  ["2025-02-05", "monthly"],
  ["2025-02-06", "irregular"],
  ["2025-03-25", "quarterly"],
  ["2025-04-08", "quarterly"],
  ["2025-04-09", "irregular"],
  ["2025-12-18", "annual"],
  ["2026-01-15", "annual"],
  ["2026-01-16", "irregular"],
])("[control:I8-GAPS] from 1 January to %s is %s", (date, cadence) => {
  expect(detect({ history: dated("2025-01-01", date), asOf: date })).toMatchObject([{ cadence }]);
});

test("[control:I8-MAJORITY] a majority tolerates one missed week and a tie stays irregular", () => {
  const history = dated("2026-04-01", "2026-04-08", "2026-04-22", "2026-04-29");
  expect(detect({ asOf, history })).toMatchObject([{ cadence: "weekly", gaps: [7, 14, 7] }]);
  expect(detect({ asOf, history: history.slice(0, 3) })).toMatchObject([{ cadence: "irregular" }]);
});

test("[control:I8-CALENDAR] two calendar slots differ from a fortnight across short months", () => {
  const input = { asOf: "2024-03-31" };
  const history = dated(
    "2024-01-15",
    "2024-01-31",
    "2024-02-15",
    "2024-02-29",
    "2024-03-15",
    "2024-03-31",
  );
  expect(detect({ ...input, history })).toMatchObject([
    { cadence: "semi_monthly", gaps: [16, 15, 14, 15, 16] },
  ]);
  expect(
    detect({ ...input, history: dated("2024-01-31", "2024-02-14", "2024-02-28", "2024-03-13") }),
  ).toMatchObject([{ cadence: "biweekly" }]);
  expect(
    detect({ ...input, history: dated("2024-01-31", "2024-02-29", "2024-03-31") }),
  ).toMatchObject([{ cadence: "monthly", gaps: [29, 31] }]);
  expect(detect({ asOf, history: monthly })).toMatchObject([
    { cadence: "monthly", gaps: [31, 30] },
  ]);
});

test.each([
  ["2026-03-26", "monthly"],
  ["2026-04-04", "irregular"],
  ["2026-05-21", "quarterly"],
  ["2026-05-31", "quarterly"],
])("[control:I8-FEBRUARY] from 28 February to %s is %s", (date, cadence) => {
  expect(detect({ asOf: date, history: dated("2026-02-28", date) })).toMatchObject([{ cadence }]);
});

for (const dates of [
  ["2026-04-15", "2026-04-30", "2026-05-15", "2026-05-30"],
  ["2026-01-15", "2026-01-30", "2026-02-15", "2026-02-28", "2026-03-15", "2026-03-30"],
  ["2026-01-14", "2026-01-28", "2026-02-14", "2026-02-28", "2026-03-14", "2026-03-28"],
  ["2026-01-15", "2026-01-31", "2026-02-15", "2026-02-28", "2026-03-15", "2026-03-31"],
]) {
  test(`[control:I8-CLAMP] preserve the slots ${dates[0]} and ${dates[1]} across a short month`, () => {
    expect(detect({ asOf: "2026-05-30", history: dated(...dates) })).toMatchObject([
      { cadence: "semi_monthly" },
    ]);
  });
}

for (const { dates, next } of [
  {
    dates: ["2026-01-15", "2026-01-31", "2026-02-15", "2026-02-28", "2026-03-15"],
    next: "2026-03-31",
  },
  {
    dates: ["2024-01-15", "2024-01-31", "2024-02-15", "2024-02-29", "2024-03-15"],
    next: "2024-03-31",
  },
  {
    dates: ["2026-01-15", "2026-01-28", "2026-02-15", "2026-02-28", "2026-03-15"],
    next: "2026-03-28",
  },
  {
    dates: ["2026-04-15", "2026-04-30", "2026-05-15", "2026-05-30", "2026-06-15"],
    next: "2026-06-30",
  },
  {
    dates: ["2026-01-15", "2026-01-30", "2026-02-15", "2026-02-28", "2026-03-15"],
    next: "2026-03-30",
  },
]) {
  test(`[control:I8-SEMIMONTHLY] retain both payment days through ${next}`, () => {
    const history = dated(...dates);
    const result = detect({ history, asOf: next });
    expect(result).toMatchObject([
      { cadence: "semi_monthly", nextExpected: next, matchRule: { dayWindow: 3 } },
    ]);
    expect(detect({ history: [...history].reverse(), asOf: next })).toEqual(result);
  });
}

test("[control:I8-SEMIMONTHLY-WINDOW] a payment on 1 April meets the 31 March deadline", () => {
  const history = dated(
    "2026-01-15",
    "2026-01-31",
    "2026-02-15",
    "2026-02-28",
    "2026-03-15",
    "2026-04-01",
  );
  const [series] = detect({ history, asOf: "2026-04-01" });
  expect(series?.events.map((event) => event.kind)).toEqual(["matured"]);
  expect(series?.nextExpected).toBe("2026-04-15");
});

test("[control:I8-YEAR] clamp January to February and accept the leap day next year", () => {
  const history = dated("2025-01-31", "2025-02-28", "2025-03-31");
  expect(detect({ asOf: "2025-03-31", history })).toMatchObject([
    { cadence: "monthly", gaps: [28, 31] },
  ]);
  expect(detect({ asOf: "2024-02-29", history: dated("2023-02-28", "2024-02-29") })).toMatchObject([
    { cadence: "annual", status: "mature" },
  ]);
});

test("[control:I8-PERIOD] measure the half period in the month of the due date", () => {
  const history = dated("2025-11-28", "2025-12-28", "2026-01-28");
  expect(detect({ asOf: "2026-03-14", history })[0]?.status).toBe("mature");
  expect(detect({ asOf: "2026-03-15", history })[0]?.status).toBe("tombstoned");
  const paid = [...history, payment("3", "2026-02-28")];
  expect(detect({ asOf: "2026-04-12", history: paid })[0]?.status).toBe("mature");
  expect(detect({ asOf: "2026-04-13", history: paid })[0]?.status).toBe("tombstoned");
});

test("[control:I8-MISS] the first and fifteenth survive a missed March payment", () => {
  const history = dated(
    "2026-01-01",
    "2026-01-15",
    "2026-02-01",
    "2026-02-15",
    "2026-03-01",
    "2026-04-01",
    "2026-04-15",
    "2026-05-01",
    "2026-05-15",
    "2026-06-01",
    "2026-06-15",
  );
  expect(detect({ asOf: "2026-06-15", history })).toMatchObject([
    { cadence: "semi_monthly", gaps: [14, 17, 14, 14, 31, 14, 16, 14, 17, 14] },
  ]);
});

test("[control:I8-SHIFT] a Sunday payment can arrive on Monday", () => {
  const history = dated(
    "2026-01-01",
    "2026-01-15",
    "2026-02-01",
    "2026-02-16",
    "2026-03-01",
    "2026-03-15",
    "2026-04-01",
  );
  for (const rows of [history, history.slice(0, 5)]) {
    expect(detect({ asOf, history: rows })).toMatchObject([{ cadence: "semi_monthly" }]);
  }
});

test("[control:I8-ROLLOVER] one day of variation can cross a month boundary in either direction", () => {
  for (const history of [
    dated("2026-01-01", "2026-01-15", "2026-01-30", "2026-02-15"),
    dated("2025-12-31", "2026-01-15", "2026-02-01"),
    dated("2025-12-31", "2026-01-16", "2026-02-02"),
  ]) {
    expect(detect({ asOf, history })).toMatchObject([{ cadence: "semi_monthly" }]);
  }
});

function expectBiweekly(dates: string[]) {
  const last = dates.at(-1);
  if (!last) throw new Error("missing payment dates");
  const series = detect({ asOf: last, history: dated(...dates) });
  expect(series, dates.join(", ")).toMatchObject([{ cadence: "biweekly" }]);
}

for (const dates of [
  ["2026-01-01", "2026-01-15", "2026-01-30"],
  ["2026-01-01", "2026-01-15", "2026-01-30", "2026-02-26"],
  ["2026-01-01", "2026-01-15", "2026-01-29", "2026-02-12", "2026-02-27", "2026-03-12"],
  ["2026-04-03", "2026-04-17", "2026-05-01", "2026-05-16", "2026-05-29", "2026-06-12"],
  [
    "2026-02-09",
    "2026-02-23",
    "2026-03-09",
    "2026-03-23",
    "2026-04-07",
    "2026-04-20",
    "2026-05-05",
    "2026-05-18",
  ],
]) {
  test(`[control:I8-JITTER] ${dates.length} payments from ${dates[0]} stay biweekly after a shift`, () => {
    expectBiweekly(dates);
  });
}

test.each([3, 4, 5, 6, 7, 8, 10])(
  "[control:I8-GRID] %i biweekly payments from any start in 2025 allow a one-day shift",
  (length) => {
    const date = (day: number) => new Date(Date.UTC(2025, 0, day)).toISOString().slice(0, 10);
    for (let start = 1; start <= 365; start++) {
      const dates = Array.from({ length }, (_, i) => date(start + 14 * i));
      expectBiweekly(dates);
      for (let i = 0; i < length; i++) {
        for (const shift of [-1, 1]) {
          const shifted = [...dates];
          shifted[i] = date(start + 14 * i + shift);
          expectBiweekly(shifted);
        }
      }
    }
  },
);

test("[control:I8-FORTNIGHT] exact fortnights stay biweekly across six months", () => {
  const history = dated(
    "2026-01-01",
    "2026-01-15",
    "2026-01-29",
    "2026-02-12",
    "2026-02-26",
    "2026-03-12",
    "2026-03-26",
    "2026-04-09",
    "2026-04-23",
    "2026-05-07",
    "2026-05-21",
    "2026-06-04",
    "2026-06-18",
  );
  expect(detect({ asOf: "2026-06-18", history })).toMatchObject([{ cadence: "biweekly" }]);
});

test("[control:I8-PAIR] a pair that fits only half of the gaps cannot set the cadence", () => {
  const history = dated("2026-01-01", "2026-01-15", "2026-02-01", "2026-02-12", "2026-02-23");
  expect(detect({ asOf, history })).toMatchObject([
    { cadence: "biweekly", gaps: [14, 17, 11, 11] },
  ]);
});

test("[control:I8-STATUS] annual needs two, other cadences need three, exactly 1.5 periods stays active", () => {
  const history = dated("2024-02-29", "2025-02-28");
  expect(detect({ asOf: "2025-03-01", history })).toMatchObject([
    { cadence: "annual", status: "mature" },
  ]);
  const biweekly = dated("2026-03-26", "2026-04-09");
  expect(detect({ asOf, history: biweekly })).toMatchObject([{ status: "early_detection" }]);
  expect(detect({ asOf: "2026-05-01", history: biweekly })).toMatchObject([
    { status: "tombstoned" },
  ]);
  const dates = dated("2026-02-01", "2026-03-01", "2026-04-01");
  expect(detect({ asOf: "2026-05-16", history: dates })).toMatchObject([{ status: "mature" }]);
  expect(detect({ asOf: "2026-05-17", history: dates })).toMatchObject([{ status: "tombstoned" }]);
  expect(detect({ asOf: "2026-05-11", history: weekly })).toMatchObject([{ status: "tombstoned" }]);
});

test("[control:I8-HINT] hints can only corroborate the observed cadence and target", () => {
  const history = monthly.slice(0, 2).map((row) => debit(row, "loan"));
  const hint = {
    spaceId: "s1",
    currency: "EUR",
    targetAccountId: "loan",
    source: "PaymentPlan",
    cadence: "monthly",
  } satisfies MigrationHint;
  const input = { asOf: "2026-03-31", history, hints: [hint, hint] };
  expect(detect({ ...input, history: [] })).toEqual([]);
  expect(detect({ ...input, history: history.slice(1) })).toEqual([]);
  const result = detect(input);
  expect(result).toMatchObject([
    { memberIds: ["a", "b"], cadence: "monthly", status: "early_detection", corroborated: true },
  ]);
  const first = result[0];
  if (!first) throw new Error("missing target");
  expect(detect({ ...input, hints: [{ ...hint, source: "scheduled_payment" }] })).toEqual(result);
  expect(
    detect({
      ...input,
      hints: [
        { ...hint, spaceId: "s2" },
        { ...hint, currency: "CHF" },
        { ...hint, targetAccountId: "card" },
        { ...hint, cadence: "weekly" },
      ],
    }),
  ).toEqual([{ ...first, corroborated: false }]);
  expect(detect({ ...input, detection: new Map([["s1", "off"]]) })).toEqual([]);
  const later = {
    ...input,
    asOf: "2026-09-30",
    history: [...history, debit({ ...payment("c", "2026-04-30"), accountId: "new" }, "loan")],
  };
  expect(detect({ ...later, decisions: new Map([[first.key, "dismissed"]]) })).toEqual([]);
  expect(detect({ ...later, decisions: new Map([[first.key, "muted"]]) })).toMatchObject([
    { status: "muted", memberIds: ["a", "b", "c"] },
  ]);
});

test("[control:I8-TIE] equal dates sort by ID and a lone short gap does not imply two monthly slots", () => {
  const tied = [payment("b", "2026-03-31"), payment("a", "2026-03-31"), payment("c", "2026-04-30")];
  expect(detect({ asOf, history: tied })).toMatchObject([
    { memberIds: ["a", "b", "c"], gaps: [0, 30], cadence: "irregular" },
  ]);
  expect(detect({ asOf, history: dated("2026-03-01", "2026-03-02", "2026-04-01") })).toMatchObject([
    { cadence: "irregular" },
  ]);
});

test("[control:I8-CLOSEST] overlapping price windows choose the nearest payment, then the oldest cluster", () => {
  const history = [
    payment("a", "2026-02-01", -100n),
    payment("b", "2026-02-01", -140n),
    payment("c", "2026-03-01", -120n),
    payment("d", "2026-03-01", -135n),
  ];
  const result = detect({ asOf, history });
  expect(result).toMatchObject([{ memberIds: ["a", "c"] }, { memberIds: ["b", "d"] }]);
  expect(detect({ asOf, history: [...history].reverse() })).toEqual(result);
});

test("[control:I8-PRICE] keep the boundary payment and compare with the previous expectation", () => {
  const base = 10000000000000000n;
  for (const amount of [(base * 3n) / 4n, (base * 5n) / 4n]) {
    const history = [payment("a", "2026-04-01", -base), payment("b", "2026-04-08", -amount)];
    expect(detect({ asOf: "2026-04-08", history })).toMatchObject([
      {
        memberIds: ["a", "b"],
        membershipTolerancePct: 25,
        expectedTolerancePct: 2,
        expectedMinor: amount,
        events: [
          {
            kind: "amount_changed",
            at: "2026-04-08",
            payload: { transactionId: "b", from: base, to: amount },
          },
        ],
      },
    ]);
  }
});

test("[control:I8-CV] learn each price from earlier samples only, with exact integer boundaries", () => {
  const scale = 10000000000000000n;
  const fixed = (delta: bigint) => [
    payment("a", "2026-04-01", -scale),
    payment("b", "2026-04-08", -scale - delta),
  ];
  const two = scale / 50n;
  for (const sign of [-1n, 1n]) {
    expect(detect({ asOf: "2026-04-08", history: fixed(sign * two) })[0]?.events).toEqual([]);
    expect(
      detect({ asOf: "2026-04-08", history: fixed(sign * (two + 1n)) })[0]?.events,
    ).toMatchObject([{ kind: "amount_changed" }]);
  }
  const history = [
    payment("a", "2026-04-01", -90n),
    payment("b", "2026-04-08"),
    payment("c", "2026-04-15", -110n),
  ];
  const series = detect({ asOf: "2026-04-15", history })[0];
  expect(series?.expectedTolerancePct).toBe(9);
  expect(series?.events.filter((e) => e.kind === "amount_changed")).toHaveLength(2);
  for (const amount of [119n, 120n]) {
    const changed = detect({
      asOf: "2026-04-22",
      history: [...history, payment("d", "2026-04-22", -amount)],
    })[0];
    expect(changed?.events.filter((e) => e.kind === "amount_changed")).toHaveLength(
      amount === 119n ? 2 : 3,
    );
  }
});

test("[control:I8-VARIABLE] apply the variable seed to payments and income without widening membership", () => {
  for (const sign of [-1n, 1n]) {
    const history = [100n, 125n, 100n, 141n, 141n].map((amount, i) => ({
      ...payment(String(i), "2026-0" + (i + 3) + "-01", sign * amount),
      variableAmount: true,
    }));
    expect(detect({ asOf: "2026-04-01", history })).toMatchObject([
      { expectedTolerancePct: 40, events: [{ kind: "amount_changed" }] },
    ]);
    expect(detect({ asOf: "2026-07-01", history })).toMatchObject([
      { memberIds: ["0", "1", "2"], expectedTolerancePct: 11 },
      { memberIds: ["3", "4"], expectedTolerancePct: 40 },
    ]);
  }
});

for (const { pattern, amounts, maximum } of [
  { pattern: "swing", amounts: [-10000n, -18000n, -17500n, -9500n], maximum: 22500n },
  { pattern: "ramp", amounts: [-8000n, -11000n, -15000n, -21000n], maximum: 26250n },
  {
    pattern: "curve",
    amounts: [-8000n, -8500n, -11500n, -16000n, -21000n, -22000n],
    maximum: 27500n,
  },
]) {
  test(`[control:I8-SEASON] a seasonal ${pattern} keeps every bill without a price alert`, () => {
    const history = amounts.map((amount, i) => ({
      ...payment(String(i), `2026-0${i + 1}-01`, amount),
      amountAgnostic: true,
    }));
    const result = detect({ history, asOf: `2026-0${amounts.length}-01` });
    expect(result.map((series) => series.memberIds)).toEqual([history.map((row) => row.id)]);
    expect(result[0]).toMatchObject({
      status: "mature",
      matchRule: { amountMinMinor: 0n, amountMaxMinor: maximum },
      events: [{ kind: "matured" }],
    });
  });
}

test("[control:I8-BOUNDARY] fixed and variable payments and income share the exact 25 percent boundary", () => {
  for (const sign of [-1n, 1n]) {
    for (const variableAmount of [true, false]) {
      const pair = (amount: bigint) =>
        detect({
          asOf: "2026-04-01",
          history: [100n, amount].map((value, i) => ({
            ...payment(String(i), `2026-0${i + 3}-01`, sign * value),
            variableAmount,
          })),
        });
      for (const amount of [75n, 125n]) {
        expect(pair(amount)[0]?.events.map((e) => e.kind)).toEqual(["amount_changed"]);
      }
      expect(pair(74n)).toEqual([]);
      expect(pair(126n)).toEqual([]);
      if (variableAmount) expect(pair(124n)[0]?.events).toEqual([]);
    }
  }
});

test("[control:I8-UTILITY] a Category can suppress price alerts without suppressing payer changes", () => {
  const history = [100n, 125n, 100n, 124n].map((amount, i) => ({
    ...payment(String(i), "2026-0" + (i + 1) + "-01", -amount),
    amountAgnostic: true,
    accountId: i < 2 ? "old" : "new",
  }));
  const input = { asOf: "2026-04-01", history };
  const result = detect(input);
  expect(result).toMatchObject([
    {
      expectedTolerancePct: 40,
      amountAgnostic: true,
      memberIds: ["0", "1", "2", "3"],
      events: [
        {
          kind: "account_changed",
          at: "2026-03-01",
          payload: { transactionId: "2", from: "old", to: "new" },
        },
        { kind: "matured", at: "2026-03-01", payload: { transactionId: "2", count: 3 } },
      ],
    },
  ]);
  expect(detect({ ...input, history: [...history, ...history].reverse() })).toEqual(result);
});

test("[control:I8-RULE] keep the target distinct from the payer and round the bounds inwards", () => {
  const history = weekly.map((row) =>
    debit({ ...row, amountMinor: -101n, accountId: row.id === "c" ? "a2" : "a1" }, "loan"),
  );
  const [series] = detect({ asOf, history });
  expect(series?.matchRule).toEqual({
    targetAccountId: "loan",
    accountId: "a2",
    amountMinMinor: 76n,
    amountMaxMinor: 126n,
    dayWindow: 2,
  });
  expect(series?.events).toMatchObject([{ kind: "account_changed" }, { kind: "matured" }]);
  expect(
    detect({ asOf, history: weekly.map((row) => ({ ...row, nameKey: " MÁRKET " })) })[0]?.matchRule,
  ).toEqual({
    nameKey: "market",
    accountId: "a1",
    amountMinMinor: 75n,
    amountMaxMinor: 125n,
    dayWindow: 2,
  });
  expect(detect({ asOf, history: weekly })[0]?.matchRule.nameKey).toBe("merchant:m1");
});

test("[control:I8-DATES] miss after the window, end after 1.5 periods, resume once on payment", () => {
  const history = dated("2026-02-01", "2026-03-01", "2026-04-01", "2026-06-01");
  const through = (date: string) => detect({ asOf: date, history })[0];
  const matured: SeriesEvent = {
    kind: "matured",
    at: "2026-04-01",
    payload: { transactionId: "2", count: 3 },
  };
  const missed: SeriesEvent = {
    kind: "missed",
    at: "2026-05-06",
    payload: { expectedDate: "2026-05-01", missedBy: 5 },
  };
  const tombstoned: SeriesEvent = {
    kind: "tombstoned",
    at: "2026-05-17",
    payload: { expectedDate: "2026-05-01", missedBy: 16 },
  };
  expect(through("2026-05-05")?.events).toEqual([matured]);
  expect(through("2026-05-06")?.events).toEqual([matured, missed]);
  expect(through("2026-05-16")).toMatchObject({
    nextExpected: "2026-05-01",
    status: "mature",
    events: [matured, missed],
  });
  const ended = through("2026-05-17");
  expect(ended).toMatchObject({ status: "tombstoned", events: [matured, missed, tombstoned] });
  expect(through("2026-05-31")).toEqual(ended);
  expect(through("2026-06-01")).toMatchObject({
    status: "mature",
    nextExpected: "2026-07-01",
    events: [
      matured,
      missed,
      tombstoned,
      {
        kind: "resumed",
        at: "2026-06-01",
        payload: { transactionId: "3", expectedDate: "2026-05-01" },
      },
    ],
  });
  if (!ended) throw new Error("missing series");
  expect(
    detect({ asOf: "2026-05-31", history, decisions: new Map([[ended.key, "muted"]]) }),
  ).toMatchObject([{ status: "muted", events: [matured] }]);
});

test("[control:I8-MONTHS] an April start skips two months and keeps the April due date after replay", () => {
  for (const cadenceHint of [
    { every: "month", count: 10, starts: "04" },
    { months: ["01", "04", "05", "06", "07", "08", "09", "10", "11", "12"] },
  ] satisfies NonNullable<HistoryRow["cadenceHint"]>[]) {
    const history = dated("2025-12-01", "2026-01-01", "2026-04-01").map((row) => ({
      ...row,
      cadenceHint,
    }));
    for (const date of ["2026-01-01", "2026-02-28", "2026-03-31"]) {
      expect(detect({ asOf: date, history })).toMatchObject([
        { nextExpected: "2026-04-01", status: "early_detection", events: [] },
      ]);
    }
    expect(detect({ asOf: "2026-04-06", history: history.slice(0, 2) })).toMatchObject([
      {
        events: [{ kind: "missed", at: "2026-04-06", payload: { expectedDate: "2026-04-01" } }],
      },
    ]);
    expect(detect({ asOf: "2026-04-01", history })).toMatchObject([
      {
        cadence: "monthly",
        nextExpected: "2026-05-01",
        events: [{ kind: "matured" }],
      },
    ]);
  }
});

test("[control:I8-ONCE] annual maturity survives a later change in cadence", () => {
  const history = dated("2025-01-01", "2026-01-01", "2026-02-01");
  const result = detect({ asOf: "2026-02-01", history });
  expect(result[0]?.events).toEqual([
    { kind: "matured", at: "2026-01-01", payload: { transactionId: "1", count: 2 } },
  ]);
  expect(result[0]?.nextExpected).toBeNull();
});

test("[control:I8-LATE] a late payment can resume before a tombstone", () => {
  const history = dated("2026-04-01", "2026-04-08", "2026-04-15", "2026-04-25");
  expect(detect({ asOf: "2026-04-25", history })[0]?.events.map((e) => e.kind)).toEqual([
    "matured",
    "missed",
    "resumed",
  ]);
});

test("[control:I8-SEEDS] round the variable and fixed margins in minor units before membership", () => {
  const base = 10000000000000000n;
  for (const variableAmount of [true, false]) {
    const history = weekly
      .slice(0, 2)
      .map((row) => ({ ...row, amountMinor: base, variableAmount }));
    const [series] = detect({ asOf: "2026-04-23", history });
    if (!series) throw new Error("missing income");
    const pct = series.expectedTolerancePct;
    const margin = variableAmount ? 4000000000000000n : 200000000000000n;
    expect(amountMargin(base, pct)).toBe(margin);
    expect(amountMargin(base - 1n, pct)).toBe(margin - 1n);
    expect(amountMargin(base + 1n, pct)).toBe(margin);
  }
});

test("[control:I8-ORDER] conflicting repeated IDs have a stable Category and name", () => {
  const duplicate = weekly.map(
    (row) =>
      ({
        ...row,
        amountAgnostic: true,
        nameKey: "changed",
        variableAmount: true,
        cadenceHint: { every: "month", count: 10, starts: "04" },
      }) satisfies HistoryRow,
  );
  const history = [...weekly, ...duplicate];
  expect(detect({ asOf, history })).toEqual(detect({ asOf, history: [...history].reverse() }));
});

test("[control:I8-SLOTS] a Category bounds the month without moving an earlier weekly slot", () => {
  const history = dated("2026-01-01", "2026-01-08").map(
    (row) =>
      ({ ...row, cadenceHint: { every: "month", count: 10, starts: "04" } }) satisfies HistoryRow,
  );
  expect(detect({ asOf: "2026-01-08", history })[0]?.nextExpected).toBe("2026-01-15");
  const later = history.map((row) => ({
    ...row,
    bookedDate: row.id === "0" ? "2026-01-22" : "2026-01-29",
  }));
  expect(detect({ asOf: "2026-03-31", history: later })).toMatchObject([
    { nextExpected: "2026-04-02", events: [] },
  ]);
});

test("[control:I8-PAUSE] a semi-monthly series respects the same skipped months", () => {
  const history = dated("2025-12-01", "2025-12-15", "2026-01-01", "2026-01-15").map(
    (row) =>
      ({ ...row, cadenceHint: { every: "month", count: 10, starts: "04" } }) satisfies HistoryRow,
  );
  const [series] = detect({ asOf: "2026-03-31", history });
  expect(series?.cadence).toBe("semi_monthly");
  expect(series?.nextExpected).toBe("2026-04-01");
  expect(series?.events.map((e) => e.kind)).toEqual(["matured"]);
});

const tenMonths = { every: "month", count: 10, starts: "04" } satisfies HistoryRow["cadenceHint"];

function scheduled(cadenceHint: NonNullable<HistoryRow["cadenceHint"]>, ...dates: string[]) {
  return dated(...dates).map((row) => ({ ...row, cadenceHint }));
}

for (const { dates, through, cadence, nextExpected } of [
  {
    dates: ["2025-04-01", "2026-04-01"],
    through: "2026-12-31",
    cadence: "annual",
    nextExpected: "2027-04-01",
  },
  {
    dates: ["2025-04-01", "2025-07-01", "2025-10-01"],
    through: "2025-12-31",
    cadence: "quarterly",
    nextExpected: "2026-01-01",
  },
  {
    dates: ["2026-01-01", "2026-04-01", "2026-07-01"],
    through: "2026-07-01",
    cadence: "quarterly",
    nextExpected: "2026-10-01",
  },
  {
    dates: ["2025-08-01", "2025-11-01", "2026-04-01"],
    through: "2026-04-01",
    cadence: "quarterly",
    nextExpected: "2026-07-01",
  },
]) {
  test(`[control:I8-STEPS] keep the ${cadence} step from ${dates[0]} inside a ten-month plan`, () => {
    const [series] = detect({ asOf: through, history: scheduled(tenMonths, ...dates) });
    expect([series?.cadence, series?.nextExpected]).toEqual([cadence, nextExpected]);
    expect(series?.events.map((event) => event.kind)).toEqual(["matured"]);
    expect(series?.status).toBe("mature");
  });
}

test("[control:I8-WRAP] December and January form a monthly plan across the year", () => {
  const history = scheduled({ months: ["01", "12"] }, "2025-01-01", "2025-12-01", "2026-01-01");
  const [series] = detect({ history, asOf: "2026-01-01" });
  expect(series?.cadence).toBe("monthly");
  expect(series?.nextExpected).toBe("2026-12-01");
  expect(series?.events.map((event) => event.kind)).toEqual(["matured"]);
});

const estimatedTax = { months: ["01", "04", "06", "09"] } satisfies HistoryRow["cadenceHint"];

for (const { name, history, due, shift, lastOnTime, firstMiss, window } of [
  {
    name: "Self Assessment",
    history: scheduled({ months: ["01", "07"] }, "2025-01-31", "2025-07-31"),
    due: "2026-01-31",
    shift: "2026-02-01",
    lastOnTime: "2026-02-14",
    firstMiss: "2026-02-15",
    window: 14,
  },
  {
    name: "IMU",
    history: scheduled({ months: ["06", "12"] }, "2025-06-16", "2025-12-16"),
    due: "2026-06-16",
    shift: "2026-06-17",
    lastOnTime: "2026-06-30",
    firstMiss: "2026-07-01",
    window: 14,
  },
  {
    name: "Estimated Tax",
    history: scheduled(estimatedTax, "2025-04-15", "2025-06-15", "2025-09-15"),
    due: "2026-01-15",
    shift: "2026-01-16",
    lastOnTime: "2026-01-29",
    firstMiss: "2026-01-30",
    window: 14,
  },
  {
    name: "Estimated Tax in June",
    history: scheduled(estimatedTax, "2025-01-15", "2025-04-15"),
    due: "2025-06-15",
    shift: "2025-06-16",
    lastOnTime: "2025-06-22",
    firstMiss: "2025-06-23",
    window: 7,
  },
]) {
  test(`[control:I8-GRACE] ${name} allows a shifted payment and records a miss after ${window} days`, () => {
    const onTime = detect({ asOf: lastOnTime, history })[0];
    expect([onTime?.cadence, onTime?.nextExpected, onTime?.matchRule.dayWindow]).toEqual([
      "irregular",
      due,
      window,
    ]);
    expect(onTime?.events.some((event) => event.kind === "missed")).toBe(false);
    const late = detect({ asOf: firstMiss, history })[0];
    expect(late?.events.at(-1)).toEqual({
      kind: "missed",
      at: firstMiss,
      payload: { expectedDate: due, missedBy: window + 1 },
    });
    const shifted = { ...payment("late", shift), cadenceHint: history[0]?.cadenceHint };
    const [paid] = detect({ asOf: shift, history: [...history, shifted] });
    expect(paid?.events.map((event) => event.kind)).toEqual(["matured"]);
  });
}

test("[control:I8-UNSCHEDULED] an irregular payment needs a plan for a payment window", () => {
  const dates = ["2026-04-01", "2026-04-20"];
  const asOf = "2026-04-20";
  const [unknown] = detect({ asOf, history: dated(...dates) });
  expect(unknown).toMatchObject({ nextExpected: null, matchRule: { dayWindow: 0 } });
  const [planned] = detect({ asOf, history: scheduled(tenMonths, ...dates) });
  expect(planned?.matchRule.dayWindow).toBe(4);
});

for (const year of [2024, 2026]) {
  test(`[control:I8-SKIP] the April bill stays active through 15 May ${year}`, () => {
    const history = scheduled(
      tenMonths,
      `${year - 1}-10-31`,
      `${year - 1}-11-30`,
      `${year - 1}-12-31`,
      `${year}-01-31`,
    );
    const [active] = detect({ history, asOf: `${year}-05-15` });
    expect(active?.nextExpected).toBe(`${year}-04-30`);
    expect(active?.status).toBe("mature");
    const [ended] = detect({ history, asOf: `${year}-05-16` });
    expect(ended?.events.at(-1)).toEqual({
      kind: "tombstoned",
      at: `${year}-05-16`,
      payload: { expectedDate: `${year}-04-30`, missedBy: 16 },
    });
  });
}

for (const { dates, due, lastActive, after } of [
  {
    dates: ["2025-04-30", "2025-07-31", "2025-10-31"],
    due: "2026-01-31",
    lastActive: "2026-03-16",
    after: "2026-03-17",
  },
  {
    dates: ["2020-02-29", "2021-02-28", "2022-02-28", "2023-02-28"],
    due: "2024-02-29",
    lastActive: "2024-08-29",
    after: "2024-08-30",
  },
  {
    dates: ["2025-10-01", "2026-01-01", "2026-04-01"],
    due: "2026-07-01",
    lastActive: "2026-08-16",
    after: "2026-08-17",
  },
  {
    dates: ["2021-03-01", "2022-03-01"],
    due: "2023-03-01",
    lastActive: "2023-08-31",
    after: "2023-09-01",
  },
]) {
  test(`[control:I8-DUE] the period starts on ${due} for a longer cadence`, () => {
    const history = dated(...dates);
    const [active] = detect({ history, asOf: lastActive });
    expect(active?.nextExpected).toBe(due);
    expect(active?.status).toBe("mature");
    expect(detect({ history, asOf: after })[0]?.status).toBe("tombstoned");
  });
}

for (const { dates, due, missed, ended, missedBy } of [
  {
    dates: ["2025-11-15", "2025-11-28", "2025-12-15", "2025-12-28", "2026-01-15", "2026-01-25"],
    due: "2026-02-15",
    missed: "2026-02-19",
    ended: "2026-02-22",
    missedBy: 7,
  },
  {
    dates: ["2025-11-02", "2025-11-15", "2025-12-02", "2025-12-15", "2026-01-02", "2026-01-12"],
    due: "2026-02-02",
    missed: "2026-02-06",
    ended: "2026-02-09",
    missedBy: 7,
  },
  {
    dates: ["2025-11-01", "2025-11-15", "2025-12-01", "2025-12-15", "2026-01-01", "2026-01-12"],
    due: "2026-02-01",
    missed: "2026-02-05",
    ended: "2026-02-09",
    missedBy: 8,
  },
  {
    dates: ["2025-12-15", "2025-12-31", "2026-01-15", "2026-01-31", "2026-02-15", "2026-02-25"],
    due: "2026-03-15",
    missed: "2026-03-19",
    ended: "2026-03-24",
    missedBy: 9,
  },
  {
    dates: ["2025-11-15", "2025-11-30", "2025-12-15", "2025-12-31", "2026-01-15", "2026-01-31"],
    due: "2026-02-15",
    missed: "2026-02-19",
    ended: "2026-02-22",
    missedBy: 7,
  },
]) {
  test(`[control:I8-EXPIRY] semi-monthly expiry after ${dates.at(-1)} counts from ${due}`, () => {
    const history = dated(...dates);
    const miss: SeriesEvent = {
      kind: "missed",
      at: missed,
      payload: { expectedDate: due, missedBy: 4 },
    };
    const [active] = detect({ history, asOf: missed });
    expect(active?.events.at(-1)).toEqual(miss);
    expect(active).toMatchObject({ cadence: "semi_monthly", nextExpected: due, status: "mature" });
    const [expired] = detect({ history, asOf: ended });
    expect(expired?.events.slice(-2)).toEqual([
      miss,
      { kind: "tombstoned", at: ended, payload: { expectedDate: due, missedBy } },
    ]);
    expect(expired?.status).toBe("tombstoned");
  });
}

test("[control:I8-EXPIRY-PAUSE] semi-monthly expiry uses the next regular slot during a pause", () => {
  const history = scheduled(
    tenMonths,
    "2025-11-15",
    "2025-11-28",
    "2025-12-15",
    "2025-12-28",
    "2026-01-15",
  );
  const [series] = detect({ history, asOf: "2026-02-07" });
  expect(series?.events.at(-1)).toEqual({
    kind: "tombstoned",
    at: "2026-02-07",
    payload: { expectedDate: "2026-01-28", missedBy: 10 },
  });
});

test("[control:I8-EXPIRY-SHIFT] semi-monthly expiry follows the miss for every shift in the window", () => {
  const dates = ["2025-11-15", "2025-11-28", "2025-12-15", "2025-12-28"];
  for (const { day, prior, due } of [
    { day: 15, prior: dates, due: "2026-01-28" },
    { day: 28, prior: [...dates, "2026-01-15"], due: "2026-04-15" },
  ]) {
    for (let shift = -3; shift <= 3; shift++) {
      const last = new Date(Date.UTC(2026, 0, day + shift)).toISOString().slice(0, 10);
      const history = scheduled(tenMonths, ...prior, last);
      const [series] = detect({ history, asOf: "2026-04-30" });
      expect(series, last).toMatchObject({ cadence: "semi_monthly", matchRule: { dayWindow: 3 } });
      const missed = series?.events.at(-2);
      const ended = series?.events.at(-1);
      if (missed?.kind !== "missed" || ended?.kind !== "tombstoned")
        throw new Error(`missing expiry events after ${last}`);
      expect(missed.payload, last).toEqual({ expectedDate: due, missedBy: 4 });
      expect(ended.at > missed.at, last).toBe(true);
    }
  }
});

for (const { cadence, dates, due, lastActive, ended, missedBy } of [
  {
    cadence: "quarterly",
    dates: ["2025-05-31", "2025-08-31", "2025-11-30"],
    due: "2026-02-28",
    lastActive: "2026-04-15",
    ended: "2026-04-16",
    missedBy: 47,
  },
  {
    cadence: "quarterly",
    dates: ["2023-05-31", "2023-08-31", "2023-11-30"],
    due: "2024-02-29",
    lastActive: "2024-04-15",
    ended: "2024-04-16",
    missedBy: 47,
  },
  {
    cadence: "annual",
    dates: ["2024-02-29", "2025-02-28", "2026-02-28"],
    due: "2027-02-28",
    lastActive: "2027-08-30",
    ended: "2027-08-31",
    missedBy: 184,
  },
  {
    cadence: "annual",
    dates: ["2024-02-28", "2025-02-28", "2026-02-28"],
    due: "2027-02-28",
    lastActive: "2027-08-29",
    ended: "2027-08-30",
    missedBy: 183,
  },
  {
    cadence: "monthly",
    dates: ["2025-11-30", "2025-12-31", "2026-01-31"],
    due: "2026-02-28",
    lastActive: "2026-03-14",
    ended: "2026-03-15",
    missedBy: 15,
  },
]) {
  test(`[control:I8-DEADLINE] the ${cadence} series due on ${due} ends on ${ended}`, () => {
    const history = dated(...dates);
    const [series] = detect({ history, asOf: ended });
    expect(series?.events.at(-1)).toEqual({
      kind: "tombstoned",
      at: ended,
      payload: { expectedDate: due, missedBy },
    });
    expect(series?.status).toBe("tombstoned");
    expect(detect({ history, asOf: lastActive })).toMatchObject([
      { cadence, nextExpected: due, status: "mature" },
    ]);
  });
}

for (const { dates, next } of [
  {
    dates: ["2025-10-31", "2025-11-30", "2025-12-31", "2026-01-31", "2026-02-28"],
    next: "2026-03-31",
  },
  { dates: ["2024-01-31", "2024-02-29"], next: "2024-03-31" },
  { dates: ["2026-01-30", "2026-02-28"], next: "2026-03-30" },
  { dates: ["2026-02-28", "2026-03-28", "2026-04-28"], next: "2026-05-28" },
  { dates: ["2026-03-30", "2026-04-30"], next: "2026-05-30" },
  { dates: ["2026-03-31", "2026-04-30"], next: "2026-05-31" },
  { dates: ["2025-08-31", "2025-11-30", "2026-02-28"], next: "2026-05-31" },
  { dates: ["2024-02-29", "2025-02-28", "2026-02-28", "2027-02-28"], next: "2028-02-29" },
]) {
  test(`[control:I8-ANCHOR] the observed day gives ${next} after a short month`, () => {
    const last = dates.at(-1);
    if (!last) throw new Error("missing payment dates");
    expect(detect({ history: dated(...dates), asOf: last })[0]?.nextExpected).toBe(next);
  });
}

test("[control:I8-APRIL] a payment on 2 April meets the 31 March deadline", () => {
  const history = dated(
    "2025-10-31",
    "2025-11-30",
    "2025-12-31",
    "2026-01-31",
    "2026-02-28",
    "2026-04-02",
  );
  const [series] = detect({ history, asOf: "2026-04-02" });
  expect(series?.events.map((event) => event.kind)).toEqual(["matured"]);
  expect(series?.nextExpected).toBe("2026-04-30");
  expect(series?.lastSeen).toBe("2026-04-02");
});
