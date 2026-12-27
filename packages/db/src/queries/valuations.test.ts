import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { openRoleTestDb, type RoleTestDb, type SeededPersonas } from "../test/roles";
import {
  createAccount,
  getAccountById,
  moveAccountHistoryEarlier,
  setAccountCurrentBalance,
} from "./accounts";
import type { Db } from "./db";
import {
  deleteValuation,
  getLatestValuation,
  getValuation,
  hasFlowAfter,
  hasValuationOnAnotherDay,
  listValuations,
  saveValuation,
} from "./valuations";

let helper: RoleTestDb;
let personas: SeededPersonas;

beforeAll(async () => {
  helper = await openRoleTestDb();
  personas = await helper.seededPersonas();
});
afterAll(() => helper.close());

type Account = { readonly spaceId: string; readonly accountId: string };

function withTwoAccounts(work: (tx: Db, mine: Account, theirs: Account) => Promise<void>) {
  return helper.withRolledBackRole({ role: "sumdoor_service" }, async (tx) => {
    const open = async (spaceId: string): Promise<Account> => {
      const { account } = await createAccount(tx, spaceId, {
        name: "Valued",
        kind: "savings",
        classification: "asset",
        currency: "GBP",
      });
      return { spaceId, accountId: account.id };
    };
    await work(tx, await open(personas.owner.spaceId), await open(personas.other.spaceId));
  });
}

const row = (account: Account, date: string, valueMinor: number, note: string | null = null) => ({
  ...account,
  date,
  valueMinor,
  currency: "GBP",
  kind: "current_anchor" as const,
  note,
});

describe("packages/db/src/queries/valuations.ts", () => {
  test("keeps one Valuation for each day and lists the latest first", async () => {
    await withTwoAccounts(async (tx, mine) => {
      const { spaceId, accountId } = mine;
      expect(await getLatestValuation(tx, spaceId, accountId)).toBeNull();
      await saveValuation(tx, row(mine, "2026-01-02", 200, "first"));
      expect(await hasValuationOnAnotherDay(tx, spaceId, accountId, "2026-01-02")).toBe(false);
      await saveValuation(tx, row(mine, "2026-01-03", 300));
      await saveValuation(tx, row(mine, "2026-01-01", 100));
      await saveValuation(tx, row(mine, "2026-01-02", 250));
      expect(await listValuations(tx, spaceId, accountId)).toEqual([
        row(mine, "2026-01-03", 300),
        row(mine, "2026-01-02", 250),
        row(mine, "2026-01-01", 100),
      ]);
      expect(await getLatestValuation(tx, spaceId, accountId)).toEqual(
        row(mine, "2026-01-03", 300),
      );
      expect(await hasValuationOnAnotherDay(tx, spaceId, accountId, "2026-01-02")).toBe(true);
      await deleteValuation(tx, spaceId, accountId, "2026-01-03");
      expect(await getLatestValuation(tx, spaceId, accountId)).toEqual(
        row(mine, "2026-01-02", 250),
      );
    });
  });

  test("[control:B08-S2-QUERY-ISOLATION] touches no row through the Space of another User, beside the owner's own", async () => {
    await withTwoAccounts(async (tx, mine, theirs) => {
      const day = "2026-01-01";
      await saveValuation(tx, row(mine, day, 100));
      await saveValuation(tx, row(theirs, day, 900));
      const crossed = [mine.spaceId, theirs.accountId] as const;
      expect(await listValuations(tx, ...crossed)).toEqual([]);
      expect(await getValuation(tx, ...crossed, day)).toBeNull();
      expect(await getLatestValuation(tx, ...crossed)).toBeNull();
      expect(await hasValuationOnAnotherDay(tx, ...crossed, "2026-01-02")).toBe(false);
      expect(await hasFlowAfter(tx, ...crossed, "2000-01-01")).toBe(false);
      await deleteValuation(tx, ...crossed, day);
      await setAccountCurrentBalance(tx, ...crossed, 5);
      await moveAccountHistoryEarlier(tx, ...crossed, day);

      const own = [theirs.spaceId, theirs.accountId] as const;
      expect(await getValuation(tx, ...own, day)).toEqual(row(theirs, day, 900));
      expect(await getAccountById(tx, ...own)).toMatchObject({
        currentMinor: null,
        historyCompleteFrom: null,
      });
      await setAccountCurrentBalance(tx, ...own, 5);
      await moveAccountHistoryEarlier(tx, ...own, day);
      expect(await getAccountById(tx, ...own)).toMatchObject({
        currentMinor: 5,
        historyCompleteFrom: day,
      });
    });
  });

  test("the start of complete history moves earlier and never later", async () => {
    await withTwoAccounts(async (tx, { spaceId, accountId }) => {
      const starts = [];
      for (const date of ["2026-02-01", "2026-03-01", "2026-01-01"]) {
        await moveAccountHistoryEarlier(tx, spaceId, accountId, date);
        starts.push((await getAccountById(tx, spaceId, accountId))?.historyCompleteFrom);
      }
      expect(starts).toEqual(["2026-02-01", "2026-02-01", "2026-01-01"]);
    });
  });
});
