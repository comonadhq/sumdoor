import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { eq, isNull } from "drizzle-orm";

import { transactions } from "../schema";
import { inRole, openRoleTestDb, type RoleTestDb, type SeededPersonas } from "../test/roles";
import { createAccount } from "./accounts";
import type { Db } from "./db";
import {
  absentSnapshotIds,
  currencyExponents,
  lockSnapshotInputs,
  spacesWithAbsentSnapshots,
} from "./fx_snapshots";

let helper: RoleTestDb;
let personas: SeededPersonas;

beforeAll(async () => {
  helper = await openRoleTestDb();
  personas = await helper.seededPersonas();
});

afterAll(async () => {
  await helper?.close();
});

const SNAPSHOT = {
  baseAmountMinor: -420,
  baseCurrency: "GBP",
  fxRate: "0.8400000000",
  fxRateDate: "2026-04-01",
} as const;

async function onlyTheseRows(
  tx: Db,
  spaceId: string,
  rows: ReadonlyArray<Partial<typeof transactions.$inferInsert>>,
): Promise<readonly string[]> {
  await tx.update(transactions).set(SNAPSHOT).where(isNull(transactions.baseAmountMinor));
  const { account } = await createAccount(tx, spaceId, {
    name: "Snapshot reads",
    kind: "checking",
    classification: "asset",
    currency: "EUR",
  });
  const inserted = await tx
    .insert(transactions)
    .values(
      rows.map((row) => ({
        spaceId,
        accountId: account.id,
        bookedDate: "2026-04-01",
        amountMinor: -500,
        currency: "EUR",
        status: "posted" as const,
        ...row,
      })),
    )
    .returning({ id: transactions.id });
  return inserted.map((row) => row.id);
}

describe("packages/db/src/queries/fx_snapshots.ts", () => {
  test("lists the rows with no snapshot whatever their status or hidden state, and only the Spaces that hold one", async () => {
    await helper.withRolledBackRole({ role: "sumdoor_service" }, async (tx) => {
      const { spaceId } = personas.owner;
      const ids = await onlyTheseRows(tx, spaceId, [
        {},
        { status: "pending" },
        { status: "excluded" },
        { synthetic: true },
        { removedAt: "2026-04-02T00:00:00Z" },
        {},
        {},
        SNAPSHOT,
      ]);
      const [kept = "", , , , , merged = "", superseded = ""] = ids;
      await tx.update(transactions).set({ mergedIntoId: kept }).where(eq(transactions.id, merged));
      await tx
        .update(transactions)
        .set({ supersededById: kept })
        .where(eq(transactions.id, superseded));
      expect(await absentSnapshotIds(tx, spaceId)).toEqual(ids.slice(0, 7).sort());
      expect(await absentSnapshotIds(tx, personas.other.spaceId)).toEqual([]);
      expect(await spacesWithAbsentSnapshots(tx)).toEqual([spaceId]);
    });
  });

  test("lists a Space whose only row with no snapshot is hidden", async () => {
    await helper.withRolledBackRole({ role: "sumdoor_service" }, async (tx) => {
      const { spaceId } = personas.owner;
      await onlyTheseRows(tx, spaceId, [{ removedAt: "2026-04-02T00:00:00Z" }, SNAPSHOT]);
      expect(await spacesWithAbsentSnapshots(tx)).toEqual([spaceId]);
    });
  });

  test("reads the inputs of the rows of one Space, hidden or not, in id order", async () => {
    await helper.withRolledBackRole({ role: "sumdoor_service" }, async (tx) => {
      const { spaceId } = personas.owner;
      const [first = "", second = "", hidden = ""] = await onlyTheseRows(tx, spaceId, [
        { authorizedDate: "2026-03-31" },
        { ...SNAPSHOT, lockedFields: ["fx_rate"] },
        { removedAt: "2026-04-02T00:00:00Z" },
      ]);
      const inputs = {
        kind: "standard" as const,
        merchantId: null,
        effectiveDate: "2026-04-01",
        fxRateDate: null,
        amountMinor: -500,
        currency: "EUR",
        authorizedDate: null,
        bookedDate: "2026-04-01",
        lockedFields: [],
      };
      const expected = [
        {
          ...inputs,
          id: first,
          authorizedDate: "2026-03-31",
          effectiveDate: "2026-03-31",
          baseAmountMinor: null,
        },
        {
          ...inputs,
          id: second,
          fxRateDate: SNAPSHOT.fxRateDate,
          baseAmountMinor: -420,
          lockedFields: ["fx_rate"],
        },
        { ...inputs, id: hidden, baseAmountMinor: null },
      ].sort((a, b) => (a.id < b.id ? -1 : 1));
      expect(await lockSnapshotInputs(tx, spaceId, [second, hidden, first])).toEqual(expected);
      expect(await lockSnapshotInputs(tx, personas.other.spaceId, [first, second])).toEqual([]);
    });
  });

  test("as a User, reads no row of another User", async () => {
    await helper.withRolledBackRole({ role: "sumdoor_service" }, async (tx) => {
      const { spaceId } = personas.owner;
      const ids = await onlyTheseRows(tx, spaceId, [{}]);
      const readAs = (userId: string) =>
        inRole(tx, { role: "authenticated", userId }, async (db) => [
          await absentSnapshotIds(db, spaceId),
          (await lockSnapshotInputs(db, spaceId, ids)).map((row) => row.id),
        ]);
      expect(await readAs(personas.owner.userId)).toEqual([ids, ids]);
      expect(await readAs(personas.other.userId)).toEqual([[], []]);
    });
  });

  test("gives the exponent of each code that currencies holds, and none for another code", async () => {
    await helper.withRolledBackRole({ role: "sumdoor_service" }, async (tx) => {
      expect(await currencyExponents(tx, new Set(["JPY", "GBP", "BHD", "ZZZ"]))).toEqual(
        new Map([
          ["BHD", 3],
          ["GBP", 2],
          ["JPY", 0],
        ]),
      );
    });
  });
});
