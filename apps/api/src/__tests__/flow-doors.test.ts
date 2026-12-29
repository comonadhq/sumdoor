import { expect, test } from "bun:test";

import { sql } from "drizzle-orm";

import { asService } from "../api/roles";
import { FLOW_READ } from "../services/insights/reports";
import { insertRow, mintAccount } from "../services/ledger/__tests__/snapshot-fixture";
import { dashboardReads } from "./dashboard-readback";
import { DOORS, openFourDoors, refusalOf } from "./four-doors";
import { ADMIN_ID, openDatabase, OTHER_ID, serveJwks, withPinnedDay } from "./harness";

test("[control:S4-REPORT] four Doors agree on defaults, link identity, evidence and Scope refusals", async () => {
  const db = openDatabase();
  const doors = await openFourDoors(db);
  const who = await doors.mintPerson("report-reader", { homeCountry: "GB", baseCurrency: "GBP" });
  const jwks = await serveJwks();
  const personas = await openFourDoors(db, undefined, {}, jwks.supabaseUrl);
  try {
    await withPinnedDay("2026-10-31", async () => {
      const onlyReports = await doors.mintKey(who, ["reports.read"]);
      const onlyRows = await doors.mintKey(who, ["transactions.read"]);
      const { spaceId } = who;
      const id = await asService(db, "read write", async (tx) => {
        const accountId = await mintAccount(tx, spaceId, "GBP");
        await tx.execute(
          sql`update public.accounts set history_complete_from='2026-08-01' where id=${accountId}`,
        );
        await tx.execute(
          sql`update public.spaces set settings=jsonb_build_object('sankey_basis','cash') where id=${spaceId}`,
        );
        return insertRow(tx, {
          spaceId,
          accountId,
          currency: "GBP",
          bookedDate: "2026-09-30",
          amountMinor: 57892,
          baseAmountMinor: 57892,
          baseCurrency: "GBP",
          fxRate: "1.0000000000",
          fxRateDate: "2026-09-30",
          flowType: "income",
          rawDescription: "Synthetic source",
        });
      });
      const procedure = "reports.sankey";
      const read = dashboardReads(doors, onlyReports);
      const period = { from: "2026-09-01", to: "2026-09-30" };
      const initial = await read(procedure, {});
      for (const basis of ["cash", "accrual"]) {
        const input = { ...period, basis };
        const result = await read(procedure, input);
        if (basis === "cash") expect(result).toEqual(initial);
        expect(result).toMatchObject({
          state: "ready",
          data: {
            basis,
            period,
            baseCurrency: { code: "GBP", exponent: 2 },
            coverage: { status: "complete", countedRows: 1 },
            summary: {
              incomeMinor: 57892,
              keptInAccountsMinor: 57892,
              sourcesMinor: 57892,
              sinksMinor: 57892,
            },
          },
        });
        expect(JSON.stringify(result)).not.toContain(id);
        const answer = FLOW_READ.parse(result);
        if (answer.state !== "ready") throw new Error("Expected covered graph");
        const drill = answer.data.links[0]?.drill;
        if (!drill) throw new Error("Missing link");
        const inspect = { ...input, drill };
        expect(await dashboardReads(doors, who.jwt)(procedure, inspect)).toMatchObject({
          data: { drill: { rows: [{ id, amountMinor: 57892 }] } },
        });
        for (const door of DOORS) {
          for (const [bearer, requiredScope] of [
            [onlyReports, "transactions.read"],
            [onlyRows, "reports.read"],
          ] as const) {
            expect(
              refusalOf(await doors.call(door, { bearer, procedure, input: inspect })),
            ).toMatchObject({ code: "SCOPE_REQUIRED", requiredScope });
          }
          for (const user of [OTHER_ID, ADMIN_ID]) {
            const bearer = await jwks.sign(user, "aal2");
            expect(
              refusalOf(await personas.call(door, { bearer, procedure, input: inspect })),
            ).toMatchObject({ code: "FORBIDDEN" });
          }
          for (const invalid of [
            { ...inspect, drill: crypto.randomUUID() },
            { ...inspect, from: "2026-09-02" },
            { ...inspect, basis: basis === "cash" ? "accrual" : "cash" },
          ]) {
            expect(
              refusalOf(await doors.call(door, { bearer: who.jwt, procedure, input: invalid })),
            ).toMatchObject({ code: "FORBIDDEN" });
          }
        }
      }
      for (const input of [
        { basis: "other" },
        { from: "2026-09-02", to: "2026-09-01" },
        { from: "2026-09-31", to: "2026-10-01" },
      ]) {
        for (const door of DOORS)
          expect(
            refusalOf(await doors.call(door, { procedure, input, bearer: onlyReports })),
          ).toMatchObject({ code: "BAD_REQUEST" });
      }
    });
  } finally {
    await who.user.drop();
    await doors.close();
    await personas.close();
    jwks.stop();
    await db.$client.end();
  }
}, 30000);
