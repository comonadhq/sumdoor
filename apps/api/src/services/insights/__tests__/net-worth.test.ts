import { afterAll, beforeAll, describe, expect, setSystemTime, spyOn, test } from "bun:test";

import type { Db } from "@sumdoor/db/queries/db";
import * as fxQueries from "@sumdoor/db/queries/fx_rates";
import {
  accountBalancesDaily,
  accounts,
  baseCurrencyRuns,
  transactions,
  valuations,
} from "@sumdoor/db/schema";
import { SEEDED_TODAY } from "@sumdoor/supabase";
import { sql } from "drizzle-orm";

import {
  type MintedUser,
  mintUser,
  openDatabase,
  spaceIdOf,
  userPrincipal,
  withPinnedDay,
} from "../../../__tests__/harness";
import type { SpacePrincipal } from "../../../api/resolve-principal";
import { rlsContextStatement } from "../../../api/roles";
import { openFxStores } from "../../fx/__tests__/fx-store";
import { type NetWorthPart, netWorthParts } from "../../ledger/read-contracts";
import {
  NET_WORTH_QUERY,
  NET_WORTH_READ,
  netWorthOf,
  type NetWorthRead,
  readNetWorth,
} from "../net-worth";

const FROM = "2025-10-31";
const AXIS = { asOf: SEEDED_TODAY, from: FROM };
const GBP = { code: "GBP", exponent: 2 };
const LONG_AGO = "2020-01-01";

const part = (change: Partial<NetWorthPart> = {}): NetWorthPart => ({
  accountId: crypto.randomUUID(),
  name: "Part",
  kind: "other",
  wrapperCode: null,
  currency: "GBP",
  exponent: 2,
  classification: "asset",
  enabled: true,
  currentMinor: 100,
  historyCompleteFrom: LONG_AGO,
  rate: { rate: "1.0000000000", rateDate: SEEDED_TODAY },
  ...change,
});
const rated = (rate: string) => ({ rate: { rate, rateDate: "2026-10-30" } });

describe("netWorthOf", () => {
  test("[control:B08-S4-ROUNDING] rounds each part once, half to even, and never the sum", () => {
    const half = { currency: "EUR", ...rated("0.5000000000") };
    const read = netWorthOf(
      [
        part({ ...half, currentMinor: 1 }),
        part({ ...half, currentMinor: 1 }),
        part({ ...half, currentMinor: 3 }),
        part({ ...half, currentMinor: 3, classification: "liability" }),
      ],
      GBP,
      AXIS,
    );
    expect(read).toEqual({
      state: "ready",
      data: {
        ...AXIS,
        total: { amountMinor: 0 + 0 + 2 - 2, currency: "GBP" },
        earliestCompleteFrom: LONG_AGO,
      },
    });
  });

  test("[control:B08-S4-BASE-EXPONENT] converts into the exponent of the Base currency", () => {
    const yen = { code: "JPY", exponent: 0 };
    const read = netWorthOf(
      [
        part({ currency: "JPY", exponent: 0, currentMinor: 5_000 }),
        part({ currentMinor: 1_050, ...rated("200.0000000000") }),
      ],
      yen,
      AXIS,
    );
    expect(read).toMatchObject({
      data: { total: { amountMinor: 5_000 + 2_100, currency: "JPY" } },
    });
  });

  test("moves between exponents, and adds back a liability that is in credit", () => {
    const read = netWorthOf(
      [
        part({ currency: "JPY", exponent: 0, currentMinor: 10_000, ...rated("0.0052000000") }),
        part({ currency: "KWD", exponent: 3, currentMinor: 2_000, ...rated("2.5000000000") }),
        part({ classification: "liability", currentMinor: -150 }),
      ],
      GBP,
      AXIS,
    );
    expect(read).toMatchObject({ data: { total: { amountMinor: 5_200 + 500 + 150 } } });
  });

  test("a real zero is a figure, and never reads -0", () => {
    const read = netWorthOf([part({ classification: "liability", currentMinor: 0 })], GBP, AXIS);
    expect(read).toMatchObject({ state: "ready", data: { total: { amountMinor: 0 } } });
    expect(read.state === "ready" && Object.is(read.data.total.amountMinor, 0)).toBe(true);
  });

  test("refuses a total outside the safe integers, also where a later part would bring it back", () => {
    const huge = part({ currentMinor: Number.MAX_SAFE_INTEGER });
    expect(() => netWorthOf([huge, huge], GBP, AXIS)).toThrow("outside the safe integer range");
    const owed = part({ currentMinor: Number.MAX_SAFE_INTEGER, classification: "liability" });
    expect(netWorthOf([huge, huge, owed, part({ currentMinor: -4 })], GBP, AXIS)).toMatchObject({
      data: { total: { amountMinor: Number.MAX_SAFE_INTEGER - 4 } },
    });
  });

  test("[control:B08-S4-REASONS] the first of missing_rate, no_balance and history_shallow stands, and each is counted", () => {
    const unrated = part({ currency: "USD", rate: null });
    const unknown = part({ currentMinor: null });
    const shallow = part({ historyCompleteFrom: "2025-11-01" });
    const causeOf = (parts: readonly NetWorthPart[]) => {
      const read = netWorthOf(parts, GBP, AXIS);
      return read.state === "partial" && [read.reason, read.detail];
    };
    expect(causeOf([part(), shallow])).toEqual(["history_shallow", "history_shallow: 1"]);
    expect(causeOf([shallow, unknown, unknown])).toEqual([
      "no_balance",
      "no_balance: 2, history_shallow: 1",
    ]);
    expect(causeOf([shallow, unknown, unrated])).toEqual([
      "missing_rate",
      "missing_rate: 1, no_balance: 1, history_shallow: 1",
    ]);
  });

  test("[control:B08-S4-COMPLETE-FROM] completeFrom is the latest start and is absent without one, and earliestCompleteFrom is the earliest that is set", () => {
    const starting = (start: string | null) => part({ historyCompleteFrom: start });
    const datesOf = (starts: readonly (string | null)[]) => {
      const read = netWorthOf(starts.map(starting), GBP, AXIS);
      if (read.state !== "partial") return read.state;
      return [read.completeFrom, read.data.earliestCompleteFrom];
    };
    expect(datesOf(["2026-05-01", "2026-03-01", "2026-04-01"])).toEqual([
      "2026-05-01",
      "2026-03-01",
    ]);
    expect(datesOf(["2026-05-01", null, "2026-03-01"])).toEqual([undefined, "2026-03-01"]);
    expect(datesOf([null])).toEqual([undefined, undefined]);
    expect(datesOf([FROM])).toBe("ready");
  });

  test("[control:B08-S4-DISABLED] a disabled Account leaves the figure, the states and the dates", () => {
    const off = part({
      enabled: false,
      currentMinor: 9_999,
      rate: null,
      historyCompleteFrom: null,
    });
    expect(netWorthOf([part(), off], GBP, AXIS)).toEqual({
      state: "ready",
      data: {
        ...AXIS,
        total: { amountMinor: 100, currency: "GBP" },
        earliestCompleteFrom: LONG_AGO,
      },
    });
    expect(netWorthOf([off], GBP, AXIS)).toEqual({ state: "empty" });
    expect(netWorthOf([], GBP, AXIS)).toEqual({ state: "empty" });
  });

  test("[control:B08-S4-NOT-AVAILABLE] no Account with a figure in the Base currency gives not_available, and no total", () => {
    const unknown = part({ currentMinor: null, historyCompleteFrom: null });
    const unrated = part({ currency: "USD", rate: null });
    expect(netWorthOf([unknown, unknown], GBP, AXIS)).toEqual({
      state: "not_available",
      reason: "no_balance",
      detail: "no_balance: 2",
    });
    expect(netWorthOf([unknown, unrated], GBP, AXIS)).toEqual({
      state: "not_available",
      reason: "missing_rate",
      detail: "missing_rate: 1, no_balance: 1",
    });
    expect(netWorthOf([part()], null, AXIS)).toEqual({
      state: "not_available",
      reason: "onboarding_incomplete",
    });
  });
});

type Row = Partial<typeof accounts.$inferInsert>;

describe("readNetWorth over the stored Accounts and rates", () => {
  const database = openDatabase();
  const stores = openFxStores();
  let user: MintedUser;
  let stranger: MintedUser;
  let mine: SpacePrincipal;
  let theirs: SpacePrincipal;

  beforeAll(async () => {
    user = await mintUser(`net-worth-${crypto.randomUUID()}@sumdoor.localhost`);
    stranger = await mintUser(`net-worth-other-${crypto.randomUUID()}@sumdoor.localhost`);
    mine = userPrincipal(user.id, await spaceIdOf(database, user.id));
    theirs = userPrincipal(stranger.id, await spaceIdOf(database, stranger.id));
  });
  afterAll(async () => {
    await user?.drop();
    await stranger?.drop();
    await stores.close();
    await database.$client.end();
  });

  type Fixture = {
    readonly tx: Db;
    readonly add: (row: Row) => Promise<string>;
    readonly readAs: (reader: SpacePrincipal, spaceId: string) => Promise<NetWorthRead>;
    readonly read: () => Promise<NetWorthRead>;
  };
  type EuroRate = readonly [date: string, quote: string, rate: string];

  function withRates(
    rates: readonly EuroRate[],
    run: (fixture: Fixture) => Promise<void>,
  ): Promise<void> {
    return stores.withRolledBack(async (tx) => {
      await tx.execute(sql`delete from public.fx_rates`);
      for (const [date, quote, rate] of rates) {
        await tx.execute(sql`insert into public.fx_rates (date, base, quote, rate, provider)
          values (${date}, 'EUR', ${quote}, ${rate}, 'ecb')`);
      }
      await tx.execute(sql`update public.spaces set base_currency = 'GBP'
        where id in (${mine.spaceId}, ${theirs.spaceId})`);
      const readAs = (reader: SpacePrincipal, spaceId: string) =>
        withPinnedDay(SEEDED_TODAY, () =>
          tx.transaction(async (nested) => {
            await nested.execute(rlsContextStatement(reader));
            const read = await readNetWorth(nested, spaceId, NET_WORTH_QUERY.parse({}));
            await nested.execute(sql`reset role`);
            return NET_WORTH_READ.parse(read);
          }),
        );
      await run({
        tx,
        add: async (row) => {
          const id = crypto.randomUUID();
          await tx.insert(accounts).values({
            id,
            spaceId: mine.spaceId,
            name: "Part",
            kind: "other",
            classification: "asset",
            currency: "GBP",
            currentMinor: null,
            historyCompleteFrom: LONG_AGO,
            ...row,
          });
          return id;
        },
        readAs,
        read: () => readAs(mine, mine.spaceId),
      });
    });
  }

  test("[control:S2-HISTORY] prices both dates once and explains a posted flow, FX and an anchor", async () => {
    await withRates(
      [
        ["2026-10-29", "GBP", "0.5"],
        ["2026-10-30", "GBP", "0.8"],
      ],
      async ({ tx, add }) => {
        const start = "2026-10-29";
        const id = await add({
          kind: "savings",
          wrapperCode: "gb.isa.cash",
          currency: "EUR",
          currentMinor: 150,
          historyCompleteFrom: start,
        });
        const other = await add({
          classification: "liability",
          currentMinor: 50,
          historyCompleteFrom: start,
        });
        await add({ enabled: false, currentMinor: 5000, historyCompleteFrom: LONG_AGO });
        await tx.insert(accountBalancesDaily).values([
          {
            spaceId: mine.spaceId,
            accountId: id,
            date: start,
            currency: "EUR",
            source: "derived",
            balanceMinor: 100,
          },
          {
            spaceId: mine.spaceId,
            accountId: id,
            date: "2026-10-30",
            currency: "EUR",
            source: "derived",
            balanceMinor: 120,
          },
          {
            spaceId: mine.spaceId,
            accountId: id,
            date: SEEDED_TODAY,
            currency: "EUR",
            source: "valuation",
            balanceMinor: 150,
          },
          ...[start, "2026-10-30", SEEDED_TODAY].map((date) => ({
            spaceId: mine.spaceId,
            accountId: other,
            date,
            currency: "GBP",
            source: "reverse_derived" as const,
            balanceMinor: 50,
          })),
        ]);
        await tx.insert(valuations).values({
          spaceId: mine.spaceId,
          accountId: id,
          date: SEEDED_TODAY,
          currency: "EUR",
          valueMinor: 150,
          kind: "current_anchor",
        });
        await tx.insert(transactions).values({
          spaceId: mine.spaceId,
          accountId: id,
          bookedDate: SEEDED_TODAY,
          authorizedDate: "2026-10-30",
          amountMinor: 20,
          currency: "EUR",
          status: "posted",
          manual: true,
        });
        const report = await withPinnedDay(SEEDED_TODAY, () =>
          readNetWorth(tx, mine.spaceId, NET_WORTH_QUERY.parse({ range: "All" })),
        );
        expect(report).toMatchObject({
          state: "ready",
          data: {
            from: start,
            asOf: SEEDED_TODAY,
            total: { amountMinor: 70, currency: "GBP" },
            basis: "report_date",
            change: {
              state: "ready",
              openingMinor: 0,
              closingMinor: 70,
              deltaMinor: 70,
              flowsMinor: 16,
              fxMinor: 30,
              adjustmentsMinor: 24,
              marketMinor: 0,
            },
            groups: expect.arrayContaining([
              expect.objectContaining({ group: "cash", liquidity: "instant", netWorthMinor: 120 }),
              expect.objectContaining({ group: "other", liquidity: null, netWorthMinor: -50 }),
            ]),
            series: [
              {
                date: start,
                state: "ready",
                assetsMinor: 50,
                liabilitiesMinor: 50,
                netWorthMinor: 0,
              },
              { date: "2026-10-30", state: "ready", netWorthMinor: 46 },
              {
                date: SEEDED_TODAY,
                state: "ready",
                netWorthMinor: 70,
                sources: expect.arrayContaining(["valuation", "reverse_derived"]),
                rates: expect.arrayContaining([
                  expect.objectContaining({
                    currency: "EUR",
                    rateDate: "2026-10-30",
                    rate: "0.8000000000",
                  }),
                ]),
              },
            ],
          },
        });
      },
    );
  });

  test("[control:S2-CLOSING] a later current balance cannot explain a different dated close", async () => {
    await withRates([], async ({ tx, add }) => {
      const id = await add({ historyCompleteFrom: SEEDED_TODAY, currentMinor: 42 });
      await tx.insert(accountBalancesDaily).values({
        spaceId: mine.spaceId,
        accountId: id,
        currency: "GBP",
        date: SEEDED_TODAY,
        source: "derived",
        balanceMinor: 40,
      });
      const read = await withPinnedDay(SEEDED_TODAY, () =>
        readNetWorth(tx, mine.spaceId, { range: "All" }),
      );
      expect(read).toMatchObject({
        data: {
          total: { amountMinor: 42 },
          series: [{ netWorthMinor: 40 }],
          change: { state: "not_available", reason: "unexplained" },
        },
      });
    });
  });

  test("[control:S2-WRAPPER] an invalid Wrapper leaves the confirmed group unchanged", async () => {
    await withRates([], async ({ tx, add, read }) => {
      const id = await add({ kind: "savings", wrapperCode: "gb.isa.cash", currentMinor: 42 });
      await expect(
        tx.transaction(async (savepoint) => {
          await savepoint.execute(
            sql`update public.accounts set wrapper_code='unknown' where id=${id}`,
          );
        }),
      ).rejects.toMatchObject({ cause: { code: "23503" } });
      expect(await read()).toMatchObject({
        data: { groups: [{ group: "cash", liquidity: "instant", netWorthMinor: 42 }] },
      });
    });
  });

  test("[control:S2-COVERAGE] distinct starts, gaps and unknown history never supply a missing balance", async () => {
    await withRates([], async ({ tx, add }) => {
      const from = "2026-10-29";
      const asset = await add({
        historyCompleteFrom: from,
        currentMinor: 0,
        kind: "pension",
        wrapperCode: "gb.sipp",
      });
      const late = await add({ historyCompleteFrom: SEEDED_TODAY, currentMinor: 7 });
      await tx.insert(accountBalancesDaily).values([
        {
          spaceId: mine.spaceId,
          accountId: asset,
          currency: "GBP",
          date: from,
          balanceMinor: 0,
          source: "derived",
        },
        {
          spaceId: mine.spaceId,
          accountId: late,
          currency: "GBP",
          date: SEEDED_TODAY,
          balanceMinor: 7,
          source: "provider",
        },
      ]);
      const report = () =>
        withPinnedDay(SEEDED_TODAY, () => readNetWorth(tx, mine.spaceId, { range: "All" }));
      expect(await report()).toMatchObject({
        state: "partial",
        completeFrom: SEEDED_TODAY,
        reason: "no_balance",
        data: {
          earliestCompleteFrom: from,
          total: { amountMinor: 7 },
          coverage: { enabled: 2, covered: 2, history_shallow: 1, no_balance: 1 },
          groups: expect.arrayContaining([
            expect.objectContaining({ group: "pension", liquidity: "locked", netWorthMinor: 0 }),
          ]),
          series: [
            {
              date: from,
              state: "partial",
              reason: "history_shallow",
              netWorthMinor: 0,
              coverage: { covered: 1 },
            },
            {
              date: "2026-10-30",
              state: "not_available",
              reason: "no_balance",
              coverage: { no_balance: 1, history_shallow: 1 },
            },
            {
              date: SEEDED_TODAY,
              state: "partial",
              netWorthMinor: 7,
              coverage: { covered: 1, no_balance: 1 },
            },
          ],
          change: { state: "not_available" },
        },
      });
      await add({ historyCompleteFrom: null, currentMinor: 0 });
      expect(await report()).not.toHaveProperty("completeFrom");
    });
  });

  test("[control:S2-SWITCH] the open and failed runs keep the previous base and only the committed switch reprices balances", async () => {
    await withRates([[SEEDED_TODAY, "GBP", "0.8"]], async ({ tx, add }) => {
      const id = await add({
        currency: "EUR",
        currentMinor: 100,
        historyCompleteFrom: SEEDED_TODAY,
      });
      await tx.insert(accountBalancesDaily).values({
        spaceId: mine.spaceId,
        accountId: id,
        currency: "EUR",
        date: SEEDED_TODAY,
        balanceMinor: 100,
        source: "provider",
      });
      await tx.insert(transactions).values({
        spaceId: mine.spaceId,
        accountId: id,
        bookedDate: SEEDED_TODAY,
        status: "posted",
        amountMinor: 100,
        currency: "EUR",
        baseAmountMinor: 75,
        baseCurrency: "GBP",
        fxRate: "0.7500000000",
        fxRateDate: SEEDED_TODAY,
        lockedFields: ["base_amount_minor"],
      });
      const runId = crypto.randomUUID();
      await tx
        .insert(baseCurrencyRuns)
        .values({ id: runId, spaceId: mine.spaceId, fromCurrency: "GBP", toCurrency: "EUR" });
      const report = () =>
        withPinnedDay(SEEDED_TODAY, () => readNetWorth(tx, mine.spaceId, { range: "All" }));
      const old = {
        total: { amountMinor: 80, currency: "GBP" },
        series: [{ netWorthMinor: 80 }],
        change: { state: "ready", currency: "GBP", closingMinor: 80 },
      };
      expect(await report()).toMatchObject({
        state: "ready",
        data: { ...old, currencySwitch: { status: "updating", to: "EUR" } },
      });
      await tx.execute(
        sql`update public.base_currency_runs set status='failed',finished_at=now() where id=${runId}`,
      );
      expect(await report()).toMatchObject({
        state: "ready",
        data: { ...old, currencySwitch: { status: "failed", to: "EUR" } },
      });
      await tx.execute(
        sql`update public.base_currency_runs set status='completed' where id=${runId}`,
      );
      await tx.execute(sql`update public.spaces set base_currency='EUR' where id=${mine.spaceId}`);
      const committed = await report();
      expect(committed).toMatchObject({
        state: "ready",
        data: {
          total: { amountMinor: 100, currency: "EUR" },
          series: [{ netWorthMinor: 100 }],
          change: { currency: "EUR", closingMinor: 100 },
        },
      });
      expect(committed).not.toHaveProperty("data.currencySwitch");
    });
  });

  test("[control:S2-FX] an absent rate leaves a dated gap even when both Accounts have a current figure", async () => {
    await withRates([[SEEDED_TODAY, "GBP", "0.8"]], async ({ tx, add }) => {
      const from = "2026-10-30";
      for (const amount of [30, 70]) {
        const id = await add({ historyCompleteFrom: from, currency: "EUR", currentMinor: amount });
        await tx.insert(accountBalancesDaily).values(
          [from, SEEDED_TODAY].map((date) => ({
            spaceId: mine.spaceId,
            accountId: id,
            currency: "EUR",
            date,
            balanceMinor: amount,
            source: "derived" as const,
          })),
        );
      }
      const headline = spyOn(fxQueries, "fxRatesOn");
      const series = spyOn(fxQueries, "fxRatesForDates");
      try {
        const report = await withPinnedDay(SEEDED_TODAY, () =>
          readNetWorth(tx, mine.spaceId, { range: "All" }),
        );
        expect(report).toMatchObject({
          state: "partial",
          reason: "missing_rate",
          detail: "missing_rate: 2",
          data: {
            total: { amountMinor: 80 },
            change: { state: "not_available", reason: "missing_rate" },
            series: [
              {
                date: from,
                state: "not_available",
                reason: "missing_rate",
                coverage: { covered: 0, missing_rate: 2 },
              },
              { date: SEEDED_TODAY, state: "ready", netWorthMinor: 80 },
            ],
          },
        });
        expect(headline).toHaveBeenCalledTimes(1);
        expect(series.mock.calls.map(([, quote, dates]) => [quote, dates])).toEqual([
          ["GBP", [{ currency: "EUR", date: from }]],
        ]);
      } finally {
        headline.mockRestore();
        series.mockRestore();
      }
    });
  });

  test("[control:S2-UNDATED] All with an unknown start preserves the current figure and has no dated comparison", async () => {
    await withRates([], async ({ tx, add }) => {
      await add({ currentMinor: 0, historyCompleteFrom: null });
      const report = await withPinnedDay(SEEDED_TODAY, () =>
        readNetWorth(tx, mine.spaceId, { range: "All" }),
      );
      expect(report).toMatchObject({
        state: "partial",
        reason: "history_shallow",
        data: {
          from: SEEDED_TODAY,
          total: { amountMinor: 0 },
          series: [{ state: "not_available", reason: "history_shallow" }],
          change: { state: "not_available", reason: "history_shallow" },
        },
      });
      expect(report).not.toHaveProperty("completeFrom");
      expect(report).not.toHaveProperty("data.earliestCompleteFrom");
    });
  });

  test("[control:B08-S4-FIGURE] an asset and a liability in the Base currency and an asset in a second currency give the hand-derived figure at the latest rate on or before the day", async () => {
    const rates = [
      ["2026-10-29", "GBP", "0.9000000000"],
      ["2026-10-30", "GBP", "0.8338000000"],
    ] as const;
    await withRates(rates, async ({ add, read }) => {
      await add({ currentMinor: 125_050 });
      await add({ classification: "liability", currentMinor: 42_500 });
      await add({ currency: "EUR", currentMinor: 10_001 });
      const euros = 8_339;
      expect(await read()).toMatchObject({
        state: "partial",
        reason: "no_balance",
        data: {
          ...AXIS,
          series: [
            { date: FROM, through: SEEDED_TODAY, state: "not_available", reason: "no_balance" },
          ],
          total: { amountMinor: 125_050 - 42_500 + euros, currency: "GBP" },
          earliestCompleteFrom: LONG_AGO,
        },
      });
    });
  });

  test("[control:B08-S4-MISSING-RATE] I10_missing_rate_blocks: a currency with no rate on or before the day is left out and never converted 1:1", async () => {
    await withRates([], async ({ add, read }) => {
      await add({ currentMinor: 500 });
      await add({ currency: "EUR", currentMinor: 10_000 });
      expect(await read()).toMatchObject({
        state: "partial",
        data: { total: { amountMinor: 500, currency: "GBP" } },
        completeFrom: LONG_AGO,
        reason: "missing_rate",
        detail: "missing_rate: 1, no_balance: 2",
      });
      await add({ currentMinor: null });
      expect(await read()).toMatchObject({
        reason: "missing_rate",
        detail: "missing_rate: 1, no_balance: 3",
      });
    });
  });

  test("an only figure in a currency with no rate gives not_available and no total", async () => {
    await withRates([], async ({ add, read }) => {
      await add({ currency: "EUR", currentMinor: 10_000 });
      await add({ currentMinor: null });
      expect(await read()).toEqual({
        state: "not_available",
        reason: "missing_rate",
        detail: "missing_rate: 1, no_balance: 1",
      });
    });
  });

  test("[control:B08-S4-NO-RATE-READ] an Account in the Base currency, or in XXX, converts with no rate read", async () => {
    await withRates([], async ({ tx, add, read }) => {
      await tx.execute(sql`revoke execute on function util.fx_rates_on from authenticated`);
      const known = await add({ currentMinor: 700 });
      const noCurrency = await add({ currency: "XXX", currentMinor: 5 });
      expect(await read()).toMatchObject({
        state: "partial",
        data: { total: { amountMinor: 700 } },
        reason: "missing_rate",
      });
      const parts = await netWorthParts(tx, mine.spaceId, {
        baseCurrency: "GBP",
        date: SEEDED_TODAY,
      });
      expect(new Map(parts.map(({ accountId, rate }) => [accountId, rate]))).toEqual(
        new Map([
          [known, { rate: "1.0000000000", rateDate: SEEDED_TODAY }],
          [noCurrency, null],
        ]),
      );
      await add({ currency: "EUR", currentMinor: 1 });
      await expect(read()).rejects.toMatchObject({ cause: { code: "42501" } });
    });
  });

  test("a Base currency of XXX leaves every rate unknown without a rate query", async () => {
    await withRates([], async ({ tx, add }) => {
      await add({ currency: "GBP", currentMinor: 700 });
      await add({ currency: "EUR", currentMinor: 100 });
      const query = spyOn(fxQueries, "fxRatesOn");
      try {
        const parts = await netWorthParts(tx, mine.spaceId, {
          baseCurrency: "XXX",
          date: SEEDED_TODAY,
        });
        expect(parts.map(({ rate }) => rate)).toEqual([null, null]);
        expect(query).toHaveBeenCalledTimes(0);
        await netWorthParts(tx, mine.spaceId, { baseCurrency: "GBP", date: SEEDED_TODAY });
        expect(query).toHaveBeenCalledTimes(1);
      } finally {
        query.mockRestore();
      }
    });
  });

  test("[control:B08-S4-OTHER-SPACE] another User reads empty for the Space, whose owner reads the figure", async () => {
    await withRates([], async ({ add, read, readAs }) => {
      expect(await read()).toEqual({ state: "empty" });
      await add({ currentMinor: 700 });
      expect(await read()).toMatchObject({ data: { total: { amountMinor: 700 } } });
      expect(await readAs(theirs, theirs.spaceId)).toEqual({ state: "empty" });
      expect(await readAs(theirs, mine.spaceId)).toEqual({ state: "empty" });
    });
  });

  test.each([
    ["Pacific/Kiritimati", "2026-10-30T23:30:00Z", "2026-10-31", 2_000],
    ["Pacific/Pago_Pago", "2026-10-31T00:30:00Z", "2026-10-30", 1_000],
    [null, "2026-10-30T23:30:00Z", "2026-10-30", 1_000],
  ])(
    "[control:B08-S4-DAY] in %s at %s the day is %s, and the rate is that of the day",
    async (timezone, now, asOf, amountMinor) => {
      const rates = [
        ["2026-10-30", "GBP", "0.1000000000"],
        ["2026-10-31", "GBP", "0.2000000000"],
      ] as const;
      await withRates(rates, async ({ tx, add }) => {
        await add({ currency: "EUR", currentMinor: 10_000 });
        await tx.execute(sql`update public.users set timezone = ${timezone} where id = ${user.id}`);
        const pin = process.env.SUMDOOR_TODAY;
        delete process.env.SUMDOOR_TODAY;
        setSystemTime(new Date(now));
        try {
          expect(await readNetWorth(tx, mine.spaceId, NET_WORTH_QUERY.parse({}))).toMatchObject({
            data: { asOf, from: asOf.replace("2026", "2025"), total: { amountMinor } },
          });
        } finally {
          setSystemTime();
          if (pin !== undefined) process.env.SUMDOOR_TODAY = pin;
        }
      });
    },
  );

  test("a Space with no Base currency has no figure", async () => {
    await withRates([], async ({ tx, add, read }) => {
      await add({ currentMinor: 700 });
      await tx.execute(sql`update public.spaces set base_currency = null
        where id = ${mine.spaceId}`);
      expect(await read()).toEqual({ state: "not_available", reason: "onboarding_incomplete" });
    });
  });
});
