import { expect, test } from "bun:test";

import { sql } from "drizzle-orm";

import { asService } from "../api/roles";
import { facts, row } from "../services/insights/__tests__/report-fixture";
import { previousPeriod, resolvePeriod } from "../services/insights/basis";
import {
  CASH_FLOW,
  FLOW_READ,
  reportFigures,
  SPENDING_BY_CATEGORY,
} from "../services/insights/reports";
import { buildSankey } from "../services/insights/sankey";
import { insertRow, mintAccount } from "../services/ledger/__tests__/snapshot-fixture";
import { dashboardReads } from "./dashboard-readback";
import { DOORS, openFourDoors, refusalOf } from "./four-doors";
import { ADMIN_ID, openDatabase, OTHER_ID, serveJwks, withPinnedDay } from "./harness";

test("[control:HOME-DATES] align calendar periods and truncate month to date", () => {
  const current = resolvePeriod({ period: "this_month" }, "2024-03-31", "cash");
  expect(previousPeriod(current, "this_month")).toEqual({
    from: "2024-02-01",
    to: "2024-02-29",
    basis: "cash",
  });
  expect(previousPeriod({ ...current, to: "2024-03-08" }, "this_month")).toMatchObject({
    to: "2024-02-08",
  });
  expect(previousPeriod({ ...current, from: "2024-01-01" }, "quarter")).toMatchObject({
    from: "2023-10-01",
    to: "2023-12-31",
  });
  expect(previousPeriod({ ...current, from: "2024-03-30" }, "custom")).toMatchObject({
    from: "2024-03-28",
    to: "2024-03-29",
  });
});

test("[control:HOME-FIGURES] Category totals span bands and estimated FX never enters net cash flow", () => {
  const categoryId = crypto.randomUUID();
  const source = buildSankey(
    facts([
      row("income", 7200),
      row("purchase", -1200, { categoryId, flowType: "essential_regular" }),
      row("fee", -95, { categoryId, flowType: "fees_interest" }),
      row("savings", -2000, { categoryId, flowType: "savings_investment" }),
    ]),
  );
  const data = {
    ...source,
    sourceRevision: "a".repeat(64),
    categories: [{ id: categoryId, name: "Synthetic category" }],
    merchants: [],
  };
  const read = { state: "ready", data } as const;
  expect(reportFigures(read, "spendingByCategory")).toMatchObject({
    data: { categories: [{ id: categoryId, name: "Synthetic category", amountMinor: 1295 }] },
  });
  const cash = reportFigures(read, "cashFlow");
  expect(cash).toMatchObject({ data: { summary: { netMinor: 5905, spendMinor: 1295 } } });
  expect(
    reportFigures({ ...read, data: { ...data, impliedFxCostMinor: 248 } }, "cashFlow"),
  ).toEqual(cash);
});

test("[control:HOME-DOORS] current and previous projections on every Door keep their own Space, Scope and coverage", async () => {
  const db = openDatabase();
  const doors = await openFourDoors(db);
  const owner = await doors.mintPerson("home-reports", { homeCountry: "GB", baseCurrency: "GBP" });
  const jwks = await serveJwks();
  const personas = await openFourDoors(db, undefined, {}, jwks.supabaseUrl);
  try {
    await withPinnedDay("2026-10-31", async () => {
      const { spaceId } = owner;
      const token = await doors.mintKey(owner, ["reports.read"]);
      const denied = await doors.mintKey(owner, ["transactions.read"]);
      const read = dashboardReads(doors, token);
      const accountId = await asService(db, "read write", async (tx) => {
        const accountId = await mintAccount(tx, spaceId, "GBP");
        await tx.execute(
          sql`update public.accounts set history_complete_from='2026-08-01' where id=${accountId}`,
        );
        await tx.execute(
          sql`update public.spaces set settings=jsonb_build_object('sankey_basis','cash') where id=${spaceId}`,
        );
        for (const [bookedDate, amountMinor, flowType] of [
          ["2026-08-03", 12751, "income"],
          ["2026-09-01", 49081, "income"],
          ["2026-09-12", -220, "essential_regular"],
          ["2026-09-13", -710, "fees_interest"],
          ["2026-09-18", -1300, "savings_investment"],
          ["2026-10-03", -2015, "discretionary_irregular"],
        ] as const) {
          await insertRow(tx, {
            spaceId,
            accountId,
            currency: "GBP",
            bookedDate,
            amountMinor,
            baseAmountMinor: amountMinor,
            baseCurrency: "GBP",
            fxRate: "1.0000000000",
            fxRateDate: bookedDate,
            flowType,
            rawDescription: "Private synthetic row",
          });
        }
        return accountId;
      });
      const graph = FLOW_READ.parse(await read("reports.sankey", {}));
      if (graph.state !== "ready" || !graph.data.summary)
        throw new Error("Expected complete projection");
      const { period, basis, baseCurrency, coverage, summary } = graph.data;
      expect(summary.spendMinor).toBe(930);
      const meta = { period, basis, baseCurrency, coverage };
      const cash = CASH_FLOW.parse(await read("reports.cashFlow", {}));
      expect(cash).toMatchObject({
        current: {
          state: "ready",
          data: {
            ...meta,
            summary: {
              incomeMinor: summary.incomeMinor,
              spendMinor: summary.spendMinor,
              netMinor: 48151,
            },
          },
        },
        previous: {
          state: "ready",
          data: {
            period: { from: "2026-08-01", to: "2026-08-31" },
            basis: "cash",
            summary: { incomeMinor: 12751 },
          },
        },
      });
      const spend = SPENDING_BY_CATEGORY.parse(await read("reports.spendingByCategory", {}));
      expect(spend.current).toMatchObject({
        state: "ready",
        data: {
          ...meta,
          summary: { spendMinor: 930 },
          categories: [{ id: null, name: null, amountMinor: 930 }],
        },
      });
      for (const procedure of ["reports.cashFlow", "reports.spendingByCategory"]) {
        const own = await read(procedure, {});
        expect(await dashboardReads(doors, owner.jwt)(procedure, {})).toEqual(own);
        expect(JSON.stringify(own)).not.toMatch(
          /impliedFx|transactionIds|unavailableSplitIds|Private synthetic/,
        );
        for (const user of [OTHER_ID, ADMIN_ID]) {
          const foreign = await dashboardReads(personas, await jwks.sign(user, "aal2"))(
            procedure,
            {},
          );
          expect(JSON.stringify(foreign)).not.toContain("49081");
          expect(foreign).not.toEqual(own);
        }
        for (const door of DOORS) {
          expect(
            refusalOf(await doors.call(door, { bearer: denied, procedure, input: {} })),
          ).toMatchObject({ code: "SCOPE_REQUIRED", requiredScope: "reports.read" });
          for (const input of [
            { period: "week" },
            { period: "custom" },
            { period: "this_month", from: "2026-09-01" },
            { from: "2026-09-31", to: "2026-10-03" },
            { from: "2026-09-03", to: "2026-09-02" },
            { basis: "other" },
          ]) {
            expect(
              refusalOf(await doors.call(door, { bearer: token, procedure, input })),
            ).toMatchObject({ code: "BAD_REQUEST" });
          }
        }
      }
      await asService(db, "read write", async (tx) => {
        await tx.execute(
          sql`update public.transactions set base_currency=null,base_amount_minor=null,fx_rate=null,fx_rate_date=null where account_id=${accountId} and booked_date < '2026-10-01'`,
        );
        const recent = await mintAccount(tx, spaceId, "EUR");
        await tx.execute(
          sql`update public.accounts set history_complete_from='2026-10-02' where id=${recent}`,
        );
      });
      for (const procedure of ["reports.cashFlow", "reports.spendingByCategory"]) {
        const result = await read(procedure, { period: "this_month", basis: "accrual" });
        expect(result).toMatchObject({
          current: {
            state: "partial",
            data: {
              period: { from: "2026-10-01", to: "2026-10-31" },
              coverage: { status: "partial" },
              summary: { spendMinor: 2015 },
            },
          },
          previous: { state: "not_available", period, reason: "missing_rate" },
        });
      }
    });
  } finally {
    await owner.user.drop();
    await doors.close();
    await personas.close();
    jwks.stop();
    await db.$client.end();
  }
}, 30000);
