import { afterAll, afterEach, beforeAll, describe, expect, setSystemTime, test } from "bun:test";

import { sql } from "drizzle-orm";

import { withPinnedDay } from "../../../__tests__/harness";
import { mintSpaceWithAccount } from "../../ledger/__tests__/recompute-fixture";
import { readFxConversion, readFxRate } from "../door-reads";
import { type FxStores, openFxStores } from "./fx-store";

const NO_PIN = "";
const EURO_IN_POUNDS = { base: "EUR", quote: "GBP" };

let stores: FxStores;

beforeAll(() => {
  stores = openFxStores();
});

afterEach(() => {
  setSystemTime();
});

afterAll(async () => {
  await stores.close();
});

describe("[control:B12-S4-DAY] the day of a call with no date (DS-162 (1))", () => {
  test.each([
    ["the time zone of the User", "Pacific/Auckland", "2026-10-31"],
    ["UTC for a User with no time zone", null, "2026-10-30"],
  ])("is today in %s", async (_name, timezone, day) => {
    await stores.withRolledBack(async (tx) => {
      const { spaceId } = await mintSpaceWithAccount(tx, "GBP", "GBP");
      await tx.execute(sql`update public.users u set timezone = ${timezone}
        from public.spaces s where s.owner_id = u.id and s.id = ${spaceId}`);
      setSystemTime(new Date("2026-10-30T12:30:00Z"));
      await withPinnedDay(NO_PIN, async () => {
        expect(await readFxRate(tx, spaceId, EURO_IN_POUNDS)).toEqual({
          ok: true,
          read: {
            state: "ready",
            data: {
              ...EURO_IN_POUNDS,
              date: day,
              rateDate: day,
              rate: "0.8338000000",
              source: "ecb",
            },
          },
        });
        expect(
          await readFxConversion(tx, spaceId, { amountMinor: 1000, currency: "EUR", to: "GBP" }),
        ).toMatchObject({ read: { data: { amountMinor: 834, rateDate: day } } });
      });
    });
  });

  test("is not read when the call names one", async () => {
    await stores.withRolledBack(async (tx) => {
      const { spaceId } = await mintSpaceWithAccount(tx, "GBP", "GBP");
      await withPinnedDay("no day", async () => {
        const read = await readFxRate(tx, spaceId, { ...EURO_IN_POUNDS, date: "2026-04-05" });
        expect(read).toMatchObject({
          read: { data: { date: "2026-04-05", rateDate: "2026-04-05", rate: "0.8725300000" } },
        });
      });
    });
  });
});
