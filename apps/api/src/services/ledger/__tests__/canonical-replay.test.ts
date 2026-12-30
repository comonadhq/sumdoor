import { afterAll, expect, test } from "bun:test";

import { getTransactionById } from "@sumdoor/db/queries/transactions";
import { transactions as t } from "@sumdoor/db/schema";
import { eq } from "drizzle-orm";

import { eligibleForSaltEdgeDuplicate } from "../duplicates";
import { applyPending } from "../pending";
import { openRecomputeStores } from "./recompute-commits";
import { insertInBase, type MintedAccount } from "./recompute-fixture";

const stores = openRecomputeStores(3);
const db = stores.owner;
afterAll(() => stores.close());

function replay({ spaceId, accountId }: MintedAccount, providerTxnId: string, amountMinor: number) {
  return applyPending(stores.jobContext(crypto.randomUUID()), {
    spaceId,
    accountId,
    provider: "plaid",
    source: { origin: "live" },
    kind: "modify",
    providerTxnId,
    amountMinor,
  });
}

async function chain(space: MintedAccount, lockedFields: string[] = []) {
  const canonical = await insertInBase(db, space, {
    providerTxnId: "survivor",
    rawDescription: "Station",
    lockedFields,
  });
  const loser = await insertInBase(db, space, { providerTxnId: "old", mergedIntoId: canonical });
  const pending = await insertInBase(db, space, {
    providerTxnId: "hold",
    status: "pending",
    supersededById: loser,
  });
  return { pending, loser, canonical };
}

async function stored(id: string) {
  const [row] = await db.select().from(t).where(eq(t.id, id));
  return row;
}

test("[control:B21-FORWARD] a modification follows supersession and merge without rewriting either predecessor", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const { pending, loser, canonical } = await chain(space);
    const before = await Promise.all([stored(pending), stored(loser)]);
    await replay(space, "hold", -1234);
    expect(await getTransactionById(db, space.spaceId, canonical)).toMatchObject({
      providerTxnId: "survivor",
      amountMinor: -1234,
      baseAmountMinor: -1234,
    });
    const once = await stored(canonical);
    await replay(space, "old", -1234);
    expect(await stored(canonical)).toEqual(once);
    expect(await Promise.all([stored(pending), stored(loser)])).toEqual(before);
  });
});

function remove({ spaceId, accountId }: MintedAccount, providerTxnId: string) {
  return applyPending(stores.jobContext(crypto.randomUUID()), {
    spaceId,
    accountId,
    provider: "plaid",
    source: { origin: "live" },
    kind: "remove",
    providerTxnId,
    removedAt: "2026-10-31T14:00:00.000Z",
  });
}

test("[control:B21-TOMBSTONE] removal refreshes dependent credits once and no old ID can restore the purchase", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const { pending, loser, canonical } = await chain(space);
    const merchant = {
      merchantId: "b1800000-0000-4000-8000-000000000001",
      merchantSource: "exact",
      merchantConfidence: 100,
    } as const;
    await db
      .update(t)
      .set({ ...merchant, bookedDate: "2026-10-26" })
      .where(eq(t.id, canonical));
    const credit = { ...merchant, amountMinor: 1000, kind: "refund", flowType: "refund" } as const;
    const refund = await insertInBase(db, space, credit);
    const locked = await insertInBase(db, space, {
      ...credit,
      lockedFields: ["kind", "flow_type"],
    });
    const before = await Promise.all([stored(pending), stored(loser)]);
    await remove(space, "hold");
    expect(await getTransactionById(db, space.spaceId, canonical)).toBeNull();
    const tombstone = await stored(canonical);
    expect(Date.parse(tombstone?.removedAt ?? "")).toBe(Date.parse("2026-10-31T14:00:00Z"));
    expect(await stored(refund)).toMatchObject({ kind: "standard", flowType: "income" });
    expect(await stored(locked)).toMatchObject(credit);
    await remove(space, "old");
    await replay(space, "hold", -600);
    await replay(space, "survivor", -600);
    expect(await stored(canonical)).toEqual(tombstone);
    expect(await Promise.all([stored(pending), stored(loser)])).toEqual(before);
  });
});

test("[control:B21-FLAG] only the owner's confirmed Salt Edge merge permits a duplicate flag", () => {
  const canonical = {
    id: "first",
    providerTxnId: "posted-a",
    spaceId: "one",
    accountId: "cash",
    provider: "saltedge",
    synthetic: false,
    status: "posted",
  } as const;
  const loser = {
    ...canonical,
    id: "second",
    providerTxnId: "posted-b",
    mergedIntoId: canonical.id,
  };
  const confirmed = { kind: "confirmed", tier: 3, ownerId: "owner", actorId: "owner" } as const;
  expect(eligibleForSaltEdgeDuplicate(confirmed, canonical, loser)).toBe(true);
  expect(eligibleForSaltEdgeDuplicate({ ...confirmed, actorId: "other" }, canonical, loser)).toBe(
    false,
  );
  expect(eligibleForSaltEdgeDuplicate({ ...confirmed, kind: "preview" }, canonical, loser)).toBe(
    false,
  );
  expect(eligibleForSaltEdgeDuplicate({ ...confirmed, kind: "dismissed" }, canonical, loser)).toBe(
    false,
  );
  for (const tier of [1, 1.5, 2, "2b"] as const) {
    expect(eligibleForSaltEdgeDuplicate({ kind: "automatic", tier }, canonical, loser)).toBe(false);
  }
  for (const provider of ["plaid", "manual", "csv"] as const) {
    expect(eligibleForSaltEdgeDuplicate(confirmed, { ...canonical, provider }, loser)).toBe(false);
    expect(eligibleForSaltEdgeDuplicate(confirmed, canonical, { ...loser, provider })).toBe(false);
    expect(
      eligibleForSaltEdgeDuplicate(confirmed, { ...canonical, provider }, { ...loser, provider }),
    ).toBe(false);
  }
  expect(eligibleForSaltEdgeDuplicate(confirmed, canonical, { ...loser, mergedIntoId: null })).toBe(
    false,
  );
  expect(eligibleForSaltEdgeDuplicate(confirmed, canonical, { ...loser, spaceId: "other" })).toBe(
    false,
  );
  expect(
    eligibleForSaltEdgeDuplicate(confirmed, canonical, { ...loser, providerTxnId: null }),
  ).toBe(false);
});
